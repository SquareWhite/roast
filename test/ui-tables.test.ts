import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_FIT, MIN_COLUMN, fitToWidth, fitWidth, isLongCell, isShortCell, parseWidths, resizeColumn, widthsKey } from "../ui/src/lib/tableWidths.ts";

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

const total = (ws: readonly number[]) => ws.reduce((a, b) => a + b, 0);

test("an inner border trades width between its two columns: the table keeps its width", () => {
  assert.deepEqual(resizeColumn([100, 150, 200], 0, 40, 600), [140, 110, 200]);
  assert.deepEqual(resizeColumn([100, 150, 200], 1, -30, 600), [100, 120, 230]);
  assert.deepEqual(resizeColumn([100, 150, 200], 0, 12.6, 600), [113, 137, 200]);
  for (const [col, dx] of [[0, 40], [1, -30], [0, 500], [0, -500], [1, 999]] as const) {
    assert.equal(total(resizeColumn([100, 150, 200], col, dx, 450)), 450, `col ${col} by ${dx}`);
  }
});

test("an inner border stops where either column hits the minimum", () => {
  assert.deepEqual(resizeColumn([100, 150, 200], 0, 500, 600), [100 + 150 - MIN_COLUMN, MIN_COLUMN, 200]);
  assert.deepEqual(resizeColumn([100, 150, 200], 0, -500, 600), [MIN_COLUMN, 150 + 100 - MIN_COLUMN, 200]);
  assert.deepEqual(resizeColumn([MIN_COLUMN, MIN_COLUMN], 0, 30, 600), [MIN_COLUMN, MIN_COLUMN], "no room on either side");
});

test("the rightmost border changes the table's width, within the page and over the minimum", () => {
  assert.deepEqual(resizeColumn([100, 150, 200], 2, 40, 600), [100, 150, 240]);
  assert.deepEqual(resizeColumn([100, 150, 200], 2, 400, 600), [100, 150, 350], "stops at the page's edge");
  assert.deepEqual(resizeColumn([100, 150, 200], 2, -500, 600), [100, 150, MIN_COLUMN]);
  assert.deepEqual(resizeColumn([100, 150, 200], 2, 40), [100, 150, 240], "no page: no limit");
  // Already past the page (columns at their minimum on a narrow one): it may shrink, never grow.
  assert.deepEqual(resizeColumn([100, 150, 200], 2, 40, 300), [100, 150, 200]);
  assert.deepEqual(resizeColumn([100, 150, 200], 2, -40, 300), [100, 150, 160]);
});

test("saved widths too wide for the page scale down to fit it", () => {
  assert.deepEqual(fitToWidth([100, 150, 200], 600), [100, 150, 200], "they fit: as they are");
  const scaled = fitToWidth([200, 300, 500], 500);
  assert.deepEqual(scaled, [100, 150, 250]);
  const tight = fitToWidth([60, 300, 500], 300);
  assert.ok(total(tight) <= 300, `${tight}`);
  assert.ok(tight.every((w) => w >= MIN_COLUMN), `${tight}`);
  assert.equal(tight[0], MIN_COLUMN, "a narrow column stops at the minimum, the others give more");
  assert.deepEqual(fitToWidth([100, 100, 100], 100), [MIN_COLUMN, MIN_COLUMN, MIN_COLUMN], "no room: all at the minimum, the wrapper scrolls");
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
