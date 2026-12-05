import { test } from "node:test";
import assert from "node:assert/strict";
import type { Anchor, Thread } from "../src/shared/types.ts";
import { buildDocModel } from "../ui/src/lib/docModel.ts";
import { anchorFor, findQuote, locate, reanchor } from "../ui/src/lib/anchor.ts";

const V1 = ["# Plan", "", "Batches cool for ten minutes.", "", "Grind size is medium."].join("\n");

function thread(id: string, anchor: Anchor | null, lost = false): Thread {
  return {
    id,
    anchor,
    state: "open",
    lost,
    messages: [{ id: "m_00000001", author: "you", text: "x", createdAt: "2026-01-01T00:00:00Z", status: "draft", mentionsAgent: false }],
  };
}

function anchorOn(markdown: string, quote: string): Anchor {
  const m = buildDocModel(markdown);
  const span = findQuote(m, quote)[0]!;
  return anchorFor(m, span.start, span.end)!;
}

test("an unchanged file needs no patch", () => {
  const a = anchorOn(V1, "ten minutes");
  assert.deepEqual(reanchor(buildDocModel(V1), [thread("c_0001", a)]), []);
});

test("a passage that moved gets new lines and a new hint", () => {
  const a = anchorOn(V1, "ten minutes");
  assert.equal(a.startLine, 3);
  const v2 = ["# Plan", "", "A new intro paragraph.", "", "Batches cool for ten minutes.", "", "Grind size is medium."].join("\n");
  const [patch] = reanchor(buildDocModel(v2), [thread("c_0001", a)]);
  assert.equal(patch!.id, "c_0001");
  assert.equal(patch!.anchor!.startLine, 5);
  assert.equal(patch!.anchor!.quote, "ten minutes");
  assert.equal(patch!.lost, undefined);
});

test("whitespace changes don't lose a quote", () => {
  const a = anchorOn(V1, "Batches cool for ten minutes.");
  const v2 = V1.replace("Batches cool for ten minutes.", "Batches cool\nfor   ten minutes.");
  const m = buildDocModel(v2);
  const span = locate(m, { ...a, hint: undefined });
  assert.ok(span);
  assert.equal(m.lines[span.start], 3);
  assert.equal(m.lines[span.end - 1], 4);
});

test("a passage that's gone is lost, and comes back when it returns", () => {
  const a = anchorOn(V1, "ten minutes");
  const v2 = V1.replace("ten minutes", "five minutes");
  assert.deepEqual(reanchor(buildDocModel(v2), [thread("c_0001", a)]), [{ id: "c_0001", lost: true }]);
  // Already lost: nothing more to say.
  assert.deepEqual(reanchor(buildDocModel(v2), [thread("c_0001", a, true)]), []);
  // Found again.
  const [back] = reanchor(buildDocModel(V1), [thread("c_0001", a, true)]);
  assert.equal(back!.lost, false);
});

test("whole-file threads are left alone", () => {
  assert.deepEqual(reanchor(buildDocModel(V1), [thread("c_0001", null)]), []);
});

test("with several copies, the one nearest the old line wins", () => {
  const doc = ["Check the gauge.", "", "Middle text.", "", "Check the gauge.", "", "Tail.", "", "Check the gauge."].join("\n");
  const anchor: Anchor = { quote: "Check the gauge.", startLine: 6, endLine: 6 };
  const m = buildDocModel(doc);
  const span = locate(m, anchor)!;
  assert.equal(m.lines[span.start], 5);
  // On a tie the later copy wins (text added above pushes words down).
  const tie: Anchor = { quote: "Check the gauge.", startLine: 3, endLine: 3 };
  assert.equal(m.lines[locate(m, tie)!.start], 5);
});

test("a hint that still lands on the quote is trusted over a nearer copy", () => {
  const doc = ["Same words.", "", "Same words."].join("\n");
  const m = buildDocModel(doc);
  const second = findQuote(m, "Same words.")[1]!;
  const a = anchorFor(m, second.start, second.end)!;
  // Pretend the lines were stale: the hint still picks the second copy.
  const span = locate(m, { ...a, startLine: 1, endLine: 1 })!;
  assert.equal(span.start, second.start);
});

test("a hint that no longer lands on the quote falls back to search", () => {
  const a = anchorOn(V1, "Grind size");
  const v2 = "Intro.\n\n" + V1;
  const m = buildDocModel(v2);
  const span = locate(m, a)!;
  assert.equal(m.text.slice(span.start, span.end), "Grind size");
  assert.equal(m.lines[span.start], 7);
});
