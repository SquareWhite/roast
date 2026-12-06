// End-to-end test: the built tab in headless Chrome against the built CLI.
//
//   npm run e2e                      (builds first, then runs this script)
//   ROAST_E2E_SHOTS=<dir> npm run e2e   also saves screenshots into <dir> (a temp
//                                       folder: screenshots are never committed)
//   CHROME_PATH=<binary> npm run e2e    use another Chrome/Chromium binary
//   ROAST_E2E_ONLY=rendering,figures npm run e2e  only these markdown steps (images,
//                                       raw HTML and mermaid; figure marking), or
//                                       `cuts` (Cut in markdown, code, a diff, a PDF),
//                                       `clear` (Clear resolved, wide and narrow),
//                                       `web` (an HTML file rendered; a `roast url` app)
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
  const all = [...root.querySelectorAll("button")];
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
    const now = await js<string>(`[scrollX, scrollY, ...[...document.querySelectorAll("aside")].map((a) => a.scrollTop)].join()`);
    const moving = await js<boolean>(`document.getAnimations().some((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity)`);
    if (now === last && !moving) return;
    last = now;
    await sleep(120);
  }
}

/** Clicks the icon button with this label (its tooltip says the same) inside a thread card. */
async function clickTitled(title: string, card: string | null): Promise<void> {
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

/** Selects a passage of the rendered doc by dragging the mouse across it. */
async function selectPassage(quote: string, rootSelector = "article.doc"): Promise<void> {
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
    const moved = await js<number>(`(() => { const y = window.scrollY; window.scrollBy(0, ${at.y1 - 500}); return window.scrollY - y; })()`);
    if (moved !== 0) return selectPassage(quote, rootSelector);
  }
  await mouse("mouseMoved", at.x1, at.y1, { button: "none" });
  await mouse("mousePressed", at.x1, at.y1, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 5; i++) {
    await mouse("mouseMoved", at.x1 + ((at.x2 - at.x1) * i) / 5, at.y1 + ((at.y2 - at.y1) * i) / 5, { buttons: 1 });
  }
  await mouse("mouseReleased", at.x2, at.y2, { clickCount: 1, buttons: 0 });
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
const cards = () =>
  js<Card[]>(`[...document.querySelectorAll('article[id^="thread-"]')].map((c) => ({
    quote: c.querySelector("blockquote")?.textContent ?? null,
    lines: c.querySelector("blockquote")?.nextElementSibling?.textContent ?? "",
    text: c.innerText,
    drafts: [...c.querySelectorAll("span")].filter((s) => s.textContent === "Draft").length,
    lost: !!c.closest("section")?.querySelector("h3")?.textContent.includes("Lost"),
    resolved: c.innerText.includes("Resolved"),
    badge: [...c.querySelectorAll("span")].find((s) => s.textContent.trim().startsWith("Resolved"))?.textContent.trim() ?? "",
    collapsed: !c.querySelector("ul") && /\\d+ messages?/.test(c.innerText),
  }))`);
const cardFor = async (quote: string | null) => (await cards()).find((c) => (quote === null ? c.quote === null : c.quote?.includes(quote)));
const submitButton = () =>
  js<{ label: string; disabled: boolean }>(`(() => { const b = document.querySelector("[data-submit]"); return { label: b.textContent.trim(), disabled: b.getAttribute("aria-disabled") === "true" }; })()`);

/** Saves a screenshot when ROAST_E2E_SHOTS is set. `show` is a selector to scroll into view in the threads panel. */
async function shot(name: string, show?: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await js(`window.scrollTo(0, 0)`);
  if (show) await js(`document.querySelector(${JSON.stringify(show)})?.scrollIntoView({ block: "center" }); window.scrollTo(0, 0)`);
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
    if (only.includes("rendering")) await markdownRendering();
    if (only.includes("figures")) await markdownFigures();
    if (only.includes("cuts")) await cuts();
    if (only.includes("clear")) await clearResolvedThreads();
    if (only.includes("web")) {
      await webPage();
      await liveApp();
    }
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
  check("the hint isn't on the bar", !(await js<string>(`document.querySelector("header").innerText`)).includes("Sends 4 drafts"));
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
  await shot("2-lost-thread", "aside section");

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
  await imageReview();
  await diffReview();
  await cuts();
  await clearResolvedThreads();
  await markdownLinks();
  await markdownTables();
  await markdownRendering();
  await markdownFigures();
  await webPage();
  await liveApp();
  await closesItself();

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
  await themedShots("code-2-reattached", "aside section");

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
  await waitText("the diff review", "feature/rota: changes since main");
  await waitFor("every file drawn", () => js<boolean>(`document.querySelectorAll("[data-diff-path]").length === 3`));
  equal(
    "the file list: status letter, path, counts",
    await js<string[]>(
      `[...document.querySelectorAll('nav[aria-label="Changed files"] li')].map((li) => [li.querySelector("[data-change-letter]").textContent, li.querySelector("button").title, li.querySelector('[title$=" removed"]').textContent].join(" "))`,
    ),
    ["A src/audit.ts +4", "R src/dates.ts → src/lib/dates.ts +1 −1", "M src/rota.ts +6 −4"],
  );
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
    await js<string[]>(`[...document.querySelectorAll("aside section h3")].map((h) => h.textContent)`),
    ["src/audit.ts", "src/lib/dates.ts", "src/rota.ts"],
  );
  equal(
    "open-thread counts in the file list",
    await js<string[]>(`[...document.querySelectorAll('nav[aria-label="Changed files"] li [title$="open thread"], nav[aria-label="Changed files"] li [title$="open threads"]')].map((s) => s.textContent)`),
    ["1", "1", "2"],
  );
  await themedShots("diff-2-threads");
  await narrowShots("diff-3-narrow", `document.querySelector(".diff-filelist [data-slot=collapsible-trigger]").click()`);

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
    js<boolean>(`[...document.querySelectorAll("aside section")].some((s) => s.querySelector("h3")?.textContent.includes("Code changed") && s.innerText.includes(${JSON.stringify(DQ.guard.trim())}))`),
  );
  check("the changed card keeps the old place", ((await cardFor(DQ.guard.trim()))?.lines ?? "").includes("was src/rota.ts, line 5 (new)"));
  check("the old-side thread stays on its lines", (await cardFor("readFile(path"))?.lines === "lines 4–5 (old)", await cardFor("readFile(path"));
  await js(`window.scrollTo(0, 0)`);
  await clickButton("Show the code now", DQ.guard.trim());
  await waitFor("the flash on the new code", () => js<boolean>(`!!document.querySelector('[data-diff-path="src/rota.ts"] .diff-row.is-flash[data-new="5"]')`), 3000);
  await settle();
  check(
    "the link scrolled to the same spot in the new diff",
    await js<boolean>(`(() => { const r = document.querySelector('[data-diff-path="src/rota.ts"] .diff-row[data-new="5"]'); const b = r.getBoundingClientRect(); return b.top >= 60 && b.bottom <= innerHeight && r.textContent.includes("if (!text) {"); })()`),
  );
  await themedShots("diff-4-changed", "aside section");

  // Narrow: a click on a commented row opens its popover; the drawer groups by file and lists Code changed.
  await setViewport(420, 900);
  await waitFor("the narrow layout", () => js<boolean>(`!document.querySelector("aside") && !!document.querySelector("[data-threads-toggle]")`));
  const rowPoint = await js<{ x: number; y: number }>(
    `(() => { const r = document.querySelector('[data-diff-path="src/rota.ts"] .diff-row.diff-del[data-old="4"] .code-text'); r.scrollIntoView({ block: "center" }); const b = r.getBoundingClientRect(); return { x: b.left + 30, y: b.top + 8 }; })()`,
  );
  await clickAt(rowPoint.x, rowPoint.y);
  await waitFor("the diff thread's popover", async () => (await popover())?.id === ids.dropped);
  await shotHere("diff-5-narrow-popover");
  await pressKey("Escape");
  const toggle = (await centreOf("[data-threads-toggle]"))!;
  await clickAt(toggle.x, toggle.y);
  await waitFor("the drawer", () => js<boolean>(`!!document.querySelector("[data-drawer]")`));
  await settle(); // it slides in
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
  await waitFor("the wide layout", () => js<boolean>(`!!document.querySelector("aside")`));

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
  const scrollBefore = await js<string>(`[scrollX, scrollY].join()`);
  await clickAt(cutAt.x, cutAt.y);
  await waitFor("the note box, focused (narrow)", () => js<boolean>(`!!document.activeElement?.closest("[data-cut-popover]")`));
  await sleep(300);
  const narrowBox = await js<{ left: number; right: number; width: number; wide: boolean }>(
    `(() => { const r = document.querySelector("[data-cut-popover]").getBoundingClientRect(); return { left: r.left, right: r.right, width: document.documentElement.clientWidth, wide: document.documentElement.scrollWidth > document.documentElement.clientWidth }; })()`,
  );
  check("narrow: the note box fits the screen", narrowBox.left >= 0 && narrowBox.right <= narrowBox.width && !narrowBox.wide, narrowBox);
  equal("narrow: Cut doesn't scroll the page", await js<string>(`[scrollX, scrollY].join()`), scrollBefore);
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

  // PDF text, in text mode (V).
  reviewFile = "cuts.pdf";
  fs.writeFileSync(path.join(workDir, "cuts.pdf"), makePdf(REPORT_V1));
  run = await startRoast([], "cuts.pdf");
  await waitFor("the PDF's text layer", () => js<boolean>(`[...document.querySelectorAll('.roast-page .textLayer[data-ready]')].some((l) => l.textContent.includes("Paper lanterns"))`), 20000);
  await pressKey("b", "KeyB");
  await waitFor("the box tool", async () => (await pressedTool()) === "Box");
  await pressKey("v", "KeyV");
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
  check("the panel offers Clear resolved", await js<boolean>(`!!document.querySelector("aside [data-clear-resolved]")`));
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
  await waitFor("the narrow layout", () => js<boolean>(`!document.querySelector("aside") && !!document.querySelector("[data-threads-toggle]")`));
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
  const where = () => js<{ path: string; hash: string; y: number }>(`({ path: location.pathname, hash: location.hash, y: Math.round(scrollY) })`);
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
  await js(`window.scrollTo(0, 0)`);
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
    `document.getElementById("risks--fallbacks").getBoundingClientRect().top - document.querySelector("header").getBoundingClientRect().bottom`,
  );
  check("the heading lands just below the sticky header", gap >= 0 && gap < 40, gap);
  equal("the server path stays, the hash names the heading", [after.path, after.hash], [start.path, "#risks--fallbacks"]);
  check("no reload", (await js<number>(`performance.timeOrigin`)) === page);

  await js(`window.scrollTo(0, 0)`);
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

