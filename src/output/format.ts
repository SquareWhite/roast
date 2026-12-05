// What the agent receives on stdout when `roast` ends. Pure functions; see
// PRD.md, "What the agent receives".

import type { Anchor, Message, ReviewState, Thread } from "../shared/types.ts";

const QUOTE_MAX = 80;

/** Quotes a path for the shell when it needs it, so the agent can paste the command as is. */
export function shellArg(arg: string): string {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Collapses whitespace and shortens long quotes at a word boundary, with an ellipsis. */
export function shortQuote(quote: string, max = QUOTE_MAX): string {
  const flat = quote.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  let cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  if (space >= max * 0.6) cut = cut.slice(0, space);
  return `${cut.replace(/[\s.,;:]+$/, "")}…`;
}

function lineLabel(anchor: Anchor): string {
  return anchor.startLine === anchor.endLine ? `line ${anchor.startLine}` : `lines ${anchor.startLine}-${anchor.endLine}`;
}

/** `[c_7f3a] lines 42-43: "quote"`, `[c_7f3a] whole file` or `[c_7f3a] lost, was line 17: "quote"`. */
export function threadHeader(thread: Thread, notes: string[] = []): string {
  let head: string;
  if (thread.anchor === null) head = `[${thread.id}] whole file`;
  else {
    const where = thread.lost ? `lost, was ${lineLabel(thread.anchor)}` : lineLabel(thread.anchor);
    head = `[${thread.id}] ${where}: "${shortQuote(thread.anchor.quote)}"`;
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
export function threadBlock(thread: Thread, notes: string[] = []): string {
  const sent = thread.messages.filter((m) => m.status === "sent");
  return [threadHeader(thread, notes), ...sent.map(messageLines)].join("\n");
}

/** Whole-file threads first, then by start line; ties keep their order. */
export function inFileOrder(threads: Thread[]): Thread[] {
  return threads
    .map((thread, index) => ({ thread, index }))
    .sort((a, b) => {
      const la = a.thread.anchor === null ? 0 : a.thread.anchor.startLine;
      const lb = b.thread.anchor === null ? 0 : b.thread.anchor.startLine;
      return la - lb || a.index - b.index;
    })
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
    out.push("", threadBlock(thread, notes));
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
    for (const thread of lost) out.push(threadHeader(thread));
  }

  out.push(
    "",
    `Next: reply to each thread with \`roast reply <id> "..."\`, edit the file, then run \`roast ${shellArg(displayPath)}\` again.`,
  );
  return out.join("\n");
}

/** stdout after an @agent message in `thread`. */
export function formatQuestion(thread: Thread, displayPath: string): string {
  return [
    `Question on ${displayPath}: answer now, don't edit the file`,
    "",
    threadBlock(thread),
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
