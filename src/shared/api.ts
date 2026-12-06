// The HTTP contract between the tab and the local server (and `roast reply`).
//
// One `roast <file>` process serves one file, on 127.0.0.1 only, on a port
// derived from the file's absolute path (see `server/port.ts`), so a tab that
// stays open reconnects to the same URL when the next `roast` starts.
// The server answers only when the Host header is `127.0.0.1:<port>` or
// `localhost:<port>`, and refuses a non-GET request whose Origin is set and
// isn't that same origin.
//
// All bodies are JSON. Errors: `{ error: string }` with a 4xx/5xx status.
//
// Once the wait has ended (Submit, @agent or timeout), the process answers
// every change with 503 until it exits. The tab treats 503 like the server
// being gone: the agent is working, so it holds the change and replays it
// when the next `roast` starts.

import type { FileKind } from "./fileKinds.ts";
import type { Anchor, ReviewState, Thread } from "./types.ts";

/** GET /api/health. The tab polls this about once a second. */
export interface HealthResponse {
  /** Changes every time a new `roast` process starts. The tab refetches state when it changes. */
  session: string;
  /** Goes up on every state change in this process. The tab refetches state when it changes. */
  rev: number;
  /** Absolute path of the reviewed file. `roast` uses it to spot a server for another file on its port. */
  path: string;
}

/** GET /api/state */
export interface StateResponse {
  session: string;
  rev: number;
  /**
   * Live reload: the version of what's under review, within this session.
   * "1" when `roast` starts; one more every time roast sees it change on disk
   * while it waits: the file; an HTML file's page and the local files its
   * frame loaded; a diff's working tree (the diff is built again and its
   * threads re-attached, as when `roast diff` starts). `rev` goes up with it,
   * so the tab refetches state and re-attaches threads as for a new session.
   * Views that load the file by URL (PDF, image, the frame) load it again
   * when `session` or `version` changes. A `roast url` review stays at "1":
   * an app reloads itself. Unset in a state cached before live reload.
   */
  version?: string;
  /** Path of the file as the user gave it, for display. */
  displayPath: string;
  /** How the tab shows the file. See `fileKinds.ts`. */
  kind: FileKind;
  /** Code only: the language for syntax highlighting. */
  language?: string;
  /** Text kinds (markdown, code): the current file contents. PDF, images and diffs: "" (fetch `GET /api/file`, or see `diff`). */
  text: string;
  state: ReviewState;
  /** kind "diff" only: what's reviewed (e.g. "feature/login: changes since main") and the changed files. */
  diff?: { label: string; files: DiffFile[] };
  /**
   * kind "html" and "url": where the tab frames the rendered page. Unset when
   * there's no frame server (a state cached before it, or it failed to start).
   */
  frame?: FrameInfo;
}

/**
 * The frame server: a second 127.0.0.1 port, of this `roast` process, that
 * serves the page the tab shows rendered in an iframe. A separate origin, so
 * the page's scripts can't call roast's API. For an HTML file it serves the
 * file's folder, or its repository; for `roast url` it is a reverse proxy to
 * the app. It answers only when the Host header names it (127.0.0.1 or
 * localhost, its port), has no `/api`, and adds one script to every HTML page
 * it serves: the bridge (`FRAME_BRIDGE_PATH`), which talks to the tab over
 * postMessage only, each side checking the other's origin.
 *
 * The port may change from one `roast` to the next: the tab reads it again
 * from every new session's state.
 */
export interface FrameInfo {
  /** e.g. "http://127.0.0.1:41234"; "http://localhost:41234" for an app given as localhost (it shares that app's cookies). */
  origin: string;
  /** Where the frame opens first: the HTML file's path on the frame server, or the path `roast url` was given. */
  path: string;
}

/** Paths on the frame server under this prefix never reach a file or the app. The bridge lives there. */
export const FRAME_RESERVED_PREFIX = "/__roast__/";
export const FRAME_BRIDGE_PATH = "/__roast__/bridge.js";
/**
 * Set on every request the frame server forwards to an app. roast's own
 * server refuses any request that carries it, so an app address that turns
 * out to be a roast server can't reach roast's API through the proxy.
 */
export const FRAME_PROXY_HEADER = "x-roast-proxy";

/** One file in a `roast diff` review. */
export interface DiffFile {
  path: string;
  /** Renames: the path before. */
  oldPath?: string;
  status: "added" | "deleted" | "renamed" | "modified";
  additions: number;
  deletions: number;
  /** This file's part of the unified diff, from its `diff --git` line. "" when binary. */
  patch: string;
  binary: boolean;
  /** For highlighting, as in `fileKinds.ts`. */
  language?: string;
}

/**
 * GET /api/diff/sides?path=<path>: both sides of one file in full, for
 * highlighting across hunks. null for a side that doesn't exist (added or
 * deleted file). 404 when binary or over 1 MB.
 *
 * For diffs the server re-attaches threads when `roast diff` starts; the tab
 * never PATCHes `anchor`, `lost` or `changed` on a diff review.
 */
export interface DiffSidesResponse {
  old: string | null;
  new: string | null;
}

/** GET /api/file: the reviewed file's raw bytes, with its content type. For PDF and images. */

