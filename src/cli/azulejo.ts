// Opening the review in an Azulejo browser tile, next to the terminal tile the
// agent runs in, and closing that tile when the review finishes.
//
// roast counts as inside Azulejo when the environment has AZULEJO_TILE_ID or
// HERDR_PANE_ID. Azulejo sets AZULEJO_TILE_ID only in terminal panes it made
// itself; a pane it adopted from herdr (say after a relaunch) has only herdr's
// HERDR_PANE_ID, and `azj` resolves the caller tile from that too. AZULEJO_SOCKET
// isn't needed: `azj` falls back to its default socket. In plain herdr without
// Azulejo, `azj` fails and roast uses the system browser. Claude Code's Bash
// tool inherits all of these. `ROAST_AZULEJO=0` turns this off.
//
// The tile roast opened is remembered per review in a hidden sidecar next to
// the state file, `.roast/.<basename>.azulejo.json`, so a later round can find
// it and the finished round can close it. Hidden so `roast reply` never takes
// it for a review.

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const AZJ_TIMEOUT_MS = 5000;

export function inAzulejo(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ROAST_AZULEJO !== "0" && Boolean(env.AZULEJO_TILE_ID || env.HERDR_PANE_ID);
}

interface AzjResult {
  ok: boolean;
  stdout: string;
  /** Why it failed, short: "not found", "exit 1", "timed out". */
  why?: string;
}

/**
 * Where Azulejo ships `azj` inside its app bundle. `ROAST_AZJ_CANDIDATES` (a
 * path list, empty for none) replaces these, so tests never reach the real app.
 */
export function bundleCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const override = env.ROAST_AZJ_CANDIDATES;
  if (override !== undefined) return override.split(path.delimiter).filter(Boolean);
  const inApp = path.join("Azulejo.app", "Contents", "MacOS", "azj");
  return [path.join("/Applications", inApp), path.join(os.homedir(), "Applications", inApp)];
}

function isExecutableFile(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds the `azj` executable: `ROAST_AZJ` (an explicit path), then `azj` on
 * PATH, then the app bundle. A real install doesn't put `azj` on PATH, so the
 * bundle is the usual hit. Only looks at files; never runs anything.
 */
export function findAzj(env: NodeJS.ProcessEnv = process.env, bundles: string[] = bundleCandidates(env)): string | null {
  const candidates: string[] = [];
  if (env.ROAST_AZJ) candidates.push(env.ROAST_AZJ);
  for (const dir of (env.PATH ?? "").split(path.delimiter)) if (dir) candidates.push(path.join(dir, "azj"));
  candidates.push(...bundles);
  return candidates.find(isExecutableFile) ?? null;
}

let cachedAzj: { path: string | null } | undefined;

/** `findAzj()` for this process, looked up once. */
export function azjPath(): string | null {
  cachedAzj ??= { path: findAzj() };
  return cachedAzj.path;
}

/** Forgets the cached lookup. For tests. */
export function resetAzjCache(): void {
  cachedAzj = undefined;
}

function azj(args: string[]): Promise<AzjResult> {
  return new Promise((resolve) => {
    const bin = azjPath();
    if (!bin) return resolve({ ok: false, stdout: "", why: "not found" });
    try {
      execFile(bin, args, { timeout: AZJ_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        if (!err) return resolve({ ok: true, stdout: String(stdout) });
        const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: unknown };
        const why = e.code === "ENOENT" ? "not found" : e.killed ? "timed out" : typeof e.code === "number" ? `exit ${e.code}` : "failed";
        resolve({ ok: false, stdout: String(stdout ?? ""), why });
      });
    } catch {
      resolve({ ok: false, stdout: "", why: "failed" });
    }
  });
}

/** Opens `url` in a new browser tile next to the caller. Resolves the tile id, or why it failed. */
export async function openTile(url: string): Promise<{ tile: string } | { why: string }> {
  const res = await azj(["browser", "open", "--url", url]);
  if (!res.ok) return { why: res.why ?? "failed" };
  const m = /^tile\s+(\S+)\s*$/m.exec(res.stdout);
  return m ? { tile: m[1]! } : { why: "unexpected output" };
}

/**
 * Whether tile `id` still exists and is a browser tile on this review's server
 * (see isReviewUrl). Anything else, including errors, is false: the user may
 * have closed the tile or browsed it elsewhere.
 */
export async function tileShowsReview(id: string, port: number): Promise<boolean> {
  const res = await azj(["tile", "get", "--tile", id, "--json"]);
  if (!res.ok) return false;
  let data: unknown;
  try {
    data = JSON.parse(res.stdout);
  } catch {
    return false;
  }
  const kinds: string[] = [];
  const urls: string[] = [];
  collect(data, kinds, urls, 0);
  return kinds.includes("browser") && urls.some((u) => isReviewUrl(u, port));
}

/** Gathers every `kind` and URL-ish string field, wherever the reply nests them. */
function collect(value: unknown, kinds: string[], urls: string[], depth: number): void {
  if (depth > 6 || typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const v of value) collect(v, kinds, urls, depth + 1);
    return;
  }
  for (const [key, v] of Object.entries(value)) {
    if (typeof v === "string") {
      if (key === "kind") kinds.push(v);
      else if (/^(url|current_?url|href)$/i.test(key)) urls.push(v);
    } else collect(v, kinds, urls, depth + 1);
  }
}

/** The names a browser may show this machine's loopback address under. */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Whether a tile's URL is on this review's server: http on the loopback
 * address (127.0.0.1, localhost or [::1], any case, a trailing dot on
 * localhost too) at `port`. Path, query and #fragment don't matter: the tab
 * adds a fragment for section links, and a URL may come with or without its
 * trailing slash. A URL without its scheme counts as http.
 */
export function isReviewUrl(raw: string, port: number): boolean {
  const text = raw.trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
    const host = u.hostname.replace(/\.$/, "");
    return u.protocol === "http:" && LOOPBACK.has(host) && (u.port || "80") === String(port);
  } catch {
    return false;
  }
}

/** Closes tile `id`, but only while it still shows this review. Never throws: failures are ignored. */
export async function closeTileIfReview(id: string, port: number): Promise<void> {
  try {
    if (await tileShowsReview(id, port)) await azj(["tile", "close", "--tile", id]);
  } catch {
    // the tile stays; the review's output matters more
  }
}

// The sidecar.

export function tileFileFor(statePath: string): string {
  return path.join(path.dirname(statePath), `.${path.basename(statePath, ".json")}.azulejo.json`);
}

export function readTile(statePath: string): string | null {
  try {
    const data = JSON.parse(fs.readFileSync(tileFileFor(statePath), "utf8")) as { tile?: unknown };
    return typeof data.tile === "string" && data.tile !== "" ? data.tile : null;
  } catch {
    return null;
  }
}

export function writeTile(statePath: string, tile: string): void {
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(tileFileFor(statePath), JSON.stringify({ tile }) + "\n", "utf8");
  } catch {
    // only costs a second tile next round
  }
}

export function forgetTile(statePath: string): void {
  try {
    fs.rmSync(tileFileFor(statePath), { force: true });
  } catch {
    // nothing to do
  }
}