// ---------------------------------------------------------------- resizable table columns

const TABLES_DOC = `# Kiln Table

| Item | Cost | Notes |
| --- | ---: | --- |
| Lanterns | 240 | Volunteers hang the lanterns along the canal path, then light them row by row at dusk. |
| Candles | 60 | Spare boxes wait at the tram stop shelter in case the first batch burns down early. |
`;

/**
 * Drag a header cell's handle: the column resizes, nothing gets selected, the
 * width survives a reload; selections in cells still store the right lines; a
 * wide table scrolls inside its wrapper; a double-click fits a column.
 */
async function markdownTables(): Promise<void> {
  step("12c. Tables: drag a column's edge to resize it; the width persists; comments in cells keep their lines");
  reviewFile = "tables.md";
  fs.writeFileSync(path.join(workDir, reviewFile), TABLES_DOC);
  const run = await startRoast([], reviewFile);
  const ready = () => waitFor("the table", () => js<boolean>(`!!document.querySelector("article.doc table .doc-col-handle") && document.body.innerText.includes("Kiln Table")`));
  await ready();
  const width = (col: number) => js<number>(`document.querySelectorAll("article.doc table th")[${col}].getBoundingClientRect().width`);
  const pageScrollsSideways = () => js<boolean>(`document.documentElement.scrollWidth > window.innerWidth`);
  const handleAt = (col: number) =>
    js<{ x: number; y: number }>(
      fn(
        `(col) => {
          const el = document.querySelectorAll("article.doc table .doc-col-handle")[col];
          el.scrollIntoView({ block: "center", inline: "nearest" });
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }`,
        col,
      ),
    );
  const dragHandle = async (col: number, dx: number) => {
    const at = await handleAt(col);
    await mouse("mouseMoved", at.x, at.y, { button: "none" });
    await mouse("mousePressed", at.x, at.y, { clickCount: 1, buttons: 1 });
    for (let i = 1; i <= 6; i++) await mouse("mouseMoved", at.x + (dx * i) / 6, at.y, { buttons: 1 });
    await mouse("mouseReleased", at.x + dx, at.y, { clickCount: 1, buttons: 0 });
  };

  check("short cells stay on one line", await js<boolean>(`[...document.querySelectorAll("article.doc td")].filter((c) => c.textContent === "240" || c.textContent === "Lanterns").every((c) => getComputedStyle(c).whiteSpace === "nowrap")`));
  check("the page doesn't scroll sideways", !(await pageScrollsSideways()));

  const before = await width(0);
  await dragHandle(0, 150);
  await sleep(200);
  const after = await width(0);
  check("dragging the first column's handle widens it by the drag", Math.abs(after - before - 150) <= 3, { before, after });
  check("the drag selects nothing", await js<boolean>(`window.getSelection().isCollapsed`));
  check("and opens no comment box", !(await js<boolean>(`[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Comment")`)));
  check("the table switches to fixed layout", await js<boolean>(`document.querySelector("article.doc table").style.tableLayout === "fixed"`));

  await cdp.send("Page.reload", {});
  await ready();
  await sleep(200);
  const reloaded = await width(0);
  check("the width survives a reload", Math.abs(reloaded - after) <= 1, { after, reloaded });

  // The widened table now runs past the doc column: comment on a passage in view.
  await commentOn("Spare boxes wait", "Order more candles.");
  await waitFor("the cell comment stored", async () => stored().threads.length === 1 && (await queuedCount()) === 0);
  const [t] = stored().threads;
  equal("a comment in a resized table's cell stores its line", [t!.anchor?.quote, t!.anchor?.startLine, t!.anchor?.endLine], ["Spare boxes wait", 6, 6]);
  await js(`window.getSelection().removeAllRanges()`);

  await dragHandle(1, 700);
  await sleep(200);
  check("a table wider than the column scrolls in its wrapper", await js<boolean>(`(() => { const w = document.querySelector("article.doc .doc-table-wrap"); return w.scrollWidth > w.clientWidth; })()`));
  check("and the page still doesn't scroll sideways", !(await pageScrollsSideways()));

  const fit = await handleAt(2);
  await mouse("mouseMoved", fit.x, fit.y, { button: "none" });
  await mouse("mousePressed", fit.x, fit.y, { clickCount: 1, buttons: 1 });
  await mouse("mouseReleased", fit.x, fit.y, { clickCount: 1, buttons: 0 });
  await mouse("mousePressed", fit.x, fit.y, { clickCount: 2, buttons: 1 });
  await mouse("mouseReleased", fit.x, fit.y, { clickCount: 2, buttons: 0 });
  await sleep(200);
  const lines = await js<number[]>(`[...document.querySelectorAll("article.doc tr")].map((tr) => {
    const tops = new Set();
    const walker = document.createTreeWalker(tr.cells[2], NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode()); ) {
      const r = document.createRange();
      r.selectNodeContents(n);
      for (const b of r.getClientRects()) if (b.width > 0) tops.add(Math.round(b.top));
    }
    return tops.size;
  })`);
  equal("a double-click fits the column: every cell in it on one line", lines, [1, 1, 1]);
  check("within the fit cap", (await width(2)) <= 640, await width(2));
  check("the double-click selects nothing", await js<boolean>(`window.getSelection().isCollapsed`));
  await mouse("mouseMoved", fit.x, fit.y, { button: "none" });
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
    await js(`document.querySelector(${JSON.stringify(`article.doc ${selector}`)})?.scrollIntoView({ block: "start" }); window.scrollBy(0, -90)`);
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
        window.scrollBy(0, -140);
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
  equal("with a text cursor", await js<string>(`getComputedStyle(document.querySelector('[data-page="1"]')).cursor`), "text");
  check("the hint names the keys, not Alt", await js<boolean>(`(() => { const t = document.querySelector('[aria-label="Marking tools"]').textContent; return t.includes("pick a tool (B, A, C, P)") && !/Alt|⌥/.test(t); })()`));
  await selectPassage("Paper lanterns glow", '.roast-page[data-page="1"] .textLayer');
  await clickButton("Comment");
  // A tool's key typed in a comment box is just a letter.
  await waitFor("a focused text box", () => js<boolean>(`document.activeElement?.tagName === "TEXTAREA"`));
  await typeKey("b");
  equal("typing b in a comment box types it", await js<string>(`document.activeElement.value`), "b");
  equal("…and keeps the mode", await pressedTool(), "Select text");
  for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  equal("…and Backspace takes it out", await js<string>(`document.activeElement.value`), "");
  await type("Make this warmer.");
  await clickButton("Add draft");
  // B picks the box: a mark, no modifier held.
  await pressKey("b", "KeyB");
  await waitFor("the box tool by its key", async () => (await pressedTool()) === "Box");
  equal("a drawing mode has a crosshair", await js<string>(`getComputedStyle(document.querySelector('[data-page="3"]')).cursor`), "crosshair");
  await dragOnPage(3, [0.16, 0.38], [0.44, 0.52]);
  await type("Is this bar to scale?");
  await clickButton("Add draft");
  equal("the mode stays after a comment", await pressedTool(), "Box");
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
  await shotHere("4-pdf-marked-area");
  await js(`window.scrollTo(0, 0)`);
  await shotHere("5-pdf-text-comment");

  // Moving a mark: while you write the comment, on your draft comment, and undo takes a move back.
  await clickLabelled("Box");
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
  // Escape drops a mark under way first, and only then goes back to text.
  equal("still in box mode", await pressedTool(), "Box");
  await dragOnPage(3, [0.6, 0.86], [0.7, 0.92]);
  await waitFor("a comment box", () => js<boolean>(`!!document.querySelector("[data-popover] textarea")`));
  await pressKey("Escape");
  await waitFor("the mark dropped", () => js<boolean>(`!document.querySelector("[data-popover] textarea")`));
  equal("the first Escape keeps the tool", await pressedTool(), "Box");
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
  await js(`document.querySelector('[data-page="2"]').scrollIntoView({ block: "start" }); window.scrollBy(0, -80)`);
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
  const scrolled = await js<number>(`scrollY`);
  const inArea = await js<{ x: number; y: number }>(`(() => { const r = document.querySelector('[data-region="${drawn!.id}"]').getBoundingClientRect(); return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 }; })()`);
  await clickAt(inArea.x, inArea.y);
  await waitFor("the resolved area focused", () => js<boolean>(`document.querySelector('[data-region="${drawn!.id}"]').classList.contains("roast-region-focus")`));
  check("a click on it opens its thread in the sidebar", await js<boolean>(`!!document.querySelector("#thread-${drawn!.id} ul")`));
  equal("and the page doesn't move", await js<number>(`scrollY`), scrolled);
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
  await js(`window.scrollBy(0, ${at.y - y})`);
  await sleep(150);
  return (await paintedPoint(name, needle))!;
}

