import { test } from "node:test";
import assert from "node:assert/strict";
import type { Message, ReviewState, Thread } from "../src/shared/types.ts";
import { canSubmit } from "../src/shared/api.ts";
import {
  applyOps,
  describeOp,
  endsWait,
  enqueue,
  flushQueue,
  HttpError,
  loadQueue,
  retargetQueued,
  saveQueue,
  type KeyValueStore,
  type Op,
  type OpResult,
} from "../ui/src/lib/queue.ts";
import { buildDocModel } from "../ui/src/lib/docModel.ts";
import { anchorFor, findQuote } from "../ui/src/lib/anchor.ts";

const AT = "2026-01-01T00:00:00Z";

function base(threads: Thread[] = []): ReviewState {
  return { version: 1, file: "spec.md", round: 1, finished: false, threads };
}

const sentThread: Thread = {
  id: "c_aaaa",
  anchor: null,
  state: "open",
  lost: false,
  messages: [{ id: "m_aaaaaaaa", author: "you", text: "Hi", createdAt: AT, status: "sent", mentionsAgent: false, round: 1 }],
};

const create = (n: number, text: string): Op => ({
  kind: "create",
  opId: `o${n}`,
  threadId: `tmp_c${n}`,
  messageId: `tmp_m${n}`,
  anchor: null,
  text,
  at: AT,
});

test("queued ops show as if they had gone through", () => {
  let ops: Op[] = [];
  ops = enqueue(ops, create(1, "A draft"));
  ops = enqueue(ops, create(2, "@agent quick question"));
  ops = enqueue(ops, { kind: "update", opId: "o3", threadId: "c_aaaa", body: { state: "resolved" } });
  const view = applyOps(base([sentThread]), ops);
  assert.equal(view.state.threads.length, 3);
  assert.equal(view.state.threads[0]!.state, "resolved");
  assert.equal(view.state.threads[1]!.messages[0]!.status, "draft");
  assert.equal(view.state.threads[2]!.messages[0]!.status, "sent");
  assert.equal(view.state.threads[2]!.messages[0]!.mentionsAgent, true);
  assert.ok(view.pending.has("tmp_c1") && view.pending.has("c_aaaa"));
  assert.equal(canSubmit(view.state), true);
});

test("editing or deleting a queued message changes the queue instead of adding to it", () => {
  let ops: Op[] = [create(1, "First")];
  ops = enqueue(ops, { kind: "reply", opId: "o2", threadId: "tmp_c1", messageId: "tmp_m2", text: "Second", at: AT });
  ops = enqueue(ops, { kind: "edit", opId: "o3", messageId: "tmp_m1", text: "First, edited" });
  assert.equal(ops.length, 2);
  assert.equal((ops[0] as { text: string }).text, "First, edited");
  // Deleting the thread's first queued message drops everything for that thread.
  ops = enqueue(ops, { kind: "delete", opId: "o4", messageId: "tmp_m1" });
  assert.deepEqual(ops, []);
});

test("a queued Submit sends drafts in the view, or finishes when all is resolved", () => {
  const resolved: Thread = { ...sentThread, state: "resolved" };
  const view = applyOps(base([resolved]), [{ kind: "submit", opId: "o1" }]);
  assert.equal(view.state.finished, true);
  assert.equal(view.submitQueued, true);
  const withDraft = applyOps(base(), [create(1, "draft"), { kind: "submit", opId: "o2" }]);
  assert.equal(withDraft.state.threads[0]!.messages[0]!.status, "sent");
  assert.equal(withDraft.state.finished, false);
});

test("queued resolve, reopen and reply track resolvedBy like the server does", () => {
  const byAgent: Thread = { ...sentThread, state: "resolved", resolvedBy: "agent" };
  const reopened = applyOps(base([byAgent]), [{ kind: "update", opId: "o1", threadId: "c_aaaa", body: { state: "open" } }]);
  assert.equal(reopened.state.threads[0]!.state, "open");
  assert.equal("resolvedBy" in reopened.state.threads[0]!, false);
  assert.equal(byAgent.resolvedBy, "agent", "the base state isn't touched");

  const replied = applyOps(base([byAgent]), [{ kind: "reply", opId: "o1", threadId: "c_aaaa", messageId: "tmp_m1", text: "Not quite", at: AT }]);
  assert.equal(replied.state.threads[0]!.state, "open");
  assert.equal("resolvedBy" in replied.state.threads[0]!, false);

  const mine = applyOps(base([sentThread]), [{ kind: "update", opId: "o1", threadId: "c_aaaa", body: { state: "resolved" } }]);
  assert.equal(mine.state.threads[0]!.resolvedBy, "you");

  const moved = applyOps(base([byAgent]), [{ kind: "update", opId: "o1", threadId: "c_aaaa", body: { lost: true } }]);
  assert.equal(moved.state.threads[0]!.resolvedBy, "agent", "a re-anchor leaves it alone");
});

