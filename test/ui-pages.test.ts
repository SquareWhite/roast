import { test } from "node:test";
import assert from "node:assert/strict";
import type { Anchor, Thread } from "../src/shared/types.ts";
import { findInText, pageLabel, pageOf, reanchorPages, spanOnPage } from "../ui/src/lib/pages.ts";
import { boundsToRect, containsPoint, fitScale, padRect, rectToPixels, round } from "../ui/src/lib/rect.ts";
import { marksBounds, strokeBounds } from "../ui/src/components/marks/render.ts";
import type { Stroke } from "../ui/src/components/marks/types.ts";

function thread(id: string, anchor: Anchor | null, lost = false): Thread {
  return {
    id,
    anchor,
    state: "open",
    lost,
    messages: [{ id: "m_00000001", author: "you", text: "x", createdAt: "2026-01-01T00:00:00Z", status: "draft", mentionsAgent: false }],
  };
}

const text = (quote: string, page: number, hint?: unknown): Anchor => ({ quote, startLine: 0, endLine: 0, page, ...(hint ? { hint } : {}) });
const region = (page: number): Anchor => ({ quote: "", startLine: 0, endLine: 0, page, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } });

// ---- finding text on pages

test("findInText ignores whitespace and gives offsets in the page text", () => {
  const page = "Paper lanterns\nglow along the canal. Paper  lanterns too.";
  assert.deepEqual(findInText(page, "lanterns glow"), [{ start: 6, end: 19 }]);
  assert.deepEqual(findInText(page, "Paper lanterns").length, 2);
  assert.deepEqual(findInText(page, "   "), []);
});

test("spanOnPage: the hint when it still holds the quote, else the first copy", () => {
  const page = "one two one two";
  assert.deepEqual(spanOnPage(page, text("one", 1, { v: "page", start: 8, end: 11 })), { start: 8, end: 11 });
  assert.deepEqual(spanOnPage(page, text("one", 1, { v: "page", start: 4, end: 7 })), { start: 0, end: 3 });
  assert.equal(spanOnPage(page, text("three", 1)), null);
});

// ---- re-attach rules

test("a text anchor stays on its page while its quote is there, even if other pages have it too", () => {
  const pages = ["Budget summary", "Budget summary again", "Budget summary"];
  assert.equal(pageOf(pages, text("Budget summary", 2)), 2);
});

test("a text anchor whose quote left its page moves to the nearest page that has it; the later page wins a tie", () => {
  assert.equal(pageOf(["Cover", "Intro", "Lanterns glow"], text("Lanterns glow", 1)), 3);
  assert.equal(pageOf(["Lanterns glow", "x", "y", "z", "Lanterns glow"], text("Lanterns glow", 4)), 5);
  assert.equal(pageOf(["Lanterns glow", "x", "Lanterns glow"], text("Lanterns glow", 2)), 3);
  assert.equal(pageOf(["Cover"], text("Lanterns glow", 1)), null);
  // a page that no longer exists: search all pages
  assert.equal(pageOf(["Lanterns glow"], text("Lanterns glow", 4)), 1);
});

test("a marked area keeps its page and rect, and goes lost only when the page is gone", () => {
  assert.equal(pageOf(["", "", ""], region(3)), 3);
  assert.equal(pageOf(["", ""], region(3)), null);
  assert.equal(pageOf([""], region(1)), 1); // images: one page
});

test("reanchorPages patches what moved or got lost or found, and nothing else", () => {
  const moved = text("Lanterns glow", 1, { v: "page", start: 0, end: 13 });
  const threads = [
    thread("c_0001", moved),
    thread("c_0002", text("Cover", 1)), // unchanged
    thread("c_0003", region(2)), // page 2 still there
    thread("c_0004", region(4)), // page gone
    thread("c_0005", text("Vanished", 1)),
    thread("c_0006", text("Cover", 1), true), // lost before, back now
    thread("c_0007", region(4), true), // lost already: no patch
    thread("c_0008", null),
    thread("c_0009", { quote: "line", startLine: 3, endLine: 3 }), // a text-file anchor: not ours
  ];
  const patches = reanchorPages(["Cover", "Intro", "Lanterns glow"], threads);
  assert.deepEqual(patches, [
    { id: "c_0001", anchor: { quote: "Lanterns glow", startLine: 0, endLine: 0, page: 3 } },
    { id: "c_0004", lost: true },
    { id: "c_0005", lost: true },
    { id: "c_0006", lost: false },
  ]);
});

test("a moved marked area would keep its rect (images never move it)", () => {
  assert.deepEqual(reanchorPages([""], [thread("c_0001", region(1))]), []);
});

test("labels: page, page and marked area, and an image's marked area", () => {
  assert.equal(pageLabel(text("x", 3), "pdf"), "page 3");
  assert.equal(pageLabel(region(3), "pdf"), "page 3 · marked area");
  assert.equal(pageLabel(region(1), "image"), "marked area");
});

