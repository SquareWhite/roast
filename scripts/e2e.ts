// End-to-end test: the built tab in headless Chrome against the built CLI.
//
//   npm run e2e                      (builds first, then runs this script)
//   ROAST_E2E_SHOTS=<dir> npm run e2e   also saves screenshots into <dir> (a temp
//                                       folder: screenshots are never committed)
//   CHROME_PATH=<binary> npm run e2e    use another Chrome/Chromium binary
//   ROAST_E2E_ONLY=rendering,figures npm run e2e  only these markdown steps (images,
//                                       raw HTML and mermaid; figure marking), or
//                                       `tables` (markdown tables: column resizing),
//                                       `cuts` (Cut in markdown, code, a diff, a PDF),
//                                       `clear` (Clear resolved, wide and narrow),
//                                       `web` (an HTML file rendered; a `roast url` app;
//                                       the web dock), `webdock` (the web dock only),
//                                       `threads` (the Threads component: tabs, pin, menu, N),
//                                       `diff` (a `roast diff` review and the diff view),
//                                       `pdf` (a PDF review, and the PDF stage: zoom, pages, pins),
//                                       `image` (an image review; its canvas: zoom, pan, minimap)
//                                       `shell` (no header: every view's dock and its Threads and Submit),
//                                       `theme` (the theme button: System, Light, Dark; Atom One colours)
//                                       `keys` (⌘↵ / Ctrl+Enter submits: the stage, a comment box, the web page's frame)
//                                       `docks` (the bottom docks fit every view at five widths), `zoomkeys` (⌘ = / − / 0 zoom the content)
//                                       `live` (live reload: edits while roast waits show in place, each kind; the scroll stays put)
//
// It walks PRD.md's "One review, start to finish": this script plays the agent
// (runs `roast`, reads its stdout, runs `roast reply`, edits the file) and the
// user (drives the real tab over the DevTools protocol: mouse-drag selections,
// clicks and typed text, no fetch calls behind the tab's back). Then: another
// file's review on the same port, a second tab on the same review, a code file
// (selection and gutter comments, re-attach after an edit), PDF and image
// reviews, a `roast diff` review in a temp git repo (comments on old and new
// lines, a file, "Code changed" after the agent's edit), cuts (struck-through
// passages the agent removes), Clear resolved, and a hidden tab in a
// Chrome that throttles its timers.
//
// It follows CLAUDE.md's rules: Chrome runs headless (`--headless=new`) with a
// throwaway profile in a temp folder and a mock keychain; the reviewed file
// and its `.roast/` folder live in a temp folder; roast runs with
// ROAST_NO_BROWSER=1 on a free port this script picks (never the per-file
// port); every process it starts is stopped and every temp folder removed,
// also when a step fails. Not part of `npm test`: it needs Chrome.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FRAME_PROXY_HEADER } from "../src/shared/api.ts";
import { isPng } from "../src/store/picture.ts";
import { makePng } from "../test/helpers.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO, "dist", "cli.js");
const SHOTS = process.env.ROAST_E2E_SHOTS ? path.resolve(process.env.ROAST_E2E_SHOTS) : null;
const CHROME =
  process.env.CHROME_PATH ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : process.platform === "win32"
      ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
      : "google-chrome");

const DOC = `# Lantern Walk Plan

A short plan for the lantern walk along the canal path in Exampleton.

## Goals

- Light the main path before seven in the evening
- Keep the full walk under fifteen minutes
- Hang one hundred and twenty paper lanterns

## Budget

| Item | Cost |
| --- | ---: |
| Lanterns | 240 |
| Candles | 60 |

## Setup

\`\`\`sh
lanterns hang --row A --spacing 2m
lanterns light --row A
\`\`\`

## Risks

Rain could soak the paper shades
before the walk begins.

Volunteers may arrive late from the tram stop.

## Lighting

\`\`\`ts
const lit = rows.filter((r) => r.lit);
export const count = lit.length; // lit rows
\`\`\`
`;
const TS_FENCE = "const lit = rows.filter((r) => r.lit);\nexport const count = lit.length; // lit rows"; // lines 35-36

// The agent's edit in round 1: the "fifteen minutes" item goes (its thread is
// lost), a paragraph above "Rain" pushes the passages below it down.
const DOC_V2 = DOC.replace("- Keep the full walk under fifteen minutes\n", "").replace(
  "## Risks\n\n",
  "## Risks\n\nWind above forty kilometres an hour stops the walk.\n\n",
);

const Q = {
  minutes: "Keep the full walk under fifteen minutes", // line 8, deleted in v2
  cost: "240", // line 15, a table cell
  spacing: "lanterns hang --row A --spacing 2m", // line 21, a code block
  rain: "paper shades before the walk", // lines 27-28, across a soft line break
  volunteers: "Volunteers may arrive late", // line 30, commented while roast is down
};

// A code file, reviewed in the same tab after doc.md (another file on the port).
const CODE = `import { readFile } from "node:fs/promises";

/* Loads the lantern rota.
   Missing file: an empty rota. */
export async function loadRota(path: string): Promise<string[]> {
  const text = await readFile(path, "utf8").catch(() => "");
  if (!text) return [];
  return text.split(",").map((name) => name.trim()).filter(Boolean);
}

export function nextVolunteer(rota: string[], day: number): string | null {
  if (rota.length === 0) return null;
  return rota[day % rota.length] ?? null;
}
`;
// The agent's edit: two comment lines on top push everything down two lines;
// the import changes (its thread is lost).
const CODE_V2 = "// Rota helpers for the lantern walk.\n// Kept small on purpose.\n" + CODE.replace(`import { readFile } from "node:fs/promises";`, `import fs from "node:fs/promises";`);
const CQ = {
  empty: "if (!text) return [];", // line 7, by selection
  nulls: "return null; return rota[day % rota.length] ?? null;", // lines 12-13, by selection across lines
  load: "export async function loadRota", // lines 5-9, by gutter drag (quote: the five lines)
  imports: `import { readFile } from "node:fs/promises";`, // line 1, by gutter click; gone in v2
};
/** Lines `a`..`b` of the code file as a quote: whitespace collapsed. */
const codeQuote = (a: number, b: number) => CODE.split("\n").slice(a - 1, b).join(" ").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------- checks

const failures: string[] = [];
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) process.stdout.write(`  ok   ${name}\n`);
  else {
    failures.push(name);
    process.stdout.write(`  FAIL ${name}${detail === undefined ? "" : `\n       ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}\n`);
  }
}
function equal(name: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(name, a === e, a === e ? undefined : `expected ${e}\n       got      ${a}`);
}
function sameText(name: string, actual: string, expected: string): void {
  if (actual.trim() === expected.trim()) return check(name, true);
  check(name, false, `expected:\n${indent(expected)}\n       got:\n${indent(actual)}`);
}
const indent = (s: string) => s.trim().split("\n").map((l) => `         | ${l}`).join("\n");
const step = (title: string) => process.stdout.write(`\n${title}\n`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 15000): Promise<T> {
  const until = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v as T;
    } catch (err) {
      last = err;
    }
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ""}`);
    await sleep(100);
  }
}

// ---------------------------------------------------------------- set-up and clean-up

const cleanups: (() => Promise<void> | void)[] = [];
let cleaned = false;
async function cleanUp(): Promise<void> {
  if (cleaned) return;
  cleaned = true;
  for (const fn of cleanups.reverse()) {
    try {
      await fn();
    } catch {
      // keep cleaning
    }
  }
}
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => {
    void cleanUp().then(() => process.exit(130));
  });
}

function tempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

/** Stops a process (and, when it leads a group, the group) and waits for it. */
async function stop(child: ChildProcess, group = false): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  const kill = (sig: NodeJS.Signals) => {
    try {
      if (group && child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      // gone already
    }
  };
  kill("SIGTERM");
  const timer = setTimeout(() => kill("SIGKILL"), 3000);
  await exited;
  clearTimeout(timer);
}

// ---------------------------------------------------------------- the agent side

interface Run {
  child: ChildProcess;
  done: Promise<{ code: number | null; stdout: string; stderr: string }>;
}

let workDir = "";
/** The file `roast reply` and `stored()` are about. */
let reviewFile = "doc.md";
let reviewPort = 0;
/** Git (roast's and the diff step's) ignores the user's git config. */
const GIT_ISOLATED = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const roastEnv = () => ({ ...process.env, ...GIT_ISOLATED, ROAST_NO_BROWSER: "1", ROAST_PORT: String(reviewPort) });

/** Starts `roast doc.md` in the background, like Claude Code does, and waits until it serves. */
async function startRoast(args: string[] = [], file = "doc.md"): Promise<Run> {
  const child = spawn(process.execPath, [CLI, file, ...args], { cwd: workDir, env: roastEnv(), stdio: ["ignore", "pipe", "pipe"] });
  cleanups.push(() => stop(child));
  let stdout = "";
  let stderr = "";
  child.stdout!.setEncoding("utf8").on("data", (c: string) => (stdout += c));
  let serving!: () => void;
  const up = new Promise<void>((r) => (serving = r));
  child.stderr!.setEncoding("utf8").on("data", (c: string) => {
    stderr += c;
    if (stderr.includes("waiting for your review")) serving();
  });
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) =>
    child.on("close", (code) => resolve({ code, stdout, stderr })),
  );
  await Promise.race([up, done.then((r) => Promise.reject(new Error(`roast exited before serving (${r.code}): ${r.stderr}`)))]);
  return { child, done };
}

async function ended(run: Run, what: string, timeoutMs = 15000): Promise<{ code: number | null; stdout: string }> {
  const r = await Promise.race([run.done, sleep(timeoutMs).then(() => null)]);
  if (!r) throw new Error(`roast didn't end after ${what}`);
  return r;
}

function roastReply(threadId: string, text: string, resolve = false, file = reviewFile): void {
  const args = [CLI, "reply", threadId, text, ...(resolve ? ["--resolve"] : [])];
  const r = spawnSync(process.execPath, args, { cwd: workDir, env: roastEnv(), encoding: "utf8" });
  const said = `Replied to ${threadId} on ${file}${resolve ? " and resolved it" : ""}.`;
  check(`roast reply ${threadId}${resolve ? " --resolve" : ""}`, r.status === 0 && r.stdout.trim() === said, r.stderr || r.stdout);
}

interface StoredThread {
  id: string;
  anchor: { quote: string; startLine: number; endLine: number } | null;
  state: string;
  resolvedBy?: string;
  lost: boolean;
  messages: { author: string; text: string; status: string; round?: number }[];
}
interface Stored {
  round: number;
  finished: boolean;
  threads: StoredThread[];
}
const stored = (): Stored => JSON.parse(fs.readFileSync(path.join(workDir, ".roast", `${reviewFile}.json`), "utf8"));
function threadId(quote: string | null): string {
  const t = stored().threads.find((x) => (quote === null ? x.anchor === null : x.anchor?.quote === quote));
  if (!t) throw new Error(`no stored thread for ${quote ?? "the whole file"}`);
  return t.id;
}

// ---------------------------------------------------------------- the user side: Chrome over CDP

class Cdp {
  private ws: WebSocket;
  private next = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private handlers = new Map<string, ((p: any, sessionId?: string) => void)[]>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p?.reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else p?.resolve(msg.result);
      } else for (const h of this.handlers.get(msg.method) ?? []) h(msg.params, msg.sessionId);
    });
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener("open", () => resolve(new Cdp(ws)), { once: true });
      ws.addEventListener("error", () => reject(new Error("DevTools connection failed")), { once: true });
    });
  }

  /** `sessionId`: a target attached with `Target.attachToTarget({ flatten: true })`. */
  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = this.next++;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`DevTools call ${method} got no answer`));
      }, 30000);
      const done = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => {
        clearTimeout(timer);
        fn(...a);
      };
      this.pending.set(id, { resolve: done(resolve), reject: done(reject) });
    });
  }

  on(method: string, fn: (p: any, sessionId?: string) => void): void {
    this.handlers.set(method, [...(this.handlers.get(method) ?? []), fn]);
  }

  close(): void {
    this.ws.close();
  }
}

let cdp: Cdp;

/**
 * Starts Chrome and attaches to its tab. By default timer throttling is off,
 * so the walk-through runs at full speed. `throttled` leaves Chrome's
 * background timer throttling as it ships.
 */
async function launchChrome(throttled = false): Promise<void> {
  const profile = tempDir("roast-e2e-chrome-");
  const throttling = throttled
    ? []
    : ["--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"];
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--use-mock-keychain",
      "--password-store=basic",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-sync",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-crash-reporter",
      "--disable-breakpad",
      ...throttling,
      "--mute-audio",
      "--window-size=1400,1000",
      "about:blank",
    ],
    { stdio: "ignore", detached: true },
  );
  cleanups.push(() => stop(chrome, true));
  const portFile = path.join(profile, "DevToolsActivePort");
  const devtoolsPort = await waitFor("Chrome's DevTools port", () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0]);
  devtools = `http://127.0.0.1:${devtoolsPort}`;
  const page = await waitFor("a page target", async () => {
    const list = (await (await fetch(`${devtools}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
    return list.find((t) => t.type === "page");
  });
  cdp = await attach(page.webSocketDebuggerUrl);
}
let devtools = "";

/** Connects to a page target and sets it up like a desktop tab, watching for errors. */
async function attach(wsUrl: string): Promise<Cdp> {
  const tab = await Cdp.connect(wsUrl);
  cleanups.push(() => tab.close());
  await tab.send("Page.enable");
  await tab.send("Runtime.enable");
  await tab.send("Network.enable");
  await tab.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  tab.on("Runtime.exceptionThrown", (p) => pageErrors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? "exception"));
  tab.on("Network.requestWillBeSent", (p) => requested.push(String(p.request?.url ?? "")));
  tab.on("Network.responseReceived", (p) => {
    const { url, status } = p.response as { url: string; status: number };
    if (url.includes("/api/") && status >= 400 && status !== 503) apiErrors.push(`${status} ${p.response.url}`);
  });
  return tab;
}

/** Opens a second tab on a URL. Returns its connection and target id. */
async function openTab(url: string): Promise<{ tab: Cdp; id: string }> {
  const t = (await (await fetch(`${devtools}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json()) as { id: string; webSocketDebuggerUrl: string };
  return { tab: await attach(t.webSocketDebuggerUrl), id: t.id };
}
const pageErrors: string[] = [];
const apiErrors: string[] = [];
/** Every URL the tabs requested. */
const requested: string[] = [];

async function js<T = any>(expression: string): Promise<T> {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value as T;
}
const fn = (body: string, ...args: unknown[]) => `(${body})(${args.map((a) => JSON.stringify(a)).join(",")})`;

async function mouse(type: string, x: number, y: number, extra: Record<string, unknown> = {}): Promise<void> {
  await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", ...extra });
}
async function clickAt(x: number, y: number): Promise<void> {
  await mouse("mouseMoved", x, y, { button: "none" });
  await mouse("mousePressed", x, y, { clickCount: 1, buttons: 1 });
  await mouse("mouseReleased", x, y, { clickCount: 1, buttons: 0 });
}

// Page-side finders. Each scrolls its target to the middle of the viewport and
// returns viewport coordinates for the mouse.
const FIND_BUTTON = `(scope, label) => {
  const root = scope ? scope() : document;
  if (!root) return null;
  // The dock's Comment (the whole file) is never the selection's Comment: tests click it by [data-dock-comment].
  const all = [...root.querySelectorAll("button")].filter((el) => !el.hasAttribute("data-dock-comment"));
  const b = all.find((el) => el.textContent.trim() === label) ?? all.find((el) => el.textContent.trim().startsWith(label));
  if (!b) return null;
  b.scrollIntoView({ block: "center" });
  const r = b.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: b.disabled || b.getAttribute("aria-disabled") === "true" };
}`;
const CARD = (quote: string | null) =>
  quote?.startsWith("#thread-")
    ? `() => document.querySelector(${JSON.stringify(quote)})`
    : `() => [...document.querySelectorAll('article[id^="thread-"]')].find((c) => ${
    quote === null ? `!c.querySelector("blockquote")` : `c.querySelector("blockquote")?.textContent.includes(${JSON.stringify(quote)})`
  })`;

/** Waits until nothing scrolls (smooth scrolls from focusing a thread) and nothing moves (a card opening or closing). */
async function settle(): Promise<void> {
  let last = "";
  for (let i = 0; i < 40; i++) {
    const now = await js<string>(`[scrollX, scrollY, ...[...document.querySelectorAll("[data-stage], [data-threads-list]")].map((a) => a.scrollTop)].join()`);
    const moving = await js<boolean>(`document.getAnimations().some((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity)`);
    if (now === last && !moving) return;
    last = now;
    await sleep(120);
  }
}

/** The Threads list shows every thread (its All tab), when it's on screen. */
async function allTab(): Promise<void> {
  await js(`(() => { const t = document.querySelector('[data-threads-tab="all"]'); if (t && t.getAttribute("aria-selected") !== "true") t.click(); })()`);
}

/** A card in the Threads list, unfolded (its messages and buttons there), in the All tab. */
async function showCard(card: string | null): Promise<void> {
  await allTab();
  await waitFor(`the card ${card ?? "(whole file)"}`, () => js<boolean>(`!!(${CARD(card)})()`));
  if (await js<boolean>(`(${CARD(card)})().hasAttribute("data-expanded")`)) return;
  await clickTitled("Unfold", card, false);
  await waitFor("the card unfolded", () => js<boolean>(`!!(${CARD(card)})()?.querySelector("ul")`));
}

/** Clicks the icon button with this label (its tooltip says the same) inside a thread card (unfolded first). */
async function clickTitled(title: string, card: string | null, unfold = true): Promise<void> {
  if (unfold) await showCard(card);
  const find = `(() => { const c = (${CARD(card)})(); const b = c?.querySelector('button[aria-label=${JSON.stringify(title)}]'); if (!b) return null; b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;
  await waitFor(`button titled "${title}"`, () => js(find));
  await settle();
  const at = await js<{ x: number; y: number }>(find);
  await clickAt(at.x, at.y);
}

async function doubleClickButton(label: string): Promise<void> {
  const at = await waitFor(`button "${label}"`, () => js<{ x: number; y: number } | null>(`(${FIND_BUTTON})(null, ${JSON.stringify(label)})`));
  await settle();
  await mouse("mouseMoved", at.x, at.y, { button: "none" });
  for (const clickCount of [1, 2]) {
    await mouse("mousePressed", at.x, at.y, { clickCount, buttons: 1 });
    await mouse("mouseReleased", at.x, at.y, { clickCount, buttons: 0 });
  }
}

async function clickButton(label: string, card?: string | null): Promise<void> {
  const scope = card === undefined ? "null" : CARD(card);
  if (card !== undefined) {
    // A folded card has Reopen on it; anything else is in the unfolded card.
    await allTab();
    if (!(await js(`(${FIND_BUTTON})(${scope}, ${JSON.stringify(label)})`).catch(() => null))) await showCard(card);
  }
  const at = await waitFor(`button "${label}"`, () => js<{ x: number; y: number; disabled: boolean } | null>(`(${FIND_BUTTON})(${scope}, ${JSON.stringify(label)})`));
  if (at.disabled) throw new Error(`button "${label}" is disabled`);
  await settle();
  const again = (await js<{ x: number; y: number } | null>(`(${FIND_BUTTON})(${scope}, ${JSON.stringify(label)})`)) ?? at;
  await clickAt(again.x, again.y);
}

async function type(text: string): Promise<void> {
  await waitFor("a focused text box", () => js<boolean>(`document.activeElement?.tagName === "TEXTAREA"`));
  await cdp.send("Input.insertText", { text });
}

const SHIFT = 8;
/** Presses Enter in the focused box: it sends; with Shift (`modifiers` 8) it's a new line. */
async function pressEnter(modifiers = 0): Promise<void> {
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers };
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", unmodifiedText: "\r", ...key });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}

/** The point in the middle of the element `selector` matches (inside `scope`, when given), without scrolling. */
const centreOf = (selector: string) =>
  js<{ x: number; y: number } | null>(
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );

/** The Submit button's tooltip: shown, and what it says. */
const submitTip = () =>
  js<{ shown: boolean; text: string }>(`(() => { const b = document.querySelector("[data-submit]"); const tip = document.getElementById(b.getAttribute("aria-describedby")); return { shown: !!tip && !tip.hidden && tip.getBoundingClientRect().width > 0, text: tip?.textContent ?? "" }; })()`);

/** Hovers Submit with the mouse and reads its tooltip, then moves away. */
async function hoverSubmit(): Promise<{ shown: boolean; text: string }> {
  const at = (await centreOf("[data-submit]"))!;
  await mouse("mouseMoved", at.x, at.y, { button: "none" });
  const tip = await waitFor("the Submit tooltip", async () => {
    const t = await submitTip();
    return t.shown && t;
  }).catch(() => submitTip());
  await mouse("mouseMoved", 5, 600, { button: "none" });
  return tip;
}

/** Selects a passage of the rendered doc by dragging the mouse across it. `verify`: check the selection after (a Cut tool's drag cuts it at once). */
async function selectPassage(quote: string, rootSelector = "article.doc", verify = true): Promise<void> {
  await settle();
  const at = await js<{ x1: number; y1: number; x2: number; y2: number } | null>(
    fn(
      `(pattern, rootSelector) => {
        const root = document.querySelector(rootSelector);
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes = [];
        let text = "";
        for (let n; (n = walker.nextNode()); ) { nodes.push({ n, s: text.length }); text += n.data; }
        const re = new RegExp(pattern);
        const m = re.exec(text);
        if (!m) return null;
        const at = m.index;
        const quote = m[0];
        const charRect = (o) => {
          const hit = nodes.find(({ n, s }) => s <= o && o < s + n.data.length);
          const r = document.createRange();
          r.setStart(hit.n, o - hit.s);
          r.setEnd(hit.n, o - hit.s + 1);
          return r.getBoundingClientRect();
        };
        const a = charRect(at), b = charRect(at + quote.length - 1);
        return { x1: a.left + 1, y1: a.top + a.height / 2, x2: b.right - 1, y2: b.top + b.height / 2 };
      }`,
      // Whitespace-tolerant: a soft line break renders as a newline or a space.
      quote.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*"),
      rootSelector,
    ),
  );
  if (!at) throw new Error(`passage not in the doc: ${quote}`);
  if (at.y1 < 120 || at.y2 > 900) {
    // At the end of the page the scroll can't move it any further: select it where it is.
    const moved = await js<number>(`(() => { const s = document.querySelector("[data-stage]"); const y = s.scrollTop; s.scrollBy(0, ${at.y1 - 500}); return s.scrollTop - y; })()`);
    if (moved !== 0) return selectPassage(quote, rootSelector, verify);
  }
  await mouse("mouseMoved", at.x1, at.y1, { button: "none" });
  await mouse("mousePressed", at.x1, at.y1, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 5; i++) {
    await mouse("mouseMoved", at.x1 + ((at.x2 - at.x1) * i) / 5, at.y1 + ((at.y2 - at.y1) * i) / 5, { buttons: 1 });
  }
  await mouse("mouseReleased", at.x2, at.y2, { clickCount: 1, buttons: 0 });
  if (!verify) return;
  const got = await js<string>(`String(window.getSelection())`);
  equal(`drag selects "${quote}"`, got.replace(/\s+/g, " ").trim(), quote);
}

async function commentOn(quote: string, text: string): Promise<void> {
  await selectPassage(quote);
  await clickButton("Comment");
  await type(text);
  await clickButton(text.includes("@agent") ? "Ask agent" : "Add draft");
}

async function replyTo(card: string | null, text: string): Promise<void> {
  await clickButton("Reply…", card);
  await type(text);
  await clickButton(text.includes("@agent") ? "Ask agent" : "Add reply draft", card);
}

const bodyText = () => js<string>(`document.body.innerText`);
async function waitText(what: string, needle: string, timeoutMs = 15000): Promise<void> {
  await waitFor(what, async () => (await bodyText()).includes(needle), timeoutMs);
}
const queuedCount = () => js<number>(`(document.body.innerText.match(/(\\d+) changes? queued/) || [0, 0])[1] * 1`);

interface Card {
  quote: string | null;
  lines: string;
  text: string;
  drafts: number;
  lost: boolean;
  resolved: boolean;
  /** The resolved badge's text: "Resolved by agent", "Resolved", or "" while open. */
  badge: string;
  /** A resolved card folded to its message count. */
  collapsed: boolean;
}
const cards = async () => {
  await allTab();
  return readCards();
};
const readCards = () =>
  js<Card[]>(`[...document.querySelectorAll('article[id^="thread-"]')].map((c) => ({
    quote: c.querySelector("blockquote")?.textContent ?? null,
    lines: c.querySelector("blockquote")?.nextElementSibling?.textContent ?? "",
    text: c.innerText,
    drafts: Number(c.dataset.drafts ?? 0),
    lost: !!c.closest("section")?.querySelector("h3")?.textContent.includes("Lost"),
    resolved: c.innerText.includes("Resolved"),
    badge: [...c.querySelectorAll("span")].find((s) => s.textContent.trim().startsWith("Resolved"))?.textContent.trim() ?? "",
    collapsed: !c.hasAttribute("data-expanded") && /\\d+ messages?/.test(c.innerText),
  }))`);
const cardFor = async (quote: string | null) => (await cards()).find((c) => (quote === null ? c.quote === null : c.quote?.includes(quote)));
const submitButton = () =>
  js<{ label: string; disabled: boolean }>(`(() => { const b = document.querySelector("[data-submit]"); return { label: b.textContent.trim(), disabled: b.getAttribute("aria-disabled") === "true" }; })()`);

/** Saves a screenshot when ROAST_E2E_SHOTS is set. `show` is a selector to scroll into view in the threads panel. */
async function shot(name: string, show?: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await js(`document.querySelector("[data-stage]")?.scrollTo(0, 0)`);
  if (show) await js(`document.querySelector(${JSON.stringify(show)})?.scrollIntoView({ block: "center" }); document.querySelector("[data-stage]")?.scrollTo(0, 0)`);
  await sleep(300);
  const { data } = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
}

// ---------------------------------------------------------------- the scenario

async function main(): Promise<void> {
  if (!fs.existsSync(CLI) || !fs.existsSync(path.join(REPO, "dist", "ui", "index.html"))) {
    throw new Error("dist/ isn't built: run `npm run build` (or `npm run e2e`, which builds first)");
  }
  workDir = tempDir("roast-e2e-");
  fs.writeFileSync(path.join(workDir, "doc.md"), DOC);
  reviewPort = await freePort();
  await launchChrome();
  const only = process.env.ROAST_E2E_ONLY?.split(",");
  if (only) {
    if (only.includes("tables")) await markdownTables();
    if (only.includes("rendering")) await markdownRendering();
    if (only.includes("figures")) {
      await markdownFigures();
      await figureWhole();
    }
    if (only.includes("cuts")) await cuts();
    if (only.includes("clear")) await clearResolvedThreads();
    if (only.includes("threads")) await threadsComponent();
    if (only.includes("text")) await textStage();
    if (only.includes("diff")) {
      await diffReview();
      await diffView();
      await diffShort();
    }
    if (only.includes("pdf")) {
      await pdfReview();
      await pdfStage();
    }
    if (only.includes("image")) {
      await imageReview();
      await imageClearResolved();
      await imageCanvas();
    }
    if (only.includes("web")) {
      await webPage();
      await liveApp();
    }
    if (only.includes("web") || only.includes("webdock")) await webDock();
    if (only.includes("shell")) await shellDocks();
    if (only.includes("docks")) await dockFit();
    if (only.includes("zoomkeys")) await contentZoomKeys();
    if (only.includes("theme")) await themeSwitch();
    if (only.includes("keys")) await submitKeys();
    if (only.includes("live")) await liveReload();
    equal("no 4xx from the API", apiErrors, []);
    equal("no page exceptions", pageErrors, []);
    return;
  }
  const NEXT_ROUND = `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast doc.md\` again.`;
  const pageId = () => js<number>(`performance.timeOrigin`);

  step("1. First load: three passage comments and a whole-file note wait as drafts");
  let run = await startRoast();
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the rendered doc", "Lantern Walk Plan");
  check("renders the table", await js<boolean>(`!!document.querySelector("article.doc table")`));
  check("renders the code block", await js<boolean>(`!!document.querySelector("article.doc pre")`));
  const tsFence = `[...document.querySelectorAll("article.doc .doc-code")].find((d) => d.querySelector('[data-label="ts"]'))?.querySelector("pre")`;
  check("colours the ts fence", await js<boolean>(`!!${tsFence}?.querySelector(".hljs-keyword") && !!${tsFence}?.querySelector(".hljs-comment")`));
  equal("the ts fence draws exactly its source", await js<string>(`${tsFence}?.textContent`), TS_FENCE);
  check("renders the list", await js<boolean>(`document.querySelectorAll("article.doc .doc-li").length === 3`));

  await commentOn(Q.minutes, "Why fifteen? Most groups take twenty.");
  await commentOn(Q.spacing, "Is 2m spacing enough for the wind?");
  await commentOn(Q.rain, "Add a covered fallback route.");
  await clickButton("Comment on the whole file");
  check("the box says what Enter does", (await bodyText()).includes("Enter to send · Shift+Enter for a new line"));
  await type("Add a");
  await pressEnter(SHIFT);
  await type("timeline.");
  equal("Shift+Enter makes a new line", await js<string>(`document.activeElement.value`), "Add a\ntimeline.");
  await pressEnter();
  await waitFor("four threads stored", async () => stored().threads.length === 4 && (await queuedCount()) === 0);
  equal("Enter sends", stored().threads.find((t) => t.anchor === null)?.messages[0]?.text, "Add a\ntimeline.");
  await clickTitled("Edit draft", null);
  await js(`document.activeElement.select()`);
  await type("Add a timeline section.");
  await clickButton("Save draft", null);
  await waitFor("the edit stored", () => stored().threads.find((t) => t.anchor === null)?.messages[0]?.text === "Add a timeline section.").catch(() => null);
  equal("draft edit stored", stored().threads.find((t) => t.anchor === null)?.messages[0]?.text, "Add a timeline section.");
  const lines1 = Object.fromEntries(stored().threads.map((t) => [t.anchor?.quote ?? "(whole file)", t.anchor && [t.anchor.startLine, t.anchor.endLine]]));
  equal("stored lines match the source", lines1, { [Q.minutes]: [8, 8], [Q.spacing]: [21, 21], [Q.rain]: [27, 28], "(whole file)": null });
  check("all four are drafts", stored().threads.every((t) => t.messages.length === 1 && t.messages[0]!.status === "draft"));

  // Selections across blocks: stored lines span them. Then delete each draft from the tab.
  const across: [string, [number, number]][] = [
    ["seven in the evening Keep the full walk", [7, 8]],
    ["240 Candles", [15, 16]],
    ["--spacing 2m lanterns light", [21, 22]],
    ["Setup lanterns hang", [18, 21]],
    ["filter((r) => r.lit); export const count", [35, 36]], // inside the coloured ts fence
  ];
  for (const [quote] of across) await commentOn(quote, `Scratch note on ${quote}.`);
  await waitFor("the scratch notes stored", async () => stored().threads.length === 4 + across.length &&(await queuedCount()) === 0);
  const scratch = stored().threads.slice(4).map((t) => [t.messages[0]!.text, t.anchor && [t.anchor.startLine, t.anchor.endLine]]);
  equal("cross-block selections store the lines they span", scratch, across.map(([q, l]) => [`Scratch note on ${q}.`, l]));
  for (const t of stored().threads.slice(4)) {
    await clickTitled("Delete draft", `#thread-${t.id}`);
    await clickButton("Delete"); // the confirm dialog
    await waitFor("the draft deleted", () => !stored().threads.some((x) => x.id === t.id));
  }
  equal("deleting a thread's only draft deletes the thread", stored().threads.length, 4);
  equal("the tab shows four Draft badges", (await cards()).map((c) => c.drafts), [1, 1, 1, 1]);
  equal("Submit reads just Submit with drafts waiting", await submitButton(), { label: "Submit", disabled: false });
  check("the hint isn't on the dock", !(await js<string>(`document.querySelector("[data-dock-actions]").innerText`)).includes("Sends 4 drafts"));
  equal("hovering Submit shows the hint in a tooltip", await hoverSubmit(), { shown: true, text: "Sends 4 drafts: the agent replies and edits the file" });
  equal("the tooltip hides again", (await submitTip()).shown, false);

  step("2. @agent: roast wakes for that thread only; the reply shows up without a reload");
  await commentOn(Q.cost, "@agent where does the 240 come from?");
  let out = await ended(run, "the @agent comment");
  const cost = threadId(Q.cost);
  sameText(
    "question output",
    out.stdout,
    `Question on doc.md: answer now, don't edit the file

[${cost}] line 15: "240"
  you: @agent where does the 240 come from?

Next: reply with \`roast reply ${cost} "..."\`, then run \`roast doc.md\` to keep waiting.`,
  );
  await waitText("the agent-working status", "Agent is working");
  check("the thread waits for the agent", ((await cardFor(Q.cost))?.text ?? "").includes("waiting for the agent"));
  const page1 = await pageId();
  roastReply(cost, "From the supplier quote in March.");
  run = await startRoast();
  await waitFor("the agent's reply in the tab", async () => ((await cardFor(Q.cost))?.text ?? "").includes("From the supplier quote in March."));
  check("no reload", (await pageId()) === page1);
  await waitFor("the tab back online", async () => !(await bodyText()).includes("Agent is working"));
  check("drafts untouched", stored().threads.filter((t) => t.id !== cost).every((t) => t.messages.length === 1 && t.messages[0]!.status === "draft"));
  equal("still four Draft badges", (await cards()).reduce((n, c) => n + c.drafts, 0), 4);
  await shot("1-agent-reply", `#thread-${cost}`);

  step("3. roast is down: a reply and Submit queue, then replay when it's back");
  await stop(run.child); // the agent's command ends; SIGTERM reads as a timeout
  out = await ended(run, "SIGTERM");
  equal("SIGTERM ends with the timeout line", out.stdout.trim(), "Nothing new on doc.md yet: run `roast doc.md` again to keep waiting.");
  await waitText("the agent-working status", "Agent is working");
  await replyTo(Q.cost, "Thanks. Cite the supplier in the table.");
  await clickButton("Submit");
  await waitFor("two changes queued", async () => (await queuedCount()) === 2);
  run = await startRoast();
  out = await ended(run, "the replayed Submit");
  const [minutes, spacing, rain, whole] = [threadId(Q.minutes), threadId(Q.spacing), threadId(Q.rain), threadId(null)];
  sameText(
    "round 1 output",
    out.stdout,
    `Review of doc.md: round 1 submitted, 5 open threads

[${whole}] whole file
  you: Add a timeline section.

[${minutes}] line 8: "${Q.minutes}"
  you: Why fifteen? Most groups take twenty.

[${cost}] line 15: "240"
  you: @agent where does the 240 come from?
  agent: From the supplier quote in March.
  you: Thanks. Cite the supplier in the table.

[${spacing}] line 21: "${Q.spacing}"
  you: Is 2m spacing enough for the wind?

[${rain}] lines 27-28: "${Q.rain}"
  you: Add a covered fallback route.

${NEXT_ROUND}`,
  );
  await waitFor("the queue to drain", async () => (await queuedCount()) === 0);
  await waitText("the sent status", "Sent — the agent is working on it");

  step("4. The agent replies and edits (one passage moves, one goes); a comment made meanwhile follows the edit");
  await commentOn(Q.volunteers, "Who meets them at the tram stop?");
  await waitFor("the comment queued", async () => (await queuedCount()) === 1);
  roastReply(whole, "Will add one next round.");
  roastReply(minutes, "Dropped the time target.");
  roastReply(cost, "Cited it.", true); // fixed: the agent resolves it (no server up: a direct write)
  roastReply(spacing, "Yes, tested at the pier.");
  roastReply(rain, "Added a wind note; a fallback route needs a map.");
  fs.writeFileSync(path.join(workDir, "doc.md"), DOC_V2);
  run = await startRoast();
  await waitText("the edited doc", "Wind above forty kilometres");
  await waitFor("the Lost section", async () => (await cardFor(Q.minutes))?.lost);
  await waitFor("the queue to drain", async () => (await queuedCount()) === 0);
  const lostCard = (await cardFor(Q.minutes))!;
  check("lost thread keeps its quote and old line", lostCard.quote === Q.minutes && lostCard.lines.includes("was line 8"), lostCard);
  equal("moved thread shows its new lines", (await cardFor(Q.rain))?.lines, "lines 28–29");
  equal("code thread shows its new line", (await cardFor(Q.spacing))?.lines, "line 20");
  const volunteers = await waitFor("the queued comment stored", () => stored().threads.find((t) => t.anchor?.quote === Q.volunteers)?.id);
  await waitFor("re-anchors stored", () => stored().threads.find((t) => t.id === rain)?.anchor?.startLine === 28, 5000).catch(() => null);
  const lines2 = Object.fromEntries(stored().threads.map((t) => [t.id, t.anchor && [t.anchor.startLine, t.anchor.endLine, t.lost]]));
  equal("PATCHed anchors reach the state file", lines2, {
    [minutes]: [8, 8, true],
    [spacing]: [20, 20, false],
    [rain]: [28, 29, false],
    [whole]: null,
    [cost]: [14, 14, false],
    [volunteers]: [31, 31, false],
  });
  check(
    "every open round-1 thread shows the agent's reply",
    (await cards()).filter((c) => c.quote !== Q.volunteers && !c.resolved).every((c) => c.text.includes("\nagent")),
  );
  equal("the agent resolved the thread it fixed", [stored().threads.find((t) => t.id === cost)?.state, stored().threads.find((t) => t.id === cost)?.resolvedBy], ["resolved", "agent"]);
  // A card folds with a short animation: give it that long.
  await waitFor("the resolved card folded", async () => (await cardFor(Q.cost))?.collapsed, 2000).catch(() => null);
  const costCard = (await cardFor(Q.cost))!;
  equal("the tab says the agent resolved it", costCard.badge, "Resolved by agent");
  check("the agent-resolved thread is collapsed", costCard.collapsed, costCard);
  equal("threads the agent pushed back on stay open", (await cards()).filter((c) => c.resolved).length, 1);
  await shot("2-lost-thread", "[data-threads-pinned] section");

  step("5. Another @agent mid-round, then resolve some, reopen the one the agent resolved, push back on one, Submit round 2");
  await replyTo(null, "@agent when will the timeline land?");
  out = await ended(run, "the second @agent");
  sameText(
    "second question output",
    out.stdout,
    `Question on doc.md: answer now, don't edit the file

[${whole}] whole file
  you: Add a timeline section.
  agent: Will add one next round.
  you: @agent when will the timeline land?

Next: reply with \`roast reply ${whole} "..."\`, then run \`roast doc.md\` to keep waiting.`,
  );
  roastReply(whole, "Next round, after the budget.");
  run = await startRoast();
  await waitFor("the second answer in the tab", async () => ((await cardFor(null))?.text ?? "").includes("Next round, after the budget."));
  await waitFor("the tab back online", async () => !(await bodyText()).includes("Agent is working"));
  await clickButton("Resolve", null);
  check("the agent-resolved thread is still collapsed", (await cardFor(Q.cost))?.collapsed === true);
  await clickButton("Reopen", Q.cost); // one click, straight from the collapsed card
  await waitFor("the reopen stored", () => {
    const t = stored().threads.find((x) => x.id === cost);
    return t?.state === "open" && !("resolvedBy" in t);
  });
  equal("the reopened thread shows no badge", (await cardFor(Q.cost))?.badge, "");
  await replyTo(Q.cost, "Add the quote date too.");
  await replyTo(Q.spacing, "Fine, thanks.");
  await clickButton("Resolve", Q.spacing);
  await replyTo(Q.rain, "A map is fine, add it.");
  await waitFor("changes saved", async () => (await queuedCount()) === 0);
  await clickButton("Submit");
  out = await ended(run, "Submit of round 2");
  sameText(
    "round 2 output",
    out.stdout,
    `Review of doc.md: round 2 submitted, 5 threads

[${whole}] whole file (resolved, already answered)
  you: Add a timeline section.
  agent: Will add one next round.
  you: @agent when will the timeline land?
  agent: Next round, after the budget.

[${cost}] line 14: "240"
  you: @agent where does the 240 come from?
  agent: From the supplier quote in March.
  you: Thanks. Cite the supplier in the table.
  agent: Cited it.
  you: Add the quote date too.

[${spacing}] line 20: "${Q.spacing}" (resolved)
  you: Is 2m spacing enough for the wind?
  agent: Yes, tested at the pier.
  you: Fine, thanks.

[${rain}] lines 28-29: "${Q.rain}"
  you: Add a covered fallback route.
  agent: Added a wind note; a fallback route needs a map.
  you: A map is fine, add it.

[${volunteers}] line 31: "${Q.volunteers}"
  you: Who meets them at the tram stop?

Lost: 1 open thread's passage is gone from the file. Reply to say where it went, or ask.
[${minutes}] lost, was line 8: "${Q.minutes}"

${NEXT_ROUND}`,
  );

  step("6. Every thread resolved: Submit finishes the review");
  roastReply(volunteers, "The crew lead, now in the Risks section.");
  roastReply(minutes, "Merged into the Goals intro.");
  roastReply(cost, "Added the date.", true);
  run = await startRoast();
  await waitFor("the tab back online", async () => !(await bodyText()).includes("Agent is working"));
  const sb = await submitButton();
  check("Submit greyed out: nothing new, threads open", sb.disabled && sb.label === "Submit", sb);
  // On touch there's no hover: tapping the greyed-out Submit shows why.
  const sAt = (await centreOf("[data-submit]"))!;
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: sAt.x, y: sAt.y }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const tapped = await waitFor("the tooltip after a tap", async () => {
    const t = await submitTip();
    return t.shown && t;
  }, 3000).catch(() => submitTip());
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  equal("a tap on the greyed-out Submit shows its tooltip", tapped, { shown: true, text: "Nothing new to send" });
  const directResolve = await waitFor("the direct-write resolve in the tab", async () => (await cardFor(Q.cost))?.badge === "Resolved by agent", 5000).catch(() => false);
  check("the agent's direct-write resolve shows in the tab", directResolve, await cardFor(Q.cost));
  roastReply(rain, "Added the map link.", true); // with roast running: goes over HTTP, the tab picks it up
  await waitFor("the agent's resolve over HTTP", async () => (await cardFor(Q.rain))?.badge === "Resolved by agent");
  const rainStored = stored().threads.find((t) => t.id === rain);
  equal("stored: the reply, resolved by the agent", [rainStored?.messages.at(-1)?.text, rainStored?.resolvedBy], ["Added the map link.", "agent"]);
  await clickButton("Resolve", Q.volunteers);
  await clickButton("Resolve", Q.minutes);
  equal("your resolve shows a plain badge", (await cardFor(Q.volunteers))?.badge, "Resolved");
  await waitFor("Submit offered to finish", async () => {
    const b = await submitButton();
    return b.label === "Submit" && !b.disabled && (await submitTip()).text === "Everything's resolved: Submit finishes the review";
  });
  // Record the finished screen's phases as they come.
  await js(`window.__finishPhases = []; new MutationObserver(() => {
    const p = document.querySelector("[data-finished-screen]")?.dataset.finishedScreen;
    if (p && window.__finishPhases.at(-1) !== p) window.__finishPhases.push(p);
  }).observe(document.body, { subtree: true, childList: true, attributes: true }); 0`);
  await doubleClickButton("Submit"); // an impatient double-click must not queue a second Submit
  out = await ended(run, "the final Submit");
  equal("finished line", out.stdout.trim(), "The review of doc.md is finished: every thread is resolved. Carry on with your task.");
  await waitText("the finished status", "Review finished");
  // This tab wasn't opened by a script (and has history): Chrome won't let it close itself.
  await waitFor("the you-can-close screen", () => js<boolean>(`!!document.querySelector('[data-finished-screen="stayed"]')`), 5000);
  equal("the tab confirmed, tried to close, then stayed", await js<string[]>(`window.__finishPhases`), ["closing", "stayed"]);
  check("it says you can close the tab", (await bodyText()).includes("You can close this tab"));
  check("the finished screen replaces the review", await js<boolean>(`!document.querySelector("[data-submit]") && !document.querySelector("article.doc")`));
  await sleep(1500);
  check("finished stays shown after roast exits", (await bodyText()).includes("Review finished"));
  equal("nothing left queued", await queuedCount(), 0);
  await themedShots("3-finished");

  step("7. roast again reopens the review; --timeout 2 ends cleanly; the tab reconnects");
  run = await startRoast(["--timeout", "2"]);
  await waitFor("the review reopened", async () => {
    const b = await submitButton();
    return b.label === "Submit" && !b.disabled && !(await bodyText()).includes("Review finished");
  });
  check("state file reopened", stored().finished === false);
  out = await ended(run, "the timeout", 10000);
  equal("timeout line", out.stdout.trim(), "Nothing new on doc.md yet: run `roast doc.md` again to keep waiting.");
  await waitText("the tab notices roast is gone", "Agent is working");
  run = await startRoast();
  await waitFor("the tab back online", async () => !(await bodyText()).includes("Agent is working"));
  equal("all six threads still there", (await cards()).length, 6);
  check("no reload all review long", (await pageId()) === page1);
  await stop(run.child);
  await ended(run, "SIGTERM");

  step("8. Another file's review on the same port doesn't get this one's queued changes");
  await waitText("the agent-working status", "Agent is working");
  await clickButton("Comment on the whole file");
  await type("One late thought.");
  await clickButton("Add draft");
  await waitFor("the late comment queued", async () => (await queuedCount()) === 1);
  fs.writeFileSync(path.join(workDir, "other.md"), "# Other Notes\n\nA second, unrelated file.\n");
  const other = await startRoast([], "other.md");
  await waitText("the other file in the tab", "A second, unrelated file.");
  await sleep(2500);
  const otherState = JSON.parse(fs.readFileSync(path.join(workDir, ".roast", "other.md.json"), "utf8")) as Stored;
  equal("the other file's review gets nothing", otherState.threads.length, 0);
  equal("the tab shows none of doc.md's threads on it", (await cards()).length, 0);
  await stop(other.child);
  await ended(other, "SIGTERM");
  run = await startRoast();
  await waitFor("the late comment replayed into doc.md", () => stored().threads.some((t) => t.messages.some((m) => m.text === "One late thought.")));
  equal("doc.md has its late comment", stored().threads.length, 7);
  await waitFor("the queue to drain", async () => (await queuedCount()) === 0);
  await stop(run.child);
  await ended(run, "SIGTERM");

  step("9. A second tab on the review (roast opened one while the first slept) doesn't double-send");
  await waitText("the agent-working status", "Agent is working");
  await clickButton("Comment on the whole file");
  await type("Only once, please.");
  await clickButton("Add draft");
  await waitFor("the comment queued", async () => (await queuedCount()) === 1);
  const first = cdp;
  await first.send("Page.setWebLifecycleState", { state: "frozen" });
  run = await startRoast();
  const second = await openTab(`http://127.0.0.1:${reviewPort}/`);
  cdp = second.tab;
  await waitText("the doc in the second tab", "Lantern Walk Plan");
  await waitFor("the queued comment sent once", () => stored().threads.some((t) => t.messages.some((m) => m.text === "Only once, please.")));
  await first.send("Page.setWebLifecycleState", { state: "active" });
  cdp = first;
  await waitFor("the first tab back online", async () => !(await bodyText()).includes("Agent is working"));
  await sleep(2500);
  const copies = stored().threads.filter((t) => t.messages.some((m) => m.text === "Only once, please.")).length;
  equal("the queued comment reached the review once", copies, 1);
  equal("the first tab's queue is empty", await queuedCount(), 0);
  equal("both tabs show the same threads", (await cards()).length, await (async () => {
    cdp = second.tab;
    const n = (await cards()).length;
    cdp = first;
    return n;
  })());
  second.tab.close();
  await fetch(`${devtools}/json/close/${second.id}`);
  await stop(run.child);
  await ended(run, "SIGTERM");

  await narrowScreen();
  await codeFile();
  await pdfReview();
  await pdfStage();
  await imageReview();
  await imageClearResolved();
  await imageCanvas();
  await diffReview();
  await diffView();
  await diffShort();
  await cuts();
  await clearResolvedThreads();
  await threadsComponent();
  await textStage();
  await markdownLinks();
  await markdownTables();
  await markdownRendering();
  await markdownFigures();
  await figureWhole();
  await webPage();
  await liveApp();
  await webDock();
  await submitKeys();
  await closesItself();
  await shellDocks();
  await dockFit();
  await contentZoomKeys();
  await themeSwitch();
  await liveReload();

  step("13. Errors the user never sees");
  equal("no 4xx from the API", apiErrors, []);
  check("no 'Not sent' notices", !(await bodyText()).includes("Not sent"));
  equal("no page exceptions", pageErrors, []);

  step(`14. A hidden tab keeps polling: Chrome throttles its page timers, roast still finds it within ${BROWSER_WAIT_MS} ms`);
  await hiddenTab();
}

/** Drags in the code view's line-number gutter from line `from` to line `to` (a click when they're equal). */
async function gutterPick(from: number, to: number): Promise<void> {
  await settle();
  const at = await js<{ a: { x: number; y: number }; b: { x: number; y: number } }>(
    fn(
      `(from, to) => {
        const cell = (n) => document.querySelector('.code-row[data-row="' + n + '"] .code-ln');
        cell(from).scrollIntoView({ block: "center" });
        const mid = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
        return { a: mid(cell(from)), b: mid(cell(to)) };
      }`,
      from,
      to,
    ),
  );
  await mouse("mouseMoved", at.a.x, at.a.y, { button: "none" });
  await mouse("mousePressed", at.a.x, at.a.y, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 4; i++) await mouse("mouseMoved", at.a.x, at.a.y + ((at.b.y - at.a.y) * i) / 4, { buttons: 1 });
  await mouse("mouseReleased", at.b.x, at.b.y, { clickCount: 1, buttons: 0 });
}

/** The text of each range in a CSS highlight layer, whitespace collapsed. */
const layer = (name: string) => js<string[]>(`[...(CSS.highlights.get(${JSON.stringify(name)}) ?? [])].map((r) => r.toString().replace(/\\s+/g, " ").trim()).sort()`);

/** Screenshots `<name>-light` and `<name>-dark` when ROAST_E2E_SHOTS is set, then back to the system's scheme. */
async function themedShots(name: string, show?: string): Promise<void> {
  if (!SHOTS) return;
  for (const value of ["light", "dark"]) {
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
    await shot(`${name}-${value}`, show);
  }
  await cdp.send("Emulation.setEmulatedMedia", { features: [] });
}

/**
 * A code file in the same tab: comment by selection and in the gutter,
 * Submit, the agent edits (lines shift, one goes), threads re-attach, and the
 * next round's output names the new lines.
 */
async function codeFile(): Promise<void> {
  step("10. A code file: comment by selection and in the gutter, Submit, the agent edits, threads re-attach");
  reviewFile = "app.ts";
  fs.writeFileSync(path.join(workDir, "app.ts"), CODE);
  let run = await startRoast([], "app.ts");
  await waitFor("the code view", () => js<boolean>(`document.querySelectorAll(".code-view .code-row").length === 14`));
  check("highlights the TypeScript", await js<boolean>(`!!document.querySelector(".code-view .hljs-keyword") && !!document.querySelector(".code-view .hljs-comment")`));
  equal(
    "the view's text is the file's text (numbers stay out)",
    await js<string>(`document.querySelector(".code-view [data-block]").textContent`),
    CODE,
  );

  await commentOn(CQ.empty, "Log when the file is missing.");
  await commentOn(CQ.nulls, "Why null and not undefined?");
  await gutterPick(1, 1);
  equal("a gutter click marks its line", await js<number[]>(`[...document.querySelectorAll(".code-row.is-marked")].map((r) => +r.dataset.row)`), [1]);
  await type("Use the default import.");
  await clickButton("Add draft");
  await gutterPick(5, 9);
  equal("a gutter drag marks its lines", await js<number[]>(`[...document.querySelectorAll(".code-row.is-marked")].map((r) => +r.dataset.row)`), [5, 6, 7, 8, 9]);
  equal("the comment box quotes the lines", (await js<string>(`document.querySelector("[data-comment-popover] blockquote")?.textContent ?? ""`)), codeQuote(5, 9));
  await themedShots("code-1-gutter");
  await type("Split loading from parsing.");
  await clickButton("Add draft");
  await waitFor("four code threads stored", async () => stored().threads.length === 4 && (await queuedCount()) === 0);
  const anchors = () => Object.fromEntries(stored().threads.map((t) => [t.anchor!.quote, [t.anchor!.startLine, t.anchor!.endLine, t.lost]]));
  equal("stored lines match the source", anchors(), {
    [CQ.empty]: [7, 7, false],
    [CQ.nulls]: [12, 13, false],
    [CQ.imports]: [1, 1, false],
    [codeQuote(5, 9)]: [5, 9, false],
  });
  // The last one made stays focused (it followed its id from the tab's to the server's).
  equal("every open thread is painted, the newest focused", [await layer("roast-thread"), await layer("roast-focus")], [[CQ.empty, CQ.nulls, CQ.imports].sort(), [codeQuote(5, 9)]]);

  // Clicking a highlight focuses the smallest thread under it (line 7 sits inside lines 5-9).
  const point = await js<{ x: number; y: number }>(
    fn(
      `(needle) => {
        const root = document.querySelector("article.doc");
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n; (n = walker.nextNode()); ) {
          const at = n.data.indexOf(needle);
          if (at < 0) continue;
          const r = document.createRange();
          r.setStart(n, at);
          r.setEnd(n, at + 1);
          const b = r.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        }
        return null;
      }`,
      "return",
    ),
  );
  await clickAt(point.x, point.y);
  await waitFor("the focus highlight", async () => (await layer("roast-focus")).length === 1);
  equal("a click focuses the thread under it", await layer("roast-focus"), [CQ.empty]);

  await clickButton("Submit");
  let out = await ended(run, "Submit of the code file");
  const id = { empty: threadId(CQ.empty), nulls: threadId(CQ.nulls), imports: threadId(CQ.imports), load: threadId(codeQuote(5, 9)) };
  const next = `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast app.ts\` again.`;
  sameText(
    "code round 1 output",
    out.stdout,
    `Review of app.ts: round 1 submitted, 4 open threads

[${id.imports}] line 1: "${CQ.imports}"
  you: Use the default import.

[${id.load}] lines 5-9: "${codeQuote(5, 9)}"
  you: Split loading from parsing.

[${id.empty}] line 7: "${CQ.empty}"
  you: Log when the file is missing.

[${id.nulls}] lines 12-13: "${CQ.nulls}"
  you: Why null and not undefined?

${next}`,
  );

  roastReply(id.imports, "Switched to the default import.");
  roastReply(id.load, "Kept together: it's five lines.");
  roastReply(id.empty, "Added a warning.", true);
  roastReply(id.nulls, "Callers check for null already.");
  fs.writeFileSync(path.join(workDir, "app.ts"), CODE_V2);
  run = await startRoast([], "app.ts");
  await waitFor("the edited file", () => js<boolean>(`document.querySelectorAll(".code-view .code-row").length === 16`));
  await waitFor("the Lost section", async () => (await cardFor(CQ.imports))?.lost);
  await waitFor("re-anchors stored", () => stored().threads.find((t) => t.id === id.nulls)?.anchor?.startLine === 14, 5000).catch(() => null);
  equal("PATCHed anchors reach the state file", anchors(), {
    [CQ.empty]: [9, 9, false],
    [CQ.nulls]: [14, 15, false],
    [CQ.imports]: [1, 1, true],
    [codeQuote(5, 9)]: [7, 11, false],
  });
  equal("cards show the new lines", [(await cardFor(CQ.nulls))?.lines, (await cardFor(codeQuote(5, 9)))?.lines], ["lines 14–15", "lines 7–11"]);
  check("the lost card keeps its old line", ((await cardFor(CQ.imports))?.lines ?? "").includes("was line 1"));
  equal("open threads painted on their new lines", await layer("roast-thread"), [CQ.nulls, codeQuote(5, 9)].sort());
  await themedShots("code-2-reattached", "[data-threads-pinned] section");

  await replyTo(CQ.nulls, "Fine by me.");
  await clickButton("Resolve", CQ.nulls);
  await replyTo(codeQuote(5, 9), "OK, keep it.");
  await waitFor("changes saved", async () => (await queuedCount()) === 0);
  await clickButton("Submit");
  out = await ended(run, "Submit of code round 2");
  const said = out.stdout.split("\n");
  for (const line of [
    `[${id.load}] lines 7-11: "${codeQuote(5, 9)}"`,
    `[${id.nulls}] lines 14-15: "${CQ.nulls}" (resolved)`,
    `[${id.imports}] lost, was line 1: "${CQ.imports}"`,
  ]) {
    check(`code round 2 output has ${line.slice(0, 40)}…`, said.includes(line), out.stdout);
  }
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- a diff review

const ROTA_MAIN = `import { readFile } from "node:fs/promises";

export async function loadRota(path: string): Promise<string[]> {
  const text = await readFile(path, "utf8");
  return text.split(",");
}

export function nextVolunteer(rota: string[], day: number): string {
  return rota[day % rota.length];
}
`;
// On the branch: old lines 4-5 go, new lines 4-6 come; line 5 is `if (!text) return [];`.
const ROTA_BRANCH = `import { readFile } from "node:fs/promises";

export async function loadRota(path: string): Promise<string[]> {
  const text = await readFile(path, "utf8").catch(() => "");
  if (!text) return [];
  return text.split(",").map((name) => name.trim());
}

export function nextVolunteer(rota: string[], day: number): string | null {
  if (rota.length === 0) return null;
  return rota[day % rota.length] ?? null;
}
`;
// The agent's edit after round 1: it rewrites the line you commented on.
const ROTA_EDITED = ROTA_BRANCH.replace("  if (!text) return [];", '  if (!text) {\n    console.warn(`no rota at ${path}`);\n    return [];\n  }');
const DATES = `/** Days and times for the lantern walk's rota. */

export const DAY_MS = 24 * 60 * 60 * 1000;

export function dayOf(at: Date): number {
  return Math.floor(at.getTime() / DAY_MS);
}

export function sameDay(a: Date, b: Date): boolean {
  return dayOf(a) === dayOf(b);
}
`;
const AUDIT = `/** One line per change to the rota, for the walk's organisers. */
export function auditLine(who: string, what: string): string {
  return \`\${new Date().toISOString()} \${who}: \${what}\`;
}
`;
const DQ = {
  guard: "  if (!text) return [];", // src/rota.ts new line 5 (an added line), by a gutter click
  dropped: '  const text = await readFile(path, "utf8");\n  return text.split(",");', // old lines 4-5 (removed), by a gutter drag
  audit: "export function auditLine", // src/audit.ts line 2 (an added file), by selection
};

function gitIn(dir: string, ...args: string[]): void {
  const r = spawnSync(
    "git",
    ["-c", "user.name=Roast Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args],
    { cwd: dir, env: { ...process.env, ...GIT_ISOLATED }, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** Clicks or drags in a diff's gutter: lines `from`..`to` of one side of one file. */
async function diffGutter(file: string, side: "old" | "new", from: number, to: number): Promise<void> {
  await settle();
  const at = await js<{ a: { x: number; y: number }; b: { x: number; y: number } }>(
    fn(
      `(file, side, from, to) => {
        const root = [...document.querySelectorAll("[data-diff-path]")].find((el) => el.dataset.diffPath === file);
        // Old side: a removed line. New side: an added or unchanged one.
        const row = (n) => [...root.querySelectorAll(".diff-row")].find((r) => r.dataset[side] === String(n) && (side === "old") === r.classList.contains("diff-del"));
        const cell = (n) => row(n).querySelector(".diff-ln");
        cell(from).scrollIntoView({ block: "center" });
        const mid = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
        return { a: mid(cell(from)), b: mid(cell(to)) };
      }`,
      file,
      side,
      from,
      to,
    ),
  );
  await mouse("mouseMoved", at.a.x, at.a.y, { button: "none" });
  await mouse("mousePressed", at.a.x, at.a.y, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 4; i++) await mouse("mouseMoved", at.a.x, at.a.y + ((at.b.y - at.a.y) * i) / 4, { buttons: 1 });
  await mouse("mouseReleased", at.b.x, at.b.y, { clickCount: 1, buttons: 0 });
}

const markedRows = () => js<string[]>(`[...document.querySelectorAll(".diff-row.is-marked")].map((r) => (r.closest("[data-diff-path]").dataset.diffPath + ":" + (r.classList.contains("diff-del") ? "old " + r.dataset.old : "new " + r.dataset.new)))`);

/** Saves `<name>-light` and `<name>-dark` at phone width, then back to the desktop size. */
async function narrowShots(name: string, before = ""): Promise<void> {
  if (!SHOTS) return;
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 420, height: 900, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  if (before) await js(before);
  await themedShots(name);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
}

/**
 * `roast diff` in a temp git repo: the tab shows the changed files and every
 * file's diff; comments on a new line, old lines, a selection and a whole
 * file; Submit; the agent rewrites a commented line; the next `roast diff`
 * lists that thread under "Code changed", and its link scrolls to the new code.
 */
async function diffReview(): Promise<void> {
  step("15. A diff: comment on new and old lines, a selection and a file, Submit; the agent edits; the thread shows under Code changed");
  const fileDir = workDir;
  const repo = tempDir("roast-e2e-repo-");
  fs.mkdirSync(path.join(repo, "src"));
  fs.writeFileSync(path.join(repo, "src", "rota.ts"), ROTA_MAIN);
  fs.writeFileSync(path.join(repo, "src", "dates.ts"), DATES);
  fs.writeFileSync(path.join(repo, "README.md"), "# Lantern walk\n");
  gitIn(repo, "init", "-q", "-b", "main");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "initial");
  gitIn(repo, "switch", "-q", "-c", "feature/rota");
  fs.writeFileSync(path.join(repo, "src", "rota.ts"), ROTA_BRANCH);
  fs.mkdirSync(path.join(repo, "src", "lib"));
  gitIn(repo, "mv", "src/dates.ts", "src/lib/dates.ts");
  fs.writeFileSync(path.join(repo, "src", "lib", "dates.ts"), DATES.replace("for the lantern walk's rota", "for the walk's rota"));
  fs.writeFileSync(path.join(repo, "src", "audit.ts"), AUDIT);
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "rota checks");
  workDir = repo;
  reviewFile = "diff/feature~rota@main";
  const name = "feature/rota (changes since main)";

  let run = await startRoast([], "diff");
  // Run on its own (ROAST_E2E_ONLY=diff), the tab isn't on the review yet.
  if (!(await js<string>(`location.href`)).startsWith(`http://127.0.0.1:${reviewPort}/`)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the diff review", "feature/rota: changes since main");
  await waitFor("every file drawn", () => js<boolean>(`document.querySelectorAll("[data-diff-path]").length === 3`));
  equal(
    "the Files tree: folders, then files, in the page's order",
    await js<string[]>(`[...document.querySelectorAll("[data-file-tree] li")].map((li) => (li.querySelector("button")?.title ?? "") || li.textContent)`),
    ["src", "lib", "src/dates.ts → src/lib/dates.ts", "src/audit.ts", "src/rota.ts"],
  );
  equal(
    "file headers: badge and counts",
    await js<string[]>(`[...document.querySelectorAll("section[data-diff-path]")].map((s) => [s.dataset.diffPath, s.querySelector("[data-file-badge]")?.textContent ?? "", s.querySelector('[title$=" removed"]').textContent].join(" "))`),
    ["src/lib/dates.ts renamed +1 −1", "src/audit.ts new +4", "src/rota.ts  +6 −4"],
  );
  check("split by default", await js<boolean>(`document.querySelector(".diff-review")?.dataset.layout === "split"`));
  await clickLabelled("Unified", '[data-diff-layout] [data-view="unified"]');
  await waitFor("the unified layout", () => js<boolean>(`document.querySelector(".diff-review")?.dataset.layout === "unified"`));
  equal(
    "old and new numbers on the rota rows",
    await js<string[]>(`[...document.querySelector('[data-diff-path="src/rota.ts"]').querySelectorAll(".diff-row")].slice(2, 7).map((r) => [...r.querySelectorAll(".diff-ln")].map((c) => c.dataset.ln || "·").join("/") + " " + r.className.match(/diff-(add|del|context)/)[1])`),
    ["3/3 context", "4/· del", "5/· del", "·/4 add", "·/5 add"],
  );
  await waitFor("highlighted sides", () => js<boolean>(`!!document.querySelector('[data-diff-path="src/rota.ts"] .hljs-keyword')`));
  check("hunk headers drawn", await js<boolean>(`document.querySelector('[data-diff-path="src/rota.ts"] .diff-hunk')?.textContent.startsWith("@@ -1,")`));

  await diffGutter("src/rota.ts", "new", 5, 5);
  equal("a gutter click marks the added line", await markedRows(), ["src/rota.ts:new 5"]);
  await type("Log when the file is missing.");
  await clickButton("Add draft");
  await diffGutter("src/rota.ts", "old", 4, 5);
  equal("a drag on removed lines marks the old side", await markedRows(), ["src/rota.ts:old 4", "src/rota.ts:old 5"]);
  equal("the comment box quotes them", await js<string>(`document.querySelector("[data-comment-popover] blockquote")?.textContent ?? ""`), DQ.dropped);
  await themedShots("diff-1-gutter");
  await type("Why drop the error here?");
  await clickButton("Add draft");
  await selectPassage(DQ.audit, '[data-diff-path="src/audit.ts"] .diff-body');
  await clickButton("Comment");
  await type("Call it logAudit?");
  await clickButton("Add draft");
  await js(`document.querySelector('[aria-label="Comment on src/lib/dates.ts"]').scrollIntoView({ block: "center" })`);
  await clickLabelled("Comment on src/lib/dates.ts");
  await type("Why move this file?");
  await clickButton("Add draft");
  await waitFor("four diff threads stored", async () => stored().threads.length === 4 && (await queuedCount()) === 0);

  type DiffAnchor = { path: string; side?: string; startLine: number; endLine: number; quote: string };
  const anchorOf = (t: StoredThread) => t.anchor as unknown as DiffAnchor;
  equal(
    "stored anchors: path, side, lines, and the quote the server read",
    stored().threads.map((t) => [anchorOf(t).path, anchorOf(t).side ?? null, anchorOf(t).startLine, anchorOf(t).endLine, anchorOf(t).quote]),
    [
      ["src/rota.ts", "new", 5, 5, DQ.guard],
      ["src/rota.ts", "old", 4, 5, DQ.dropped],
      ["src/audit.ts", "new", 2, 2, "export function auditLine(who: string, what: string): string {"],
      ["src/lib/dates.ts", null, 0, 0, ""],
    ],
  );
  equal("rows of open threads are marked", await js<number>(`document.querySelectorAll(".diff-row.is-thread").length`), 4);
  equal(
    "the panel groups threads by file",
    await allTab().then(() => js<string[]>(`[...document.querySelectorAll("[data-threads-pinned] section h3")].map((h) => h.textContent)`)),
    ["src/lib/dates.ts", "src/audit.ts", "src/rota.ts"],
  );
  equal(
    "open-thread counts in the Files tree",
    await js<string[]>(`[...document.querySelectorAll("[data-tree-file]")].map((b) => b.dataset.treeFile + " " + (b.querySelector("[data-tree-open]")?.textContent ?? "0"))`),
    ["src/lib/dates.ts 1", "src/audit.ts 1", "src/rota.ts 2"],
  );
  equal(
    "each thread shows as a card in the diff",
    await js<number>(`document.querySelectorAll(".diff-review [data-inline-thread]").length`),
    4,
  );
  await themedShots("diff-2-threads");
  await narrowShots("diff-3-narrow", `document.querySelector('[data-diff-dock] button[aria-label="Files"]').click()`);

  await clickButton("Submit");
  let out = await ended(run, "Submit of the diff");
  const id = (quote: string) => stored().threads.find((t) => anchorOf(t).quote === quote)!.id;
  const ids = { guard: id(DQ.guard), dropped: id(DQ.dropped), audit: id("export function auditLine(who: string, what: string): string {"), file: id("") };
  const said = out.stdout.split("\n");
  check("round 1 names the review", said[0] === "Review of feature/rota (changes since main): round 1 submitted, 4 open threads", said[0]);
  for (const line of [
    `[${ids.audit}] src/audit.ts:2 (new): "export function auditLine(who: string, what: string): string {"`,
    `[${ids.file}] src/lib/dates.ts (whole file)`,
    `[${ids.dropped}] src/rota.ts:4-5 (old): "const text = await readFile(path, "utf8"); return text.split(",");"`,
    `[${ids.guard}] src/rota.ts:5 (new): "if (!text) return [];"`,
  ]) {
    check(`diff round 1 output has ${line.slice(0, 48)}…`, said.includes(line), out.stdout);
  }
  check("the Next line repeats roast diff main", out.stdout.includes("then run `roast diff main` again."), out.stdout);

  roastReply(ids.guard, "Added a warning.", false, name);
  roastReply(ids.dropped, "readFile's error now turns into an empty rota.", false, name);
  fs.writeFileSync(path.join(repo, "src", "rota.ts"), ROTA_EDITED);
  run = await startRoast([], "diff");
  await waitFor("the Code changed section", () =>
    allTab().then(() => js<boolean>(`[...document.querySelectorAll("[data-threads-pinned] section")].some((s) => s.querySelector("h3")?.textContent.includes("Code changed") && s.innerText.includes(${JSON.stringify(DQ.guard.trim())}))`)),
  );
  check("the changed card keeps the old place", ((await cardFor(DQ.guard.trim()))?.lines ?? "").includes("was src/rota.ts, line 5 (new)"));
  check("the old-side thread stays on its lines", (await cardFor("readFile(path"))?.lines === "lines 4–5 (old)", await cardFor("readFile(path"));
  await js(`document.querySelector("[data-stage]")?.scrollTo(0, 0)`);
  await clickButton("Show the code now", DQ.guard.trim());
  await waitFor("the flash on the new code", () => js<boolean>(`!!document.querySelector('[data-diff-path="src/rota.ts"] .diff-row.is-flash[data-new="5"]')`), 3000);
  await settle();
  check(
    "the link scrolled to the same spot in the new diff",
    await js<boolean>(`(() => { const r = document.querySelector('[data-diff-path="src/rota.ts"] .diff-row[data-new="5"]'); const b = r.getBoundingClientRect(); return b.top >= 60 && b.bottom <= innerHeight && r.textContent.includes("if (!text) {"); })()`),
  );
  await themedShots("diff-4-changed", "[data-threads-pinned] section");

  // Narrow: a click on a commented row focuses its card under the lines (no popover); the drawer groups by file and lists Code changed.
  await setViewport(420, 900);
  await waitFor("the narrow layout", () => js<boolean>(`!document.querySelector("[data-threads-pinned]") && !!document.querySelector("[data-threads-toggle]")`));
  const rowPoint = await js<{ x: number; y: number }>(
    `(() => { const r = document.querySelector('[data-diff-path="src/rota.ts"] .diff-row.diff-del[data-old="4"] .code-text'); r.scrollIntoView({ block: "center" }); const b = r.getBoundingClientRect(); return { x: b.left + 30, y: b.top + 8 }; })()`,
  );
  await clickAt(rowPoint.x, rowPoint.y);
  await waitFor("the diff thread's card focused", () => js<boolean>(`!!document.querySelector('[data-inline-thread="${ids.dropped}"][data-focused]')`));
  check("no popover for a thread with a card", (await popover()) === null);
  await shotHere("diff-5-narrow-card");
  await pressKey("Escape");
  const toggle = (await centreOf("[data-threads-toggle]"))!;
  await clickAt(toggle.x, toggle.y);
  await waitFor("the drawer", () => js<boolean>(`!!document.querySelector("[data-drawer]")`));
  await settle(); // it slides in
  await allTab();
  const headings = await js<string[]>(`[...document.querySelectorAll("[data-drawer] section h3")].map((h) => h.textContent)`);
  check("the drawer groups by file and lists Code changed", headings.includes("src/rota.ts") && headings.some((h) => h.includes("Code changed")), headings);
  await shotHere("diff-6-narrow-drawer");
  const link = await js<{ x: number; y: number }>(
    `(() => { const b = [...document.querySelectorAll("[data-drawer] button")].find((x) => x.textContent.includes("Show the code now")); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  await clickAt(link.x, link.y);
  await waitFor("the drawer closed", () => js<boolean>(`!document.querySelector("[data-drawer]")`));
  await waitFor("the changed thread's popover by the new code", async () => (await popover())?.id === ids.guard);
  check(
    "the new code is on screen",
    await js<boolean>(`(() => { const b = document.querySelector('[data-diff-path="src/rota.ts"] .diff-row[data-new="5"]').getBoundingClientRect(); return b.top >= 40 && b.bottom <= innerHeight; })()`),
  );
  await shotHere("diff-7-narrow-changed");
  await pressKey("Escape");
  await setViewport(1400, 1000);
  await waitFor("the wide layout", () => js<boolean>(`!!document.querySelector("[data-threads-pinned]")`));

  await replyTo(DQ.guard.trim(), "Good, thanks.");
  await waitFor("changes saved", async () => (await queuedCount()) === 0);
  await clickButton("Submit");
  out = await ended(run, "Submit of diff round 2");
  check(
    "round 2 names the changed thread",
    out.stdout.split("\n").includes(`[${ids.guard}] changed, was src/rota.ts:5 (new): "if (!text) return [];"`),
    out.stdout,
  );
  workDir = fileDir;
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- the diff view (phase B)
// Its own step: Split / Unified kept over a reload, word highlights, the
// Files tree (jump, Viewed tick, fold, footer), file steps in the dock,
// comments on old and new lines shown as cards under them (reply, resolve),
// next open thread, the whole-change comment, a 390 px screen, and a tick
// that goes when its file changes.

const FORM_MAIN = `export function SettingsForm({ user }: Props) {
  const api = useApi();
  const [name, setName] = useState(user.name);
  const [digest, setDigest] = useState(true);
  const save = () => api.save({ name, digest });

  return (
    <form className="settings">
      <button onClick={save}>Save</button>
    </form>
  );
}
`;
// Old line 4 pairs with new line 4 (one word changed); old 5 with new 5; new 6-9 have no old line (filler).
const FORM_BRANCH = `export function SettingsForm({ user }: Props) {
  const api = useApi();
  const [name, setName] = useState(user.name);
  const [digest, setDigest] = useState(user.digest);
  const dirty = name !== user.name || digest !== user.digest;
  const save = async () => {
    if (!dirty) return;
    await api.save({ name, digest });
  };

  return (
    <form className="settings">
      <button onClick={save} disabled={!dirty}>Save</button>
    </form>
  );
}
`;
const API_MAIN = `export const api = {
  async save(body: Settings) {
    return fetch("/api/settings", { method: "POST", body: JSON.stringify(body) });
  },
};
`;
const API_BRANCH = `export const api = {
  async save(body: Settings) {
    const res = await fetch("/api/settings", { method: "POST", body: JSON.stringify(body) });
    if (!res.ok) throw new Error(\`Save failed: \${res.status}\`);
  },
};
`;
const USER_MAIN = `export interface User {
  name: string;
}
`;
const USER_BRANCH = `export interface User {
  name: string;
  digest: boolean;
}
`;
const TOAST = `export function Toast({ text }: { text: string }) {
  return <div role="status">{text}</div>;
}
`;
// A long new file last: it reaches the stage's top by itself, so the diff gets no room after it (a short diff does: diffShort).
const ZONES = Array.from({ length: 70 }, (_, i) => `export const ZONE_${i + 1} = "zone-${i + 1}";`).join("\n") + "\n";

const layoutNow = () => js<string>(`document.querySelector(".diff-review")?.dataset.layout ?? ""`);
const fileStep = () => js<string>(`document.querySelector("[data-file-step]")?.textContent.replace(/\\s+/g, " ").trim() ?? ""`);
/** How far file `path`'s header is from the stage's top (px). */
const headFromTop = (path: string) =>
  js<number>(`(() => { const s = document.querySelector("[data-stage]").getBoundingClientRect(); const h = document.querySelector('section[data-diff-path="${path}"] .diff-file-head').getBoundingClientRect(); return Math.round(h.top - s.top); })()`);
const viewedFooter = () => js<string>(`document.querySelector("[data-viewed-count]")?.textContent.trim() ?? ""`);
/** The marked words under `root`: each run of marked pieces in a line, "-" on a removed line, "+" on an added one. */
const markedWords = (root: string) =>
  js<string[]>(
    `[...document.querySelectorAll('${root} .diff-row .code-text')].flatMap((ct) => { const sign = ct.closest(".diff-del") ? "-" : "+"; const out = []; let cur = null; for (const p of (ct.querySelector(".diff-code") ?? ct).children) { if (p.querySelector(".diff-word") || p.classList.contains("diff-word")) cur = (cur ?? "") + p.textContent; else if (cur !== null) { out.push(sign + cur); cur = null; } } if (cur !== null) out.push(sign + cur); return out; })`,
  );

async function diffView(): Promise<void> {
  step("16. The diff view: Split / Unified, word highlights, the Files tree, Viewed, file steps, cards under old and new lines, a phone");
  const fileDir = workDir;
  const repo = tempDir("roast-e2e-view-");
  fs.mkdirSync(path.join(repo, "src", "settings"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src", "ui"));
  fs.writeFileSync(path.join(repo, "src", "settings", "SettingsForm.tsx"), FORM_MAIN);
  fs.writeFileSync(path.join(repo, "src", "api.ts"), API_MAIN);
  fs.writeFileSync(path.join(repo, "src", "user.ts"), USER_MAIN);
  gitIn(repo, "init", "-q", "-b", "main");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "initial");
  gitIn(repo, "switch", "-q", "-c", "feature/settings-save");
  fs.writeFileSync(path.join(repo, "src", "settings", "SettingsForm.tsx"), FORM_BRANCH);
  fs.writeFileSync(path.join(repo, "src", "api.ts"), API_BRANCH);
  fs.writeFileSync(path.join(repo, "src", "user.ts"), USER_BRANCH);
  fs.writeFileSync(path.join(repo, "src", "ui", "Toast.tsx"), TOAST);
  fs.writeFileSync(path.join(repo, "src", "zones.ts"), ZONES);
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "save only when dirty");
  workDir = repo;
  reviewFile = "diff/feature~settings-save@main";
  await setViewport(1440, 900);
  // A clean slate: Split, nothing viewed.
  await js(`(() => { try { localStorage.removeItem("roast-diff-layout"); localStorage.removeItem("roast-diff-viewed"); localStorage.removeItem("roast-diff-wrap"); } catch {} })()`);

  // The tab moves to the new review by itself (a reload now would first show the last review's cached state).
  let run = await startRoast([], "diff");
  await waitText("the diff review", "feature/settings-save: changes since main");
  await waitFor("five files drawn", () => js<boolean>(`document.querySelectorAll("section[data-diff-path]").length === 5`));
  const order = ["src/settings/SettingsForm.tsx", "src/ui/Toast.tsx", "src/api.ts", "src/user.ts", "src/zones.ts"];
  equal("files in the tree's order", await js<string[]>(`[...document.querySelectorAll("section[data-diff-path]")].map((s) => s.dataset.diffPath)`), order);
  equal("the tree rows", await js<string[]>(`[...document.querySelectorAll("[data-file-tree] li")].map((li) => li.textContent.trim())`), ["src", "settings", "SettingsForm.tsx", "ui", "Toast.tsx", "api.ts", "user.ts", "zones.ts"]);
  equal("Split by default", await layoutNow(), "split");
  check("a long last file: no room added after it", await js<boolean>(`!document.querySelector("[data-diff-tail]")`));
  check("the file name is bold in its header", await js<boolean>(`document.querySelector('section[data-diff-path="src/api.ts"] .diff-file-head strong')?.textContent === "api.ts"`));
  check("a new file says so", await js<boolean>(`document.querySelector('section[data-diff-path="src/ui/Toast.tsx"] [data-file-badge]')?.textContent === "new"`));
  check(
    "the content keeps clear of the open Files panel",
    await js<boolean>(`(() => { const p = document.querySelector('[data-floating-panel="Files"][data-state="open"]').getBoundingClientRect(); const h = document.querySelector(".diff-file-head").getBoundingClientRect(); return h.left >= p.right; })()`),
  );

  // Split: pairs side by side, filler where a side has no line, every row level.
  const form = `section[data-diff-path="src/settings/SettingsForm.tsx"]`;
  equal(
    "split rows: old | new, ~ for filler",
    await js<string[]>(
      `[...document.querySelectorAll('${form} .diff-split-row')].map((r) => [...r.children].map((c) => c.classList.contains("diff-filler") ? "~" : (c.dataset.old ?? c.dataset.new) + c.className.match(/diff-(add|del|context)/)[1][0]).join(" | "))`,
    ),
    ["1c | 1c", "2c | 2c", "3c | 3c", "4d | 4a", "5d | 5a", "~ | 6a", "~ | 7a", "~ | 8a", "~ | 9a", "6c | 10c", "7c | 11c", "8c | 12c", "9d | 13a", "10c | 14c", "11c | 15c", "12c | 16c"],
  );
  check(
    "both halves of every split row are the same height",
    await js<boolean>(`[...document.querySelectorAll('${form} .diff-split-row')].every((r) => { const [a, b] = [...r.children].map((c) => c.getBoundingClientRect()); return Math.abs(a.height - b.height) < 0.5 && Math.abs(a.top - b.top) < 0.5; })`),
  );
  check("filler is hatched", await js<boolean>(`getComputedStyle(document.querySelector('${form} .diff-filler')).backgroundImage.includes("repeating-linear-gradient")`));
  check("hunk header drawn across", await js<boolean>(`document.querySelector('${form} .diff-hunk')?.textContent.startsWith("@@ -1,12 +1,16 @@")`));
  await waitFor("highlighted sides", () => js<boolean>(`!!document.querySelector('${form} .hljs-keyword')`));
  equal("word highlights on the changed pairs", await markedWords(form), ["-true", "+user.digest", "+disabled={!dirty}"]);
  check(
    "a changed pair's marks sit on one split row",
    await js<boolean>(`(() => { const r = document.querySelector('${form} .diff-row[data-old="4"]').parentElement; return r.classList.contains("diff-split-row") && !!r.querySelector('.diff-del .diff-word') && !!r.querySelector('.diff-add .diff-word'); })()`),
  );
  check("marks keep the syntax colours inside them", await js<boolean>(`!!document.querySelector('${form} .diff-del .diff-word .hljs-literal')`));
  equal(
    "a rewritten line gets no word marks",
    await js<number>(`document.querySelectorAll('${form} .diff-row[data-old="5"] .diff-word').length`),
    0,
  );
  await themedShots("diffview-1-split");

  // Unified, kept over a reload; then Split again, kept too.
  await clickLabelled("Unified", '[data-diff-layout] [data-view="unified"]');
  await waitFor("unified", async () => (await layoutNow()) === "unified");
  check("no split rows in Unified", await js<boolean>(`!document.querySelector(".diff-split-row")`));
  equal("word highlights in Unified too", await markedWords(form), ["-true", "+user.digest", "+disabled={!dirty}"]);
  await cdp.send("Page.reload");
  await waitFor("five files after a reload", () => js<boolean>(`document.querySelectorAll("section[data-diff-path]").length === 5`));
  equal("Unified kept over a reload", await layoutNow(), "unified");
  await themedShots("diffview-2-unified");
  await clickLabelled("Split", '[data-diff-layout] [data-view="split"]');
  await waitFor("split", async () => (await layoutNow()) === "split");
  await cdp.send("Page.reload");
  await waitFor("five files after a reload", () => js<boolean>(`document.querySelectorAll("section[data-diff-path]").length === 5`));
  equal("Split kept over a reload", await layoutNow(), "split");

  // The Files tree jumps; the dock steps file by file.
  equal("the dock starts on the first file", await fileStep(), "1 / 5");
  await clickSel('[data-tree-file="src/api.ts"]');
  await settle();
  equal("the tree jumps to a file: its header at the top", await headFromTop("src/api.ts"), 0);
  equal("the dock follows", await fileStep(), "3 / 5");
  check("the tree marks the current file", await js<boolean>(`document.querySelector('[data-tree-file="src/api.ts"]').getAttribute("aria-current") === "true"`));
  await clickLabelled("Previous file", '[data-diff-dock] button[aria-label="Previous file"]');
  await settle();
  equal("previous file", await fileStep(), "2 / 5");
  equal("its header at the top", await headFromTop("src/ui/Toast.tsx"), 0);
  await clickLabelled("Next file", '[data-diff-dock] button[aria-label="Next file"]');
  await settle();
  equal("next file", await fileStep(), "3 / 5");
  equal("its header at the top", await headFromTop("src/api.ts"), 0);

  // Viewed: ticks, folds, the tree's tick, the footer; kept over a reload; the chevron opens it again.
  equal("nothing viewed yet", await viewedFooter(), "0 of 5 viewed");
  await clickSel('section[data-diff-path="src/user.ts"] [data-viewed-tick]');
  await waitFor("user.ts folded", () => js<boolean>(`document.querySelector('section[data-diff-path="src/user.ts"]').hasAttribute("data-folded")`));
  check("a folded file draws no rows", await js<boolean>(`!document.querySelector('section[data-diff-path="src/user.ts"] .diff-body')`));
  check("the tree ticks it", await js<boolean>(`!!document.querySelector('[data-tree-file="src/user.ts"] [data-tree-viewed]')`));
  equal("the footer counts it", await viewedFooter(), "1 of 5 viewed");
  await clickSel('section[data-diff-path="src/api.ts"] [data-viewed-tick]');
  await waitFor("2 of 5", async () => (await viewedFooter()) === "2 of 5 viewed");
  await cdp.send("Page.reload");
  await waitFor("five files after a reload", () => js<boolean>(`document.querySelectorAll("section[data-diff-path]").length === 5`));
  equal("ticks kept over a reload", await viewedFooter(), "2 of 5 viewed");
  check("viewed files start folded", await js<boolean>(`["src/user.ts", "src/api.ts"].every((p) => document.querySelector('section[data-diff-path="' + p + '"]').hasAttribute("data-folded"))`));
  await clickLabelled("Show src/api.ts");
  await waitFor("api.ts open again", () => js<boolean>(`!!document.querySelector('section[data-diff-path="src/api.ts"] .diff-body')`));
  check("still ticked", await js<boolean>(`document.querySelector('section[data-diff-path="src/api.ts"] [data-viewed-tick]').checked`));
  await themedShots("diffview-3-viewed");

  // Comments on an old line and a new line in Split: cards under their side; reply and resolve in the card.
  await diffGutter("src/settings/SettingsForm.tsx", "old", 5, 5);
  await type("Why not keep this sync?");
  await clickButton("Add draft");
  await diffGutter("src/settings/SettingsForm.tsx", "new", 8, 8);
  await type("No error handling. What does the user see if this throws?");
  await clickButton("Add draft");
  await waitFor("two threads stored", async () => stored().threads.length === 2 && (await queuedCount()) === 0);
  const sides = stored().threads.map((t) => [(t.anchor as unknown as { side: string }).side, t.anchor!.startLine]);
  equal("stored on the old and the new side", sides, [["old", 5], ["new", 8]]);
  const [oldT, newT] = stored().threads.map((t) => t.id) as [string, string];
  const cardSide = (id: string) =>
    js<string>(`(() => { const c = document.querySelector('[data-inline-thread="${id}"]'); const cell = c?.closest(".diff-cards"); if (!cell) return "none"; const row = cell.parentElement; return row.classList.contains("diff-split-cards") ? ([...row.children].indexOf(cell) === 0 ? "left" : "right") : "unified"; })()`);
  equal("the old-side card sits under the left side", await cardSide(oldT), "left");
  equal("the new-side card sits under the right side", await cardSide(newT), "right");
  check(
    "the card comes right after its line",
    await js<boolean>(`(() => { const cell = document.querySelector('[data-inline-thread="${newT}"]').closest(".diff-split-cards"); return cell.previousElementSibling.querySelector('[data-side="new"]')?.dataset.new === "8"; })()`),
  );
  check("the card says where", (await js<string>(`document.querySelector('[data-inline-thread="${oldT}"] [data-where]')?.textContent ?? ""`)).includes("line 5 (old)"));
  check("no popover for a new diff thread", (await popover()) === null);
  await themedShots("diffview-4-cards");
  const inCard = (id: string) => `() => document.querySelector('[data-inline-thread="${id}"]')`;
  const reply = await js<{ x: number; y: number }>(`(${FIND_BUTTON})(${inCard(newT)}, "Reply…")`);
  await clickAt(reply.x, reply.y);
  await type("Also: keep the form dirty.");
  await pressEnter();
  await waitFor("the reply in the card", () => js<boolean>(`document.querySelector('[data-inline-thread="${newT}"]')?.innerText.includes("Also: keep the form dirty.")`));
  const resolve = await js<{ x: number; y: number }>(`(${FIND_BUTTON})(${inCard(oldT)}, "Resolve")`);
  await clickAt(resolve.x, resolve.y);
  await waitFor("the resolved card folds to a line", () => js<boolean>(`!!document.querySelector('[data-inline-thread="${oldT}"][data-folded]')`));
  await waitFor("resolved stored", async () => stored().threads.find((t) => t.id === oldT)?.state === "resolved" && (await queuedCount()) === 0);

  // Next open thread from the dock; the whole-change comment box.
  await js(`document.querySelector("[data-stage]").scrollTo(0, 0)`);
  await js(`document.activeElement?.blur()`);
  await clickLabelled("Next open thread", '[data-diff-dock] button[aria-label="Next open thread"]');
  await waitFor("the open thread's card focused", () => js<boolean>(`!!document.querySelector('[data-inline-thread="${newT}"][data-focused]')`));
  await clickLabelled("Comment on the whole change", '[data-diff-dock] button[aria-label="Comment on the whole change"]');
  await waitFor("the whole-change box in the Threads panel", () => js<boolean>(`!!document.activeElement?.closest("[data-threads-pinned]") && document.activeElement.tagName === "TEXTAREA"`));
  await pressKey("Escape");

  // A phone: Unified whatever the setting, the Files panel from the dock, a compact dock.
  await setViewport(390, 844);
  await waitFor("unified on a phone", async () => (await layoutNow()) === "unified");
  check("no Split / Unified switch on a phone", await js<boolean>(`!document.querySelector("[data-diff-layout]")`));
  check("no Files panel until asked", await js<boolean>(`!document.querySelector('[data-floating-panel="Files"]')`));
  // Two rows at most: the diff's own controls, then the review's group (Comment, theme, Threads, Submit).
  check("the dock fits the screen", await js<boolean>(`(() => { const d = document.querySelector("[data-diff-dock]").getBoundingClientRect(); return d.left >= 0 && d.right <= innerWidth && d.height <= 96; })()`));
  check("nothing scrolls sideways", await js<boolean>(`document.documentElement.scrollWidth <= innerWidth && document.querySelector("[data-stage]").scrollWidth <= innerWidth`));
  await clickLabelled("Files", '[data-diff-dock] button[aria-label="Files"]');
  await waitFor("the Files panel", () => js<boolean>(`!!document.querySelector('[data-floating-panel="Files"][data-state="open"]')`));
  await shotHere("diffview-5-phone-files");
  await clickSel('[data-tree-file="src/ui/Toast.tsx"]');
  await waitFor("the panel closes after a jump", () => js<boolean>(`!document.querySelector('[data-floating-panel="Files"]')`));
  await settle();
  equal("the phone jumped to the file", await headFromTop("src/ui/Toast.tsx"), 0);
  await shotHere("diffview-6-phone");
  await setViewport(1440, 900);
  await waitFor("split again on a wide screen", async () => (await layoutNow()) === "split");

  // A new round where api.ts changed: its tick goes, user.ts keeps its.
  await stop(run.child);
  await ended(run, "SIGTERM");
  fs.writeFileSync(path.join(repo, "src", "api.ts"), API_BRANCH.replace("Save failed", "Saving failed"));
  run = await startRoast([], "diff");
  await cdp.send("Page.reload");
  await waitFor("five files again", () => js<boolean>(`document.querySelectorAll("section[data-diff-path]").length === 5`));
  await waitFor("the changed file un-ticked", async () => (await viewedFooter()) === "1 of 5 viewed");
  check("api.ts open and un-ticked", await js<boolean>(`(() => { const s = document.querySelector('section[data-diff-path="src/api.ts"]'); return !s.hasAttribute("data-folded") && !s.querySelector("[data-viewed-tick]").checked; })()`));
  check("user.ts still ticked and folded", await js<boolean>(`document.querySelector('section[data-diff-path="src/user.ts"]').hasAttribute("data-folded")`));
  await stop(run.child);
  await ended(run, "SIGTERM");
  await js(`(() => { try { localStorage.removeItem("roast-diff-layout"); localStorage.removeItem("roast-diff-viewed"); localStorage.removeItem("roast-diff-wrap"); } catch {} })()`);
  await setViewport(1400, 1000);
  workDir = fileDir;
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- a short diff, long lines
// Its own step: a diff shorter than the stage (every file's header still
// reaches the stage's top, from the dock and the tree, with no more room
// after the last file than that takes), long lines that don't wrap by default
// (each Split side scrolls sideways on its own, rows stay level, cards stay
// put; Unified scrolls as one), Wrap lines kept over a reload, a phone that
// wraps, and comments on a long line in both modes.

const ROUTE_TAIL = ` stops: ["quay", "market", "bridge", "mill", "chapel", "lighthouse", "ferry", "dunes", "orchard", "museum", "station", "harbour"], every: 20, lit: true,`;
const ROUTE_MAIN = `export const ROUTE = {
  name: "harbour loop",
  plan: { note: "first draft",${ROUTE_TAIL} tail: "lanternend" },
  start: "18:00",
};
`;
const ROUTE_BRANCH = `export const ROUTE = {
  name: "harbour loop",
  plan: { note: "second draft",${ROUTE_TAIL} tail: "beaconend" },
  start: "18:30",
};
`;
const STOPS_MAIN = `export const STOPS = 12;
export const LOOP = true;
`;
const STOPS_BRANCH = `export const STOPS = 14;
export const LOOP = true;
`;
const HINT = `export const HINT = "Bring a torch.";
`;

const ROUTE_SEL = `section[data-diff-path="src/route.ts"]`;
/** The long line's code on one side of src/route.ts. */
const longCode = (side: "old" | "new") => `document.querySelector('${ROUTE_SEL} .diff-row.${side === "old" ? "diff-del" : "diff-add"}[data-${side}="3"] .diff-code')`;
const wrapNow = () => js<string>(`document.querySelector(".diff-review")?.dataset.wrap ?? ""`);
/** Every split row of route.ts: its two halves the same height and level. */
const splitLevel = () =>
  js<boolean>(`[...document.querySelectorAll('${ROUTE_SEL} .diff-split-row')].every((r) => { const [a, b] = [...r.children].map((c) => c.getBoundingClientRect()); return Math.abs(a.height - b.height) < 0.5 && Math.abs(a.top - b.top) < 0.5; })`);
/** The long row's height against a short row's (route.ts line 1). */
const rowHeights = () =>
  js<{ long: number; short: number }>(`(() => { const h = (sel) => document.querySelector('${ROUTE_SEL} ' + sel).getBoundingClientRect().height; return { long: h('.diff-row.diff-add[data-new="3"]'), short: h('.diff-row[data-new="1"]') }; })()`);
/** The middle of a long line's visible code, in viewport pixels. */
const longPoint = (side: "old" | "new") =>
  js<{ x: number; y: number }>(`(() => { const t = ${longCode(side)}.parentElement; t.scrollIntoView({ block: "center" }); const r = t.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const codeLeft = (side: "old" | "new") => js<number>(`${longCode(side)}.getBoundingClientRect().left`);

async function diffShort(): Promise<void> {
  step("16b. A short diff and long lines: every header reaches the top; no wrap by default (sides scroll on their own, rows level, cards stay); Wrap lines kept; comments on a long line in both modes");
  const fileDir = workDir;
  const repo = tempDir("roast-e2e-short-");
  fs.mkdirSync(path.join(repo, "src"));
  fs.writeFileSync(path.join(repo, "src", "route.ts"), ROUTE_MAIN);
  fs.writeFileSync(path.join(repo, "src", "stops.ts"), STOPS_MAIN);
  gitIn(repo, "init", "-q", "-b", "main");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "initial");
  gitIn(repo, "switch", "-q", "-c", "feature/short-lines");
  fs.writeFileSync(path.join(repo, "src", "route.ts"), ROUTE_BRANCH);
  fs.writeFileSync(path.join(repo, "src", "stops.ts"), STOPS_BRANCH);
  fs.writeFileSync(path.join(repo, "src", "hint.ts"), HINT);
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "later start");
  workDir = repo;
  reviewFile = "diff/feature~short-lines@main";
  await setViewport(1440, 900);
  await js(`(() => { try { localStorage.removeItem("roast-diff-layout"); localStorage.removeItem("roast-diff-viewed"); localStorage.removeItem("roast-diff-wrap"); } catch {} })()`);

  let run = await startRoast([], "diff");
  if (!(await js<string>(`location.href`)).startsWith(`http://127.0.0.1:${reviewPort}/`)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the short diff", "feature/short-lines: changes since main");
  await waitFor("three files drawn", () => js<boolean>(`document.querySelectorAll("section[data-diff-path]").length === 3`));
  const order = await js<string[]>(`[...document.querySelectorAll("section[data-diff-path]")].map((s) => s.dataset.diffPath)`);
  equal("three short files", [...order].sort(), ["src/hint.ts", "src/route.ts", "src/stops.ts"]);
  const stage = () => js<{ h: number; top: number; max: number; wide: boolean }>(`(() => { const s = document.querySelector("[data-stage]"); return { h: s.clientHeight, top: s.scrollTop, max: s.scrollHeight - s.clientHeight, wide: s.scrollWidth > s.clientWidth }; })()`);
  const filesH = await js<number>(`document.querySelector(".diff-files").getBoundingClientRect().height`);
  check("the whole diff is shorter than the stage", filesH < (await stage()).h, { filesH });
  const tail = await js<number>(`document.querySelector("[data-diff-tail]")?.offsetHeight ?? 0`);
  check("room after the last file, less than a stage", tail > 0 && tail < (await stage()).h, { tail });

  // The dock's Next file: each file's header to the stage's top, the last one too.
  equal("the dock starts on the first file", await fileStep(), "1 / 3");
  for (let i = 1; i < order.length; i++) {
    await clickLabelled("Next file", '[data-diff-dock] button[aria-label="Next file"]');
    await settle();
    equal(`next file: ${order[i]} at the top`, await headFromTop(order[i]!), 0);
    equal("the dock follows", await fileStep(), `${i + 1} / 3`);
  }
  const atEnd = await stage();
  check("the last header at the top is as far as the stage scrolls: no extra room", Math.abs(atEnd.max - atEnd.top) <= 1, atEnd);
  // The tree: any file, in any order.
  for (const p of [order[0]!, order[2]!, order[1]!]) {
    await clickSel(`[data-tree-file="${p}"]`);
    await settle();
    equal(`the tree jumps to ${p}: its header at the top`, await headFromTop(p), 0);
  }

  // Long lines don't wrap: one line each, level halves, each side scrolls sideways on its own.
  equal("no wrap by default", await wrapNow(), "off");
  check("the Wrap lines button is off", await js<boolean>(`document.querySelector("[data-diff-wrap]").getAttribute("aria-pressed") === "false"`));
  let h = await rowHeights();
  check("the long line stays on one line", Math.abs(h.long - h.short) < 0.5, h);
  check("split rows stay level", await splitLevel());
  check("the long lines run past their sides", await js<boolean>(`[${longCode("old")}, ${longCode("new")}].every((c) => c.offsetWidth > c.parentElement.clientWidth)`));
  equal("a scrollbar under each side", await js<string[]>(`[...document.querySelectorAll('${ROUTE_SEL} [data-xbar-side]')].map((c) => c.dataset.xbarSide)`), ["old", "new"]);
  check("the stage itself never scrolls sideways", !(await stage()).wide);
  await waitFor("highlighted sides", () => js<boolean>(`!!document.querySelector('${ROUTE_SEL} .hljs-keyword')`));
  check("word highlights in a line that doesn't wrap", await js<boolean>(`!!${longCode("old")}.querySelector(".diff-word") && !!${longCode("new")}.querySelector(".diff-word")`));

  // A gutter comment on the long new line: its card under the right side.
  await diffGutter("src/route.ts", "new", 3, 3);
  await type("Split this object over lines?");
  await clickButton("Add draft");
  await waitFor("the long-line thread stored", async () => stored().threads.length === 1 && (await queuedCount()) === 0);
  const gutterT = stored().threads[0]!;
  equal("on the new side, line 3", [(gutterT.anchor as unknown as { side: string }).side, gutterT.anchor!.startLine], ["new", 3]);
  await waitFor("its card", () => js<boolean>(`!!document.querySelector('[data-inline-thread="${gutterT.id}"]')`));
  const cardBox = () => js<{ left: number; top: number }>(`(() => { const r = document.querySelector('[data-inline-thread="${gutterT.id}"]').getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top) }; })()`);
  const rowTop = () => js<number>(`Math.round(document.querySelector('${ROUTE_SEL} .diff-row.diff-add[data-new="3"]').getBoundingClientRect().top)`);

  // A sideways swipe over the old side moves the old code only; the new side, the rows and the card stay.
  const at = await longPoint("old");
  await settle();
  const before = { old: await codeLeft("old"), new: await codeLeft("new"), card: await cardBox(), row: await rowTop() };
  await wheelAt(at.x, at.y, 240, 0);
  await waitFor("the old side moved", async () => (await codeLeft("old")) < before.old - 200);
  equal("the old side moved by the swipe", Math.round(before.old - (await codeLeft("old"))), 240);
  equal("the new side stayed", await codeLeft("new"), before.new);
  equal("the card stayed", await cardBox(), before.card);
  equal("the rows stayed", await rowTop(), before.row);
  equal("its scrollbar followed", await js<number>(`Math.round(document.querySelector('${ROUTE_SEL} [data-xbar-side="old"] .diff-xscroll').scrollLeft)`), 240);
  check("rows still level after the swipe", await splitLevel());
  // The new side, to its far end: the line's end comes into view.
  await wheelAt(at.x + 400, at.y, 5000, 0);
  await waitFor("the new side at its end", async () => (await codeLeft("new")) < before.new - 200);
  check(
    "the end of the long new line shows inside its side",
    await js<boolean>(`(() => { const c = ${longCode("new")}; const box = c.parentElement.getBoundingClientRect(); const end = c.getBoundingClientRect().right; return end <= box.right + 1 && end > box.left + 40; })()`),
  );
  equal("the card still stayed", await cardBox(), before.card);
  const leftNow = await codeLeft("old");
  await wheelAt(at.x, at.y, 0, -100, 8); // Shift + a plain wheel
  await waitFor("Shift + wheel scrolls sideways too", async () => (await codeLeft("old")) > leftNow, 3000);

  // A selection comment on the part that was out of view.
  await selectPassage("beaconend", `${ROUTE_SEL} .diff-body`);
  await clickButton("Comment");
  await type("Why rename the tail?");
  await clickButton("Add draft");
  await waitFor("the selection thread stored", async () => stored().threads.length === 2 && (await queuedCount()) === 0);
  const selT = stored().threads[1]!;
  equal("a selection in the scrolled part: the long new line", [(selT.anchor as unknown as { side: string }).side, selT.anchor!.startLine, selT.anchor!.quote.includes("beaconend")], ["new", 3, true]);
  await themedShots("diffshort-1-nowrap");

  // Unified: the file scrolls as one (the removed and the added line together).
  await clickLabelled("Unified", '[data-diff-layout] [data-view="unified"]');
  await waitFor("unified", async () => (await layoutNow()) === "unified");
  equal("one scrollbar in Unified", await js<number>(`document.querySelectorAll('${ROUTE_SEL} [data-xbar-side]').length`), 1);
  const u = await longPoint("new");
  await settle();
  const ub = { old: await codeLeft("old"), new: await codeLeft("new") };
  await wheelAt(u.x, u.y, 160, 0);
  await waitFor("unified moved", async () => (await codeLeft("new")) < ub.new - 100);
  equal("the removed and the added line move together", Math.round(ub.old - (await codeLeft("old"))), Math.round(ub.new - (await codeLeft("new"))));
  await clickLabelled("Split", '[data-diff-layout] [data-view="split"]');
  await waitFor("split", async () => (await layoutNow()) === "split");

  // Wrap lines: the long line wraps, the halves stay level, no scrollbars; kept over a reload.
  await clickLabelled("Wrap lines", "[data-diff-wrap]");
  await waitFor("wrapping", async () => (await wrapNow()) === "on");
  h = await rowHeights();
  check("the long line wraps", h.long > h.short * 2, h);
  check("split rows still level when wrapping", await splitLevel());
  check("no sideways scrollbars when wrapping", await js<boolean>(`!document.querySelector("[data-xbar]")`));
  await cdp.send("Page.reload");
  await waitFor("three files after a reload", () => js<boolean>(`document.querySelectorAll("section[data-diff-path]").length === 3`));
  equal("Wrap lines kept over a reload", await wrapNow(), "on");
  check("the button says so", await js<boolean>(`document.querySelector("[data-diff-wrap]").getAttribute("aria-pressed") === "true"`));
  // A comment on the wrapped long line (the old side's end).
  await selectPassage("lanternend", `${ROUTE_SEL} .diff-body`);
  await clickButton("Comment");
  await type("Keep the lantern name?");
  await clickButton("Add draft");
  await waitFor("the wrapped-line thread stored", async () => stored().threads.length === 3 && (await queuedCount()) === 0);
  const wrapT = stored().threads[2]!;
  equal("a selection on a wrapped line: the long old line", [(wrapT.anchor as unknown as { side: string }).side, wrapT.anchor!.startLine], ["old", 3]);
  check("its card shows under the left side", await js<boolean>(`(() => { const cell = document.querySelector('[data-inline-thread="${wrapT.id}"]')?.closest(".diff-cards"); return !!cell && [...cell.parentElement.children].indexOf(cell) === 0; })()`));
  await themedShots("diffshort-2-wrap");
  await clickLabelled("Wrap lines", "[data-diff-wrap]");
  await waitFor("not wrapping", async () => (await wrapNow()) === "off");
  await cdp.send("Page.reload");
  await waitFor("three files after a reload", () => js<boolean>(`document.querySelectorAll("section[data-diff-path]").length === 3`));
  equal("no wrap kept over a reload", await wrapNow(), "off");

  // A phone wraps by default (nothing chosen yet).
  await js(`(() => { try { localStorage.removeItem("roast-diff-wrap"); } catch {} })()`);
  await cdp.send("Page.reload");
  await waitFor("three files after a reload", () => js<boolean>(`document.querySelectorAll("section[data-diff-path]").length === 3`));
  await setViewport(390, 844);
  await waitFor("a phone wraps", async () => (await wrapNow()) === "on");
  check("nothing scrolls sideways on a phone", await js<boolean>(`document.documentElement.scrollWidth <= innerWidth && document.querySelector("[data-stage]").scrollWidth <= innerWidth`));
  check("the phone's dock fits the screen", await js<boolean>(`(() => { const d = document.querySelector("[data-diff-dock]").getBoundingClientRect(); return d.left >= 0 && d.right <= innerWidth && d.height <= 96; })()`));
  await setViewport(1440, 900);
  await waitFor("no wrap again on a wide screen", async () => (await wrapNow()) === "off");

  await stop(run.child);
  await ended(run, "SIGTERM");
  await js(`(() => { try { localStorage.removeItem("roast-diff-layout"); localStorage.removeItem("roast-diff-viewed"); localStorage.removeItem("roast-diff-wrap"); } catch {} })()`);
  await setViewport(1400, 1000);
  workDir = fileDir;
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- cuts

const CUT_DOC = `# Lantern Walk Notes

Meet at the tram stop at half past six.

An old paragraph about wax candles that nobody needs any more.

Bring a warm coat and a torch.

The route list repeats the map and can go.
`;
const CUT_CODE = `export function total(costs: number[]): number {
  // debug: console.log(costs);
  console.log(costs.length);
  return costs.reduce((a, b) => a + b, 0);
}
`;
const CUT_MAIN = `export function greet(name: string): string {
  return "Hello, " + name;
}
`;
const CUT_BRANCH = `export function greet(name: string): string {
  console.log("greeting", name);
  return "Hello, " + name;
}
`;

/** True when the card's quoted passage is drawn struck through, with a Cut badge. */
const cutCard = (quote: string) =>
  js<{ badge: boolean; struck: boolean; bubbles: number } | null>(
    fn(
      `(quote) => {
        const c = [...document.querySelectorAll('article[id^="thread-"]')].find((x) => x.querySelector("blockquote")?.textContent.includes(quote));
        if (!c) return null;
        const q = c.querySelector("blockquote");
        return { badge: !!c.querySelector("[data-cut-badge]"), struck: getComputedStyle(q).textDecorationLine.includes("line-through"), bubbles: c.querySelectorAll("ul > li p").length };
      }`,
      quote,
    ),
  );

/**
 * Cuts: Cut cuts at once (struck through, a draft), then offers an optional
 * note: on a selection (markdown: Esc keeps it with no note, a note with
 * Enter, Undo drops one, a double-click cuts once), in the code gutter's box
 * with a note, on a new diff line, and on PDF text. Faint once resolved; the
 * output says `, cut:` and prints a note only when there is one.
 */
async function cuts(): Promise<void> {
  step("16. Cuts: Cut cuts at once, the note is optional after (Esc, Enter, Undo); markdown, code gutter, a diff line and PDF text; faint once resolved; the output says cut");
  const fileDir = workDir;

  // Markdown: select, Cut. The cut is made at once (struck through, a draft
  // with no note); its note box opens focused, and Esc keeps the cut as is.
  reviewFile = "cuts.md";
  fs.writeFileSync(path.join(workDir, "cuts.md"), CUT_DOC);
  let run = await startRoast([], "cuts.md");
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the cuts doc", "An old paragraph about wax candles");
  const para = "An old paragraph about wax candles that nobody needs any more.";
  await selectPassage(para);
  await waitFor("the selection offers Comment and Cut", () => js<boolean>(`(() => { const b = [...document.querySelectorAll("[data-comment-popover] button")].map((x) => x.textContent.trim()); return b.includes("Comment") && b.includes("Cut"); })()`));
  await clickButton("Cut");
  equal("struck through at once", await layer("roast-cut-focus"), [para]);
  await waitFor("the cut's note box, focused", () => js<boolean>(`!!document.activeElement?.closest("[data-cut-popover]") && document.activeElement.tagName === "TEXTAREA"`));
  equal("the note is optional", await js<string>(`document.activeElement.placeholder`), "Add a note (optional)");
  await waitFor("the cut stored before any note", async () => stored().threads.length === 1 && (await queuedCount()) === 0);
  const mdCut = stored().threads[0]! as StoredThread & { kind?: string };
  equal("a draft cut with no note", [mdCut.kind, mdCut.anchor?.quote, mdCut.messages.map((m) => [m.text, m.status])], ["cut", para, [["", "draft"]]]);
  await pressKey("Escape");
  await waitFor("Esc closes the note box", () => js<boolean>(`!document.querySelector("[data-cut-popover]")`));
  await sleep(300);
  equal("Esc keeps the cut, with no note", stored().threads.map((t) => t.messages.map((m) => m.text)), [[""]]);
  equal("still struck through", await layer("roast-cut-focus"), [para]);
  const mdCard = await cutCard("An old paragraph");
  check("its card: a Cut badge, the passage struck, no empty bubble", !!mdCard && mdCard.badge && mdCard.struck && mdCard.bubbles === 0, mdCard);
  check("its card offers Add note", await js<boolean>(`(${FIND_BUTTON})(${CARD("An old paragraph")}, "Add note") !== null`));

  // Cut, a note, Enter: the note goes on the cut.
  const other = "The route list repeats the map and can go.";
  await selectPassage(other);
  await clickButton("Cut");
  await waitFor("the note box", () => js<boolean>(`!!document.activeElement?.closest("[data-cut-popover]")`));
  await type("Repeats the map.");
  await pressEnter();
  await waitFor("the note box closed", () => js<boolean>(`!document.querySelector("[data-cut-popover]")`));
  await waitFor("the note stored", async () => stored().threads.length === 2 && (await queuedCount()) === 0 && stored().threads[1]!.messages[0]!.text === "Repeats the map.");
  const notedCut = stored().threads[1]! as StoredThread & { kind?: string };
  equal("a cut with a note", [notedCut.kind, notedCut.anchor?.quote, notedCut.messages.map((m) => [m.text, m.status])], ["cut", other, [["Repeats the map.", "draft"]]]);

  // A fast double-click cuts once; Undo drops the cut and its strike.
  const coat = "Bring a warm coat and a torch.";
  await selectPassage(coat);
  await doubleClickButton("Cut");
  await waitFor("the note box after a double-click", () => js<boolean>(`!!document.querySelector("[data-cut-popover] textarea")`));
  await waitFor("the note box, still focused", () => js<boolean>(`!!document.activeElement?.closest("[data-cut-popover]")`));
  await waitFor("the third cut stored", async () => stored().threads.length === 3 && (await queuedCount()) === 0);
  await sleep(300);
  equal("a double-click cuts once", stored().threads.filter((t) => t.anchor?.quote === coat).length, 1);
  check("struck through", (await layer("roast-cut-focus")).includes(coat));
  await clickButton("Undo");
  await waitFor("Undo closes the note box", () => js<boolean>(`!document.querySelector("[data-cut-popover]")`));
  await waitFor("Undo deletes the cut", async () => stored().threads.length === 2 && (await queuedCount()) === 0);
  check("and its strike", ![...(await layer("roast-cut")), ...(await layer("roast-cut-focus"))].includes(coat));
  // Undo right on the heels of Cut, while the cut may still be on its way.
  await selectPassage(coat);
  await clickButton("Cut");
  await waitFor("Undo, straight away", () =>
    js<boolean>(`(() => { const b = [...document.querySelectorAll("[data-cut-popover] button")].find((x) => x.textContent.trim() === "Undo"); b?.click(); return !!b; })()`),
  );
  await sleep(500);
  await waitFor("a quick Undo leaves no cut", async () => stored().threads.length === 2 && (await queuedCount()) === 0);
  // A phone-width screen: the note box sits on the page by the passage, and nothing scrolls.
  await setViewport(390, 844);
  await selectPassage(coat);
  const cutAt = await waitFor("the Cut button", () =>
    js<{ x: number; y: number } | null>(`(() => { const b = [...document.querySelectorAll("[data-comment-popover] button")].find((x) => x.textContent.trim() === "Cut"); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`),
  );
  const scrollBefore = await js<string>(`(() => { const s = document.querySelector("[data-stage]"); return [scrollX, scrollY, s.scrollLeft, s.scrollTop].join(); })()`);
  await clickAt(cutAt.x, cutAt.y);
  await waitFor("the note box, focused (narrow)", () => js<boolean>(`!!document.activeElement?.closest("[data-cut-popover]")`));
  await sleep(300);
  const narrowBox = await js<{ left: number; right: number; width: number; wide: boolean }>(
    `(() => { const r = document.querySelector("[data-cut-popover]").getBoundingClientRect(); return { left: r.left, right: r.right, width: document.documentElement.clientWidth, wide: document.documentElement.scrollWidth > document.documentElement.clientWidth }; })()`,
  );
  check("narrow: the note box fits the screen", narrowBox.left >= 0 && narrowBox.right <= narrowBox.width && !narrowBox.wide, narrowBox);
  equal("narrow: Cut doesn't scroll the page", await js<string>(`(() => { const s = document.querySelector("[data-stage]"); return [scrollX, scrollY, s.scrollLeft, s.scrollTop].join(); })()`), scrollBefore);
  await clickButton("Undo");
  await waitFor("narrow Undo deletes the cut", async () => stored().threads.length === 2 && (await queuedCount()) === 0);
  await setViewport(1400, 1000);
  await themedShots("cut-1-markdown");

  await clickButton("Submit");
  let out = await ended(run, "Submit of the markdown cuts");
  const mdOut = out.stdout.split("\n");
  equal("markdown cuts output: the header says cut", mdOut[0], "Review of cuts.md: round 1 submitted, 2 open threads");
  const at = mdOut.indexOf(`[${mdCut.id}] line 5, cut: "${para}"`);
  check("the cut without a note: no you: line", at !== -1 && !mdOut[at + 1]?.startsWith("  you:"), out.stdout);
  const notedAt = mdOut.indexOf(`[${notedCut.id}] line 9, cut: "${other}"`);
  equal("the cut with a note: its line", notedAt === -1 ? null : mdOut[notedAt + 1], "  you: Repeats the map.");
  roastReply(mdCut.id, "Removed the paragraph.", true);
  roastReply(notedCut.id, "Removed the route list.", true);
  run = await startRoast([], "cuts.md");
  await cdp.send("Page.reload"); // a fresh look: nothing focused
  await waitFor("the resolved cut, faint", async () => (await layer("roast-cut-resolved")).includes(para));
  equal("a resolved cut leaves the open layer", await layer("roast-cut"), []);
  check("its card says resolved", ((await cardFor("An old paragraph"))?.badge ?? "") === "Resolved by agent");
  await stop(run.child);
  await ended(run, "SIGTERM");

  // Code: a gutter pick, Cut in its box (cuts at once), a note.
  reviewFile = "costs.ts";
  fs.writeFileSync(path.join(workDir, "costs.ts"), CUT_CODE);
  run = await startRoast([], "costs.ts");
  await waitFor("the code view", () => js<boolean>(`document.querySelectorAll(".code-view .code-row").length === 5`));
  await gutterPick(2, 3);
  await waitFor("the gutter box", () => js<boolean>(`document.activeElement?.tagName === "TEXTAREA"`));
  await clickButton("Cut");
  await waitFor("the cut's note box", () => js<boolean>(`document.activeElement?.placeholder === "Add a note (optional)"`));
  await type("Debug noise.");
  await pressEnter();
  await waitFor("the code cut stored", async () => stored().threads.length === 1 && (await queuedCount()) === 0 && stored().threads[0]!.messages[0]!.text !== "");
  const codeCut = stored().threads[0]! as StoredThread & { kind?: string };
  const codeLines = "// debug: console.log(costs); console.log(costs.length);";
  equal("a code cut with a note", [codeCut.kind, codeCut.anchor?.startLine, codeCut.anchor?.endLine, codeCut.messages[0]!.text], ["cut", 2, 3, "Debug noise."]);
  equal("its lines struck through", await layer("roast-cut-focus"), [codeLines]);
  await themedShots("cut-2-code");
  await clickButton("Submit");
  out = await ended(run, "Submit of the code cut");
  const codeOut = out.stdout.split("\n");
  equal("code cut output: header and note", codeOut.slice(2, 4), [`[${codeCut.id}] lines 2-3, cut: "${codeLines}"`, "  you: Debug noise."]);

  // Diff: Cut on a new line from a text selection.
  const repo = tempDir("roast-e2e-cut-repo-");
  fs.writeFileSync(path.join(repo, "greet.ts"), CUT_MAIN);
  gitIn(repo, "init", "-q", "-b", "main");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "initial");
  gitIn(repo, "switch", "-q", "-c", "feature/greet");
  fs.writeFileSync(path.join(repo, "greet.ts"), CUT_BRANCH);
  gitIn(repo, "commit", "-q", "-am", "log");
  workDir = repo;
  reviewFile = "diff/feature~greet@main";
  run = await startRoast([], "diff");
  await waitFor("the diff drawn", () => js<boolean>(`!!document.querySelector('[data-diff-path="greet.ts"] .diff-row.diff-add')`));
  await selectPassage(`console.log("greeting", name);`, '[data-diff-path="greet.ts"] .diff-body');
  await clickButton("Cut");
  check("the row struck through at once", await js<boolean>(`!!document.querySelector('[data-diff-path="greet.ts"] .diff-row.is-cut[data-new="2"]')`));
  await waitFor("the note box", () => js<boolean>(`!!document.activeElement?.closest("[data-cut-popover]")`));
  await pressEnter();
  await waitFor("Enter with no note closes the box", () => js<boolean>(`!document.querySelector("[data-cut-popover]")`));
  await waitFor("the diff cut stored", async () => stored().threads.length === 1 && (await queuedCount()) === 0);
  const diffCut = stored().threads[0]! as StoredThread & { kind?: string; anchor: { side?: string } };
  equal("a diff cut on the new side", [diffCut.kind, diffCut.anchor.side, diffCut.anchor.startLine], ["cut", "new", 2]);
  check("its row struck through", await js<boolean>(`(() => { const r = document.querySelector('[data-diff-path="greet.ts"] .diff-row.is-cut[data-new="2"] .code-text'); return !!r && getComputedStyle(r).textDecorationLine.includes("line-through"); })()`));
  await diffGutter("greet.ts", "new", 1, 1);
  await waitFor("the gutter box", () => js<boolean>(`document.activeElement?.tagName === "TEXTAREA"`));
  check("an unchanged line can be cut", await js<boolean>(`!![...document.querySelectorAll("[data-comment-popover] [role=group] button")].find((b) => b.textContent.trim() === "Cut")`));
  await pressKey("Escape");
  await themedShots("cut-3-diff");
  await clickButton("Submit");
  out = await ended(run, "Submit of the diff cut");
  equal("diff cut output", out.stdout.split("\n")[2], `[${diffCut.id}] greet.ts:2 (new), cut: "console.log("greeting", name);"`);
  workDir = fileDir;

  // PDF text, in text mode (T).
  reviewFile = "cuts.pdf";
  fs.writeFileSync(path.join(workDir, "cuts.pdf"), makePdf(REPORT_V1));
  run = await startRoast([], "cuts.pdf");
  await waitFor("the PDF's text layer", () => js<boolean>(`[...document.querySelectorAll('.roast-page .textLayer[data-ready]')].some((l) => l.textContent.includes("Paper lanterns"))`), 20000);
  await pressKey("r", "KeyR");
  await waitFor("the box tool", async () => (await pressedTool()) === "Area");
  await pressKey("t", "KeyT");
  await waitFor("text mode again", async () => (await pressedTool()) === "Select text");
  await selectPassage("Paper lanterns glow", '.roast-page[data-page="1"] .textLayer');
  await clickButton("Cut");
  await waitFor("the note box", () => js<boolean>(`!!document.activeElement?.closest("[data-cut-popover]")`));
  equal("struck through at once", await layer("roast-cut-focus"), ["Paper lanterns glow"]);
  await type("Too flowery.");
  await pressEnter();
  await waitFor("the PDF cut stored", async () => storedOf("cuts.pdf").threads.length === 1 && (await queuedCount()) === 0 && storedOf("cuts.pdf").threads[0]!.messages[0]!.text !== "");
  const pdfCut = storedOf("cuts.pdf").threads[0]! as PagedThread & { kind?: string };
  equal("a PDF text cut", [pdfCut.kind, pdfCut.anchor?.page, pdfCut.anchor?.quote], ["cut", 1, "Paper lanterns glow"]);
  equal("struck through on the page", await layer("roast-cut-focus"), ["Paper lanterns glow"]);
  await clickButton("Submit");
  out = await ended(run, "Submit of the PDF cut");
  equal("PDF cut output", out.stdout.split("\n").slice(2, 4), [`[${pdfCut.id}] page 1, cut: "Paper lanterns glow"`, "  you: Too flowery."]);
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- clear resolved

const CLEAR_DOC = `# Canal Notes

The first paragraph about paper lanterns.

The second paragraph about the tram stop.

The third paragraph about the canal path.
`;
const CLEAR_Q = ["The first paragraph about paper lanterns.", "The second paragraph about the tram stop.", "The third paragraph about the canal path."];

/** A review a round in: two threads resolved (by you, by the agent), one open. */
function clearState() {
  const at = "2026-01-01T00:00:00.000Z";
  const sent = (id: string, author: "you" | "agent", text: string) => ({ id, author, text, createdAt: at, status: "sent", mentionsAgent: false, round: 1 });
  const anchor = (k: number) => ({ quote: CLEAR_Q[k]!, startLine: 3 + 2 * k, endLine: 3 + 2 * k });
  return {
    version: 1,
    file: "clear.md",
    round: 2,
    finished: false,
    threads: [
      { id: "c_0a01", anchor: anchor(0), state: "resolved", resolvedBy: "you", lost: false, messages: [sent("m_000000a1", "you", "Name the colour."), sent("m_000000a2", "agent", "Named it.")] },
      { id: "c_0a02", anchor: anchor(1), state: "resolved", resolvedBy: "agent", lost: false, messages: [sent("m_000000b1", "you", "Which stop?"), sent("m_000000b2", "agent", "Added it.")] },
      { id: "c_0a03", anchor: anchor(2), state: "open", lost: false, messages: [sent("m_000000c1", "you", "Too short."), sent("m_000000c2", "agent", "It's meant to be.")] },
    ],
  };
}

async function clearResolvedThreads(): Promise<void> {
  step("17. Clear resolved: asks first, then the resolved threads and their marks go for good; open ones stay; the drawer offers it too");
  reviewFile = "clear.md";
  fs.writeFileSync(path.join(workDir, "clear.md"), CLEAR_DOC);
  fs.mkdirSync(path.join(workDir, ".roast"), { recursive: true });
  fs.writeFileSync(path.join(workDir, ".roast", "clear.md.json"), JSON.stringify(clearState(), null, 2));
  const run = await startRoast([], "clear.md");
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the clear doc", "Canal Notes");
  await waitFor("three cards", async () => (await cards()).length === 3);
  equal("resolved passages painted faint", await layer("roast-resolved"), [CLEAR_Q[0], CLEAR_Q[1]]);
  check("the panel offers Clear resolved", await js<boolean>(`!!document.querySelector("[data-threads-pinned] [data-clear-resolved]")`));
  await shot("clear-0-before");

  // Cancel keeps everything.
  await clickButton("Clear resolved");
  await waitFor("the confirmation", () => js<boolean>(`!!document.querySelector("[data-clear-resolved-dialog]")`));
  equal("it names the count", await js<string>(`document.querySelector("[data-clear-resolved-dialog] h2").textContent`), "Clear 2 resolved threads?");
  await clickButton("Cancel");
  await waitFor("the confirmation closed", () => js<boolean>(`!document.querySelector("[data-clear-resolved-dialog]")`));
  await sleep(300);
  equal("Cancel clears nothing", [(await cards()).length, stored().threads.length], [3, 3]);

  // Clear: the cards fade out, the resolved threads and their marks go; the open one stays.
  await clickButton("Clear resolved");
  await waitFor("the confirmation", () => js<boolean>(`!!document.querySelector("[data-clear-resolved-dialog]")`));
  await clickButton("Clear");
  await waitFor("the cleared threads gone from the review", async () => stored().threads.length === 1 && (await queuedCount()) === 0);
  await waitFor("one card left", async () => (await cards()).length === 1);
  equal("the open thread stays", stored().threads.map((t) => t.id), ["c_0a03"]);
  equal("their marks are gone", await layer("roast-resolved"), []);
  equal("the open thread's mark stays", await layer("roast-thread"), [CLEAR_Q[2]]);
  check("no Clear resolved with nothing resolved", await js<boolean>(`!document.querySelector("[data-clear-resolved]")`));
  await shot("clear-1-after");

  // Narrow: the agent resolves the last one; the drawer offers Clear resolved.
  roastReply("c_0a03", "Lengthened it.", true);
  await waitFor("the agent's resolve shows", async () => (await cards())[0]?.resolved === true);
  await setViewport(420, 900);
  await waitFor("the narrow layout", () => js<boolean>(`!document.querySelector("[data-threads-pinned]") && !!document.querySelector("[data-threads-toggle]")`));
  const toggle = (await centreOf("[data-threads-toggle]"))!;
  await clickAt(toggle.x, toggle.y);
  await waitFor("the drawer's Clear resolved", () => js<boolean>(`!!document.querySelector("[data-drawer] [data-clear-resolved]")`));
  await settle(); // it slides in
  await shotHere("clear-2-narrow-drawer");
  await clickButton("Clear resolved");
  await waitFor("the confirmation", () => js<boolean>(`!!document.querySelector("[data-clear-resolved-dialog]")`));
  equal("it names one thread", await js<string>(`document.querySelector("[data-clear-resolved-dialog] h2").textContent`), "Clear 1 resolved thread?");
  await clickButton("Clear");
  await waitFor("the last thread gone", async () => stored().threads.length === 0 && (await queuedCount()) === 0);
  await waitFor("the drawer empty", () => js<boolean>(`document.querySelectorAll('[data-drawer] article[id^="thread-"]').length === 0`));
  equal("no threads left: Submit finishes the review", (await submitButton()).disabled, false);
  await pressKey("Escape");
  await waitFor("the drawer closed", () => js<boolean>(`!document.querySelector("[data-drawer]")`));
  await setViewport(1400, 1000);

  await stop(run.child);
  await ended(run, "SIGTERM");
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- the Threads component

const MENU_DOC = `# Tram Notes

The first stop is by the old pier.

The second stop is at the market square.

The third stop is under the clock tower.

The fourth stop is past the canal bridge.

The fifth stop is the lantern shed.
`;
const MENU_Q = ["The first stop is by the old pier.", "The second stop is at the market square.", "The third stop is under the clock tower.", "The fourth stop is past the canal bridge.", "The fifth stop is the lantern shed."];

/** A review a round in: two open threads (one asked @agent, waiting), two drafts (one on the whole file), two resolved. */
function menuState() {
  const at = "2026-01-01T00:00:00.000Z";
  const m = (id: string, author: "you" | "agent", text: string, status: "sent" | "draft" = "sent", mentionsAgent = false) => ({ id, author, text, createdAt: at, status, mentionsAgent, ...(status === "sent" ? { round: 1 } : {}) });
  const anchor = (k: number) => ({ quote: MENU_Q[k]!, startLine: 3 + 2 * k, endLine: 3 + 2 * k });
  return {
    version: 1,
    file: "menu.md",
    round: 2,
    finished: false,
    threads: [
      { id: "c_0b01", anchor: anchor(0), state: "open", lost: false, messages: [m("m_000000d1", "you", "Which pier?"), m("m_000000d2", "agent", "The north one, named now.")] },
      { id: "c_0b02", anchor: anchor(1), state: "resolved", resolvedBy: "agent", lost: false, messages: [m("m_000000d3", "you", "Market hours?"), m("m_000000d4", "agent", "Added them.")] },
      { id: "c_0b03", anchor: anchor(2), state: "open", lost: false, messages: [m("m_000000d5", "you", "@agent is the clock still there?", "sent", true)] },
      { id: "c_0b04", anchor: anchor(3), state: "open", lost: false, messages: [m("m_000000d6", "you", "Name the bridge.", "draft")] },
      { id: "c_0b05", anchor: anchor(4), state: "resolved", resolvedBy: "you", lost: false, messages: [m("m_000000d7", "you", "Fine."), m("m_000000d8", "agent", "Thanks.")] },
      { id: "c_0b06", anchor: null, state: "open", lost: false, messages: [m("m_000000d9", "you", "Add a map.", "draft")] },
    ],
  };
}

const tabCount = () =>
  js<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll("[data-threads-tab]")].map((t) => [t.dataset.threadsTab, t.querySelector("span").textContent]))`);
const listedIds = () => js<string[]>(`[...document.querySelectorAll('[data-threads-list] article[id^="thread-"]')].map((c) => c.dataset.thread)`);
const clickTab = async (tab: string) => {
  const at = (await centreOf(`[data-threads-tab="${tab}"]`))!;
  await clickAt(at.x, at.y);
  await waitFor(`the ${tab} tab`, () => js<boolean>(`document.querySelector('[data-threads-tab="${tab}"]').getAttribute("aria-selected") === "true"`));
};
const clickSel = async (selector: string) => {
  const at = await waitFor(selector, () => centreOf(selector));
  await clickAt(at.x, at.y);
};

/**
 * The Threads component: the dock's Threads button, the pinned panel and its tabs, the
 * drafts strip and the folded resolved row, N / Shift+N, unpinning (kept
 * over a reload) to the dock's menu, Clear resolved from the menu, and a
 * phone-width screen.
 */
async function threadsComponent(): Promise<void> {
  step("17b. The Threads component: tabs, drafts strip, resolved row, N / Shift+N, pin and unpin (kept), the menu, Clear resolved from it, a phone");
  reviewFile = "menu.md";
  fs.writeFileSync(path.join(workDir, "menu.md"), MENU_DOC);
  fs.mkdirSync(path.join(workDir, ".roast"), { recursive: true });
  fs.writeFileSync(path.join(workDir, ".roast", "menu.md.json"), JSON.stringify(menuState(), null, 2));
  const run = await startRoast([], "menu.md");
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the menu doc", "Tram Notes");

  // No header: the tab's title is the file; the dock ends with Threads (the open count) and Submit; the Threads
  // header says the round and the file; the stage is the whole viewport, the body never scrolls.
  const head = await js<{ title: string; group: string; threads: string; about: string; stage: boolean; top: number; bodyScrolls: boolean }>(
    `({ title: document.title, group: document.querySelector("[data-dock-actions]").innerText.replace(/\\s+/g, " ").trim(), threads: document.querySelector("[data-threads-toggle]").getAttribute("aria-label"),
       about: document.querySelector("[data-threads-pinned] [data-threads-about]")?.innerText ?? "", stage: !!document.querySelector("[data-stage] article.doc"),
       top: document.querySelector("[data-stage-frame]").getBoundingClientRect().top, bodyScrolls: document.documentElement.scrollHeight > innerHeight + 1 })`,
  );
  equal("the tab's title is the file", head.title, "menu.md");
  check("the dock ends with Threads (2 open) and Submit", head.group.endsWith("2 Submit") && head.threads === "Threads, 2 open", head);
  check("the Threads header says the round and the file", (await js<string>(`document.querySelector("[data-threads-pinned]").innerText`)).includes("round 2") && head.about === "menu.md", head);
  check("the doc is on the stage from the top, and the page itself doesn't scroll", head.stage && head.top === 0 && !head.bodyScrolls, head);

  // Pinned by default, on the Open tab: the open threads, a drafts strip, a folded resolved row.
  await waitFor("the pinned panel", () => js<boolean>(`!!document.querySelector("[data-threads-pinned] [data-threads-list]")`));
  await js(`localStorage.removeItem("roast-threads-pinned")`);
  equal("the tabs count", await tabCount(), { open: "2", drafts: "2", resolved: "2", all: "6" });
  await clickTab("open");
  equal("Open lists the open threads the agent has seen", await listedIds(), ["c_0b01", "c_0b03"]);
  const strip = await js<string>(`document.querySelector("[data-drafts-strip]")?.innerText ?? ""`);
  check("the drafts strip says what Submit sends", strip.includes("2 drafts go to the agent when you submit"), strip);
  const fold = await js<string>(`document.querySelector("[data-resolved-fold]")?.innerText ?? ""`);
  check("the resolved row says who resolved them", fold.includes("2 resolved · 1 by the agent"), fold);
  const waiting = await js<string>(`document.querySelector("#thread-c_0b03").innerText`);
  check("a card asked of the agent says so, and that it's waiting", waiting.includes("asked @agent") && waiting.includes("waiting for the agent"), waiting);
  check("a card shows the agent's last reply", (await js<string>(`document.querySelector("#thread-c_0b01").innerText`)).includes("The north one, named now."));
  await shot("menu-0-pinned");
  await clickSel("[data-resolved-fold]");
  await waitFor("the resolved row unfolded", async () => (await listedIds()).length === 4);
  equal("it unfolds to the resolved cards", await listedIds(), ["c_0b01", "c_0b03", "c_0b02", "c_0b05"]);
  await clickButton("Show");
  await waitFor("Show goes to the Drafts tab", () => js<boolean>(`document.querySelector('[data-threads-tab="drafts"]').getAttribute("aria-selected") === "true"`));
  equal("Drafts lists the drafts", await listedIds(), ["c_0b06", "c_0b04"]);
  await clickTab("resolved");
  equal("Resolved lists the resolved", await listedIds(), ["c_0b02", "c_0b05"]);
  await clickTab("open");

  // N / Shift+N: the next and previous open thread, in the list's order, wrapping round; not while typing.
  await mouse("mouseMoved", 5, 600, { button: "none" });
  const focused = () => js<string | null>(`document.querySelector('[data-threads-list] article[data-expanded]')?.dataset.thread ?? null`);
  await pressKey("n", "KeyN");
  await waitFor("N focuses the first open thread", async () => (await focused()) === "c_0b06");
  equal("N: the first open thread (the whole-file draft comes first)", await focused(), "c_0b06");
  await pressKey("n", "KeyN");
  await waitFor("N again", async () => (await focused()) === "c_0b01");
  equal("N again: the next, in reading order", await layer("roast-focus"), [MENU_Q[0]]);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "N", code: "KeyN", modifiers: SHIFT });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "N", code: "KeyN", modifiers: SHIFT });
  await waitFor("Shift+N goes back", async () => (await focused()) === "c_0b06");
  equal("Shift+N: the previous", await focused(), "c_0b06");
  await pressKey("n", "KeyN");
  await pressKey("n", "KeyN");
  await pressKey("n", "KeyN");
  await waitFor("N past the last wraps round", async () => (await focused()) === "c_0b04");
  await pressKey("n", "KeyN");
  await waitFor("to the first", async () => (await focused()) === "c_0b06");
  equal("N wraps round", await focused(), "c_0b06");

  // Unpin: the panel goes, the choice is kept over a reload, and the dock's button opens the menu.
  await clickSel("[data-threads-pin]");
  await waitFor("unpinned", () => js<boolean>(`!document.querySelector("[data-threads-pinned]")`));
  equal("the choice is kept per viewer", await js<string | null>(`localStorage.getItem("roast-threads-pinned")`), "0");
  await cdp.send("Page.reload");
  await waitText("the menu doc again", "Tram Notes");
  await sleep(400);
  check("still unpinned after a reload", await js<boolean>(`!document.querySelector("[data-threads-pinned]")`));
  await clickSel("[data-threads-toggle]");
  await waitFor("the menu", () => js<boolean>(`!!document.querySelector("[data-threads-menu] [data-threads-list]")`));
  check("the menu has the tabs and the pin button", await js<boolean>(`!!document.querySelector('[data-threads-menu] [data-threads-tab="all"]') && !!document.querySelector("[data-threads-menu] [data-threads-pin]")`));
  await shot("menu-1-menu");
  await pressKey("Escape");
  await waitFor("Escape closes the menu", () => js<boolean>(`!document.querySelector("[data-threads-menu]")`));
  await clickSel("[data-threads-toggle]");
  await waitFor("the menu again", () => js<boolean>(`!!document.querySelector("[data-threads-menu]")`));
  await settle(); // it opens
  const outside = { x: 30, y: 600 }; // the stage, left of the doc
  await clickAt(outside.x, outside.y);
  await waitFor("a click outside closes it", () => js<boolean>(`!document.querySelector("[data-threads-menu]")`));

  // Unpinned and wide, an open thread sits in a margin card (step 12g): its highlight opens the card, and so
  // does picking it in the menu. A resolved one (no card) opens in a popover by its passage.
  const clock = (await paintedPoint("roast-thread", "third stop"))!;
  await clickAt(clock.x, clock.y);
  await waitFor("the thread's margin card opens", () => js<boolean>(`!!document.querySelector('[data-margin-card="c_0b03"][data-focused]')`));
  check("no popover beside a margin card", !(await popover()));
  await pressKey("Escape");
  await waitFor("the card folds", () => js<boolean>(`!document.querySelector("[data-margin-card][data-focused]")`));
  const market = (await paintedPoint("roast-resolved", "second stop"))!;
  await clickAt(market.x, market.y);
  await waitFor("the resolved thread's popover", async () => (await popover())?.id === "c_0b02");
  await pressKey("Escape");
  await waitFor("the popover closed", async () => (await popover()) === null);
  await clickSel("[data-threads-toggle]");
  await waitFor("the menu", () => js<boolean>(`!!document.querySelector("[data-threads-menu] #thread-c_0b01 [data-card-summary]")`));
  await clickSel("[data-threads-menu] #thread-c_0b01 [data-card-summary] p");
  await waitFor("picking a card closes the menu and opens its margin card", () => js<boolean>(`!!document.querySelector('[data-margin-card="c_0b01"][data-focused]') && !document.querySelector("[data-threads-menu]")`));
  await pressKey("Escape");

  // Clear resolved from the menu.
  await clickSel("[data-threads-toggle]");
  await waitFor("the menu", () => js<boolean>(`!!document.querySelector("[data-threads-menu] [data-clear-resolved]")`));
  await clickSel("[data-threads-menu] [data-clear-resolved]");
  await waitFor("the confirmation", () => js<boolean>(`!!document.querySelector("[data-clear-resolved-dialog]")`));
  await clickButton("Clear");
  await waitFor("the resolved threads cleared", async () => stored().threads.length === 4 && (await queuedCount()) === 0);
  equal("Clear resolved from the menu keeps the rest", stored().threads.map((t) => t.id).sort(), ["c_0b01", "c_0b03", "c_0b04", "c_0b06"]);

  // Pin again from the menu.
  if (!(await js<boolean>(`!!document.querySelector("[data-threads-menu]")`))) await clickSel("[data-threads-toggle]");
  await clickSel("[data-threads-menu] [data-threads-pin]");
  await waitFor("pinned again", () => js<boolean>(`!!document.querySelector("[data-threads-pinned]") && !document.querySelector("[data-threads-menu]")`));
  equal("kept", await js<string | null>(`localStorage.getItem("roast-threads-pinned")`), "1");

  // A phone: no header, nothing wider than the screen, the dock on screen with Threads and Submit, the sheet with the tabs.
  await setViewport(390, 844);
  await waitFor("the narrow layout", () => js<boolean>(`!document.querySelector("[data-threads-pinned]")`));
  const phone = await js<{ overflow: boolean; header: boolean; dock: { left: number; right: number; bottom: number } | null; group: boolean }>(`(() => {
    const d = document.querySelector("[data-tool-dock]")?.getBoundingClientRect();
    return { overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, header: !!document.querySelector("header"),
      dock: d ? { left: d.left, right: d.right, bottom: d.bottom } : null, group: !!document.querySelector("[data-tool-dock] [data-dock-actions] [data-submit]") };
  })()`);
  check("390 px: no header, nothing sticks out, the dock fits with Submit", !phone.overflow && !phone.header && phone.group && !!phone.dock && phone.dock.left >= 0 && phone.dock.right <= 390 && phone.dock.bottom <= 844, phone);
  await clickSel("[data-threads-toggle]");
  await waitFor("the sheet with its tabs", () => js<boolean>(`!!document.querySelector('[data-drawer] [data-threads-tab="open"]')`));
  check("the sheet has no pin button", await js<boolean>(`!document.querySelector("[data-drawer] [data-threads-pin]")`));
  await shotHere("menu-2-phone-sheet");
  await pressKey("Escape");
  await waitFor("the sheet closed", () => js<boolean>(`!document.querySelector("[data-drawer]")`));
  await setViewport(1400, 1000);

  await stop(run.child);
  await ended(run, "SIGTERM");
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- links in a markdown review

const filler = (what: string, n = 14) => Array.from({ length: n }, (_, i) => `${what}, note ${i + 1}: lanterns, candles and the tram stop.`).join("\n\n");
const LINKS_DOC = `# Rollout Notes

## Contents

- [Goals](#goals)
- [Rollout plan](#rollout-plan)
- [Risks & fallbacks](#risks--fallbacks)
- [Nowhere](#no-such-heading)

See [the budget sheet](./budget.md) and [the venue](https://example.invalid/venue).

Read the [walk rollout](#rollout-plan) first.

## Goals

${filler("Goals")}

## Rollout plan

${filler("Rollout")}

## Risks & fallbacks

${filler("Risks", 40)}
`;

/**
 * A table of contents scrolls to its headings in place (no reload, the
 * server path stays), a link to another file stays put, and a drag across a
 * link's text selects it rather than following it.
 */
async function markdownLinks(): Promise<void> {
  step("12b. Links in a markdown review: a contents list scrolls to its headings; other files' links stay put");
  fs.writeFileSync(path.join(workDir, "links.md"), LINKS_DOC);
  const run = await startRoast([], "links.md");
  await waitFor("the links doc", () => js<boolean>(`!!document.querySelector("article.doc h1[id='rollout-notes']")`));
  equal(
    "headings carry GitHub slugs",
    await js<string[]>(`[...document.querySelectorAll("article.doc [data-heading]")].map((h) => h.id)`),
    ["rollout-notes", "contents", "goals", "rollout-plan", "risks--fallbacks"],
  );
  const page = await js<number>(`performance.timeOrigin`);
  const where = () => js<{ path: string; hash: string; y: number }>(`({ path: location.pathname, hash: location.hash, y: Math.round(document.querySelector("[data-stage]").scrollTop) })`);
  // The links sit at the top of the doc: no scrolling needed to reach them.
  const linkAt = (selector: string) =>
    js<{ x: number; y: number; left: number; right: number }>(
      fn(
        `(selector) => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right };
        }`,
        selector,
      ),
    );
  await js(`document.querySelector("[data-stage]")?.scrollTo(0, 0)`);
  const start = await where();

  // Dragging to comment across a link, or inside its text, never follows it.
  await selectPassage("Read the walk rollout");
  await sleep(400);
  let now = await where();
  check("a drag that selects into a link doesn't follow it", now.hash === start.hash && now.y === start.y, now);
  await js(`window.getSelection().removeAllRanges()`);
  const walk = await linkAt(`article.doc p a[href="#rollout-plan"]`);
  await mouse("mouseMoved", walk.left + 2, walk.y, { button: "none" });
  await mouse("mousePressed", walk.left + 2, walk.y, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 5; i++) await mouse("mouseMoved", walk.left + 2 + ((walk.right - walk.left - 4) * i) / 5, walk.y, { buttons: 1 });
  await mouse("mouseReleased", walk.right - 2, walk.y, { clickCount: 1, buttons: 0 });
  await sleep(400);
  now = await where();
  check("a drag inside a link's text doesn't follow it", now.hash === start.hash && now.y === start.y, now);
  await js(`window.getSelection().removeAllRanges()`);
  await settle();

  let at = await linkAt(`article.doc a[href="#risks--fallbacks"]`);
  await clickAt(at.x, at.y);
  await waitFor("the scroll to start", async () => (await where()).y > start.y, 5000).catch(() => null);
  await settle();
  const after = await where();
  check("a contents link scrolls the page", after.y > start.y, after);
  const gap = await js<number>(
    `document.getElementById("risks--fallbacks").getBoundingClientRect().top - document.querySelector("[data-stage]").getBoundingClientRect().top`,
  );
  check("the heading lands just below the stage's top", gap >= 0 && gap < 40, gap);
  equal("the server path stays, the hash names the heading", [after.path, after.hash], [start.path, "#risks--fallbacks"]);
  check("no reload", (await js<number>(`performance.timeOrigin`)) === page);

  await js(`document.querySelector("[data-stage]")?.scrollTo(0, 0)`);
  await settle();
  at = await linkAt(`article.doc a[href="#no-such-heading"]`);
  await clickAt(at.x, at.y);
  await sleep(400);
  equal("an unknown heading does nothing", await where(), { ...start, hash: "#risks--fallbacks" });

  equal(
    "a link to another file shows its target and has nowhere to go",
    await js(`(() => { const a = document.querySelector('article.doc a[title="./budget.md"]'); return a && [a.hasAttribute("href"), a.textContent]; })()`),
    [false, "the budget sheet"],
  );
  at = await linkAt(`article.doc a[title="./budget.md"]`);
  await clickAt(at.x, at.y);
  await sleep(400);
  equal("clicking it stays on the review", (await where()).path, start.path);
  check("and doesn't reload", (await js<number>(`performance.timeOrigin`)) === page);
  equal(
    "a web link opens a new tab, without an opener",
    await js(`(() => { const a = document.querySelector('article.doc a[href^="https:"]'); return a && [a.target, a.rel]; })()`),
    ["_blank", "noopener noreferrer"],
  );

  await stop(run.child);
  await ended(run, "SIGTERM");
}

// ================================================================ text views on the stage: markdown and code (phase B)
// Margin cards beside their passages, the Contents panel, the dock's tools
// (Select, Cut, a comment on the whole file, Source), the Source view, and
// the code view's dock. Run alone with ROAST_E2E_ONLY=text.

const STAGE_LONG_HEADING = "What the crew should be able to answer about the depot, the timetable and the lantern shed";
const STAGE_DOC = `# Onboarding Plan

Draft for the first two weeks of a new crew member.

## Week one

Day one is for the laptop, accounts and a walk through the depot with a buddy. By Friday they ship one small fix to the timetable.

They also read every design note from the last two years before touching anything.

${filler("Week one", 6)}

## Week two

They pick a starter ticket from the board and pair on it for two days. The buddy steps back to answering questions only.

At the end of the week we ask what was confusing about the **lantern** shed.

### What the crew should be able to answer about the depot, the timetable and the lantern shed

${filler("Week two", 10)}

## Wrap-up

A short retro closes the fortnight.

${filler("Wrap-up", 12)}
`;
const SQ = {
  friday: "By Friday they ship one small fix to the timetable.",
  walk: "a walk through the depot",
  read: "They also read every design note from the last two years before touching anything.",
  buddy: "The buddy steps back to answering questions only.",
  pair: "pair on it for two days",
};

/** A review a round in: an open thread with the agent's reply, a draft on the same line, a cut draft, one waiting on the agent, a resolved one, a whole-file draft. */
function stageState() {
  const at = "2026-01-01T00:00:00.000Z";
  const m = (id: string, author: "you" | "agent", text: string, status: "sent" | "draft" = "sent", mentionsAgent = false) => ({ id, author, text, createdAt: at, status, mentionsAgent, ...(status === "sent" ? { round: 1 } : {}) });
  const anchor = (quote: string) => ({ quote, startLine: lineOf(STAGE_DOC, quote), endLine: lineOf(STAGE_DOC, quote) });
  return {
    version: 1,
    file: "stage.md",
    round: 2,
    finished: false,
    threads: [
      { id: "c_0c01", anchor: anchor(SQ.friday), state: "open", lost: false, messages: [m("m_000000e1", "you", "Production on day five is scary. Staging first?"), m("m_000000e2", "agent", "Kept it, behind a flag. Happy to switch to staging.")] },
      { id: "c_0c02", anchor: anchor(SQ.walk), state: "open", lost: false, messages: [m("m_000000e3", "you", "Which depot?", "draft")] },
      { id: "c_0c03", kind: "cut", anchor: anchor(SQ.read), state: "open", lost: false, messages: [m("m_000000e4", "you", "", "draft")] },
      { id: "c_0c04", anchor: anchor(SQ.buddy), state: "open", lost: false, messages: [m("m_000000e5", "you", "@agent too soon? Week three maybe.", "sent", true)] },
      { id: "c_0c05", anchor: anchor(SQ.pair), state: "resolved", resolvedBy: "agent", lost: false, messages: [m("m_000000e6", "you", "Two days?"), m("m_000000e7", "agent", "Kept two.")] },
      { id: "c_0c06", anchor: null, state: "open", lost: false, messages: [m("m_000000e8", "you", "Add a checklist.", "draft")] },
    ],
  };
}

interface MarginCardBox {
  id: string;
  top: number;
  bottom: number;
  left: number;
  width: number;
  text: string;
  focused: boolean;
}
/** The margin cards on screen, top to bottom, with where their passages are. */
const marginCards = () =>
  js<MarginCardBox[]>(`[...document.querySelectorAll("[data-margin-card]")].map((c) => {
    const r = c.getBoundingClientRect();
    return { id: c.dataset.marginCard, top: r.top, bottom: r.bottom, left: r.left, width: r.width, text: c.innerText, focused: c.hasAttribute("data-focused") };
  }).sort((a, b) => a.top - b.top)`);
/** A cut's note field, in its open margin card, has the focus. */
const noteCardFocused = () => js<boolean>(`document.activeElement?.tagName === "TEXTAREA" && !!document.activeElement.closest("[data-margin-card][data-focused] [data-cut-note]")`);
/** The boxes open on the stage: popovers by a passage (a cut's note, a comment, a thread) and open margin cards. */
const openBoxes = () =>
  js<{ popovers: number; cards: number }>(`({ popovers: document.querySelectorAll("[data-cut-popover], [data-comment-popover], [data-thread-popover]").length, cards: document.querySelectorAll("[data-margin-card][data-focused]").length })`);
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** The top of the first line box of the painted range holding `needle`. */
const paintedTop = (needle: string) =>
  js<number | null>(
    fn(
      `(needle) => {
        for (const name of ["roast-focus", "roast-thread", "roast-cut-focus", "roast-cut"]) {
          const r = [...(CSS.highlights.get(name) ?? [])].find((x) => x.toString().replace(/\\s+/g, " ").includes(needle));
          const b = r && [...r.getClientRects()].find((x) => x.width > 2);
          if (b) return b.top;
        }
        return null;
      }`,
      needle,
    ),
  );
const contentsState = () =>
  js<{ open: boolean; items: string[]; counts: Record<string, string>; current: string | null }>(`(() => {
    const p = document.querySelector('[data-floating-panel="Contents"]');
    const items = [...document.querySelectorAll("[data-contents-item]")];
    return {
      open: p?.dataset.state === "open",
      items: items.map((b) => b.querySelector("span").textContent),
      counts: Object.fromEntries(items.filter((b) => b.querySelector("[data-contents-count]")).map((b) => [b.querySelector("span").textContent, b.querySelector("[data-contents-count]").textContent])),
      current: items.find((b) => b.getAttribute("aria-current") === "location")?.querySelector("span").textContent ?? null,
    };
  })()`);
const dockTools = () => js<{ tools: string[]; checked: string | null }>(`(() => {
  const items = [...document.querySelectorAll('[data-text-dock] [role="radio"]')];
  return { tools: items.map((b) => b.getAttribute("aria-label")), checked: items.find((b) => b.getAttribute("aria-checked") === "true")?.getAttribute("aria-label") ?? null };
})()`);
/** The stage's middle, left of the pinned panel's room (`inset`), in viewport pixels. */
const stageMid = (inset = 0) => js<number>(`(() => { const s = document.querySelector("[data-stage]"); return s.getBoundingClientRect().left + (s.clientWidth - ${inset}) / 2; })()`);

/** The open Contents panel's box (null: folded). */
const contentsBox = () =>
  js<{ left: number; right: number; width: number } | null>(`(() => { const p = document.querySelector('[data-floating-panel="Contents"][data-state="open"]'); if (!p) return null; const r = p.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; })()`);
const columnBox = () => js<{ left: number; right: number; width: number }>(`(() => { const r = document.querySelector("[data-text-column]").getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; })()`);

function checkStacked(what: string, cards: MarginCardBox[]): void {
  const overlaps = cards.slice(1).filter((c, i) => c.top < cards[i]!.bottom - 0.5);
  check(`${what}: no two cards overlap`, overlaps.length === 0, cards.map((c) => [c.id, Math.round(c.top), Math.round(c.bottom)]));
  const widths = [...new Set(cards.map((c) => Math.round(c.width)))];
  equal(`${what}: every card is the same width`, widths, [300]);
}

async function textStage(): Promise<void> {
  step("12g. Markdown and code on the stage: margin cards beside their passages, Contents (~300 px, resizable, remembered; the column clear of it), the dock (markdown: Select, whole doc, Source; code: Select, Cut, whole file), the Source view, a code file's dock");
  reviewFile = "stage.md";
  fs.writeFileSync(path.join(workDir, "stage.md"), STAGE_DOC);
  fs.mkdirSync(path.join(workDir, ".roast"), { recursive: true });
  fs.writeFileSync(path.join(workDir, ".roast", "stage.md.json"), JSON.stringify(stageState(), null, 2));
  let run = await startRoast([], "stage.md");
  await setViewport(1440, 900);
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the stage doc", "Onboarding Plan");
  await js(`localStorage.setItem("roast-threads-pinned", "0"); localStorage.removeItem("roast-contents-width")`);
  await cdp.send("Page.reload");
  await waitText("the stage doc, unpinned", "Onboarding Plan");

  // Unpinned and wide: a card per open thread on a passage, beside it, stacked.
  await waitFor("the margin cards", async () => (await marginCards()).length === 4);
  await settle(); // they fade in
  let cards = await marginCards();
  equal("a card per open thread on a passage (not the resolved one, not the whole file)", cards.map((c) => c.id).sort(), ["c_0c01", "c_0c02", "c_0c03", "c_0c04"]);
  checkStacked("unpinned at 1440", cards);
  const column = await js<{ left: number; right: number; width: number }>(`(() => { const r = document.querySelector("[data-text-column]").getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; })()`);
  const mid = await stageMid();
  check("the reading column is ~680 px, centred", Math.abs(column.width - 680) < 2 && Math.abs(column.left + column.width / 2 - mid) < 2, { column, mid });
  check("the cards sit right of the column, on screen", cards.every((c) => c.left >= column.right + 8 && c.left + c.width <= 1440 - 8), cards);
  const fridayTop = (await paintedTop("By Friday"))!;
  const walkTop = (await paintedTop("a walk through"))!;
  const first = cards[0]!;
  check("the first card lines up with its passage", Math.abs(first.top - Math.min(fridayTop, walkTop)) <= 2, { card: first.top, friday: fridayTop, walk: walkTop });
  const buddy = cards.find((c) => c.id === "c_0c04")!;
  check("a card far down lines up with its passage", Math.abs(buddy.top - (await paintedTop("The buddy steps back"))!) <= 2, buddy);
  const read = cards.find((c) => c.id === "c_0c03")!;
  check("a card that would collide is nudged down, never up", read.top >= (await paintedTop("They also read"))! - 1, read);
  const friday = cards.find((c) => c.id === "c_0c01")!;
  check("an open card: where, your message, the agent's reply", friday.text.includes("line 7") && friday.text.includes("Staging first?") && friday.text.includes("agent Kept it, behind a flag"), friday.text);
  check("a draft card says draft", cards.find((c) => c.id === "c_0c02")!.text.includes("draft"));
  check("the cut draft is one line with Add note", read.text.includes("Cut · draft") && read.text.includes("Add note") && read.bottom - read.top < 48, read);
  check("a card asked of the agent says it's waiting", buddy.text.includes("waiting for the agent"), buddy.text);
  await themedShots("text-0-margin-cards");

  // Click a card: it opens to the whole thread, the rest move out of its way; Escape folds it.
  await clickSel('[data-margin-card="c_0c01"] [data-margin-folded]');
  await waitFor("the card opened", async () => (await marginCards()).find((c) => c.id === "c_0c01")?.focused === true);
  await settle();
  cards = await marginCards();
  const opened = cards.find((c) => c.id === "c_0c01")!;
  check("the opened card shows the thread: Reply, Resolve", opened.text.includes("Reply…") && opened.text.includes("Resolve"), opened.text);
  checkStacked("one card open", cards);
  equal("its passage is focused", await layer("roast-focus"), [SQ.friday]);
  check("no popover: the card is the thread's place", !(await popover()));
  await pressKey("Escape");
  await waitFor("Escape folds it", async () => !(await marginCards()).some((c) => c.focused));

  // A click on empty stage space folds an open card too; a click in the card, or a drag that selects text, doesn't.
  const openFriday = async (what: string) => {
    await clickSel('[data-margin-card="c_0c01"] [data-margin-folded]');
    await waitFor(what, async () => (await marginCards()).find((c) => c.id === "c_0c01")?.focused === true);
    await settle();
  };
  await openFriday("the card opened again");
  const inCardText = await js<{ x: number; y: number }>(`(() => { const r = document.querySelector('[data-margin-card="c_0c01"] [data-where]')?.getBoundingClientRect() ?? document.querySelector('[data-margin-card="c_0c01"]').getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 }; })()`);
  await clickAt(inCardText.x, inCardText.y);
  await sleep(200);
  check("a click in the open card keeps it open", (await marginCards()).find((c) => c.id === "c_0c01")?.focused === true);
  const empty = await js<{ x: number; y: number; ok: boolean }>(`(() => {
    const s = document.querySelector("[data-stage]").getBoundingClientRect();
    const col = document.querySelector("[data-text-column]").getBoundingClientRect();
    const x = Math.round(col.left - 40), y = Math.round(s.top + s.height / 2);
    const hit = document.elementFromPoint(x, y);
    return { x, y, ok: !!hit?.closest("[data-stage]") && !hit.closest("[data-margin-card], [data-hud] > * > *") };
  })()`);
  check("an empty spot on the stage, left of the column", empty.ok, empty);
  await clickAt(empty.x, empty.y);
  await waitFor("a click on empty stage space folds the card", async () => !(await marginCards()).some((c) => c.focused));
  await openFriday("the card opened once more");
  await selectPassage("Draft for the first two weeks");
  await sleep(200);
  check("a drag that selects text keeps the card open", (await marginCards()).find((c) => c.id === "c_0c01")?.focused === true);
  await pressKey("Escape"); // the selection's Comment button goes first
  await js(`window.getSelection().removeAllRanges()`);
  await waitFor("the Comment button gone", () => js<boolean>(`!document.querySelector("[data-comment-popover]")`));
  await pressKey("Escape");
  await waitFor("Escape folds it after the selection", async () => !(await marginCards()).some((c) => c.focused));

  // A click on a highlight opens its card, not a popover.
  const at = (await paintedPoint("roast-thread", "The buddy steps back"))!;
  await clickAt(at.x, at.y);
  await waitFor("its card opened", async () => (await marginCards()).find((c) => c.id === "c_0c04")?.focused === true);
  check("still no popover", !(await popover()));
  await pressKey("Escape");
  await waitFor("folded again", async () => !(await marginCards()).some((c) => c.focused));

  // The cut card's Add note.
  await clickSel('[data-margin-card="c_0c03"] button');
  await type("Nobody reads two years.");
  await pressEnter();
  await waitFor("the note stored", () => stored().threads.find((t) => t.id === "c_0c03")?.messages[0]?.text === "Nobody reads two years.");
  check("the cut card shows its note", (await marginCards()).find((c) => c.id === "c_0c03")!.text.includes("Nobody reads two years."));

  // Contents: the headings, the open threads per section, the section being read; a click goes there.
  await waitFor("the Contents panel", async () => (await contentsState()).open);
  let contents = await contentsState();
  equal("Contents lists h1 to h3", contents.items, ["Onboarding Plan", "Week one", "Week two", STAGE_LONG_HEADING, "Wrap-up"]);
  equal("an amber count of open threads per section", contents.counts, { "Week one": "3", "Week two": "1" });
  equal("at the top, the first section is current", contents.current, "Onboarding Plan");
  await clickSel('[data-contents-item="week-two"]');
  await waitFor("the stage at Week two", async () => (await contentsState()).current === "Week two");
  await settle();
  const head = await js<number>(`document.querySelector("#week-two").getBoundingClientRect().top - document.querySelector("[data-stage]").getBoundingClientRect().top`);
  check("a click scrolls its heading to the stage's top", head >= 0 && head < 40, head);
  equal("the current section follows", (await contentsState()).current, "Week two");
  await js(`document.querySelector("[data-stage]").scrollTo(0, 1e6)`);
  await waitFor("Contents tracks the scroll", async () => (await contentsState()).current === "Wrap-up");
  equal("scrolled to the end, the last section is current", (await contentsState()).current, "Wrap-up");
  await js(`document.querySelector("[data-stage]").scrollTo(0, 0)`);
  await waitFor("back to the top", async () => (await contentsState()).current === "Onboarding Plan");

  // Contents' width: ~300 px; the column clear of it; one line per heading, a tooltip only on one that doesn't fit.
  let panel = (await contentsBox())!;
  check("Contents opens ~300 px wide", Math.abs(panel.width - 300) < 1, panel);
  let col = await columnBox();
  check("the column keeps clear of the open Contents", col.left >= panel.right + 8, { col, panel });
  const lines = await js<{ heights: number[]; titled: string[] }>(`(() => ({
    heights: [...document.querySelectorAll("[data-contents-text]")].map((s) => s.getBoundingClientRect().height),
    titled: [...document.querySelectorAll("[data-contents-item][title]")].map((b) => b.title),
  }))()`);
  check("every heading on one line", lines.heights.every((h) => h > 0 && h < 24), lines.heights);
  equal("only the heading that doesn't fit has its full text as a tooltip", lines.titled, [STAGE_LONG_HEADING]);

  // Drag its right edge: wider, the column still clear, the cards still there; remembered across a reload.
  const edgeAt = () => js<{ x: number; y: number }>(`(() => { const r = document.querySelector("[data-resize-handle]").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  let edge = await edgeAt();
  await mouseDrag(edge, { x: edge.x + 100, y: edge.y });
  await waitFor("Contents 400 px wide", async () => Math.abs(((await contentsBox())?.width ?? 0) - 400) < 1);
  equal("the width is saved", await js<string | null>(`localStorage.getItem("roast-contents-width")`), "400");
  panel = (await contentsBox())!;
  col = await columnBox();
  check("wider: the column still clear of it", col.left >= panel.right + 8, { col, panel });
  await waitFor("…and the cards still beside the column", async () => (await marginCards()).length >= 4);
  await cdp.send("Page.reload");
  await waitText("the stage doc, reloaded", "Onboarding Plan");
  await waitFor("after a reload, Contents is as wide as you left it", async () => Math.abs(((await contentsBox())?.width ?? 0) - 400) < 1);
  // The arrow keys on the focused edge; a drag stops at 480; a double-click goes back to the default.
  await js(`document.querySelector("[data-resize-handle]").focus()`);
  await pressKey("ArrowLeft");
  await waitFor("ArrowLeft narrows it 16 px", async () => Math.abs(((await contentsBox())?.width ?? 0) - 384) < 1);
  edge = await edgeAt();
  await mouseDrag(edge, { x: edge.x + 400, y: edge.y });
  await waitFor("a drag stops at 480 px", async () => Math.abs(((await contentsBox())?.width ?? 0) - 480) < 1);
  col = await columnBox();
  check("at 480 px: the column still clear of it", col.left >= (await contentsBox())!.right + 8, col);
  edge = await edgeAt();
  await mouse("mouseMoved", edge.x, edge.y, { button: "none" });
  for (const n of [1, 2]) {
    await mouse("mousePressed", edge.x, edge.y, { clickCount: n, buttons: 1 });
    await mouse("mouseReleased", edge.x, edge.y, { clickCount: n, buttons: 0 });
  }
  await waitFor("a double-click: back to 300 px", async () => Math.abs(((await contentsBox())?.width ?? 0) - 300) < 1);
  equal("…and the saved width forgotten", await js<string | null>(`localStorage.getItem("roast-contents-width")`), null);
  await waitFor("the cards back", async () => (await marginCards()).length >= 4);
  await js(`document.activeElement?.blur()`);

  // The dock: Select text | a comment on the whole doc, Source. No Area, no Cut: R and X do nothing.
  const dock = await dockTools();
  equal("the dock's tools", dock.tools, ["Select text"]);
  equal("Select is on", dock.checked, "Select text");
  check("the dock has the whole-doc comment and Source", await js<boolean>(`!!document.querySelector('[data-text-dock] button[aria-label="Comment on the whole doc"]') && !!document.querySelector("[data-text-dock] [data-doc-source]")`));
  check("no Area or Cut in the markdown dock", await js<boolean>(`!document.querySelector('[data-text-dock] [aria-label="Area"]') && !document.querySelector('[data-text-dock] [aria-label="Cut"]')`));
  await sameKeys("markdown", "[data-text-dock]", [["Select text", "T"]], { hide: false });

  // X does nothing: a selection still offers Comment and Cut, and Cut cuts at once. With cards on, the
  // cut's own card asks for the note (one box: no note popover by the passage), its note field focused.
  await pressKey("x", "KeyX");
  const before = stored().threads.length;
  await selectPassage("A short retro closes the fortnight.");
  await waitFor("the selection offers Comment and Cut", () => js<boolean>(`(() => { const b = [...document.querySelectorAll("[data-comment-popover] button")].map((x) => x.textContent.trim()); return b.includes("Comment") && b.includes("Cut"); })()`));
  equal("X cut nothing", stored().threads.length, before);
  await clickButton("Cut");
  await waitFor("the cut stored", () => stored().threads.length === before + 1);
  const cutThread = stored().threads.find((t) => t.anchor?.quote === "A short retro closes the fortnight.") as (StoredThread & { kind?: string }) | undefined;
  equal("the selection's Cut cuts at once", cutThread?.kind, "cut");
  await waitFor("its margin card opens, the note field focused", noteCardFocused);
  await waitFor("one box: the card, no popover by the passage", async () => sameJson(await openBoxes(), { popovers: 0, cards: 1 }));
  await sleep(300);
  equal("still one box", await openBoxes(), { popovers: 0, cards: 1 });
  const noteCard = (await marginCards()).find((c) => c.focused)!;
  equal("the open card is the cut's", noteCard.id, cutThread?.id);
  check("the card: Cut, the struck passage, Undo, the note's hint and keys", ["Cut", "A short retro", "Undo", "A draft until Submit", "Enter", "Esc"].every((w) => noteCard.text.includes(w)) && !noteCard.text.includes("Reply…"), noteCard.text);
  equal("the note is optional", await js<string>(`document.activeElement.placeholder`), "Add a note (optional)");
  await shotHere("text-3-cut-card");
  await pressKey("Escape");
  await waitFor("Esc folds the card", async () => !(await marginCards()).some((c) => c.focused));
  await sleep(300);
  equal("…and keeps the cut, with no note", stored().threads.find((t) => t.id === cutThread?.id)?.messages.map((m) => m.text), [""]);
  check("its folded card: a cut draft with Add note", ((await marginCards()).find((c) => c.id === cutThread?.id)?.text ?? "").includes("Cut · draft"));
  equal("Select stays on", (await dockTools()).checked, "Select text");

  // A note: a click on empty stage space keeps the card while the note has text; Shift+Enter is a new line, Enter saves it and folds the card.
  await selectPassage("Wrap-up, note 3: lanterns");
  await clickButton("Cut");
  await waitFor("the second cut's card, note field focused", noteCardFocused);
  await type("Says it twice.");
  const emptySpot = await js<{ x: number; y: number }>(`(() => { const s = document.querySelector("[data-stage]").getBoundingClientRect(); const col = document.querySelector("[data-text-column]").getBoundingClientRect(); return { x: Math.round(col.left - 40), y: Math.round(s.top + s.height / 2) }; })()`);
  await clickAt(emptySpot.x, emptySpot.y);
  await sleep(200);
  check("a click on empty space keeps a card whose note has text", (await openBoxes()).cards === 1);
  await clickSel("[data-margin-card][data-focused] [data-cut-note] textarea");
  await pressEnter(SHIFT);
  await type("Drop it.");
  await pressEnter();
  await waitFor("Enter folds the card", async () => !(await marginCards()).some((c) => c.focused));
  await waitFor("the note reaches the review", async () => (await queuedCount()) === 0 && stored().threads.some((t) => t.anchor?.quote.startsWith("Wrap-up, note 3") && t.messages[0]?.text === "Says it twice.\nDrop it."));

  // Undo in the card drops the cut.
  const beforeUndo = stored().threads.length;
  await selectPassage("Wrap-up, note 5: lanterns");
  await clickButton("Cut");
  await waitFor("the third cut's card", noteCardFocused);
  await waitFor("the third cut stored", async () => stored().threads.length === beforeUndo + 1 && (await queuedCount()) === 0);
  await clickButton("Undo");
  await waitFor("Undo drops the cut", async () => stored().threads.length === beforeUndo && (await queuedCount()) === 0);
  await waitFor("…and its card", async () => !(await marginCards()).some((c) => c.text.includes("Wrap-up, note 5") || c.focused));
  check("…and its strike", ![...(await layer("roast-cut")), ...(await layer("roast-cut-focus"))].some((q) => q.startsWith("Wrap-up, note 5")));

  // roast is down: the cut queues (a temporary id); the card asks for its note all the same, and keeps
  // what you type when roast is back and the cut takes the server's id.
  await stop(run.child);
  await ended(run, "SIGTERM");
  await waitText("the agent-working status", "Agent is working"); // the header's status line: the page moves once
  await selectPassage("Wrap-up, note 7: lanterns");
  await clickButton("Cut");
  await waitFor("the queued cut's card, note field focused", noteCardFocused);
  await waitFor("the cut queued", async () => (await queuedCount()) >= 1);
  check("its card goes by a temporary id", ((await marginCards()).find((c) => c.focused)?.id ?? "").startsWith("tmp_"));
  await type("Waits");
  run = await startRoast([], "stage.md");
  await waitFor("the queue drained", async () => (await queuedCount()) === 0, 20000);
  await waitFor("the card now goes by the server's id", async () => /^c_/.test((await marginCards()).find((c) => c.focused)?.id ?? ""));
  check("the same card, still asking: the note kept, still focused", await noteCardFocused() && (await js<string>(`document.activeElement.value`)) === "Waits");
  await type(" for roast.");
  await pressEnter();
  await waitFor("the queued cut's note reaches the review", async () => (await queuedCount()) === 0 && stored().threads.some((t) => t.anchor?.quote.startsWith("Wrap-up, note 7") && t.messages[0]?.text === "Waits for roast."));
  await js(`document.querySelector("[data-stage]").scrollTo(0, 0)`);

  // The rendered doc has no line gutter: no line numbers, on hover or otherwise (Source has them).
  const para = await js<{ x: number; y: number }>(`(() => { const p = document.querySelector("article.doc p"); const r = p.getBoundingClientRect(); return { x: r.left + 20, y: r.top + 6 }; })()`);
  await mouse("mouseMoved", para.x, para.y, { button: "none" });
  check(
    "rendered: no line numbers in the margin, even on hover",
    await js<boolean>(`!document.querySelector("article.doc [data-lines], article.doc .code-ln") && [...document.querySelectorAll("article.doc :hover")].every((el) => { const c = getComputedStyle(el, "::after").content; return c === "none" || c === "normal" || c === '""'; })`),
  );
  // Source: the raw markdown in the code view; its threads there too; a comment made there shows rendered.
  await clickSel("[data-text-dock] [data-doc-source]");
  await waitFor("the source view", () => js<boolean>(`!!document.querySelector("article.doc .code-view")`));
  const raw = await js<string>(`document.querySelector("article.doc .code-view").innerText`);
  check("Source shows the raw markdown, numbered", raw.includes("## Week two") && raw.includes("**lantern** shed") && (await js<boolean>(`!!document.querySelector('.code-row[data-row="7"] .code-ln')`)), raw.slice(0, 120));
  check("the threads show in the source", (await layer("roast-thread")).some((q) => q.includes("By Friday they ship")), await layer("roast-thread"));
  await waitFor("the cards follow into the source", async () => (await marginCards()).length >= 4);
  checkStacked("source view", await marginCards());
  await selectPassage("**lantern** shed", "article.doc .code-view");
  await clickButton("Comment");
  await type("Which shed?");
  await clickButton("Add draft");
  await waitFor("the source comment stored", () => stored().threads.some((t) => t.messages[0]?.text === "Which shed?"));
  const shed = stored().threads.find((t) => t.messages[0]?.text === "Which shed?")!;
  equal("a comment in the source anchors to the rendered text", [shed.anchor?.quote, shed.anchor?.startLine], ["lantern shed", lineOf(STAGE_DOC, "**lantern** shed")]);
  await clickSel("[data-text-dock] [data-doc-source]");
  await waitFor("rendered again", () => js<boolean>(`!document.querySelector("article.doc .code-view") && !!document.querySelector("article.doc h1")`));
  await waitFor("the source's thread painted in the rendered doc", async () => [...(await layer("roast-thread")), ...(await layer("roast-focus"))].includes("lantern shed"));
  check("…and it has a margin card", (await marginCards()).some((c) => c.id === shed.id));

  // Pinned: no margin cards, the column centred between the open Contents and the Threads panel.
  await clickSel("[data-threads-toggle]");
  await clickSel("[data-threads-menu] [data-threads-pin]");
  await waitFor("pinned", () => js<boolean>(`!!document.querySelector("[data-threads-pinned]")`));
  await waitFor("no margin cards when pinned", async () => (await marginCards()).length === 0);
  await waitFor("pinned: Contents still open", async () => (await contentsBox()) !== null);
  const pinnedBoxes = () =>
    js<{ left: number; mid: number; right: number; panel: number; contents: number }>(`(() => { const c = document.querySelector("[data-text-column]").getBoundingClientRect(); const p = document.querySelector("[data-threads-pinned]").getBoundingClientRect(); const t = document.querySelector('[data-floating-panel="Contents"]').getBoundingClientRect(); return { left: c.left, mid: c.left + c.width / 2, right: c.right, panel: p.left, contents: t.right }; })()`);
  const between = (b: Awaited<ReturnType<typeof pinnedBoxes>>) => b.left >= b.contents + 8 && b.right <= b.panel && Math.abs(b.mid - (b.contents + b.panel) / 2) < 16;
  // The column follows the stage's width as the panel's room settles.
  await waitFor("pinned: the column settles between the panels", async () => between(await pinnedBoxes())).catch(() => undefined);
  const pinnedCol = await pinnedBoxes();
  check("pinned: the column clear of both panels, centred between them", between(pinnedCol), pinnedCol);
  await shotHere("text-1-pinned");
  // Pinned (no cards): a Cut's note is asked in the popover by the passage, as before.
  await selectPassage("Wrap-up, note 9: lanterns");
  await clickButton("Cut");
  await waitFor("pinned: the note popover, focused", () => js<boolean>(`!!document.activeElement?.closest("[data-cut-popover]") && document.activeElement.tagName === "TEXTAREA"`));
  await waitFor("pinned: the popover is the one box", async () => sameJson(await openBoxes(), { popovers: 1, cards: 0 }));
  await type("Pinned note.");
  await pressEnter();
  await waitFor("pinned: Enter closes the popover", () => js<boolean>(`!document.querySelector("[data-cut-popover]")`));
  await waitFor("pinned: the note reaches the review", async () => (await queuedCount()) === 0 && stored().threads.some((t) => t.anchor?.quote.startsWith("Wrap-up, note 9") && t.messages[0]?.text === "Pinned note."));
  await js(`document.querySelector("[data-stage]").scrollTo(0, 0)`);
  await clickSel("[data-threads-pinned] [data-threads-pin]");
  await waitFor("unpinned again: the cards are back", async () => (await marginCards()).length >= 4);

  // Narrow: no margin cards.
  await setViewport(390, 844);
  await waitFor("no margin cards at 390 px", async () => (await marginCards()).length === 0);
  check("390 px: nothing sticks out", !(await js<boolean>(`document.documentElement.scrollWidth > document.documentElement.clientWidth`)));
  await setViewport(1440, 900);
  await waitFor("wide again: the cards are back", async () => (await marginCards()).length >= 4);

  await stop(run.child);
  await ended(run, "SIGTERM");

  // A code file: the wider column, the dock (Select text, Cut | whole file), margin cards, Cut in the gutter at once.
  reviewFile = "stage.ts";
  fs.writeFileSync(path.join(workDir, "stage.ts"), CODE);
  run = await startRoast([], "stage.ts");
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitFor("the code view", () => js<boolean>(`!!document.querySelector("article.doc .code-view")`));
  const codeDock = await dockTools();
  equal("the code dock's tools", codeDock.tools, ["Select text", "Cut"]);
  await sameKeys("code", "[data-text-dock]", [["Select text", "T"], ["Cut", "X"]], { hide: false });
  check("the code dock has the whole-file comment", await js<boolean>(`!!document.querySelector('[data-text-dock] button[aria-label="Comment on the whole file"]') && !document.querySelector("[data-text-dock] [data-doc-source]")`));
  const codeCol = await js<number>(`document.querySelector("[data-text-column]").getBoundingClientRect().width`);
  check("the code column is wider, up to 1100 px", codeCol > 700 && codeCol <= 1100, codeCol);
  await gutterPick(3, 4);
  await type("Name these.");
  await clickButton("Add draft");
  await waitFor("the line comment stored", () => stored().threads.length === 1);
  await waitFor("its margin card", async () => (await marginCards()).length === 1);
  const codeCard = (await marginCards())[0]!;
  const rowTop = (await paintedTop("Loads the lantern rota"))!;
  check("the code card lines up with its lines", Math.abs(codeCard.top - rowTop) <= 2, { card: codeCard.top, row: rowTop });
  await pressKey("x", "KeyX");
  await waitFor("Cut on", async () => (await dockTools()).checked === "Cut");
  await gutterPick(7, 7);
  await waitFor("the gutter cut stored", () => stored().threads.length === 2);
  equal("Cut in the gutter cuts the lines at once", (stored().threads[1] as StoredThread & { kind?: string }).kind, "cut");
  await waitFor("code: its margin card asks for the note, focused", noteCardFocused);
  await waitFor("code: one box, no note popover", async () => sameJson(await openBoxes(), { popovers: 0, cards: 1 }));
  equal("code: the open card is the gutter cut's", (await marginCards()).find((c) => c.focused)?.id, stored().threads[1]!.id);
  await type("Debug only.");
  await pressEnter();
  await waitFor("code: Enter folds the card", async () => !(await marginCards()).some((c) => c.focused));
  await waitFor("code: the note reaches the review", async () => (await queuedCount()) === 0 && stored().threads[1]?.messages[0]?.text === "Debug only.");
  await pressKey("t", "KeyT");
  await shotHere("text-2-code");

  await js(`localStorage.removeItem("roast-threads-pinned")`);
  await setViewport(1400, 1000);
  await stop(run.child);
  await ended(run, "SIGTERM");
  reviewFile = "doc.md";
}

// ================================================================ end of the text views' steps

// ---------------------------------------------------------------- resizable table columns

const TABLES_DOC = `# Kiln Table

| Item | Cost | Notes |
| --- | ---: | --- |
| Lanterns | 240 | Volunteers hang the lanterns along the canal path, then light them row by row at dusk. |
| Candles | 60 | Spare boxes wait at the tram stop shelter in case the first batch burns down early. |
`;

/**
 * Drag a column's border from any row: an inner border trades width between
 * its two columns (the table keeps its width, inside the page), the rightmost
 * one changes the table's width but stops at the page's edge; nothing gets
 * selected; the widths survive a reload, and saved widths too wide for the
 * page scale down to fit; selections in cells still store the right lines; a
 * double-click fits a column from any row.
 */
async function markdownTables(): Promise<void> {
  step("12c. Tables: drag a column's border from any row; inner borders keep the table's width; the widths persist; comments in cells keep their lines");
  reviewFile = "tables.md";
  fs.writeFileSync(path.join(workDir, reviewFile), TABLES_DOC);
  const run = await startRoast([], reviewFile);
  // Run on its own (ROAST_E2E_ONLY=tables), the tab isn't on the review yet.
  if (!(await js<string>(`location.href`)).startsWith(`http://127.0.0.1:${reviewPort}/`)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  const ready = () => waitFor("the table", () => js<boolean>(`!!document.querySelector("article.doc table .doc-col-handle") && document.body.innerText.includes("Kiln Table")`));
  await ready();
  const width = (col: number) => js<number>(`document.querySelectorAll("article.doc table th")[${col}].getBoundingClientRect().width`);
  const tableWidth = () => js<number>(`document.querySelector("article.doc table").getBoundingClientRect().width`);
  const roomWidth = () => js<number>(`document.querySelector("article.doc .doc-table-wrap").clientWidth`);
  /** The table sits inside the page's text column: no wider than its wrapper, which doesn't scroll. */
  const insidePage = () =>
    js<boolean>(`(() => {
      const w = document.querySelector("article.doc .doc-table-wrap");
      const t = w.querySelector("table").getBoundingClientRect();
      return w.scrollWidth <= w.clientWidth && t.right <= w.getBoundingClientRect().right + 1;
    })()`);
  const pageScrollsSideways = () => js<boolean>(`document.documentElement.scrollWidth > window.innerWidth`);
  /** Column `col`'s border in table row `row` (0: the header). */
  const handleAt = (col: number, row: number) =>
    js<{ x: number; y: number }>(
      fn(
        `(col, row) => {
          const el = document.querySelectorAll("article.doc table tr")[row].querySelector('.doc-col-handle[data-col="' + col + '"]');
          el.scrollIntoView({ block: "center", inline: "nearest" });
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }`,
        col,
        row,
      ),
    );
  const dragHandle = async (col: number, row: number, dx: number) => {
    const at = await handleAt(col, row);
    await mouse("mouseMoved", at.x, at.y, { button: "none" });
    await mouse("mousePressed", at.x, at.y, { clickCount: 1, buttons: 1 });
    for (let i = 1; i <= 6; i++) await mouse("mouseMoved", at.x + (dx * i) / 6, at.y, { buttons: 1 });
    await mouse("mouseReleased", at.x + dx, at.y, { clickCount: 1, buttons: 0 });
    await sleep(200);
  };
  const doubleClick = async (col: number, row: number) => {
    const at = await handleAt(col, row);
    await mouse("mouseMoved", at.x, at.y, { button: "none" });
    await mouse("mousePressed", at.x, at.y, { clickCount: 1, buttons: 1 });
    await mouse("mouseReleased", at.x, at.y, { clickCount: 1, buttons: 0 });
    await mouse("mousePressed", at.x, at.y, { clickCount: 2, buttons: 1 });
    await mouse("mouseReleased", at.x, at.y, { clickCount: 2, buttons: 0 });
    await sleep(200);
    return at;
  };
  /** How many lines each row's cell in column `col` takes. */
  const linesIn = (col: number) =>
    js<number[]>(`[...document.querySelectorAll("article.doc tr")].map((tr) => {
      const tops = new Set();
      const walker = document.createTreeWalker(tr.cells[${col}], NodeFilter.SHOW_TEXT);
      for (let n; (n = walker.nextNode()); ) {
        const r = document.createRange();
        r.selectNodeContents(n);
        for (const b of r.getClientRects()) if (b.width > 0) tops.add(Math.round(b.top));
      }
      return tops.size;
    })`);
  const nothingSelected = () => js<boolean>(`window.getSelection().isCollapsed`);

  check("short cells stay on one line", await js<boolean>(`[...document.querySelectorAll("article.doc td")].filter((c) => c.textContent === "240" || c.textContent === "Lanterns").every((c) => getComputedStyle(c).whiteSpace === "nowrap")`));
  check("the page doesn't scroll sideways", !(await pageScrollsSideways()));
  check("every cell carries a handle on its right edge", await js<boolean>(`(() => { const cells = [...document.querySelectorAll("article.doc table th, article.doc table td")]; return cells.length === 9 && cells.every((c) => c.querySelector(":scope > .doc-col-handle")); })()`));
  equal("a cell's text is the model's: the handle adds none", await js<string>(`document.querySelectorAll("article.doc table td")[2].textContent`), "Volunteers hang the lanterns along the canal path, then light them row by row at dusk.");

  // Hovering a body cell's border lights the column's whole edge, every row.
  const hover = await handleAt(0, 2);
  await mouse("mouseMoved", hover.x, hover.y, { button: "none" });
  await sleep(100);
  check("a body cell's border shows the resize cursor", await js<boolean>(`getComputedStyle(document.elementFromPoint(${hover.x}, ${hover.y})).cursor === "col-resize"`));
  equal("hovering it lights the border in every row", await js<number>(`document.querySelectorAll('article.doc .doc-col-handle.is-hot[data-col="0"]').length`), 3);

  // An inner border, dragged from a body row: the two columns trade width, the table keeps its own.
  const [item0, cost0, table0] = [await width(0), await width(1), await tableWidth()];
  await dragHandle(0, 2, 30);
  const [item1, cost1, table1] = [await width(0), await width(1), await tableWidth()];
  check("dragging a body cell's border widens its column by the drag", Math.abs(item1 - item0 - 30) <= 3, { item0, item1 });
  check("the column on its right gives up the same width", Math.abs(cost0 - cost1 - 30) <= 3, { cost0, cost1 });
  check("the table keeps its width", Math.abs(table1 - table0) <= 2, { table0, table1 });
  check("and stays inside the page", await insidePage());
  check("the drag selects nothing", await nothingSelected());
  check("and opens no comment box", !(await js<boolean>(`[...document.querySelectorAll("button:not([data-dock-comment])")].some((b) => b.textContent.trim() === "Comment")`)));
  check("the table switches to fixed layout", await js<boolean>(`document.querySelector("article.doc table").style.tableLayout === "fixed"`));
  check("no border stays lit after the drag", await js<boolean>(`!document.querySelector("article.doc .doc-col-handle.is-dragging")`));

  // Dragged far, the border stops where the right-hand column hits its minimum: still the same width.
  await dragHandle(1, 1, 900);
  check("a long inner drag keeps the table's width too", Math.abs((await tableWidth()) - table0) <= 2, { table0, now: await tableWidth() });
  check("and the page's edge", await insidePage());
  await dragHandle(1, 0, -900);

  await cdp.send("Page.reload", {});
  await ready();
  await sleep(200);
  const reloaded = await width(0);
  check("the widths survive a reload", Math.abs(reloaded - item1) <= 1, { item1, reloaded });

  await commentOn("Spare boxes wait", "Order more candles.");
  await waitFor("the cell comment stored", async () => stored().threads.length === 1 && (await queuedCount()) === 0);
  const [t] = stored().threads;
  equal("a comment in a resized table's cell stores its line", [t!.anchor?.quote, t!.anchor?.startLine, t!.anchor?.endLine], ["Spare boxes wait", 6, 6]);
  await js(`window.getSelection().removeAllRanges()`);

  // The rightmost border changes the table's width, but never past the page.
  const wide = await tableWidth();
  await dragHandle(2, 2, -120);
  const narrow = await tableWidth();
  check("dragging the rightmost border in narrows the table", Math.abs(wide - narrow - 120) <= 3, { wide, narrow });
  await dragHandle(2, 1, 900);
  const room = await roomWidth();
  const widest = await tableWidth();
  check("dragging it out widens the table up to the page's edge, no further", widest <= room + 1 && widest >= room - 3, { widest, room });
  check("the table stays inside the page", await insidePage());
  check("and the page still doesn't scroll sideways", !(await pageScrollsSideways()));

  // A double-click on an inner border, from a body row, fits that column; the right-hand column pays.
  await dragHandle(0, 1, -300);
  const squeezed = await tableWidth();
  check("squeezed, the first column wraps", (await linesIn(0)).some((n) => n > 1), await linesIn(0));
  const fit = await doubleClick(0, 2);
  equal("a double-click on a body cell's border fits the column: every cell in it on one line", await linesIn(0), [1, 1, 1]);
  check("and keeps the table's width", Math.abs((await tableWidth()) - squeezed) <= 2, { squeezed, now: await tableWidth() });
  check("the double-click selects nothing", await nothingSelected());

  // On the rightmost border it may change the table's width, still within the page.
  await doubleClick(2, 0);
  check("a double-click on the rightmost border stays inside the page", await insidePage());
  check("within the fit cap", (await width(2)) <= 640, await width(2));
  await mouse("mouseMoved", fit.x, fit.y, { button: "none" });
  await themedShots("table-resized");

  // Saved widths wider than the page (it was wider then) scale down to fit it.
  await js(`(() => { const k = Object.keys(localStorage).find((k) => k.startsWith("roast-table-widths:")); localStorage.setItem(k, JSON.stringify([500, 300, 900])); })()`);
  await cdp.send("Page.reload", {});
  await ready();
  await sleep(200);
  check("saved widths too wide for the page scale down to fit it", await insidePage(), { table: await tableWidth(), room: await roomWidth() });
  const [a, b, c] = [await width(0), await width(1), await width(2)];
  check("keeping their proportions", a > b && c > a, { a, b, c });
  await themedShots("table-resized");

  await stop(run.child);
  await ended(run, "SIGTERM");
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- figures and raw HTML in a markdown review

const ROUTE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="120" viewBox="0 0 400 120"><rect width="400" height="120" fill="#2f6f8f"/><script>parent.__pwned = 9</script></svg>`;
const RENDER_DOC = (remote: string) => `# Canal Map

The lanterns follow the towpath from the lock to the tram stop.

<style>
@media screen {
  body { color: rgb(255, 0, 0); }

  article { display: none; }
}
</style>

<img src="diagrams/route.svg" alt="Route along the canal" width="100%">

![Paper lantern](pics/lantern.png)

Press <kbd>Ctrl</kbd> to light H<sub>2</sub>O lanterns.<br>Then wait.

![Lock gate photo](${remote})

<div align="center">
  <p>Volunteers meet at the <b>lock gate</b>.</p>
  <img src="data:image/png;base64,AAAA" alt="broken" onerror="window.__pwned = 1">
  <a href="javascript:window.__pwned = 2" onclick="window.__pwned = 4">bad link</a>
  <script>window.__pwned = 3</script>
  <iframe src="https://example.invalid/"></iframe>
</div>

<!-- a note the reader never sees -->

\`\`\`mermaid
flowchart LR
  Lock --> Bridge --> TramStop
\`\`\`

\`\`\`mermaid
flowchart LR
  this is not -->> valid ((
\`\`\`

Rain may delay the walk past the bridge.
`;

/** Screenshots `<name>-light` and `-dark` with `selector` at the top of the view, when ROAST_E2E_SHOTS is set. */
async function renderShots(name: string, selector: string): Promise<void> {
  if (!SHOTS) return;
  for (const value of ["light", "dark"]) {
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
    await js(`document.querySelector(${JSON.stringify(`article.doc ${selector}`)})?.scrollIntoView({ block: "start" }); document.querySelector("[data-stage]").scrollBy(0, -90)`);
    await sleep(700); // a diagram redraws in the new theme
    await shotHere(`${name}-${value}`);
  }
  await cdp.send("Emulation.setEmulatedMedia", { features: [] });
}

/** 1-based line of the first line holding `needle`. */
const lineOf = (doc: string, needle: string) => doc.split("\n").findIndex((l) => l.includes(needle)) + 1;

/** Drags from the first character of `from` to the last of `to` (text anywhere in the doc, in order). */
async function dragAcross(from: string, to: string): Promise<void> {
  await settle();
  const at = await js<{ x1: number; y1: number; x2: number; y2: number } | null>(
    fn(
      `(from, to) => {
        const root = document.querySelector("article.doc");
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes = [];
        let text = "";
        for (let n; (n = walker.nextNode()); ) { nodes.push({ n, s: text.length }); text += n.data; }
        const a = text.indexOf(from);
        const b = text.indexOf(to, a) + to.length - 1;
        if (a < 0 || b < a) return null;
        const rect = (o) => {
          const hit = nodes.find(({ n, s }) => s <= o && o < s + n.data.length);
          const r = document.createRange();
          r.setStart(hit.n, o - hit.s);
          r.setEnd(hit.n, o - hit.s + 1);
          return r.getBoundingClientRect();
        };
        nodes.find(({ n, s }) => s <= a && a < s + n.data.length).n.parentElement.scrollIntoView({ block: "start" });
        document.querySelector("[data-stage]").scrollBy(0, -140);
        const ra = rect(a), rb = rect(b);
        return { x1: ra.left + 1, y1: ra.top + ra.height / 2, x2: rb.right - 1, y2: rb.top + rb.height / 2 };
      }`,
      from,
      to,
    ),
  );
  if (!at) throw new Error(`can't find "${from}" … "${to}"`);
  await mouse("mouseMoved", at.x1, at.y1, { button: "none" });
  await mouse("mousePressed", at.x1, at.y1, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 8; i++) await mouse("mouseMoved", at.x1 + ((at.x2 - at.x1) * i) / 8, at.y1 + ((at.y2 - at.y1) * i) / 8, { buttons: 1 });
  await mouse("mouseReleased", at.x2, at.y2, { clickCount: 1, buttons: 0 });
}

/** Comments on the current selection and returns the stored anchor of the new thread. */
async function commentOnSelection(text: string): Promise<StoredThread["anchor"]> {
  const before = stored().threads.length;
  await clickButton("Comment");
  await type(text);
  await clickButton("Add draft");
  await waitFor("the comment stored", async () => stored().threads.length === before + 1 && (await queuedCount()) === 0);
  await js(`window.getSelection().removeAllRanges()`);
  return stored().threads.at(-1)!.anchor;
}

/**
 * Images (local by path and `<img>`, remote behind a button), raw HTML
 * (sanitised, `<style>` never applied), inline HTML and mermaid diagrams
 * render; text selections still store the right lines around and across them.
 */
async function markdownRendering(): Promise<void> {
  step("12e. Rendering: images, raw HTML and mermaid: images, a remote image on request, sanitised HTML, mermaid; selections keep their lines");
  let remoteHits = 0;
  const remote = http.createServer((req, res) => {
    remoteHits++;
    const png = makePng(8, 8, () => [200, 120, 20]);
    res.writeHead(200, { "content-type": "image/png", "content-length": png.length });
    res.end(png);
  });
  await new Promise<void>((r) => remote.listen(0, "127.0.0.1", r));
  cleanups.push(() => new Promise<void>((r) => remote.close(() => r())));
  const remoteUrl = `http://127.0.0.1:${(remote.address() as net.AddressInfo).port}/lock-gate.png`;
  const doc = RENDER_DOC(remoteUrl);

  check("no mermaid chunk loaded for docs without a diagram", !requested.some((u) => /mermaid/i.test(u)), requested.filter((u) => /mermaid/i.test(u)));
  reviewFile = "rendering.md";
  fs.writeFileSync(path.join(workDir, reviewFile), doc);
  fs.mkdirSync(path.join(workDir, "diagrams"));
  fs.writeFileSync(path.join(workDir, "diagrams", "route.svg"), ROUTE_SVG);
  fs.mkdirSync(path.join(workDir, "pics"));
  fs.writeFileSync(path.join(workDir, "pics", "lantern.png"), makePng(60, 40, () => [30, 140, 60]));
  const run = await startRoast([], reviewFile);
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitFor("the rendering doc", () => js<boolean>(`!!document.querySelector("article.doc h1") && document.querySelector("article.doc h1").textContent === "Canal Map"`));
  await waitFor("the images", () =>
    js<boolean>(`[...document.querySelectorAll("article.doc .doc-figure-image img")].filter((i) => i.complete && i.naturalWidth > 0).length >= 2`),
  );

  // Raw HTML: sanitised, never applied or run.
  equal("the <style> block shows as a quiet chip", await js(`document.querySelector("article.doc .doc-html-chip")?.textContent`), "style block, hidden");
  check("its CSS isn't applied", await js<boolean>(`getComputedStyle(document.querySelector("article.doc")).display !== "none" && getComputedStyle(document.body).color !== "rgb(255, 0, 0)"`));
  // A drawn diagram keeps Mermaid's own stylesheet, scoped to its svg: not the doc's.
  equal(
    "no style, script, iframe, link or meta from the doc reaches the page",
    await js(`[...document.querySelectorAll("article.doc style, article.doc script, article.doc iframe, article.doc link, article.doc meta")].filter((el) => !el.closest('[data-figure-kind="diagram"] svg')).length`),
    0,
  );
  check("no event handler or javascript: link survives", await js<boolean>(`![...document.querySelectorAll("article.doc *")].some((el) => [...el.attributes].some((a) => a.name.startsWith("on") || /^\\s*javascript:/i.test(a.value)))`));
  equal("nothing the doc wrote ran", await js(`window.__pwned ?? null`), null);
  check(
    "the HTML block's text renders",
    await js<boolean>(`[...document.querySelectorAll("article.doc .doc-html")].some((b) => b.innerText.includes("Volunteers meet at the lock gate."))`),
  );
  check("the comment is hidden", !(await bodyText()).includes("a note the reader never sees"));
  equal("inline HTML renders", await js(`(() => { const p = document.querySelector("article.doc kbd")?.closest("p"); return p && [p.querySelector("kbd").textContent, p.querySelector("sub").textContent, !!p.querySelector("br")]; })()`), ["Ctrl", "2", true]);

  // Images.
  const figure = (src: string) =>
    js<{ kind: string; start: string; end: string; tab: number; loaded: boolean; width: number; column: number } | null>(
      fn(
        `(src) => {
          const f = [...document.querySelectorAll("article.doc [data-figure-src]")].find((el) => el.dataset.figureSrc === src);
          if (!f) return null;
          const img = f.querySelector("img");
          return { kind: f.dataset.figureKind, start: f.dataset.startLine, end: f.dataset.endLine, tab: f.tabIndex, loaded: !!img && img.complete && img.naturalWidth > 0, width: Math.round(f.getBoundingClientRect().width), column: Math.round(document.querySelector("article.doc").getBoundingClientRect().width) };
        }`,
        src,
      ),
    );
  const svg = await figure("diagrams/route.svg");
  const svgLine = String(lineOf(doc, "diagrams/route.svg"));
  equal("an <img> renders from the doc's folder, with its figure attributes", svg && [svg.kind, svg.start, svg.end, svg.tab, svg.loaded], ["image", svgLine, svgLine, 0, true]);
  check("width=100% fills the column", !!svg && Math.abs(svg.width - svg.column) <= 2, svg);
  const png = await figure("pics/lantern.png");
  const pngLine = String(lineOf(doc, "pics/lantern.png"));
  equal("![alt](path) renders as an image", png && [png.kind, png.start, png.end, png.loaded], ["image", pngLine, pngLine, true]);
  const headers = await js<{ type: string; csp: string }>(`fetch("/api/asset?src=" + encodeURIComponent("diagrams/route.svg")).then((r) => ({ type: r.headers.get("content-type"), csp: r.headers.get("content-security-policy") }))`);
  check("the SVG is served with a script-blocking policy", headers.type === "image/svg+xml" && /sandbox/.test(headers.csp) && /default-src 'none'/.test(headers.csp), headers);

  const pending = await figure(remoteUrl);
  equal("a remote image waits behind a button, not yet a figure", pending && [pending.kind ?? null, pending.loaded, remoteHits], [null, false, 0]);
  check("the placeholder names the image", await js<boolean>(fn(`(src) => [...document.querySelectorAll("[data-figure-pending]")].some((f) => f.dataset.figureSrc === src && f.dataset.alt === "Lock gate photo")`, remoteUrl)));
  await renderShots("render-images", `[data-figure-src="diagrams/route.svg"]`);
  await clickLabelled("Load image", `[data-figure-pending] .doc-figure-load`);
  await waitFor("the remote image", async () => (await figure(remoteUrl))?.loaded);
  equal("Load image fetches it, once", remoteHits, 1);

  // Mermaid.
  await waitFor("the diagram", () => js<boolean>(`!!document.querySelector('article.doc [data-figure-kind="diagram"] svg')`), 30000);
  check("the mermaid runtime came as its own chunk", requested.some((u) => /mermaid/i.test(u)));
  const fence = [lineOf(doc, "```mermaid"), lineOf(doc, "Lock --> Bridge") + 1].map(String);
  equal(
    "the diagram renders, with its figure attributes",
    await js(`(() => { const f = document.querySelector('article.doc [data-figure-kind="diagram"]'); return [f.dataset.startLine, f.dataset.endLine, f.tabIndex, f.textContent.includes("Bridge")]; })()`),
    [...fence, 0, true],
  );
  check("its source starts hidden", await js<boolean>(`(() => { const d = document.querySelector('article.doc [data-figure-kind="diagram"]').closest(".doc-diagram"); return d.querySelector("pre").getClientRects().length === 0; })()`));
  const broken = await js<{ note: string; code: boolean } | null>(`(() => { const e = document.querySelector("article.doc .doc-diagram-error"); return e && { note: e.textContent, code: e.closest(".doc-diagram").querySelector("pre").getClientRects().length > 0 }; })()`);
  check("a diagram that doesn't parse shows its code with a note", !!broken && broken.code && broken.note.startsWith("Couldn't draw this diagram"), broken);
  await renderShots("render-diagram", `[data-figure-kind="diagram"]`);

  // Selections keep their lines around and across figures and HTML.
  await selectPassage("Rain may delay the walk");
  let anchor = await commentOnSelection("Name the backup date.");
  const rainLine = lineOf(doc, "Rain may delay");
  equal("a selection after the figures stores its line", [anchor?.quote, anchor?.startLine, anchor?.endLine], ["Rain may delay the walk", rainLine, rainLine]);

  await dragAcross("towpath", "Then wait");
  anchor = await commentOnSelection("Too much between these.");
  equal("a selection across the style block and images spans their lines", [anchor?.startLine, anchor?.endLine], [lineOf(doc, "towpath"), lineOf(doc, "Then wait")]);
  check("its quote reads the text around them", !!anchor?.quote.startsWith("towpath from the lock") && anchor.quote.endsWith("Then wait"), anchor?.quote);

  await selectPassage("lock gate");
  anchor = await commentOnSelection("Which gate?");
  const div = [lineOf(doc, '<div align="center">'), lineOf(doc, "</div>")];
  equal("a selection inside an HTML block takes the whole block's lines", [anchor?.startLine, anchor?.endLine], div);

  await clickButton("Source");
  await waitFor("the diagram's source", () => js<boolean>(`document.querySelector('article.doc [data-figure-kind="diagram"]').closest(".doc-diagram").querySelector("pre").getClientRects().length > 0`));
  await selectPassage("Lock --> Bridge");
  anchor = await commentOnSelection("Add the footbridge.");
  const srcLine = lineOf(doc, "Lock --> Bridge");
  equal("a selection in a diagram's source stores its line", [anchor?.quote, anchor?.startLine, anchor?.endLine], ["Lock --> Bridge", srcLine, srcLine]);
  await renderShots("render-source", `[data-figure-kind="diagram"]`);

  await stop(run.child);
  await ended(run, "SIGTERM");
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- PDF and image reviews

/** A minimal PDF, written by hand: one content stream per page, Helvetica, US Letter (612 x 792 pt). */
function makePdf(pages: string[]): Buffer {
  const objs: string[] = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((content, i) => {
    objs[4 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`;
    objs[5 + i * 2] = `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objs.length; id++) {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${id} 0 obj\n${objs[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const pdfText = (x: number, y: number, size: number, s: string) => `BT /F1 ${size} Tf ${x} ${y} Td (${s}) Tj ET`;

const LANTERNS = "Paper lanterns glow along the canal path.";
const REPORT_V1 = [
  `${pdfText(72, 700, 28, "Lantern Walk Report")}\n${pdfText(72, 640, 16, LANTERNS)}`,
  `${pdfText(72, 700, 22, "Route map")}\n${pdfText(72, 660, 14, "From the tram stop to the old pier.")}`,
  // a green bar: x 72-292, y 360-520 from the bottom, so 0.12-0.48 across and 0.34-0.55 down the page
  `${pdfText(72, 700, 22, "Budget summary")}\n0 0.6 0 rg 72 360 220 160 re f\n0 0 0 rg\n${pdfText(72, 330, 12, "Green bar: candles")}`,
];
// The agent's regenerated file: a new cover pushes the text to page 2, and page 3 is gone.
const REPORT_V2 = [pdfText(72, 700, 28, "Lantern Walk Report, second draft"), pdfText(72, 640, 16, LANTERNS)];

const storedOf = (file: string): Stored & { threads: (StoredThread & { anchor: StoredThread["anchor"] & { page?: number; rect?: Record<string, number>; picture?: string } })[] } =>
  JSON.parse(fs.readFileSync(path.join(workDir, ".roast", `${file}.json`), "utf8"));
type PagedThread = ReturnType<typeof storedOf>["threads"][number];
const pagedThreads = (file: string): PagedThread[] => storedOf(file).threads;

/** Drags across a page from one point to another, given as fractions of the page. */
async function dragOnPage(n: number, from: [number, number], to: [number, number], modifiers = 0): Promise<void> {
  await js(`document.querySelector('[data-page="${n}"]').scrollIntoView({ block: "center" })`);
  // The drag in the middle of the stage, clear of the tool dock at its bottom.
  await js(
    `(() => { const r = document.querySelector('[data-page="${n}"]').getBoundingClientRect(); const s = document.querySelector("[data-stage]"); const b = s.getBoundingClientRect(); const mid = r.top + r.height * ${(from[1] + to[1]) / 2}; s.scrollBy(0, mid - (b.top + b.height / 2)); })()`,
  );
  await settle();
  const box = await js<{ x: number; y: number; w: number; h: number }>(
    `(() => { const r = document.querySelector('[data-page="${n}"]').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`,
  );
  const [x1, y1] = [box.x + from[0] * box.w, box.y + from[1] * box.h];
  const [x2, y2] = [box.x + to[0] * box.w, box.y + to[1] * box.h];
  await mouse("mouseMoved", x1, y1, { button: "none", modifiers });
  await mouse("mousePressed", x1, y1, { clickCount: 1, buttons: 1, modifiers });
  for (let i = 1; i <= 6; i++) await mouse("mouseMoved", x1 + ((x2 - x1) * i) / 6, y1 + ((y2 - y1) * i) / 6, { buttons: 1, modifiers });
  await mouse("mouseReleased", x2, y2, { clickCount: 1, buttons: 0, modifiers });
}

/** The marks tool that's pressed, by its label, in `scope`. */
const pressedTool = (scope = "") =>
  js<string | null>(`document.querySelector('${scope} [role="toolbar"][aria-label="Marking tools"] [aria-checked="true"][aria-keyshortcuts]')?.getAttribute("aria-label") ?? null`);

/** A dock's tools (label, key, icon) and the pressed one; its Hide marks button's key, if it has one. */
const toolsIn = (dock: string) =>
  js<{ tools: [string, string][]; icons: Record<string, string>; checked: string | null; hide: string | null; titles: string[] }>(`(() => {
    const d = document.querySelector(${JSON.stringify(dock)});
    const items = [...(d?.querySelectorAll('[role="radio"][aria-keyshortcuts]') ?? [])];
    return {
      tools: items.map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-keyshortcuts")]),
      icons: Object.fromEntries(items.map((b) => [b.getAttribute("aria-label"), b.querySelector("svg")?.getAttribute("class") ?? ""])),
      checked: items.find((b) => b.getAttribute("aria-checked") === "true")?.getAttribute("aria-label") ?? null,
      hide: d?.querySelector("[data-hide-marks]")?.getAttribute("aria-keyshortcuts") ?? null,
      titles: [...(d?.querySelectorAll("button[aria-label]") ?? [])].map((b) => b.getAttribute("aria-label")),
    };
  })()`);

/** Each tool's icon as the first dock showed it: every dock draws the same tool the same. */
const TOOL_ICON_SEEN = new Map<string, string>();
/** Every tool letter (lib/toolKeys.ts). */
const ALL_TOOL_KEYS = ["T", "V", "R", "A", "O", "P", "X"];

/**
 * One key map for every dock: this dock shows these tools with these keys
 * (and the same icon as any other dock with that tool), each key picks its
 * tool, a letter for a tool it lacks does nothing, and Escape goes back to
 * the first tool (`escape: false` where Escape closes the view instead).
 */
async function sameKeys(kind: string, dock: string, want: [string, string][], opts: { hide: boolean; escape?: boolean }): Promise<void> {
  const got = await toolsIn(dock);
  equal(`${kind}: the dock's tools and their keys`, got.tools, want);
  equal(`${kind}: Hide marks (H)`, got.hide, opts.hide ? "H" : null);
  for (const [label, icon] of Object.entries(got.icons)) {
    const seen = TOOL_ICON_SEEN.get(label);
    if (seen === undefined) TOOL_ICON_SEEN.set(label, icon);
    else equal(`${kind}: ${label} has the same icon as in the other docks`, icon, seen);
  }
  for (const [label, k] of want) {
    await pressKey(k.toLowerCase(), `Key${k}`);
    await waitFor(`${kind}: ${k} picks ${label}`, async () => (await toolsIn(dock)).checked === label);
  }
  const last = want[want.length - 1]![0];
  for (const k of ALL_TOOL_KEYS.filter((x) => !want.some(([, w]) => w === x))) {
    await pressKey(k.toLowerCase(), `Key${k}`);
    await sleep(60);
    equal(`${kind}: ${k} isn't a tool here`, (await toolsIn(dock)).checked, last);
  }
  if (opts.escape === false) return;
  await pressKey("Escape");
  await waitFor(`${kind}: Escape goes back to ${want[0]![0]}`, async () => (await toolsIn(dock)).checked === want[0]![0]);
}

/** The dock's Threads and Submit buttons: the same height, radius and middle line. */
async function sameDockButtons(where: string): Promise<void> {
  const b = await js<{ threads: number[]; submit: number[]; radius: string[] }>(`(() => {
    const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.height, r.top + r.height / 2]; };
    const radius = (s) => getComputedStyle(document.querySelector(s)).borderRadius;
    return { threads: box("[data-threads-toggle]"), submit: box("[data-submit]"), radius: [radius("[data-threads-toggle]"), radius("[data-submit]")] };
  })()`);
  check(`${where}: Threads and Submit are the same height`, Math.abs(b.threads[0]! - b.submit[0]!) < 0.5, b);
  check(`${where}: …on the same middle line`, Math.abs(b.threads[1]! - b.submit[1]!) < 0.5, b);
  equal(`${where}: …with the same corners`, b.radius[0], b.radius[1]);
}

/** Cmd+Z (Ctrl+Z off a Mac) as a real key press: the modifier goes down first, then Z, as a hand does it. */
async function pressUndoKey(): Promise<void> {
  const modifiers = MOD_BIT;
  await holdMod(true);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers });
  await holdMod(false);
}

/** ⌘ on a Mac, Ctrl elsewhere: its bit in CDP's modifiers, and its key. */
const MOD_BIT = process.platform === "darwin" ? 4 : 2;
const MOD_KEY = process.platform === "darwin" ? { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91 } : { key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 };
const MOD_LABEL = process.platform === "darwin" ? "⌘" : "Ctrl";

/** Presses (or lets go of) ⌘ (Ctrl off a Mac) on its own. */
async function holdMod(down: boolean): Promise<void> {
  await cdp.send("Input.dispatchKeyEvent", { type: down ? "rawKeyDown" : "keyUp", ...MOD_KEY, modifiers: down ? MOD_BIT : 0 });
}

/** Types one character as a real key press (keydown, then the text), into whatever has focus. */
async function typeKey(ch: string): Promise<void> {
  const key = { key: ch, code: `Key${ch.toUpperCase()}`, windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0) };
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: ch, unmodifiedText: ch, ...key });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}

/** Clicks the element with this aria-label (or matching `selector`) with the mouse. */
async function clickLabelled(label: string, selector = `[aria-label="${label}"]`): Promise<void> {
  const find = `(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b) return null; b.scrollIntoView({ block: "nearest" }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;
  await waitFor(`"${label}"`, () => js(find));
  await settle();
  const at = await js<{ x: number; y: number }>(find);
  await clickAt(at.x, at.y);
}

/** A saved picture's size and the colour at its centre, decoded by the browser. */
async function pictureCentre(file: string): Promise<{ w: number; h: number; rgb: number[] }> {
  const b64 = fs.readFileSync(file).toString("base64");
  return js(`new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(img.width >> 1, img.height >> 1, 1, 1).data;
      resolve({ w: img.width, h: img.height, rgb: [d[0], d[1], d[2]] });
    };
    img.onerror = () => reject(new Error("not an image"));
    img.src = "data:image/png;base64,${b64}";
  })`);
}

/** A saved picture's size, and how many of its pixels are dark (text) and how many the red mark's. */
async function pictureInk(file: string): Promise<{ w: number; h: number; dark: number; red: number }> {
  const b64 = fs.readFileSync(file).toString("base64");
  return js(`new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let dark = 0, red = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] < 90 && d[i + 1] < 90 && d[i + 2] < 90) dark++;
        if (d[i] > 200 && d[i + 1] < 110 && d[i + 2] < 110) red++;
      }
      resolve({ w: img.width, h: img.height, dark, red });
    };
    img.onerror = () => reject(new Error("not an image"));
    img.src = "data:image/png;base64,${b64}";
  })`);
}

/** Saves a screenshot of the page as it is scrolled now, when ROAST_E2E_SHOTS is set. */
async function shotHere(name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await sleep(300);
  const { data } = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
}

const PAGED_NEXT = (file: string) =>
  `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked. If you made this file from a source, edit the source and regenerate the file. Then run \`roast ${file}\` again.`;

async function pdfReview(): Promise<void> {
  step("11. A PDF: a text comment and a marked area, Submit; the picture is a PNG of the area; threads re-attach to a regenerated file");
  const file = "report.pdf";
  fs.writeFileSync(path.join(workDir, file), makePdf(REPORT_V1));
  let run = await startRoast([], file);
  // Run on its own (ROAST_E2E_ONLY=pdf), the tab isn't open yet.
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitFor(
    "the PDF's text layer",
    () => js<boolean>(`[...document.querySelectorAll('.roast-page .textLayer[data-ready]')].some((l) => l.textContent.includes("Paper lanterns"))`),
    20000,
  );
  equal("three pages", await js<number>(`document.querySelectorAll(".roast-page").length`), 3);
  check(
    "pdf.js and its worker come from roast, not a CDN",
    await js<boolean>(`performance.getEntriesByType("resource").every((e) => new URL(e.name).host === location.host)`),
  );

  // Modes: a PDF opens on text selection, with a text cursor and the keys in the hint.
  equal("a PDF starts in text mode", await pressedTool(), "Select text");
  await sameKeys("pdf", '[aria-label="Marking tools"]', [["Select text", "T"], ["Area", "R"], ["Arrow", "A"], ["Circle", "O"], ["Pen", "P"]], { hide: true });
  equal("with a text cursor", await js<string>(`getComputedStyle(document.querySelector('[data-page="1"]')).cursor`), "text");
  check("the hint names the keys, not Alt", await js<boolean>(`(() => { const t = document.querySelector('[aria-label="Marking tools"]').textContent; return t.includes("pick a tool (R, A, O, P)") && !/Alt|⌥/.test(t); })()`));
  await selectPassage("Paper lanterns glow", '.roast-page[data-page="1"] .textLayer');
  await clickButton("Comment");
  // A tool's key typed in a comment box is just a letter.
  await waitFor("a focused text box", () => js<boolean>(`document.activeElement?.tagName === "TEXTAREA"`));
  await typeKey("r");
  equal("typing r in a comment box types it", await js<string>(`document.activeElement.value`), "r");
  equal("…and keeps the mode", await pressedTool(), "Select text");
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  equal("…and Backspace takes it out", await js<string>(`document.activeElement.value`), "");
  await type("Make this warmer.");
  await clickButton("Add draft");
  // R picks the area: a mark, no modifier held.
  await pressKey("r", "KeyR");
  await waitFor("the box tool by its key", async () => (await pressedTool()) === "Area");
  equal("a drawing mode has a crosshair", await js<string>(`getComputedStyle(document.querySelector('[data-page="3"]')).cursor`), "crosshair");
  await dragOnPage(3, [0.16, 0.38], [0.44, 0.52]);
  await type("Is this bar to scale?");
  await clickButton("Add draft");
  equal("the mode stays after a comment", await pressedTool(), "Area");
  // Two marks on one comment: a pen stroke, then an arrow.
  await clickLabelled("Pen");
  await dragOnPage(2, [0.15, 0.3], [0.5, 0.36]);
  await clickLabelled("Arrow");
  await dragOnPage(2, [0.7, 0.45], [0.55, 0.37]);
  await clickLabelled("Comment…", "[data-popover] textarea");
  await type("Mark the tram stop on the map.");
  await clickButton("Add draft");
  equal("the arrow tool stays on", await pressedTool(), "Arrow");
  await pressKey("Escape");
  await waitFor("Escape goes back to text", async () => (await pressedTool()) === "Select text");
  await waitFor("three threads stored", async () => storedOf(file).threads.length === 3 && (await queuedCount()) === 0);
  const [text, region, drawn] = storedOf(file).threads;
  const hintTools = ((drawn!.anchor as { hint?: { marks?: { tool: string }[] } }).hint?.marks ?? []).map((m) => m.tool);
  equal("pen and arrow marks are kept with the comment", hintTools, ["pen", "arrow"]);
  const dr = drawn!.anchor!.rect!;
  check("the rect covers both marks", drawn!.anchor!.page === 2 && dr.x! < 0.15 && dr.x! + dr.w! > 0.7 && dr.y! < 0.3 && dr.y! + dr.h! > 0.45, drawn!.anchor);
  check("and its picture is a PNG", isPng(fs.readFileSync(path.join(workDir, drawn!.anchor!.picture!))));
  await shotHere("4a-pdf-pen-and-arrow");
  equal("the text comment's anchor", [text!.anchor!.quote, text!.anchor!.page, text!.anchor!.startLine, text!.anchor!.endLine], ["Paper lanterns glow", 1, 0, 0]);
  const r = region!.anchor!.rect!;
  check(
    "the marked area's rect covers the drag",
    region!.anchor!.page === 3 && r.x! < 0.17 && r.x! + r.w! > 0.43 && r.y! < 0.39 && r.y! + r.h! > 0.51 && r.w! < 0.32 && r.h! < 0.18,
    region!.anchor,
  );
  equal("the picture's path", region!.anchor!.picture, `.roast/report.pdf.pictures/${region!.id}.png`);
  const picFile = path.join(workDir, region!.anchor!.picture!);
  check("the picture is a PNG", fs.existsSync(picFile) && isPng(fs.readFileSync(picFile)));
  const pic = await pictureCentre(picFile);
  const [pr, pg, pb] = pic.rgb;
  check("the picture shows the green bar", pg! > 100 && pr! < 80 && pb! < 80, pic);
  check("the picture is the marked area, not the page", pic.w < pic.h * 3 && pic.w < 1000, pic);
  const regionCard = (await cards()).find((c) => c.text.includes("Is this bar to scale?"));
  equal("the panel labels the marked area", regionCard?.lines, "page 3 · marked area");
  check("the marked area is outlined on the page", await js<boolean>(`!!document.querySelector('[data-page="3"] [data-region="${region!.id}"]')`));
  // Hide marks (H): the outlines, the marks and the pins go; H again brings them back.
  await pressKey("h", "KeyH");
  await waitFor("H hides the PDF's marks and pins", () => js<boolean>(`!document.querySelector(".roast-page [data-region]") && !document.querySelector("[data-pin]") && document.querySelector('[aria-label="Marking tools"] [data-hide-marks]').getAttribute("aria-pressed") === "true"`));
  await pressKey("h", "KeyH");
  await waitFor("H again shows them", () => js<boolean>(`!!document.querySelector('[data-page="3"] [data-region="${region!.id}"]') && !!document.querySelector("[data-pin]")`));
  await shotHere("4-pdf-marked-area");
  await js(`document.querySelector("[data-stage]")?.scrollTo(0, 0)`);
  await shotHere("5-pdf-text-comment");

  // Moving a mark: while you write the comment, on your draft comment, and undo takes a move back.
  await clickLabelled("Area");
  await dragOnPage(3, [0.6, 0.65], [0.8, 0.75]);
  const edge = await js<{ x: number; y: number }>(`(() => { const r = document.querySelector('[data-page="3"]').getBoundingClientRect(); return { x: r.left + r.width * 0.7, y: r.top + r.height * 0.65 }; })()`);
  await mouse("mouseMoved", edge.x, edge.y, { button: "none" });
  check("over a mark's line: a move cursor", await js<boolean>(`document.querySelector('[data-page="3"]').classList.contains("roast-grab")`));
  await dragOnPage(3, [0.7, 0.65], [0.6, 0.75]); // the top edge: 0.1 left, 0.1 down
  await clickLabelled("Comment…", "[data-popover] textarea");
  await type("Moved box.");
  await pressEnter();
  const movedT = await waitFor("the moved box's comment", () => pagedThreads(file).find((t) => t.messages[0]?.text === "Moved box."));
  const mr = movedT.anchor!.rect!;
  check("the comment goes out with the box where you moved it", mr.x! > 0.48 && mr.x! < 0.51 && mr.y! > 0.73 && mr.y! < 0.76 && mr.w! < 0.22, mr);
  const movedPic = path.join(workDir, movedT.anchor!.picture!);
  check("and its picture", isPng(fs.readFileSync(movedPic)));

  await dragOnPage(3, [0.78, 0.86], [0.92, 0.93]);
  await dragOnPage(3, [0.85, 0.86], [0.85, 0.81]); // move it up
  await clickLabelled("Undo"); // takes the move back, keeps the box
  await clickLabelled("Comment…", "[data-popover] textarea");
  await type("Undone move.");
  await pressEnter();
  const undone = await waitFor("the undone move's comment", () => pagedThreads(file).find((t) => t.messages[0]?.text === "Undone move."));
  const ur = undone.anchor!.rect!;
  check("undo takes back a move", ur.y! > 0.85 && ur.y! < 0.87 && ur.x! > 0.77 && ur.x! < 0.79, ur);

  // Your draft comment's box moves too: a new rect and picture.
  const before = fs.readFileSync(movedPic);
  await dragOnPage(3, [0.6, 0.75], [0.7, 0.75]); // the moved box's top edge, 0.1 right
  await waitFor("the draft's box moved", () => (pagedThreads(file).find((t) => t.id === movedT.id)?.anchor?.rect?.x ?? 0) > 0.58, 5000).catch(() => null);
  const mr2 = pagedThreads(file).find((t) => t.id === movedT.id)!.anchor!.rect!;
  check("a draft comment's mark moves, and its rect follows", mr2.x! > 0.58 && mr2.x! < 0.61 && Math.abs(mr2.y! - mr.y!) < 0.005, mr2);
  check("and its picture is made again", !fs.readFileSync(movedPic).equals(before));
  for (const t of [movedT, undone]) {
    await clickTitled("Delete draft", `#thread-${t.id}`);
    await clickButton("Delete"); // the confirm dialog
    await waitFor("the draft deleted", () => !storedOf(file).threads.some((x) => x.id === t.id));
  }
  // Cmd/Ctrl+Z takes back the last mark under way (out of the comment box: there it's the box's own undo).
  await dragOnPage(3, [0.6, 0.86], [0.7, 0.92]);
  await dragOnPage(3, [0.3, 0.87], [0.4, 0.91]); // left of the first: its comment box sits right of it
  await waitFor("a comment box", () => js<boolean>(`!!document.querySelector("[data-popover] textarea")`));
  await js(`document.activeElement?.blur()`);
  await pressUndoKey();
  await sleep(150);
  check("Cmd/Ctrl+Z takes back one mark: the other stays, with its box", await js<boolean>(`!!document.querySelector("[data-popover] textarea") && !document.querySelector('[aria-label="Marking tools"] [aria-label="Undo"]').disabled`));
  await pressUndoKey();
  await waitFor("…and again: no mark, no comment box", () => js<boolean>(`!document.querySelector("[data-popover] textarea")`));
  // Escape drops a mark under way first, and only then goes back to text.
  equal("still in box mode", await pressedTool(), "Area");
  await dragOnPage(3, [0.6, 0.86], [0.7, 0.92]);
  await waitFor("a comment box", () => js<boolean>(`!!document.querySelector("[data-popover] textarea")`));
  await pressKey("Escape");
  await waitFor("the mark dropped", () => js<boolean>(`!document.querySelector("[data-popover] textarea")`));
  equal("the first Escape keeps the tool", await pressedTool(), "Area");
  await pressKey("Escape");
  await waitFor("the second Escape: text mode", async () => (await pressedTool()) === "Select text");

  await clickButton("Submit");
  const out = await ended(run, "Submit of the PDF review");
  sameText(
    "PDF round output",
    out.stdout,
    `Review of report.pdf: round 1 submitted, 3 open threads

[${text!.id}] page 1: "Paper lanterns glow"
  you: Make this warmer.

[${drawn!.id}] page 2, marked area (picture: .roast/report.pdf.pictures/${drawn!.id}.png)
  you: Mark the tram stop on the map.

[${region!.id}] page 3, marked area (picture: .roast/report.pdf.pictures/${region!.id}.png)
  you: Is this bar to scale?

${PAGED_NEXT(file)}`,
  );

  // The agent replies and regenerates the PDF: the text moves to page 2, page 3 is gone.
  roastReply(text!.id, "Warmer wording on the new page.", false, file);
  roastReply(region!.id, "Dropped the chart.", false, file);
  fs.writeFileSync(path.join(workDir, file), makePdf(REPORT_V2));
  run = await startRoast([], file);
  await waitFor("re-attached on the new version", () => {
    const [t, g] = storedOf(file).threads;
    return t?.anchor?.page === 2 && g?.lost === true;
  });
  const [t2, g2, d2] = storedOf(file).threads;
  equal("the text thread follows its quote to page 2", [t2!.anchor!.page, t2!.lost], [2, false]);
  equal("a marked area on a page that's still there stays put", [d2!.anchor!.page, d2!.anchor!.rect, d2!.lost], [2, drawn!.anchor!.rect, false]);
  equal("the marked area on a page that's gone is lost, keeping its page and picture", [g2!.anchor!.page, g2!.lost, g2!.anchor!.picture], [3, true, region!.anchor!.picture]);
  await waitFor("two pages shown", () => js<boolean>(`document.querySelectorAll(".roast-page").length === 2`));
  await waitFor("the Lost section", async () => (await cards()).some((c) => c.lost && c.text.includes("Is this bar to scale?")));

  // Resolved threads stay on the page, faint, and a click still opens them.
  await clickButton("Resolve", "Paper lanterns glow");
  await clickButton("Resolve", `#thread-${drawn!.id}`);
  await waitFor("both resolved", async () => (await cards()).filter((c) => c.resolved).length === 2);
  await js(`document.querySelector('[data-page="2"]').scrollIntoView({ block: "start" }); document.querySelector("[data-stage]").scrollBy(0, -80)`);
  await settle();
  await waitFor("the resolved highlight", async () => (await layer("roast-resolved")).includes("Paper lanterns glow"));
  equal("a resolved passage stays highlighted, faint", [await layer("roast-resolved"), await layer("roast-thread")], [["Paper lanterns glow"], []]);
  equal("a resolved marked area stays outlined, faint", await js<string>(`document.querySelector('[data-region="${drawn!.id}"]')?.className.match(/roast-region[\\w-]*/)?.[0] ?? ""`), "roast-region-resolved");
  const ink = await js<{ painted: number; maxAlpha: number }>(`(() => {
    const c = document.querySelector('[data-page="2"] canvas:not([data-render])');
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let painted = 0, maxAlpha = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) { painted++; maxAlpha = Math.max(maxAlpha, d[i]); }
    return { painted, maxAlpha };
  })()`);
  check("its marks are still drawn, at about a third of their strength", ink.painted > 50 && ink.maxAlpha <= 0.45 * 255, ink);
  await shotHere("4b-pdf-resolved-marks");
  const scrolled = await js<number>(`document.querySelector("[data-stage]").scrollTop`);
  const inArea = await js<{ x: number; y: number }>(`(() => { const r = document.querySelector('[data-region="${drawn!.id}"]').getBoundingClientRect(); return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 }; })()`);
  await clickAt(inArea.x, inArea.y);
  await waitFor("the resolved area focused", () => js<boolean>(`document.querySelector('[data-region="${drawn!.id}"]').classList.contains("roast-region-focus")`));
  check("a click on it opens its thread in the sidebar", await js<boolean>(`!!document.querySelector("#thread-${drawn!.id} ul")`));
  equal("and the page doesn't move", await js<number>(`document.querySelector("[data-stage]").scrollTop`), scrolled);
  await stop(run.child);
  await ended(run, "SIGTERM");
}

// ---------------------------------------------------------------- the PDF stage (zoom, page step, thumbnails, pins)

const STAGE_PAGES = [1, 2, 3, 4, 5].map((n) =>
  [
    pdfText(72, 700, 24, `Stage page ${n}`),
    pdfText(72, 640, 14, n === 3 ? "Lanterns hang by the third bridge." : `Body text for page ${n}.`),
    pdfText(72, 400, 14, `Lower line on page ${n}.`),
  ].join("\n"),
);

/** The middle of the first character of `needle` on page `n`'s text layer, in viewport pixels, or null. */
const textPoint = (n: number, needle: string) =>
  js<{ x: number; y: number; top: number; bottom: number } | null>(
    fn(
      `(n, needle) => {
        const layer = document.querySelector('.roast-page[data-page="' + n + '"] .textLayer[data-ready]');
        if (!layer) return null;
        const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
        for (let t; (t = walker.nextNode()); ) {
          const at = t.data.indexOf(needle);
          if (at < 0) continue;
          const r = document.createRange();
          r.setStart(t, at);
          r.setEnd(t, at + 1);
          const b = r.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2, top: b.top, bottom: b.bottom };
        }
        return null;
      }`,
      n,
      needle,
    ),
  );

/** The stage's box, its scroll, and the pinned panel's room on the right. */
const stageNow = () =>
  js<{ top: number; left: number; w: number; h: number; inset: number }>(
    `(() => { const s = document.querySelector("[data-stage]"); const b = s.getBoundingClientRect(); return { top: b.top, left: b.left, w: s.clientWidth, h: s.clientHeight, inset: parseFloat(getComputedStyle(s).getPropertyValue("--threads-inset")) || 0 }; })()`,
  );
const pageBox = (n: number) =>
  js<{ top: number; left: number; right: number; bottom: number; width: number; height: number }>(
    `(() => { const r = document.querySelector('.roast-page[data-page="${n}"]').getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; })()`,
  );
const zoomNow = () => js<number>(`Number(document.querySelector("[data-pdf-view]").dataset.zoom)`);
const pressedPreset = () => js<string | null>(`document.querySelector('[data-zoom-preset][aria-pressed="true"]')?.dataset.zoomPreset ?? document.querySelector("[data-zoom-fold]")?.dataset.zoomPresetNow ?? null`);
const pageNumber = () => js<string>(`document.querySelector("[data-page-number]")?.textContent.trim() ?? ""`);
/** Whether page `n`'s bitmap is drawn at its size on screen (device pixels), not stretched. */
const crisp = (n: number) =>
  js<boolean>(`(() => { const c = document.querySelector('.roast-page[data-page="${n}"] canvas[data-render]'); return c.width > 0 && Math.abs(c.width - c.getBoundingClientRect().width * devicePixelRatio) <= 2; })()`);

async function clickSelector(selector: string): Promise<void> {
  const at = await waitFor(selector, () =>
    js<{ x: number; y: number } | null>(`(() => { const b = document.querySelector(${JSON.stringify(selector)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`),
  );
  await clickAt(at.x, at.y);
}

/** Waits for the zoom to move off `before`, then for the stage to rest. */
async function zoomed(what: string, before: number): Promise<number> {
  const z = await waitFor(what, async () => {
    const now = await zoomNow();
    return Math.abs(now - before) > 1e-3 ? now : null;
  });
  await settle();
  return z;
}

async function pdfStage(): Promise<void> {
  step("11b. The PDF stage: pages on a backdrop, Width and Page, ctrl+wheel zoom about the pointer, keys, page step, thumbnails with dots, margin pins, comments after a zoom, a phone");
  reviewFile = "stage.pdf";
  const file = "stage.pdf";
  fs.writeFileSync(path.join(workDir, file), makePdf(STAGE_PAGES));
  const run = await startRoast([], file);
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitFor(
    "the stage PDF",
    () => js<boolean>(`document.querySelector('.roast-page[data-page="1"] .textLayer[data-ready]')?.textContent.includes("Stage page 1") ?? false`),
    20000,
  );
  await settle();

  // Five white pages in one column, on Atom One's grey backdrop, the stage's full width.
  equal("five pages", await js<number>(`document.querySelectorAll(".roast-page").length`), 5);
  const look = await js<{ backdrop: string; page: string; fills: boolean; mode: string }>(
    `(() => { const v = document.querySelector("[data-pdf-view]"); const s = document.querySelector("[data-stage]"); return { backdrop: getComputedStyle(v).backgroundColor, page: getComputedStyle(document.querySelector(".roast-page")).backgroundColor, fills: v.getBoundingClientRect().width >= s.clientWidth - 1, mode: s.dataset.stageMode }; })()`,
  );
  const dark = await js<boolean>(`matchMedia("(prefers-color-scheme: dark)").matches`);
  equal("the backdrop and the pages", [look.backdrop, look.page], [dark ? "rgb(30, 33, 39)" : "rgb(229, 229, 230)", "rgb(255, 255, 255)"]);
  check("the backdrop spans the stage, which scrolls", look.fills && look.mode === "scroll", look);

  // Width: the default, the page as wide as the stage less the panels (the thumbnails' room on each side).
  equal("Width is the starting preset", await pressedPreset(), "width");
  let st = await stageNow();
  let p1 = await pageBox(1);
  check("Width: the page fills the stage less the panels", Math.abs(p1.width - (st.w - st.inset - 2 * 140)) <= 2, { page: p1.width, st });
  check("and is centred in it", Math.abs(p1.left - st.left - (st.w - st.inset - p1.width) / 2) <= 2, { p1, st });
  await waitFor("page 1 drawn at its size", () => crisp(1));

  // Page: the whole page on the stage, from its top.
  await js(`document.querySelector("[data-stage]").scrollTo(0, 0)`);
  await clickSelector('[data-zoom-preset="page"]');
  await waitFor("Page pressed", async () => (await pressedPreset()) === "page");
  await settle();
  st = await stageNow();
  p1 = await pageBox(1);
  check("Page: the whole page is on the stage", p1.top >= st.top && p1.bottom <= st.top + st.h && p1.height > st.h - 140, { p1, st });
  check("the zoom level reads as a percentage", /^\d+%$/.test(await js<string>(`document.querySelector("[data-zoom-level]").textContent`)));
  await clickSelector('[data-zoom-preset="width"]');
  await waitFor("Width pressed again", async () => (await pressedPreset()) === "width");
  await settle();

  // Ctrl + wheel over page 2's title: it zooms in, and the letter under the pointer stays under it.
  await js(`document.querySelector('.roast-page[data-page="2"]').scrollIntoView({ block: "start" }); document.querySelector("[data-stage]").scrollBy(0, -60)`);
  await waitFor("page 2's text", () => textPoint(2, "Stage page 2"));
  await settle();
  const at = (await textPoint(2, "Stage page 2"))!;
  const z0 = await zoomNow();
  await mouse("mouseMoved", at.x, at.y, { button: "none" });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: -100, modifiers: 2 });
  const z1 = await zoomed("ctrl+wheel zooms in", z0);
  const after = (await textPoint(2, "Stage page 2"))!;
  check("ctrl+wheel zooms in, about 1.28x a notch", z1 / z0 > 1.15 && z1 / z0 < 1.4, { z0, z1 });
  check("the point under the pointer stays put", Math.abs(after.x - at.x) <= 2 && Math.abs(after.y - at.y) <= 2, { at, after });
  equal("a zoom by hand presses no preset", await pressedPreset(), null);
  await waitFor("page 2 drawn again, crisp", () => crisp(2));
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: 100, modifiers: 2 });
  const z2 = await zoomed("ctrl+wheel zooms out", z1);
  const back = (await textPoint(2, "Stage page 2"))!;
  check("zooming out keeps it too", z2 < z1 && Math.abs(back.x - at.x) <= 2 && Math.abs(back.y - at.y) <= 2, { at, back });

  // Keys: + and − step the zoom, 0 is Width.
  await pressKey("+", "Equal");
  const plus = await zoomed("+ zooms in", z2);
  await pressKey("-", "Minus");
  const minus = await zoomed("- zooms out", plus);
  check("+ steps up, - steps down", plus > z2 && minus < plus, { z2, plus, minus });
  await pressKey("0", "Digit0");
  await waitFor("0 is Width", async () => (await pressedPreset()) === "width");
  await settle();

  // The page step: the page most in view; the arrows; type a page; PageUp.
  await js(`document.querySelector("[data-stage]").scrollTo(0, 0)`);
  await waitFor("page 1 current", async () => (await pageNumber()) === "1 / 5");
  // Beside the pinned panel the dock is compact (lib/dockFit.ts): just "1 / 5", and PageDown steps as Next page does.
  if (await js<boolean>(`!!document.querySelector('[aria-label="Next page"]')`)) await clickLabelled("Next page");
  else await pressKey("PageDown");
  await waitFor("page 2 current", async () => (await pageNumber()) === "2 / 5");
  st = await stageNow();
  check("Next page brings page 2 to the top", Math.abs((await pageBox(2)).top - st.top - 16) <= 2, await pageBox(2));
  await clickSelector("[data-page-number]");
  await waitFor("the page box", () => js<boolean>(`document.activeElement?.getAttribute("aria-label") === "Go to page"`));
  await cdp.send("Input.insertText", { text: "4" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await waitFor("page 4 current", async () => (await pageNumber()) === "4 / 5");
  check("a typed page comes to the top", Math.abs((await pageBox(4)).top - st.top - 16) <= 2, await pageBox(4));
  await pressKey("PageUp");
  await waitFor("PageUp: page 3", async () => (await pageNumber()) === "3 / 5");

  // Thumbnails: one per page, drawn, the current one ringed; a click goes to its page.
  equal("the Pages panel is open", await js<string | null>(`document.querySelector('[data-floating-panel="Pages"]')?.dataset.state ?? null`), "open");
  equal("a thumbnail per page", await js<number>(`document.querySelectorAll("[data-thumb]").length`), 5);
  await waitFor("thumbnails drawn", () => js<boolean>(`document.querySelectorAll("[data-thumb] canvas[data-ready]").length >= 3`));
  equal("the current page's thumbnail is ringed", await js<string[]>(`[...document.querySelectorAll("[data-thumb][data-current]")].map((t) => t.dataset.thumb)`), ["3"]);
  await clickSelector('[data-thumb="5"]');
  await waitFor("thumbnail 5: page 5", async () => (await pageNumber()) === "5 / 5");
  check("page 5 is on the stage", (await pageBox(5)).top < st.top + st.h / 2, await pageBox(5));

  // A selection comment after zooming in: its quote and page; a dot on page 3's thumbnail; a pin in its margin.
  const zw = await zoomNow();
  await pressKey("+", "Equal");
  await zoomed("zoomed in", zw);
  await js(`document.querySelector('.roast-page[data-page="3"]').scrollIntoView({ block: "start" })`);
  await waitFor("page 3's text", () => textPoint(3, "Lanterns hang"));
  await selectPassage("Lanterns hang by the third bridge", '.roast-page[data-page="3"] .textLayer');
  await clickButton("Comment");
  await type("Which bridge is the third?");
  await clickButton("Add draft");
  const sel = await waitFor("the selection comment stored", () => pagedThreads(file).find((t) => t.messages[0]?.text === "Which bridge is the third?"));
  equal("its anchor, after a zoom", [sel.anchor?.quote, sel.anchor?.page], ["Lanterns hang by the third bridge", 3]);
  await waitFor("a dot on page 3's thumbnail", () => js<boolean>(`!!document.querySelector('[data-thumb="3"][data-dot]')`));
  equal("only page 3 has a dot", await js<string[]>(`[...document.querySelectorAll("[data-thumb][data-dot]")].map((t) => t.dataset.thumb)`), ["3"]);
  await waitFor("a pin by the passage", () => js<boolean>(`!!document.querySelector('[data-page="3"] [data-pin="${sel.id}"]')`));
  const pin = await js<{ left: number; top: number; text: string }>(`(() => { const p = document.querySelector('[data-pin="${sel.id}"]'); const r = p.getBoundingClientRect(); return { left: r.left, top: r.top, text: p.textContent }; })()`);
  const line = (await textPoint(3, "Lanterns hang"))!;
  const p3 = await pageBox(3);
  check("the pin sits in the page's right margin, level with its passage", pin.left >= p3.right && pin.left < p3.right + 40 && Math.abs(pin.top - line.top) < 16, { pin, line, p3 });
  equal("numbered", pin.text, "1");

  // An area mark after the zoom: its rect in page shares, as at any zoom; a second pin.
  await pressKey("r", "KeyR");
  await waitFor("the box tool", async () => (await pressedTool()) === "Area");
  await dragOnPage(4, [0.2, 0.3], [0.5, 0.45]);
  await type("Box after a zoom.");
  await clickButton("Add draft");
  const box = await waitFor("the area comment stored", () => pagedThreads(file).find((t) => t.messages[0]?.text === "Box after a zoom."));
  const br = box.anchor!.rect!;
  check(
    "the marked area's rect covers the drag",
    box.anchor!.page === 4 && Math.abs(br.x! - 0.2) < 0.02 && Math.abs(br.y! - 0.3) < 0.02 && Math.abs(br.x! + br.w! - 0.5) < 0.02 && Math.abs(br.y! + br.h! - 0.45) < 0.02,
    box.anchor,
  );
  check("and its picture is a PNG", isPng(fs.readFileSync(path.join(workDir, box.anchor!.picture!))));
  await pressKey("Escape");
  await waitFor("back to text", async () => (await pressedTool()) === "Select text");
  await waitFor("pin 2 on page 4", () => js<boolean>(`document.querySelector('[data-pin="${box.id}"]')?.textContent === "2"`));

  // A pin opens its thread (the pinned panel: its card unfolds there).
  await clickSelector(`[data-pin="${sel.id}"]`);
  await waitFor("the pin's thread unfolded", () => js<boolean>(`!!document.querySelector("#thread-${sel.id} ul")`));
  await shotHere("11b-pdf-stage");

  // A phone: Width fits the screen, the thumbnails fold to a button, the page step is a pill, the docks fit.
  await setViewport(390, 844);
  await waitFor("Width on a phone", async () => {
    const s = await stageNow();
    const p = await pageBox(1);
    return Math.abs(p.width - (s.w - 16)) <= 2;
  });
  equal("the thumbnails fold to a button", await js<string | null>(`document.querySelector('[data-floating-panel="Pages"]')?.dataset.state ?? null`), "closed");
  check("the page step is a pill", await js<boolean>(`!!document.querySelector("[data-page-pill] [data-page-number]")`));
  type Edge = { l: number; r: number; t: number; b: number };
  const fit = await js<{ docks: Edge[]; bodyScrolls: boolean }>(
    `({ docks: [...document.querySelectorAll('[data-hud] [role="toolbar"]')].filter((d) => !d.parentElement.closest('[role="toolbar"]')).map((d) => { const r = d.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; }), bodyScrolls: document.documentElement.scrollWidth > innerWidth + 1 })`,
  );
  const overlap = (a: Edge, b: Edge) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
  // A phone: the zoom dock folds into the tool dock (lib/dockFit.ts), one dock on two rows.
  check(
    "the docks fit the screen and don't overlap",
    fit.docks.every((d) => d.l >= 0 && d.r <= 390) && fit.docks.every((a, i) => fit.docks.every((b, j) => i === j || !overlap(a, b))) && !fit.bodyScrolls,
    fit,
  );
  check("the zoom folds into the tool dock", await js<boolean>(`!!document.querySelector('[data-hud-slot="bottom-center"] [data-tool-dock] [data-zoom-fold]') && !document.querySelector("[data-zoom-dock]")`));
  // The pin sits on the page's edge (no margin), and opens the thread popover by its passage.
  await js(`document.querySelector('.roast-page[data-page="3"]').scrollIntoView({ block: "center" })`);
  await settle();
  const pinPhone = await js<{ right: number; pageRight: number }>(
    `(() => { const r = document.querySelector('[data-pin="${sel.id}"]').getBoundingClientRect(); return { right: r.right, pageRight: document.querySelector('[data-page="3"]').getBoundingClientRect().right }; })()`,
  );
  check("on a phone the pin is on the page", pinPhone.right <= pinPhone.pageRight, pinPhone);
  await clickSelector(`[data-pin="${sel.id}"]`);
  await waitFor("the thread popover", async () => (await popover())?.id === sel.id);
  const byPassage = async () => {
    const pop = await popover();
    const l = await textPoint(3, "Lanterns hang");
    return pop && l ? Math.min(Math.abs(pop.top - l.bottom), Math.abs(pop.bottom - l.top)) : 999;
  };
  check("the popover is by its passage", (await byPassage()) < 24, await byPassage());
  // Zoomed, the popover follows its passage.
  const zp = await zoomNow();
  await pressKey("+", "Equal");
  await zoomed("zoomed with the popover open", zp);
  await waitFor("the popover by its passage after the zoom", async () => (await byPassage()) < 24, 5000).catch(() => null);
  check("after a zoom the popover is by its passage still", (await byPassage()) < 24, await byPassage());
  await shotHere("11b-pdf-stage-phone");
  await pressKey("Escape");
  await setViewport(1400, 1000);

  await stop(run.child);
  await ended(run, "SIGTERM");
}

/** The page's thread popover (narrow screens): its thread id and text, or null. */
const popover = () =>
  js<{ id: string; text: string; top: number; bottom: number } | null>(
    `(() => { const p = document.querySelector("[data-thread-popover]"); if (!p) return null; const c = p.querySelector("article"); const r = p.getBoundingClientRect(); return { id: c?.dataset.thread ?? "", text: p.innerText, top: r.top, bottom: r.bottom }; })()`,
  );

async function setViewport(width: number, height: number): Promise<void> {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(250);
}

/** Viewport point at the middle of the first character of `needle` in the doc, or null. */
const docPoint = (needle: string) =>
  js<{ x: number; y: number } | null>(
    fn(
      `(needle) => {
        const root = document.querySelector("article.doc");
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n; (n = walker.nextNode()); ) {
          const at = n.data.indexOf(needle);
          if (at < 0) continue;
          const r = document.createRange();
          r.setStart(n, at);
          r.setEnd(n, at + 1);
          const b = r.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        }
        return null;
      }`,
      needle,
    ),
  );

/** Viewport point inside the first line of the painted range (in highlight layer `name`) whose text includes `needle`. */
const paintedPoint = (name: string, needle: string) =>
  js<{ x: number; y: number } | null>(
    fn(
      `(name, needle) => {
        const r = [...(CSS.highlights.get(name) ?? [])].find((x) => x.toString().replace(/\\s+/g, " ").includes(needle));
        const b = r && [...r.getClientRects()].find((x) => x.width > 4);
        return b ? { x: b.left + Math.min(b.width / 2, 20), y: b.top + b.height / 2 } : null;
      }`,
      name,
      needle,
    ),
  );

/** Scrolls (the test, not the tab) so a painted passage sits at `y` in the viewport, then returns a point on it. */
async function bringTo(name: string, needle: string, y: number): Promise<{ x: number; y: number }> {
  const at = await paintedPoint(name, needle);
  if (!at) throw new Error(`not painted in ${name}: ${needle}`);
  await js(`document.querySelector("[data-stage]").scrollBy(0, ${at.y - y})`);
  await sleep(150);
  return (await paintedPoint(name, needle))!;
}

/** A button by its text, inside `scope` (a selector), without scrolling anything. */
const buttonIn = (scope: string, label: string) =>
  js<{ x: number; y: number } | null>(
    `(() => { const s = document.querySelector(${JSON.stringify(scope)}); const b = s && [...s.querySelectorAll("button:not([data-dock-comment])")].find((el) => el.textContent.trim().startsWith(${JSON.stringify(label)})); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );

async function pressKey(key: string, code = key): Promise<void> {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code });
}

/**
 * The review on a phone-width screen, and the wide layout's highlight click.
 * Nothing here scrolls the page but the test itself and a thread picked in
 * the drawer.
 */
async function narrowScreen(): Promise<void> {
  step("9b. Resolved passages stay faint and clickable; a phone-width screen: popovers and a drawer, the page never scrolls by itself");
  const run = await startRoast();
  await waitFor("the tab back online", async () => !(await bodyText()).includes("Agent is working"));
  const resolvedQuotes = [Q.cost, Q.spacing, Q.rain, Q.volunteers].sort();
  equal("every resolved passage stays painted, faint", await layer("roast-resolved"), resolvedQuotes);

  // Wide: a click on a highlight shows its thread in the sidebar; the page stays put.
  let at = await bringTo("roast-resolved", Q.spacing, 500);
  await settle();
  let y0 = await js<number>(`document.querySelector("[data-stage]").scrollTop`);
  await clickAt(at.x, at.y);
  await waitFor("the focus highlight", async () => (await layer("roast-focus")).length === 1);
  equal("wide: a click on a resolved passage focuses its thread", await layer("roast-focus"), [Q.spacing]);
  check("its card opens in the sidebar", (await cardFor(Q.spacing))?.collapsed === false, await cardFor(Q.spacing));
  await settle();
  equal("wide: the page doesn't scroll", await js<number>(`document.querySelector("[data-stage]").scrollTop`), y0);
  await sameDockButtons("wide");

  await setViewport(390, 844);
  await waitFor("the narrow layout", () => js<boolean>(`!document.querySelector("[data-threads-pinned]") && !!document.querySelector("[data-threads-toggle]")`));
  await sameDockButtons("390 px");
  const bar = await js<{ toggle: number; submit: number; header: boolean; overflow: boolean; label: string; count: string }>(`(() => {
    const top = (s) => document.querySelector(s).getBoundingClientRect().top;
    return { toggle: top("[data-threads-toggle]"), submit: top("[data-submit]"), header: !!document.querySelector("header"),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, label: document.querySelector("[data-threads-toggle]").getAttribute("aria-label"),
      count: document.querySelector("[data-threads-count]").textContent };
  })()`);
  check("no header; Threads and Submit side by side in the dock, nothing sticks out", Math.abs(bar.toggle - bar.submit) < 4 && !bar.header && !bar.overflow, bar);
  // Open: the agent has seen it (a thread that is all drafts is under Drafts).
  const openNow = stored().threads.filter((t) => t.state === "open" && !t.messages.every((m) => m.status === "draft")).length;
  equal("the Threads button counts the open threads", [bar.label, bar.count], [`Threads, ${openNow} open`, String(openNow)]);
  equal("no threads list under the doc", (await cards()).length, 0);
  const tip = await hoverSubmit();
  check("the Submit tooltip fits on a phone", tip.shown && tip.text.length > 0 && !(await js<boolean>(`document.documentElement.scrollWidth > document.documentElement.clientWidth`)), tip);

  // A click on a highlight: the thread in a popover by the passage.
  at = await bringTo("roast-resolved", Q.rain, 300);
  y0 = await js<number>(`document.querySelector("[data-stage]").scrollTop`);
  await clickAt(at.x, at.y);
  let pop = await waitFor("the popover", async () => {
    const p = await popover();
    return p?.text.includes("Add a covered fallback route.") && p;
  });
  equal("narrow: the click opens the thread in a popover", pop.id, stored().threads.find((t) => t.anchor?.quote === Q.rain)?.id);
  // Under the passage, or over it when there's more room there.
  check("by its passage", (pop.top > at.y && pop.top < at.y + 60) || (pop.bottom < at.y && pop.bottom > at.y - 60), { pop, at });
  check("the full thread: messages, reply box, reopen", ["Add a covered fallback route.", "Added the map link.", "Reply…", "Reopen"].every((s) => pop.text.includes(s)), pop.text);
  equal("narrow: the page doesn't scroll", await js<number>(`document.querySelector("[data-stage]").scrollTop`), y0);
  await shotHere("narrow-1-popover");

  // Another highlight swaps it; Escape closes it.
  // (One above it: the popover covers the lines under its passage.)
  at = (await paintedPoint("roast-resolved", Q.spacing))!;
  check("the next passage is on screen", at.y > 60 && at.y < 844, at);
  await clickAt(at.x, at.y);
  pop = await waitFor("the other thread's popover", async () => {
    const p = await popover();
    return p?.text.includes("Is 2m spacing enough for the wind?") && p;
  });
  equal("another highlight swaps the popover", (await js<number>(`document.querySelectorAll("[data-thread-popover]").length`)), 1);
  equal("still no scroll", await js<number>(`document.querySelector("[data-stage]").scrollTop`), y0);
  await pressKey("Escape");
  await waitFor("the popover closed", async () => (await popover()) === null);
  await clickAt(at.x, at.y);
  await waitFor("the popover again", async () => (await popover()) !== null);
  await clickAt(6, 6); // the stage's top-left corner, clear of the doc

  await waitFor("a click outside closes it", async () => (await popover()) === null);

  // A new comment: the box over the selection, then the thread stays by the passage.
  const wind = (await docPoint("Wind above forty"))!;
  await js(`document.querySelector("[data-stage]").scrollBy(0, ${wind.y - 400})`);
  await selectPassage("Wind above forty kilometres");
  y0 = await js<number>(`document.querySelector("[data-stage]").scrollTop`);
  const comment = await waitFor("the Comment button", () => buttonIn("body", "Comment"));
  await clickAt(comment.x, comment.y);
  await type("Is forty the council's limit?");
  await pressEnter();
  pop = await waitFor("the new thread's popover", async () => {
    const p = await popover();
    return p?.text.includes("Is forty the council's limit?") && p;
  });
  equal("creating a comment doesn't scroll", await js<number>(`document.querySelector("[data-stage]").scrollTop`), y0);
  const made = await waitFor("the comment stored", () => stored().threads.find((t) => t.anchor?.quote === "Wind above forty kilometres"));
  await waitFor("the popover follows it to the server's id", async () => (await popover())?.id === made.id, 5000).catch(() => null);
  equal("the popover stays with the new thread", (await popover())?.id, made.id);
  equal("still no scroll", await js<number>(`document.querySelector("[data-stage]").scrollTop`), y0);
  await pressKey("Escape");

  // The drawer: every thread; picking one goes to its passage and opens its popover.
  await js(`document.querySelector("[data-stage]")?.scrollTo(0, 0)`);
  const toggle = (await centreOf("[data-threads-toggle]"))!;
  await clickAt(toggle.x, toggle.y);
  await waitFor("the drawer", () => js<boolean>(`!!document.querySelector("[data-drawer]")`));
  await settle(); // it slides in
  await allTab();
  equal("the drawer lists every thread", await js<number>(`document.querySelectorAll('[data-drawer] article[id^="thread-"]').length`), stored().threads.length);
  await themedShots("narrow-2-drawer");
  const volunteersId = stored().threads.find((t) => t.anchor?.quote === Q.volunteers)!.id;
  const pick = await js<{ x: number; y: number }>(`(() => { const q = document.querySelector('[data-drawer] #thread-${volunteersId} blockquote'); q.scrollIntoView({ block: "center" }); const r = q.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
  await clickAt(pick.x, pick.y);
  await waitFor("the drawer closed", () => js<boolean>(`!document.querySelector("[data-drawer]")`));
  pop = await waitFor("its popover", async () => {
    const p = await popover();
    return p?.id === volunteersId && p;
  });
  const passage = (await paintedPoint("roast-focus", Q.volunteers))!;
  check("picking a thread goes to its passage", (await js<number>(`document.querySelector("[data-stage]").scrollTop`)) > 0 && passage.y > 60 && passage.y < 844, passage);
  await shotHere("narrow-3-picked");
  await pressKey("Escape");

  // Not narrow, not wide: the doc is centred.
  await setViewport(768, 1000);
  const doc = await js<{ left: number; right: number }>(`(() => { const r = document.querySelector("article.doc").getBoundingClientRect(); return { left: r.left, right: document.querySelector("[data-stage]").clientWidth - r.right }; })()`);
  check("without the sidebar the doc is centred", Math.abs(doc.left - doc.right) <= 2, doc);
  await js(`document.querySelector("[data-stage]")?.scrollTo(0, 0)`);
  await themedShots("narrow-4-centred");

  await setViewport(1400, 1000);
  await waitFor("the wide layout", () => js<boolean>(`!!document.querySelector("[data-threads-pinned]")`));
  await stop(run.child);
  await ended(run, "SIGTERM");
}

async function imageReview(): Promise<void> {
  step("12. An image: a marked area, Submit; the picture is a PNG of the area");
  const file = "chart.png";
  // left half red, right half blue
  fs.writeFileSync(path.join(workDir, file), makePng(200, 100, (x) => (x < 100 ? [210, 30, 30] : [30, 60, 210])));
  const run = await startRoast([], file);
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitFor("the image", () => js<boolean>(`!!document.querySelector('.roast-page img[data-render]')?.complete`));
  check("no text tool on an image; it opens on the hand", await js<boolean>(`!document.querySelector('[aria-label="Select text"]') && !!document.querySelector('[aria-label="Pan"][aria-checked="true"]')`));
  check("the image's hint", await js<boolean>(`document.querySelector('[aria-label="Marking tools"]').textContent.includes("pick a tool (R, A, O, P) and draw on the image")`));
  await waitFor("the image's size in the Threads header", () => js<boolean>(`!!document.querySelector("[data-threads-about] [data-image-size]")`));
  equal("the Threads header shows the image's size by its name", await js<string>(`document.querySelector("[data-threads-about]").innerText.replace(/\\s+/g, " ")`), "chart.png 200 × 100");
  await sameKeys("image", '[aria-label="Marking tools"]', [["Pan", "V"], ["Area", "R"], ["Arrow", "A"], ["Circle", "O"], ["Pen", "P"]], { hide: true });
  check(
    "the image's dock has the colours and Undo (off with no mark under way), as the PDF's",
    await js<boolean>(`(() => { const d = document.querySelector('[aria-label="Marking tools"]'); return ["Colour: Red", "Colour: Yellow", "Colour: Blue"].every((l) => !!d.querySelector('[aria-label="' + l + '"]')) && d.querySelector('[aria-label="Undo"]')?.disabled === true; })()`),
  );
  // Keys on an image: P picks the pen, V the hand, Escape goes back to the hand; then the area by click.
  await pressKey("p", "KeyP");
  await waitFor("the pen by its key", async () => (await pressedTool()) === "Pen");
  await pressKey("v", "KeyV");
  await waitFor("the hand by V", async () => (await pressedTool()) === "Pan");
  await pressKey("a", "KeyA");
  await waitFor("the arrow by its key", async () => (await pressedTool()) === "Arrow");
  await pressKey("Escape");
  await waitFor("Escape: back to the hand", async () => (await pressedTool()) === "Pan");
  await clickLabelled("Area");
  await waitFor("the area by click", async () => (await pressedTool()) === "Area");
  await dragOnPage(1, [0.1, 0.2], [0.4, 0.8]);
  await type("Soften this red.");
  await clickButton("Add draft");
  await waitFor("the thread stored", async () => storedOf(file).threads.length === 1 && (await queuedCount()) === 0);
  const [t] = storedOf(file).threads;
  equal("an image anchor is page 1 with a rect", [t!.anchor!.page, t!.anchor!.quote, typeof t!.anchor!.rect?.x], [1, "", "number"]);
  const picFile = path.join(workDir, t!.anchor!.picture ?? "-");
  check("the picture is a PNG", fs.existsSync(picFile) && isPng(fs.readFileSync(picFile)));
  const pic = await pictureCentre(picFile);
  const [pr, pg, pb] = pic.rgb;
  check("the picture shows the red half, cropped from the image's own pixels", pr! > 180 && pg! < 60 && pb! < 60 && pic.w < 100 && pic.h <= 100, pic);
  equal("the panel says marked area, no page", (await cards()).find((c) => c.text.includes("Soften"))?.lines, "marked area");
  await shotHere("6-image-marked-area");

  // Colours, the circle and Undo, as on a PDF: a blue circle; Cmd/Ctrl+Z and Undo take a mark back.
  await clickLabelled("Colour: Blue");
  await pressKey("o", "KeyO");
  await waitFor("the circle by its key", async () => (await pressedTool()) === "Circle");
  await dragOnPage(1, [0.65, 0.4], [0.85, 0.6]);
  await waitFor("Undo on, with a mark under way", () => js<boolean>(`document.querySelector('[aria-label="Marking tools"] [aria-label="Undo"]').disabled === false`));
  await dragOnPage(1, [0.92, 0.1], [0.97, 0.3]);
  await js(`document.activeElement?.blur()`);
  const marksDrawn = () => js<number>(`document.querySelector('[aria-label="Marking tools"] [aria-label="Undo"]').disabled ? 0 : 1`);
  check("(two marks under way)", (await marksDrawn()) === 1);
  await pressUndoKey();
  await sleep(150);
  check("Cmd/Ctrl+Z takes back the last mark, the circle stays", await js<boolean>(`!!document.querySelector("[data-image-view] [data-popover] textarea")`));
  equal("…and ⌘ in the shortcut leaves the tool as it was (no hand stuck on)", await pressedTool(), "Circle");
  check("…the canvas back on the circle", await js<boolean>(`document.querySelector("[data-zoom-surface]").dataset.tool === "circle" && !document.querySelector("[data-zoom-surface]").hasAttribute("data-hand-held")`));
  await clickLabelled("Comment…", "[data-image-view] [data-popover] textarea");
  await type("Ring the legend.");
  await clickButton("Add draft");
  const circled = await waitFor("the circle's thread stored", () => storedOf(file).threads.find((x) => x.messages[0]?.text === "Ring the legend."));
  const circleMarks = (circled.anchor as { hint?: { marks?: { tool: string; color: string }[] } }).hint?.marks ?? [];
  equal("one blue circle kept with the comment", circleMarks.map((m) => [m.tool, m.color]), [["circle", "#3b82f6"]]);
  const blueAt = (fx: number, fy: number) =>
    js<boolean>(`(() => {
      const c = document.querySelector("[data-zoom-surface] > canvas"); const p = document.querySelector('[data-image-view] [data-page="1"]').getBoundingClientRect(); const cr = c.getBoundingClientRect();
      const k = c.width / cr.width; const x = Math.round((p.left + p.width * ${fx} - cr.left) * k); const y = Math.round((p.top + p.height * ${fy} - cr.top) * k);
      const d = c.getContext("2d").getImageData(x - 5, y - 5, 11, 11).data;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 60 && d[i + 2] > 150 && d[i] < 120) return true;
      return false;
    })()`);
  // The circle's top: its centre (0.75, 0.5), its radius half the drag (about 22 of the image's 100 pixels).
  await waitFor("the blue circle on the canvas", () => blueAt(0.75, 0.276));
  await cdp.send("Page.reload");
  await waitFor("the image again", () => js<boolean>(`!!document.querySelector('.roast-page img[data-render]')?.complete && !!document.querySelector("[data-zoom-surface] > canvas")`));
  await waitFor("after a reload the circle is still blue", () => blueAt(0.75, 0.276));
  // Undo takes back the only mark: no comment box, Undo off again.
  await pressKey("r", "KeyR");
  await dragOnPage(1, [0.55, 0.15], [0.6, 0.3]);
  await waitFor("a comment box", () => js<boolean>(`!!document.querySelector("[data-image-view] [data-popover] textarea")`));
  await clickLabelled("Undo", '[aria-label="Marking tools"] [aria-label="Undo"]');
  await waitFor("Undo: no mark, no comment box", () => js<boolean>(`!document.querySelector("[data-image-view] [data-popover] textarea") && document.querySelector('[aria-label="Marking tools"] [aria-label="Undo"]').disabled`));
  await clickTitled("Delete draft", `#thread-${circled.id}`);
  await clickButton("Delete");
  await waitFor("the circle's draft deleted", () => !storedOf(file).threads.some((x) => x.id === circled.id));
  await clickButton("Submit");
  const out = await ended(run, "Submit of the image review");
  sameText(
    "image round output",
    out.stdout,
    `Review of chart.png: round 1 submitted, 1 open thread

[${t!.id}] marked area (picture: .roast/chart.png.pictures/${t!.id}.png)
  you: Soften this red.

${PAGED_NEXT(file)}`,
  );
}

// ---------------------------------------------------------------- the image canvas: zoom, pan, minimap (step 12g)

/** The image view now: the page's and the canvas's boxes, the pinned panel's room, the zoom dock, what shows bottom left. */
interface ImageNow {
  page: { l: number; t: number; w: number; h: number };
  surface: { l: number; t: number; w: number; h: number };
  inset: number;
  level: string;
  fit: boolean;
  actual: boolean;
  minimap: boolean;
  hint: boolean;
}
const imageNow = (scope = "") =>
  js<ImageNow>(
    fn(
      `(scope) => {
        const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, w: b.width, h: b.height }; };
        const root = scope ? document.querySelector(scope) : document;
        const frame = scope ? null : document.querySelector("[data-stage-frame]");
        const inset = frame ? parseFloat(getComputedStyle(frame).getPropertyValue("--threads-inset")) || 0 : 0;
        const pressed = (id) => root.querySelector('[data-zoom-preset="' + id + '"]')?.getAttribute("aria-pressed") === "true" || root.querySelector("[data-zoom-fold]")?.dataset.zoomPresetNow === id;
        return {
          page: box(root.querySelector('[data-image-view] [data-page="1"]')),
          surface: box(root.querySelector("[data-zoom-surface]")),
          inset,
          level: root.querySelector("[data-zoom-level]")?.textContent ?? root.querySelector("[data-zoom-fold]")?.textContent ?? "",
          fit: pressed("fit"),
          actual: pressed("actual"),
          minimap: !!root.querySelector("[data-minimap]"),
          hint: !!root.querySelector("[data-zoom-hint]"),
        };
      }`,
      scope,
    ),
  );

/** The free part of the canvas Fit works in (the canvas less the margins the view keeps on a wide screen). */
const freeBox = (s: ImageNow) => ({ l: s.surface.l + 24, t: s.surface.t + 24, r: s.surface.l + s.surface.w - 24 - s.inset, b: s.surface.t + s.surface.h - 88 });
/** The image pixel (of a `w` px wide image) at a viewport point. */
const imagePixelAt = (s: ImageNow, w: number, x: number, y: number) => ({ x: ((x - s.page.l) / s.page.w) * w, y: ((y - s.page.t) / s.page.w) * w });
const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;

async function wheelAt(x: number, y: number, deltaX: number, deltaY: number, modifiers = 0): Promise<void> {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY, modifiers, button: "none" });
}

async function mouseDrag(from: { x: number; y: number }, to: { x: number; y: number }, steps = 6, modifiers = 0): Promise<void> {
  await mouse("mouseMoved", from.x, from.y, { button: "none", modifiers });
  await mouse("mousePressed", from.x, from.y, { clickCount: 1, buttons: 1, modifiers });
  for (let i = 1; i <= steps; i++) await mouse("mouseMoved", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, { buttons: 1, modifiers });
  await mouse("mouseReleased", to.x, to.y, { clickCount: 1, buttons: 0, modifiers });
}

/** The image canvas's hand right now: its tool, whether ⌘ holds the hand, its cursor class. */
const handNow = (scope = "") =>
  js<{ tool: string; held: boolean; cursor: string }>(
    `(() => { const s = document.querySelector(${JSON.stringify(`${scope} [data-zoom-surface]`.trim())}); return { tool: s.dataset.tool, held: s.hasAttribute("data-hand-held"), cursor: [...s.classList].find((c) => c.startsWith("cursor-")) ?? "" }; })()`,
  );

/** Waits for the image to rest (an eased jump is 180 ms). */
async function imageRests(scope = ""): Promise<ImageNow> {
  let last = "";
  for (let i = 0; i < 30; i++) {
    const s = await imageNow(scope);
    const now = JSON.stringify(s.page);
    if (now === last) return s;
    last = now;
    await sleep(80);
  }
  return imageNow(scope);
}

const boxOf = (selector: string) =>
  js<{ l: number; t: number; w: number; h: number }>(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { l: b.left, t: b.top, w: b.width, h: b.height }; })()`);

async function imageCanvas(): Promise<void> {
  step("12g. The image canvas: opens at Fit and centred; a plain wheel pans, ⌘ + wheel or a pinch zooms about the cursor; 1:1, Fit, +/−; Space, held ⌘ and the hand pan; the minimap; an area marked at 300%; a phone");
  const file = "quadrants.png";
  const W = 1600;
  const H = 1000;
  // Red top left, blue top right, green bottom left, yellow bottom right.
  fs.writeFileSync(path.join(workDir, file), makePng(W, H, (x, y) => (y < H / 2 ? (x < W / 2 ? [210, 30, 30] : [30, 60, 210]) : x < W / 2 ? [30, 160, 60] : [220, 190, 20])));
  await setViewport(1400, 1000);
  const run = await startRoast([], file);
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  // This file's image, not the one reviewed before it on the port.
  await waitFor("the image on its canvas", () => js<boolean>(`document.querySelector('[data-image-view] img[data-render]')?.naturalWidth === ${W} && !!document.querySelector("[data-zoom-surface]")`));
  let s = await imageRests();
  check("the stage fills (no scroll) for an image", await js<boolean>(`document.querySelector("[data-stage]").dataset.stageMode === "fill"`));

  // Fit: the whole image inside the free part of the canvas, centred, not past 100%.
  let free = freeBox(s);
  const fitScale = Math.min(1, (free.r - free.l) / W, (free.b - free.t) / H);
  check("opens at Fit: the whole image, scaled to fit", near(s.page.w, W * fitScale, 1.5) && near(s.page.h, H * fitScale, 1.5), { page: s.page, fitScale });
  check("…centred in the free part of the canvas", near(s.page.l + s.page.w / 2, (free.l + free.r) / 2, 1.5) && near(s.page.t + s.page.h / 2, (free.t + free.b) / 2, 1.5), { page: s.page, free });
  check("…Fit pressed, the level shown, the hint at the bottom left, no minimap", s.fit && s.level === `${Math.round(fitScale * 100)}%` && s.hint && !s.minimap, s);
  check(
    "the dock: Pan, Area, Arrow, Circle, Pen, the colours, Undo, Hide marks, the whole image",
    await js<boolean>(`["Pan", "Area", "Arrow", "Circle", "Pen", "Colour: Red", "Colour: Blue", "Undo", "Hide marks", "Comment on the whole image"].every((l) => !!document.querySelector('[aria-label="Marking tools"] [aria-label="' + l + '"]'))`),
  );
  equal("the Threads header shows the image's size", await js<string>(`document.querySelector("[data-threads-about] [data-image-size]")?.textContent ?? ""`), `${W} × ${H}`);
  check("a soft shadow under the image, on a dot grid", await js<boolean>(`getComputedStyle(document.querySelector('[data-image-view] [data-page="1"]')).boxShadow !== "none" && getComputedStyle(document.querySelector("[data-image-view]")).backgroundImage.includes("radial-gradient")`));
  check(
    "the hint: scroll pans, ⌘ + scroll or pinch zooms, hold ⌘ or Space to drag",
    (await js<string>(`document.querySelector("[data-zoom-hint]")?.textContent ?? ""`)) === `Scroll to pan · ${MOD_LABEL} + scroll or pinch to zoom · hold ${MOD_LABEL} or Space to drag`,
  );
  await shotHere("12g-image-fit");

  // At Fit a plain wheel has nothing to pan: it neither pans nor zooms.
  {
    const p0 = s.page;
    const c0 = { x: s.page.l + s.page.w * 0.3, y: s.page.t + s.page.h * 0.3 };
    await wheelAt(c0.x, c0.y, 0, -100);
    await wheelAt(c0.x, c0.y, 0, 100);
    await wheelAt(c0.x, c0.y, 40, 0);
    await sleep(120);
    s = await imageRests();
    check("at Fit a plain wheel does nothing (no zoom, no pan), Fit stays pressed", near(s.page.w, p0.w, 0.01) && near(s.page.l, p0.l, 0.01) && near(s.page.t, p0.t, 0.01) && s.fit, { before: p0, after: s.page });
  }

  // 1:1 by its key: the image's own pixels.
  await pressKey("1", "Digit1");
  s = await imageRests();
  check("1: actual size", near(s.page.w, W, 0.5) && s.actual && !s.fit && s.level === "100%", s);
  check("zoomed in past the canvas: the minimap shows, the hint goes", s.minimap && !s.hint, s);

  // ⌘ + wheel (Ctrl off a Mac) zooms about the cursor: the image pixel under it stays under it.
  const at = { x: s.surface.l + s.surface.w * 0.35, y: s.surface.t + s.surface.h * 0.4 };
  const before = imagePixelAt(s, W, at.x, at.y);
  await wheelAt(at.x, at.y, 0, -100, MOD_BIT);
  s = await imageRests();
  const after = imagePixelAt(s, W, at.x, at.y);
  check(`${MOD_LABEL} + a wheel notch zooms in`, s.page.w > W * 1.2 && !s.actual, s.page);
  check("…about the cursor", near(after.x, before.x, 1) && near(after.y, before.y, 1), { before, after });
  // A pinch (Ctrl + wheel, as a trackpad sends it) zooms out about the cursor too.
  const wBefore = s.page.w;
  const before2 = imagePixelAt(s, W, at.x, at.y);
  await wheelAt(at.x, at.y, 0, 20, 2);
  s = await imageRests();
  const after2 = imagePixelAt(s, W, at.x, at.y);
  check("a pinch zooms out about the cursor", s.page.w < wBefore && near(after2.x, before2.x, 1) && near(after2.y, before2.y, 1), { wBefore, w: s.page.w, before2, after2 });
  // A two-finger scroll (small steps, both ways) pans; so does a mouse notch, straight after a zoom (no latch).
  const p0 = s.page;
  await wheelAt(at.x, at.y, 12, 30);
  s = await imageRests();
  check("a two-finger scroll pans", near(s.page.l, p0.l - 12, 0.5) && near(s.page.t, p0.t - 30, 0.5) && near(s.page.w, p0.w, 0.01), { before: p0, after: s.page });
  const p1 = s.page;
  // A mouse notch's travel, whichever way there's room for it.
  const notch = p1.t + p1.h - 60 >= free.b ? 60 : -60;
  await wheelAt(at.x, at.y, 0, notch);
  s = await imageRests();
  check("a plain wheel notch pans, never zooms", near(s.page.t, p1.t - notch, 0.5) && near(s.page.l, p1.l, 0.5) && near(s.page.w, p1.w, 0.01), { before: p1, after: s.page, notch });

  // Fit by its button: back to the whole image.
  await clickLabelled("Fit", '[data-zoom-preset="fit"]');
  s = await imageRests();
  check("Fit: the whole image again", near(s.page.w, W * fitScale, 1.5) && s.fit && !s.minimap, s);
  // + and −: a level at a time.
  await pressKey("+", "Equal");
  s = await imageRests();
  check("+ zooms in a level", s.page.w > W * fitScale * 1.05 && !s.fit, s.level);
  await pressKey("-", "Minus");
  await pressKey("-", "Minus");
  s = await imageRests();
  check("− zooms out", s.page.w < W * fitScale, s.level);
  await pressKey("0", "Digit0");
  s = await imageRests();
  check("0 fits", near(s.page.w, W * fitScale, 1.5) && s.fit);

  // Reduced motion: a jump lands at once, no easing.
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await pressKey("1", "Digit1");
  await sleep(30);
  s = await imageNow();
  check("reduced motion: 1:1 lands at once", near(s.page.w, W, 0.5), s.page);
  await cdp.send("Emulation.setEmulatedMedia", { features: [] });

  // Pan: Space + drag in any tool, and the hand. Nothing loses the image.
  await pressKey("r", "KeyR");
  await waitFor("the area tool", async () => (await pressedTool()) === "Area");
  free = freeBox(await imageNow()); // the status pill over the dock may have come or gone
  const mid = { x: (free.l + free.r) / 2, y: (free.t + free.b) / 2 };
  s = await imageRests();
  let p = s.page;
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " });
  await mouseDrag(mid, { x: mid.x - 150, y: mid.y - 50 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
  s = await imageRests();
  check("Space + drag pans, in the area tool", near(s.page.l, p.l - 150, 1) && near(s.page.t, p.t - 50, 1), { before: p, after: s.page });
  check("…and draws nothing", storedOf(file).threads.length === 0 && !(await js<boolean>(`!!document.querySelector("[data-image-view] [data-popover]")`)));

  // Held ⌘ (Ctrl off a Mac): the hand while it's down, in any tool; let go, the tool's back.
  await mouse("mouseMoved", mid.x, mid.y, { button: "none" });
  equal("(the area tool's crosshair)", (await handNow()).cursor, "cursor-crosshair");
  await holdMod(true);
  await waitFor(`${MOD_LABEL} held: the hand`, async () => (await handNow()).held);
  let h = await handNow();
  check(`${MOD_LABEL} held: a grab cursor, the canvas on the hand`, h.tool === "pan" && h.cursor === "cursor-grab", h);
  equal(`${MOD_LABEL} held: the dock shows Pan`, await pressedTool(), "Pan");
  p = s.page;
  await mouseDrag(mid, { x: mid.x - 70, y: mid.y + 30 }, 6, MOD_BIT);
  s = await imageRests();
  check(`${MOD_LABEL} + drag pans`, near(s.page.l, p.l - 70, 1) && near(s.page.t, p.t + 30, 1), { before: p, after: s.page });
  check("…and draws nothing", storedOf(file).threads.length === 0 && !(await js<boolean>(`!!document.querySelector("[data-image-view] [data-popover]")`)));
  // ⌘ + wheel zooms with the hand held, too.
  const w1 = s.page.w;
  await wheelAt(mid.x, mid.y, 0, -50, MOD_BIT);
  s = await imageRests();
  check(`${MOD_LABEL} held + wheel zooms`, s.page.w > w1 * 1.1, { w1, w: s.page.w });
  await holdMod(false);
  await waitFor(`${MOD_LABEL} let go: the area tool again`, async () => !(await handNow()).held);
  h = await handNow();
  check(`${MOD_LABEL} let go: the crosshair and the area tool are back`, h.tool === "box" && h.cursor === "cursor-crosshair", h);
  equal(`${MOD_LABEL} let go: the dock shows Area`, await pressedTool(), "Area");
  // Away from the tab while ⌘ is down (its keyup never comes): the hand goes with the window.
  await holdMod(true);
  await waitFor(`${MOD_LABEL} held again`, async () => (await handNow()).held);
  await js(`window.dispatchEvent(new Event("blur"))`);
  await waitFor("blurred: the hand let go", async () => !(await handNow()).held);
  await holdMod(false);
  // A missed keyup heals on the next mouse move without ⌘.
  await holdMod(true);
  await waitFor(`${MOD_LABEL} held once more`, async () => (await handNow()).held);
  await mouse("mouseMoved", mid.x + 5, mid.y + 5, { button: "none" });
  await waitFor("a mouse move without ⌘: the hand let go", async () => !(await handNow()).held);
  await holdMod(false);
  // A mark under way when ⌘ goes down finishes as a mark; the hand comes after it.
  const m0 = { x: mid.x - 60, y: mid.y - 40 };
  await mouse("mouseMoved", m0.x, m0.y, { button: "none" });
  await mouse("mousePressed", m0.x, m0.y, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 3; i++) await mouse("mouseMoved", m0.x + 20 * i, m0.y + 12 * i, { buttons: 1 });
  await holdMod(true);
  await sleep(60);
  equal(`${MOD_LABEL} down mid-mark: the mark carries on (crosshair)`, (await handNow()).cursor, "cursor-crosshair");
  for (let i = 4; i <= 6; i++) await mouse("mouseMoved", m0.x + 20 * i, m0.y + 12 * i, { buttons: 1, modifiers: MOD_BIT });
  await mouse("mouseReleased", m0.x + 120, m0.y + 72, { clickCount: 1, buttons: 0, modifiers: MOD_BIT });
  await waitFor("the mark finished: its comment box", () => js<boolean>(`!!document.querySelector("[data-image-view] [data-popover] textarea")`));
  await waitFor(`…then the hand, ${MOD_LABEL} still down`, async () => (await handNow()).held);
  await holdMod(false);
  await waitFor(`${MOD_LABEL} let go after the mark`, async () => !(await handNow()).held);
  await clickButton("Cancel");
  await waitFor("the mark dropped", () => js<boolean>(`!document.querySelector("[data-image-view] [data-popover] textarea")`));
  // Back to 1:1 (the zoom with ⌘ held moved it) for the steps below.
  await pressKey("1", "Digit1");
  s = await imageRests();
  equal("(1:1 again)", s.level, "100%");

  await pressKey("v", "KeyV");
  await waitFor("the hand", async () => (await pressedTool()) === "Pan");
  p = s.page;
  await mouseDrag(mid, { x: mid.x + 60, y: mid.y + 40 });
  s = await imageRests();
  check("the hand pans", near(s.page.l, p.l + 60, 1) && near(s.page.t, p.t + 40, 1), { before: p, after: s.page });
  await mouseDrag(mid, { x: mid.x + 800, y: mid.y + 450 }, 4);
  s = await imageRests();
  check("panned far: the image stops at the free part's edge, still on screen", near(s.page.l, free.l, 1) && near(s.page.t, free.t, 1), { page: s.page, free });

  // The minimap: a click centres the view there; dragging its frame pans.
  const mm = await boxOf("[data-minimap] [role=img]");
  await clickAt(mm.l + mm.w * 0.6, mm.t + mm.h * 0.5);
  s = await imageRests();
  let centre = imagePixelAt(s, W, mid.x, mid.y);
  check("a click on the minimap brings that spot to the middle", near(centre.x, W * 0.6, 12) && near(centre.y, H * 0.5, 12), centre);
  const fr = await boxOf("[data-minimap-frame]");
  const frame = { x: fr.l + fr.w / 2, y: fr.t + fr.h / 2 };
  p = s.page;
  await mouseDrag(frame, { x: frame.x - 20, y: frame.y - 5 });
  s = await imageRests();
  const k = mm.w / W;
  check("dragging the minimap's frame pans the view", near(s.page.l, p.l + 20 / k, 3) && near(s.page.t, p.t + 5 / k, 3), { before: p, after: s.page, k });

  // An area at 300%, over the red quarter: its rect is in the image's fractions, its picture from the image's own pixels.
  await clickAt(mm.l + mm.w * 0.25, mm.t + mm.h * 0.25);
  await imageRests();
  for (let i = 0; i < 4; i++) await pressKey("+", "Equal");
  s = await imageRests();
  equal("+ four times from 1:1: 300%", s.level, "300%");
  centre = imagePixelAt(s, W, mid.x, mid.y);
  check("…still over the red quarter", centre.x > 40 && centre.x < 760 && centre.y > 30 && centre.y < 460, centre);
  // At 300% a plain wheel pans (down, then sideways with Shift), and zooms never.
  {
    const q = s.page;
    await wheelAt(mid.x, mid.y, 0, 60);
    s = await imageRests();
    check("at 300% a plain wheel pans down", near(s.page.t, q.t - 60, 0.5) && near(s.page.l, q.l, 0.5) && s.level === "300%", { before: q, after: s.page, level: s.level });
    await wheelAt(mid.x, mid.y, 0, 45, 8); // Shift + wheel
    s = await imageRests();
    check("…Shift + wheel pans sideways", near(s.page.l, q.l - 45, 0.5) && near(s.page.t, q.t - 60, 0.5) && s.level === "300%", { before: q, after: s.page });
    await wheelAt(mid.x, mid.y, -45, -60);
    s = await imageRests();
    check("…and back", near(s.page.l, q.l, 0.5) && near(s.page.t, q.t, 0.5), { before: q, after: s.page });
  }
  await pressKey("r", "KeyR");
  await waitFor("the area tool", async () => (await pressedTool()) === "Area");
  const from = { x: mid.x - 90, y: mid.y - 60 };
  const to = { x: mid.x + 90, y: mid.y + 60 };
  const a = imagePixelAt(s, W, from.x, from.y);
  const b = imagePixelAt(s, W, to.x, to.y);
  await mouseDrag(from, to);
  await waitFor("the comment box by the marks", () => js<boolean>(`!!document.querySelector("[data-image-view] [data-popover] textarea")`));
  // The comment box follows its marks as the image zooms.
  const popAt = () => js<{ l: number; t: number }>(`(() => { const p = document.querySelector("[data-image-view] [data-popover]"); return { l: parseFloat(p.style.left), t: parseFloat(p.style.top) }; })()`);
  const popBefore = await popAt();
  await wheelAt(mid.x, mid.y, 0, 100, MOD_BIT);
  s = await imageRests();
  const f = s.page.w / (W * 3);
  const popAfter = await popAt();
  const [sl, st] = [s.surface.l, s.surface.t];
  check(
    "the comment box follows its marks when the image zooms",
    f < 0.95 && near(popAfter.l, mid.x - sl + (popBefore.l + sl - mid.x) * f, 4) && near(popAfter.t, mid.y - st + (popBefore.t - 10 + st - mid.y) * f + 10, 4),
    { popBefore, popAfter, f },
  );
  await type("This red is too loud.");
  await clickButton("Add draft");
  await waitFor("the thread stored", async () => storedOf(file).threads.length === 1 && (await queuedCount()) === 0);
  const [t] = storedOf(file).threads;
  const rect = t!.anchor!.rect!;
  check(
    "the stored rect is in the image's fractions: the spot drawn at 300%",
    near(rect.x!, a.x / W, 0.004) && near(rect.y!, a.y / H, 0.004) && near(rect.w!, (b.x - a.x) / W, 0.006) && near(rect.h!, (b.y - a.y) / H, 0.006),
    { rect, expected: { x: a.x / W, y: a.y / H, w: (b.x - a.x) / W, h: (b.y - a.y) / H } },
  );
  const picFile = path.join(workDir, t!.anchor!.picture ?? "-");
  check("the picture is a PNG", fs.existsSync(picFile) && isPng(fs.readFileSync(picFile)));
  const pic = await pictureCentre(picFile);
  check("…of the red spot, at the image's own pixels (about 60 x 40 of them, not the screen's 180 x 120)", pic.rgb[0]! > 180 && pic.rgb[1]! < 60 && pic.w >= 60 && pic.w < 80 && pic.h >= 40 && pic.h < 60, pic);
  s = await imageNow();
  const region = await boxOf(`[data-region="${t!.id}"]`);
  check("its outline sits on the image where it was drawn", near(region.l, s.page.l + rect.x! * s.page.w, 1) && near(region.w, rect.w! * s.page.w, 1), region);
  await shotHere("12g-image-area-zoomed");
  // Hide marks: the outline goes, H brings it back.
  await pressKey("h", "KeyH");
  await waitFor("marks hidden", () => js<boolean>(`!document.querySelector('[data-region="${t!.id}"]') && document.querySelector('[aria-label="Hide marks"]').getAttribute("aria-pressed") === "true"`));
  await pressKey("h", "KeyH");
  await waitFor("marks shown again", () => js<boolean>(`!!document.querySelector('[data-region="${t!.id}"]')`));
  // Picked in the list while off screen: the view goes to it.
  await clickAt(mm.l + mm.w * 0.9, mm.t + mm.h * 0.9);
  await imageRests();
  const regionOnCanvas = () =>
    js<boolean>(`(() => { const r = document.querySelector('[data-region="${t!.id}"]').getBoundingClientRect(); const s = document.querySelector("[data-zoom-surface]").getBoundingClientRect(); return r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom; })()`);
  check("(the area is off screen now)", !(await regionOnCanvas()));
  const cardAt = await js<{ x: number; y: number }>(`(() => { const b = document.querySelector('article[data-thread="${t!.id}"]').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 14 }; })()`);
  await clickAt(cardAt.x, cardAt.y);
  await imageRests();
  check("picked in the list: the view brings its area on screen", await regionOnCanvas());

  // A phone: the image fits the width, the docks are compact and don't overlap, one finger pans, two pinch.
  await setViewport(390, 844);
  await pressKey("0", "Digit0");
  s = await imageRests();
  check("phone: the image fits the width", s.page.l >= s.surface.l && s.page.l + s.page.w <= s.surface.l + s.surface.w && s.fit, s);
  // A phone: the zoom dock folds into the tool dock (lib/dockFit.ts); "100%" opens it, with Fit only.
  const docks = await js<{ tool: number[]; fold: boolean; zoomDock: boolean }>(
    `(() => { const b = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }; const t = document.querySelector('[aria-label="Marking tools"]'); return { tool: b(t), fold: !!t.querySelector("[data-zoom-fold]"), zoomDock: !!document.querySelector("[data-zoom-dock]") }; })()`,
  );
  const t1 = docks.tool;
  check("phone: the dock is on screen, the zoom folded into it", t1[0]! >= 0 && t1[2]! <= 390 && docks.fold && !docks.zoomDock, docks);
  await clickSelector("[data-zoom-fold]");
  await waitFor("phone: the folded zoom opens", () => js<boolean>(`!!document.querySelector("[data-zoom-pop]")`));
  equal("phone: the zoom keeps Fit only", await js<string[]>(`[...document.querySelectorAll("[data-zoom-pop] [data-zoom-preset]")].map((e) => e.textContent)`), ["Fit"]);
  await pressKey("Escape");
  await sleep(150);
  if (await js<boolean>(`!!document.querySelector("[data-zoom-pop]")`)) await pressKey("Escape");
  await waitFor("phone: the folded zoom closes", () => js<boolean>(`!document.querySelector("[data-zoom-pop]")`));
  check("phone: no hint", !s.hint);
  await pressKey("v", "KeyV");
  await pressKey("1", "Digit1");
  s = await imageRests();
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  p = s.page;
  const c = { x: s.surface.l + s.surface.w / 2, y: s.surface.t + s.surface.h / 2 - 60 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: c.x, y: c.y, id: 1 }] });
  for (let i = 1; i <= 5; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: c.x - 16 * i, y: c.y - 10 * i, id: 1 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  s = await imageRests();
  check("phone: one finger pans with the hand", s.page.l < p.l - 40 && s.page.t < p.t - 25, { before: p, after: s.page });
  check("phone: the minimap at the top left once zoomed", s.minimap && (await js<boolean>(`document.querySelector("[data-minimap]").getBoundingClientRect().top < 200`)));
  p = s.page;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: c.x - 30, y: c.y, id: 1 }, { x: c.x + 30, y: c.y, id: 2 }] });
  for (let i = 1; i <= 5; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: c.x - 30 - 12 * i, y: c.y, id: 1 }, { x: c.x + 30 + 12 * i, y: c.y, id: 2 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  s = await imageRests();
  check("phone: two fingers pinch to zoom", s.page.w > p.w * 1.5, { before: p.w, after: s.page.w });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await shotHere("12g-image-phone");
  await setViewport(1400, 1000);
  await stop(run.child);
  await ended(run, "SIGTERM");
}

/** The figure lightbox uses the same canvas: it zooms with the keys and the wheel, and fits again. */
async function figureCanvas(): Promise<void> {
  const scope = "[data-figure-lightbox]";
  let s = await imageRests(scope);
  const fitW = s.page.w;
  check("figure: opens at Fit, Fit pressed", s.fit, s);
  await pressKey("+", "Equal");
  s = await imageRests(scope);
  check("figure: + zooms in", s.page.w > fitW * 1.05 && !s.fit, s.level);
  const at = { x: s.surface.l + s.surface.w * 0.4, y: s.surface.t + s.surface.h * 0.45 };
  const w0 = s.page.w;
  await wheelAt(at.x, at.y, 0, -100, MOD_BIT);
  s = await imageRests(scope);
  check(`figure: ${MOD_LABEL} + wheel zooms`, s.page.w > w0 * 1.2, s.level);
  check("figure: a minimap once it's larger than its canvas", s.minimap);
  // A plain wheel pans the figure, never zooms; a pinch (Ctrl + wheel) still zooms.
  {
    const q = s.page;
    await wheelAt(at.x, at.y, 30, 40);
    s = await imageRests(scope);
    // It overflows on one axis at least (the minimap shows): it moves there by the wheel's travel.
    const moved = near(s.page.l, q.l - 30, 0.5) || near(s.page.t, q.t - 40, 0.5);
    check("figure: a plain wheel pans, no zoom", near(s.page.w, q.w, 0.01) && moved, { before: q, after: s.page });
    await wheelAt(at.x, at.y, 0, 20, 2);
    s = await imageRests(scope);
    check("figure: a pinch zooms out", s.page.w < q.w, { before: q.w, after: s.page.w });
  }
  // Held ⌘ (Ctrl off a Mac): the hand on the figure too; let go, its tool's back.
  // Two levels in (about the middle), so there's room to drag on both axes.
  await pressKey("+", "Equal");
  await pressKey("+", "Equal");
  s = await imageRests(scope);
  const toolBefore = await pressedTool(scope);
  await holdMod(true);
  await waitFor(`figure: ${MOD_LABEL} held, the hand`, async () => (await handNow(scope)).held);
  equal(`figure: ${MOD_LABEL} held, the dock shows Pan`, await pressedTool(scope), "Pan");
  {
    const q = s.page;
    const c = { x: s.surface.l + s.surface.w * 0.5, y: s.surface.t + s.surface.h * 0.5 };
    await mouseDrag(c, { x: c.x + 30, y: c.y + 20 }, 6, MOD_BIT);
    s = await imageRests(scope);
    check(`figure: ${MOD_LABEL} + drag pans`, near(s.page.w, q.w, 0.01) && near(s.page.l, q.l + 30, 1) && near(s.page.t, q.t + 20, 1), { before: q, after: s.page });
  }
  await holdMod(false);
  await waitFor(`figure: ${MOD_LABEL} let go`, async () => !(await handNow(scope)).held);
  equal("figure: its tool again", await pressedTool(scope), toolBefore);
  await pressKey("0", "Digit0");
  s = await imageRests(scope);
  check("figure: 0 fits again", near(s.page.w, fitW, 1) && s.fit, s);
}

/** `roast` opens a new tab unless an open one polls within this long (src/cli/main.ts). */
const BROWSER_WAIT_MS = 2500;

/**
 * The tab polls /api/health from a dedicated worker, whose timers Chrome
 * doesn't throttle like a hidden page's. In a Chrome with throttling on: hide
 * the tab behind another, end `roast`, wait until Chrome's intensive
 * throttling holds the page's own timers to one wake-up a minute (about a
 * minute after hiding, for a loaded page), check the worker still polls every
 * second, then start `roast` and time how long the tab takes to find it.
 * Takes about a minute and a half.
 */
async function hiddenTab(): Promise<void> {
  await launchChrome(true);
  const version = (await (await fetch(`${devtools}/json/version`)).json()) as { webSocketDebuggerUrl: string };
  const browser = await Cdp.connect(version.webSocketDebuggerUrl);
  cleanups.push(() => browser.close());

  // Attach to the tab's workers as they start, and count the health polls they send.
  const workers: { url: string; sessionId: string }[] = [];
  const polls: number[] = [];
  cdp.on("Target.attachedToTarget", (p) => {
    if (p.targetInfo.type !== "worker") return;
    workers.push({ url: p.targetInfo.url, sessionId: p.sessionId });
    void cdp.send("Network.enable", {}, p.sessionId);
  });
  cdp.on("Network.requestWillBeSent", (p, sessionId) => {
    if (workers.some((w) => w.sessionId === sessionId) && new URL(p.request.url).pathname === "/api/health") polls.push(Date.now());
  });
  await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });

  let run = await startRoast();
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the doc in the throttled Chrome", "Lantern Walk Plan");
  await waitFor("the worker's first polls", () => polls.length >= 2);
  check(
    "the tab polls from a dedicated worker",
    workers.length === 1 && new URL(workers[0]!.url).pathname.includes("/healthWorker-"),
    workers.map((w) => new URL(w.url).pathname),
  );
  // A control: a page timer of our own, to see Chrome really throttle the hidden tab.
  await js(`window.__e2eTicks = 0; setInterval(() => window.__e2eTicks++, 1000); 0`);

  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false }); // it also keeps the tab visible
  const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  cleanups.push(() => browser.send("Target.closeTarget", { targetId }));
  await waitFor("the tab hidden behind another", () => js<boolean>(`document.visibilityState === "hidden"`));
  const hiddenAt = Date.now();
  await stop(run.child); // the agent's long turn starts
  await ended(run, "SIGTERM");
  await waitText("the hidden tab notices roast is gone", "Agent is working");
  // Wait for intensive throttling: a 5 s spell without a page tick (plain
  // background throttling still ticks once a second).
  for (;;) {
    await js(`window.__e2eTicks = 0`);
    await sleep(5000);
    if ((await js<number>(`window.__e2eTicks`)) === 0 || Date.now() - hiddenAt > 150_000) break;
  }
  process.stdout.write(`       (page timers throttled ${Math.round((Date.now() - hiddenAt) / 1000)} s after hiding)\n`);
  await js(`window.__e2eTicks = 0`);
  const from = Date.now();
  await sleep(12000);
  const ticks = await js<number>(`window.__e2eTicks`);
  const polled = polls.filter((t) => t >= from).length;
  check("control: Chrome throttles the hidden tab's page timers (at most 1 tick in 12 s)", ticks <= 1, `${ticks} ticks`);
  check("meanwhile the worker polls about once a second (10+ polls in 12 s)", polled >= 10, `${polled} polls`);

  run = await startRoast(); // resolves once roast serves: its BROWSER_WAIT_MS timer starts about now
  const up = Date.now();
  await waitFor("a poll reaching the new roast", () => polls.some((t) => t >= up), 10000);
  const firstPoll = polls.find((t) => t >= up)! - up;
  await waitFor("the hidden tab back online", async () => !(await bodyText()).includes("Agent is working"), 10000);
  const online = Date.now() - up;
  check(`the hidden tab polls the new roast within ${BROWSER_WAIT_MS} ms`, firstPoll < BROWSER_WAIT_MS, `${firstPoll} ms`);
  check(`and shows it's back within ${BROWSER_WAIT_MS} ms`, online < BROWSER_WAIT_MS, `${online} ms`);
  equal("the tab stayed hidden", await js<string>(`document.visibilityState`), "hidden");
  await stop(run.child);
  await ended(run, "SIGTERM");
  equal("no 4xx from the API (throttled Chrome)", apiErrors, []);
  equal("no page exceptions (throttled Chrome)", pageErrors, []);
}

// ---------------------------------------------------------------- figures in a markdown review

const FIGURES_DOC = `# Kiln Layout

The kiln room, from above.

![Kiln room plan](kiln.png)

The firing flow:

\`\`\`mermaid
graph LR
  A[Load] --> B[Fire]
\`\`\`

Vents open at the end of each firing.
`;
// The agent's edit: a paragraph under the title pushes both figures down two lines.
const FIGURES_DOC_V2 = FIGURES_DOC.replace("# Kiln Layout\n\n", "# Kiln Layout\n\nA plan for the shared studio kiln.\n\n");
/** Left half red, right half blue. */
const KILN_PNG = makePng(240, 160, (x) => (x < 120 ? [210, 30, 30] : [30, 60, 210]));

/**
 * The figures as the renderer draws them (data-figure-kind and friends). When
 * this build's renderer doesn't draw figures yet, a stand-in with the same
 * marks goes at the end of the doc: an image (the PNG, inline) and a diagram
 * (an inline SVG, blue box on the left, with a CSS variable and a
 * foreignObject like mermaid's labels). Returns whether it's the stand-in.
 */
async function figuresOnPage(lines: { image: [number, number]; diagram: [number, number] }): Promise<boolean> {
  const mocked = await js<boolean>(
    fn(
      `(png, lines) => {
        const doc = document.querySelector("article.doc");
        let mock = doc.querySelector("[data-e2e-figures]");
        const real = doc.querySelector("[data-figure-kind]:not([data-e2e-figures] *)");
        if (real) return false;
        if (!mock) {
          mock = document.createElement("div");
          mock.setAttribute("data-e2e-figures", "");
          mock.innerHTML =
            '<p data-figure-kind="image" data-figure-src="kiln.png" tabindex="0" style="display:inline-block"><img alt="Kiln room plan" src="data:image/png;base64,' + png + '" width="240" height="160"></p>' +
            '<div data-figure-kind="diagram" tabindex="0" style="display:inline-block"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 120" width="300" height="120">' +
            '<rect x="10" y="20" width="120" height="80" rx="6" style="fill: rgb(30, 60, 210)"/>' +
            '<rect x="170" y="20" width="120" height="80" rx="6" style="fill: rgb(30, 160, 60)"/>' +
            '<text x="70" y="112" text-anchor="middle" style="fill: var(--foreground); font-size: 10px">Load</text>' +
            '<foreignObject x="170" y="100" width="120" height="20"><div xmlns="http://www.w3.org/1999/xhtml" style="font: 10px sans-serif; text-align: center">Fire</div></foreignObject>' +
            '</svg></div>';
          doc.append(mock);
        }
        const [img, dia] = mock.children;
        img.dataset.startLine = lines.image[0]; img.dataset.endLine = lines.image[1];
        dia.dataset.startLine = lines.diagram[0]; dia.dataset.endLine = lines.diagram[1];
        return true;
      }`,
      KILN_PNG.toString("base64"),
      lines,
    ),
  );
  await waitFor("the figures drawn", () =>
    js<boolean>(`!!document.querySelector('[data-figure-kind="image"] img')?.complete && !!document.querySelector('[data-figure-kind="diagram"] svg')`),
  );
  return mocked;
}

/** Clicks a figure in the doc, and waits for it enlarged and ready to draw on. */
async function openFigure(kind: "image" | "diagram"): Promise<void> {
  await js(`document.querySelector('[data-figure-kind="${kind}"]').scrollIntoView({ block: "center" })`);
  await settle();
  const at = await js<{ x: number; y: number }>(
    `(() => { const r = document.querySelector('[data-figure-kind="${kind}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  await clickAt(at.x, at.y);
  await waitFor("the figure enlarged", () => js<boolean>(`!!document.querySelector('[data-figure-lightbox] [data-page="1"] img[data-render]')?.complete`));
  await settle();
}

async function closeFigure(): Promise<void> {
  await pressKey("Escape");
  await waitFor("the figure closed", () => js<boolean>(`!document.querySelector("[data-figure-lightbox]")`));
}

async function markdownFigures(): Promise<void> {
  step("12d. Figures in markdown: click one, it opens enlarged; mark an area, comment; the output names the figure and its picture; threads follow their figure");
  const file = "figures.md";
  reviewFile = file;
  fs.writeFileSync(path.join(workDir, file), FIGURES_DOC);
  fs.writeFileSync(path.join(workDir, "kiln.png"), KILN_PNG);
  let run = await startRoast([], file);
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the figures doc", "Kiln Layout");
  const mocked = await figuresOnPage({ image: [5, 5], diagram: [9, 12] });
  if (mocked) process.stdout.write("  (this build draws no figures yet: a stand-in with the renderer's marks is used)\n");
  // The dock has no Area (a click on a figure opens it to mark an area) and no Cut.
  await sameKeys("markdown with figures", "[data-text-dock]", [["Select text", "T"]], { hide: false });
  check("no Area or Cut in the dock", await js<boolean>(`!document.querySelector('[data-text-dock] [aria-label="Area"]') && !document.querySelector('[data-text-dock] [aria-label="Cut"]')`));
  check("a figure is focusable and says it opens", await js<boolean>(`document.querySelector('[data-figure-kind="image"]').tabIndex === 0 && getComputedStyle(document.querySelector('[data-figure-kind="image"]')).cursor === "zoom-in"`));

  // The image: a box on its red half.
  await openFigure("image");
  check("the toolbar has the hand and the marking tools, the area picked, no text tool", await js<boolean>(`!!document.querySelector('[data-figure-lightbox] [aria-label="Area"][aria-checked="true"]') && !!document.querySelector('[data-figure-lightbox] [aria-label="Pan"]') && !!document.querySelector('[data-figure-lightbox] [aria-label="Pen"]') && !document.querySelector('[data-figure-lightbox] [aria-label="Select text"]')`));
  const fits = await js<{ w: number; h: number; vw: number; vh: number }>(
    `(() => { const r = document.querySelector('[data-figure-lightbox] [data-page="1"]').getBoundingClientRect(); return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }; })()`,
  );
  check("the image is enlarged, and fits the screen", fits.w > 240 && fits.h <= fits.vh, fits);
  // The lightbox's tools by key and by click; its hint names the keys.
  check("the lightbox's hint", await js<boolean>(`document.querySelector('[data-figure-lightbox] [aria-label="Marking tools"]').textContent.includes("pick a tool (R, A, O, P) and draw on the image")`));
  // The figure's canvas is the image review's: it zooms and fits again (step 12g has the rest).
  await figureCanvas();
  // Its dock answers the same keys (Escape closes the figure, so not that).
  await sameKeys("figure", '[data-figure-lightbox] [aria-label="Marking tools"]', [["Pan", "V"], ["Area", "R"], ["Arrow", "A"], ["Circle", "O"], ["Pen", "P"]], { hide: true, escape: false });
  await pressKey("a", "KeyA");
  await waitFor("the arrow by its key, in the lightbox", async () => (await pressedTool("[data-figure-lightbox]")) === "Arrow");
  await clickLabelled("Area", '[data-figure-lightbox] [aria-label="Area"]');
  await waitFor("the area by click, in the lightbox", async () => (await pressedTool("[data-figure-lightbox]")) === "Area");
  await dragOnPage(1, [0.1, 0.2], [0.4, 0.8]);
  await type("Label the shelves.");
  await clickButton("Add draft");
  await waitFor("the image thread stored", async () => pagedThreads(file).length === 1 && (await queuedCount()) === 0);
  const img = pagedThreads(file)[0]! as PagedThread & { anchor: { figure?: { kind: string; src?: string } } };
  equal("the image thread's anchor: alt text, the figure's lines, the figure", [img.anchor.quote, img.anchor.startLine, img.anchor.endLine, img.anchor.figure], ["Kiln room plan", 5, 5, { kind: "image", src: "kiln.png" }]);
  check("…and a marked area", typeof img.anchor.rect?.x === "number" && img.anchor.rect!.x! < 0.2);
  const imgPic = path.join(workDir, img.anchor.picture ?? "-");
  check("the picture is a PNG", fs.existsSync(imgPic) && isPng(fs.readFileSync(imgPic)));
  const ip = await pictureCentre(imgPic);
  check("the picture shows the red half, from the image's own pixels", ip.rgb[0]! > 180 && ip.rgb[1]! < 60 && ip.w < 120, ip);
  check("the thread is listed beside the figure", await js<boolean>(`!!document.querySelector('[data-figure-threads-list] article[data-thread="${img.id}"]')`));
  check("its marks are drawn on the figure", await js<boolean>(`!!document.querySelector('[data-figure-lightbox] [data-region="${img.id}"]')`));
  await themedShots("figure-1-lightbox-wide");
  await closeFigure();
  equal("the figure's badge counts its thread", await js<string>(`document.querySelector('[data-figure-kind="image"]').dataset.figureThreads ?? ""`), "1");
  equal("the panel names the figure", (await cards()).find((c) => c.text.includes("Label the shelves"))?.lines, "line 5 · image kiln.png · marked area");
  equal("no text highlight for a figure thread", (await layer("roast-thread")).length + (await layer("roast-focus")).length, 0);
  // Picking it in the list rings its figure.
  const card = await js<{ x: number; y: number }>(`(() => { const r = document.querySelector('article[data-thread="${img.id}"] blockquote').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(card.x, card.y);
  await waitFor("the figure ringed", () => js<boolean>(`document.querySelector('[data-figure-kind="image"]').dataset.figureState === "focus"`));
  await js(`document.querySelector('[data-figure-kind="image"]').scrollIntoView({ block: "center" })`);
  await themedShots("figure-0-doc-badge");

  // The diagram, opened with the keyboard: a box on its blue box.
  await js(`document.querySelector('[data-figure-kind="diagram"]').focus()`);
  await pressKey("Enter");
  await waitFor("the diagram enlarged", () => js<boolean>(`!!document.querySelector('[data-figure-lightbox] [data-page="1"] img[data-render]')?.complete`));
  await settle();
  check("a diagram is drawn sharp: its picture has more pixels than on the page", await js<boolean>(`document.querySelector('[data-figure-lightbox] img[data-render]').naturalWidth >= document.querySelector('[data-figure-kind="diagram"] svg').getBoundingClientRect().width * 2`));
  await themedShots("figure-1b-diagram");
  await dragOnPage(1, [0.08, 0.3], [0.38, 0.7]);
  await type("Does loading come first?");
  // Escape in the comment box cancels the box, not the figure; a second Escape in a new box, same.
  await pressKey("Escape");
  await waitFor("the comment box gone", () => js<boolean>(`!document.querySelector("[data-figure-lightbox] [data-popover]")`));
  await sleep(300);
  check("Escape in the box drops the comment, the figure stays open", await js<boolean>(`!!document.querySelector('[data-figure-lightbox][data-state="open"]')`));
  await dragOnPage(1, [0.08, 0.3], [0.38, 0.7]);
  await type("Does loading come first?");
  await clickButton("Add draft");
  await waitFor("the diagram thread stored", async () => pagedThreads(file).length === 2 && (await queuedCount()) === 0);
  const dia = pagedThreads(file)[1]! as PagedThread & { anchor: { figure?: { kind: string } } };
  equal("the diagram thread's anchor: no quote, the block's lines, a diagram", [dia.anchor.quote, dia.anchor.startLine, dia.anchor.endLine, dia.anchor.figure], ["", 9, 12, { kind: "diagram" }]);
  const diaPic = path.join(workDir, dia.anchor.picture ?? "-");
  check("the diagram's picture is a PNG (an SVG drawn to a canvas)", fs.existsSync(diaPic) && isPng(fs.readFileSync(diaPic)), dia.anchor);
  if (mocked && fs.existsSync(diaPic)) {
    const dp = await pictureCentre(diaPic);
    check("the diagram's picture shows its blue box", dp.rgb[2]! > 180 && dp.rgb[0]! < 60, dp);
  }
  await closeFigure();

  await clickButton("Submit");
  const out = await ended(run, "Submit of the figures review");
  sameText(
    "figures round output",
    out.stdout,
    `Review of ${file}: round 1 submitted, 2 open threads

[${img.id}] line 5, image kiln.png, marked area (picture: .roast/${file}.pictures/${img.id}.png)
  you: Label the shelves.

[${dia.id}] lines 9-12, diagram, marked area (picture: .roast/${file}.pictures/${dia.id}.png)
  you: Does loading come first?

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast ${file}\` again.`,
  );

  // The agent edits the doc: both figures move down two lines; their threads follow.
  roastReply(img.id, "Labelled them.", true, file);
  fs.writeFileSync(path.join(workDir, file), FIGURES_DOC_V2);
  run = await startRoast([], file);
  await waitText("the edited doc", "A plan for the shared studio kiln");
  await figuresOnPage({ image: [7, 7], diagram: [11, 14] });
  await waitFor("the threads re-attached to their figures", () => {
    const [a, b] = pagedThreads(file);
    return a?.anchor?.startLine === 7 && b?.anchor?.startLine === 11 && b.anchor.endLine === 14 && !a.lost && !b.lost;
  });
  check("the picture stays with its thread", pagedThreads(file)[0]!.anchor!.picture === img.anchor.picture);
  await openFigure("image");
  check("reopened: the resolved thread's marks are on the figure", await js<boolean>(`document.querySelector('[data-figure-lightbox] [data-region="${img.id}"]')?.dataset.state === "resolved"`));
  check("reopened: it's listed beside the figure", await js<boolean>(`!!document.querySelector('[data-figure-threads-list] article[data-thread="${img.id}"]')`));
  await shotHere("figure-2-reopened");
  await setViewport(390, 844);
  await waitFor("the threads under the figure", () => js<boolean>(`(() => { const l = document.querySelector("[data-figure-threads-list]"); const p = document.querySelector('[data-figure-lightbox] [data-page="1"]'); return !!l && !!p && l.getBoundingClientRect().top >= p.getBoundingClientRect().bottom; })()`));
  check("narrow: the figure fits the width", await js<boolean>(`document.querySelector('[data-figure-lightbox] [data-page="1"]').getBoundingClientRect().right <= innerWidth`));
  await themedShots("figure-3-lightbox-narrow");
  await setViewport(1400, 1000);
  await closeFigure();
  await stop(run.child);
  await ended(run, "SIGTERM");
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- a comment on a whole figure; Clear resolved in the lightbox (step 12e)

/** Presses the Submit shortcut: ⌘↵ on a Mac, Ctrl+Enter elsewhere. `repeat`: as a held-down key's repeat. */
async function pressSubmitKeys(repeat = false): Promise<void> {
  const mac = await js<boolean>(`/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)`);
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: mac ? 4 : 2 };
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key, autoRepeat: repeat });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}

/** Whether `roast` is still waiting a moment after a key that shouldn't have ended it. */
async function stillWaiting(run: Run, ms = 800): Promise<boolean> {
  return (await Promise.race([run.done.then(() => false), sleep(ms).then(() => true)])) as boolean;
}

/** Submit refused just now: the button shook and its hint shows. */
const submitRefused = () =>
  js<{ shook: boolean; tip: string }>(`(() => ({ shook: !!document.querySelector("[data-submit][data-refused]"), tip: document.querySelector("[data-submit-tip]")?.textContent ?? "" }))()`);

const FIGURES_DOC_V3 = FIGURES_DOC_V2.replace("# Kiln Layout\n\n", "# Kiln Layout\n\nTwo lines more.\n\n");

async function figureWhole(): Promise<void> {
  step("12e. A figure in the lightbox: Clear resolved clears only its own; Comment on the whole image or diagram (no marks, no picture); ⌘↵ from its box submits; they follow their figure");
  const file = "figures.md";
  reviewFile = file;
  const [img0, dia0] = pagedThreads(file);
  // The image's thread is resolved (step 12d); the agent resolves the diagram's too.
  roastReply(dia0!.id, "Loading comes first.", true, file);
  let run = await startRoast([], file);
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the figures doc", "A plan for the shared studio kiln");
  await figuresOnPage({ image: [7, 7], diagram: [11, 14] });

  // Clear resolved, in the lightbox: only this figure's resolved threads.
  await openFigure("image");
  equal("the lightbox offers Clear resolved for its figure's resolved thread", await js<string>(`document.querySelector("[data-figure-clear] [data-clear-resolved]")?.textContent.trim() ?? ""`), "Clear resolved (1)");
  await clickSelector("[data-figure-clear] [data-clear-resolved]");
  await waitFor("the confirmation", () => js<boolean>(`!!document.querySelector("[data-clear-resolved-dialog]")`));
  equal("the same confirmation as the Threads menu's", await js<string>(`document.querySelector("[data-clear-resolved-dialog] h2").textContent`), "Clear 1 resolved thread?");
  await clickButton("Clear");
  await waitFor("the image's resolved thread cleared", async () => pagedThreads(file).length === 1 && (await queuedCount()) === 0);
  equal("the diagram's resolved thread stays", pagedThreads(file).map((t) => t.id), [dia0!.id]);
  check("its picture went with it", !fs.existsSync(path.join(workDir, img0!.anchor!.picture ?? "-")));
  await waitFor("no Clear resolved left in the lightbox", () => js<boolean>(`!document.querySelector("[data-figure-clear]")`));
  check("the lightbox stays open", await js<boolean>(`!!document.querySelector('[data-figure-lightbox][data-state="open"]')`));

  // Comment on the whole image: the dock's labelled Comment, no drawing.
  equal(
    "the figure's dock ends with Comment, on the whole image",
    await js<string>(`document.querySelector('[data-figure-lightbox] [aria-label="Marking tools"] [data-figure-comment]')?.getAttribute("aria-label") ?? ""`),
    "Comment on the whole image",
  );
  equal(
    "the figure's list ends with the same, as the Threads panel's dashed row (no threads yet)",
    await js<string>(`document.querySelector("[data-figure-threads-list] [data-figure-list-comment]")?.textContent.trim() ?? ""`),
    "Comment on the whole image",
  );
  await clickSelector("[data-figure-lightbox] [data-figure-comment]");
  await waitFor("the box for the whole image", () => js<boolean>(`document.activeElement?.closest("[data-figure-write]") !== null && document.activeElement?.tagName === "TEXTAREA"`));
  check("the box takes the list's row's place", await js<boolean>(`!document.querySelector("[data-figure-list-comment]") && !!document.querySelector("[data-figure-threads-list] [data-figure-write]")`));
  await type("The whole plan reads too dark.");
  await pressEnter();
  const whole = await waitFor("the whole-image thread stored", () => pagedThreads(file).find((t) => t.messages[0]?.text === "The whole plan reads too dark."));
  equal("its anchor: the alt text, the figure's lines and the figure; no rect, no picture", whole.anchor, { quote: "Kiln room plan", startLine: 7, endLine: 7, figure: { kind: "image", src: "kiln.png" } });
  await waitFor("listed beside the figure", () => js<boolean>(`!!document.querySelector('[data-figure-threads-list] article[data-thread="${whole.id}"]')`));
  check("no marks drawn for it on the figure", await js<boolean>(`!document.querySelector('[data-figure-lightbox] [data-region="${whole.id}"]')`));
  await shotHere("figure-4-whole-image");
  await closeFigure();
  await waitFor("the figure's badge and outline", () => js<boolean>(`(() => { const f = document.querySelector('[data-figure-kind="image"]'); return f.dataset.figureThreads === "1" && (f.dataset.figureState === "open" || f.dataset.figureState === "focus"); })()`));
  equal("the list names the whole image", (await cards()).find((c) => c.text.includes("too dark"))?.lines, "line 7 · image kiln.png · whole image");
  equal("no text highlight for it", (await layer("roast-thread")).length + (await layer("roast-focus")).length, 0);

  // Picked in the list: the figure opens again, the thread there.
  await js(`document.activeElement?.blur()`);
  const card = await js<{ x: number; y: number }>(`(() => { const b = document.querySelector('[data-threads-pinned] article[data-thread="${whole.id}"] blockquote'); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await clickAt(card.x, card.y);
  await waitFor("the figure open again", () => js<boolean>(`!!document.querySelector('[data-figure-lightbox][data-state="open"] [data-page="1"] img[data-render]')?.complete`));
  await waitFor("…with the thread unfolded beside it", () => js<boolean>(`document.querySelector('[data-figure-threads-list] article[data-thread="${whole.id}"]')?.hasAttribute("data-expanded") ?? false`));
  check("with threads, the list still ends with Comment on the whole image", await js<boolean>(`!!document.querySelector("[data-figure-threads-list] [data-figure-list-comment]")`));
  await settle();

  // A reload keeps the figure open; closed, a reload opens the doc.
  await cdp.send("Page.reload");
  await waitFor("the image open again after a reload", () => js<boolean>(`!!document.querySelector('[data-figure-lightbox][data-state="open"] [data-page="1"] img[data-render]')?.complete`));
  equal("…the same figure", await js<string>(`document.querySelector("[data-figure-lightbox] h2")?.textContent ?? ""`), "kiln.png");
  await settle();
  await closeFigure();
  await cdp.send("Page.reload");
  await waitText("the doc after a reload", "A plan for the shared studio kiln");
  await waitFor("the image drawn", () => js<boolean>(`!!document.querySelector('[data-figure-kind="image"]')`));
  await settle();
  check("closed before the reload: no figure open after it", await js<boolean>(`!document.querySelector("[data-figure-lightbox]")`));

  // The diagram: its Comment, then ⌘↵ in the box: the text goes as a draft, then the round.
  await openFigure("diagram");
  equal("the diagram's Comment says so", await js<string>(`document.querySelector("[data-figure-lightbox] [data-figure-comment]")?.getAttribute("aria-label") ?? ""`), "Comment on the whole diagram");

  // A reload with a diagram open: it opens again once mermaid has drawn it.
  await cdp.send("Page.reload");
  await waitFor("the diagram open again after a reload", () => js<boolean>(`!!document.querySelector('[data-figure-lightbox][data-state="open"] [data-page="1"] img[data-render]')?.complete`));
  equal("…the diagram", await js<string>(`document.querySelector("[data-figure-lightbox] h2")?.textContent ?? ""`), "Diagram");
  await settle();

  // The list's row this time: the same box as the dock's Comment.
  equal("the diagram's list row says so", await js<string>(`document.querySelector("[data-figure-list-comment]")?.textContent.trim() ?? ""`), "Comment on the whole diagram");
  await clickSelector("[data-figure-list-comment]");
  await waitFor("the box for the whole diagram", () => js<boolean>(`document.activeElement?.closest("[data-figure-write]") !== null && document.activeElement?.tagName === "TEXTAREA"`));
  await type("Split this into two diagrams.");
  await pressSubmitKeys();
  const out = await ended(run, "⌘↵ in the lightbox's comment box");
  const wd = pagedThreads(file).find((t) => t.messages[0]?.text === "Split this into two diagrams.");
  check("⌘↵ in the box saved its text first", !!wd && wd.messages[0]!.status === "sent", pagedThreads(file));
  equal("…as a comment on the whole diagram", wd?.anchor, { quote: "", startLine: 11, endLine: 14, figure: { kind: "diagram" } });
  check(
    "the round names the whole figures, no picture",
    out.stdout.includes(`[${whole.id}] line 7, image kiln.png (whole image)\n  you: The whole plan reads too dark.`) &&
      out.stdout.includes(`[${wd?.id}] lines 11-14, diagram (whole diagram)\n  you: Split this into two diagrams.`) &&
      !out.stdout.includes("picture:"),
    out.stdout,
  );
  await closeFigure();

  // The agent's edit: both figures two lines down; the whole-figure threads follow, still whole.
  fs.writeFileSync(path.join(workDir, file), FIGURES_DOC_V3);
  run = await startRoast([], file);
  await waitText("the edited doc", "Two lines more.");
  await figuresOnPage({ image: [9, 9], diagram: [13, 16] });
  await waitFor("the whole-figure threads re-attached to their figures", () => {
    const a = pagedThreads(file).find((t) => t.id === whole.id);
    const b = pagedThreads(file).find((t) => t.id === wd?.id);
    return a?.anchor?.startLine === 9 && b?.anchor?.startLine === 13 && b.anchor.endLine === 16 && !a.lost && !b.lost && !a.anchor.rect && !b.anchor.rect;
  });
  await stop(run.child);
  await ended(run, "SIGTERM");
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- Clear resolved on an image review (step 12c)

async function imageClearResolved(): Promise<void> {
  step("12c. An image review: the Threads list's Clear resolved clears the resolved marked areas, open ones stay");
  const file = "swatch.png";
  fs.writeFileSync(path.join(workDir, file), makePng(120, 80, (x) => (x < 60 ? [210, 30, 30] : [30, 60, 210])));
  const at = "2026-01-01T00:00:00.000Z";
  const sent = (id: string, author: "you" | "agent", text: string) => ({ id, author, text, createdAt: at, status: "sent", mentionsAgent: false, round: 1 });
  const area = (x: number) => ({ quote: "", startLine: 0, endLine: 0, page: 1, rect: { x, y: 0.2, w: 0.2, h: 0.4 } });
  fs.mkdirSync(path.join(workDir, ".roast"), { recursive: true });
  fs.writeFileSync(
    path.join(workDir, ".roast", `${file}.json`),
    JSON.stringify({
      version: 1,
      file,
      round: 2,
      finished: false,
      threads: [
        { id: "c_0b01", anchor: area(0.1), state: "resolved", resolvedBy: "agent", lost: false, messages: [sent("m_000000d1", "you", "Warmer red."), sent("m_000000d2", "agent", "Warmed it.")] },
        { id: "c_0b02", anchor: area(0.6), state: "open", lost: false, messages: [sent("m_000000e1", "you", "Darker blue."), sent("m_000000e2", "agent", "How dark?")] },
      ],
    }),
  );
  await setViewport(1400, 1000);
  const run = await startRoast([], file);
  if ((await js<string>(`location.port`)) !== String(reviewPort)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitFor("the image", () => js<boolean>(`document.querySelector('[data-image-view] img[data-render]')?.naturalWidth === 120`));
  const panel = await js<boolean>(`!!document.querySelector("[data-threads-pinned]")`);
  if (!panel) await clickSelector("[data-threads-toggle]");
  await waitFor("Clear resolved in the Threads list", () => js<boolean>(`!!document.querySelector("[data-threads] [data-clear-resolved]")`));
  await clickSelector("[data-threads] [data-clear-resolved]");
  await waitFor("the confirmation", () => js<boolean>(`!!document.querySelector("[data-clear-resolved-dialog]")`));
  equal("it names the count", await js<string>(`document.querySelector("[data-clear-resolved-dialog] h2").textContent`), "Clear 1 resolved thread?");
  await clickButton("Clear");
  await waitFor("the resolved area cleared", async () => storedOf(file).threads.length === 1 && (await queuedCount()) === 0);
  equal("the open one stays", storedOf(file).threads.map((t) => t.id), ["c_0b02"]);
  await waitFor("its marks gone from the image", () => js<boolean>(`!document.querySelector('[data-region="c_0b01"]') && !!document.querySelector('[data-region="c_0b02"]')`));
  check("no Clear resolved left", await js<boolean>(`!document.querySelector("[data-clear-resolved]")`));
  if (!panel) await pressKey("Escape");
  await stop(run.child);
  await ended(run, "SIGTERM");
}

// ---------------------------------------------------------------- ⌘↵ submits (step 16c)

const KEYS_DOC = `# Ferry Notes

The ferry leaves the north quay at dawn.

Tickets are sold on board only.
`;

const KEYS_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Ferry page</title></head>
<body>
<h1>Ferry timetable</h1>
<p>Boats leave every hour from the north quay.</p>
<button id="count" type="button">Clicked 0</button>
<textarea id="note" rows="2"></textarea>
<p id="used">Used 0</p>
<script>
  let n = 0;
  let used = 0;
  document.getElementById("count").addEventListener("click", (e) => (e.target.textContent = "Clicked " + ++n));
  // The page's own ⌘↵ / Ctrl+Enter in its field: it uses the key, so roast leaves it alone.
  document.getElementById("note").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      document.getElementById("used").textContent = "Used " + ++used;
    }
  });
</script>
</body></html>
`;

/** A review a round in: one open thread the agent answered, nothing to send (Submit off). */
function keysState(file: string, anchor: unknown) {
  const at = "2026-01-01T00:00:00.000Z";
  const sent = (id: string, author: "you" | "agent", text: string) => ({ id, author, text, createdAt: at, status: "sent", mentionsAgent: false, round: 1 });
  return { version: 1, file, round: 2, finished: false, threads: [{ id: "c_0c01", anchor, state: "open", lost: false, messages: [sent("m_000000f1", "you", "Which quay?"), sent("m_000000f2", "agent", "The north one.")] }] };
}

async function submitKeys(): Promise<void> {
  step("16c. ⌘↵ (Ctrl+Enter off a Mac) submits: from the stage, from a comment box (its text saved first), from the web page's frame; nothing to send: Submit shakes and says why; a held key submits once");
  const mac = await js<boolean>(`/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)`);
  const keys = mac ? "⌘↵" : "Ctrl↵";
  const file = "keys.md";
  reviewFile = file;
  fs.writeFileSync(path.join(workDir, file), KEYS_DOC);
  fs.mkdirSync(path.join(workDir, ".roast"), { recursive: true });
  fs.writeFileSync(path.join(workDir, ".roast", `${file}.json`), JSON.stringify(keysState(file, { quote: "The ferry leaves the north quay at dawn.", startLine: 3, endLine: 3 })));
  await setViewport(1400, 1000);
  let run = await startRoast([], file);
  // On 127.0.0.1 (the step before may have left the tab on localhost: an app given as localhost).
  if ((await js<string>(`location.host`)) !== `127.0.0.1:${reviewPort}`) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the keys doc", "Ferry Notes");
  await waitFor("Submit off: nothing to send", async () => (await submitButton()).disabled);
  check("Submit's shortcut for a screen reader", (await js<string>(`document.querySelector("[data-submit]").getAttribute("aria-keyshortcuts")`)) === (mac ? "Meta+Enter" : "Control+Enter"));

  // Nothing to send: no submit, the button shakes, its hint shows with the shortcut.
  await js(`document.activeElement?.blur()`);
  await pressSubmitKeys();
  const refused = await waitFor("Submit refused", async () => {
    const r = await submitRefused();
    return r.shook && r.tip ? r : null;
  });
  check("the hint shows the shortcut and why", refused.tip.includes(`Submit · ${keys}`) && refused.tip.includes("Nothing new to send"), refused);
  check("…and nothing went", await stillWaiting(run));
  equal("…no Submit queued", await queuedCount(), 0);
  await mouse("mouseMoved", 5, 600, { button: "none" });

  // A draft, then a held-down ⌘↵: a repeat alone never submits.
  await commentOn("Tickets are sold on board only", "Can you pay by card?");
  await waitFor("the draft stored", async () => stored().threads.length === 2 && (await queuedCount()) === 0);
  await js(`document.activeElement?.blur()`);
  await pressSubmitKeys(true);
  check("a key repeat doesn't submit", await stillWaiting(run));

  // From a comment box with text: the text first, then the round.
  await selectPassage("leaves the north quay");
  await clickButton("Comment");
  await type("Which dawn, summer or winter?");
  await pressSubmitKeys();
  let out = await ended(run, "⌘↵ in a comment box");
  const asked = stored().threads.find((t) => t.messages[0]?.text === "Which dawn, summer or winter?");
  check("the box's text was saved, then sent with the round", asked?.messages[0]?.status === "sent" && asked.messages[0].round === 2, asked);
  check("the round has both comments", out.stdout.includes("Can you pay by card?") && out.stdout.includes("Which dawn, summer or winter?"), out.stdout);
  await waitText("the tab says it was sent", "Sent");

  // From the stage: a draft, then ⌘↵ with nothing focused.
  run = await startRoast([], file);
  await waitFor("round 3 in the tab", async () => !(await bodyText()).includes("Sent —") && (await submitButton()).disabled);
  await commentOn("Tickets are sold", "Mention the price.");
  await waitFor("the draft stored", async () => stored().threads.some((t) => t.messages[0]?.text === "Mention the price.") && (await queuedCount()) === 0);
  await js(`document.activeElement?.blur()`);
  await pressSubmitKeys();
  out = await ended(run, "⌘↵ on the stage");
  check("⌘↵ on the stage submits the round", out.stdout.includes("round 3 submitted") && out.stdout.includes("Mention the price."), out.stdout);
  reviewFile = "doc.md";

  // A web page: the frame has the focus. Out of Interact, at once; in Interact, only when the page didn't use the key.
  const page = "keys.html";
  fs.writeFileSync(path.join(workDir, page), KEYS_PAGE);
  fs.writeFileSync(path.join(workDir, ".roast", `${page}.json`), JSON.stringify(keysState(page, null)));
  run = await startRoast([], page);
  reviewFile = page;
  await waitFor("the page in its frame", () => frameTextAt("every hour"));
  await waitFor("Submit off", async () => (await submitButton()).disabled);
  await clickInFrame("#count");
  await waitFor("the page took the click", async () => (await frameJs<string>(`document.getElementById("count").textContent`)) === "Clicked 1");
  await pressSubmitKeys();
  await waitFor("from the frame, Submit refused (nothing to send)", async () => (await submitRefused()).shook);
  check("…nothing went", await stillWaiting(run));
  await clickSelector("[data-dock-comment]");
  await type("Add the winter times.");
  await pressEnter();
  await waitFor("the whole-file draft stored", async () => stored().threads.length === 2 && (await queuedCount()) === 0);
  await js(`document.activeElement?.blur()`);
  await pressKey("i", "KeyI");
  await waitFor("Interact on", () => js<boolean>(`document.querySelector("[data-web-dock] [data-interact]")?.getAttribute("aria-pressed") === "true"`));
  await clickInFrame("#note");
  await waitFor("the page's field has the focus", () => frameJs<boolean>(`document.activeElement?.id === "note"`));
  await pressSubmitKeys();
  await waitFor("the page used its key", async () => (await frameJs<string>(`document.getElementById("used").textContent`)) === "Used 1");
  check("…so roast left it alone", await stillWaiting(run));
  await clickInFrame("#count");
  await waitFor("the page took the click", async () => (await frameJs<string>(`document.getElementById("count").textContent`)) === "Clicked 2");
  await pressSubmitKeys();
  out = await ended(run, "⌘↵ in the frame, Interact");
  check("⌘↵ in the frame (a key the page didn't use) submits", out.stdout.includes("round 2 submitted") && out.stdout.includes("Add the winter times."), out.stdout);
  reviewFile = "doc.md";
}

// ---------------------------------------------------------------- rendered web pages

/** A JS expression evaluated inside the review frame (an isolated world: the page's DOM, not its globals). */
async function frameJs<T = any>(expression: string): Promise<T> {
  const tree = await cdp.send("Page.getFrameTree");
  const child = (tree.frameTree.childFrames ?? []).find((f: { frame: { url: string } }) => !f.frame.url.startsWith("about:"))?.frame;
  if (!child) throw new Error("no review frame");
  const world = await cdp.send("Page.createIsolatedWorld", { frameId: child.id, worldName: "roast-e2e" });
  const r = await cdp.send("Runtime.evaluate", { expression, contextId: world.executionContextId, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`frame: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value as T;
}

/** The frame's top-left corner in the tab. */
const frameOrigin = () =>
  js<{ x: number; y: number }>(`(() => { const r = document.querySelector("[data-review-frame]").getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);

/** Where a passage of the framed page is, in the frame's viewport: its first and last characters' middles. */
const frameTextAt = (needle: string) =>
  frameJs<{ x1: number; y1: number; x2: number; y2: number } | null>(
    fn(
      `(needle) => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const nodes = [];
        let text = "";
        for (let n; (n = walker.nextNode()); ) { if (n.parentElement.closest("script,style")) continue; nodes.push({ n, s: text.length }); text += n.data; }
        const at = text.indexOf(needle);
        if (at === -1) return null;
        const charRect = (o) => {
          const hit = nodes.find(({ n, s }) => s <= o && o < s + n.data.length);
          const r = document.createRange();
          r.setStart(hit.n, o - hit.s);
          r.setEnd(hit.n, o - hit.s + 1);
          return r.getBoundingClientRect();
        };
        const a = charRect(at), b = charRect(at + needle.length - 1);
        return { x1: a.left + 1, y1: a.top + a.height / 2, x2: b.right - 1, y2: b.top + b.height / 2 };
      }`,
      needle,
    ),
  );

/** Selects a passage of the framed page by dragging the mouse across it. */
async function selectInFrame(needle: string): Promise<void> {
  const at = await waitFor(`"${needle}" in the page`, () => frameTextAt(needle));
  const o = await frameOrigin();
  const [x1, y1, x2, y2] = [o.x + at.x1, o.y + at.y1, o.x + at.x2, o.y + at.y2];
  await mouse("mouseMoved", x1, y1, { button: "none" });
  await mouse("mousePressed", x1, y1, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 5; i++) await mouse("mouseMoved", x1 + ((x2 - x1) * i) / 5, y1 + ((y2 - y1) * i) / 5, { buttons: 1 });
  await mouse("mouseReleased", x2, y2, { clickCount: 1, buttons: 0 });
  const got = await frameJs<string>(`String(getSelection())`);
  equal(`drag selects "${needle}" in the page`, got.replace(/\s+/g, " ").trim(), needle);
}

/** Selects a passage in the page, comments on it, adds the draft. */
async function commentInFrame(needle: string, text: string): Promise<void> {
  await selectInFrame(needle);
  await clickButton("Comment");
  await type(text);
  await clickButton("Add draft");
}

/** Drags across an element of the framed page, from one point to another given as fractions of its box. */
async function dragInFrame(selector: string, from: [number, number], to: [number, number]): Promise<void> {
  const box = await frameJs<{ x: number; y: number; w: number; h: number }>(
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`,
  );
  const o = await frameOrigin();
  const [x1, y1] = [o.x + box.x + from[0] * box.w, o.y + box.y + from[1] * box.h];
  const [x2, y2] = [o.x + box.x + to[0] * box.w, o.y + box.y + to[1] * box.h];
  await mouse("mouseMoved", x1, y1, { button: "none" });
  await mouse("mousePressed", x1, y1, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 6; i++) await mouse("mouseMoved", x1 + ((x2 - x1) * i) / 6, y1 + ((y2 - y1) * i) / 6, { buttons: 1 });
  await mouse("mouseReleased", x2, y2, { clickCount: 1, buttons: 0 });
}

/** The page the frame shows, as the tab's path box says it (after the bridge is up). */
const framePath = () => js<string>(`document.querySelector("[data-frame-path]")?.textContent.trim() ?? ""`);

/** Ranges the page paints in a highlight layer (the bridge's CSS highlights), as text. */
const frameLayer = (name: string) =>
  frameJs<string[]>(`[...(CSS.highlights.get(${JSON.stringify(name)}) ?? [])].map((r) => r.toString().replace(/\\s+/g, " ").trim()).sort()`);

interface WebThread {
  id: string;
  lost: boolean;
  state: string;
  anchor: { quote: string; startLine: number; dom?: { url: string; selector: string }; rect?: Record<string, number> } | null;
  messages: { author: string; text: string }[];
}

const PAGE = (v2: boolean) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Lantern walk</title>
<style>body { font: 18px/1.6 system-ui, sans-serif; margin: 32px; } #map { padding: 24px; border: 1px solid #ccc; margin-top: 24px; }</style>
</head>
<body>
<h1>Lantern walk</h1>
${v2 ? `<p id="note">A new note above: the route is final.</p>` : `<p id="intro">Static intro about the canal path.</p>`}
<p id="out">Waiting for the script.</p>
<div id="map"><p>Map of the route goes here.</p></div>
<script>setTimeout(() => { document.getElementById("out").textContent = "Rendered by script: lanterns lit at dusk"; }, 150);</script>
</body>
</html>
`;

/**
 * An HTML file shown rendered: its script runs (in a frame on another
 * origin), a passage it wrote and a static one get comments, an area gets
 * marked; the source view is the code view. Submit, then the agent's edit
 * removes one passage: on the next run the frame reloads, the others
 * re-attach and that one is lost.
 */
async function webPage(): Promise<void> {
  step("15. An HTML file, rendered: its script runs, comments on its text and an area, Source, re-attach after an edit");
  const file = "page.html";
  reviewFile = file;
  fs.writeFileSync(path.join(workDir, file), PAGE(false));
  let run = await startRoast([], file);
  const threadsOf = (): WebThread[] => JSON.parse(fs.readFileSync(path.join(workDir, ".roast", `${file}.json`), "utf8")).threads;
  const errorsBefore = apiErrors.length;
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitFor("the page in its frame, bridge up", async () => (await framePath()) === "/page.html");
  // The tab first shows the last file it had (a markdown doc), which asks for its images; this review has none.
  apiErrors.splice(errorsBefore, apiErrors.length - errorsBefore, ...apiErrors.slice(errorsBefore).filter((e) => !e.includes("/api/asset?")));
  const frameSrc = await js<string>(`document.querySelector("[data-review-frame]").src`);
  check("the frame is on another origin than the tab", new URL(frameSrc).origin !== `http://127.0.0.1:${reviewPort}` && new URL(frameSrc).hostname === "127.0.0.1", frameSrc);
  equal("the frame is sandboxed", await js<string>(`document.querySelector("[data-review-frame]").getAttribute("sandbox")`), "allow-scripts allow-same-origin allow-forms allow-popups allow-modals");
  const api = await frameJs<number>(`fetch("/api/state").then((r) => r.status)`);
  equal("the frame's origin has no roast API", api, 404);
  await sleep(200);
  for (let i = apiErrors.length - 1; i >= 0; i--) if (apiErrors[i]!.includes(new URL(frameSrc).origin)) apiErrors.splice(i, 1); // that 404 was the point
  await waitFor("the page's script ran", async () => !!(await frameTextAt("lanterns lit at dusk")));

  await commentInFrame("lanterns lit at dusk", "Say what time dusk is.");
  await waitFor("the first thread stored", async () => threadsOf().length === 1 && (await queuedCount()) === 0);
  const dusk = threadsOf()[0]!;
  equal("its anchor: the page, the element, the quote", [dusk.anchor?.dom?.url, dusk.anchor?.dom?.selector, dusk.anchor?.quote, dusk.anchor?.startLine], ["/page.html", "#out", "lanterns lit at dusk", 0]);
  await waitFor("its highlight in the page", async () => (await frameLayer("roast-focus")).includes("lanterns lit at dusk") || (await frameLayer("roast-thread")).includes("lanterns lit at dusk"));
  equal("the card names the place", (await cards()).find((c) => c.text.includes("Say what time"))?.lines, "rendered · #out");

  await commentInFrame("Static intro", "Drop this line.");
  await waitFor("the second thread stored", async () => threadsOf().length === 2 && (await queuedCount()) === 0);

  // An area: R (typed in the page, the bridge passes it on) picks the box; draw over the map.
  await pressKey("r", "KeyR");
  await waitFor("the box tool", async () => (await pressedTool()) === "Area");
  await waitFor("the page ready to draw on", () => frameJs<boolean>(`document.querySelector("roast-overlay")?.style.pointerEvents === "auto"`));
  await dragInFrame("#map", [0.05, 0.1], [0.6, 0.9]);
  await waitText("the marked area's comment box", "Marked area");
  await type("Make the map bigger.");
  // The page takes a picture of the area (the tab can't: another origin).
  await waitFor("the area's picture from the page", () => js<boolean>(`!!document.querySelector("[data-area-picture]")`));
  await clickButton("Add draft");
  await waitFor("the area stored", async () => threadsOf().length === 3 && (await queuedCount()) === 0);
  const area = threadsOf()[2]!;
  check("the area's anchor: its element, a rect on it", area.anchor?.dom?.selector === "#map" && typeof area.anchor?.rect?.x === "number" && area.anchor.quote.includes("Map of the route"), area.anchor);
  const areaPicture = (area.anchor as { picture?: string } | null)?.picture;
  equal("its picture, saved next to the review", areaPicture, `.roast/${file}.pictures/${area.id}.png`);
  const pictureFile = path.join(workDir, areaPicture ?? "none");
  check("the picture is a PNG", fs.existsSync(pictureFile) && isPng(fs.readFileSync(pictureFile)));
  const ink = await pictureInk(pictureFile);
  if (SHOTS && fs.existsSync(pictureFile)) fs.copyFileSync(pictureFile, path.join(SHOTS, "web-area-picture.png"));
  check("it shows the page: the area's text (dark pixels) and the red mark", ink.dark > 40 && ink.red > 40 && ink.w > 100, ink);
  await clickLabelled("Select text");
  await waitFor("back to text", async () => (await pressedTool()) === "Select text");
  await shotHere("web-1-rendered");

  // Source: the code view of the same file.
  await js(`document.querySelector("[data-stage]")?.scrollTo(0, 0)`);
  await clickLabelled("Source", '[data-html-view] [data-view="source"]');
  await waitFor("the source view", async () => (await bodyText()).includes('<p id="out">'));
  await clickLabelled("Rendered", '[data-html-view] [data-view="rendered"]');
  await waitFor("the page again", async () => (await framePath()) === "/page.html");

  // The switch stays in the dock at the bottom of the stage however far down the source is scrolled, wide and phone-width.
  // (On a phone the dock is compact, lib/dockFit.ts: one button that flips the view.)
  // (The test makes the view tall: a long page source, or a short window.)
  const scrollDown = `(() => { const v = document.querySelector("[data-stage-content]"); const s = document.createElement("div"); s.dataset.e2eSpacer = ""; s.style.height = "3000px"; v.append(s); document.querySelector("[data-stage]").scrollTo(0, 1500); })()`;
  const toggleAt = (view: string) =>
    js<{ scrolled: number; top: number; bottom: number; header: number; onTop: boolean; x: number; y: number }>(
      `(() => { const head = document.querySelector("[data-stage-frame]").getBoundingClientRect(); const b = (document.querySelector('[data-html-view] [data-view="${view}"]') ?? document.querySelector("[data-html-view] [data-segments-flip]")).getBoundingClientRect(); const x = b.left + b.width / 2, y = b.top + b.height / 2; const hit = document.elementFromPoint(x, y); return { scrolled: document.querySelector("[data-stage]").scrollTop, top: b.top, bottom: b.bottom, header: head.top, onTop: !!hit && !!hit.closest("[data-html-view]"), x, y }; })()`,
    );
  const inDock = (t: Awaited<ReturnType<typeof toggleAt>>, h: number) => t.top > t.header && t.bottom <= h && t.onTop;
  for (const [w, h] of [[1400, 1000], [390, 800]] as const) {
    await setViewport(w, h);
    await js(scrollDown);
    await sleep(150);
    const source = await toggleAt("source");
    check(`${w}px, rendered: the Rendered/Source switch is in the dock, on top`, inDock(source, h), source);
    await shotHere(`web-toggle-${w}`);
    await clickAt(source.x, source.y);
    await waitFor(`${w}px: Source from the dock`, async () => (await bodyText()).includes('<p id="out">'));
    await js(scrollDown);
    await sleep(150);
    const rendered = await toggleAt("rendered");
    check(`${w}px, source: scrolled down, the switch stays in the dock, on top`, rendered.scrolled > 500 && inDock(rendered, h), rendered);
    await clickAt(rendered.x, rendered.y);
    await waitFor(`${w}px: the page again`, async () => (await framePath()) === "/page.html");
    await js(`document.querySelectorAll("[data-e2e-spacer]").forEach((s) => s.remove()); document.querySelector("[data-stage]")?.scrollTo(0, 0)`);
  }
  await setViewport(1400, 1000);

  await clickButton("Submit");
  const out = await ended(run, "Submit of the HTML page");
  const [intro] = threadsOf().filter((t) => t.anchor?.quote === "Static intro");
  sameText(
    "HTML round output",
    out.stdout,
    `Review of page.html: round 1 submitted, 3 open threads

[${dusk.id}] page.html (rendered), #out: "lanterns lit at dusk"
  you: Say what time dusk is.

[${intro!.id}] page.html (rendered), #intro: "Static intro"
  you: Drop this line.

[${area.id}] page.html (rendered), marked area on #map (picture: .roast/page.html.pictures/${area.id}.png), text inside: "Map of the route goes here."
  you: Make the map bigger.

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast page.html\` again.`,
  );

  // The agent drops the intro and adds a note above; the frame reloads, threads re-attach.
  roastReply(intro!.id, "Dropped it.", true, file);
  fs.writeFileSync(path.join(workDir, file), PAGE(true));
  run = await startRoast([], file);
  await waitFor("the edited page in the frame", async () => !!(await frameTextAt("A new note above")));
  await waitFor("the gone passage marked lost, the others found", () => {
    const ts = threadsOf();
    return ts.find((t) => t.id === intro!.id)?.lost === true && ts.find((t) => t.id === dusk.id)?.lost === false && ts.find((t) => t.id === area.id)?.lost === false;
  }, 15000);
  await waitFor("the found passage painted again", async () => [...(await frameLayer("roast-thread")), ...(await frameLayer("roast-focus"))].includes("lanterns lit at dusk"));
  check("the lost thread is listed as lost, with its quote", !!(await cards()).find((c) => c.quote?.includes("Static intro") && c.lost));
  await shotHere("web-2-reattached");

  await scrollPanels(threadsOf);
  await stop(run.child);
  await ended(run, "SIGTERM");
  reviewFile = "doc.md";
}

/** Another page of the HTML file's site: a scrolling panel with another inside it. */
const PANEL_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Panels</title>
<style>
body { font: 16px/24px system-ui, sans-serif; margin: 24px; }
#outer { height: 320px; overflow: auto; border: 1px solid #999; }
#inner { height: 220px; overflow: auto; border: 1px solid #666; margin: 0 24px; }
#inner p { margin: 0; padding: 0 8px; }
</style></head>
<body>
<h1>Panels</h1>
<div id="outer">
  <div style="height: 80px">Top of the outer panel</div>
  <div id="inner">${Array.from({ length: 40 }, (_, i) => `<p>Row ${i + 1} of the stops along the canal</p>`).join("")}</div>
  <div style="height: 600px">Below the inner panel</div>
</div>
</body>
</html>
`;

/** The overlay's orange outline of marked areas, in the frame's viewport pixels (null: none drawn). */
const outlineBox = () =>
  frameJs<{ x0: number; y0: number; x1: number; y1: number } | null>(`(() => {
    const c = document.querySelector("roast-overlay")?.shadowRoot?.querySelector("canvas");
    if (!c || !c.width) return null;
    const k = c.width / innerWidth;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      if (d[i + 3] > 100 && Math.abs(d[i] - 217) < 30 && Math.abs(d[i + 1] - 119) < 30 && d[i + 2] < 60) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    }
    return x1 < 0 ? null : { x0: x0 / k, y0: y0 / k, x1: x1 / k, y1: y1 / k };
  })()`);

/** Waits for the outline to settle (a repaint is a frame away) and returns it. */
async function outlineNow(): Promise<{ x0: number; y0: number; x1: number; y1: number } | null> {
  let last = "";
  for (let i = 0; i < 20; i++) {
    await sleep(80);
    const b = await outlineBox();
    const key = JSON.stringify(b);
    if (key === last) return b;
    last = key;
  }
  return JSON.parse(last);
}

/**
 * Marks inside a page's own scrolling panels: an area marked in a panel (in
 * a panel) that's scrolled; the marks follow when either panel scrolls, are
 * cut to what the panels show, and follow a panel that resizes.
 */
async function scrollPanels(threadsOf: () => WebThread[]): Promise<void> {
  fs.writeFileSync(path.join(workDir, "panel.html"), PANEL_PAGE);
  const origin = new URL(await js<string>(`document.querySelector("[data-review-frame]").src`)).origin;
  await js(`document.querySelector("[data-review-frame]").src = ${JSON.stringify(`${origin}/panel.html`)}`);
  await waitFor("the panels page in the frame", async () => (await framePath()) === "/panel.html");
  await frameJs(`document.getElementById("inner").scrollTop = 120`);
  const before = threadsOf().length;
  await pressKey("r", "KeyR");
  await waitFor("the box tool", async () => (await pressedTool()) === "Area");
  await waitFor("the page ready to draw on", () => frameJs<boolean>(`document.querySelector("roast-overlay")?.style.pointerEvents === "auto"`));
  await dragInFrame("#inner", [0.2, 0.25], [0.7, 0.55]);
  await waitText("the marked area's comment box", "Marked area");
  await type("Which stops are these?");
  await clickButton("Add draft");
  await waitFor("the panel area stored", async () => threadsOf().length === before + 1 && (await queuedCount()) === 0);
  const panelArea = threadsOf().at(-1)!;
  const hint = (panelArea.anchor as { hint?: { scroll?: { x: number; y: number } } } | null)?.hint;
  check("the area sits on the scrolled panel, with its scroll offset", panelArea.anchor?.dom?.selector === "#inner" && hint?.scroll?.y === 120, panelArea.anchor);
  await clickLabelled("Select text");
  await waitFor("back to text", async () => (await pressedTool()) === "Select text");

  const a = await outlineNow();
  check("the area's outline is drawn", !!a, a);
  await frameJs(`document.getElementById("inner").scrollTop = 160`);
  const b = await outlineNow();
  check("the inner panel scrolls 40px: the outline goes up 40px with its rows", !!a && !!b && Math.abs(b.y0 - (a.y0 - 40)) <= 2 && Math.abs(b.x0 - a.x0) <= 1, { a, b });
  await frameJs(`document.getElementById("outer").scrollTop = 30`);
  const c = await outlineNow();
  check("the outer panel scrolls 30px: up 30px more", !!b && !!c && Math.abs(c.y0 - (b.y0 - 30)) <= 2, { b, c });
  const inner = () => frameJs<{ top: number; bottom: number }>(`(() => { const p = document.getElementById("inner"); const r = p.getBoundingClientRect(); return { top: r.top + p.clientTop, bottom: r.top + p.clientTop + p.clientHeight }; })()`);
  await frameJs(`document.getElementById("inner").scrollTop = 0`);
  const d = await outlineNow();
  const box = await inner();
  check("scrolled back to the top, the area is partly below the panel: cut at its edge", !!d && d.y1 <= box.bottom + 2 && d.y0 > box.top, { d, box });
  await frameJs(`document.getElementById("inner").style.height = "190px"`);
  const e = await outlineNow();
  const smaller = await inner();
  check("the panel gets shorter: the marks are cut at its new edge", !!e && e.y1 <= smaller.bottom + 2 && e.y0 < smaller.bottom && smaller.bottom < box.bottom - 20, { e, smaller });
  await frameJs(`document.getElementById("inner").scrollTop = 1000`);
  equal("scrolled past it, nothing of the area shows", await outlineNow(), null);

  // Drag a mark (in the text tool: a press on a mark's line grabs it): it moves, and so does the stored area.
  await frameJs(`(() => { const p = document.getElementById("inner"); p.style.height = ""; p.scrollTop = 120; document.getElementById("outer").scrollTop = 0; })()`);
  const start = await outlineNow();
  const rect0 = panelArea.anchor!.rect!;
  const ib = await frameJs<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.getElementById("inner").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const o = await frameOrigin();
  // The box mark's left side, half way down.
  const [x1, y1] = [o.x + ib.x + 0.2 * ib.w, o.y + ib.y + 0.4 * ib.h];
  await mouse("mouseMoved", x1 + 6, y1, { button: "none" });
  await mouse("mouseMoved", x1, y1, { button: "none" });
  check("over a draft's mark: a move cursor", await frameJs<boolean>(`(() => { const h = document.querySelector("roast-overlay"); return h.style.pointerEvents === "auto" && h.shadowRoot.querySelector("canvas").style.cursor === "move"; })()`));
  const pictureOf = path.join(workDir, ".roast", "page.html.pictures", `${panelArea.id}.png`);
  const pictureBefore = fs.existsSync(pictureOf) ? fs.statSync(pictureOf).mtimeMs : 0;
  await mouse("mousePressed", x1, y1, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 6; i++) await mouse("mouseMoved", x1 + (40 * i) / 6, y1 + (30 * i) / 6, { buttons: 1 });
  await mouse("mouseReleased", x1 + 40, y1 + 30, { clickCount: 1, buttons: 0 });
  await waitFor("the moved area stored", async () => (await queuedCount()) === 0 && threadsOf().find((t) => t.id === panelArea.id)?.anchor?.rect?.x !== rect0.x);
  const moved = threadsOf().find((t) => t.id === panelArea.id)!;
  const r1 = moved.anchor!.rect!;
  check("its rect moved 40px right and 30px down", Math.abs((r1.x - rect0.x) * ib.w - 40) < 3 && Math.abs((r1.y - rect0.y) * ib.h - 30) < 3, { rect0, r1, ib });
  check("…still on the panel, still a draft", moved.anchor?.dom?.selector === "#inner" && moved.messages.length === 1, moved.anchor);
  const end = await outlineNow();
  check("the outline moved with it", !!start && !!end && Math.abs(end.x0 - start.x0 - 40) <= 2 && Math.abs(end.y0 - start.y0 - 30) <= 2, { start, end });
  equal("no thread popover opened by the drag", await js<boolean>(`!!document.querySelector("[data-thread-popover]")`), false);
  await waitFor("a new picture of the moved area", () => fs.existsSync(pictureOf) && fs.statSync(pictureOf).mtimeMs > pictureBefore && isPng(fs.readFileSync(pictureOf)));
  if (SHOTS) fs.copyFileSync(pictureOf, path.join(SHOTS, "web-panel-picture.png"));
  equal("…named in its anchor", (threadsOf().find((t) => t.id === panelArea.id)?.anchor as { picture?: string } | null)?.picture, `.roast/page.html.pictures/${panelArea.id}.png`);
}

/**
 * A tiny single-page app: two routes, client-side links (history.pushState).
 * `home` is the home page's text. It also names itself by absolute address on
 * its `port`: a link in its HTML, and a link and a fetch its script builds
 * (the proxy can't see those, the bridge must catch them).
 */
const APP_PAGE = (home: string, port: number) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Lantern app</title>
<style>body { font: 18px/1.6 system-ui, sans-serif; margin: 32px; } nav a { margin-right: 16px; }</style></head>
<body>
<nav><a href="/" data-link id="home-link">Home</a><a href="/about" data-link id="about-link">About</a><a href="http://127.0.0.1:${port}/about" id="static-abs">About (absolute)</a><a id="abs-link">About (built)</a><button id="abs-fetch">Ping</button> <span id="fetch-out"></span></nav>
<main id="view"></main>
<script>
const self = "http://" + "127.0.0.1" + ":" + ${port};
document.getElementById("abs-link").href = self + "/about";
document.getElementById("abs-fetch").addEventListener("click", () => {
  fetch(self + "/api/ping").then((r) => r.text()).then((t) => { document.getElementById("fetch-out").textContent = t; }, (e) => { document.getElementById("fetch-out").textContent = "failed: " + e; });
});
</script>
<script>
const pages = {
  "/": "<h1>Home</h1><p id='home'>Home: ${home}</p>",
  "/about": "<h1>About</h1><p id='about'>About: volunteers meet at the tram stop</p>",
};
const render = () => { document.getElementById("view").innerHTML = pages[location.pathname] ?? "<p>Not found</p>"; };
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (!a) return;
  e.preventDefault();
  history.pushState(null, "", a.getAttribute("href"));
  render();
});
addEventListener("popstate", render);
render();
</script>
</body>
</html>
`;

/** Clicks an element of the framed page with the mouse. */
async function clickInFrame(selector: string): Promise<void> {
  const box = await waitFor(`${selector} in the page`, () =>
    frameJs<{ x: number; y: number } | null>(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`),
  );
  const o = await frameOrigin();
  // The HUD floats over the frame (the dock, the pinned Threads panel): under them, the page's own click.
  if (!(await js<boolean>(`document.elementFromPoint(${o.x + box.x}, ${o.y + box.y})?.matches("[data-review-frame]") ?? false`))) {
    await frameJs(`document.querySelector(${JSON.stringify(selector)}).click()`);
    return;
  }
  await clickAt(o.x + box.x, o.y + box.y);
}

/**
 * `roast url`: a local app with client-side navigation, through the proxy.
 * Comments on two pages, Submit, the agent's edit; on the next run the frame
 * reloads on the page it was on, a thread picked in the list opens its page,
 * and the one whose text is gone is lost there. The app goes down: the
 * frame says so and comes back by itself.
 */
async function liveApp(): Promise<void> {
  step("16. roast url: a local app through the proxy; comments on two pages, re-run, threads re-attach per page; the app goes down and back");
  const appPort = await freePort();
  let home = "the lantern map";
  const sockets = new Set<net.Socket>();
  const startApp = () => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/api/ping") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(req.headers[FRAME_PROXY_HEADER] ? "pong via the proxy" : "pong");
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" });
      res.end(APP_PAGE(home, appPort));
    });
    srv.on("connection", (s) => {
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
    });
    return new Promise<http.Server>((resolve) => srv.listen(appPort, "127.0.0.1", () => resolve(srv)));
  };
  const stopApp = (srv: http.Server) =>
    new Promise<void>((resolve) => {
      for (const s of sockets) s.destroy();
      srv.close(() => resolve());
    });
  let app = await startApp();
  cleanups.push(() => stopApp(app));

  const name = `localhost:${appPort}`;
  const target = `http://localhost:${appPort}`;
  const statePath = path.join(workDir, ".roast", "url", `localhost-${appPort}.json`);
  const threadsOf = (): WebThread[] => (fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")).threads : []);
  let run = await startRoast([`${target}/`], "url");
  check("the review folder keeps out of git", fs.readFileSync(path.join(workDir, ".roast", "url", ".gitignore"), "utf8").includes("*"));
  await cdp.send("Page.navigate", { url: `http://localhost:${reviewPort}/` });
  await waitFor("the app in its frame, bridge up", async () => (await framePath()) === "/");
  equal("the tab's title is the app", await js<string>(`document.title`), name);
  const frameSrc = await js<string>(`document.querySelector("[data-review-frame]").src`);
  check("the frame is the proxy, on localhost (the app's cookies), not the app itself", new URL(frameSrc).hostname === "localhost" && new URL(frameSrc).port !== String(appPort), frameSrc);

  // The app's own absolute addresses stay inside the proxy: in its HTML (the proxy), and built by its script (the bridge).
  const proxyOrigin = new URL(frameSrc).origin;
  equal("an absolute link in the app's HTML points at the proxy", await frameJs<string>(`document.getElementById("static-abs").href`), `${proxyOrigin}/about`);
  await clickInFrame("#abs-fetch");
  await waitFor("a fetch of the app's absolute address answered", async () => (await frameJs<string>(`document.getElementById("fetch-out").textContent`)) !== "");
  equal("it went through the proxy", await frameJs<string>(`document.getElementById("fetch-out").textContent`), "pong via the proxy");
  await clickInFrame("#abs-link");
  await waitFor("a link the script built to the app's absolute address opens /about", async () => (await framePath()) === "/about");
  equal("…inside the proxy", await frameJs<string>(`location.origin`), proxyOrigin);
  await clickInFrame("#home-link");
  await waitFor("back home", async () => (await framePath()) === "/");

  await commentInFrame("the lantern map", "Which map?");
  await waitFor("the home thread stored", async () => threadsOf().length === 1 && (await queuedCount()) === 0);
  await clickInFrame("#about-link");
  await waitFor("client-side navigation to /about", async () => (await framePath()) === "/about");
  await commentInFrame("volunteers meet at the tram stop", "Which tram stop?");
  await waitFor("the about thread stored", async () => threadsOf().length === 2 && (await queuedCount()) === 0);
  const [homeT, aboutT] = threadsOf();
  equal("each thread remembers its page", [homeT!.anchor?.dom?.url, aboutT!.anchor?.dom?.url], ["/", "/about"]);
  equal("cards name their page", (await cards()).map((c) => c.lines).sort(), ["/ · #home", "/about · #about"]);
  await shotHere("web-3-app");

  await clickButton("Submit");
  const out = await ended(run, "Submit of the app review");
  sameText(
    "roast url round output",
    out.stdout,
    `Review of ${name}: round 1 submitted, 2 open threads

[${homeT!.id}] /, #home: "the lantern map"
  you: Which map?

[${aboutT!.id}] /about, #about: "volunteers meet at the tram stop"
  you: Which tram stop?

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the app's code, then run \`roast url ${target}\` again.`,
  );
  roastReply(aboutT!.id, "The one on Canal Street.", false, name);

  // The agent's edit drops the home page's text; the frame reloads on /about.
  home = "the canal route";
  run = await startRoast([`${target}/`], "url");
  await waitFor("the reply in the tab", async () => ((await cardFor("volunteers"))?.text ?? "").includes("Canal Street"));
  await waitFor("the frame back on /about", async () => (await framePath()) === "/about");
  await waitFor("the about thread painted", async () => [...(await frameLayer("roast-thread")), ...(await frameLayer("roast-focus"))].includes("volunteers meet at the tram stop"));
  await sleep(2000);
  equal("the home thread, on another page, is left alone", threadsOf().find((t) => t.id === homeT!.id)?.lost, false);

  // Picking the home thread in the list opens its page; its text is gone there: lost.
  await clickAt(...(await waitFor("the home card", () => js<[number, number] | null>(`(() => { const q = [...document.querySelectorAll('article[id^="thread-"] blockquote')].find((b) => b.textContent.includes("the lantern map")); if (!q) return null; q.scrollIntoView({ block: "center" }); const r = q.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`))));
  await waitFor("the frame on /", async () => (await framePath()) === "/");
  await waitFor("the home thread lost", () => threadsOf().find((t) => t.id === homeT!.id)?.lost === true, 15000);
  await waitFor("listed as lost, with its quote", async () => !!(await cards()).find((c) => c.quote?.includes("the lantern map") && c.lost));
  equal("the about thread still found", threadsOf().find((t) => t.id === aboutT!.id)?.lost, false);

  // A marked area on the app: its picture goes next to the review's state file.
  const before = threadsOf().length;
  await pressKey("r", "KeyR");
  await waitFor("the box tool", async () => (await pressedTool()) === "Area");
  await waitFor("the page ready to draw on", () => frameJs<boolean>(`document.querySelector("roast-overlay")?.style.pointerEvents === "auto"`));
  await dragInFrame("#view", [0.02, 0.05], [0.5, 0.9]);
  await waitText("the marked area's comment box", "Marked area");
  await type("Bigger heading.");
  await waitFor("the area's picture from the app's page", () => js<boolean>(`!!document.querySelector("[data-area-picture]")`));
  await clickButton("Add draft");
  await waitFor("the app's area stored", async () => threadsOf().length === before + 1 && (await queuedCount()) === 0);
  const appArea = threadsOf().at(-1)!;
  const appPicture = (appArea.anchor as { picture?: string } | null)?.picture;
  equal("its picture, relative to the review's folder", appPicture, `localhost-${appPort}.pictures/${appArea.id}.png`);
  const appPictureFile = path.join(workDir, ".roast", "url", `localhost-${appPort}.pictures`, `${appArea.id}.png`);
  check("saved in .roast/url/<host>-<port>.pictures/, a PNG", fs.existsSync(appPictureFile) && isPng(fs.readFileSync(appPictureFile)));
  check("no .roast inside .roast/url", !fs.existsSync(path.join(workDir, ".roast", "url", ".roast")));
  await clickLabelled("Select text");
  await waitFor("back to text", async () => (await pressedTool()) === "Select text");

  // The app goes down: the frame says so, then comes back by itself.
  await stopApp(app);
  await clickLabelled("Reload the page");
  await waitFor("the can't-reach page", async () => (await frameJs<string>(`document.body?.innerText ?? ""`).catch(() => "")).includes(`Can't reach ${name}, retrying`));
  app = await startApp();
  await waitFor("the app back in the frame", async () => !!(await frameTextAt("the canal route").catch(() => null)), 10000);
  await stop(run.child);
  await ended(run, "SIGTERM");
  await stopApp(app);
}

// ---------------------------------------------------------------- the web page's dock (16b)
// Phase B of the web view: one dock at the bottom with the page's back,
// forward, reload and path; Interact; Hide marks; nothing of roast over the
// page's own top bar. Its own app, port and review file.

/**
 * A two-page app with its own 56 px top bar (like a real app's nav): `/` and
 * `/two` are separate documents (a plain link between them); `/two` has a
 * client-side link to `/two/more` (history.pushState). The home page has a
 * button that counts its clicks, and takes the `r` key for itself.
 */
const DOCK_APP = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Tide Notes</title>
<style>
body { margin: 0; font: 18px/1.6 system-ui, sans-serif; }
#bar { height: 56px; display: flex; align-items: center; gap: 22px; padding: 0 24px; background: #12324a; color: #fff; }
#bar a { color: #b9d7ee; }
main { padding: 24px; }
#pier { text-align: right; padding-right: 440px; }
</style></head>
<body>
<nav id="bar"><strong>Tide Notes</strong><a href="/" id="to-home">Home</a><a href="/two" id="to-two">Two</a><span style="margin-left: auto" id="account">Account</span></nav>
<main id="view"></main>
<script>
const view = document.getElementById("view");
const render = () => {
  const p = location.pathname;
  if (p === "/two" || p === "/two/more") {
    view.innerHTML = "<h1>Two</h1><p id='two'>Page two lists the evening tides.</p><a href='/two/more' id='spa'>More</a>" + (p === "/two/more" ? "<p id='more'>More tides after dark.</p>" : "");
    document.getElementById("spa").addEventListener("click", (e) => { e.preventDefault(); history.pushState(null, "", "/two/more"); render(); });
    return;
  }
  view.innerHTML = "<h1>Home</h1><p id='welcome'>Welcome to the tide table for the harbour.</p><p id='pier'>Low tide at the far pier.</p><button id='count'>Clicked 0</button> <span id='keys'>Keys 0</span>";
  let n = 0;
  document.getElementById("count").addEventListener("click", (e) => { e.currentTarget.textContent = "Clicked " + ++n; });
};
let k = 0;
addEventListener("keydown", (e) => { if (e.key === "r" && document.getElementById("keys")) { e.preventDefault(); document.getElementById("keys").textContent = "Keys " + ++k; } });
addEventListener("popstate", render);
render();
</script>
</body>
</html>
`;

/** Points over the frame's top 60 px where something of the tab (not the page) is on top; empty when none. */
const coveredTop = () =>
  js<string[]>(`(() => {
    const f = document.querySelector("[data-review-frame]").getBoundingClientRect();
    const bad = [];
    for (let y = f.top + 1; y < f.top + 60; y += 6) for (let x = f.left + 1; x < f.right - 1; x += 12) {
      const el = document.elementFromPoint(x, y);
      if (!el || !el.matches("[data-review-frame]")) bad.push(Math.round(x - f.left) + "," + Math.round(y - f.top) + " " + (el ? el.tagName.toLowerCase() + [...el.attributes].filter((a) => a.name.startsWith("data-")).map((a) => "[" + a.name + "]").join("") : "nothing"));
    }
    return bad.slice(0, 6);
  })()`);

const dockButton = (label: string) => `[data-web-dock] [aria-label="${label}"]`;
const dockDisabled = (label: string) => js<boolean>(`!!document.querySelector(${JSON.stringify(dockButton(label))})?.disabled`);
const dockPressed = (attr: string) => js<boolean>(`document.querySelector("[data-web-dock] [${attr}]")?.getAttribute("aria-pressed") === "true"`);
const frameLoadedAt = () => frameJs<number>(`performance.timeOrigin`);

async function webDock(): Promise<void> {
  step("16b. The web page's dock: nothing over the page's top bar; back, forward, reload and a typed path; Interact; Hide marks; comments with the panel pinned; a phone");
  const appPort = await freePort();
  const sockets = new Set<net.Socket>();
  const app = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(DOCK_APP);
  });
  app.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => app.listen(appPort, "127.0.0.1", () => resolve()));
  const stopApp = () =>
    new Promise<void>((resolve) => {
      for (const s of sockets) s.destroy();
      app.close(() => resolve());
    });
  cleanups.push(stopApp);
  const target = `http://localhost:${appPort}`;
  const statePath = path.join(workDir, ".roast", "url", `localhost-${appPort}.json`);
  const threadsOf = (): WebThread[] => (fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")).threads : []);
  const run = await startRoast([`${target}/`], "url");
  await setViewport(1400, 1000);
  await cdp.send("Page.navigate", { url: `http://localhost:${reviewPort}/` });
  await waitFor("the tab", () => js<boolean>(`!!document.querySelector("[data-stage-frame], [role=status]")`));
  await js(`localStorage.removeItem("roast-threads-pinned")`); // pinned, the default (an earlier step may have unpinned it)
  await cdp.send("Page.reload", {});
  await waitFor("the app in its frame, bridge up", async () => (await framePath()) === "/");
  await waitFor("the pinned Threads panel", () => js<boolean>(`!!document.querySelector("[data-threads-pinned]")`));
  await waitFor("the page's text", () => frameTextAt("tide table"));

  // Nothing of roast over the page's top bar: the dock is at the bottom, the panel starts below the bar.
  equal("1400px, panel pinned: nothing of the tab over the page's top 60px", await coveredTop(), []);
  check("no HUD in the top slots", await js<boolean>(`[...document.querySelectorAll('[data-hud-slot^="top"]')].every((s) => s.childElementCount === 0)`));
  check("the dock has back, forward, reload and the path, left of the tools", await js<boolean>(`(() => {
    const d = document.querySelector("[data-web-dock]"); if (!d) return false;
    const x = (sel) => d.querySelector(sel)?.getBoundingClientRect().left ?? NaN;
    return x('[aria-label="Back"]') < x('[aria-label="Forward"]') && x('[aria-label="Forward"]') < x('[aria-label="Reload the page"]') && x('[aria-label="Reload the page"]') < x("[data-frame-path]") && x("[data-frame-path]") < x('[aria-label="Select text"]');
  })()`));
  await waitFor("Back and Forward off on the first page", async () => (await dockDisabled("Back")) && (await dockDisabled("Forward")));
  await shotHere("web-dock-1-wide");

  // Comments with the panel pinned: the popover stays clear of it, threads are grouped by page.
  await selectInFrame("Low tide at the far pier");
  await clickButton("Comment");
  const pop = await waitFor("the comment box", () =>
    js<{ right: number; panel: number } | null>(`(() => { const p = document.querySelector("[data-comment-popover]"); const a = document.querySelector("[data-threads-pinned]"); if (!p || !a) return null; return { right: p.getBoundingClientRect().right, panel: a.getBoundingClientRect().left }; })()`),
  );
  check("the comment box by a passage near the panel stays left of it", pop.right <= pop.panel + 1, pop);
  await type("Which pier?");
  await clickButton("Add draft");
  await commentInFrame("tide table for the harbour", "Today's or every day?");
  await waitFor("both threads stored", async () => threadsOf().length === 2 && (await queuedCount()) === 0);
  const [pier, table] = threadsOf();
  await waitFor("both painted", async () => {
    const all = [...(await frameLayer("roast-thread")), ...(await frameLayer("roast-focus"))];
    return all.includes("Low tide at the far pier") && all.includes("tide table for the harbour");
  });

  await sameKeys("web", "[data-web-dock]", [["Select text", "T"], ["Area", "R"], ["Arrow", "A"], ["Pen", "P"]], { hide: true });
  // Interact: the page's own clicks, selections and keys; no roast popovers, no thread clicks.
  await pressKey("i", "KeyI");
  await waitFor("Interact on", () => dockPressed("data-interact"));
  equal("no tool pressed in Interact", await pressedTool(), null);
  await clickInFrame("#count");
  await waitFor("a click reaches the page's button", async () => (await frameJs<string>(`document.getElementById("count").textContent`)) === "Clicked 1");
  await selectInFrame("Welcome to the");
  await sleep(400);
  check("a selection in Interact: no Comment popover", !(await js<boolean>(`!!document.querySelector("[data-comment-popover]")`)));
  await frameJs(`getSelection().removeAllRanges()`);
  const pierAt = (await frameTextAt("far pier"))!;
  const o = await frameOrigin();
  await frameJs(`document.addEventListener("click", (e) => (document.documentElement.dataset.e2eClicked = e.target.id), { once: true })`);
  await clickAt(o.x + (pierAt.x1 + pierAt.x2) / 2, o.y + pierAt.y1);
  await waitFor("the click reached the page", async () => (await frameJs<string | undefined>(`document.documentElement.dataset.e2eClicked`)) === "pier");
  await sleep(300);
  check("a click on a highlight in Interact opens no thread", !(await frameLayer("roast-focus")).includes("Low tide at the far pier") && !(await js<boolean>(`!!document.querySelector("[data-thread-popover]")`)));
  await pressKey("r", "KeyR");
  await waitFor("the page took its own key", async () => (await frameJs<string>(`document.getElementById("keys").textContent`)) === "Keys 1");
  await sleep(200);
  check("…and the tab left it alone: still Interact", (await dockPressed("data-interact")) && (await pressedTool()) === null);
  equal("no thread made in Interact", threadsOf().length, 2);
  await pressKey("i", "KeyI");
  await waitFor("I again: back to the last tool", async () => (await pressedTool()) === "Select text" && !(await dockPressed("data-interact")));
  // From a mark tool: Interact lets the page have the pointer; I goes back to the mark tool.
  await pressKey("r", "KeyR");
  await waitFor("the area tool", async () => (await pressedTool()) === "Area");
  await waitFor("the page ready to draw on", () => frameJs<boolean>(`document.querySelector("roast-overlay")?.style.pointerEvents === "auto"`));
  await clickLabelled("Interact with the page", dockButton("Interact with the page"));
  await waitFor("the overlay lets the page have the pointer", () => frameJs<boolean>(`document.querySelector("roast-overlay")?.style.pointerEvents === "none"`));
  await clickInFrame("#count");
  await waitFor("a click reaches the button over the area tool", async () => (await frameJs<string>(`document.getElementById("count").textContent`)) === "Clicked 2");
  await clickLabelled("Interact with the page", dockButton("Interact with the page"));
  await waitFor("leaving Interact: the area tool again", async () => (await pressedTool()) === "Area");
  await pressKey("t", "KeyT");
  await waitFor("T: comment on text", async () => (await pressedTool()) === "Select text");
  await waitFor("the page's pointer back to the page", () => frameJs<boolean>(`document.querySelector("roast-overlay")?.style.pointerEvents === "none"`));
  // The control: out of Interact, a click on the highlight opens its thread. (A moment first: the dock just
  // changed size, and Chrome routes a click into the frame, another process, by where things were a moment ago.)
  await sleep(300);
  await clickAt(o.x + (pierAt.x1 + pierAt.x2) / 2, o.y + pierAt.y1);
  await waitFor("out of Interact, a click on a highlight focuses its thread", async () => (await frameLayer("roast-focus")).includes("Low tide at the far pier"));

  // Hide marks: every highlight goes, then comes back.
  await pressKey("h", "KeyH");
  await waitFor("H hides the marks", async () => (await dockPressed("data-hide-marks")) && (await frameLayer("roast-thread")).length === 0 && (await frameLayer("roast-focus")).length === 0);
  await shotHere("web-dock-2-hidden");
  await pressKey("h", "KeyH");
  await waitFor("H again shows them", async () => !(await dockPressed("data-hide-marks")) && [...(await frameLayer("roast-thread")), ...(await frameLayer("roast-focus"))].length === 2);

  // Back, forward, reload: across two documents, and a client-side page.
  await clickInFrame("#to-two");
  await waitFor("a link to page two", async () => (await framePath()) === "/two");
  await waitFor("Back on", async () => !(await dockDisabled("Back")));
  await commentInFrame("evening tides", "Add the times.");
  await waitFor("page two's thread stored", async () => threadsOf().length === 3 && (await queuedCount()) === 0);
  await clickInFrame("#spa");
  await waitFor("a client-side page", async () => (await framePath()) === "/two/more");
  await clickLabelled("Back", dockButton("Back"));
  await waitFor("Back: page two (the same document)", async () => (await framePath()) === "/two" && !(await frameTextAt("More tides after dark")));
  await clickLabelled("Back", dockButton("Back"));
  await waitFor("Back: home (another document)", async () => (await framePath()) === "/" && !!(await frameTextAt("tide table").catch(() => null)));
  await waitFor("home again: Back off, Forward on", async () => (await dockDisabled("Back")) && !(await dockDisabled("Forward")));
  await waitFor("its threads painted again", async () => [...(await frameLayer("roast-thread")), ...(await frameLayer("roast-focus"))].length === 2);
  await clickLabelled("Forward", dockButton("Forward"));
  await waitFor("Forward: page two", async () => (await framePath()) === "/two");
  const loadedAt = await frameLoadedAt();
  await clickLabelled("Reload the page", dockButton("Reload the page"));
  await waitFor("Reload: page two, loaded again", async () => (await framePath()) === "/two" && (await frameLoadedAt().catch(() => loadedAt)) !== loadedAt);
  await waitFor("Back still on after a reload", async () => !(await dockDisabled("Back")));

  // A typed path opens that page; another site opens nothing.
  await clickLabelled("path", `[data-web-dock] button[data-frame-path]`);
  await waitFor("the address box", () => js<boolean>(`document.activeElement?.matches("[data-frame-address]") ?? false`));
  await cdp.send("Input.insertText", { text: "http://example.invalid/" });
  await pressEnter();
  await waitFor("another site: refused", () => js<boolean>(`document.querySelector("[data-frame-address]")?.getAttribute("aria-invalid") === "true"`));
  await js(`(() => { const i = document.querySelector("[data-frame-address]"); i.select(); })()`);
  await cdp.send("Input.insertText", { text: "/?from=typed" });
  await pressEnter();
  await waitFor("a typed path opens", async () => (await framePath()) === "/?from=typed");
  check("…the page it names", !!(await frameTextAt("tide table")));
  await clickLabelled("Back", dockButton("Back"));
  await waitFor("Back from the typed page", async () => (await framePath()) === "/two");

  // The panel groups the threads by page.
  await allTab();
  equal("threads grouped by page in the panel", await js<string[]>(`[...document.querySelectorAll("[data-threads-pinned] [data-group]")].map((g) => g.dataset.group)`), ["u:/", "u:/two"]);
  equal("…each under its page", await js<string[]>(`[...document.querySelectorAll("[data-threads-pinned] [data-group] h3")].map((h) => h.textContent)`), ["/", "/two"]);
  check("the pier and table threads are under /", await js<boolean>(`(() => { const g = document.querySelector('[data-threads-pinned] [data-group="u:/"]'); return !!g && g.querySelectorAll("article").length === 2; })()`), [pier!.id, table!.id]);

  // A phone: still nothing over the top bar; the dock fits.
  await setViewport(390, 844);
  await waitFor("the narrow layout", () => js<boolean>(`!document.querySelector("[data-threads-pinned]")`));
  equal("390px: nothing of the tab over the page's top 60px", await coveredTop(), []);
  const dock = await js<{ left: number; right: number; top: number; back: boolean }>(`(() => { const r = document.querySelector("[data-web-dock]").getBoundingClientRect(); const b = document.querySelector('[data-web-dock] [aria-label="Back"]').getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { left: r.left, right: r.right, top: r.top, back: !!hit?.closest('[aria-label="Back"]') }; })()`);
  check("390px: the dock fits the width, at the bottom, its Back on top", dock.left >= 0 && dock.right <= 390 && dock.top > 844 / 2 && dock.back, dock);
  await shotHere("web-dock-3-phone");
  await setViewport(1400, 1000);

  await stop(run.child);
  await ended(run, "SIGTERM");
  await stopApp();
}

// ---------------------------------------------------------------- a tab a script opened closes itself

/**
 * A helper page opens the review with window.open (as a script-opened tab,
 * which a browser lets close itself). Finishing the review there shows the
 * confirmation, then the tab closes. The main tab, not opened by script,
 * stays (step 6).
 */
async function closesItself(): Promise<void> {
  step("12f. A tab a script opened: finish the review, it confirms and closes itself");
  const file = "close.md";
  fs.writeFileSync(path.join(workDir, file), "# Close Me\n\nA short note for the walk's crew.\n");
  const run = await startRoast([], file);
  const url = `http://127.0.0.1:${reviewPort}/`;
  const helper = await openTab("about:blank");
  const before = new Set(((await (await fetch(`${devtools}/json/list`)).json()) as { id: string }[]).map((t) => t.id));
  const opened = await helper.tab.send("Runtime.evaluate", { expression: `!!(window.__review = window.open(${JSON.stringify(url)}, "_blank"))`, userGesture: true, returnByValue: true });
  check("the helper page opened the review", opened.result?.value === true, opened);
  const target = await waitFor("the review's tab", async () => {
    const list = (await (await fetch(`${devtools}/json/list`)).json()) as { id: string; type: string; url: string; webSocketDebuggerUrl: string }[];
    return list.find((t) => t.type === "page" && !before.has(t.id) && t.url.startsWith(url));
  });
  const main = cdp;
  cdp = await attach(target.webSocketDebuggerUrl);
  try {
    await waitText("the doc in the opened tab", "A short note for the walk's crew.");
    await clickButton("Submit");
    await waitFor("the confirmation", () => js<boolean>(`document.querySelector("[data-finished-screen]")?.dataset.finishedScreen === "closing"`), 5000);
    check("it says the review is finished", (await bodyText()).includes("Review finished"));
  } finally {
    cdp = main;
  }
  const out = await ended(run, "the Submit in the opened tab");
  equal("finished line", out.stdout.trim(), `The review of ${file} is finished: every thread is resolved. Carry on with your task.`);
  const gone = await waitFor(
    "the opened tab to close",
    async () => {
      const list = (await (await fetch(`${devtools}/json/list`)).json()) as { id: string }[];
      return !list.some((t) => t.id === target.id);
    },
    5000,
  ).catch(() => false);
  check("the opened tab closed itself", gone);
  const closed = await helper.tab.send("Runtime.evaluate", { expression: `window.__review.closed`, returnByValue: true });
  equal("the helper sees it closed", closed.result?.value, true);
  helper.tab.close();
  await fetch(`${devtools}/json/close/${helper.id}`);
}

// ---------------------------------------------------------------- the shell: no header, the dock's own group

/** The dock's right-hand group and what's round it, measured in the tab. */
interface DockLayout {
  headers: number;
  frame: { top: number; height: number; vh: number };
  dock: { left: number; right: number; top: number; bottom: number } | null;
  group: { right: number; rowRight: number; last: boolean; parts: string[] } | null;
  hits: Record<string, boolean>;
  overlaps: string[];
  overflow: boolean;
}

/**
 * Where the dock and its right-hand group sit now: no roast header (a
 * `<header>` outside the stage's content and the figure dialog), the stage
 * from y = 0 over the whole viewport, the group the dock's last child with
 * Threads and Submit in that order, each one on top where
 * it is (nothing covers it), and nothing else in the HUD over the dock.
 */
const dockLayout = () =>
  js<DockLayout>(`(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
    const frame = document.querySelector("[data-stage-frame]").getBoundingClientRect();
    const dockEl = document.querySelector('[data-hud-slot="bottom-center"] [data-tool-dock]');
    const group = dockEl?.querySelector("[data-dock-actions]");
    const end = dockEl?.querySelector("[data-dock-end]");
    const parts = end ? [...end.querySelectorAll("[data-dock-comment], [data-theme-toggle], [data-threads-toggle], [data-submit]")].map((b) => b.hasAttribute("data-submit") ? "submit" : b.hasAttribute("data-threads-toggle") ? "threads" : b.hasAttribute("data-dock-comment") ? "comment" : "theme") : [];
    const hits = {};
    for (const [name, sel] of [["comment", "[data-dock-comment]"], ["theme", "[data-theme-toggle]"], ["threads", "[data-threads-toggle]"], ["submit", "[data-submit]"]]) {
      const el = end?.querySelector(sel);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      hits[name] = !!hit && (hit === el || el.contains(hit)) && r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0;
    }
    const d = dockEl && box(dockEl);
    const meets = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const others = [
      ...[...document.querySelectorAll('[data-hud-slot]:not([data-hud-slot="bottom-center"]) > *')].map((el) => ["slot " + el.closest("[data-hud-slot]").dataset.hudSlot, el]),
      ...[...document.querySelectorAll("[data-threads-pinned], [data-floating-panel], [data-hud-status] > *")].map((el) => [el.dataset.floatingPanel ?? (el.hasAttribute("data-threads-pinned") ? "pinned threads" : "status"), el]),
    ];
    const overlaps = d ? others.filter(([, el]) => { const b = box(el); return b.right > b.left && meets(b, d); }).map(([name]) => name) : [];
    return {
      headers: [...document.querySelectorAll("header")].filter((h) => !h.closest("[data-stage-content], [data-figure-lightbox]")).length,
      frame: { top: frame.top, height: frame.height, vh: innerHeight },
      dock: d ?? null,
      // The dock's last row (lib/dockFit.ts: one row, or a phone's rows) ends with the group; its right is the row's.
      group: group ? (() => { const row = dockEl.querySelector("[data-dock-row]:last-child"); const own = !!row && getComputedStyle(row).display !== "contents"; return { right: box(group).right, rowRight: own ? box(row).right : box(dockEl).right - 5, last: !!row && row.lastElementChild === end && end.lastElementChild === group, parts }; })() : null,
      hits,
      overlaps,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  })()`);

/** The parts the group must have, in order. Set to include the theme button once it's in. */
const DOCK_GROUP = ["comment", "theme", "threads", "submit"];

async function checkDock(kind: string, width: number): Promise<void> {
  const l = await dockLayout();
  const where = `${kind} at ${width} px`;
  equal(`${where}: no roast header`, l.headers, 0);
  check(`${where}: the stage starts at the top and fills the viewport`, Math.abs(l.frame.top) < 0.5 && Math.abs(l.frame.height - l.frame.vh) < 1, l.frame);
  check(`${where}: the dock is on screen`, !!l.dock && l.dock.left >= 0 && l.dock.right <= width + 0.5 && l.dock.bottom <= l.frame.vh, l.dock);
  check(`${where}: the dock ends with Comment, then theme, Threads and Submit`, !!l.group && l.group.last && JSON.stringify(l.group.parts) === JSON.stringify(DOCK_GROUP), l.group);
  check(`${where}: the group sits at the right end of the dock's (last) row`, !!l.group && !!l.dock && Math.abs(l.group.rowRight - l.group.right) <= 8, { group: l.group, dock: l.dock });
  check(`${where}: Comment, theme, Threads and Submit can be clicked`, DOCK_GROUP.every((p) => l.hits[p] === true), l.hits);
  equal(`${where}: nothing in the HUD covers the dock`, l.overlaps, []);
  check(`${where}: nothing wider than the screen`, !l.overflow);
}

/**
 * Every kind's dock at 1440 and 390 px: no header, the stage at y = 0, the
 * right-hand group (theme, Threads, Submit) at the dock's right end, nothing
 * over the dock, and a web page's top left to the page.
 */
async function shellDocks(): Promise<void> {
  step("17. No header: every view's dock ends with Comment, theme, Threads and Submit; nothing covers it; a web page's top is the page's");
  const files: [string, string | Buffer, string][] = [
    ["shell.md", `# Shell Notes\n\nA plain doc for the lantern crew.\n\n## Route\n\nFrom the depot to the canal.\n\n## Lights\n\nOne lantern every two metres.\n\n\`\`\`ts\nconst lanterns = 120; // one row\n\`\`\`\n`, "article.doc"],
    ["shell.ts", CODE, "article.doc .code-view"],
    ["shell.html", `<!doctype html><html><head><title>Crew page</title><style>nav{height:56px;background:#222;color:#fff}</style></head><body style="margin:0"><nav>Crew nav</nav><main><h1>Crew</h1><p>The crew meets at seven.</p></main></body></html>`, "[data-web-view] iframe, iframe"],
    ["shell.pdf", makePdf(REPORT_V1), ".roast-page canvas"],
    ["shell.png", makePng(320, 200, (x) => (x < 160 ? [210, 30, 30] : [30, 60, 210])), ".roast-page img"],
  ];
  for (const [file, body] of files) fs.writeFileSync(path.join(workDir, file), body);
  for (const [file, , ready] of files) {
    const run = await startRoast([], file);
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
    await waitFor(`the ${file} review`, () => js<boolean>(`!!document.querySelector(${JSON.stringify(ready)}) && !!document.querySelector("[data-dock-actions]")`));
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await setViewport(w, h);
      await sleep(400);
      await checkDock(file, w);
      if (file === "shell.html") {
        // The page's own top bar is the page's: nothing of roast's over its first 56 px.
        const top = await js<{ name: string; top: number }[]>(`(() => [...document.querySelectorAll("[data-hud-slot] > *, [data-threads-pinned], [data-floating-panel], [data-hud-status] > *")]
          .map((el) => ({ name: el.dataset.hudSlot ?? el.getAttribute("aria-label") ?? el.tagName, r: el.getBoundingClientRect() }))
          .filter((x) => x.r.width > 0 && x.r.top < 56).map((x) => ({ name: x.name, top: x.r.top })))()`);
        equal(`shell.html at ${w} px: nothing of roast's over the page's top bar`, top, []);
        if (w === 1440) check("the pinned panel starts below the page's top bar", await js<boolean>(`(document.querySelector("[data-threads-pinned]")?.getBoundingClientRect().top ?? 999) >= 72`));
      }
      await shot(`shell-${file.replace(/\W/g, "-")}-${w}`);
    }
    await setViewport(1400, 1000);
    if (file === "shell.png") {
      // A comment on the whole image, without drawing: the dock's Comment opens the box in the Threads list.
      reviewFile = file;
      await sleep(300);
      equal("the dock's Comment names the whole image", await js<string>(`document.querySelector("[data-dock-comment]").getAttribute("aria-label") + " · " + document.querySelector("[data-dock-comment]").innerText.trim()`), "Comment on the whole image · Comment");
      await clickSel("[data-dock-comment]");
      await waitFor("the whole-image box, focused", () => js<boolean>(`document.activeElement?.tagName === "TEXTAREA" && !!document.activeElement.closest("[data-threads]")`));
      await type("The whole chart needs a title.");
      await pressEnter();
      await waitFor("the whole-image thread stored", () => stored().threads.some((x) => x.messages[0]?.text === "The whole chart needs a title."));
      const whole = stored().threads.find((x) => x.messages[0]?.text === "The whole chart needs a title.")!;
      equal("…with no anchor and no marks: the whole image", whole.anchor, null);
      await waitFor("…in the Threads list", () => js<boolean>(`[...document.querySelectorAll('[data-threads] article[id^="thread-"]')].some((c) => c.innerText.includes("The whole chart needs a title."))`));
      await clickSel("[data-submit]");
      const out = await ended(run, "Submit of the whole-image comment");
      check("the agent reads it as a whole-file comment", out.stdout.includes(`[${whole.id}] whole file`) && out.stdout.includes("The whole chart needs a title."), out.stdout);
      reviewFile = "doc.md";
    } else await stop(run.child);
  }
}

// ---------------------------------------------------------------- the docks fit; ⌘ = / − / 0 zoom the content

interface FitNow {
  level: number;
  dock: { left: number; right: number; top: number; bottom: number } | null;
  zoom: { left: number; right: number; top: number; bottom: number } | null;
  fold: boolean;
  stage: { left: number; right: number; bottom: number; centre: number };
  /** The status pill's row's middle (null: no status row). */
  status: number | null;
  rows: number;
  strays: string[];
  hits: string[];
}

/**
 * Where the bottom docks sit now (lib/dockFit.ts): the tool dock's level and
 * box, the zoom dock's (or that it's folded into the tool dock), the stage
 * less the pinned panel, how many rows the dock's parts take, a rule that
 * starts or ends a row (a stray separator), and what of the HUD the dock
 * meets (side panels, the pinned panel, the zoom dock).
 */
const fitNow = () =>
  js<FitNow>(`(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
    const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
    const frame = document.querySelector("[data-stage-frame]");
    const fb = frame.getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(frame).getPropertyValue("--threads-inset")) || 0;
    const dockEl = document.querySelector('[data-hud-slot="bottom-center"] [data-tool-dock]');
    const zoomEl = document.querySelector('[data-hud-slot="bottom-right"] [data-zoom-dock]');
    const items = dockEl ? [...dockEl.querySelectorAll("button, input, [data-dock-sep], [data-zoom-level], [data-file-step], span[data-frame-path]")].filter(seen) : [];
    const rows = [];
    for (const el of items) {
      const r = el.getBoundingClientRect();
      const mid = r.top + r.height / 2;
      let row = rows.find((x) => Math.abs(x.mid - mid) < 10);
      if (!row) rows.push((row = { mid, els: [] }));
      row.els.push({ el, left: r.left });
    }
    const strays = [];
    for (const row of rows) {
      row.els.sort((a, b) => a.left - b.left);
      const ends = [row.els[0], row.els[row.els.length - 1]];
      for (const e of ends) if (e && e.el.hasAttribute("data-dock-sep")) strays.push(Math.round(row.mid) + ":" + Math.round(e.left));
    }
    const d = dockEl && box(dockEl);
    const meets = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const others = [
      ...[...document.querySelectorAll("[data-floating-panel]")].filter(seen).map((el) => ["panel " + el.dataset.floatingPanel, el]),
      ...[...document.querySelectorAll("[data-threads-pinned]")].map((el) => ["pinned threads", el]),
      ...(zoomEl ? [["zoom dock", zoomEl]] : []),
    ];
    const hits = d ? others.filter(([, el]) => meets(box(el), d)).map(([name]) => name) : [];
    // The visible stage: right of an open side panel (not one in a gutter the view keeps both sides, a PDF's Pages)
    // that leaves 320 px beside it, left of the pinned panel. The dock centres on its middle.
    let seenLeft = fb.left;
    for (const p of document.querySelectorAll('[data-hud-slot="top-left"] [data-floating-panel][data-state="open"]:not([data-panel-gutter])')) {
      if (!seen(p)) continue;
      const r = p.getBoundingClientRect();
      if (fb.right - inset - r.right >= 320) seenLeft = Math.max(seenLeft, r.right);
    }
    return {
      level: Number(dockEl?.dataset.dockLevel ?? -1),
      dock: d ?? null,
      zoom: zoomEl && seen(zoomEl) ? box(zoomEl) : null,
      fold: !!dockEl?.querySelector("[data-zoom-fold]"),
      stage: { left: fb.left, right: fb.right - inset, bottom: fb.bottom, centre: (seenLeft + fb.right - inset) / 2 },
      status: (() => { const s = document.querySelector("[data-hud-status]"); if (!s) return null; const r = s.getBoundingClientRect(); return r.width > 0 ? (r.left + r.right) / 2 : null; })(),
      rows: rows.length,
      strays,
      hits,
    };
  })()`);

async function checkFit(where: string, zooms: boolean, rowsMax = 2): Promise<FitNow> {
  const f = await fitNow();
  check(`${where}: a tool dock`, !!f.dock && f.level >= 0, f);
  if (!f.dock) return f;
  // Rows only when the stage left of the pinned panel is a phone's width.
  const narrow = f.stage.right - f.stage.left < 660;
  check(`${where}: one row (tidy rows only on a phone-narrow stage)`, f.rows === 1 || (narrow && f.level === 5 && f.rows <= rowsMax), { rows: f.rows, level: f.level, stage: f.stage });
  equal(`${where}: no rule starts or ends a row`, f.strays, []);
  check(`${where}: the dock is inside the stage`, f.dock.left >= f.stage.left - 0.5 && f.dock.right <= f.stage.right + 0.5 && f.dock.bottom <= f.stage.bottom, { dock: f.dock, stage: f.stage });
  equal(`${where}: the dock meets nothing (side panels, the pinned panel, the zoom dock)`, f.hits, []);
  const centred = Math.abs((f.dock.left + f.dock.right) / 2 - f.stage.centre) < 2;
  const pushed = !!f.zoom && f.dock.right <= f.zoom.left - 8;
  // A dock wider than the stage beside a short side panel: it stops at the band's ends.
  const ends = Math.abs(f.dock.right - (f.stage.right - 12)) < 2 || Math.abs(f.dock.left - (f.stage.left + 12)) < 2;
  check(`${where}: centred over the visible stage (between the side panel and the pinned panel), or moved just clear of the zoom dock or the stage's edge`, centred || pushed || ends, { dock: f.dock, zoom: f.zoom, stage: f.stage });
  // The status pill's row centres on the same middle (while there's room round it).
  const room = Math.min(f.stage.centre - f.stage.left - 12, f.stage.right - 12 - f.stage.centre);
  if (f.status !== null && 2 * room >= 320) check(`${where}: the status row centred on the visible stage too`, Math.abs(f.status - f.stage.centre) < 2, { status: f.status, stage: f.stage });
  if (zooms) {
    check(`${where}: the zoom dock beside the tool dock on its row, or folded into it`, f.fold || (!!f.zoom && Math.abs(f.zoom.bottom - f.dock.bottom) < 1.5), { zoom: f.zoom, dock: f.dock, fold: f.fold });
  }
  return f;
}

/** A small repo with one change, for a `roast diff` review. */
function fitRepo(): string {
  const repo = tempDir("roast-e2e-fit-");
  fs.writeFileSync(path.join(repo, "rota.ts"), ROTA_MAIN);
  gitIn(repo, "init", "-q", "-b", "main");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "initial");
  gitIn(repo, "switch", "-q", "-c", "feature/fit");
  fs.writeFileSync(path.join(repo, "rota.ts"), ROTA_BRANCH);
  gitIn(repo, "commit", "-q", "-am", "rota checks");
  return repo;
}

/** A doc with headings (the Contents panel), long enough to scroll. */
const FIT_DOC = `# Fit Notes\n\n${["Route", "Lights", "Crew", "Weather", "Timing"].map((h, i) => `## ${h}\n\n${Array.from({ length: 6 }, (_, j) => `Paragraph ${i + 1}.${j + 1} about the ${h.toLowerCase()} of the lantern walk, long enough to wrap onto a second line in the reading column.`).join("\n\n")}\n`).join("\n")}`;

/** The review's files for the dock and zoom checks: what's ready to look at, and whether it has a zoom dock. */
function fitFiles(): { file: string; args: string[]; dir: string; ready: string; zooms: boolean }[] {
  const dir = workDir;
  fs.writeFileSync(path.join(dir, "fit.md"), FIT_DOC);
  fs.writeFileSync(path.join(dir, "fit.ts"), CODE);
  fs.writeFileSync(path.join(dir, "fit.html"), `<!doctype html><html><head><title>Fit page</title></head><body style="margin:0"><main><h1>Fit</h1><p>The crew meets at seven.</p></main></body></html>`);
  fs.writeFileSync(path.join(dir, "fit.pdf"), makePdf(REPORT_V1));
  fs.writeFileSync(path.join(dir, "fit.png"), makePng(320, 200, (x) => (x < 160 ? [210, 30, 30] : [30, 60, 210])));
  return [
    { file: "fit.md", args: [], dir, ready: "article.doc [data-block]", zooms: false },
    { file: "fit.ts", args: [], dir, ready: "article.doc .code-view", zooms: false },
    { file: "fit.html", args: [], dir, ready: "[data-web-view] iframe, iframe", zooms: false },
    { file: "fit.pdf", args: [], dir, ready: ".roast-page canvas", zooms: true },
    { file: "fit.png", args: [], dir, ready: ".roast-page img", zooms: true },
    { file: "diff", args: [], dir: fitRepo(), ready: "[data-diff-path] .diff-row", zooms: false },
  ];
}

/** Opens a review of `f` on the test's port and waits for it. */
async function openFit(f: { file: string; args: string[]; dir: string; ready: string }): Promise<Run> {
  const home = workDir;
  const port = reviewPort;
  workDir = f.dir;
  // A diff on a port of its own: the tab keeps the last review per port, and the next review there isn't a diff.
  if (f.file === "diff") reviewPort = await freePort();
  const run = await startRoast(f.args, f.file);
  const url = `http://127.0.0.1:${reviewPort}/`;
  workDir = home;
  reviewPort = port;
  await cdp.send("Page.navigate", { url });
  await waitFor(`the ${f.file} review`, () => js<boolean>(`!!document.querySelector(${JSON.stringify(f.ready)}) && !!document.querySelector("[data-dock-actions]")`));
  return run;
}

/** Leaves the review (the tab off it first, so it asks the next review on the port nothing of this one), and stops it. */
async function closeFit(run: Run): Promise<void> {
  await cdp.send("Page.navigate", { url: "about:blank" });
  await sleep(150);
  await stop(run.child);
}

/**
 * The bottom docks fit every view at 1440, 1024, 820, 600 and 390 px, with
 * the pinned Threads panel and without, with a side panel (PDF pages, a
 * doc's Contents, a diff's Files) open and folded: one row (two tidy rows on
 * a phone), no rule at a row's end, inside the stage, clear of the zoom dock
 * (beside it on the row, or folded in) and of every panel; centred unless
 * it's moved just clear of the zoom dock.
 */
async function dockFit(): Promise<void> {
  step("17b. The docks fit: one row, clear of the zoom dock and the panels, at every width");
  const widths = [
    [1440, 900],
    [1024, 768],
    [820, 1180],
    [600, 900],
    [390, 844],
  ] as const;
  const levels: Record<string, number[]> = {};
  for (const f of fitFiles()) {
    const run = await openFit(f);
    for (const [w, h] of widths) {
      await setViewport(w, h);
      await sleep(350);
      const variants: string[] = [];
      // The pinned panel (wide screens), shown and put away; a side panel open and folded.
      const pinnable = await js<boolean>(`!!document.querySelector("[data-threads-pinned]")`);
      const states = pinnable ? ["pinned", "unpinned"] : ["plain"];
      for (const s of states) {
        if (s === "unpinned") {
          await clickSel("[data-threads-toggle]");
          await waitFor("the pinned panel put away", () => js<boolean>(`!document.querySelector("[data-threads-pinned]")`));
          await sleep(250);
        }
        for (const panel of ["as it is", "toggled"]) {
          if (panel === "toggled") {
            const had = await js<boolean>(`(() => { const p = document.querySelector('[data-hud-slot="top-left"] [data-floating-panel]'); if (!p) return false; (p.dataset.state === "open" ? p.querySelector('button[aria-label^="Hide"]') : p).click(); return true; })()`);
            if (!had) continue;
            await sleep(300);
          }
          const where = `${f.file} at ${w} px, ${s}, panel ${panel}`;
          const got = await checkFit(where, f.zooms, f.file === "fit.html" ? 3 : 2);
          if (f.file === "fit.pdf" && w >= 640) {
            // The page step: arrows while there's room, just "1 / 3" on a compact dock.
            const step = await js<{ arrows: boolean; number: boolean }>(`(() => { const d = document.querySelector('[data-hud-slot="bottom-center"] [data-tool-dock]'); return { arrows: !!d.querySelector('[aria-label="Next page"]'), number: !!d.querySelector("[data-page-number]") }; })()`);
            equal(`${where}: the page step (arrows until the dock is compact)`, step, { arrows: got.level < 2, number: true });
          }
          variants.push(`${s}/${panel}: ${got.level}`);
          (levels[f.file] ??= []).push(got.level);
          if (panel === "toggled") {
            // Back as it was.
            await js(`(() => { const p = document.querySelector('[data-hud-slot="top-left"] [data-floating-panel]'); if (p) (p.dataset.state === "open" ? p.querySelector('button[aria-label^="Hide"]') : p).click(); })()`);
            await sleep(250);
          }
        }
        if (s === "unpinned") {
          await clickSel("[data-threads-toggle]");
          await sleep(250);
        }
      }
      process.stdout.write(`       ${f.file} at ${w}: levels ${variants.join(", ")}\n`);
      await shot(`fit-${f.file.replace(/\W/g, "-")}-${w}`);
    }
    await setViewport(1400, 1000);
    await closeFit(run);
  }
  // A wide screen keeps the whole dock: no step taken at 1440 px without the pinned panel (a PDF's dock is the widest).
  check("a phone's PDF and image docks are on two tidy rows", (levels["fit.pdf"] ?? []).includes(5) && (levels["fit.png"] ?? []).includes(5), levels);

  step("17c. A folded dock still does everything: the colours and the zoom open from it");
  const pdf = fitFiles().find((f) => f.file === "fit.pdf")!;
  const run = await openFit(pdf);
  await setViewport(390, 844);
  await waitFor("the phone's dock folds the zoom and the colours", () => js<boolean>(`!!document.querySelector("[data-zoom-fold]") && !!document.querySelector("[data-swatch-fold]")`));
  const zoomBefore = await js<string>(`document.querySelector("[data-pdf-view]").dataset.zoom`);
  await clickSel("[data-zoom-fold]");
  await waitFor("the zoom opens above the dock", () => js<boolean>(`!!document.querySelector("[data-zoom-pop] [data-zoom-level]")`));
  check("…with −, + and Width / Page", await js<boolean>(`(() => { const p = document.querySelector("[data-zoom-pop]"); return !!p.querySelector('[aria-label="Zoom in"]') && !!p.querySelector('[aria-label="Zoom out"]') && !!p.querySelector('[data-zoom-preset="width"]'); })()`));
  check("…above the dock", await js<boolean>(`document.querySelector("[data-zoom-pop]").getBoundingClientRect().bottom <= document.querySelector('[data-hud-slot="bottom-center"] [data-tool-dock]').getBoundingClientRect().top`));
  await sleep(300);
  await clickSel('[data-zoom-pop] [aria-label="Zoom in"]');
  await waitFor("+ in the popover zooms the pages", async () => (await js<string>(`document.querySelector("[data-pdf-view]").dataset.zoom`)) !== zoomBefore);
  check("the folded button shows the level", /^\d+%$/.test(await js<string>(`document.querySelector("[data-zoom-fold]").textContent.trim()`)));
  // Escape closes the tooltip over + first (Radix's layers), then the zoom.
  await pressKey("Escape");
  await sleep(150);
  if (await js<boolean>(`!!document.querySelector("[data-zoom-pop]")`)) await pressKey("Escape");
  await waitFor("Escape closes the zoom", () => js<boolean>(`!document.querySelector("[data-zoom-pop]")`), 3000);
  await clickSel("[data-swatch-fold]");
  await waitFor("the colours open above the dock", () => js<boolean>(`!!document.querySelector('[data-swatch-pop] [aria-label="Colour: Blue"]')`));
  await sleep(300); // placed (Radix places it a frame after it opens) and in
  await clickSel('[data-swatch-pop] [aria-label="Colour: Blue"]');
  await waitFor("…and a pick closes them, the swatch the new colour", () => js<boolean>(`!document.querySelector("[data-swatch-pop]") && document.querySelector("[data-swatch-fold]").getAttribute("aria-label").startsWith("Colour: Blue")`));
  await setViewport(1400, 1000);
  await closeFit(run);
}

/** Presses ⌘ (Ctrl off a Mac) with `key`: = zooms in, - out, 0 back. Notes whether the tab kept the key from the browser. */
async function pressZoomKey(key: "=" | "-" | "0", repeat = false, held = false): Promise<void> {
  const mac = await js<boolean>(`/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)`);
  // As a hand does it: ⌘ down, the key, ⌘ up (unless the test holds ⌘ itself).
  if (!held) await holdMod(true);
  const code = key === "=" ? "Equal" : key === "-" ? "Minus" : "Digit0";
  const vk = key === "=" ? 187 : key === "-" ? 189 : 48;
  await js(`(() => { window.__zoomKey = null; if (!window.__zoomSeen) { window.__zoomSeen = true; window.addEventListener("keydown", (e) => { if (e.code === "Equal" || e.code === "Minus" || e.code === "Digit0") window.__zoomKey = { prevented: e.defaultPrevented }; }); } })()`);
  const ev = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mac ? 4 : 2, autoRepeat: repeat };
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...ev });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...ev });
  if (!held) await holdMod(false);
  await sleep(150);
}
/** The browser's own zoom, and whether the last zoom key was kept from it. */
const browserZoom = () => js<{ dpr: number; scale: number; width: number; prevented: boolean | null }>(`({ dpr: devicePixelRatio, scale: visualViewport ? visualViewport.scale : 1, width: innerWidth, prevented: window.__zoomKey ? window.__zoomKey.prevented : null })`);

/**
 * ⌘ = / ⌘ − / ⌘ 0 (Ctrl off a Mac) zoom the content, not the browser's page:
 * a doc's and a code file's type (steps, kept per browser, the place kept,
 * a margin card still by its passage, the level shown a moment), a diff's
 * code, a PDF's pages (the zoom dock's steps, back to Width), an image
 * (about the middle, back to Fit; holding ⌘ alone is still the hand). A web
 * page leaves them to the browser.
 */
async function contentZoomKeys(): Promise<void> {
  step("17d. ⌘ = / ⌘ − / ⌘ 0 zoom the content, not the page");
  const files = fitFiles();
  const byName = (n: string) => files.find((f) => f.file === n)!;
  await setViewport(1440, 900);
  const before = await browserZoom();

  // A markdown doc: the type scales, the reader's place stays, a margin card stays by its passage.
  let run = await openFit(byName("fit.md"));
  await js(`try { localStorage.removeItem("roast-text-zoom"); } catch {}`);
  await cdp.send("Page.reload", {});
  await waitFor("the doc again", () => js<boolean>(`!!document.querySelector("article.doc [data-block]")`));
  const size = () => js<number>(`parseFloat(getComputedStyle(document.querySelector("article.doc")).fontSize)`);
  const base = await size();
  const prevReview = reviewFile;
  reviewFile = "fit.md";
  await commentOn("Paragraph 3.2 about the crew", "Who leads the crew?");
  await waitFor("the thread stored", () => storedOf("fit.md").threads.length === 1);
  // Cards beside the doc: put the pinned panel away.
  if (await js<boolean>(`!!document.querySelector("[data-threads-pinned]")`)) await clickSel("[data-threads-toggle]");
  await waitFor("a margin card", () => js<boolean>(`!!document.querySelector("[data-margin-card]")`));
  // The place: "Paragraph 3.1" at the stage's top.
  await js(`(() => { const s = document.querySelector("[data-stage]"); const b = [...document.querySelectorAll("article.doc [data-block]")].find((el) => el.textContent.startsWith("Paragraph 3.1")); s.scrollTop += b.getBoundingClientRect().top - s.getBoundingClientRect().top - 40; })()`);
  await sleep(300);
  const place = () =>
    js<{ text: string; top: number; card: number | null; mark: number | null }>(`(() => {
      const s = document.querySelector("[data-stage]");
      const top = s.getBoundingClientRect().top;
      const b = [...document.querySelectorAll("article.doc [data-block]")].find((el) => el.getBoundingClientRect().bottom > top + 1);
      const r = [...(CSS.highlights.get("roast-open") ?? CSS.highlights.get("roast-draft") ?? [])][0] ?? [...CSS.highlights.values()].flatMap((h) => [...h])[0];
      const card = document.querySelector("[data-margin-card]");
      return { text: b.textContent.slice(0, 14), top: b.getBoundingClientRect().top - top, card: card ? card.getBoundingClientRect().top : null, mark: r ? r.getBoundingClientRect().top : null };
    })()`);
  const p0 = await place();
  await pressZoomKey("=");
  const after = await browserZoom();
  equal("⌘= leaves the browser's zoom alone", { dpr: after.dpr, scale: after.scale, width: after.width }, { dpr: before.dpr, scale: before.scale, width: before.width });
  equal("…the tab keeps the key from the browser", after.prevented, true);
  check("…and the doc's type grows a step (110%)", Math.abs((await size()) / base - 1.1) < 0.01, { base, now: await size() });
  equal("…the level shows a moment", await js<string>(`document.querySelector("[data-zoom-pill]")?.textContent.trim() ?? ""`), "110%");
  equal("…kept for this browser", await js<string | null>(`localStorage.getItem("roast-text-zoom")`), "1.1");
  await sleep(300);
  const p1 = await place();
  equal("…the same passage at the stage's top", p1.text, p0.text);
  check("…about where it was", Math.abs(p1.top - p0.top * 1.1) < 6, { p0, p1 });
  check("…the margin card still by its passage", p1.card !== null && p1.mark !== null && Math.abs(p1.card - p1.mark) < 12, p1);
  await pressZoomKey("=", true);
  await pressZoomKey("=", true);
  check("key repeat keeps zooming (150%)", Math.abs((await size()) / base - 1.5) < 0.01, { base, now: await size() });
  await pressZoomKey("-");
  check("⌘− steps back (125%)", Math.abs((await size()) / base - 1.25) < 0.01);
  await pressZoomKey("0");
  check("⌘0 goes back to 100%", Math.abs((await size()) - base) < 0.01);
  equal("…and keeps nothing", await js<string | null>(`localStorage.getItem("roast-text-zoom")`), null);
  equal("…and the passage is still at the top", (await place()).text, p0.text);
  for (let i = 0; i < 5; i++) await pressZoomKey("-");
  check("⌘− stops at 80%", Math.abs((await size()) / base - 0.8) < 0.01);
  await pressZoomKey("=");
  await cdp.send("Page.reload", {});
  await waitFor("the doc after a reload", () => js<boolean>(`!!document.querySelector("article.doc [data-block]")`));
  check("the level is kept over a reload (90%)", Math.abs((await size()) / base - 0.9) < 0.01);
  await pressZoomKey("0");
  reviewFile = prevReview;
  await closeFit(run);

  // A code file and a diff: their code scales the same way.
  for (const name of ["fit.ts", "diff"]) {
    run = await openFit(byName(name));
    const code = () => js<number>(`parseFloat(getComputedStyle(document.querySelector(".code-view")).fontSize)`);
    const c0 = await code();
    await pressZoomKey("=");
    check(`${name}: ⌘= grows the code a step`, Math.abs((await code()) / c0 - 1.1) < 0.01, { c0, now: await code() });
    equal(`${name}: …and the browser's zoom is untouched`, (await browserZoom()).dpr, before.dpr);
    await pressZoomKey("0");
    check(`${name}: ⌘0 back`, Math.abs((await code()) - c0) < 0.01);
    await closeFit(run);
  }

  // A PDF: the zoom dock's steps, ⌘0 back to Width.
  run = await openFit(byName("fit.pdf"));
  if (await js<boolean>(`!!document.querySelector("[data-threads-pinned]")`)) await clickSel("[data-threads-toggle]");
  // The zoom is kept per file (an earlier step zoomed this one): ⌘0 first.
  await pressZoomKey("0");
  await waitFor("the zoom dock at Width", () => js<boolean>(`document.querySelector('[data-zoom-preset="width"]')?.getAttribute("aria-pressed") === "true"`));
  const pdfZoom = () => js<number>(`Number(document.querySelector("[data-pdf-view]").dataset.zoom)`);
  const z0 = await pdfZoom();
  await pressZoomKey("=");
  const z1 = await waitFor("⌘= zooms the pages", async () => {
    const z = await pdfZoom();
    return z > z0 + 1e-3 ? z : null;
  });
  equal("…to the next step of the zoom dock", Math.round(z1 * 100) + "%", await js<string>(`document.querySelector("[data-zoom-level]").textContent.trim()`));
  check("…a step of the zoom dock's (the next one up from Width)", [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5].includes(Number(z1.toFixed(2))), z1);
  equal("…the browser's zoom untouched, the key kept from it", { dpr: (await browserZoom()).dpr, prevented: (await browserZoom()).prevented }, { dpr: before.dpr, prevented: true });
  await pressZoomKey("-");
  await waitFor("⌘− steps back", async () => (await pdfZoom()) < z1 - 1e-3);
  await pressZoomKey("=");
  await pressZoomKey("0");
  await waitFor("⌘0 goes back to Width", () => js<boolean>(`document.querySelector('[data-zoom-preset="width"]')?.getAttribute("aria-pressed") === "true"`));
  check("…at Width's zoom", Math.abs((await pdfZoom()) - z0) < 1e-3);
  check("the zoom buttons' tooltips name the keys", await js<boolean>(`(() => { const i = document.querySelector('[aria-label="Zoom in"]'), o = document.querySelector('[aria-label="Zoom out"]'); return /[⌘C].*=/.test(i.getAttribute("aria-keyshortcuts") ?? "") && /[⌘C].*−/.test(o.getAttribute("aria-keyshortcuts") ?? ""); })()`));
  await clickSel("[data-threads-toggle]");
  await closeFit(run);

  // An image: about the middle, ⌘0 back to Fit; ⌘ alone is still the hand.
  run = await openFit(byName("fit.png"));
  const level = () => js<string>(`document.querySelector("[data-zoom-level]")?.textContent.trim() ?? document.querySelector("[data-zoom-fold]")?.textContent.trim() ?? ""`);
  const imgBox = () => js<{ cx: number; cy: number; w: number }>(`(() => { const r = document.querySelector(".roast-page").getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width }; })()`);
  await waitFor("the image at Fit", () => js<boolean>(`document.querySelector('[data-zoom-preset="fit"]')?.getAttribute("aria-pressed") === "true"`));
  const l0 = await level();
  const b0 = await imgBox();
  await pressZoomKey("=");
  await waitFor("⌘= zooms the image", async () => (await level()) !== l0);
  await sleep(400);
  const b1 = await imgBox();
  check("…bigger, about the middle", b1.w > b0.w && Math.abs(b1.cx - b0.cx) < 3 && Math.abs(b1.cy - b0.cy) < 3, { b0, b1 });
  equal("…the browser's zoom untouched, the key kept from it", { dpr: (await browserZoom()).dpr, prevented: (await browserZoom()).prevented }, { dpr: before.dpr, prevented: true });
  await pressZoomKey("0");
  await waitFor("⌘0 goes back to Fit", () => js<boolean>(`document.querySelector('[data-zoom-preset="fit"]')?.getAttribute("aria-pressed") === "true"`));
  await holdMod(true);
  await waitFor("holding ⌘ alone is the hand", () => js<boolean>(`!!document.querySelector("[data-hand-held]")`));
  const l2 = await level();
  await pressZoomKey("=", false, true);
  await waitFor("…and ⌘= while it's held zooms", async () => (await level()) !== l2);
  check("…giving the tool back", await js<boolean>(`!document.querySelector("[data-hand-held]")`));
  await holdMod(false);
  await pressZoomKey("0");
  await closeFit(run);

  // A web page: the page is the app, the browser's zoom is its own.
  run = await openFit(byName("fit.html"));
  await pressZoomKey("=");
  equal("a web page leaves ⌘= to the browser", (await browserZoom()).prevented, false);
  await closeFit(run);
  await setViewport(1400, 1000);
}

// ---------------------------------------------------------------- the theme switch

/** What the tab shows now: the button's choice, data-theme, the ground, a keyword's colour, the PDF backdrop, a diagram's node fill. */
const themeNow = () =>
  js<{ choice: string; label: string; attr: string | null; bg: string; keyword: string; backdrop: string; saved: string | null; node: string; dock: string; dockInk: string }>(`(() => {
    const b = document.querySelector("[data-theme-toggle]");
    let saved = null;
    try { saved = localStorage.getItem("roast-theme"); } catch {}
    const node = document.querySelector(".doc-figure-diagram svg .node rect, .doc-figure-diagram svg .node path, .doc-figure-diagram svg .node polygon");
    return {
      choice: b?.dataset.themeChoice ?? "",
      label: b?.getAttribute("aria-label") ?? "",
      attr: document.documentElement.getAttribute("data-theme"),
      bg: getComputedStyle(document.body).backgroundColor,
      keyword: getComputedStyle(document.querySelector("article.doc .doc-code pre .hljs-keyword")).color,
      backdrop: getComputedStyle(document.documentElement).getPropertyValue("--pdf-backdrop").trim(),
      saved,
      node: node ? getComputedStyle(node).fill : "",
      dock: getComputedStyle(document.querySelector("[data-tool-dock]")).backgroundColor,
      dockInk: getComputedStyle(document.querySelector("[data-dock-comment]")).color,
    };
  })()`);

const ATOM = {
  light: { bg: "rgb(250, 250, 250)", keyword: "rgb(166, 38, 164)", backdrop: "#e5e5e6", node: "rgb(234, 240, 253)", dock: "rgba(255, 255, 255, 0.95)", dockInk: "rgb(79, 82, 93)" },
  dark: { bg: "rgb(40, 44, 52)", keyword: "rgb(198, 120, 221)", backdrop: "#1e2127", node: "rgb(44, 58, 77)", dock: "rgba(33, 37, 43, 0.96)", dockInk: "rgb(215, 218, 224)" },
};

async function systemScheme(value: "light" | "dark"): Promise<void> {
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
  await sleep(200);
}

/**
 * The dock's theme button: System → Light → Dark → System, Atom One's
 * colours on the page, in the code and in a diagram as it goes, kept over a
 * reload and applied before the app runs (no flash).
 */
async function themeSwitch(): Promise<void> {
  step("18. The theme button: System → Light → Dark, Atom One Light and Dark everywhere, kept over a reload with no flash");
  const file = "theme.md";
  fs.writeFileSync(
    path.join(workDir, file),
    `# Theme Notes\n\nThe lantern crew's colours.\n\n\`\`\`ts\nexport const lanterns = 120; // one row\n\`\`\`\n\n\`\`\`mermaid\nflowchart LR\n  Depot --> Canal\n\`\`\`\n`,
  );
  const run = await startRoast([], file);
  await setViewport(1440, 900);
  await systemScheme("light");
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitFor("the theme doc", () => js<boolean>(`!!document.querySelector("article.doc .hljs-keyword") && !!document.querySelector("[data-theme-toggle]")`));
  await js(`localStorage.removeItem("roast-theme")`);
  await cdp.send("Page.reload", {});
  await waitFor("the theme doc again", () => js<boolean>(`!!document.querySelector("article.doc .hljs-keyword") && !!document.querySelector(".doc-figure-diagram svg")`));

  let now = await themeNow();
  equal("System: the button says so, no data-theme", [now.choice, now.label, now.attr, now.saved], ["system", "Theme: System", null, null]);
  equal("System, light: Atom One Light", [now.bg, now.keyword, now.backdrop], [ATOM.light.bg, ATOM.light.keyword, ATOM.light.backdrop]);
  equal("…the dock light too", [now.dock, now.dockInk], [ATOM.light.dock, ATOM.light.dockInk]);
  await waitFor("the diagram in Atom One Light", async () => (await themeNow()).node === ATOM.light.node).catch(() => null);
  equal("…its diagram too", (await themeNow()).node, ATOM.light.node);
  await systemScheme("dark");
  now = await themeNow();
  equal("System follows the system: Atom One Dark", [now.bg, now.keyword, now.backdrop], [ATOM.dark.bg, ATOM.dark.keyword, ATOM.dark.backdrop]);
  equal("…the dock dark", [now.dock, now.dockInk], [ATOM.dark.dock, ATOM.dark.dockInk]);
  await waitFor("the diagram follows", async () => (await themeNow()).node === ATOM.dark.node).catch(() => null);
  equal("…its diagram draws again in the dark", (await themeNow()).node, ATOM.dark.node);
  await shot("theme-system-dark");

  // Light, with the system still dark.
  await clickSel("[data-theme-toggle]");
  await waitFor("Light", async () => (await themeNow()).choice === "light");
  now = await themeNow();
  equal("Light: data-theme, kept", [now.label, now.attr, now.saved], ["Theme: Light", "light", "light"]);
  equal("Light over a dark system: Atom One Light", [now.bg, now.keyword, now.backdrop], [ATOM.light.bg, ATOM.light.keyword, ATOM.light.backdrop]);
  // The dock's buttons ease their colour (150 ms).
  await waitFor("the dock light", async () => (await themeNow()).dockInk === ATOM.light.dockInk, 2000).catch(() => null);
  now = await themeNow();
  equal("…the dock follows: light", [now.dock, now.dockInk], [ATOM.light.dock, ATOM.light.dockInk]);
  await waitFor("the diagram in light", async () => (await themeNow()).node === ATOM.light.node).catch(() => null);
  equal("…the diagram follows the switch", (await themeNow()).node, ATOM.light.node);
  await shot("theme-light");

  // Dark, with the system light.
  await systemScheme("light");
  await clickSel("[data-theme-toggle]");
  await waitFor("Dark", async () => (await themeNow()).choice === "dark");
  now = await themeNow();
  equal("Dark: data-theme, kept", [now.label, now.attr, now.saved], ["Theme: Dark", "dark", "dark"]);
  equal("Dark over a light system: Atom One Dark", [now.bg, now.keyword, now.backdrop], [ATOM.dark.bg, ATOM.dark.keyword, ATOM.dark.backdrop]);
  await waitFor("the dock dark", async () => (await themeNow()).dockInk === ATOM.dark.dockInk, 2000).catch(() => null);
  now = await themeNow();
  equal("…the dock follows: dark", [now.dock, now.dockInk], [ATOM.dark.dock, ATOM.dark.dockInk]);
  await waitFor("the diagram in dark", async () => (await themeNow()).node === ATOM.dark.node).catch(() => null);
  equal("…the diagram follows the switch", (await themeNow()).node, ATOM.dark.node);
  await shot("theme-dark");

  // A reload: the choice is on <html> before the app's script runs (no light flash).
  const { identifier } = await cdp.send<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", {
    source: `document.addEventListener("readystatechange", () => { if (document.readyState === "interactive" && !window.__roastFirst) window.__roastFirst = { theme: document.documentElement.getAttribute("data-theme"), app: !!document.getElementById("root")?.firstChild }; });`,
  });
  await cdp.send("Page.reload", {});
  await waitFor("the doc after the reload", () => js<boolean>(`!!document.querySelector("[data-theme-toggle]") && !!document.querySelector("article.doc .hljs-keyword")`));
  equal("before the app ran, <html> was already dark", await js<unknown>(`window.__roastFirst`), { theme: "dark", app: false });
  now = await themeNow();
  equal("kept over a reload", [now.choice, now.attr, now.bg], ["dark", "dark", ATOM.dark.bg]);
  await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });

  // Back to System: nothing kept, the system's light again.
  await clickSel("[data-theme-toggle]");
  await waitFor("System", async () => (await themeNow()).choice === "system");
  now = await themeNow();
  equal("System again: no data-theme, nothing kept", [now.label, now.attr, now.saved, now.bg], ["Theme: System", null, null, ATOM.light.bg]);

  await cdp.send("Emulation.setEmulatedMedia", { features: [] });
  await setViewport(1400, 1000);
  await stop(run.child);
}

// ---------------------------------------------------------------- live reload and kept scroll

/** A long markdown doc: `top` before sixty sections; section 31 says `words`. */
const LIVE_MD = (top: string, words: string) =>
  `# Live doc\n\n${top}${Array.from({ length: 60 }, (_, i) => `## Section ${i + 1}\n\nParagraph ${i + 1} about the lanterns${i + 1 === 31 ? `, ${words}` : ""}.\n`).join("\n")}`;
/** `n` paragraphs to put on top of LIVE_MD: two lines each. */
const INSERTED = (n: number) => Array.from({ length: n }, (_, i) => `Inserted paragraph ${i + 1}.\n\n`).join("");
/** A long code file: `top` lines, then 150 numbered lines; line 120 says `words`. */
const LIVE_TS = (top: string[], words: string) =>
  [...top, ...Array.from({ length: 150 }, (_, i) => `export const line${i + 1} = ${i + 1};${i + 1 === 120 ? ` // ${words}` : ""}`)].join("\n") + "\n";
const LIVE_HTML = (words: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Live page</title><link rel="stylesheet" href="live.css"></head>
<body>
${Array.from({ length: 80 }, (_, i) => `<p id="p${i + 1}">Line ${i + 1} of the page${i + 1 === 50 ? `, ${words}` : ""}.</p>`).join("\n")}
</body>
</html>
`;
const LIVE_CSS = (rgb: string) => `p { color: rgb(${rgb}); margin: 12px 24px; font: 18px/1.6 system-ui, sans-serif; }\n`;
const LIVE_PDF = (draft: string) => [1, 2, 3, 4].map((n) => pdfText(72, 700, 22, `Page ${n}, ${draft}`));

/** Where the element `expr` finds is, from the stage's top (CSS pixels). */
const stageTopOf = (expr: string) =>
  js<number | null>(`(() => { const el = ${expr}; const s = document.querySelector("[data-stage]"); if (!el || !s) return null; return Math.round(el.getBoundingClientRect().top - s.getBoundingClientRect().top); })()`);
/** Scrolls the stage so the element `expr` finds is `y` pixels below its top. */
const putAt = (expr: string, y: number) =>
  js(`(() => { const el = ${expr}; const s = document.querySelector("[data-stage]"); s.scrollBy(0, el.getBoundingClientRect().top - s.getBoundingClientRect().top - ${y}); })()`);
const within = (a: number | null, b: number | null, by = 4) => a !== null && b !== null && Math.abs(a - b) <= by;

/**
 * Live reload: the agent edits what's under review while `roast` waits (say
 * the user asked for a change in chat) and the open tab shows it in place, no
 * reload, for each kind; and after a Submit, on the next `roast`. The scroll
 * stays on the same content, also over a reload of the tab. A comment being
 * typed survives an update.
 */
async function liveReload(): Promise<void> {
  step("17. Live reload: edits while roast waits show in place, each kind; the scroll stays on the same content");
  const origin = () => js<number>(`performance.timeOrigin`);
  if (!(await js<string>(`location.href`)).startsWith(`http://127.0.0.1:${reviewPort}/`)) await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });

  // ---- markdown
  const md = "live.md";
  reviewFile = md;
  fs.writeFileSync(path.join(workDir, md), LIVE_MD("", "first words"));
  let run = await startRoast([], md);
  await waitText("the long doc", "Paragraph 60 about the lanterns");
  const h2 = (n: number) => `[...document.querySelectorAll("article.doc h2")].find((h) => h.textContent.trim() === "Section ${n}")`;
  const mdHas = (w: string) => js<boolean>(`!!document.querySelector("article.doc")?.textContent.includes(${JSON.stringify(w)})`);
  // A comment half typed, then the doc scrolled so Section 30 sits 120px down.
  await selectPassage("Paragraph 33 about the lanterns");
  await clickButton("Comment");
  await type("Half typed");
  await putAt(h2(30), 120);
  await sleep(300);
  const mdBefore = await stageTopOf(h2(30));
  const page = await origin();
  fs.writeFileSync(path.join(workDir, md), LIVE_MD(INSERTED(8), "second words"));
  await waitFor("markdown: the edit shows", () => mdHas("second words")).catch(() => null);
  check("markdown: the edit shows in place", await mdHas("second words"));
  equal("markdown: no page reload", await origin(), page);
  const mdAfter = await stageTopOf(h2(30));
  check("markdown: Section 30 stays where it was", within(mdAfter, mdBefore), { before: mdBefore, after: mdAfter });
  equal("markdown: the comment being typed is still there", await js<string | null>(`document.querySelector("[data-comment-popover] textarea")?.value ?? null`), "Half typed");
  await clickButton("Add draft");
  await waitFor("the half-typed comment stored", async () => storedOf(md).threads.length === 1 && (await queuedCount()) === 0).catch(() => null);
  // Two title lines, sixteen inserted, then four a section: paragraph 33 is on line 2 + 16 + 32 * 4 + 3.
  equal("markdown: its line is the new version's", storedOf(md).threads[0]?.anchor?.startLine, 149);
  await putAt(h2(30), 120);
  await sleep(400);
  await cdp.send("Page.reload", {});
  await waitText("the doc after a reload", "Paragraph 60 about the lanterns");
  await sleep(500);
  const mdReloaded = await stageTopOf(h2(30));
  check("markdown: a reload of the tab keeps Section 30 where it was", within(mdReloaded, 120), mdReloaded);
  // After Submit the agent edits, then runs roast again: the same tab shows the new version.
  const reloaded = await origin();
  await clickButton("Submit");
  await ended(run, "Submit of the live doc");
  fs.writeFileSync(path.join(workDir, md), LIVE_MD(INSERTED(12), "third words"));
  run = await startRoast([], md);
  await waitFor("markdown: the next round's version", () => mdHas("third words")).catch(() => null);
  check("markdown: the next round shows the agent's edit", await mdHas("third words"));
  equal("markdown: still no page reload", await origin(), reloaded);
  const mdNext = await stageTopOf(h2(30));
  check("markdown: …and Section 30 still where it was", within(mdNext, 120), mdNext);
  await stop(run.child);
  await ended(run, "SIGTERM");

  // ---- code and plain text
  const ts = "live.ts";
  reviewFile = ts;
  fs.writeFileSync(path.join(workDir, ts), LIVE_TS([], "first words"));
  run = await startRoast([], ts);
  const row = (needle: string) => `[...document.querySelectorAll(".code-view [data-row]")].find((r) => r.textContent.includes(${JSON.stringify(needle)}))`;
  const hasRow = (needle: string) => js<boolean>(`!!${row(needle)}`);
  await waitFor("the code file", () => hasRow("line150 = 150"));
  await putAt(row("line80 = 80;"), 200);
  await sleep(400);
  const codeBefore = await stageTopOf(row("line80 = 80;"));
  fs.writeFileSync(path.join(workDir, ts), LIVE_TS(["// six", "// new", "// lines", "// on", "// the", "// top"], "second words"));
  await waitFor("code: the edit shows", () => hasRow("second words")).catch(() => null);
  check("code: the edit shows in place", await hasRow("second words"));
  equal("code: no page reload", await origin(), reloaded);
  const codeAfter = await stageTopOf(row("line80 = 80;"));
  check("code: line 80 stays where it was", within(codeAfter, codeBefore), { before: codeBefore, after: codeAfter });
  await stop(run.child);
  await ended(run, "SIGTERM");

  const txt = "live.txt";
  reviewFile = txt;
  fs.writeFileSync(path.join(workDir, txt), "first line\nsecond line\n");
  run = await startRoast([], txt);
  await waitFor("the text file", () => hasRow("second line"));
  fs.writeFileSync(path.join(workDir, txt), "first line\nsecond line, edited\n");
  await waitFor("text: the edit shows", () => hasRow("second line, edited")).catch(() => null);
  check("text: the edit shows in place", await hasRow("second line, edited"));
  await stop(run.child);
  await ended(run, "SIGTERM");

  // ---- HTML: rendered (its stylesheet too) and source
  const html = "live.html";
  reviewFile = html;
  fs.writeFileSync(path.join(workDir, html), LIVE_HTML("first words"));
  fs.writeFileSync(path.join(workDir, "live.css"), LIVE_CSS("1, 2, 3"));
  run = await startRoast([], html);
  const frameWords = (w: string) => frameJs<boolean>(`document.body.textContent.includes(${JSON.stringify(w)})`).catch(() => false);
  const frameY = () => frameJs<number>(`Math.round(scrollY)`).catch(() => null);
  await waitFor("the page in its frame", async () => (await framePath()) === "/live.html");
  await waitFor("its text", () => frameWords("Line 80 of the page"));
  await frameJs(`scrollTo(0, 900)`);
  await sleep(400);
  fs.writeFileSync(path.join(workDir, html), LIVE_HTML("second words"));
  await waitFor("html: the edit shows", () => frameWords("second words")).catch(() => null);
  check("html: the edit shows in the rendered page", await frameWords("second words"));
  equal("html: no page reload of the tab", await origin(), reloaded);
  await waitFor("html: the scroll back", async () => within(await frameY(), 900, 2), 3000).catch(() => null);
  const y1 = await frameY();
  check("html: the page keeps its scroll", within(y1, 900, 2), y1);
  await cdp.send("Page.reload", {});
  await waitFor("html: the page after a reload of the tab", () => frameWords("second words"));
  await waitFor("html: its scroll back", async () => within(await frameY(), 900, 2), 4000).catch(() => null);
  const y2 = await frameY();
  check("html: a reload of the tab keeps the page's scroll", within(y2, 900, 2), y2);
  const tabAfterReload = await origin();
  const colour = () => frameJs<string>(`getComputedStyle(document.getElementById("p1")).color`).catch(() => "");
  equal("html: the stylesheet's colour", await colour(), "rgb(1, 2, 3)");
  fs.writeFileSync(path.join(workDir, "live.css"), LIVE_CSS("4, 5, 6"));
  await waitFor("html: the stylesheet's edit shows", async () => (await colour()) === "rgb(4, 5, 6)").catch(() => null);
  equal("html: an edit to its stylesheet shows", await colour(), "rgb(4, 5, 6)");
  equal("html: still the same tab", await origin(), tabAfterReload);
  // A comment being typed on the page holds the reload until it's sent or dropped.
  await frameJs(`scrollTo(0, 0)`);
  await selectInFrame("Line 3 of the page");
  await clickButton("Comment");
  await type("Half typed on the page");
  fs.writeFileSync(path.join(workDir, html), LIVE_HTML("third words"));
  await sleep(1500);
  equal("html: the comment being typed is still there", await js<string | null>(`document.querySelector("[data-comment-popover] textarea")?.value ?? null`), "Half typed on the page");
  await clickButton("Add draft");
  await waitFor("html: the held edit shows once the comment is sent", () => frameWords("third words")).catch(() => null);
  check("html: the held edit shows once the comment is sent", await frameWords("third words"));
  await clickLabelled("Source", '[data-html-view] [data-view="source"]');
  await waitFor("html: the source", () => hasRow("third words")).catch(() => null);
  fs.writeFileSync(path.join(workDir, html), LIVE_HTML("fourth words"));
  await waitFor("html source: the edit shows", () => hasRow("fourth words")).catch(() => null);
  check("html source: the edit shows in place", await hasRow("fourth words"));
  await clickLabelled("Rendered", '[data-html-view] [data-view="rendered"]');
  await waitFor("html: rendered again", () => frameWords("fourth words")).catch(() => null);
  check("html: rendered again, the latest version", await frameWords("fourth words"));
  await stop(run.child);
  await ended(run, "SIGTERM");

  // ---- PDF
  const pdf = "live.pdf";
  reviewFile = pdf;
  fs.writeFileSync(path.join(workDir, pdf), makePdf(LIVE_PDF("first draft")));
  run = await startRoast([], pdf);
  const pdfHas = (w: string) => js<boolean>(`[...document.querySelectorAll(".roast-page .textLayer[data-ready]")].some((l) => l.textContent.includes(${JSON.stringify(w)}))`);
  await waitFor("the PDF's text", () => pdfHas("Page 1, first draft"), 20000);
  const page3 = `document.querySelector('[data-page="3"]')`;
  await putAt(page3, 60);
  await sleep(400);
  const pdfBefore = await stageTopOf(page3);
  const pdfTab = await origin();
  fs.writeFileSync(path.join(workDir, pdf), makePdf(LIVE_PDF("second draft")));
  await waitFor("pdf: the edit shows", () => pdfHas("Page 3, second draft"), 20000).catch(() => null);
  check("pdf: the new version shows in place", await pdfHas("Page 3, second draft"));
  equal("pdf: no page reload", await origin(), pdfTab);
  const pdfAfter = await stageTopOf(page3);
  check("pdf: page 3 stays where it was", within(pdfAfter, pdfBefore), { before: pdfBefore, after: pdfAfter });
  // Zoomed in, then the tab reloaded: the same zoom, the same page at the top.
  const pdfZoom = () => js<string>(`document.querySelector("[data-zoom]")?.dataset.zoom ?? ""`);
  await pressKey("+", "Equal");
  await sleep(500);
  await putAt(page3, 60);
  await sleep(400);
  const zoomBefore = await pdfZoom();
  await cdp.send("Page.reload", {});
  await waitFor("pdf: the pages after a reload", () => pdfHas("Page 3, second draft"), 20000);
  await sleep(800);
  equal("pdf: a reload of the tab keeps the zoom", await pdfZoom(), zoomBefore);
  const pdfReloaded = await stageTopOf(page3);
  check("pdf: …and page 3 where it was", within(pdfReloaded, 60), pdfReloaded);
  await stop(run.child);
  await ended(run, "SIGTERM");

  // ---- image
  const png = "live.png";
  reviewFile = png;
  fs.writeFileSync(path.join(workDir, png), makePng(40, 30, () => [200, 20, 20]));
  run = await startRoast([], png);
  const imgSrc = () => js<string>(`document.querySelector("[data-image-view] img[data-render]")?.src ?? ""`);
  const imgView = () => js<string>(`document.querySelector('[data-image-view] [data-page="1"]')?.style.cssText ?? ""`);
  await waitFor("the image", async () => (await imgSrc()) !== "");
  await pressKey("+", "Equal");
  await pressKey("+", "Equal");
  await sleep(700);
  const viewBefore = await imgView();
  const imgTab = await origin();
  const srcBefore = await imgSrc();
  fs.writeFileSync(path.join(workDir, png), makePng(40, 30, () => [20, 20, 200]));
  await waitFor("image: the new picture", async () => (await imgSrc()) !== srcBefore).catch(() => null);
  check("image: the new picture loads in place", (await imgSrc()) !== srcBefore);
  equal("image: no page reload", await origin(), imgTab);
  await sleep(400);
  equal("image: the zoom and pan stay", await imgView(), viewBefore);
  await cdp.send("Page.reload", {});
  await waitFor("image: the picture after a reload", async () => (await imgSrc()) !== "");
  await sleep(500);
  equal("image: a reload of the tab keeps the zoom and pan", await imgView(), viewBefore);
  await stop(run.child);
  await ended(run, "SIGTERM");

  // ---- roast diff: the working tree
  const repo = tempDir("roast-e2e-live-repo-");
  fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1;\n");
  gitIn(repo, "init", "-q", "-b", "main");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "initial");
  fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1; // change one\n");
  const home = workDir;
  workDir = repo;
  reviewFile = "diff/main~uncommitted";
  run = await startRoast(["--uncommitted"], "diff");
  const diffHas = (w: string) => js<boolean>(`[...document.querySelectorAll("section[data-diff-path]")].some((s) => s.textContent.includes(${JSON.stringify(w)}))`);
  await waitFor("the diff", () => diffHas("change one"));
  const diffTab = await origin();
  fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1; // change two\n");
  fs.writeFileSync(path.join(repo, "b.ts"), "export const b = 2;\n");
  await waitFor("diff: the edit shows", async () => (await diffHas("change two")) && (await diffHas("export const b"))).catch(() => null);
  check("diff: an edit to a changed file shows", await diffHas("change two"));
  check("diff: a new file shows", await diffHas("export const b"));
  equal("diff: no page reload", await origin(), diffTab);
  await stop(run.child);
  await ended(run, "SIGTERM");
  workDir = home;

  // ---- roast url: nothing watched (an app reloads itself); the next roast shows the app as it is now, scroll kept
  const appPort = await freePort();
  let words = "app first words";
  const sockets = new Set<net.Socket>();
  const app = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><body>${Array.from({ length: 80 }, (_, i) => `<p style="margin:16px">App line ${i + 1}${i === 40 ? `, ${words}` : ""}</p>`).join("")}</body></html>`);
  });
  app.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((r) => app.listen(appPort, "127.0.0.1", () => r()));
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        app.close(() => r());
      }),
  );
  run = await startRoast([`http://127.0.0.1:${appPort}/`], "url");
  await waitFor("the app in its frame", () => frameWords("app first words"));
  const urlTab = await origin();
  await frameJs(`scrollTo(0, 700)`);
  await sleep(400);
  await stop(run.child);
  await ended(run, "SIGTERM");
  words = "app second words";
  run = await startRoast([`http://127.0.0.1:${appPort}/`], "url");
  await waitFor("url: the next roast shows the app as it is", () => frameWords("app second words")).catch(() => null);
  check("url: the next roast shows the app as it is", await frameWords("app second words"));
  equal("url: no page reload", await origin(), urlTab);
  await waitFor("url: the scroll back", async () => within(await frameY(), 700, 2), 3000).catch(() => null);
  const appY = await frameY();
  check("url: the app keeps its scroll", within(appY, 700, 2), appY);
  await stop(run.child);
  await ended(run, "SIGTERM");
  reviewFile = "doc.md";
}

let exitCode = 0;
try {
  await main();
} catch (err) {
  failures.push(`aborted: ${(err as Error).message}`);
  process.stdout.write(`\n  ABORT ${(err as Error).stack ?? err}\n`);
  try {
    process.stdout.write(`  dock: ${JSON.stringify(await js<string>(`document.querySelector("[data-tool-dock]")?.innerText`))}\n`);
    await shot("abort");
  } catch {
    // no page
  }
} finally {
  await cleanUp();
}
if (failures.length) {
  process.stdout.write(`\n${failures.length} failed:\n${failures.map((f) => `  - ${f}`).join("\n")}\n`);
  exitCode = 1;
} else process.stdout.write("\nAll e2e checks passed.\n");
process.exit(exitCode);