function fakeServer() {
  let n = 0;
  const seen: Op[] = [];
  const send = async (op: Op): Promise<OpResult> => {
    seen.push(op);
    if (op.kind === "create") {
      n++;
      const thread: Thread = {
        id: `c_000${n}`,
        anchor: op.anchor,
        state: "open",
        lost: false,
        messages: [{ id: `m_0000000${n}`, author: "you", text: op.text, createdAt: AT, status: "draft", mentionsAgent: false }],
      };
      return { rev: n, thread };
    }
    if (op.kind === "submit") return { rev: 99, outcome: "submitted" };
    return { rev: n, thread: null };
  };
  return { send, seen };
}

test("replay goes in order and swaps temporary ids for the server's", async () => {
  const { send, seen } = fakeServer();
  const ops: Op[] = [
    create(1, "First"),
    { kind: "reply", opId: "o2", threadId: "tmp_c1", messageId: "tmp_m2", text: "More", at: AT },
    { kind: "update", opId: "o3", threadId: "tmp_c1", body: { state: "resolved" } },
    { kind: "submit", opId: "o4" },
  ];
  let queue = ops;
  const progress: number[] = [];
  const res = await flushQueue(
    () => queue,
    (rest) => {
      queue = rest;
      progress.push(rest.length);
    },
    send,
  );
  assert.equal(res.sent, 4);
  assert.deepEqual(queue, []);
  assert.equal(res.offline, false);
  assert.equal(res.submitOutcome, "submitted");
  assert.deepEqual(progress, [3, 2, 1, 0]);
  assert.deepEqual(seen.map((o) => o.kind), ["create", "reply", "update", "submit"]);
  assert.equal((seen[1] as { threadId: string }).threadId, "c_0001");
  assert.equal((seen[2] as { threadId: string }).threadId, "c_0001");
});

test("a network failure stops replay and keeps the rest; a 4xx drops only that op", async () => {
  let calls = 0;
  const send = async (op: Op): Promise<OpResult> => {
    calls++;
    if (op.opId === "o1") throw new HttpError(409, "nothing to send");
    if (op.opId === "o3") throw new TypeError("Failed to fetch");
    return { rev: 1, thread: null };
  };
  const ops: Op[] = [
    { kind: "submit", opId: "o1" },
    { kind: "update", opId: "o2", threadId: "c_aaaa", body: { state: "open" } },
    { kind: "update", opId: "o3", threadId: "c_aaaa", body: { state: "resolved" } },
    { kind: "submit", opId: "o4" },
  ];
  let queue = ops;
  const res = await flushQueue(() => queue, (rest) => (queue = rest), send);
  assert.equal(calls, 3);
  assert.equal(res.offline, true);
  assert.deepEqual(res.refused.map((r) => [r.op.opId, r.reason]), [["o1", "nothing to send"]]);
  assert.deepEqual(queue.map((o) => o.opId), ["o3", "o4"]);
});

test("ops queued while a request is in flight are kept and remapped", async () => {
  let queue: Op[] = [create(1, "First")];
  const send = async (op: Op): Promise<OpResult> => {
    if (op.kind === "create") {
      // You reply to the new thread while its create is on the wire.
      queue = enqueue(queue, { kind: "reply", opId: "o2", threadId: "tmp_c1", messageId: "tmp_m2", text: "Also", at: AT });
      return {
        rev: 1,
        thread: {
          id: "c_0001",
          anchor: null,
          state: "open",
          lost: false,
          messages: [{ id: "m_00000001", author: "you", text: "First", createdAt: AT, status: "draft", mentionsAgent: false }],
        },
      };
    }
    assert.equal((op as { threadId: string }).threadId, "c_0001");
    return { rev: 2, thread: null };
  };
  const res = await flushQueue(() => queue, (rest) => (queue = rest), send);
  assert.equal(res.sent, 2);
  assert.deepEqual(queue, []);
});

