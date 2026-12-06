// The tab's outbox. Every change you make goes through it, in order. While
// the server is up it drains at once; while the agent is working (no server)
// it waits in localStorage and replays when the next `roast` starts.
//
// Pure: no fetch, no DOM. `flushQueue` takes the sender as an argument.

import { mentionsAgent, type Anchor, type Message, type ReviewState, type Thread } from "../../../src/shared/types.ts";
import { isClearable, type ClearResolvedResponse, type SubmitResponse, type ThreadResponse, type UpdateThreadRequest } from "../../../src/shared/api.ts";
import { linesOf, locate, type Hint } from "./anchor.ts";
import type { DocModel } from "./docModel.ts";

export type Op =
  | { kind: "create"; opId: string; threadId: string; messageId: string; anchor: Anchor | null; text: string; at: string; picture?: string; cut?: true }
  | { kind: "reply"; opId: string; threadId: string; messageId: string; text: string; at: string }
  | { kind: "update"; opId: string; threadId: string; body: UpdateThreadRequest }
  | { kind: "edit"; opId: string; messageId: string; text: string }
  | { kind: "delete"; opId: string; messageId: string }
  | { kind: "submit"; opId: string }
  /** Clear resolved: the threads you saw resolved. Any of them reopened or drafted on by then stays. */
  | { kind: "clear"; opId: string; threadIds: string[] };

/** Ids the tab makes up for threads and messages that the server hasn't seen yet. */
export const isTempId = (id: string) => id.startsWith("tmp_");

/**
 * Add an op. Edits and deletes of messages still in the queue change or drop
 * the queued op instead, and deleting a queued thread's first message drops
 * everything queued for that thread. Moving the marks of a queued comment
 * changes its anchor and picture.
 */
export function enqueue(ops: readonly Op[], op: Op): Op[] {
  if ((op.kind === "edit" || op.kind === "delete") && isTempId(op.messageId)) {
    const origin = ops.find((o) => (o.kind === "create" || o.kind === "reply") && o.messageId === op.messageId);
    if (!origin) return [...ops];
    if (op.kind === "edit") return ops.map((o) => (o === origin ? { ...o, text: op.text } : o));
    if (origin.kind === "create") {
      return ops.filter((o) => o !== origin && !("threadId" in o && o.threadId === origin.threadId));
    }
    return ops.filter((o) => o !== origin);
  }
  // Marks moved on a comment still in the queue: the comment goes out with them.
  // (A web page's marked area may have no picture: the page couldn't take one.)
  if (op.kind === "update" && op.body.anchor && (op.body.picture || op.body.anchor.dom) && isTempId(op.threadId)) {
    const origin = ops.find((o) => o.kind === "create" && o.threadId === op.threadId);
    if (!origin) return [...ops];
    const picture = op.body.picture;
    return ops.map((o) => {
      if (o !== origin || o.kind !== "create") return o;
      const { picture: _old, ...rest } = o;
      return picture ? { ...rest, anchor: op.body.anchor!, picture } : { ...rest, anchor: op.body.anchor! };
    });
  }
  return [...ops, op];
}

/**
 * Point queued new comments at the current version of the file before they
 * go out, so the agent gets today's line numbers. A quote that's gone keeps
 * its old anchor; the next re-attach marks that thread lost.
 */
export function retargetQueued(model: DocModel, ops: readonly Op[]): Op[] {
  let changed = false;
  const next = ops.map((o) => {
    if (o.kind !== "create" || !o.anchor || o.anchor.figure || o.anchor.dom) return o; // a figure's lines come from the figure; a page's threads have none
    const span = locate(model, o.anchor);
    if (!span) return o;
    const anchor: Anchor = { quote: o.anchor.quote, ...linesOf(model, span), hint: { v: 1, start: span.start, end: span.end } satisfies Hint };
    if (JSON.stringify(anchor) === JSON.stringify(o.anchor)) return o;
    changed = true;
    return { ...o, anchor };
  });
  return changed ? next : [...ops];
}

/** Swap temporary ids for the server's ids in the ops still queued. */
export function remapIds(ops: readonly Op[], ids: ReadonlyMap<string, string>): Op[] {
  const m = (id: string) => ids.get(id) ?? id;
  return ops.map((o) => {
    switch (o.kind) {
      case "create":
        return o;
      case "reply":
        return { ...o, threadId: m(o.threadId) };
      case "update":
        return { ...o, threadId: m(o.threadId) };
      case "edit":
      case "delete":
        return { ...o, messageId: m(o.messageId) };
      case "submit":
        return o;
      case "clear":
        return { ...o, threadIds: o.threadIds.map(m) };
    }
  });
}

export interface QueuedView {
  state: ReviewState;
  /** Thread and message ids with a change still queued. */
  pending: Set<string>;
  submitQueued: boolean;
}

