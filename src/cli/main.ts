// roast: the CLI.
//
//   roast <file.md> [--timeout <seconds>]       wait for the review, print what the agent should do
//   roast diff [<base> | --uncommitted | --staged | <pr-url>] [--timeout <seconds>]
//                                                review a set of changes instead of one file
//   roast url <http://localhost:port[/path]> [--timeout <seconds>]
//                                                review a running local app, through a proxy
//   roast reply <thread-id> "<text>" [--resolve] [--file <path>]
//
// stdout carries only the final output for the agent; everything else goes to stderr.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { reattachThreads } from "../diff/anchor.ts";
import { GitError, repoRoot } from "../diff/git.ts";
import { buildDiff, readSides, resolveDiff } from "../diff/session.ts";
import {
  DiffArgError,
  diffCommand,
  diffLabel,
  diffReviewName,
  diffStateDir,
  diffStateName,
  diffStatePath,
  emptyDiffMessage,
  parseDiffSpec,
} from "../diff/target.ts";
import { appAnswers, appName, appPlace, parseAppUrl, urlCommand, UrlArgError, urlStateDir, urlStateName, urlStatePath, urlTarget } from "./url.ts";
import { diffSubject, fileSubject, urlSubject, formatFinished, formatQuestion, formatRound, formatTimeout, type Subject } from "../output/format.ts";
import { requestJson } from "../server/client.ts";
import type { AgentReplyRequest } from "../shared/api.ts";
import { fileTypeFor } from "../shared/fileKinds.ts";
import type { FrameInfo } from "../shared/api.ts";
import { repoRootOf } from "../server/asset.ts";
import { createFrameServer, frameRootFor, listenFrame, type FrameServer } from "../server/frame.ts";
import type { ReviewState } from "../shared/types.ts";
import { findRunningServer, listenForFile } from "../server/port.ts";
import { createRoastServer, type DiffReviewOptions, type RoastServer, type WakeReason } from "../server/server.ts";
import { watchReviewedFile, type LiveFile } from "../server/live.ts";
import { watchTree, type TreeWatch } from "../diff/live.ts";
import { resolveUiDir } from "../server/static.ts";
import { closeTileIfReview, forgetTile, inAzulejo, openTile, readTile, tileShowsReview, writeTile } from "./azulejo.ts";
import { findStateFiles, readStates, stateFilesIn, type LoadedState } from "../store/find.ts";
import { addAgentReply, findThread } from "../store/review.ts";
import { loadState, newState, readState, reviewedFileFor, saveState, statePathFor, StateFileError } from "../store/state.ts";

const DEFAULT_TIMEOUT_SECONDS = 6600; // 110 min, under Claude Code's 2-hour limit for background commands
const BROWSER_WAIT_MS = 2500;
const FLUSH_MS = 300;

const REPLY_USAGE = `roast reply <thread-id> "<text>" [--resolve] [--file <path>]`;

const DIFF_USAGE = "roast diff [<base> | --uncommitted | --staged | <pr-url>] [--timeout <seconds>]";

const URL_USAGE = "roast url <http://localhost:<port>[/path]> [--timeout <seconds>]";

const USAGE = `Usage:
  roast <file.md> [--timeout <seconds>]
      Open the file for review in the browser and wait for the user.
  ${DIFF_USAGE}
      Review a set of changes: everything since the default branch (or <base>),
      only what isn't committed, only what's staged, or a checked-out pull request.
  ${URL_USAGE}
      Review a running app on this machine (a dev server): the user comments on
      its pages in the browser, through a local proxy.
  ${REPLY_USAGE}
      Reply to a thread. --resolve also resolves it: use it when you did what
      the comment asked; leave it off when you pushed back or asked a question.
`;

class CliError extends Error {
  code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

interface ParsedArgs {
  positionals: string[];
  options: Map<string, string>;
  flags: Set<string>;
}

function parseArgs(argv: string[], valueOptions: string[], flagOptions: string[] = []): ParsedArgs {
  const positionals: string[] = [];
  const options = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (flagOptions.includes(name)) {
        if (eq !== -1) throw new CliError(`--${name} takes no value`);
        flags.add(name);
        continue;
      }
      if (!valueOptions.includes(name)) throw new CliError(`unknown option --${name}`);
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined) throw new CliError(`--${name} needs a value`);
      options.set(name, value);
    } else positionals.push(arg);
  }
  return { positionals, options, flags };
}