// ---- rect maths

test("boundsToRect: page widths to page fractions, clipped to the page", () => {
  // a page twice as tall as wide: y in page widths halves as a fraction of the height
  assert.deepEqual(boundsToRect({ x0: 0.1, y0: 0.2, x1: 0.5, y1: 1.0 }, 2), { x: 0.1, y: 0.1, w: 0.4, h: 0.4 });
  assert.deepEqual(boundsToRect({ x0: -0.2, y0: -0.1, x1: 0.3, y1: 0.3 }, 1), { x: 0, y: 0, w: 0.3, h: 0.3 });
  assert.deepEqual(boundsToRect({ x0: 0.9, y0: 0.9, x1: 1.4, y1: 1.2 }, 1), { x: 0.9, y: 0.9, w: 0.1, h: 0.1 });
  assert.equal(boundsToRect({ x0: 1.1, y0: 0.2, x1: 1.4, y1: 0.4 }, 1), null, "off the page");
});

test("round keeps a rect inside the page", () => {
  const r = round({ x: 0.333333333, y: 0.666666666, w: 0.666666667, h: 0.333333334 });
  assert.ok(r.x + r.w <= 1 && r.y + r.h <= 1, JSON.stringify(r));
});

test("padRect grows each side and clips to the page", () => {
  const r = padRect({ x: 0.05, y: 0.5, w: 0.2, h: 0.2 }, 0.1, 0.1);
  assert.deepEqual(round(r), { x: 0, y: 0.4, w: 0.35, h: 0.4 });
  assert.ok(Math.abs(padRect({ x: 0.9, y: 0.9, w: 0.1, h: 0.1 }, 0.05, 0.05).w - 0.15) < 1e-9);
});

test("rectToPixels: whole pixels, at least one, never outside the picture", () => {
  assert.deepEqual(rectToPixels({ x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, 200, 100), { sx: 50, sy: 50, sw: 100, sh: 25 });
  assert.deepEqual(rectToPixels({ x: 0.999, y: 0.999, w: 0.0001, h: 0.0001 }, 200, 100), { sx: 199, sy: 99, sw: 1, sh: 1 });
  assert.deepEqual(rectToPixels({ x: 0.1, y: 0.1, w: 0.9, h: 0.9 }, 10, 10), { sx: 1, sy: 1, sw: 9, sh: 9 });
});

test("containsPoint and fitScale", () => {
  const r = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
  assert.equal(containsPoint(r, 0.2, 0.2), true);
  assert.equal(containsPoint(r, 0.31, 0.2), false);
  assert.equal(fitScale(4000, 1000, 2000), 0.5);
  assert.equal(fitScale(800, 600, 2000), 1);
});

// ---- marks

const stroke = (tool: Stroke["tool"], points: [number, number][], size = 0.01): Stroke => ({
  id: "s",
  tool,
  color: "#ef4444",
  size,
  points: points.map(([x, y]) => ({ x, y })),
});

test("strokeBounds: a box's corners, a circle's whole round, an arrow's head, ink included", () => {
  const box = strokeBounds(stroke("box", [[0.5, 0.4], [0.2, 0.1]], 0.02))!;
  assert.deepEqual([box.x0, box.y0, box.x1, box.y1].map((n) => Math.round(n * 1e6) / 1e6), [0.19, 0.09, 0.51, 0.41]);
  const c = strokeBounds(stroke("circle", [[0.2, 0.5], [0.4, 0.5]], 0))!;
  assert.deepEqual([c.x0, c.y0, c.x1, c.y1].map((n) => Math.round(n * 1e6) / 1e6), [0.2, 0.4, 0.4, 0.6]);
  const a = strokeBounds(stroke("arrow", [[0.1, 0.1], [0.5, 0.1]], 0.01))!;
  assert.ok(a.y0 < 0.1 - 0.03 && a.y1 > 0.1 + 0.03, "room for the head");
  const p = strokeBounds(stroke("pen", [[0.3, 0.3], [0.1, 0.5], [0.2, 0.2]], 0.01))!;
  assert.deepEqual([p.x0, p.y0, p.x1, p.y1].map((n) => Math.round(n * 1e6) / 1e6), [0.09, 0.19, 0.31, 0.51]);
  assert.equal(strokeBounds(stroke("box", [[0.1, 0.1]])), null, "a click draws nothing");
});

test("marksBounds covers every mark", () => {
  const b = marksBounds([stroke("box", [[0.1, 0.1], [0.2, 0.2]], 0), stroke("box", [[0.5, 0.6], [0.7, 0.8]], 0)]);
  assert.deepEqual(b, { x0: 0.1, y0: 0.1, x1: 0.7, y1: 0.8 });
  assert.equal(marksBounds([]), null);
});
