// Clear resolved: the store rule, POST /api/threads/clear-resolved (file and
// diff reviews, pictures included), and the tab's outbox op.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createRoastServer, type DiffReviewOptions } from "../src/server/server.ts";
import { canSubmit, isClearable } from "../src/shared/api.ts";
import { clearResolved, ReviewError } from "../src/store/review.ts";
import { newState, statePathFor } from "../src/store/state.ts";
import type { Anchor, Message, ReviewState, Thread } from "../src/shared/types.ts";
import { applyOps, describeOp, enqueue, remapIds, type Op } from "../ui/src/lib/queue.ts";
import { savePicture } from "../src/store/picture.ts";
import { makePng, readJsonFile, request, tempDir, writeFile } from "./helpers.ts";

let n = 0;
function msg(status: "draft" | "sent", author: "you" | "agent" = "you"): Message {
  return { id: `m_${(n++).toString(16).padStart(8, "0")}`, author, text: "note", createdAt: "2026-01-01T00:00:00.000Z", status, mentionsAgent: false, ...(status === "sent" ? { round: 1 } : {}) };
}
function thread(id: string, state: "open" | "resolved", messages: Message[], anchor: Anchor | null = null): Thread {
  return { id, anchor, state, lost: false, messages, ...(state === "resolved" ? { resolvedBy: "you" as const } : {}) };
}
/** c_0001 resolved, c_0002 open, c_0003 resolved by the agent, c_0004 resolved but holding a draft. */
function mixed(): ReviewState {
  return {
    version: 1,
    file: "spec.md",
    round: 2,
    finished: false,
    threads: [
      thread("c_0001", "resolved", [msg("sent"), msg("sent", "agent")]),
      thread("c_0002", "open", [msg("sent")]),
      { ...thread("c_0003", "resolved", [msg("sent")]), resolvedBy: "agent" },
      thread("c_0004", "resolved", [msg("sent"), msg("draft")]),
    ],
  };
}
const ids = (s: ReviewState) => s.threads.map((t) => t.id);

// ---- store ----

test("store: clears every resolved thread with no drafts; open ones and drafts stay", () => {
  const s = mixed();
  const removed = clearResolved(s);
  assert.deepEqual(removed.map((t) => t.id), ["c_0001", "c_0003"]);
  assert.deepEqual(ids(s), ["c_0002", "c_0004"]);
  // nothing left to clear: a no-op
  assert.deepEqual(clearResolved(s), []);
  assert.deepEqual(ids(s), ["c_0002", "c_0004"]);
});

test("store: threadIds limits it to those; unknown and unclearable ids are skipped", () => {
  const s = mixed();
  const removed = clearResolved(s, ["c_0003", "c_0002", "c_0004", "c_ffff"]);
  assert.deepEqual(removed.map((t) => t.id), ["c_0003"]);
  assert.deepEqual(ids(s), ["c_0001", "c_0002", "c_0004"]);
  assert.deepEqual(clearResolved(s, []), []);
  assert.equal(s.threads.length, 3);
});

test("store: refuses threadIds that aren't a list of ids", () => {
  const refused = (e: unknown) => e instanceof ReviewError && e.status === 400;
  assert.throws(() => clearResolved(mixed(), "c_0001"), refused);
  assert.throws(() => clearResolved(mixed(), [1, 2]), refused);
  assert.throws(() => clearResolved(mixed(), null), refused);
});

test("isClearable and canSubmit: a review cleared to nothing can still finish", () => {
  const s = mixed();
  assert.deepEqual(s.threads.map(isClearable), [true, false, true, false]);
  const done: ReviewState = { ...s, threads: [thread("c_0001", "resolved", [msg("sent")])] };
  clearResolved(done);
  assert.equal(done.threads.length, 0);
  assert.equal(canSubmit(done), true, "no threads: Submit finishes, as for a review never commented on");
});

// ---- server ----

async function serve(t: TestContext, opts: { name: string; content: string; state: (file: string) => ReviewState; diff?: DiffReviewOptions }) {
  const dir = tempDir(t);
  const file = writeFile(dir, opts.name, opts.content);
  const statePath = statePathFor(file);
  const app = createRoastServer({ absPath: file, displayPath: opts.name, statePath, state: opts.state(file), uiDir: null, diff: opts.diff });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  return { app, dir, file, statePath, port: (app.server.address() as { port: number }).port };
}