test("a note or an undo while a cut's create is in flight follows it under the server's id", async () => {
  const reply: OpResult = {
    rev: 1,
    thread: { id: "c_0001", kind: "cut", anchor: null, state: "open", lost: false, messages: [{ id: "m_00000001", author: "you", text: "", createdAt: AT, status: "draft", mentionsAgent: false }] },
  };
  const run = async (change: Op) => {
    let queue: Op[] = [{ kind: "create", opId: "o1", threadId: "tmp_c1", messageId: "tmp_m1", anchor: null, text: "", at: AT, cut: true }];
    const seen: Op[] = [];
    const send = async (op: Op): Promise<OpResult> => {
      seen.push(op);
      if (op.kind === "create") {
        queue = enqueue(queue, change); // folded into the queued create, which is already on the wire
        return reply;
      }
      return { rev: 2, thread: null };
    };
    await flushQueue(() => queue, (rest) => (queue = rest), send);
    assert.deepEqual(queue, []);
    return seen.slice(1).map((o) => ({ ...o, opId: "x" }));
  };
  assert.deepEqual(await run({ kind: "edit", opId: "o2", messageId: "tmp_m1", text: "Too long." }), [{ kind: "edit", opId: "x", messageId: "m_00000001", text: "Too long." }]);
  assert.deepEqual(await run({ kind: "delete", opId: "o2", messageId: "tmp_m1" }), [{ kind: "delete", opId: "x", messageId: "m_00000001" }]);
});

test("the queue survives a reload, and a broken store doesn't throw", () => {
  const data = new Map<string, string>();
  const store: KeyValueStore = {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
  const ops = [create(1, "Keep me")];
  saveQueue(store, "q", ops);
  assert.deepEqual(loadQueue(store, "q"), ops);
  saveQueue(store, "q", []);
  assert.equal(data.has("q"), false);

  const broken: KeyValueStore = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("full");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  };
  assert.doesNotThrow(() => saveQueue(broken, "q", ops));
  assert.deepEqual(loadQueue(broken, "q"), []);
  data.set("bad", "{not json");
  assert.deepEqual(loadQueue(store, "bad"), []);
});

test("replay stops after an op that ends the wait (Submit or @agent)", async () => {
  const sent: string[] = [];
  const send = async (op: Op): Promise<OpResult> => {
    sent.push(op.opId);
    if (op.kind === "create") {
      const thread: Thread = {
        id: "c_0001",
        anchor: null,
        state: "open",
        lost: false,
        messages: [{ id: "m_00000001", author: "you", text: op.text, createdAt: AT, status: "sent", mentionsAgent: true }],
      };
      return { rev: 1, thread };
    }
    return { rev: 2, thread: null };
  };
  let queue: Op[] = [
    { kind: "update", opId: "o0", threadId: "c_aaaa", body: { state: "resolved" } },
    create(1, "@agent is this right?"),
    { kind: "submit", opId: "o2" },
  ];
  const res = await flushQueue(() => queue, (rest) => (queue = rest), send);
  assert.equal(res.waitEnded, true);
  assert.deepEqual(sent, ["o0", "o1"]);
  assert.deepEqual(queue.map((o) => o.opId), ["o2"]);
  assert.equal(endsWait({ kind: "edit", opId: "x", messageId: "m_1", text: "now @agent" }), true);
  assert.equal(endsWait({ kind: "edit", opId: "x", messageId: "m_1", text: "still a draft" }), false);
});

test("an edit that adds @agent shows the draft as sent", () => {
  const draft: Thread = {
    ...sentThread,
    messages: [{ id: "m_bbbbbbbb", author: "you", text: "Hm", createdAt: AT, status: "draft", mentionsAgent: false }],
  };
  const view = applyOps(base([draft]), [{ kind: "edit", opId: "o1", messageId: "m_bbbbbbbb", text: "Hm @agent?" }]);
  const m = view.state.threads[0]!.messages[0]!;
  assert.equal(m.status, "sent");
  assert.equal(m.mentionsAgent, true);
});

test("queued comments are pointed at the new version of the file before replay", () => {
  const v1 = buildDocModel("Intro.\n\nThe kiln runs hot.");
  const span = findQuote(v1, "runs hot")[0]!;
  const op: Op = { kind: "create", opId: "o1", threadId: "tmp_c1", messageId: "tmp_m1", anchor: anchorFor(v1, span.start, span.end), text: "Too vague", at: AT };
  const v2 = buildDocModel("Intro.\n\nNew paragraph.\n\nThe kiln runs hot.");
  const [moved] = retargetQueued(v2, [op]);
  assert.equal(moved!.kind === "create" && moved!.anchor?.startLine, 5);
  // Gone from the file: left as it was.
  assert.deepEqual(retargetQueued(buildDocModel("Intro."), [op]), [op]);
});

