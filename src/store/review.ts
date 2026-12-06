// The review rules: what each action does to the state. The server and
// `roast reply` (when no server is up) both go through these. Each function
// mutates the state it gets; callers save it.

import { patchSideLines, readAnchor, type AnchorFile } from "../diff/anchor.ts";
import { canSubmit, isClearable } from "../shared/api.ts";
import { mentionsAgent, type Anchor, type Author, type DomAnchor, type Message, type Rect, type ReviewState, type Thread } from "../shared/types.ts";
import { newMessageId, newThreadId } from "./state.ts";

/** A refused action. `status` is the HTTP status the server answers with. */
export class ReviewError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function findThread(state: ReviewState, threadId: string): Thread {
  const thread = state.threads.find((t) => t.id === threadId);
  if (!thread) throw new ReviewError(404, `no thread ${threadId}`);
  return thread;
}

function findMessage(state: ReviewState, messageId: string): { thread: Thread; message: Message } {
  for (const thread of state.threads) {
    const message = thread.messages.find((m) => m.id === messageId);
    if (message) return { thread, message };
  }
  throw new ReviewError(404, `no message ${messageId}`);
}

function cleanText(text: unknown): string {
  if (typeof text !== "string" || text.trim() === "") throw new ReviewError(400, "text must be a non-empty string");
  return text;
}

const EDGE = 1e-6;

function validateRect(rect: unknown): Rect {
  if (typeof rect !== "object" || rect === null) throw new ReviewError(400, "anchor.rect must be an object");
  const r = rect as Record<string, unknown>;
  const frac = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
  if (!frac(r.x) || !frac(r.y) || !frac(r.w) || !frac(r.h) || r.w === 0 || r.h === 0 || r.x + r.w > 1 + EDGE || r.y + r.h > 1 + EDGE) {
    throw new ReviewError(400, "anchor.rect needs x, y, w, h as fractions of the page, inside it, with w and h above 0");
  }
  return { x: r.x, y: r.y, w: r.w, h: r.h };
}

/** Longest image `src` a figure anchor takes. */
const MAX_FIGURE_SRC = 2048;

/** Markdown figures: an image names its `src` (as written in the doc); a diagram has none. */
function validateFigure(figure: unknown): NonNullable<Anchor["figure"]> {
  if (typeof figure !== "object" || figure === null) throw new ReviewError(400, "anchor.figure must be an object");
  const f = figure as Record<string, unknown>;
  if (f.kind === "image") {
    if (typeof f.src !== "string" || f.src.trim() === "" || f.src.length > MAX_FIGURE_SRC || /[\0\r\n]/.test(f.src)) {
      throw new ReviewError(400, "an image figure needs its src, as written in the doc, on one line");
    }
    return { kind: "image", src: f.src };
  }
  if (f.kind === "diagram") {
    if (f.src !== undefined) throw new ReviewError(400, "a diagram figure has no src: its lines name it");
    return { kind: "diagram" };
  }
  throw new ReviewError(400, 'anchor.figure.kind must be "image" or "diagram"');
}

/** Longest page URL, selector and context side a web page anchor takes. */
const MAX_DOM_URL = 2048;
const MAX_DOM_SELECTOR = 2048;
const MAX_DOM_CONTEXT = 200;

/** Rendered web pages: the page (path and query, from "/"), the element's selector, and the text around the quote. */
function validateDom(dom: unknown): DomAnchor {
  if (typeof dom !== "object" || dom === null) throw new ReviewError(400, "anchor.dom must be an object");
  const d = dom as Record<string, unknown>;
  if (typeof d.url !== "string" || !d.url.startsWith("/") || d.url.length > MAX_DOM_URL || /[\0\r\n]/.test(d.url)) {
    throw new ReviewError(400, "anchor.dom.url must be the page's path, from /, on one line");
  }
  if (typeof d.selector !== "string" || d.selector.length > MAX_DOM_SELECTOR || /[\0\r\n]/.test(d.selector)) {
    throw new ReviewError(400, "anchor.dom.selector must be a CSS selector on one line");
  }
  const out: DomAnchor = { url: d.url, selector: d.selector };
  if (d.context !== undefined) {
    const c = d.context as Record<string, unknown> | null;
    const side = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_DOM_CONTEXT;
    if (typeof c !== "object" || c === null || !side(c.before) || !side(c.after)) {
      throw new ReviewError(400, `anchor.dom.context needs before and after, each a string of at most ${MAX_DOM_CONTEXT} characters`);
    }
    out.context = { before: c.before, after: c.after };
  }
  return out;
}

