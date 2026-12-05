// The thread popover's placement, and which key sends a comment.

import assert from "node:assert/strict";
import { test } from "node:test";
import { pickAt, pickRect, placePopover, type Box } from "../ui/src/lib/popover.ts";
import { isSubmitKey } from "../ui/src/lib/submitKey.ts";

const box = (top: number, left: number, bottom: number, right: number): Box => ({ top, left, bottom, right });
const view = box(60, 8, 836, 382); // a 390 x 844 phone under a 56 px header

test("the popover goes under its passage, centred on it, in page coordinates", () => {
  const p = placePopover(box(200, 100, 220, 200), view, 0, 1000);
  assert.equal(p.above, false);
  assert.equal(p.top, 1228);
  assert.equal(p.width, 374);
  assert.equal(p.left, 8); // centred would start at -37: kept inside the gutter
  assert.equal(p.maxHeight, 836 - 220 - 8);
});

test("with more room above than below, it flips above", () => {
  const p = placePopover(box(700, 100, 720, 200), view, 0, 0);
  assert.equal(p.above, true);
  assert.equal(p.top, 692);
  assert.equal(p.maxHeight, 700 - 60 - 8);
});

test("on a wide screen it's at most 384 px wide, and kept inside the right edge", () => {
  const wide = box(60, 8, 900, 1016);
  const p = placePopover(box(300, 950, 320, 1000), wide, 0, 0);
  assert.equal(p.width, 384);
  assert.equal(p.left, 1016 - 384);
});

test("it never gets shorter than a usable height", () => {
  const short = box(60, 8, 200, 382);
  assert.ok(placePopover(box(110, 20, 130, 60), short, 0, 0).maxHeight >= 160);
});

test("line boxes: pick the one clicked, or the first or last", () => {
  const lines = [box(100, 10, 120, 300), box(0, 0, 0, 0), box(120, 10, 140, 200)];
  assert.deepEqual(pickRect(lines, "first"), lines[0]);
  assert.deepEqual(pickRect(lines, "last"), lines[2]);
  assert.equal(pickAt(lines, 50, 130), 1); // empty boxes don't count
  assert.deepEqual(pickRect(lines, pickAt(lines, 50, 130)), lines[2]);
  assert.equal(pickAt(lines, 50, 500), 0);
  assert.equal(pickRect([], "first"), null);
});

test("Enter sends, Shift+Enter is a new line, IME composition never sends", () => {
  assert.equal(isSubmitKey({ key: "Enter" }), true);
  assert.equal(isSubmitKey({ key: "Enter", metaKey: true }), true);
  assert.equal(isSubmitKey({ key: "Enter", ctrlKey: true, shiftKey: true }), true);
  assert.equal(isSubmitKey({ key: "Enter", shiftKey: true }), false);
  assert.equal(isSubmitKey({ key: "Enter", altKey: true }), false);
  assert.equal(isSubmitKey({ key: "Enter", nativeEvent: { isComposing: true } }), false);
  assert.equal(isSubmitKey({ key: "Enter", keyCode: 229 }), false);
  assert.equal(isSubmitKey({ key: "a" }), false);
});
