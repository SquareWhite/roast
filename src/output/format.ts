// What the agent receives on stdout when `roast` ends. Pure functions; see
// PRD.md, "What the agent receives".

import { fileTypeFor, type FileKind } from "../shared/fileKinds.ts";
import type { Anchor, Message, ReviewState, Thread } from "../shared/types.ts";

/** Quotes a path for the shell when it needs it, so the agent can paste the command as is. */
export function shellArg(arg: string): string {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * The whole quote on one line: whitespace collapsed, never cut. The agent may
 * need the exact words ("quote what I highlighted").
 */
export function flatQuote(quote: string): string {
  return quote.replace(/\s+/g, " ").trim();
}

function lineLabel(anchor: Anchor): string {
  return anchor.startLine === anchor.endLine ? `line ${anchor.startLine}` : `lines ${anchor.startLine}-${anchor.endLine}`;
}

/** How to name places in the reviewed file: by line, or (PDF and images) by page and marked area. */
export interface Where {
  kind: FileKind;
  /** The reviewed file's folder as the agent sees it ("" for the current folder), with a trailing slash: pictures are relative to it. */
  dir: string;
}

/** The `Where` for a reviewed file, by its path as shown to the agent. */
export function whereFor(displayPath: string): Where {
  const kind = fileTypeFor(displayPath)?.kind ?? "markdown";
  const slash = Math.max(displayPath.lastIndexOf("/"), displayPath.lastIndexOf("\\"));
  return { kind, dir: slash === -1 ? "" : displayPath.slice(0, slash + 1) };
}

const TEXT_WHERE: Where = { kind: "markdown", dir: "" };

/** `page 3: "quote"`, `page 3, marked area (picture: …)`; images: `marked area (picture: …)`. */
function pageLabel(anchor: Anchor, where: Where): string {
  const page = where.kind === "image" ? null : `page ${anchor.page}`;
  if (!anchor.rect) return `${page ?? `page ${anchor.page}`}: "${flatQuote(anchor.quote)}"`;
  const picture = anchor.picture ? ` (picture: ${where.dir}${anchor.picture})` : "";
  return `${page ? `${page}, ` : ""}marked area${picture}`;
}

/**
 * `[c_7f3a] lines 42-43: "quote"`, `[c_7f3a] whole file` or `[c_7f3a] lost, was line 17: "quote"`.
 * PDF and images: `[c_7f3a] page 3: "quote"`, `[c_7f3a] page 3, marked area (picture: …)`,
 * `[c_7f3a] marked area (picture: …)` (images) and `[c_7f3a] lost, was page 3: "quote"`.
 */
export function threadHeader(thread: Thread, notes: string[] = [], where: Where = TEXT_WHERE): string {
  let head: string;
  if (thread.anchor === null) head = `[${thread.id}] whole file`;
  else if (thread.anchor.page !== undefined) {
    head = `[${thread.id}] ${thread.lost ? "lost, was " : ""}${pageLabel(thread.anchor, where)}`;
  } else {
    const where = thread.lost ? `lost, was ${lineLabel(thread.anchor)}` : lineLabel(thread.anchor);
    head = `[${thread.id}] ${where}: "${flatQuote(thread.anchor.quote)}"`;
  }
  return notes.length ? `${head} (${notes.join(", ")})` : head;
}

/** One message as `  you: text`, later lines indented to line up with the first. */
function messageLines(message: Message): string {
  const prefix = `  ${message.author}: `;
  const pad = " ".repeat(prefix.length);
  const lines = message.text.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  return lines.map((line, i) => (i === 0 ? prefix + line : line === "" ? "" : pad + line)).join("\n");
}

/** A thread's header and every message the agent has been given. Drafts stay out. */
export function threadBlock(thread: Thread, notes: string[] = [], where: Where = TEXT_WHERE): string {
  const sent = thread.messages.filter((m) => m.status === "sent");
  return [threadHeader(thread, notes, where), ...sent.map(messageLines)].join("\n");
}

/** Whole-file threads first, then by page (PDF and images), start line and a marked area's top; ties keep their order. */
export function inFileOrder(threads: Thread[]): Thread[] {
  const key = (t: Thread): [number, number, number] =>
    t.anchor === null ? [0, 0, 0] : [t.anchor.page ?? 0, t.anchor.startLine, t.anchor.rect?.y ?? 0];
  return threads
    .map((thread, index) => ({ thread, index, key: key(thread) }))
    .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2] || a.index - b.index)
    .map((x) => x.thread);
}

/**
 * True when every one of your messages in the round tagged @agent and each
 * got an agent message after it: the thread only had an @agent exchange.
 */
function onlyAnsweredQuestions(thread: Thread, round: number): boolean {
  const msgs = thread.messages;
  return msgs.every((m, i) => {
    if (m.author !== "you" || m.round !== round) return true;
    return m.mentionsAgent && msgs.slice(i + 1).some((later) => later.author === "agent");
  });
}

/** stdout after Submit closed `closedRound`. `state` is the state after the Submit. */
export function formatRound(state: ReviewState, closedRound: number, displayPath: string): string {
  const where = whereFor(displayPath);
  const listed = inFileOrder(
    state.threads.filter((t) => t.messages.some((m) => m.author === "you" && m.status === "sent" && m.round === closedRound)),
  );
  const allOpen = listed.every((t) => t.state === "open");
  const count = plural(listed.length, allOpen ? "open thread" : "thread");
  const out = [`Review of ${displayPath}: round ${closedRound} submitted, ${count}`];

  for (const thread of listed) {
    const notes: string[] = [];
    if (thread.state === "resolved") notes.push("resolved");
    if (onlyAnsweredQuestions(thread, closedRound)) notes.push("already answered");
    out.push("", threadBlock(thread, notes, where));
  }

  const listedIds = new Set(listed.map((t) => t.id));
  const lost = inFileOrder(state.threads.filter((t) => t.lost && t.state === "open" && !listedIds.has(t.id)));
  if (lost.length) {
    out.push(
      "",
      lost.length === 1
        ? "Lost: 1 open thread's passage is gone from the file. Reply to say where it went, or ask."
        : `Lost: ${lost.length} open threads' passages are gone from the file. Reply to each to say where it went, or ask.`,
    );
    for (const thread of lost) out.push(threadHeader(thread, [], where));
  }

  const again = `\`roast ${shellArg(displayPath)}\``;
  out.push(
    "",
    where.kind === "pdf" || where.kind === "image"
      ? `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked. If you made this file from a source, edit the source and regenerate the file. Then run ${again} again.`
      : `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run ${again} again.`,
  );
  return out.join("\n");
}

/** stdout after an @agent message in `thread`. */
export function formatQuestion(thread: Thread, displayPath: string): string {
  return [
    `Question on ${displayPath}: answer now, don't edit the file`,
    "",
    threadBlock(thread, [], whereFor(displayPath)),
    "",
    `Next: reply with \`roast reply ${thread.id} "..."\`, then run \`roast ${shellArg(displayPath)}\` to keep waiting.`,
  ].join("\n");
}

export function formatTimeout(displayPath: string): string {
  return `Nothing new on ${displayPath} yet: run \`roast ${shellArg(displayPath)}\` again to keep waiting.`;
}

export function formatFinished(displayPath: string): string {
  return `The review of ${displayPath} is finished: every thread is resolved. Carry on with your task.`;
}