/**
 * Rendered web pages ("html", "url"): a thread made on the page has
 * `anchor.dom`, startLine/endLine 0; a marked area may have a picture (the
 * bridge's snapshot of the page, best effort). The tab re-attaches
 * these itself, through the bridge, one page at a time: it PATCHes `lost`
 * (and a new `anchor` when the quote moved to another element) for the
 * threads on the page the frame shows. Threads on other pages stay as they were.
 */

/**
 * GET /api/asset?src=<src>: an image a markdown doc refers to (`![](src)` or
 * `<img src>`), resolved against the doc's folder. Only local image files
 * (png, jpg, jpeg, gif, webp, svg) inside the doc's folder or its repository
 * root, at most 20 MB; anything else is 404. SVG is served with a
 * Content-Security-Policy that blocks scripts. Remote (http/https) images are
 * never fetched by the server.
 */

/**
 * POST /api/threads: start a thread.
 * The first message is a draft, unless it tags @agent: then it's sent at once
 * and this `roast` process ends with the question output.
 */
export interface CreateThreadRequest {
  anchor: Anchor | null;
  /** May be "" only for a cut (`cut: true`): a cut's note is optional. */
  text: string;
  /** Start a cut thread instead of a comment. Needs an anchor with text (not a whole-file or marked-area anchor). */
  cut?: boolean;
  /**
   * PDF and images, region comments, markdown figure comments, and marked areas on web pages (`anchor.dom`): a PNG of the marked area as a
   * `data:image/png;base64,…` URL. The server saves it under `.roast/` and
   * sets `anchor.picture`. At most 2 MB.
   */
  picture?: string;
}
export interface ThreadResponse {
  rev: number;
  thread: Thread;
}

/**
 * POST /api/threads/:id/messages: your reply. Draft or @agent, like above.
 * An @agent reply also sends your drafts in the thread since the agent's last
 * message: the agent gets your whole run, and the returned thread shows them sent.
 * Also reopens a resolved thread.
 */
export interface ReplyRequest {
  text: string;
}
// -> ThreadResponse

/**
 * PATCH /api/threads/:id: resolve, reopen, or record a re-anchor.
 * Resolving from the tab sets `resolvedBy: "you"`; reopening clears `resolvedBy`.
 * The tab sends `anchor` and `lost` after it re-attaches threads to a new
 * version of the file.
 */
export interface UpdateThreadRequest {
  state?: "open" | "resolved";
  anchor?: Anchor;
  lost?: boolean;
  /**
   * A new picture of a marked area whose marks you moved, with the new
   * `anchor` (its `rect`): a PNG data URL, same rules as on create. Only for a
   * region thread that's still all drafts; otherwise 409.
   */
  picture?: string;
}
// -> ThreadResponse

/**
 * POST /api/threads/clear-resolved: delete resolved threads for good, and
 * the pictures of their marked areas. Only threads `isClearable` takes (resolved,
 * no draft in them); open threads and drafts stay.
 * `threadIds` limits it to those threads: the tab sends the ones it showed as
 * resolved, so a thread resolved since (say by the agent, while the change
 * waited in the outbox) stays. Without it, every resolved thread goes. Ids
 * that are gone or not clearable are skipped; `removed` lists what went.
 */
export interface ClearResolvedRequest {
  threadIds?: string[];
}
export interface ClearResolvedResponse {
  rev: number;
  removed: string[];
}

/** A thread "Clear resolved" deletes: resolved, with no draft in it. The tab and the server use the same rule. */
export function isClearable(t: Thread): boolean {
  return t.state === "resolved" && !t.messages.some((m) => m.status === "draft");
}

/**
 * PATCH /api/messages/:id: edit a draft. An edit that adds @agent sends the
 * message at once and ends the wait, like a new @agent message (your other
 * drafts in the thread since the agent's last message go with it).
 * DELETE /api/messages/:id: delete a draft (a thread left with no messages is deleted).
 */
export interface EditMessageRequest {
  text: string;
}
// -> ThreadResponse, or `{ rev, thread: null }` when the thread was deleted

/**
 * POST /api/submit, no body.
 * - Drafts exist: they're sent, the round closes, `roast` ends with the round's output.
 * - No drafts and every thread resolved: the review is finished, `roast` ends with the finished line.
 * - Otherwise: 409, nothing to send. The tab greys Submit out in this case.
 */
export interface SubmitResponse {
  rev: number;
  outcome: "submitted" | "finished";
}

/**
 * POST /api/agent-replies: used by `roast reply` when a `roast` server for the
 * file is running. When none is, `roast reply` writes the state file directly.
 */
export interface AgentReplyRequest {
  threadId: string;
  text: string;
  /** `roast reply --resolve`: also resolve the thread (`resolvedBy: "agent"`). Without it, an agent reply leaves the thread's state alone. */
  resolve?: boolean;
}
// -> ThreadResponse

/** True when Submit would do something. The tab and the server use the same rule. */
export function canSubmit(state: ReviewState): boolean {
  const hasDrafts = state.threads.some((t) => t.messages.some((m) => m.status === "draft"));
  if (hasDrafts) return true;
  return state.threads.every((t) => t.state === "resolved");
}