test("server: POST /api/threads/clear-resolved clears, saves, bumps rev", async (t) => {
  const { app, port, statePath } = await serve(t, { name: "spec.md", content: "# Spec\n", state: () => mixed() });
  const before = app.getRev();
  const res = await request(port, "POST", "/api/threads/clear-resolved", { body: { threadIds: ["c_0001", "c_0002", "c_0004"] } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { rev: before + 1, removed: ["c_0001"] });
  assert.deepEqual(readJsonFile(statePath).threads.map((th: Thread) => th.id), ["c_0002", "c_0003", "c_0004"]);

  // no body: every clearable thread
  const all = await request(port, "POST", "/api/threads/clear-resolved");
  assert.deepEqual(all.body.removed, ["c_0003"]);
  assert.deepEqual(ids(app.getState()), ["c_0002", "c_0004"]);

  const bad = await request(port, "POST", "/api/threads/clear-resolved", { body: { threadIds: "c_0002" } });
  assert.equal(bad.status, 400);
  assert.deepEqual(ids(app.getState()), ["c_0002", "c_0004"], "a refused clear changes nothing");
});

test("server: clearing a region thread removes its picture; others' pictures stay", async (t) => {
  const png = makePng(4, 3, () => [20, 120, 220]);
  const region = (y: number): Anchor => ({ quote: "", startLine: 0, endLine: 0, page: 1, rect: { x: 0.1, y, w: 0.2, h: 0.2 } });
  const { dir, port } = await serve(t, {
    name: "report.pdf",
    content: "%PDF-1.4\n",
    // c_0a0a resolved; c_0b0b resolved but with a draft reply since
    state: (file) => ({
      ...newState(file),
      threads: [
        thread("c_0a0a", "resolved", [msg("sent")], { ...region(0.1), picture: savePicture(file, "c_0a0a", png) }),
        thread("c_0b0b", "resolved", [msg("sent"), msg("draft")], { ...region(0.5), picture: savePicture(file, "c_0b0b", png) }),
      ],
    }),
  });
  const pic = (id: string) => path.join(dir, ".roast", "report.pdf.pictures", `${id}.png`);
  assert.equal(fs.existsSync(pic("c_0a0a")), true);

  const res = await request(port, "POST", "/api/threads/clear-resolved", { body: { threadIds: ["c_0a0a", "c_0b0b"] } });
  assert.deepEqual(res.body.removed, ["c_0a0a"], "c_0b0b holds a draft: it stays");
  assert.equal(fs.existsSync(pic("c_0a0a")), false);
  assert.equal(fs.existsSync(pic("c_0b0b")), true);
});

test("server: clear resolved works on a diff review", async (t) => {
  const line: Anchor = { quote: "const a = 1;", startLine: 1, endLine: 1, path: "src/app.ts", side: "new" };
  const diff: DiffReviewOptions = { label: "feature: changes since main", files: [], readSides: async () => ({ error: "not-in-diff" }) };
  const { app, port } = await serve(t, {
    name: "review.json",
    content: "{}",
    diff,
    state: () => ({ ...mixed(), threads: [thread("c_00aa", "resolved", [msg("sent")], line), thread("c_00bb", "open", [msg("sent")], line)] }),
  });
  const res = await request(port, "POST", "/api/threads/clear-resolved", { body: { threadIds: ["c_00aa", "c_00bb"] } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.removed, ["c_00aa"]);
  assert.deepEqual(ids(app.getState()), ["c_00bb"]);
});

// ---- the tab's outbox ----

test("queue: a clear op hides the threads it clears, keeps ones reopened or drafted on since", () => {
  const base = mixed();
  const clear: Op = { kind: "clear", opId: "o1", threadIds: ["c_0001", "c_0003"] };
  assert.deepEqual(ids(applyOps(base, [clear]).state), ["c_0002", "c_0004"]);
  // reopened before the clear goes out: stays
  const reopen: Op = { kind: "update", opId: "o0", threadId: "c_0001", body: { state: "open" } };
  assert.deepEqual(ids(applyOps(base, [reopen, clear]).state), ["c_0001", "c_0002", "c_0004"]);
  // a reply before it (a draft): stays
  const reply: Op = { kind: "reply", opId: "o0", threadId: "c_0003", messageId: "tmp_m1", text: "One more thing.", at: "2026-01-01T00:00:00.000Z" };
  assert.deepEqual(ids(applyOps(base, [reply, clear]).state), ["c_0002", "c_0003", "c_0004"]);
  assert.equal(describeOp(clear), "Clear 2 resolved threads");
  assert.equal(describeOp({ ...clear, threadIds: ["c_0001"] }), "Clear 1 resolved thread");
});

test("queue: a clear op is appended, and its temporary ids follow the server's", () => {
  const clear: Op = { kind: "clear", opId: "o2", threadIds: ["tmp_c1", "c_0001"] };
  const ops = enqueue([], clear);
  assert.deepEqual(ops, [clear]);
  const remapped = remapIds(ops, new Map([["tmp_c1", "c_0abc"]]));
  assert.deepEqual(remapped, [{ ...clear, threadIds: ["c_0abc", "c_0001"] }]);
});
