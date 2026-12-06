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

/**
 * How to name places in the reviewed file: by line, (PDF and images) by page
 * and marked area, (diffs) by file, lines and side, or (rendered web pages)
 * by page and element.
 */
export interface Where {
  kind: FileKind;
  /** The reviewed file's folder as the agent sees it ("" for the current folder), with a trailing slash: pictures are relative to it. */
  dir: string;
  /** HTML files: the file's own path on the frame server, and its name as shown; a comment on it says `page.html (rendered)`. */
  page?: { path: string; name: string };
}

/**
 * The `Where` for a reviewed file, by its path as shown to the agent. HTML
 * files: `pagePath` is the file's own path on the frame server.
 */
export function whereFor(displayPath: string, pagePath?: string): Where {
  const kind = fileTypeFor(displayPath)?.kind ?? "markdown";
  const slash = Math.max(displayPath.lastIndexOf("/"), displayPath.lastIndexOf("\\"));
  const where: Where = { kind, dir: slash === -1 ? "" : displayPath.slice(0, slash + 1) };
  if (kind === "html" && pagePath !== undefined) where.page = { path: pagePath, name: displayPath };
  return where;
}

const TEXT_WHERE: Where = { kind: "markdown", dir: "" };

/** Before a quote: `: ` for a comment, `, cut: ` for a cut (remove the passage). */
const quoteSep = (cut: boolean) => (cut ? ", cut: " : ": ");

/** `page 3: "quote"`, `page 3, cut: "quote"`, `page 3, marked area (picture: …)`; images: `marked area (picture: …)`. */
function pageLabel(anchor: Anchor, where: Where, cut = false): string {
  const page = where.kind === "image" ? null : `page ${anchor.page}`;
  if (!anchor.rect) return `${page ?? `page ${anchor.page}`}${quoteSep(cut)}"${flatQuote(anchor.quote)}"`;
  const picture = anchor.picture ? ` (picture: ${where.dir}${anchor.picture})` : "";
  return `${page ? `${page}, ` : ""}marked area${picture}`;
}

/**
 * Markdown figures: `line 42, image diagrams/arch.svg, marked area (picture: …)`,
 * `lines 50-61, diagram, marked area (picture: …)`; a comment on the whole
 * figure (no marked area, no picture): `line 42, image ./chart.png (whole image)`,
 * `lines 50-61, diagram (whole diagram)`.
 */
function figureLabel(anchor: Anchor, where: Where): string {
  const figure = anchor.figure!;
  const what = figure.kind === "image" ? `image ${figure.src ?? ""}`.trimEnd() : "diagram";
  if (!anchor.rect) return `${lineLabel(anchor)}, ${what} (whole ${figure.kind})`;
  const picture = anchor.picture ? ` (picture: ${where.dir}${anchor.picture})` : "";
  return `${lineLabel(anchor)}, ${what}, marked area${picture}`;
}

/** Diffs: `src/app.ts:12-14 (new): "quote"`, `src/app.ts:12-14 (new), cut: "quote"`, `src/db.ts (whole file)`. */
function diffPlace(anchor: Anchor, cut = false): string {
  const file = anchor.path ?? "";
  if (anchor.startLine === 0 || !anchor.side) return `${file} (whole file)`;
  const lines = anchor.startLine === anchor.endLine ? `${anchor.startLine}` : `${anchor.startLine}-${anchor.endLine}`;
  return `${file}:${lines} (${anchor.side})${quoteSep(cut)}"${flatQuote(anchor.quote)}"`;
}