test("a queued marked-area comment keeps its picture through an edit, a retarget and replay", async () => {
  const anchor = { quote: "", startLine: 0, endLine: 0, page: 2, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } };
  const picture = "data:image/png;base64,AAAA";
  let ops: Op[] = enqueue([], { kind: "create", opId: "o1", threadId: "tmp_c1", messageId: "tmp_m1", anchor, text: "Too dark", at: AT, picture });
  ops = enqueue(ops, { kind: "edit", opId: "o2", messageId: "tmp_m1", text: "Far too dark" });
  ops = retargetQueued(buildDocModel(""), ops); // a PDF has no text model: nothing to retarget
  assert.equal(ops.length, 1);
  const op = ops[0]!;
  assert.ok(op.kind === "create" && op.picture === picture && op.text === "Far too dark" && op.anchor === anchor);
  const sent: Op[] = [];
  await flushQueue(
    () => ops,
    (next) => (ops = next),
    async (o) => {
      sent.push(o);
      return { rev: 2, thread: { id: "c_0001", anchor, state: "open", lost: false, messages: [] } } satisfies OpResult;
    },
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.kind === "create" && sent[0]!.picture, picture);
});

test("a web page's queued marked area: a moved mark changes the queued comment, with or without a new picture", () => {
  const dom = { url: "/", selector: "#map" };
  const anchor = { quote: "Map", startLine: 0, endLine: 0, dom, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } };
  const old = "data:image/png;base64,AAAA";
  let ops: Op[] = enqueue([], { kind: "create", opId: "o1", threadId: "tmp_c1", messageId: "tmp_m1", anchor, text: "Bigger", at: AT, picture: old });
  const moved = { ...anchor, dom: { url: "/", selector: "#legend" }, quote: "Legend" };
  ops = enqueue(ops, { kind: "update", opId: "o2", threadId: "tmp_c1", body: { anchor: moved } });
  assert.equal(ops.length, 1);
  assert.ok(ops[0]!.kind === "create" && ops[0]!.anchor === moved && ops[0]!.picture === undefined, "the old picture is of the old place: it goes");
  ops = enqueue(ops, { kind: "update", opId: "o3", threadId: "tmp_c1", body: { anchor, picture: "data:image/png;base64,BBBB" } });
  assert.ok(ops[0]!.kind === "create" && ops[0]!.anchor === anchor && ops[0]!.picture === "data:image/png;base64,BBBB");
  // Sent already: the move goes as its own update, and says what it is.
  const later = enqueue([], { kind: "update", opId: "o4", threadId: "c_0001", body: { anchor: moved } });
  assert.equal(later.length, 1);
  assert.equal(describeOp(later[0]!), "Move a mark");
});

test("a queued @agent reply or edit shows your run in that thread as sent", () => {
  const msg = (id: string, author: "you" | "agent", text: string, status: "draft" | "sent"): Message => ({
    id,
    author,
    text,
    createdAt: AT,
    status,
    mentionsAgent: false,
    ...(status === "sent" ? { round: 1 } : {}),
  });
  const t: Thread = {
    id: "c_bbbb",
    anchor: null,
    state: "open",
    lost: false,
    messages: [msg("m_1", "you", "early", "draft"), msg("m_2", "agent", "hi", "sent"), msg("m_3", "you", "late", "draft"), msg("m_4", "you", "later", "draft")],
  };
  const other: Thread = { ...t, id: "c_cccc", messages: [msg("m_9", "you", "elsewhere", "draft")] };
  const statuses = (s: ReviewState, id: string) => s.threads.find((x) => x.id === id)!.messages.map((m) => m.status);

  const replied = applyOps(base([t, other]), [{ kind: "reply", opId: "o1", threadId: "c_bbbb", messageId: "tmp_m1", text: "@agent", at: AT }]).state;
  assert.deepEqual(statuses(replied, "c_bbbb"), ["draft", "sent", "sent", "sent", "sent"]);
  assert.deepEqual(statuses(replied, "c_cccc"), ["draft"]);

  const edited = applyOps(base([t, other]), [{ kind: "edit", opId: "o1", messageId: "m_3", text: "late @agent" }]).state;
  assert.deepEqual(statuses(edited, "c_bbbb"), ["draft", "sent", "sent", "sent"]);
  assert.deepEqual(statuses(edited, "c_cccc"), ["draft"]);
  assert.equal(t.messages[2]!.status, "draft", "the base state is left alone");
});