function message(id: string, text: string, at: string): Message {
  const ask = mentionsAgent(text);
  return { id, author: "you", text, createdAt: at, status: ask ? "sent" : "draft", mentionsAgent: ask };
}

/** An @agent message takes your drafts in the thread since the agent's last message with it (as the server does). */
function sendRun(t: Thread): void {
  let start = 0;
  t.messages.forEach((m, i) => {
    if (m.author === "agent") start = i + 1;
  });
  t.messages = t.messages.map((m, i) => (i >= start && m.status === "draft" ? { ...m, status: "sent" } : m));
}

/** The review as it will be once the queue has gone through: what the tab shows. */
export function applyOps(base: ReviewState, ops: readonly Op[]): QueuedView {
  const threads: Thread[] = base.threads.map((t) => ({ ...t, messages: [...t.messages] }));
  let finished = base.finished;
  const pending = new Set<string>();
  let submitQueued = false;
  const findMsg = (id: string) => {
    for (const t of threads) {
      const k = t.messages.findIndex((m) => m.id === id);
      if (k !== -1) return { t, k };
    }
    return null;
  };

  for (const op of ops) {
    switch (op.kind) {
      case "create":
        threads.push({ id: op.threadId, ...(op.cut ? { kind: "cut" as const } : {}), anchor: op.anchor, state: "open", lost: false, messages: [message(op.messageId, op.text, op.at)] });
        pending.add(op.threadId).add(op.messageId);
        break;
      case "reply": {
        const t = threads.find((x) => x.id === op.threadId);
        if (!t) break;
        t.messages.push(message(op.messageId, op.text, op.at));
        if (mentionsAgent(op.text)) sendRun(t);
        t.state = "open";
        delete t.resolvedBy;
        pending.add(op.messageId);
        break;
      }
      case "update": {
        const t = threads.find((x) => x.id === op.threadId);
        if (!t) break;
        if (op.body.state) {
          t.state = op.body.state;
          if (op.body.state === "resolved") t.resolvedBy = "you";
          else delete t.resolvedBy;
        }
        if (op.body.anchor) t.anchor = op.body.anchor;
        if (op.body.lost !== undefined) t.lost = op.body.lost;
        pending.add(op.threadId);
        break;
      }
      case "edit": {
        const hit = findMsg(op.messageId);
        if (!hit) break;
        // An edit that adds @agent sends the draft at once, and your run with it.
        const ask = mentionsAgent(op.text);
        const old = hit.t.messages[hit.k]!;
        const sends = ask && old.status === "draft";
        hit.t.messages[hit.k] = { ...old, text: op.text, ...(sends ? { status: "sent", mentionsAgent: true } : {}) };
        if (sends) sendRun(hit.t);
        pending.add(op.messageId);
        break;
      }
      case "delete": {
        const hit = findMsg(op.messageId);
        if (!hit) break;
        hit.t.messages.splice(hit.k, 1);
        if (hit.t.messages.length === 0) threads.splice(threads.indexOf(hit.t), 1);
        break;
      }
      case "clear": {
        const ids = new Set(op.threadIds);
        for (let k = threads.length - 1; k >= 0; k--) {
          const t = threads[k]!;
          if (ids.has(t.id) && isClearable(t)) threads.splice(k, 1);
        }
        break;
      }
      case "submit": {
        submitQueued = true;
        const drafts = threads.some((t) => t.messages.some((m) => m.status === "draft"));
        if (!drafts && threads.every((t) => t.state === "resolved")) finished = true;
        for (const t of threads) t.messages = t.messages.map((m) => (m.status === "draft" ? { ...m, status: "sent" } : m));
        break;
      }
    }
  }
  return { state: { ...base, threads, finished }, pending, submitQueued };
}

/** One line per queued op, for the "queued" list. */
export function describeOp(op: Op): string {
  const clip = (s: string) => (s.length > 48 ? s.slice(0, 47) + "…" : s);
  switch (op.kind) {
    case "create":
      if (mentionsAgent(op.text)) return `Ask the agent: “${clip(op.text)}”`;
      return op.cut ? `Cut: “${clip(op.anchor?.quote.replace(/\s+/g, " ").trim() ?? "")}”` : `New comment: “${clip(op.text)}”`;
    case "reply":
      return mentionsAgent(op.text) ? `Ask the agent: “${clip(op.text)}”` : `Reply: “${clip(op.text)}”`;
    case "update":
      if (op.body.state === "resolved") return "Resolve a thread";
      if (op.body.state === "open") return "Reopen a thread";
      if (op.body.picture || (op.body.anchor?.dom && op.body.anchor.rect)) return "Move a mark";
      return "Re-attach a thread";
    case "edit":
      return mentionsAgent(op.text) ? `Ask the agent: “${clip(op.text)}”` : `Edit a draft: “${clip(op.text)}”`;
    case "delete":
      return "Delete a draft";
    case "submit":
      return "Submit";
    case "clear":
      return `Clear ${op.threadIds.length} resolved thread${op.threadIds.length === 1 ? "" : "s"}`;
  }
}

