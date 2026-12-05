// Cuts: a thread that asks the agent to remove its passage. The store's
// rules, the server, the output headers, the tab's queue and its strikethrough layers.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { AnchorFile } from "../src/diff/anchor.ts";
import { diffSubject, formatQuestion, formatRound, threadBlock, whereFor } from "../src/output/format.ts";
import { createRoastServer } from "../src/server/server.ts";
import { createThread, deleteDraft, editDraft, ReviewError, submit, validateDiffAnchor } from "../src/store/review.ts";
import { newState, statePathFor } from "../src/store/state.ts";
import type { Anchor, Message, ReviewState, Thread } from "../src/shared/types.ts";
import { buildLayers, canCut, emptyLayers, LAYERS, layerOf } from "../ui/src/lib/cut.ts";
import { applyOps, describeOp, type Op } from "../ui/src/lib/queue.ts";
import { request, tempDir, writeFile } from "./helpers.ts";

const fresh = (): ReviewState => ({ version: 1, file: "spec.md", round: 1, finished: false, threads: [] });
const LINES: Anchor = { quote: "the old intro", startLine: 12, endLine: 14 };
const refused = (status: number) => (e: unknown) => e instanceof ReviewError && e.status === status;

// ---- store ----

test("store: a cut takes an empty note, is a draft, and is kind cut", () => {
  const s = fresh();
  const { thread, question } = createThread(s, LINES, "", undefined, true);
  assert.equal(thread.kind, "cut");
  assert.equal(question, false);
  assert.equal(thread.messages.length, 1);
  assert.deepEqual([thread.messages[0]!.text, thread.messages[0]!.status, thread.messages[0]!.mentionsAgent], ["", "draft", false]);
  // whitespace only counts as no note
  assert.equal(createThread(s, LINES, "   \n", undefined, true).thread.messages[0]!.text, "");
  // kind sits right after the id in the saved state
  assert.deepEqual(Object.keys(thread).slice(0, 2), ["id", "kind"]);
});

test("store: a comment has no kind and still needs text", () => {
  const s = fresh();
  assert.equal(createThread(s, LINES, "hi").thread.kind, undefined);
  assert.throws(() => createThread(s, LINES, ""), refused(400));
  assert.throws(() => createThread(s, LINES, "", undefined, false), refused(400));
});

test("store: a cut note with @agent asks the agent at once", () => {
  const s = fresh();
  const { thread, question } = createThread(s, LINES, "@agent is this used anywhere?", undefined, true);
  assert.equal(question, true);
  assert.equal(thread.messages[0]!.status, "sent");
});

test("store: a cut is refused without text to strike", () => {
  const s = fresh();
  assert.throws(() => createThread(s, null, "", undefined, true), refused(400)); // whole file
  assert.throws(() => createThread(s, { quote: "  ", startLine: 1, endLine: 1 }, "", undefined, true), refused(400));
  const region = { quote: "", startLine: 0, endLine: 0, page: 2, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } };
  assert.throws(() => createThread(s, region, "", undefined, true), refused(400));
  const regionWithText = { ...region, quote: "some words" };
  assert.throws(() => createThread(s, regionWithText, "", undefined, true), refused(400));
  const figure = { quote: "", startLine: 4, endLine: 4, figure: { kind: "image", src: "a.png" }, rect: { x: 0, y: 0, w: 0.5, h: 0.5 } };
  assert.throws(() => createThread(s, figure, "", undefined, true), refused(400));
  assert.throws(() => createThread(s, LINES, "", undefined, "yes"), refused(400));
  assert.throws(() => createThread(s, LINES, 42, undefined, true), refused(400));
  assert.equal(s.threads.length, 0);
});

test("store: a PDF text cut works", () => {
  const s = fresh();
  const { thread } = createThread(s, { quote: "a stray footnote", startLine: 0, endLine: 0, page: 3 }, "", undefined, true);
  assert.equal(thread.kind, "cut");
  assert.equal(thread.anchor!.page, 3);
});

const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1111111..2222222 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -10,3 +10,4 @@",
  " const a = 1;",
  "-retry(3, backoff);",
  "+if (!user) return null;",
  "+log(user);",
  " const c = 3;",
  "",
].join("\n");
const FILES: AnchorFile[] = [{ path: "src/app.ts", patch: PATCH }];
const diffCheck = (a: unknown) => validateDiffAnchor(a, FILES);

