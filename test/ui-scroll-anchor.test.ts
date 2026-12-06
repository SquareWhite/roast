import assert from "node:assert/strict";
import { test } from "node:test";
import { anchorText, firstBelow, matchAnchor, scrollDelta, type ScrollItem } from "../ui/src/lib/scrollAnchor.ts";

const items = (rows: [number, string][], group = ""): ScrollItem[] => rows.map(([line, text]) => ({ group, line, text }));

test("anchorText folds whitespace and cuts long text", () => {
  assert.equal(anchorText("  Paragraph\n  thirty   one "), "Paragraph thirty one");
  assert.equal(anchorText("x".repeat(500)).length, 160);
});

test("matchAnchor: text added above moves the passage down; it's found by what it says", () => {
  const v2 = items([[1, "Live doc"], [3, "Inserted one."], [5, "Inserted two."], [7, "Section 30"], [9, "Paragraph 30."]]);
  assert.equal(matchAnchor(v2, { group: "", line: 3, text: "Section 30", next: "Paragraph 30." }), 3);
});

test("matchAnchor: copies of a line (a closing brace) go by the next line's text, then by the nearest line", () => {
  const code = items([[10, "}"], [11, "function a() {"], [20, "}"], [21, "function b() {"], [30, "}"], [31, "function c() {"]]);
  assert.equal(matchAnchor(code, { group: "", line: 12, text: "}", next: "function b() {" }), 2, "the brace before b, though another is nearer");
  assert.equal(matchAnchor(code, { group: "", line: 29, text: "}", next: "gone" }), 4, "no next text matches: the nearest brace");
});

test("matchAnchor: an edited line falls back to its line, or the last one above it", () => {
  const v = items([[1, "a"], [2, "b"], [4, "d"], [5, "e"]]);
  assert.equal(matchAnchor(v, { group: "", line: 2, text: "b, edited before", next: "" }), 1);
  assert.equal(matchAnchor(v, { group: "", line: 3, text: "c (gone)", next: "" }), 1, "line 3 is gone: line 2, above it");
});

test("matchAnchor: a diff's line only matches in its own file; a page goes by its number", () => {
  const diff = [...items([[0, ""], [4, "return x;"]], "a.ts"), ...items([[0, ""], [4, "return x;"]], "b.ts")];
  assert.equal(matchAnchor(diff, { group: "b.ts", line: 4, text: "return x;", next: "" }), 3);
  assert.equal(matchAnchor(diff, { group: "c.ts", line: 4, text: "return x;", next: "" }), -1, "the file left the diff");
  const pages = items([[1, ""], [2, ""], [3, ""], [4, ""]]);
  assert.equal(matchAnchor(pages, { group: "", line: 3, text: "", next: "" }), 2);
  assert.equal(matchAnchor(items([[1, ""], [2, ""]]), { group: "", line: 3, text: "", next: "" }), 1, "fewer pages now: the last");
});

test("firstBelow: the first box that reaches below the top, by binary search", () => {
  const bottoms = [100, 200, 300, 400, 500];
  let reads = 0;
  const at = (top: number) =>
    firstBelow(
      bottoms.length,
      (i) => {
        reads++;
        return bottoms[i]!;
      },
      top,
    );
  assert.equal(at(0), 0);
  assert.equal(at(250), 2);
  assert.equal(at(299.5), 3, "a box whose bottom is within a pixel of the top has gone");
  assert.equal(at(600), -1);
  reads = 0;
  firstBelow(10_000, (i) => (reads++, i * 10 + 10), 50_000);
  assert.ok(reads < 20, `${reads} reads`);
});

test("scrollDelta: brings the item's top back to its offset from the box's top", () => {
  // The item was 30px above the box's top (offset 30); now its top is 400px below the box's top (at 100).
  assert.equal(scrollDelta(500, 100, 30), 430);
  assert.equal(scrollDelta(70, 100, 30), 0);
  assert.equal(scrollDelta(120, 100, -20), 0, "an item that started 20px below the top stays there");
});