// ---- sending ----

/** A request that reached the server and got an error status back. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type OpResult = ThreadResponse | SubmitResponse | ClearResolvedResponse | { rev: number; thread: null };

export interface FlushResult {
  sent: number;
  /** An op that ends the server's wait went through; the rest waits for the next session. */
  waitEnded: boolean;
  /** Stopped because the server didn't answer: the rest waits. */
  offline: boolean;
  /** Ops the server refused (4xx), with its reason. They're dropped. */
  refused: { op: Op; reason: string }[];
  submitOutcome: SubmitResponse["outcome"] | null;
}

/** The op ends the server's wait when it lands: Submit, or anything that tags @agent. */
export function endsWait(op: Op): boolean {
  if (op.kind === "submit") return true;
  return (op.kind === "create" || op.kind === "reply" || op.kind === "edit") && mentionsAgent(op.text);
}

/**
 * A create or reply changed in the queue while it was on its way (enqueue
 * folds an edit into it, or drops it for a delete): what went out is stale,
 * so the change follows it under the server's message id. A cut undone or
 * noted the moment it's made needs this.
 */
function lateChanges(sent: Op, now: Op | undefined, ids: ReadonlyMap<string, string>): Op[] {
  if (sent.kind !== "create" && sent.kind !== "reply") return [];
  const messageId = ids.get(sent.messageId);
  if (!messageId) return [];
  if (!now) return [{ kind: "delete", opId: tempId("o"), messageId }];
  if ((now.kind === "create" || now.kind === "reply") && now.text !== sent.text) return [{ kind: "edit", opId: tempId("o"), messageId, text: now.text }];
  return [];
}

/**
 * Send queued ops in order, oldest first. A network failure or a 5xx stops the
 * run and keeps the rest (a server whose wait has ended answers changes with
 * 503: the agent is working); a 4xx drops that op. A run also stops right
 * after an op that ends the wait, since the server takes no more changes. After a create or reply, later
 * ops that point at its temporary ids are rewritten to the server's ids.
 *
 * `read` and `write` give the live queue, so ops added while a request is in
 * flight are kept (and remapped too). `onIds` hears of each swap first, so the
 * tab can follow a thread it shows from its temporary id to the server's.
 */
export async function flushQueue(
  read: () => readonly Op[],
  write: (ops: Op[]) => void,
  send: (op: Op) => Promise<OpResult>,
  /** Told each temporary id the server replaced, and with what. */
  onIds?: (ids: ReadonlyMap<string, string>) => void,
): Promise<FlushResult> {
  const result: FlushResult = { sent: 0, waitEnded: false, offline: false, refused: [], submitOutcome: null };
  const without = (op: Op) => read().filter((o) => o.opId !== op.opId);
  for (let op = read()[0]; op; op = read()[0]) {
    let res: OpResult;
    try {
      res = await send(op);
    } catch (err) {
      if (err instanceof HttpError && err.status >= 400 && err.status < 500) {
        result.refused.push({ op, reason: err.message });
        write(without(op));
        continue;
      }
      result.offline = true;
      break;
    }
    result.sent++;
    const ids = new Map<string, string>();
    if ((op.kind === "create" || op.kind === "reply") && "thread" in res && res.thread) {
      if (op.kind === "create") ids.set(op.threadId, res.thread.id);
      const mine = res.thread.messages.filter((m) => m.author === "you");
      const last = mine[mine.length - 1];
      if (last) ids.set(op.messageId, last.id);
    }
    if ("outcome" in res) result.submitOutcome = res.outcome;
    if (ids.size > 0) onIds?.(ids);
    const rest = ids.size > 0 ? remapIds(without(op), ids) : without(op);
    write([...lateChanges(op, read().find((o) => o.opId === op.opId), ids), ...rest]);
    if (endsWait(op)) {
      result.waitEnded = true;
      break;
    }
  }
  return result;
}

// ---- persistence ----

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function loadQueue(store: KeyValueStore | null, key: string): Op[] {
  try {
    const raw = store?.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed.filter((o) => typeof o === "object" && o !== null && "kind" in o && "opId" in o) as Op[]) : [];
  } catch {
    return [];
  }
}

export function saveQueue(store: KeyValueStore | null, key: string, ops: readonly Op[]): void {
  try {
    if (ops.length === 0) store?.removeItem(key);
    else store?.setItem(key, JSON.stringify(ops));
  } catch {
    // Storage full or blocked: the queue still lives in memory for this tab.
  }
}

let counter = 0;
/** A temporary id: `tmp_` + a prefix + something unique enough for one tab. */
export function tempId(prefix: string): string {
  counter = (counter + 1) % 1e6;
  return `tmp_${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
