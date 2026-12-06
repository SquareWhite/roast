// The local server one `roast <file>` process runs while it waits. It serves
// the tab and the HTTP contract in `src/shared/api.ts`, saves every change to
// the state file, and reports why the wait should end (`wake`).

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import {
  FRAME_PROXY_HEADER,
  type ClearResolvedResponse,
  type DiffFile,
  type DiffSidesResponse,
  type FrameInfo,
  type HealthResponse,
  type StateResponse,
  type SubmitResponse,
  type ThreadResponse,
} from "../shared/api.ts";
import { fileTypeFor, isTextKind, isWebKind, type FileType } from "../shared/fileKinds.ts";
import type { ReviewState, Thread } from "../shared/types.ts";
import {
  addAgentReply,
  checkPictureMove,
  clearResolved,
  createThread,
  deleteDraft,
  editDraft,
  replyToThread,
  ReviewError,
  submit,
  updateThread,
  validateDiffAnchor,
} from "../store/review.ts";
import { decodePicture, pictureHomeForFile, pictureHomeForState, removePicture, savePicture } from "../store/picture.ts";
import { saveState } from "../store/state.ts";
import { ASSET_CSP, MAX_ASSET_BYTES, resolveAsset } from "./asset.ts";
import { PROBE_HEADER } from "./port.ts";
import { contentTypeFor, serveStatic } from "./static.ts";

const MAX_BODY = 1024 * 1024;
/** POST /api/threads may carry a 2 MB picture, base64: about 2.7 MB. */
const MAX_THREAD_BODY = 3 * 1024 * 1024;

export type WakeReason =
  | { kind: "question"; threadId: string }
  | { kind: "submitted"; closedRound: number }
  | { kind: "finished" };

/** A `roast diff` review: the diff as it was when `roast diff` started. */
export interface DiffReviewOptions {
  /** What's reviewed, e.g. "feature/login: changes since main". */
  label: string;
  files: DiffFile[];
  /** Both sides of a file in the diff, for `GET /api/diff/sides`. */
  readSides(path: string): Promise<DiffSidesResponse | { error: "not-in-diff" | "binary" | "too-big" }>;
}

export interface RoastServerOptions {
  /**
   * Absolute path of the reviewed file. For a diff review, the state file's
   * path: it keys the port and `GET /api/health`.
   */
  absPath: string;
  /** Path as the user gave it. */
  displayPath: string;
  statePath: string;
  state: ReviewState;
  /** Folder of the built tab, or null to serve the placeholder page. */
  uiDir: string | null;
  /** Called on every `GET /api/health` from something other than roast's own probes (an open tab). */
  onTabHealth?: () => void;
  /** Set for a `roast diff` review. */
  diff?: DiffReviewOptions;
  /**
   * Set for a `roast url` review: there's no file, the kind is "url", and
   * `absPath` is the state file's path (it keys the port and `GET /api/health`).
   */
  url?: true;
  /** HTML files and `roast url`: where the tab frames the page (`StateResponse.frame`). */
  frame?: () => FrameInfo | null;
}

export interface RoastServer {
  server: http.Server;
  session: string;
  getRev(): number;
  getState(): ReviewState;
  /** Resolves with the first reason to end the wait. Later changes are refused with 503. */
  wake: Promise<WakeReason>;
  /** Stops accepting changes, e.g. on timeout. */
  stopChanges(): void;
  /**
   * Live reload: what's under review changed on disk (the caller checked it
   * really did). `StateResponse.version` and `rev` go up, so the tab shows it.
   * Nothing once the wait has ended.
   */
  contentChanged(): void;
  /**
   * Live reload of a diff review: the diff built again. `reattach` re-attaches
   * the threads to it (as `roast diff` does when it starts); then the state is
   * saved and `version` and `rev` go up. Nothing once the wait has ended.
   */
  updateDiff(next: DiffReviewOptions, reattach: (state: ReviewState) => void): void;
  /** The diff the tab gets now (a diff review). */
  getDiff(): DiffReviewOptions | undefined;
  /** Closes the server and every open connection. */
  close(): Promise<void>;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(text);
}

