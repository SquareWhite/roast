// End-to-end test: the built tab in headless Chrome against the built CLI.
//
//   npm run e2e                      (builds first, then runs this script)
//   ROAST_E2E_SHOTS=<dir> npm run e2e   also saves screenshots into <dir> (a temp
//                                       folder: screenshots are never committed)
//   CHROME_PATH=<binary> npm run e2e    use another Chrome/Chromium binary
//
// It walks PRD.md's "One review, start to finish": this script plays the agent
// (runs `roast`, reads its stdout, runs `roast reply`, edits the file) and the
// user (drives the real tab over the DevTools protocol: mouse-drag selections,
// clicks and typed text, no fetch calls behind the tab's back). Then three
// browser-only cases: another file's review on the same port, a second tab on
// the same review, and a hidden tab in a Chrome that throttles its timers.
//
// It follows CLAUDE.md's rules: Chrome runs headless (`--headless=new`) with a
// throwaway profile in a temp folder and a mock keychain; the reviewed file
// and its `.roast/` folder live in a temp folder; roast runs with
// ROAST_NO_BROWSER=1 on a free port this script picks (never the per-file
// port); every process it starts is stopped and every temp folder removed,
// also when a step fails. Not part of `npm test`: it needs Chrome.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
`;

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
let reviewPort = 0;
const roastEnv = () => ({ ...process.env, ROAST_NO_BROWSER: "1", ROAST_PORT: String(reviewPort) });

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

function roastReply(threadId: string, text: string, resolve = false): void {
  const args = [CLI, "reply", threadId, text, ...(resolve ? ["--resolve"] : [])];
  const r = spawnSync(process.execPath, args, { cwd: workDir, env: roastEnv(), encoding: "utf8" });
  const said = `Replied to ${threadId} on doc.md${resolve ? " and resolved it" : ""}.`;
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
const stored = (): Stored => JSON.parse(fs.readFileSync(path.join(workDir, ".roast", "doc.md.json"), "utf8"));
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
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: b.disabled };
}`;
const CARD = (quote: string | null) =>
  quote?.startsWith("#thread-")
    ? `() => document.querySelector(${JSON.stringify(quote)})`
    : `() => [...document.querySelectorAll('article[id^="thread-"]')].find((c) => ${
    quote === null ? `!c.querySelector("blockquote")` : `c.querySelector("blockquote")?.textContent.includes(${JSON.stringify(quote)})`
  })`;

/** Waits until nothing scrolls (smooth scrolls from focusing a thread). */
async function settle(): Promise<void> {
  let last = "";
  for (let i = 0; i < 40; i++) {
    const now = await js<string>(`[scrollX, scrollY, ...[...document.querySelectorAll("aside")].map((a) => a.scrollTop)].join()`);
    if (now === last) return;
    last = now;
    await sleep(120);
  }
}

/** Clicks the icon button with this title inside a thread card. */
async function clickTitled(title: string, card: string | null): Promise<void> {
  const find = `(() => { const c = (${CARD(card)})(); const b = c?.querySelector('button[title=${JSON.stringify(title)}]'); if (!b) return null; b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;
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

/** Selects a passage of the rendered doc by dragging the mouse across it. */
async function selectPassage(quote: string): Promise<void> {
  await settle();
  const at = await js<{ x1: number; y1: number; x2: number; y2: number } | null>(
    fn(
      `(pattern) => {
        const root = document.querySelector("article.doc");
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
    ),
  );
  if (!at) throw new Error(`passage not in the doc: ${quote}`);
  if (at.y1 < 120 || at.y2 > 900) {
    await js(`window.scrollBy(0, ${at.y1 - 500})`);
    return selectPassage(quote);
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
const submitButton = () => js<{ label: string; disabled: boolean }>(`(() => { const b = [...document.querySelectorAll("header button")].pop(); return { label: b.textContent.trim(), disabled: b.disabled }; })()`);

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
  const NEXT_ROUND = `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast doc.md\` again.`;
  const pageId = () => js<number>(`performance.timeOrigin`);

  step("1. First load: three passage comments and a whole-file note wait as drafts");
  let run = await startRoast();
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${reviewPort}/` });
  await waitText("the rendered doc", "Lantern Walk Plan");
  check("renders the table", await js<boolean>(`!!document.querySelector("article.doc table")`));
  check("renders the code block", await js<boolean>(`!!document.querySelector("article.doc pre")`));
  check("renders the list", await js<boolean>(`document.querySelectorAll("article.doc .doc-li").length === 3`));

  await commentOn(Q.minutes, "Why fifteen? Most groups take twenty.");
  await commentOn(Q.spacing, "Is 2m spacing enough for the wind?");
  await commentOn(Q.rain, "Add a covered fallback route.");
  await clickButton("Comment on the whole file");
  await type("Add a timeline.");
  await clickButton("Add draft");
  await waitFor("four threads stored", async () => stored().threads.length === 4 && (await queuedCount()) === 0);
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
  ];
  for (const [quote] of across) await commentOn(quote, `Scratch note on ${quote}.`);
  await waitFor("the scratch notes stored", async () => stored().threads.length === 8 && (await queuedCount()) === 0);
  const scratch = stored().threads.slice(4).map((t) => [t.messages[0]!.text, t.anchor && [t.anchor.startLine, t.anchor.endLine]]);
  equal("cross-block selections store the lines they span", scratch, across.map(([q, l]) => [`Scratch note on ${q}.`, l]));
  for (const t of stored().threads.slice(4)) {
    await clickTitled("Delete draft", `#thread-${t.id}`);
    await waitFor("the draft deleted", () => !stored().threads.some((x) => x.id === t.id));
  }
  equal("deleting a thread's only draft deletes the thread", stored().threads.length, 4);
  equal("the tab shows four Draft badges", (await cards()).map((c) => c.drafts), [1, 1, 1, 1]);
  equal("Submit reads just Submit with drafts waiting", await submitButton(), { label: "Submit", disabled: false });
  check("the hint counts the drafts", (await bodyText()).includes("Sends 4 drafts"));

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
    return b.label === "Submit" && !b.disabled && (await bodyText()).includes("Submit finishes the review");
  });
  await doubleClickButton("Submit"); // an impatient double-click must not queue a second Submit
  out = await ended(run, "the final Submit");
  equal("finished line", out.stdout.trim(), "The review of doc.md is finished: every thread is resolved. Carry on with your task.");
  await waitText("the finished status", "Review finished");
  await sleep(1500);
  check("finished stays shown after roast exits", (await bodyText()).includes("Review finished"));
  equal("after finishing, Submit is just disabled", await submitButton(), { label: "Submit", disabled: true });
  equal("nothing left queued", await queuedCount(), 0);
  await shot("3-finished");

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

  step("10. Errors the user never sees");
  equal("no 4xx from the API", apiErrors, []);
  check("no 'Not sent' notices", !(await bodyText()).includes("Not sent"));
  equal("no page exceptions", pageErrors, []);

  step(`11. A hidden tab keeps polling: Chrome throttles its page timers, roast still finds it within ${BROWSER_WAIT_MS} ms`);
  await hiddenTab();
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
