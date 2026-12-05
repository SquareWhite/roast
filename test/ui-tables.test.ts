import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_FIT, MIN_COLUMN, fitWidth, isLongCell, isShortCell, parseWidths, resizeColumn, widthsKey } from "../ui/src/lib/tableWidths.ts";

test("widths are kept per file and per table", () => {
  assert.equal(widthsKey("docs/plan.md", 0), "roast-table-widths:docs/plan.md:0");
  assert.notEqual(widthsKey("docs/plan.md", 1), widthsKey("docs/plan.md", 0));
});

test("saved widths load only when they fit the table", () => {
  assert.deepEqual(parseWidths("[120,80,200]", 3), [120, 80, 200]);
  assert.equal(parseWidths("[120,80]", 3), null, "a column was added since");
  assert.equal(parseWidths("[120,10,200]", 3), null, "under the minimum");
  assert.equal(parseWidths('[120,"x",200]', 3), null);
  assert.equal(parseWidths("{not json", 3), null);
  assert.equal(parseWidths(null, 3), null);
});

test("a drag moves only its column, never under the minimum", () => {
  assert.deepEqual(resizeColumn([100, 150, 200], 1, 40), [100, 190, 200]);
  assert.deepEqual(resizeColumn([100, 150, 200], 0, -500), [MIN_COLUMN, 150, 200]);
  assert.deepEqual(resizeColumn([100, 150, 200], 2, 12.6), [100, 150, 213]);
});

test("a double-click fits the widest cell on one line, within limits", () => {
  assert.equal(fitWidth([40, 130.2, 90], 26), 157);
  assert.equal(fitWidth([], 26), MIN_COLUMN);
  assert.equal(fitWidth([5000], 26), MAX_FIT);
});

test("short cells stay on one line, long ones get room", () => {
  for (const t of ["200 ms", "2026-11-24", "p95", "Not started yet"]) assert.ok(isShortCell(t), t);
  for (const t of ["", "four words in here", "a-very-long-identifier-that-goes-on"]) assert.ok(!isShortCell(t), t);
  assert.ok(isLongCell("Volunteers hang the lanterns along the canal path, then light them row by row at dusk."));
  assert.ok(!isLongCell("Lanterns"));
});