/** The path as the user typed it; an absolute path inside the current folder is shown relative to it. */
export function displayPathFor(arg: string, cwd = process.cwd()): string {
  if (!path.isAbsolute(arg)) return arg;
  const rel = path.relative(cwd, arg);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : arg;
}

function parseTimeout(value: string, source: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new CliError(`${source} must be a positive number of seconds, got "${value}"`);
  return Math.min(n * 1000, 2 ** 31 - 1);
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => process.stderr.write(`roast: couldn't open a browser; open ${url} yourself\n`));
    child.unref();
  } catch {
    process.stderr.write(`roast: couldn't open a browser; open ${url} yourself\n`);
  }
}

/**
 * Opens the review: in an Azulejo browser tile next to the caller when roast
 * runs inside Azulejo, otherwise (or when that fails) in the system browser.
 * `stillWanted` turns false once a tab connects or the wait ends.
 */
async function openReview(url: string, port: number, statePath: string, stillWanted: () => boolean): Promise<void> {
  if (inAzulejo()) {
    // The tile from an earlier round may sit in a workspace the user isn't
    // looking at, so its tab hasn't connected yet. Keep it rather than open another.
    const stored = readTile(statePath);
    if (stored && (await tileShowsReview(stored, port))) return;
    if (!stillWanted()) return;
    const opened = await openTile(url);
    if ("tile" in opened) {
      writeTile(statePath, opened.tile);
      return;
    }
    if (stored) forgetTile(statePath);
    process.stderr.write(`roast: couldn't open an Azulejo tile (azj ${opened.why}); using the system browser\n`);
    if (!stillWanted()) return;
  }
  openBrowser(url);
}

/**
 * Closes the Azulejo tile roast opened for this review, if it still shows it,
 * and forgets it. Never throws: a tile left open mustn't cost the agent its output.
 */
async function closeReviewTile(port: number, statePath: string): Promise<void> {
  try {
    const stored = readTile(statePath);
    if (!stored) return;
    if (inAzulejo()) await closeTileIfReview(stored, port);
  } catch {
    // leave the tile
  }
  forgetTile(statePath);
}

function browserWaitMs(): number {
  const n = Number(process.env.ROAST_BROWSER_WAIT_MS); // for tests
  return process.env.ROAST_BROWSER_WAIT_MS && Number.isFinite(n) && n >= 0 ? n : BROWSER_WAIT_MS;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Outcome = WakeReason | { kind: "timeout" };

async function review(argv: string[]): Promise<string> {
  const { positionals, options } = parseArgs(argv, ["timeout"]);
  if (positionals.length !== 1) throw new CliError(positionals.length ? "give one file to review" : USAGE.trimEnd());
  const arg = positionals[0]!;
  const absPath = path.resolve(arg);
  const displayPath = displayPathFor(arg);

  const type = fileTypeFor(absPath);
  if (!type) throw new CliError(`roast can't review ${displayPath}: it takes markdown, code and text files, HTML, PDFs and images`);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
  } catch {
    throw new CliError(`${displayPath} doesn't exist`);
  }
  if (!stat.isFile()) throw new CliError(`${displayPath} isn't a file`);

  const timeoutMs = timeoutFrom(options);

  const statePath = statePathFor(absPath);
  let state;
  try {
    state = loadState(absPath);
  } catch (err) {
    if (err instanceof StateFileError) throw new CliError(err.message);
    throw err;
  }
  state.finished = false; // a new `roast` reopens a finished review
  state.file = path.basename(absPath);
  // HTML: the tab shows the page rendered, from the frame server (its folder, or its repository).
  const page = type.kind === "html" ? frameRootFor(absPath, repoRootOf) : undefined;
  const subject = fileSubject(displayPath, page?.path);
  return waitForReview({ key: absPath, displayPath, statePath, state, subject, timeoutMs, frame: page && { root: page.root, path: page.path } });
}