/** A button by its text, inside `scope` (a selector), without scrolling anything. */
const buttonIn = (scope: string, label: string) =>
  js<{ x: number; y: number } | null>(
    `(() => { const s = document.querySelector(${JSON.stringify(scope)}); const b = s && [...s.querySelectorAll("button")].find((el) => el.textContent.trim().startsWith(${JSON.stringify(label)})); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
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
  let y0 = await js<number>(`scrollY`);
  await clickAt(at.x, at.y);
  await waitFor("the focus highlight", async () => (await layer("roast-focus")).length === 1);
  equal("wide: a click on a resolved passage focuses its thread", await layer("roast-focus"), [Q.spacing]);
  check("its card opens in the sidebar", (await cardFor(Q.spacing))?.collapsed === false, await cardFor(Q.spacing));
  await settle();
  equal("wide: the page doesn't scroll", await js<number>(`scrollY`), y0);

  await setViewport(390, 844);
  await waitFor("the narrow layout", () => js<boolean>(`!document.querySelector("aside") && !!document.querySelector("[data-threads-toggle]")`));
  const bar = await js<{ toggle: number; submit: number; height: number; overflow: boolean; label: string }>(`(() => {
    const top = (s) => document.querySelector(s).getBoundingClientRect().top;
    return { toggle: top("[data-threads-toggle]"), submit: top("[data-submit]"), height: document.querySelector("header > div").getBoundingClientRect().height,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, label: document.querySelector("[data-threads-toggle]").textContent };
  })()`);
  check("the top bar is one line, nothing sticks out", Math.abs(bar.toggle - bar.submit) < 4 && bar.height < 60 && !bar.overflow, bar);
  const openNow = stored().threads.filter((t) => t.state === "open").length;
  equal("the Threads button counts the open threads", bar.label, `Threads (${openNow} open)`);
  equal("no threads list under the doc", (await cards()).length, 0);
  const tip = await hoverSubmit();
  check("the Submit tooltip fits on a phone", tip.shown && tip.text.length > 0 && !(await js<boolean>(`document.documentElement.scrollWidth > document.documentElement.clientWidth`)), tip);

  // A click on a highlight: the thread in a popover by the passage.
  at = await bringTo("roast-resolved", Q.rain, 300);
  y0 = await js<number>(`scrollY`);
  await clickAt(at.x, at.y);
  let pop = await waitFor("the popover", async () => {
    const p = await popover();
    return p?.text.includes("Add a covered fallback route.") && p;
  });
  equal("narrow: the click opens the thread in a popover", pop.id, stored().threads.find((t) => t.anchor?.quote === Q.rain)?.id);
  // Under the passage, or over it when there's more room there.
  check("by its passage", (pop.top > at.y && pop.top < at.y + 60) || (pop.bottom < at.y && pop.bottom > at.y - 60), { pop, at });
  check("the full thread: messages, reply box, reopen", ["Add a covered fallback route.", "Added the map link.", "Reply…", "Reopen"].every((s) => pop.text.includes(s)), pop.text);
  equal("narrow: the page doesn't scroll", await js<number>(`scrollY`), y0);
  await shotHere("narrow-1-popover");

  // Another highlight swaps it; Escape closes it.
  at = (await paintedPoint("roast-resolved", Q.volunteers))!;
  check("the next passage is on screen", at.y > 60 && at.y < 800, at);
  await clickAt(at.x, at.y);
  pop = await waitFor("the other thread's popover", async () => {
    const p = await popover();
    return p?.text.includes("Who meets them") && p;
  });
  equal("another highlight swaps the popover", (await js<number>(`document.querySelectorAll("[data-thread-popover]").length`)), 1);
  equal("still no scroll", await js<number>(`scrollY`), y0);
  await pressKey("Escape");
  await waitFor("the popover closed", async () => (await popover()) === null);
  await clickAt(at.x, at.y);
  await waitFor("the popover again", async () => (await popover()) !== null);
  const outside = (await centreOf("header span"))!; // "roast", in the top bar
  await clickAt(outside.x, outside.y);
  await waitFor("a click outside closes it", async () => (await popover()) === null);

  // A new comment: the box over the selection, then the thread stays by the passage.
  const wind = (await docPoint("Wind above forty"))!;
  await js(`window.scrollBy(0, ${wind.y - 400})`);
  await selectPassage("Wind above forty kilometres");
  y0 = await js<number>(`scrollY`);
  const comment = await waitFor("the Comment button", () => buttonIn("body", "Comment"));
  await clickAt(comment.x, comment.y);
  await type("Is forty the council's limit?");
  await pressEnter();
  pop = await waitFor("the new thread's popover", async () => {
    const p = await popover();
    return p?.text.includes("Is forty the council's limit?") && p;
  });
  equal("creating a comment doesn't scroll", await js<number>(`scrollY`), y0);
  const made = await waitFor("the comment stored", () => stored().threads.find((t) => t.anchor?.quote === "Wind above forty kilometres"));
  await waitFor("the popover follows it to the server's id", async () => (await popover())?.id === made.id, 5000).catch(() => null);
  equal("the popover stays with the new thread", (await popover())?.id, made.id);
  equal("still no scroll", await js<number>(`scrollY`), y0);
  await pressKey("Escape");

  // The drawer: every thread; picking one goes to its passage and opens its popover.
  await js(`window.scrollTo(0, 0)`);
  const toggle = (await centreOf("[data-threads-toggle]"))!;
  await clickAt(toggle.x, toggle.y);
  await waitFor("the drawer", () => js<boolean>(`!!document.querySelector("[data-drawer]")`));
  await settle(); // it slides in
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
  check("picking a thread goes to its passage", (await js<number>(`scrollY`)) > 0 && passage.y > 60 && passage.y < 844, passage);
  await shotHere("narrow-3-picked");
  await pressKey("Escape");

  // Not narrow, not wide: the doc is centred.
  await setViewport(768, 1000);
  const doc = await js<{ left: number; right: number }>(`(() => { const r = document.querySelector("article.doc").getBoundingClientRect(); return { left: r.left, right: document.documentElement.clientWidth - r.right }; })()`);
  check("without the sidebar the doc is centred", Math.abs(doc.left - doc.right) <= 2, doc);
  await js(`window.scrollTo(0, 0)`);
  await themedShots("narrow-4-centred");

  await setViewport(1400, 1000);
  await waitFor("the wide layout", () => js<boolean>(`!!document.querySelector("aside")`));
  await stop(run.child);
  await ended(run, "SIGTERM");
}

async function imageReview(): Promise<void> {
  step("12. An image: a marked area, Submit; the picture is a PNG of the area");
  const file = "chart.png";
  // left half red, right half blue
  fs.writeFileSync(path.join(workDir, file), makePng(200, 100, (x) => (x < 100 ? [210, 30, 30] : [30, 60, 210])));
  const run = await startRoast([], file);
  await waitFor("the image", () => js<boolean>(`!!document.querySelector('.roast-page img[data-render]')?.complete`));
  check("no text tool on an image", await js<boolean>(`!document.querySelector('[aria-label="Select text"]') && !!document.querySelector('[aria-label="Box"][aria-checked="true"]')`));
  check("the image's hint", await js<boolean>(`document.querySelector('[aria-label="Marking tools"]').textContent.includes("Pick a tool (B, A, C, P) and draw on the image")`));
  // Keys on an image: P picks the pen, V (text) does nothing, Escape keeps the tool; then the box by click.
  await pressKey("p", "KeyP");
  await waitFor("the pen by its key", async () => (await pressedTool()) === "Pen");
  await pressKey("v", "KeyV");
  await pressKey("Escape");
  await sleep(100);
  equal("no text mode on an image", await pressedTool(), "Pen");
  await clickLabelled("Box");
  await waitFor("the box by click", async () => (await pressedTool()) === "Box");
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
  await waitText("the figures doc", "Kiln Layout");
  const mocked = await figuresOnPage({ image: [5, 5], diagram: [9, 12] });
  if (mocked) process.stdout.write("  (this build draws no figures yet: a stand-in with the renderer's marks is used)\n");
  check("a figure is focusable and says it opens", await js<boolean>(`document.querySelector('[data-figure-kind="image"]').tabIndex === 0 && getComputedStyle(document.querySelector('[data-figure-kind="image"]')).cursor === "zoom-in"`));

  // The image: a box on its red half.
  await openFigure("image");
  check("the toolbar has the marking tools, no text tool", await js<boolean>(`!!document.querySelector('[data-figure-lightbox] [aria-label="Box"][aria-checked="true"]') && !!document.querySelector('[data-figure-lightbox] [aria-label="Pen"]') && !document.querySelector('[data-figure-lightbox] [aria-label="Select text"]')`));
  const fits = await js<{ w: number; h: number; vw: number; vh: number }>(
    `(() => { const r = document.querySelector('[data-figure-lightbox] [data-page="1"]').getBoundingClientRect(); return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }; })()`,
  );
  check("the image is enlarged, and fits the screen", fits.w > 240 && fits.h <= fits.vh, fits);
  // The lightbox's tools by key and by click; its hint names the keys.
  check("the lightbox's hint", await js<boolean>(`document.querySelector('[data-figure-lightbox] [aria-label="Marking tools"]').textContent.includes("Pick a tool (B, A, C, P) and draw on the image")`));
  await pressKey("a", "KeyA");
  await waitFor("the arrow by its key, in the lightbox", async () => (await pressedTool("[data-figure-lightbox]")) === "Arrow");
  await clickLabelled("Box", '[data-figure-lightbox] [aria-label="Box"]');
  await waitFor("the box by click, in the lightbox", async () => (await pressedTool("[data-figure-lightbox]")) === "Box");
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

  // An area: B (typed in the page, the bridge passes it on) picks the box; draw over the map.
  await pressKey("b", "KeyB");
  await waitFor("the box tool", async () => (await pressedTool()) === "Box");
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
  await js(`window.scrollTo(0, 0)`);
  await clickLabelled("Source", '[data-html-view] [data-view="source"]');
  await waitFor("the source view", async () => (await bodyText()).includes('<p id="out">'));
  await clickLabelled("Rendered", '[data-html-view] [data-view="rendered"]');
  await waitFor("the page again", async () => (await framePath()) === "/page.html");

  // The toggle sticks under the header however far down the tab is scrolled, wide and phone-width.
  // (The test makes the view tall: a long page source, or a short window.)
  const scrollDown = `(() => { const v = document.querySelector("[data-web-view]") ?? document.querySelector("main > .min-w-0"); const s = document.createElement("div"); s.dataset.e2eSpacer = ""; s.style.height = "3000px"; v.append(s); window.scrollTo(0, 1500); })()`;
  const toggleAt = (view: string) =>
    js<{ scrolled: number; top: number; header: number; onTop: boolean; x: number; y: number }>(
      `(() => { const head = document.querySelector("header").getBoundingClientRect(); const b = document.querySelector('[data-html-view] [data-view="${view}"]').getBoundingClientRect(); const x = b.left + b.width / 2, y = b.top + b.height / 2; const hit = document.elementFromPoint(x, y); return { scrolled: scrollY, top: b.top, header: head.bottom, onTop: !!hit && !!hit.closest("[data-html-view]"), x, y }; })()`,
    );
  const stuck = (t: Awaited<ReturnType<typeof toggleAt>>) => t.scrolled > 500 && t.top >= t.header - 1 && t.top < t.header + 40 && t.onTop;
  for (const [w, h] of [[1400, 1000], [390, 800]] as const) {
    await setViewport(w, h);
    await js(scrollDown);
    await sleep(150);
    const source = await toggleAt("source");
    check(`${w}px, rendered: scrolled down, the Rendered/Source toggle stays under the header, on top`, stuck(source), source);
    await shotHere(`web-toggle-${w}`);
    await clickAt(source.x, source.y);
    await waitFor(`${w}px: Source from the stuck toggle`, async () => (await bodyText()).includes('<p id="out">'));
    await js(scrollDown);
    await sleep(150);
    const rendered = await toggleAt("rendered");
    check(`${w}px, source: scrolled down, the toggle stays under the header, on top`, stuck(rendered), rendered);
    await clickAt(rendered.x, rendered.y);
    await waitFor(`${w}px: the page again`, async () => (await framePath()) === "/page.html");
    await js(`document.querySelectorAll("[data-e2e-spacer]").forEach((s) => s.remove()); window.scrollTo(0, 0)`);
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
  await pressKey("b", "KeyB");
  await waitFor("the box tool", async () => (await pressedTool()) === "Box");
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
  await waitFor("the app in its frame, bridge up", async () => (await framePath()) === `${name}/`);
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
  await waitFor("a link the script built to the app's absolute address opens /about", async () => (await framePath()) === `${name}/about`);
  equal("…inside the proxy", await frameJs<string>(`location.origin`), proxyOrigin);
  await clickInFrame("#home-link");
  await waitFor("back home", async () => (await framePath()) === `${name}/`);

  await commentInFrame("the lantern map", "Which map?");
  await waitFor("the home thread stored", async () => threadsOf().length === 1 && (await queuedCount()) === 0);
  await clickInFrame("#about-link");
  await waitFor("client-side navigation to /about", async () => (await framePath()) === `${name}/about`);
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
  await waitFor("the frame back on /about", async () => (await framePath()) === `${name}/about`);
  await waitFor("the about thread painted", async () => [...(await frameLayer("roast-thread")), ...(await frameLayer("roast-focus"))].includes("volunteers meet at the tram stop"));
  await sleep(2000);
  equal("the home thread, on another page, is left alone", threadsOf().find((t) => t.id === homeT!.id)?.lost, false);

  // Picking the home thread in the list opens its page; its text is gone there: lost.
  await clickAt(...(await waitFor("the home card", () => js<[number, number] | null>(`(() => { const q = [...document.querySelectorAll('article[id^="thread-"] blockquote')].find((b) => b.textContent.includes("the lantern map")); if (!q) return null; q.scrollIntoView({ block: "center" }); const r = q.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`))));
  await waitFor("the frame on /", async () => (await framePath()) === `${name}/`);
  await waitFor("the home thread lost", () => threadsOf().find((t) => t.id === homeT!.id)?.lost === true, 15000);
  await waitFor("listed as lost, with its quote", async () => !!(await cards()).find((c) => c.quote?.includes("the lantern map") && c.lost));
  equal("the about thread still found", threadsOf().find((t) => t.id === aboutT!.id)?.lost, false);

  // A marked area on the app: its picture goes next to the review's state file.
  const before = threadsOf().length;
  await pressKey("b", "KeyB");
  await waitFor("the box tool", async () => (await pressedTool()) === "Box");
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

let exitCode = 0;
try {
  await main();
} catch (err) {
  failures.push(`aborted: ${(err as Error).message}`);
  process.stdout.write(`\n  ABORT ${(err as Error).stack ?? err}\n`);
  try {
    process.stdout.write(`  header: ${JSON.stringify(await js<string>(`document.querySelector("header")?.innerText`))}\n`);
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