/**
 * Checks an anchor from the tab. Text files: 1-based `startLine <= endLine`.
 * Rendered web pages: `dom`, lines 0, and for a marked area a `rect` on the element.
 * Markdown figures: lines as for text, plus `figure`, and the marked area's `rect` (none: a comment on the whole figure).
 * PDF and images: a 1-based `page`, lines 0, and for a region a `rect`.
 * `picture` is never taken from the tab: the server sets it.
 */
export function validateAnchor(anchor: unknown): Anchor {
  if (typeof anchor !== "object" || anchor === null) throw new ReviewError(400, "anchor must be an object");
  const a = anchor as Record<string, unknown>;
  if (typeof a.quote !== "string") throw new ReviewError(400, "anchor needs a quote");
  let out: Anchor;
  if (a.dom !== undefined) {
    if (a.startLine !== 0 || a.endLine !== 0) throw new ReviewError(400, "a web page anchor has startLine and endLine 0");
    if (a.page !== undefined || a.figure !== undefined || a.path !== undefined) throw new ReviewError(400, "a web page anchor has no page, figure or path");
    out = { quote: a.quote, startLine: 0, endLine: 0, dom: validateDom(a.dom) };
    if (a.rect !== undefined) out.rect = validateRect(a.rect);
  } else if (a.page !== undefined) {
    if (typeof a.page !== "number" || !Number.isInteger(a.page) || a.page < 1) throw new ReviewError(400, "anchor.page must be a 1-based page number");
    if (a.startLine !== 0 || a.endLine !== 0) throw new ReviewError(400, "a page anchor has startLine and endLine 0");
    if (a.figure !== undefined) throw new ReviewError(400, "a page anchor has no figure");
    out = { quote: a.quote, startLine: 0, endLine: 0, page: a.page };
    if (a.rect !== undefined) out.rect = validateRect(a.rect);
  } else {
    const isLine = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1;
    if (!isLine(a.startLine) || !isLine(a.endLine) || a.endLine < a.startLine) {
      throw new ReviewError(400, "anchor needs a quote and 1-based startLine <= endLine");
    }
    out = { quote: a.quote, startLine: a.startLine, endLine: a.endLine };
    if (a.figure !== undefined) {
      out.figure = validateFigure(a.figure);
      // No rect: a comment on the whole figure.
      if (a.rect !== undefined) out.rect = validateRect(a.rect);
    } else if (a.rect !== undefined) throw new ReviewError(400, "anchor.rect needs a page or a figure");
  }
  if ("hint" in a) out.hint = a.hint;
  return out;
}

/**
 * Checks an anchor from the tab on a diff review against the diff on screen.
 * A whole-file comment: `{ path, quote: "", startLine: 0, endLine: 0 }`.
 * A line comment: `path`, `side` and 1-based lines that are all in the
 * file's hunks on that side. The server sets `quote` (the exact lines) and
 * `context` from the diff; the tab's own values are ignored. `hint` is kept.
 */
export function validateDiffAnchor(anchor: unknown, files: readonly AnchorFile[]): Anchor {
  if (typeof anchor !== "object" || anchor === null) throw new ReviewError(400, "anchor must be an object");
  const a = anchor as Record<string, unknown>;
  if (typeof a.path !== "string" || a.path === "") throw new ReviewError(400, "a diff anchor needs the file's path");
  if (a.page !== undefined || a.rect !== undefined) throw new ReviewError(400, "a diff anchor has no page or rect");
  const file = files.find((f) => f.path === a.path);
  if (!file) throw new ReviewError(400, `${a.path} isn't in this diff`);
  let out: Anchor;
  if (a.startLine === 0 && a.endLine === 0 && a.side === undefined) {
    out = { quote: "", startLine: 0, endLine: 0, path: file.path };
  } else {
    if (a.side !== "old" && a.side !== "new") throw new ReviewError(400, 'a line comment on a diff needs side "old" or "new"');
    const isLine = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1;
    if (!isLine(a.startLine) || !isLine(a.endLine) || a.endLine < a.startLine) {
      throw new ReviewError(400, "a line comment on a diff needs 1-based startLine <= endLine");
    }
    if (file.binary) throw new ReviewError(400, `${file.path} is binary: comment on the whole file`);
    const reading = readAnchor(patchSideLines(file.patch, a.side), a.startLine, a.endLine);
    if (!reading) throw new ReviewError(400, `lines ${a.startLine}-${a.endLine} (${a.side}) of ${file.path} aren't all in the diff`);
    out = { quote: reading.text, startLine: a.startLine, endLine: a.endLine, path: file.path, side: a.side, context: reading.context };
  }
  if ("hint" in a) out.hint = a.hint;
  return out;
}

/** Your message: a draft, or sent at once when it tags @agent. */
function yourMessage(state: ReviewState, text: string): Message {
  const tagged = mentionsAgent(text);
  const message: Message = {
    id: newMessageId(state),
    author: "you",
    text,
    createdAt: new Date().toISOString(),
    status: tagged ? "sent" : "draft",
    mentionsAgent: tagged,
  };
  if (tagged) message.round = state.round;
  return message;
}