/** The page part of a web page place: `page.html (rendered)` for the reviewed HTML file, `/other.html (rendered)` for another page of it, `/settings` for an app. */
function pageName(url: string, where: Where): string {
  if (where.kind === "url") return url;
  const bare = url.replace(/[?#].*$/s, "");
  return where.page && bare === where.page.path ? `${where.page.name} (rendered)` : `${url} (rendered)`;
}

/**
 * Rendered web pages: `page.html (rendered), main > p:nth-of-type(2): "quote"`,
 * `/settings, form > button, cut: "Delete"`, `/settings, marked area on section.hero, text inside: "…"`.
 */
function domPlace(anchor: Anchor, where: Where, cut = false): string {
  const dom = anchor.dom!;
  const page = pageName(dom.url, where);
  if (anchor.rect) {
    const inside = flatQuote(anchor.quote);
    const picture = anchor.picture ? ` (picture: ${where.dir}${anchor.picture})` : "";
    return `${page}, marked area on ${dom.selector || "the page"}${picture}${inside ? `, text inside: "${inside}"` : ""}`;
  }
  return `${page}${dom.selector ? `, ${dom.selector}` : ""}${quoteSep(cut)}"${flatQuote(anchor.quote)}"`;
}

/**
 * `[c_7f3a] lines 42-43: "quote"`, `[c_7f3a] whole file` or `[c_7f3a] lost, was line 17: "quote"`.
 * PDF and images: `[c_7f3a] page 3: "quote"`, `[c_7f3a] page 3, marked area (picture: …)`,
 * `[c_7f3a] marked area (picture: …)` (images) and `[c_7f3a] lost, was page 3: "quote"`.
 * Markdown figures: `[c_7f3a] line 42, image a.png, marked area (picture: …)`, `[c_7f3a] line 42, image a.png (whole image)` and `[c_7f3a] lost, was …`.
 * Diffs: `[c_7f3a] whole review`, `[c_7f3a] src/app.ts:12-14 (new): "quote"`,
 * `[c_7f3a] src/db.ts (whole file)`, and `changed, was …` or `lost, was …` before the place.
 * A cut (remove the passage) says so before its quote: `[c_7f3a] lines 12-14, cut: "quote"`,
 * `[c_7f3a] page 3, cut: "quote"`, `[c_7f3a] src/app.ts:12-14 (new), cut: "quote"`.
 * Rendered web pages: `[c_7f3a] page.html (rendered), main > p: "quote"`, `[c_7f3a] /settings, form > button: "Save"`
 * and `[c_7f3a] lost, was /settings, …` (see `domPlace`).
 */
export function threadHeader(thread: Thread, notes: string[] = [], where: Where = TEXT_WHERE): string {
  const cut = thread.kind === "cut";
  let head: string;
  if (where.kind === "diff") {
    const was = thread.lost ? "lost, was " : thread.changed ? "changed, was " : "";
    head = thread.anchor === null ? `[${thread.id}] whole review` : `[${thread.id}] ${was}${diffPlace(thread.anchor, cut)}`;
  } else if (thread.anchor === null) head = `[${thread.id}] ${where.kind === "url" ? "whole app" : "whole file"}`;
  else if (thread.anchor.dom) {
    head = `[${thread.id}] ${thread.lost ? "lost, was " : ""}${domPlace(thread.anchor, where, cut)}`;
  } else if (thread.anchor.figure) {
    head = `[${thread.id}] ${thread.lost ? "lost, was " : ""}${figureLabel(thread.anchor, where)}`;
  } else if (thread.anchor.page !== undefined) {
    head = `[${thread.id}] ${thread.lost ? "lost, was " : ""}${pageLabel(thread.anchor, where, cut)}`;
  } else {
    const where = thread.lost ? `lost, was ${lineLabel(thread.anchor)}` : lineLabel(thread.anchor);
    head = `[${thread.id}] ${where}${quoteSep(cut)}"${flatQuote(thread.anchor.quote)}"`;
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

/** A thread's header and every message the agent has been given. Drafts stay out, and so does a cut's empty note. */
export function threadBlock(thread: Thread, notes: string[] = [], where: Where = TEXT_WHERE): string {
  const sent = thread.messages.filter((m) => m.status === "sent" && m.text.trim() !== "");
  return [threadHeader(thread, notes, where), ...sent.map(messageLines)].join("\n");
}

/** Diffs: whole-review threads first, then by file path (whole-file threads first), then start line; ties keep their order. */
function inDiffOrder(threads: Thread[]): Thread[] {
  const pathOf = (t: Thread) => (t.anchor === null ? "" : (t.anchor.path ?? ""));
  return threads
    .map((thread, index) => ({ thread, index }))
    .sort((a, b) => {
      const [x, y] = [a.thread.anchor, b.thread.anchor];
      if ((x === null) !== (y === null)) return x === null ? -1 : 1;
      const pa = pathOf(a.thread);
      const pb = pathOf(b.thread);
      if (pa !== pb) return pa < pb ? -1 : 1;
      return (x?.startLine ?? 0) - (y?.startLine ?? 0) || a.index - b.index;
    })
    .map((x) => x.thread);
}

/**
 * Whole-file threads first, then by page (PDF and images), start line and a
 * marked area's top; then threads on a rendered web page, by page; ties keep their order.
 */
export function inFileOrder(threads: Thread[], where: Where = TEXT_WHERE): Thread[] {
  if (where.kind === "diff") return inDiffOrder(threads);
  const group = (t: Thread) => (t.anchor === null ? 0 : t.anchor.dom ? 2 : 1);
  const key = (t: Thread): [number, number, number] =>
    t.anchor === null ? [0, 0, 0] : [t.anchor.page ?? 0, t.anchor.startLine, t.anchor.rect?.y ?? 0];
  const url = (t: Thread) => t.anchor?.dom?.url ?? "";
  return threads
    .map((thread, index) => ({ thread, index, key: key(thread) }))
    .sort(
      (a, b) =>
        group(a.thread) - group(b.thread) ||
        (url(a.thread) < url(b.thread) ? -1 : url(a.thread) > url(b.thread) ? 1 : 0) ||
        a.key[0] - b.key[0] ||
        a.key[1] - b.key[1] ||
        a.key[2] - b.key[2] ||
        a.index - b.index,
    )
    .map((x) => x.thread);
}

/**
 * True when every one of your messages in the round went out with an @agent
 * message the agent then answered: the thread only had @agent exchanges.
 * A message went out with one when it's the @agent message itself, or a draft
 * before it with no agent message between (an @agent message sends those
 * along). Anything else, say a draft written while the agent was still
 * answering, went out at Submit: new to the agent.
 */
function onlyAnsweredQuestions(thread: Thread, round: number): boolean {
  const msgs = thread.messages;
  return msgs.every((m, i) => {
    if (m.author !== "you" || m.round !== round) return true;
    const rest = msgs.slice(i);
    const ask = rest.findIndex((later) => later.author === "agent" || (later.mentionsAgent && later.round === round));
    return ask !== -1 && rest[ask]!.author === "you" && rest.slice(ask + 1).some((later) => later.author === "agent");
  });
}

/**
 * What the output names: the reviewed file, or a diff review
 * (`feature/login (changes since main)`, run again with `roast diff main`).
 */
export interface Subject {
  /** How the output names what's reviewed. */
  name: string;
  /** The command that keeps waiting on the same review. */
  again: string;
  where: Where;
}

/** The subject for a reviewed file, by its path as shown to the agent. HTML: `pagePath`, its path on the frame server. */
export function fileSubject(displayPath: string, pagePath?: string): Subject {
  return { name: displayPath, again: `roast ${shellArg(displayPath)}`, where: whereFor(displayPath, pagePath) };
}

/**
 * The subject for a `roast url` review: named by the app's address
 * (`localhost:3000`), run again with `again`. `dir`: the review's folder as
 * the agent sees it, with a trailing slash (pictures are relative to it).
 */
export function urlSubject(name: string, again: string, dir = ""): Subject {
  return { name, again, where: { kind: "url", dir } };
}

/** The subject for a diff review. `dir`: its review folder as the agent sees it (as for `urlSubject`). */
export function diffSubject(name: string, again: string, dir = ""): Subject {
  return { name, again, where: { kind: "diff", dir } };
}

const subjectOf = (s: string | Subject): Subject => (typeof s === "string" ? fileSubject(s) : s);

/** stdout after Submit closed `closedRound`. `state` is the state after the Submit. */
export function formatRound(state: ReviewState, closedRound: number, reviewed: string | Subject): string {
  const subject = subjectOf(reviewed);
  const where = subject.where;
  const listed = inFileOrder(
    state.threads.filter((t) => t.messages.some((m) => m.author === "you" && m.status === "sent" && m.round === closedRound)),
    where,
  );
  const allOpen = listed.every((t) => t.state === "open");
  const count = plural(listed.length, allOpen ? "open thread" : "thread");
  const out = [`Review of ${subject.name}: round ${closedRound} submitted, ${count}`];

  for (const thread of listed) {
    const notes: string[] = [];
    if (thread.state === "resolved") notes.push("resolved");
    if (onlyAnsweredQuestions(thread, closedRound)) notes.push("already answered");
    out.push("", threadBlock(thread, notes, where));
  }

  const listedIds = new Set(listed.map((t) => t.id));
  const lost = inFileOrder(state.threads.filter((t) => t.lost && t.state === "open" && !listedIds.has(t.id)), where);
  if (lost.length) {
    out.push(
      "",
      where.kind === "diff"
        ? lost.length === 1
          ? "Lost: 1 open thread's file left the diff. Reply to say why, or ask."
          : `Lost: ${lost.length} open threads' files left the diff. Reply to each to say why, or ask.`
        : where.kind === "url"
        ? lost.length === 1
          ? "Lost: 1 open thread's passage is gone from its page. Reply to say where it went, or ask."
          : `Lost: ${lost.length} open threads' passages are gone from their pages. Reply to each to say where it went, or ask.`
        : lost.length === 1
        ? "Lost: 1 open thread's passage is gone from the file. Reply to say where it went, or ask."
        : `Lost: ${lost.length} open threads' passages are gone from the file. Reply to each to say where it went, or ask.`,
    );
    for (const thread of lost) out.push(threadHeader(thread, [], where));
  }

  const again = `\`${subject.again}\``;
  const edit = where.kind === "diff" ? "edit the code" : where.kind === "url" ? "edit the app's code" : "edit the file";
  out.push(
    "",
    where.kind === "pdf" || where.kind === "image"
      ? `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked. If you made this file from a source, edit the source and regenerate the file. Then run ${again} again.`
      : `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, ${edit}, then run ${again} again.`,
  );
  return out.join("\n");
}

/** stdout after an @agent message in `thread`. */
export function formatQuestion(thread: Thread, reviewed: string | Subject): string {
  const subject = subjectOf(reviewed);
  return [
    `Question on ${subject.name}: answer now, don't edit the ${subject.where.kind === "diff" || subject.where.kind === "url" ? "code" : "file"}`,
    "",
    threadBlock(thread, [], subject.where),
    "",
    `Next: reply with \`roast reply ${thread.id} "..."\`, then run \`${subject.again}\` to keep waiting.`,
  ].join("\n");
}

export function formatTimeout(reviewed: string | Subject): string {
  const subject = subjectOf(reviewed);
  return `Nothing new on ${subject.name} yet: run \`${subject.again}\` again to keep waiting.`;
}

export function formatFinished(reviewed: string | Subject): string {
  return `The review of ${subjectOf(reviewed).name} is finished: every thread is resolved. Carry on with your task.`;
}