function timeoutFrom(options: Map<string, string>): number {
  return options.has("timeout")
    ? parseTimeout(options.get("timeout")!, "--timeout")
    : process.env.ROAST_TIMEOUT
      ? parseTimeout(process.env.ROAST_TIMEOUT, "ROAST_TIMEOUT")
      : DEFAULT_TIMEOUT_SECONDS * 1000;
}

/** `roast diff`: build the diff, re-attach the threads, then wait like `roast <file>`. */
async function reviewDiff(argv: string[]): Promise<string> {
  const { positionals, options, flags } = parseArgs(argv, ["timeout"], ["uncommitted", "staged"]);
  try {
    const spec = parseDiffSpec(positionals, flags);
    const timeoutMs = timeoutFrom(options);
    const root = await repoRoot(process.cwd());
    if (!root) throw new CliError("roast diff works inside a git repository");
    const resolved = await resolveDiff(root, spec);
    if (resolved.fellBack) process.stderr.write(`roast: ${resolved.fellBack}; reviewing uncommitted changes\n`);
    const snapshot = await buildDiff(resolved);
    if (snapshot.files.length === 0) throw new CliError(emptyDiffMessage(resolved.target));

    const name = diffStateName(resolved.branch, resolved.detached, resolved.target);
    const statePath = diffStatePath(root, name);
    let state: ReviewState;
    try {
      state = readState(statePath) ?? newState(name);
    } catch (err) {
      if (err instanceof StateFileError) throw new CliError(err.message);
      throw err;
    }
    state.finished = false;
    state.file = name;
    state.diff = { target: resolved.target, branch: resolved.branch };
    reattachThreads(state.threads, snapshot.files);
    keepOutOfGit(diffStateDir(root));

    const label = diffLabel(state.diff);
    const diff: DiffReviewOptions = { label, files: snapshot.files, readSides: (file) => readSides(snapshot, file) };
    // Live reload: the same comparison, built again from the tree as it is now.
    const rebuild = async (): Promise<DiffReviewOptions> => {
      const next = await buildDiff(resolved);
      return { label, files: next.files, readSides: (file) => readSides(next, file) };
    };
    const subject = diffSubject(diffReviewName(state.diff), diffCommand(resolved.target), shownDir(diffStateDir(root)));
    return await waitForReview({ key: statePath, displayPath: diff.label, statePath, state, subject, timeoutMs, diff, liveDiff: { root, rebuild } });
  } catch (err) {
    if (err instanceof DiffArgError || err instanceof GitError) throw new CliError(err.message);
    throw err;
  }
}

/**
 * `roast url`: the app on this machine, framed through the frame server's
 * proxy. One review per app (host and port), kept at the repository's root
 * (or the current folder) under `.roast/url/`; threads remember their page.
 */
async function reviewUrl(argv: string[]): Promise<string> {
  const { positionals, options } = parseArgs(argv, ["timeout"]);
  if (positionals.length !== 1) throw new CliError(`usage: ${URL_USAGE}`);
  let url: URL;
  try {
    url = parseAppUrl(positionals[0]!);
  } catch (err) {
    if (err instanceof UrlArgError) throw new CliError(err.message);
    throw err;
  }
  const timeoutMs = timeoutFrom(options);
  let root: string | null = null;
  try {
    root = await repoRoot(process.cwd());
  } catch {
    // not in a repository: the current folder
  }
  root ??= process.cwd();
  const statePath = urlStatePath(root, url);
  const name = urlStateName(url);
  let state: ReviewState;
  try {
    state = readState(statePath) ?? newState(name);
  } catch (err) {
    if (err instanceof StateFileError) throw new CliError(err.message);
    throw err;
  }
  state.finished = false;
  state.file = name;
  state.url = urlTarget(url);
  keepOutOfGit(urlStateDir(root), "roast url");
  if (!(await appAnswers(url))) process.stderr.write(`roast: nothing answers at ${appName(url)} yet; the page says so and retries until it does\n`);
  const target = new URL(url.origin);
  return waitForReview({
    key: statePath,
    displayPath: appPlace(url),
    statePath,
    state,
    subject: urlSubject(appName(url), urlCommand(url), shownDir(urlStateDir(root))),
    timeoutMs,
    frame: { target, path: state.url.path },
  });
}

