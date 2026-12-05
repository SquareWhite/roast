// The review rules: what each action does to the state. The server and
// `roast reply` (when no server is up) both go through these. Each function
// mutates the state it gets; callers save it.

import { canSubmit } from "../shared/api.ts";
import { mentionsAgent, type Anchor, type Author, type Message, type ReviewState, type Thread } from "../shared/types.ts";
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

export function validateAnchor(anchor: unknown): Anchor {
  if (typeof anchor !== "object" || anchor === null) throw new ReviewError(400, "anchor must be an object");
  const a = anchor as Record<string, unknown>;
  const isLine = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1;
  if (typeof a.quote !== "string" || !isLine(a.startLine) || !isLine(a.endLine) || a.endLine < a.startLine) {
    throw new ReviewError(400, "anchor needs a quote and 1-based startLine <= endLine");
  }
  const out: Anchor = { quote: a.quote, startLine: a.startLine, endLine: a.endLine };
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

export interface YourMessageResult {
  thread: Thread;
  /** The message tags @agent: the agent must answer now. */
  question: boolean;
}

export function createThread(state: ReviewState, anchor: unknown, text: unknown): YourMessageResult {
  const body = cleanText(text);
  const thread: Thread = {
    id: newThreadId(state),
    anchor: anchor === null ? null : validateAnchor(anchor),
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

/** Your reply. Reopens a resolved thread. */
export function replyToThread(state: ReviewState, threadId: string, text: unknown): YourMessageResult {
  const body = cleanText(text);
  const thread = findThread(state, threadId);
  const message = yourMessage(state, body);
  thread.messages.push(message);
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
    thread.anchor = anchor;
  }
  if (p.lost !== undefined) thread.lost = p.lost;
  return thread;
}

function draftOrRefuse(state: ReviewState, messageId: string): { thread: Thread; message: Message } {
  const found = findMessage(state, messageId);
  if (found.message.status !== "draft") throw new ReviewError(409, "only drafts can be changed");
  return found;
}

/**
 * Edits a draft. An edit that adds @agent sends the message at once, like a
 * new @agent message would (`question: true`).
 */
export function editDraft(state: ReviewState, messageId: string, text: unknown): YourMessageResult {
  const body = cleanText(text);
  const { thread, message } = draftOrRefuse(state, messageId);
  message.text = body;
  if (mentionsAgent(body)) {
    message.mentionsAgent = true;
    message.status = "sent";
    message.round = state.round;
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
