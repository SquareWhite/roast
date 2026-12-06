// 👍: a quick reaction on a passage, made at once as a draft comment whose
// message is 👍; an optional note goes after it. The tab's rules, the store,
// the server, the queue and what the agent reads.

import assert from "node:assert/strict";
import { test } from "node:test";
import { diffSubject, formatQuestion, formatRound, threadBlock, whereFor } from "../src/output/format.ts";
import { createRoastServer } from "../src/server/server.ts";
import { createThread, deleteDraft, editDraft, submit } from "../src/store/review.ts";
import { newState, statePathFor } from "../src/store/state.ts";
import type { Anchor, Message, ReviewState, Thread } from "../src/shared/types.ts";
import { applyOps, describeOp, type Op } from "../ui/src/lib/queue.ts";
import { canThumbsUp, THUMBS_UP, thumbsUpText } from "../ui/src/lib/thumbs.ts";
import { request, tempDir, writeFile } from "./helpers.ts";

const fresh = (): ReviewState => ({ version: 1, file: "spec.md", round: 1, finished: false, threads: [] });
const LINES: Anchor = { quote: "the old intro", startLine: 12, endLine: 14 };

// ---- tab: where 👍 goes, and its text ----

test("canThumbsUp: text with words, either side of a diff; not a whole file, an area or a figure", () => {
  assert.equal(canThumbsUp(LINES), true);
  assert.equal(canThumbsUp({ quote: "p", startLine: 0, endLine: 0, page: 1 }), true);
  assert.equal(canThumbsUp({ quote: "Save", startLine: 0, endLine: 0, dom: { url: "/", selector: "button" } }), true);
  assert.equal(canThumbsUp({ quote: "x", startLine: 3, endLine: 3, path: "a.ts", side: "new" }), true);
  assert.equal(canThumbsUp({ quote: "x", startLine: 3, endLine: 3, path: "a.ts", side: "old" }), true);
  assert.equal(canThumbsUp(null), false);
  assert.equal(canThumbsUp({ quote: " \n", startLine: 1, endLine: 1 }), false);
  assert.equal(canThumbsUp({ quote: "x", startLine: 0, endLine: 0, page: 1, rect: { x: 0, y: 0, w: 1, h: 1 } }), false);
  assert.equal(canThumbsUp({ quote: "x", startLine: 1, endLine: 1, figure: { kind: "diagram" }, rect: { x: 0, y: 0, w: 1, h: 1 } }), false);
  assert.equal(canThumbsUp({ quote: "", startLine: 0, endLine: 0, path: "a.ts" }), false);
  assert.equal(canThumbsUp({ quote: "x", startLine: 0, endLine: 0, path: "a.ts" }), false);
});

test("thumbsUpText: 👍 alone, or 👍 then the note", () => {
  assert.equal(thumbsUpText(""), "👍");
  assert.equal(thumbsUpText("  \n"), "👍");
  assert.equal(thumbsUpText("  Love this example. "), "👍 Love this example.");
  assert.equal(thumbsUpText("@agent where's it from?"), "👍 @agent where's it from?");
});

test("queue: a queued 👍 shows as a draft comment at once", () => {
  const op: Op = { kind: "create", opId: "o1", threadId: "tmp_c1", messageId: "tmp_m1", anchor: LINES, text: THUMBS_UP, at: "2026-01-01T00:00:00.000Z" };
  const view = applyOps(fresh(), [op]);
  const t = view.state.threads[0]!;
  assert.equal(t.kind, undefined);
  assert.deepEqual([t.messages[0]!.text, t.messages[0]!.status], ["👍", "draft"]);
  // The note edits that message.
  const noted = applyOps(fresh(), [op, { kind: "edit", opId: "o2", messageId: "tmp_m1", text: thumbsUpText("Keep this.") }]);
  assert.equal(noted.state.threads[0]!.messages[0]!.text, "👍 Keep this.");
  assert.equal(describeOp(op), "New comment: “👍”");
});

// ---- store and server: a plain comment, no new kind ----

