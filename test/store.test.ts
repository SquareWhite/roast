import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { findStateFiles } from "../src/store/find.ts";
import { addAgentReply, createThread, deleteDraft, editDraft, replyToThread, ReviewError, submit, updateThread } from "../src/store/review.ts";
import {
  loadState,
  newMessageId,
  newState,
  newThreadId,
  readState,
  reviewedFileFor,
  saveState,
  statePathFor,
  StateFileError,
} from "../src/store/state.ts";
import { tempDir, writeFile } from "./helpers.ts";

test("state lives at <dir>/.roast/<basename>.json and maps back", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "docs", "spec.md");
  const sp = statePathFor(file);
  assert.equal(sp, path.join(dir, "docs", ".roast", "spec.md.json"));
  assert.equal(reviewedFileFor(sp), file);
});

test("load creates a fresh state; save is atomic and leaves no temp files", (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "spec.md", "# hi\n");
  const s = loadState(file);
  assert.deepEqual(s, newState(file));
  assert.equal(s.round, 1);
  const sp = statePathFor(file);
  saveState(sp, s);
  s.round = 2;
  saveState(sp, s);
  assert.deepEqual(readState(sp), s);
  assert.deepEqual(fs.readdirSync(path.dirname(sp)), ["spec.md.json"]);
});

test("a failed save leaves the old file intact and no temp file behind", (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "spec.md", "x");
  const sp = statePathFor(file);
  const s = newState(file);
  saveState(sp, s);
  const before = fs.readFileSync(sp, "utf8");
  t.mock.method(fs, "renameSync", () => {
    throw new Error("disk on fire");
  });
  s.round = 9;
  assert.throws(() => saveState(sp, s), /disk on fire/);
  t.mock.restoreAll();
  assert.equal(fs.readFileSync(sp, "utf8"), before);
  assert.deepEqual(fs.readdirSync(path.dirname(sp)), ["spec.md.json"]);
});

test("a corrupt state file is refused, not overwritten", (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "spec.md", "x");
  writeFile(dir, ".roast/spec.md.json", "{nope");
  assert.throws(() => loadState(file), StateFileError);
  assert.equal(fs.readFileSync(statePathFor(file), "utf8"), "{nope");
});

test("ids: c_ + 4 hex unique per file, m_ + 8 hex", () => {
  const s = newState("/x/spec.md");
  const ids = new Set<string>();
  for (let i = 0; i < 2000; i++) {
    const id = newThreadId(s);
    assert.match(id, /^c_[0-9a-f]{4}$/);
    assert.ok(!ids.has(id));
    ids.add(id);
    s.threads.push({ id, anchor: null, state: "open", lost: false, messages: [] });
  }
  for (let i = 0; i < 50; i++) assert.match(newMessageId(), /^m_[0-9a-f]{8}$/);
});

test("review rules: drafts, @agent, reopen, edit, delete, submit, agent replies", () => {
  const s = newState("/x/spec.md");
  const a = createThread(s, { quote: "q", startLine: 2, endLine: 3, hint: { x: 1 } }, "draft one");
  assert.equal(a.question, false);
  assert.equal(a.thread.messages[0]!.status, "draft");
  assert.equal(a.thread.messages[0]!.round, undefined);
  assert.deepEqual(a.thread.anchor?.hint, { x: 1 });

  const q = createThread(s, null, "hey @agent why?");
  assert.equal(q.question, true);
  assert.equal(q.thread.messages[0]!.status, "sent");
  assert.equal(q.thread.messages[0]!.round, 1);
  assert.equal(q.thread.messages[0]!.mentionsAgent, true);

  updateThread(s, q.thread.id, { state: "resolved" });
  replyToThread(s, q.thread.id, "more");
  assert.equal(q.thread.state, "open", "your reply reopens");

  const draftId = a.thread.messages[0]!.id;
  editDraft(s, draftId, "draft edited");
  assert.equal(a.thread.messages[0]!.text, "draft edited");

  const agent = addAgentReply(s, q.thread.id, "because");
  assert.equal(agent.messages.at(-1)!.author, "agent");
  assert.equal(agent.messages.at(-1)!.round, 1);
  assert.throws(() => editDraft(s, agent.messages.at(-1)!.id, "x"), (e: ReviewError) => e.status === 409);

  const res = submit(s);
  assert.deepEqual(res, { outcome: "submitted", closedRound: 1 });
  assert.equal(s.round, 2);
  assert.ok(s.threads.every((t) => t.messages.every((m) => m.status === "sent" && m.round !== undefined)));
  assert.throws(() => submit(s), (e: ReviewError) => e.status === 409);

  for (const t of s.threads) updateThread(s, t.id, { state: "resolved" });
  assert.deepEqual(submit(s), { outcome: "finished" });
  assert.equal(s.finished, true);
});