/**
 * An @agent message takes your run with it: every draft in the thread after
 * the agent's last message goes out now, stamped with the round in progress,
 * so the agent reads all you wrote since it last spoke. Drafts before the
 * agent's last message, and drafts in other threads, wait for Submit.
 */
function sendRun(state: ReviewState, thread: Thread): void {
  let start = 0;
  thread.messages.forEach((m, i) => {
    if (m.author === "agent") start = i + 1;
  });
  for (const m of thread.messages.slice(start)) {
    if (m.status !== "draft") continue;
    m.status = "sent";
    m.round = state.round;
  }
}

export interface YourMessageResult {
  thread: Thread;
  /** The message tags @agent: the agent must answer now. */
  question: boolean;
}

/**
 * A cut needs text to strike: an anchor on lines or PDF text with a non-empty
 * quote. Not the whole file, not a marked area or a figure, and on a diff only
 * new-side lines (the file as it is now: an old-side line is already gone).
 */
function checkCutAnchor(anchor: Anchor | null): void {
  if (anchor === null) throw new ReviewError(400, "a cut needs a passage: it can't take the whole file");
  if (anchor.rect !== undefined || anchor.figure !== undefined) throw new ReviewError(400, "a cut takes text, not a marked area or a figure");
  if (anchor.quote.trim() === "") throw new ReviewError(400, "a cut needs the passage to remove (a non-empty quote)");
  if (anchor.path !== undefined && anchor.side !== "new") throw new ReviewError(400, "a cut on a diff takes new-side lines");
}

/** A cut's note: optional, so "" is fine (whitespace only counts as ""). */
function cutNote(text: unknown): string {
  if (typeof text !== "string") throw new ReviewError(400, "text must be a string");
  return text.trim() === "" ? "" : text;
}

/** The note a cut opens with: its first message. It may be empty. */
const isCutNote = (thread: Thread, message: Message): boolean => thread.kind === "cut" && thread.messages[0] === message;

/**
 * `check` validates a non-null anchor: `validateAnchor` for files; the server passes `validateDiffAnchor` for diffs.
 * `cut`: start a cut (remove the passage) instead of a comment; its note (`text`) may be "".
 */
export function createThread(
  state: ReviewState,
  anchor: unknown,
  text: unknown,
  check: (anchor: unknown) => Anchor = validateAnchor,
  cut: unknown = false,
): YourMessageResult {
  if (typeof cut !== "boolean") throw new ReviewError(400, "cut must be a boolean");
  const body = cut ? cutNote(text) : cleanText(text);
  const checked = anchor === null ? null : check(anchor);
  if (cut) checkCutAnchor(checked);
  const thread: Thread = {
    id: newThreadId(state),
    ...(cut ? { kind: "cut" as const } : {}),
    anchor: checked,
    state: "open",
    lost: false,
    messages: [],
  };
  const message = yourMessage(state, body);
  thread.messages.push(message);
  state.threads.push(thread);
  return { thread, question: message.mentionsAgent };
}

/** Sets a thread's state. Resolving records who did it; reopening clears that. */
function setThreadState(thread: Thread, next: "open" | "resolved", by: Author): void {
  thread.state = next;
  if (next === "resolved") thread.resolvedBy = by;
  else delete thread.resolvedBy;
}

/** Your reply. Reopens a resolved thread. With @agent, your drafts since the agent's last message go with it. */
export function replyToThread(state: ReviewState, threadId: string, text: unknown): YourMessageResult {
  const body = cleanText(text);
  const thread = findThread(state, threadId);
  const message = yourMessage(state, body);
  thread.messages.push(message);
  if (message.mentionsAgent) sendRun(state, thread);
  setThreadState(thread, "open", "you");
  return { thread, question: message.mentionsAgent };
}

export function updateThread(state: ReviewState, threadId: string, patch: unknown): Thread {
  if (typeof patch !== "object" || patch === null) throw new ReviewError(400, "body must be an object");
  const p = patch as Record<string, unknown>;
  const thread = findThread(state, threadId);
  if (p.state !== undefined && p.state !== "open" && p.state !== "resolved") {
    throw new ReviewError(400, 'state must be "open" or "resolved"');
  }
  if (p.lost !== undefined && typeof p.lost !== "boolean") throw new ReviewError(400, "lost must be a boolean");
  const anchor = p.anchor === undefined ? undefined : validateAnchor(p.anchor);
  if (p.state !== undefined) setThreadState(thread, p.state, "you");
  if (anchor !== undefined) {
    if (thread.anchor === null) throw new ReviewError(400, "a whole-file thread has no anchor to move");
    // The picture stays with the thread: a re-attach moves the anchor, not what you marked.
    if (thread.anchor.picture !== undefined) anchor.picture = thread.anchor.picture;
    thread.anchor = anchor;
  }
  if (p.lost !== undefined) thread.lost = p.lost;
  return thread;
}