test("store: a 👍 is a draft comment; its note edits it; undo drops it", () => {
  const s = fresh();
  const { thread, question } = createThread(s, LINES, THUMBS_UP);
  assert.equal(thread.kind, undefined);
  assert.equal(question, false);
  assert.deepEqual([thread.messages[0]!.text, thread.messages[0]!.status], ["👍", "draft"]);
  editDraft(s, thread.messages[0]!.id, thumbsUpText("Clear and short."));
  assert.equal(thread.messages[0]!.text, "👍 Clear and short.");
  assert.equal(deleteDraft(s, thread.messages[0]!.id), null);
  assert.equal(s.threads.length, 0);
});

test("store: a 👍 note with @agent asks the agent at once; Submit sends a plain 👍", () => {
  const s = fresh();
  const asked = createThread(s, LINES, THUMBS_UP).thread;
  editDraft(s, asked.messages[0]!.id, thumbsUpText("@agent can we use this pattern elsewhere?"));
  assert.equal(asked.messages[0]!.status, "sent");
  const plain = createThread(s, LINES, THUMBS_UP).thread;
  assert.deepEqual(submit(s), { outcome: "submitted", closedRound: 1 });
  assert.equal(plain.messages[0]!.status, "sent");
});

test("server: POST /api/threads with 👍, then its note", async (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "spec.md", "# Spec\n\nline three\n");
  const app = createRoastServer({ absPath: file, displayPath: "spec.md", statePath: statePathFor(file), state: newState(file), uiDir: null });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  const port = (app.server.address() as { port: number }).port;

  const ok = await request(port, "POST", "/api/threads", { body: { anchor: { quote: "line three", startLine: 3, endLine: 3 }, text: THUMBS_UP } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.thread.kind, undefined);
  assert.equal(ok.body.thread.messages[0].text, "👍");
  assert.equal(ok.body.thread.messages[0].status, "draft");

  const edited = await request(port, "PATCH", `/api/messages/${ok.body.thread.messages[0].id}`, { body: { text: thumbsUpText("Nice.") } });
  assert.equal(edited.status, 200);
  assert.equal(app.getState().threads[0]!.messages[0]!.text, "👍 Nice.");
});

// ---- output: what the agent reads ----

let n = 0;
function msg(author: "you" | "agent", text: string, round: number): Message {
  return { id: `m_${(n++).toString(16).padStart(8, "0")}`, author, text, createdAt: "2026-01-01T00:00:00.000Z", status: "sent", mentionsAgent: /@agent/.test(text), round };
}
const thumbsThread = (id: string, anchor: Anchor, note: string): Thread => ({ id, anchor, state: "open", lost: false, messages: [msg("you", thumbsUpText(note), 1)] });

test("output: a 👍 shows its quote and the 👍; a note shows after it", () => {
  const s: ReviewState = {
    version: 1,
    file: "spec.md",
    round: 2,
    finished: false,
    threads: [thumbsThread("c_1a2b", LINES, ""), thumbsThread("c_3c4d", { quote: "a fine\n  example", startLine: 20, endLine: 21 }, "Keep this one.")],
  };
  assert.equal(
    formatRound(s, 1, "spec.md"),
    `Review of spec.md: round 1 submitted, 2 open threads

[c_1a2b] lines 12-14: "the old intro"
  you: 👍

[c_3c4d] lines 20-21: "a fine example"
  you: 👍 Keep this one.

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast spec.md\` again.`,
  );

  // PDF text, a diff's old side and a web page read the same way.
  assert.equal(threadBlock(thumbsThread("c_5e6f", { quote: "a neat chart", startLine: 0, endLine: 0, page: 3 }, ""), [], whereFor("paper.pdf")), `[c_5e6f] page 3: "a neat chart"\n  you: 👍`);
  assert.equal(threadBlock(thumbsThread("c_7a8b", { quote: "retry(3, backoff);", startLine: 11, endLine: 11, path: "src/app.ts", side: "old" }, "Bring it back?"), [], diffSubject("feature/login (changes since main)", "roast diff main").where), `[c_7a8b] src/app.ts:11 (old): "retry(3, backoff);"\n  you: 👍 Bring it back?`);

  // A note with @agent asks like any comment.
  const asked = thumbsThread("c_9c0d", LINES, "@agent where else could this go?");
  assert.match(formatQuestion(asked, "spec.md"), /\n\[c_9c0d\] lines 12-14: "the old intro"\n {2}you: 👍 @agent where else could this go\?\n/);
});