/** A folder as the agent sees it: relative to where roast runs, with a trailing slash ("" for here). */
function shownDir(dir: string): string {
  const rel = path.relative(process.cwd(), dir).split(path.sep).join("/");
  return rel ? `${rel}/` : "";
}

/**
 * A `.gitignore` of `*` in the diff (or url) reviews' folder, so review state never
 * shows up in the next diff or gets committed with `git add -A`.
 */
function keepOutOfGit(dir: string, what = "roast diff"): void {
  const file = path.join(dir, ".gitignore");
  if (fs.existsSync(file)) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `# ${what} review state: keep it out of git\n*\n`, "utf8");
}

interface ReviewRun {
  /** What keys the port and `GET /api/health`: the reviewed file, or a diff or url review's state file. */
  key: string;
  displayPath: string;
  statePath: string;
  state: ReviewState;
  subject: Subject;
  timeoutMs: number;
  diff?: DiffReviewOptions;
  /** A diff review: its repository, and how to build its diff again (live reload). */
  liveDiff?: { root: string; rebuild: () => Promise<DiffReviewOptions> };
  /** A rendered page: the frame server serves files under `root` (an HTML file), or proxies to `target` (`roast url`); the frame opens on `path`. */
  frame?: { root: string; path: string } | { target: URL; path: string };
}

/** The bridge script the frame server adds to every page: built next to the tab (`npm run build:ui`). */
function readBridge(): string {
  const dir = resolveUiDir();
  try {
    if (dir) return fs.readFileSync(path.join(dir, "roast-bridge.js"), "utf8");
  } catch {
    // not built
  }
  return `console.warn("roast: the page bridge isn't built; run npm run build:ui");\n`;
}

/**
 * Starts the frame server for a rendered page, before roast's own port: the
 * tab's first state must already say where the page is. Its pages may be
 * framed only by roast's tab, whose port `parents` reads once it's known.
 */
async function startFrame(run: ReviewRun, roastPort: () => number, onServe: (file: string) => void): Promise<{ frame: FrameServer; info: FrameInfo } | null> {
  const spec = run.frame;
  if (!spec) return null;
  const bridge = readBridge();
  const frame = createFrameServer({
    parents: () => [`http://127.0.0.1:${roastPort()}`, `http://localhost:${roastPort()}`],
    bridgeJs: () => bridge,
    ...("root" in spec ? { root: spec.root, onServe } : { target: spec.target }),
  });
  let port: number;
  try {
    port = await listenFrame(frame, run.key);
  } catch (err) {
    throw new CliError((err as Error).message);
  }
  // An app given as localhost keeps that name: its cookies are on it.
  const host = "target" in spec && spec.target.hostname === "localhost" ? "localhost" : "127.0.0.1";
  return { frame, info: { origin: `http://${host}:${port}`, path: spec.path } };
}