test("store: a diff cut takes new-side lines only", () => {
  const s = fresh();
  const { thread } = createThread(s, { path: "src/app.ts", side: "new", startLine: 11, endLine: 12, quote: "" }, "debug noise", diffCheck, true);
  assert.equal(thread.kind, "cut");
  assert.equal(thread.anchor!.quote, "if (!user) return null;\nlog(user);");
  assert.throws(() => createThread(s, { path: "src/app.ts", side: "old", startLine: 11, endLine: 11, quote: "" }, "", diffCheck, true), refused(400));
  assert.throws(() => createThread(s, { path: "src/app.ts", startLine: 0, endLine: 0, quote: "" }, "", diffCheck, true), refused(400));
});

test("store: a cut's note can be edited to empty, a comment's can't; deleting it drops the cut", () => {
  const s = fresh();
  const cut = createThread(s, LINES, "why", undefined, true).thread;
  editDraft(s, cut.messages[0]!.id, "");
  assert.equal(cut.messages[0]!.text, "");
  editDraft(s, cut.messages[0]!.id, "it repeats the summary");
  assert.equal(cut.messages[0]!.text, "it repeats the summary");
  const comment = createThread(s, LINES, "hi").thread;
  assert.throws(() => editDraft(s, comment.messages[0]!.id, ""), refused(400));
  assert.equal(deleteDraft(s, cut.messages[0]!.id), null);
  assert.equal(s.threads.some((t) => t.id === cut.id), false);
});

test("store: Submit sends an empty cut note like any draft", () => {
  const s = fresh();
  createThread(s, LINES, "", undefined, true);
  assert.deepEqual(submit(s), { outcome: "submitted", closedRound: 1 });
  assert.equal(s.threads[0]!.messages[0]!.status, "sent");
});

// ---- server ----

test("server: POST /api/threads with cut", async (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "spec.md", "# Spec\n\nline three\n");
  const app = createRoastServer({ absPath: file, displayPath: "spec.md", statePath: statePathFor(file), state: newState(file), uiDir: null });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  const port = (app.server.address() as { port: number }).port;

  const ok = await request(port, "POST", "/api/threads", { body: { anchor: { quote: "line three", startLine: 3, endLine: 3 }, text: "", cut: true } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.thread.kind, "cut");
  assert.equal(ok.body.thread.messages[0].text, "");

  const whole = await request(port, "POST", "/api/threads", { body: { anchor: null, text: "", cut: true } });
  assert.equal(whole.status, 400);
  const emptyComment = await request(port, "POST", "/api/threads", { body: { anchor: { quote: "line three", startLine: 3, endLine: 3 }, text: "" } });
  assert.equal(emptyComment.status, 400);

  // The empty note can be edited, and stays editable to empty.
  const edited = await request(port, "PATCH", `/api/messages/${ok.body.thread.messages[0].id}`, { body: { text: "" } });
  assert.equal(edited.status, 200);
  assert.equal(app.getState().threads.length, 1);
});

// ---- output ----

let n = 0;
function msg(author: "you" | "agent", text: string, round: number): Message {
  return { id: `m_${(n++).toString(16).padStart(8, "0")}`, author, text, createdAt: "2026-01-01T00:00:00.000Z", status: "sent", mentionsAgent: /@agent/.test(text), round };
}
function cutThread(id: string, anchor: Anchor, note: string, extra: Partial<Thread> = {}): Thread {
  return { id, kind: "cut", anchor, state: "open", lost: false, messages: [msg("you", note, 1)], ...extra };
}

