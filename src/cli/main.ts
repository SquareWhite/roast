// roast: the CLI.
//
//   roast <file.md> [--timeout <seconds>]       wait for the review, print what the agent should do
//   roast reply <thread-id> "<text>" [--resolve] [--file <path>]
//
// stdout carries only the final output for the agent; everything else goes to stderr.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { formatFinished, formatQuestion, formatRound, formatTimeout } from "../output/format.ts";
import { requestJson } from "../server/client.ts";
import type { AgentReplyRequest } from "../shared/api.ts";
import { fileTypeFor } from "../shared/fileKinds.ts";
import { findRunningServer, listenForFile } from "../server/port.ts";
import { createRoastServer, type WakeReason } from "../server/server.ts";
import { resolveUiDir } from "../server/static.ts";
import { closeTileIfReview, forgetTile, inAzulejo, openTile, readTile, tileShowsReview, writeTile } from "./azulejo.ts";
import { findStateFiles, readStates, type LoadedState } from "../store/find.ts";
import { addAgentReply, findThread } from "../store/review.ts";
import { loadState, readState, reviewedFileFor, saveState, statePathFor, StateFileError } from "../store/state.ts";

const DEFAULT_TIMEOUT_SECONDS = 6600; // 110 min, under Claude Code's 2-hour limit for background commands
const BROWSER_WAIT_MS = 2500;
const FLUSH_MS = 300;

const REPLY_USAGE = `roast reply <thread-id> "<text>" [--resolve] [--file <path>]`;

const USAGE = `Usage:
  roast <file.md> [--timeout <seconds>]
      Open the file for review in the browser and wait for the user.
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

/** Closes the Azulejo tile roast opened for this review, if it still shows it, and forgets it. */
async function closeReviewTile(port: number, statePath: string): Promise<void> {
  const stored = readTile(statePath);
  if (!stored) return;
  if (inAzulejo()) await closeTileIfReview(stored, port);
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

  if (!fileTypeFor(absPath)) throw new CliError(`roast can't review ${displayPath}: it takes markdown, code and text files, PDFs and images`);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
  } catch {
    throw new CliError(`${displayPath} doesn't exist`);
  }
  if (!stat.isFile()) throw new CliError(`${displayPath} isn't a file`);

  const timeoutMs = options.has("timeout")
    ? parseTimeout(options.get("timeout")!, "--timeout")
    : process.env.ROAST_TIMEOUT
      ? parseTimeout(process.env.ROAST_TIMEOUT, "ROAST_TIMEOUT")
      : DEFAULT_TIMEOUT_SECONDS * 1000;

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
  const app = createRoastServer({
    absPath,
    displayPath,
    statePath,
    state,
    uiDir: resolveUiDir(),
    onTabHealth: () => {
      tabSeen = true;
      if (browserTimer) clearTimeout(browserTimer);
    },
  });

  let listened;
  try {
    listened = await listenForFile(app.server, absPath);
  } catch (err) {
    throw new CliError((err as Error).message);
  }
  if (listened.kind === "busy") {
    throw new CliError(`a review of ${displayPath} is already waiting at http://127.0.0.1:${listened.port}/`, 2);
  }
  saveState(statePath, state);

  const url = `http://127.0.0.1:${listened.port}/`;
  process.stderr.write(`roast: waiting for your review of ${displayPath} at ${url}\n`);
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
  app.stopChanges();
  if (outcome.kind !== "timeout") await delay(FLUSH_MS); // let the tab's response go out first
  await app.close();
  saveState(statePath, app.getState());
  await opening; // so a tile it opened is on file before we look for it
  // The tab may still be showing "finished"; closing its tile now is fine.
  if (outcome.kind === "finished") {
    if (browserOn) await closeReviewTile(listened.port, statePath);
    else forgetTile(statePath);
  }

  const final = app.getState();
  switch (outcome.kind) {
    case "question":
      return formatQuestion(findThread(final, outcome.threadId), displayPath);
    case "submitted":
      return formatRound(final, outcome.closedRound, displayPath);
    case "finished":
      return formatFinished(displayPath);
    case "timeout":
      return formatTimeout(displayPath);
  }
}

function findByThreadId(threadId: string, file: string | undefined): LoadedState & { absPath: string } {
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
    loaded = readStates(findStateFiles(process.cwd()));
  }

  const matches = loaded.filter((l) => l.state.threads.some((t) => t.id === threadId));
  if (matches.length === 1) return { ...matches[0]!, absPath: reviewedFileFor(matches[0]!.statePath) };
  if (matches.length > 1) {
    const files = matches.map((m) => displayPathFor(reviewedFileFor(m.statePath))).join(", ");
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

  const found = findByThreadId(threadId, options.get("file"));
  const shown = displayPathFor(found.absPath);
  const done = `Replied to ${threadId} on ${shown}${resolve ? " and resolved it" : ""}.`;

  let port: number | null;
  try {
    port = await findRunningServer(found.absPath);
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
    const output = argv[0] === "reply" ? await reply(argv.slice(1)) : await review(argv);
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