/** Serves the tab and waits for Submit, @agent, a timeout or a signal; returns the agent's output. */
async function waitForReview(run: ReviewRun): Promise<string> {
  const { key, displayPath, statePath, state, subject, timeoutMs } = run;

  // Catch SIGINT/SIGTERM before we print the URL: whoever reads that line may
  // signal us straight away.
  let signalled = false;
  let onSignal = () => {
    signalled = true;
  };
  const signalHandler = () => onSignal();
  process.once("SIGINT", signalHandler);
  process.once("SIGTERM", signalHandler);

  let tabSeen = false;
  let waiting = true;
  let browserTimer: NodeJS.Timeout | undefined;
  let opening: Promise<void> | undefined;
  let roastPort = 0;
  /** Live reload: the reviewed file's watcher (an HTML file's also watches what its frame served). */
  let live: LiveFile | null = null;
  const framed = await startFrame(run, () => roastPort, (file) => live?.served(file));
  const app = createRoastServer({
    absPath: key,
    displayPath,
    statePath,
    state,
    uiDir: resolveUiDir(),
    onTabHealth: () => {
      tabSeen = true;
      if (browserTimer) clearTimeout(browserTimer);
    },
    diff: run.diff,
    url: run.state.url ? true : undefined,
    frame: framed ? () => framed.info : undefined,
  });

  let listened;
  try {
    listened = await listenForFile(app.server, key);
  } catch (err) {
    await framed?.frame.close();
    throw new CliError((err as Error).message);
  }
  if (listened.kind === "busy") {
    await framed?.frame.close();
    throw new CliError(`a review of ${subject.name} is already waiting at http://127.0.0.1:${listened.port}/`, 2);
  }
  roastPort = listened.port;
  saveState(statePath, state);
  // Live reload: an edit made while roast waits shows in the open tab. A `roast url` app reloads itself.
  let tree: TreeWatch | null = null;
  if (run.liveDiff) tree = watchDiff(app, run.liveDiff);
  else if (!run.state.url) live = watchReviewedFile(key, () => app.contentChanged());

  // A localhost app: the tab goes on localhost too, so the framed app is same-site and keeps its cookies.
  const tabHost = framed?.info.origin.startsWith("http://localhost:") ? "localhost" : "127.0.0.1";
  const url = `http://${tabHost}:${listened.port}/`;
  process.stderr.write(`roast: waiting for your review of ${subject.name} at ${url}\n`);
  const browserOn = process.env.ROAST_NO_BROWSER !== "1";
  if (browserOn) {
    browserTimer = setTimeout(() => {
      if (!tabSeen) opening = openReview(url, listened.port, statePath, () => !tabSeen && waiting);
    }, browserWaitMs());
  }

  const outcome = await new Promise<Outcome>((resolve) => {
    const timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
    onSignal = () => resolve({ kind: "timeout" });
    if (signalled) onSignal();
    void app.wake.then((reason) => {
      clearTimeout(timer);
      resolve(reason);
    });
  });
  waiting = false;
  if (browserTimer) clearTimeout(browserTimer);
  live?.close();
  tree?.close();
  app.stopChanges();
  if (outcome.kind !== "timeout") await delay(FLUSH_MS); // let the tab's response go out first
  await app.close();
  await framed?.frame.close();
  saveState(statePath, app.getState());
  await opening?.catch(() => {}); // so a tile it opened is on file before we look for it
  // Every finish ends here: a Submit from the tab, or one it queued while
  // roast was down and replayed into this session. The tab may still be
  // showing "finished"; closing its tile now is fine.
  if (outcome.kind === "finished") {
    if (browserOn) await closeReviewTile(listened.port, statePath);
    else forgetTile(statePath);
  }

  const final = app.getState();
  switch (outcome.kind) {
    case "question":
      return formatQuestion(findThread(final, outcome.threadId), subject);
    case "submitted":
      return formatRound(final, outcome.closedRound, subject);
    case "finished":
      return formatFinished(subject);
    case "timeout":
      return formatTimeout(subject);
  }
}

/** Live reload of a diff review: when the tree moves, build the diff again; a different diff goes to the tab, its threads re-attached. */
function watchDiff(app: RoastServer, live: NonNullable<ReviewRun["liveDiff"]>): TreeWatch {
  return watchTree(live.root, async () => {
    let next: DiffReviewOptions;
    try {
      next = await live.rebuild();
    } catch {
      return; // git couldn't say (a rebase midway?): the next change tries again
    }
    const now = app.getDiff();
    if (!now || JSON.stringify(now.files) === JSON.stringify(next.files)) return;
    app.updateDiff(next, (state) => reattachThreads(state.threads, next.files));
  });
}

/** The server key for a state file (see `ReviewRun.key`) and how to name its review. */
function reviewOf(loaded: LoadedState): { key: string; shown: string } {
  if (loaded.state.diff) return { key: loaded.statePath, shown: diffReviewName(loaded.state.diff) };
  if (loaded.state.url) return { key: loaded.statePath, shown: new URL(loaded.state.url.origin).host };
  const absPath = reviewedFileFor(loaded.statePath);
  return { key: absPath, shown: displayPathFor(absPath) };
}

/** Diff review state files in the repository around `cwd`, if it's in one. */
async function diffStateFiles(cwd: string): Promise<string[]> {
  let root: string | null;
  try {
    root = await repoRoot(cwd);
  } catch {
    return [];
  }
  return root ? stateFilesIn(diffStateDir(root)) : [];
}

/** `roast url` review state files at the repository's root (or in the current folder). */
async function urlStateFiles(cwd: string): Promise<string[]> {
  let root: string | null = null;
  try {
    root = await repoRoot(cwd);
  } catch {
    // not in a repository
  }
  return [...new Set([...(root ? stateFilesIn(urlStateDir(root)) : []), ...stateFilesIn(urlStateDir(cwd))])];
}