test("output: cut headers on lines, a page and a diff; the note only when there is one", () => {
  const s: ReviewState = {
    version: 1,
    file: "spec.md",
    round: 2,
    finished: false,
    threads: [
      cutThread("c_1a2b", { quote: "the old\n  intro", startLine: 12, endLine: 14 }, ""),
      cutThread("c_3c4d", { quote: "a repeat", startLine: 20, endLine: 20 }, "Says the same as the summary."),
      { id: "c_5e6f", anchor: { quote: "keep me", startLine: 30, endLine: 30 }, state: "open", lost: false, messages: [msg("you", "Tighten this.", 1)] },
    ],
  };
  assert.equal(
    formatRound(s, 1, "spec.md"),
    `Review of spec.md: round 1 submitted, 3 open threads

[c_1a2b] lines 12-14, cut: "the old intro"

[c_3c4d] line 20, cut: "a repeat"
  you: Says the same as the summary.

[c_5e6f] line 30: "keep me"
  you: Tighten this.

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast spec.md\` again.`,
  );

  const pdf = cutThread("c_7a8b", { quote: "stray footnote", startLine: 0, endLine: 0, page: 3 }, "");
  assert.equal(threadBlock(pdf, [], whereFor("paper.pdf")), `[c_7a8b] page 3, cut: "stray footnote"`);
  const lost = cutThread("c_9c0d", { quote: "gone", startLine: 5, endLine: 6 }, "", { lost: true });
  assert.equal(threadBlock(lost), `[c_9c0d] lost, was lines 5-6, cut: "gone"`);

  const diff = diffSubject("feature/login (changes since main)", "roast diff main");
  const d = cutThread("c_e1f2", { quote: "if (!user) return null;\nlog(user);", startLine: 12, endLine: 13, path: "src/app.ts", side: "new" }, "Debug noise.");
  assert.equal(threadBlock(d, [], diff.where), `[c_e1f2] src/app.ts:12-13 (new), cut: "if (!user) return null; log(user);"\n  you: Debug noise.`);
  assert.equal(threadBlock({ ...d, changed: true }, [], diff.where).split("\n")[0], `[c_e1f2] changed, was src/app.ts:12-13 (new), cut: "if (!user) return null; log(user);"`);

  // An @agent note asks like any comment; replies print under the header.
  const asked = cutThread("c_aaaa", LINES, "@agent does anything link here?");
  assert.match(formatQuestion(asked, "spec.md"), /\n\[c_aaaa\] lines 12-14, cut: "the old intro"\n {2}you: @agent does anything link here\?\n/);
  const answered = { ...cutThread("c_bbbb", LINES, ""), messages: [msg("you", "", 1), msg("agent", "Removed lines 12-14.", 1)] };
  assert.equal(threadBlock(answered), `[c_bbbb] lines 12-14, cut: "the old intro"\n  agent: Removed lines 12-14.`);
});

// ---- tab: queue and strikethrough layers ----

test("queue: a queued cut shows as a cut draft and says so in the queued list", () => {
  const op: Op = { kind: "create", opId: "o1", threadId: "tmp_c1", messageId: "tmp_m1", anchor: LINES, text: "", at: "2026-01-01T00:00:00.000Z", cut: true };
  const view = applyOps(fresh(), [op]);
  assert.equal(view.state.threads[0]!.kind, "cut");
  assert.equal(view.state.threads[0]!.messages[0]!.status, "draft");
  assert.equal(describeOp(op), "Cut: “the old intro”");
  assert.equal(describeOp({ ...op, cut: undefined, text: "hi" }), "New comment: “hi”");
});

test("canCut: text with words; not a whole file, an area, a figure or an old-side diff line", () => {
  assert.equal(canCut(LINES), true);
  assert.equal(canCut({ quote: "p", startLine: 0, endLine: 0, page: 1 }), true);
  assert.equal(canCut(null), false);
  assert.equal(canCut({ quote: " \n", startLine: 1, endLine: 1 }), false);
  assert.equal(canCut({ quote: "x", startLine: 0, endLine: 0, page: 1, rect: { x: 0, y: 0, w: 1, h: 1 } }), false);
  assert.equal(canCut({ quote: "x", startLine: 1, endLine: 1, figure: { kind: "diagram" }, rect: { x: 0, y: 0, w: 1, h: 1 } }), false);
  assert.equal(canCut({ quote: "x", startLine: 3, endLine: 3, path: "a.ts", side: "new" }), true);
  assert.equal(canCut({ quote: "x", startLine: 3, endLine: 3, path: "a.ts", side: "old" }), false);
  assert.equal(canCut({ quote: "", startLine: 0, endLine: 0, path: "a.ts" }), false);
});

test("layers: cuts strike in their own layers (open, focused, resolved); comments keep theirs", () => {
  const t = (id: string, kind: Thread["kind"], state: Thread["state"]): Thread => ({ id, kind, anchor: LINES, state, lost: false, messages: [] });
  const threads = [t("a", "cut", "open"), t("b", "cut", "resolved"), t("c", undefined, "open"), t("d", "comment", "resolved"), t("e", "cut", "open"), t("f", undefined, "open")];
  const layers = buildLayers(threads, (x) => (x.id === "f" ? null : `range-${x.id}`), "e", "pending");
  assert.deepEqual(layers, {
    "roast-resolved": ["range-d"],
    "roast-cut-resolved": ["range-b"],
    "roast-thread": ["range-c"],
    "roast-cut": ["range-a"],
    "roast-focus": [],
    "roast-cut-focus": ["range-e"],
    "roast-pending": ["pending"],
  });
  // Paint order: comments under cuts, then focus, then what you're writing.
  assert.deepEqual(Object.keys(layers), [...LAYERS]);
  assert.equal(layerOf(t("c", undefined, "open"), "c"), "roast-focus");
  assert.deepEqual(buildLayers([], () => null, null, null), emptyLayers());
});