function readJson(req: http.IncomingMessage, limit = MAX_BODY): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, "body too large"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > limit) return;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw.trim() === "") return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, "body isn't valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function field(body: unknown, key: string): unknown {
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>)[key] : undefined;
}

/**
 * Web page anchors (`anchor.dom`) go only on HTML files and `roast url`
 * reviews; a `roast url` review takes nothing else (it has no lines).
 */
function checkDomAnchor(kind: FileType["kind"], anchor: unknown): void {
  if (anchor === null || anchor === undefined) return;
  const dom = field(anchor, "dom") !== undefined;
  if (dom && !isWebKind(kind)) throw new HttpError(400, "anchor.dom is for HTML files and roast url reviews");
  if (!dom && kind === "url") throw new HttpError(400, "a roast url review anchors on the page: it needs anchor.dom");
}

export function createRoastServer(opts: RoastServerOptions): RoastServer {
  const session = randomBytes(8).toString("hex");
  const state = opts.state;
  // Pictures of marked areas: next to the reviewed file's state; a review with no file of its own (url, diff) next to its state file.
  const pictures = opts.url || opts.diff ? pictureHomeForState(opts.statePath) : pictureHomeForFile(opts.absPath);
  let rev = 1;
  /** Live reload: StateResponse.version. */
  let version = 1;
  let accepting = true;
  let resolveWake!: (reason: WakeReason) => void;
  const wake = new Promise<WakeReason>((resolve) => {
    resolveWake = resolve;
  });

  const port = (): number => {
    const address = server.address();
    return typeof address === "object" && address ? address.port : 0;
  };

  const changed = (): void => {
    saveState(opts.statePath, state);
    rev += 1;
  };

  const endWait = (reason: WakeReason): void => {
    accepting = false;
    resolveWake(reason);
  };

  /** Runs a change against the state; rolls back when the rule refuses it. */
  const mutate = <T>(fn: () => T): T => {
    if (!accepting) throw new HttpError(503, "roast is ending this wait; try again when it restarts");
    const before = JSON.stringify(state);
    try {
      const result = fn();
      changed();
      return result;
    } catch (err) {
      const restored = JSON.parse(before) as ReviewState;
      Object.assign(state, restored);
      throw err;
    }
  };

  const threadResponse = (thread: Thread | null): ThreadResponse | { rev: number; thread: null } => ({ rev, thread });

  const hostAllowed = (host: string | undefined): boolean =>
    host === `127.0.0.1:${port()}` || host === `localhost:${port()}`;

  const originAllowed = (origin: string | undefined): boolean =>
    origin === undefined || origin === `http://127.0.0.1:${port()}` || origin === `http://localhost:${port()}`;

  let diff = opts.diff;
  /** The reviewed file's type (diffs: unused). */
  const fileType: FileType = opts.url ? { kind: "url" } : (fileTypeFor(opts.absPath) ?? { kind: "markdown" });

  const handleApi = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> => {
    const pathname = url.pathname;
    const method = req.method ?? "GET";
    const parts = pathname.split("/").filter(Boolean).slice(1); // drop "api"
    const route = (m: string, ...segments: string[]): boolean =>
      method === m && parts.length === segments.length && segments.every((s, i) => s === "*" || s === parts[i]);

    if (route("GET", "health")) {
      if (req.headers[PROBE_HEADER] === undefined) opts.onTabHealth?.();
      const body: HealthResponse = { session, rev, path: opts.absPath };
      return sendJson(res, 200, body);
    }
    if (route("GET", "state") && diff) {
      const body: StateResponse = {
        session,
        rev,
        version: String(version),
        displayPath: opts.displayPath,
        kind: "diff",
        text: "",
        state,
        diff: { label: diff.label, files: diff.files },
      };
      return sendJson(res, 200, body);
    }
    if (route("GET", "diff", "sides")) {
      if (!diff) throw new HttpError(404, "not a diff review");
      const file = url.searchParams.get("path");
      if (!file) throw new HttpError(400, "give the file with ?path=");
      const sides = await diff.readSides(file);
      if ("error" in sides) {
        if (sides.error === "not-in-diff") throw new HttpError(404, `${file} isn't in this diff`);
        throw new HttpError(404, sides.error === "binary" ? `${file} is binary` : `${file} is larger than 1 MB`);
      }
      const body: DiffSidesResponse = { old: sides.old, new: sides.new };
      return sendJson(res, 200, body);
    }
    if (route("GET", "state")) {
      const type = fileType;
      let text = "";
      if (isTextKind(type.kind)) {
        try {
          text = fs.readFileSync(opts.absPath, "utf8");
        } catch {
          throw new HttpError(500, "can't read the reviewed file");
        }
      }
      const body: StateResponse = { session, rev, version: String(version), displayPath: opts.displayPath, kind: type.kind, language: type.language, text, state };
      const frame = opts.frame?.();
      if (frame) body.frame = frame;
      return sendJson(res, 200, body);
    }
    if (route("GET", "file")) {
      if (diff) throw new HttpError(404, "a diff review has no single file; see GET /api/state and /api/diff/sides");
      if (opts.url) throw new HttpError(404, "a roast url review has no file: the app is in the frame (see StateResponse.frame)");
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(opts.absPath);
      } catch {
        throw new HttpError(500, "can't read the reviewed file");
      }
      res.writeHead(200, {
        "content-type": contentTypeFor(opts.absPath),
        "content-length": bytes.length,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(bytes);
      return;
    }
    if (route("GET", "asset")) {
      // Markdown reviews only: the images the doc shows. Anything else is 404.
      const kind = fileType.kind;
      const src = url.searchParams.get("src");
      const asset = !diff && kind === "markdown" && src ? resolveAsset(opts.absPath, src) : null;
      if (!asset) throw new HttpError(404, "no such image");
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(asset.file);
      } catch {
        throw new HttpError(404, "no such image");
      }
      if (bytes.length > MAX_ASSET_BYTES) throw new HttpError(404, "no such image");
      res.writeHead(200, {
        "content-type": asset.contentType,
        "content-length": bytes.length,
        "cache-control": "no-cache",
        "content-security-policy": ASSET_CSP,
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      });
      res.end(bytes);
      return;
    }
    if (route("POST", "threads")) {
      const body = await readJson(req, MAX_THREAD_BODY);
      const rawPicture = field(body, "picture");
      let picture: Buffer | null = null;
      const anchor = field(body, "anchor");
      const kind = diff ? "diff" : fileType.kind;
      if (field(anchor, "figure") !== undefined && kind !== "markdown") throw new HttpError(400, "figures are for markdown reviews");
      checkDomAnchor(kind, anchor);
      if (rawPicture !== undefined) {
        // Markdown: only a marked area on a figure comes with a picture. Web pages: a marked area on the page (anchor.dom).
        const onPage = isWebKind(kind) && field(anchor, "dom") !== undefined;
        if (!onPage && (kind === "diff" || kind === "url" || (isTextKind(kind) && (kind !== "markdown" || field(anchor, "figure") === undefined)))) {
          throw new HttpError(400, "pictures are for PDF and image reviews, figures in markdown, and marked areas on web pages");
        }
        if (field(anchor, "rect") === undefined) throw new HttpError(400, "a picture goes with a region comment (anchor.rect)");
        picture = decodePicture(rawPicture);
      }
      const { thread, question } = mutate(() => {
        const files = diff?.files;
        const check = files ? (a: unknown) => validateDiffAnchor(a, files) : undefined;
        const made = createThread(state, field(body, "anchor") ?? null, field(body, "text"), check, field(body, "cut") ?? false);
        if (picture && made.thread.anchor) made.thread.anchor.picture = savePicture(pictures, made.thread.id, picture);
        return made;
      });
      sendJson(res, 200, threadResponse(thread));
      if (question) endWait({ kind: "question", threadId: thread.id });
      return;
    }
    if (route("POST", "threads", "clear-resolved")) {
      const body = await readJson(req);
      const removed = mutate(() => clearResolved(state, field(body, "threadIds")));
      for (const t of removed) removePicture(pictures, t.anchor?.picture);
      const out: ClearResolvedResponse = { rev, removed: removed.map((t) => t.id) };
      return sendJson(res, 200, out);
    }
    if (route("POST", "threads", "*", "messages")) {
      const body = await readJson(req);
      const { thread, question } = mutate(() => replyToThread(state, parts[1]!, field(body, "text")));
      sendJson(res, 200, threadResponse(thread));
      if (question) endWait({ kind: "question", threadId: thread.id });
      return;
    }
    if (route("PATCH", "threads", "*")) {
      const body = await readJson(req, MAX_THREAD_BODY);
      if (diff && ["anchor", "lost", "changed", "picture"].some((key) => field(body, key) !== undefined)) {
        throw new HttpError(400, "roast re-attaches diff threads itself: send only state");
      }
      if (field(body, "anchor") !== undefined) checkDomAnchor(diff ? "diff" : fileType.kind, field(body, "anchor"));
      // A mark moved on a draft region comment: a new picture of the area.
      const rawPicture = field(body, "picture");
      const picture = rawPicture === undefined ? null : decodePicture(rawPicture);
      const thread = mutate(() => {
        if (picture) checkPictureMove(state, parts[1]!, field(body, "anchor"));
        const t = updateThread(state, parts[1]!, body);
        if (picture && t.anchor) t.anchor.picture = savePicture(pictures, t.id, picture);
        return t;
      });
      return sendJson(res, 200, threadResponse(thread));
    }
    if (route("PATCH", "messages", "*")) {
      const body = await readJson(req);
      const { thread, question } = mutate(() => editDraft(state, parts[1]!, field(body, "text")));
      sendJson(res, 200, threadResponse(thread));
      if (question) endWait({ kind: "question", threadId: thread.id });
      return;
    }
    if (route("DELETE", "messages", "*")) {
      const owner = state.threads.find((t) => t.messages.some((m) => m.id === parts[1]));
      const picture = owner?.anchor?.picture;
      const thread = mutate(() => deleteDraft(state, parts[1]!));
      if (owner && thread === null) removePicture(pictures, picture); // the thread went with its only draft
      return sendJson(res, 200, threadResponse(thread));
    }
    if (route("POST", "submit")) {
      const result = mutate(() => submit(state));
      const body: SubmitResponse = { rev, outcome: result.outcome };
      sendJson(res, 200, body);
      endWait(result.outcome === "finished" ? { kind: "finished" } : { kind: "submitted", closedRound: result.closedRound });
      return;
    }
    if (route("POST", "agent-replies")) {
      const body = await readJson(req);
      const thread = mutate(() => addAgentReply(state, field(body, "threadId"), field(body, "text"), field(body, "resolve") ?? false));
      return sendJson(res, 200, threadResponse(thread));
    }
    throw new HttpError(404, `no such endpoint: ${method} ${pathname}`);
  };

  const server = http.createServer((req, res) => {
    const handle = async (): Promise<void> => {
      // It came through a frame server's proxy: the app address was a roast server. Never answer that.
      if (req.headers[FRAME_PROXY_HEADER] !== undefined) throw new HttpError(403, "roast doesn't answer through a frame proxy");
      if (!hostAllowed(req.headers.host)) throw new HttpError(403, "wrong host");
      const method = req.method ?? "GET";
      if (method !== "GET" && method !== "HEAD" && !originAllowed(req.headers.origin)) {
        throw new HttpError(403, "cross-origin request refused");
      }
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        throw new HttpError(400, "bad URL");
      }
      const pathname = url.pathname;
      if (pathname === "/api" || pathname.startsWith("/api/")) return handleApi(req, res, url);
      if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method not allowed");
      serveStatic(opts.uiDir, pathname, req, res);
    };
    handle().catch((err: unknown) => {
      const status = err instanceof HttpError || err instanceof ReviewError ? err.status : 500;
      const message = status === 500 ? "internal error" : (err as Error).message;
      if (status === 500) process.stderr.write(`roast: ${(err as Error)?.message ?? String(err)}\n`);
      if (res.headersSent) res.end();
      else sendJson(res, status, { error: message });
    });
  });

  return {
    server,
    session,
    getRev: () => rev,
    getState: () => state,
    wake,
    stopChanges: () => {
      accepting = false;
    },
    contentChanged: () => {
      if (!accepting) return;
      version += 1;
      rev += 1;
    },
    updateDiff: (next, reattach) => {
      if (!accepting || !diff) return;
      reattach(state);
      diff = next;
      version += 1;
      changed();
    },
    getDiff: () => diff,
    close: () =>
      new Promise<void>((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