async function findByThreadId(threadId: string, file: string | undefined): Promise<LoadedState & { key: string; shown: string }> {
  let loaded: LoadedState[];
  if (file !== undefined) {
    const absPath = path.resolve(file);
    const statePath = statePathFor(absPath);
    let state;
    try {
      state = readState(statePath);
    } catch (err) {
      if (err instanceof StateFileError) throw new CliError(err.message);
      throw err;
    }
    if (!state) throw new CliError(`no review found for ${displayPathFor(file)}; run \`roast ${file}\` first`);
    loaded = [{ statePath, state }];
  } else {
    const paths = [...new Set([...findStateFiles(process.cwd()), ...(await diffStateFiles(process.cwd())), ...(await urlStateFiles(process.cwd()))])];
    loaded = readStates(paths);
  }

  const matches = loaded.filter((l) => l.state.threads.some((t) => t.id === threadId));
  if (matches.length === 1) return { ...matches[0]!, ...reviewOf(matches[0]!) };
  if (matches.length > 1) {
    const files = matches.map((m) => reviewOf(m).shown).join(", ");
    throw new CliError(`thread ${threadId} is in more than one review (${files}); pick one with --file`);
  }
  const open = loaded.flatMap((l) => l.state.threads.filter((t) => t.state === "open").map((t) => t.id));
  const where = file !== undefined ? `in the review of ${displayPathFor(file)}` : "under this folder";
  throw new CliError(
    open.length
      ? `no thread ${threadId} ${where}. Open threads: ${open.join(", ")}`
      : `no thread ${threadId}, and no open threads ${where}`,
  );
}

async function reply(argv: string[]): Promise<string> {
  const { positionals, options, flags } = parseArgs(argv, ["file"], ["resolve"]);
  const [threadId, ...words] = positionals;
  const text = words.join(" ");
  if (!threadId || text.trim() === "") throw new CliError(`usage: ${REPLY_USAGE}`);
  const resolve = flags.has("resolve");

  const found = await findByThreadId(threadId, options.get("file"));
  const done = `Replied to ${threadId} on ${found.shown}${resolve ? " and resolved it" : ""}.`;

  let port: number | null;
  try {
    port = await findRunningServer(found.key);
  } catch (err) {
    throw new CliError((err as Error).message);
  }
  if (port !== null) {
    try {
      const body: AgentReplyRequest = resolve ? { threadId, text, resolve } : { threadId, text };
      const res = await requestJson(port, "POST", "/api/agent-replies", body);
      if (res.status === 200) return done;
      if (res.status !== 503) {
        const error = (res.body as { error?: string } | undefined)?.error ?? `HTTP ${res.status}`;
        throw new CliError(`the roast server refused the reply: ${error}`);
      }
      // 503: that roast is ending its wait and won't write again; write the file below.
    } catch (err) {
      if (err instanceof CliError) throw err;
      // the server went away; write the file below
    }
  }

  const state = readState(found.statePath) ?? found.state;
  try {
    addAgentReply(state, threadId, text, resolve);
  } catch (err) {
    throw new CliError((err as Error).message);
  }
  saveState(found.statePath, state);
  return done;
}

async function main(argv: string[]): Promise<number> {
  try {
    if (argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
      process.stdout.write(USAGE);
      return 0;
    }
    const output =
      argv[0] === "reply"
        ? await reply(argv.slice(1))
        : argv[0] === "diff"
          ? await reviewDiff(argv.slice(1))
          : argv[0] === "url"
            ? await reviewUrl(argv.slice(1))
            : await review(argv);
    await new Promise<void>((resolve) => process.stdout.write(output + "\n", () => resolve()));
    return 0;
  } catch (err) {
    if (err instanceof CliError) {
      process.stderr.write(err.message.includes("\n") ? `${err.message}\n` : `roast: ${err.message}\n`);
      return err.code;
    }
    process.stderr.write(`roast: ${(err as Error)?.stack ?? String(err)}\n`);
    return 1;
  }
}

process.exit(await main(process.argv.slice(2)));