test("deleting a thread's only draft deletes the thread; an edit adding @agent sends it", () => {
  const s = newState("/x/spec.md");
  const { thread } = createThread(s, null, "lonely");
  assert.equal(deleteDraft(s, thread.messages[0]!.id), null);
  assert.equal(s.threads.length, 0);
  const b = createThread(s, null, "plain");
  const edited = editDraft(s, b.thread.messages[0]!.id, "@agent now?");
  assert.equal(edited.question, true);
  assert.equal(b.thread.messages[0]!.status, "sent");
});

test("resolvedBy: you resolve, the agent resolves, reopen and your reply clear it", () => {
  const s = newState("/x/spec.md");
  const { thread } = createThread(s, null, "Fix the title");

  updateThread(s, thread.id, { state: "resolved" });
  assert.equal(thread.resolvedBy, "you");
  updateThread(s, thread.id, { state: "open" });
  assert.equal(thread.state, "open");
  assert.ok(!("resolvedBy" in thread), "reopen clears resolvedBy");

  addAgentReply(s, thread.id, "Noted.");
  assert.equal(thread.state, "open", "a plain agent reply leaves the state alone");
  assert.ok(!("resolvedBy" in thread));

  addAgentReply(s, thread.id, "Fixed.", true);
  assert.equal(thread.state, "resolved");
  assert.equal(thread.resolvedBy, "agent");
  addAgentReply(s, thread.id, "One more note.");
  assert.deepEqual([thread.state, thread.resolvedBy], ["resolved", "agent"], "a plain agent reply leaves it resolved");

  replyToThread(s, thread.id, "Not quite.");
  assert.equal(thread.state, "open", "your reply reopens");
  assert.ok(!("resolvedBy" in thread), "your reply clears resolvedBy");

  // an anchor-only patch leaves the state and resolvedBy alone
  addAgentReply(s, thread.id, "Now fixed.", true);
  updateThread(s, thread.id, { lost: true });
  assert.deepEqual([thread.state, thread.resolvedBy], ["resolved", "agent"]);
  updateThread(s, thread.id, { state: "resolved" });
  assert.equal(thread.resolvedBy, "you", "resolving again from the tab makes it yours");

  assert.throws(() => addAgentReply(s, thread.id, "x", "yes"), (e: ReviewError) => e.status === 400);
});

test("an older state file without resolvedBy still loads and works", (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "spec.md", "# hi\n");
  const old = {
    version: 1,
    file: "spec.md",
    round: 2,
    finished: false,
    threads: [
      {
        id: "c_0a0a",
        anchor: null,
        state: "resolved",
        lost: false,
        messages: [{ id: "m_00000001", author: "you", text: "x", createdAt: "2026-01-01T00:00:00.000Z", status: "sent", mentionsAgent: false, round: 1 }],
      },
    ],
  };
  writeFile(dir, ".roast/spec.md.json", JSON.stringify(old));
  const s = loadState(file);
  assert.equal(s.threads[0]!.state, "resolved");
  assert.equal(s.threads[0]!.resolvedBy, undefined);
  replyToThread(s, "c_0a0a", "again");
  assert.equal(s.threads[0]!.state, "open");
});

test("bad input is refused with 400/404", () => {
  const s = newState("/x/spec.md");
  assert.throws(() => createThread(s, null, "  "), (e: ReviewError) => e.status === 400);
  assert.throws(() => createThread(s, { quote: "q", startLine: 3, endLine: 2 }, "x"), (e: ReviewError) => e.status === 400);
  assert.throws(() => replyToThread(s, "c_0000", "x"), (e: ReviewError) => e.status === 404);
  assert.throws(() => addAgentReply(s, 5, "x"), (e: ReviewError) => e.status === 400);
});

test("findStateFiles skips node_modules, .git and dot-folders, and stops at depth 6", (t) => {
  const dir = tempDir(t);
  const keep = [
    writeFile(dir, ".roast/a.md.json", "{}"),
    writeFile(dir, "x/y/.roast/b.md.json", "{}"),
    writeFile(dir, "1/2/3/4/5/6/.roast/deep.md.json", "{}"),
  ];
  writeFile(dir, "node_modules/p/.roast/c.md.json", "{}");
  writeFile(dir, ".git/.roast/d.md.json", "{}");
  writeFile(dir, ".hidden/.roast/e.md.json", "{}");
  writeFile(dir, "1/2/3/4/5/6/7/.roast/too-deep.md.json", "{}");
  writeFile(dir, ".roast/.a.md.json.123.tmp", "{}");
  assert.deepEqual(findStateFiles(dir), keep.sort());
});