/**
 * A moved mark brings a new picture (PATCH /api/threads/:id with `picture`).
 * Only on a region thread that's still all your drafts: what the agent has
 * seen stays put.
 */
export function checkPictureMove(state: ReviewState, threadId: string, anchor: unknown): void {
  const thread = findThread(state, threadId);
  if (!thread.anchor?.rect || thread.messages.some((m) => m.status !== "draft")) {
    throw new ReviewError(409, "only a draft region comment's marks can move");
  }
  if (typeof anchor !== "object" || anchor === null || (anchor as Record<string, unknown>).rect === undefined) {
    throw new ReviewError(400, "a picture goes with a region comment (anchor.rect)");
  }
}

function draftOrRefuse(state: ReviewState, messageId: string): { thread: Thread; message: Message } {
  const found = findMessage(state, messageId);
  if (found.message.status !== "draft") throw new ReviewError(409, "only drafts can be changed");
  return found;
}

/**
 * Edits a draft. An edit that adds @agent sends the message at once, like a
 * new @agent message would (`question: true`), and your other drafts in the
 * thread since the agent's last message with it.
 */
export function editDraft(state: ReviewState, messageId: string, text: unknown): YourMessageResult {
  const { thread, message } = draftOrRefuse(state, messageId);
  const body = isCutNote(thread, message) ? cutNote(text) : cleanText(text);
  message.text = body;
  if (mentionsAgent(body)) {
    message.mentionsAgent = true;
    message.status = "sent";
    message.round = state.round;
    sendRun(state, thread);
    return { thread, question: true };
  }
  return { thread, question: false };
}

/** Deletes a draft. Returns the thread, or null when it was left empty and deleted too. */
export function deleteDraft(state: ReviewState, messageId: string): Thread | null {
  const { thread, message } = draftOrRefuse(state, messageId);
  thread.messages = thread.messages.filter((m) => m !== message);
  if (thread.messages.length === 0) {
    state.threads = state.threads.filter((t) => t !== thread);
    return null;
  }
  return thread;
}

/**
 * Clear resolved: deletes every clearable thread (resolved, no drafts), or,
 * with `threadIds`, only those of them. Returns the threads it deleted; the
 * caller removes their pictures.
 */
export function clearResolved(state: ReviewState, threadIds: unknown = undefined): Thread[] {
  if (threadIds !== undefined && (!Array.isArray(threadIds) || !threadIds.every((id) => typeof id === "string"))) {
    throw new ReviewError(400, "threadIds must be an array of thread ids");
  }
  const only = threadIds === undefined ? null : new Set<string>(threadIds);
  const removed = state.threads.filter((t) => isClearable(t) && (only === null || only.has(t.id)));
  if (removed.length > 0) state.threads = state.threads.filter((t) => !removed.includes(t));
  return removed;
}

export type SubmitResult = { outcome: "submitted"; closedRound: number } | { outcome: "finished" };

/** Submit: sends the drafts and closes the round, or finishes the review. 409 when there's nothing to do. */
export function submit(state: ReviewState): SubmitResult {
  if (!canSubmit(state)) throw new ReviewError(409, "nothing to submit: no drafts, and some threads are still open");
  const drafts = state.threads.flatMap((t) => t.messages.filter((m) => m.status === "draft"));
  if (drafts.length === 0) {
    state.finished = true;
    return { outcome: "finished" };
  }
  const closedRound = state.round;
  for (const m of drafts) {
    m.status = "sent";
    m.round = closedRound;
  }
  state.round = closedRound + 1;
  return { outcome: "submitted", closedRound };
}

/**
 * The agent's reply, sent with the round in progress. With `resolve`, it also
 * resolves the thread (`resolvedBy: "agent"`); without it, the thread's
 * open/resolved state stays as it is.
 */
export function addAgentReply(state: ReviewState, threadId: unknown, text: unknown, resolve: unknown = false): Thread {
  if (typeof threadId !== "string") throw new ReviewError(400, "threadId must be a string");
  if (typeof resolve !== "boolean") throw new ReviewError(400, "resolve must be a boolean");
  const body = cleanText(text);
  const thread = findThread(state, threadId);
  thread.messages.push({
    id: newMessageId(state),
    author: "agent",
    text: body,
    createdAt: new Date().toISOString(),
    status: "sent",
    mentionsAgent: false,
    round: state.round,
  });
  if (resolve) setThreadState(thread, "resolved", "agent");
  return thread;
}
