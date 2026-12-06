import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CSS_PER_PT,
  MAX_CANVAS_PIXELS,
  ZOOM_MAX,
  ZOOM_MIN,
  clampZoom,
  currentPage,
  keepPoint,
  pageZoom,
  parsePage,
  presetZoom,
  renderRatio,
  stackPins,
  wheelDelta,
  wheelZoomFactor,
  widthZoom,
  zoomStep,
  type Room,
} from "../ui/src/lib/pdfView.ts";

const LETTER = { w: 612, h: 792 };
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

// ---- zoom steps

test("zoom steps up and down through the list, and stops at the ends", () => {
  assert.equal(zoomStep(1, 1), 1.1);
  assert.equal(zoomStep(1, -1), 0.9);
  // Between steps: the next one that way.
  assert.equal(zoomStep(1.17, 1), 1.25);
  assert.equal(zoomStep(1.17, -1), 1.1);
  // A hair off a step still steps.
  assert.equal(zoomStep(1.249, 1), 1.5);
  assert.equal(zoomStep(ZOOM_MAX, 1), ZOOM_MAX);
  assert.equal(zoomStep(ZOOM_MIN, -1), ZOOM_MIN);
});

test("clampZoom keeps a zoom between 25% and 500%", () => {
  assert.equal(clampZoom(0.01), ZOOM_MIN);
  assert.equal(clampZoom(99), ZOOM_MAX);
  assert.equal(clampZoom(1.3), 1.3);
});

// ---- presets

const room = (over: Partial<Room> = {}): Room => ({ w: 1000, h: 800, side: 50, top: 24, bottom: 88, ...over });

test("Width fits the page's width to the room less its side gutters", () => {
  const z = widthZoom(LETTER, room());
  close(LETTER.w * CSS_PER_PT * z, 900);
  // Wider room, wider page; a phone's tiny gutters.
  close(LETTER.w * CSS_PER_PT * widthZoom(LETTER, room({ w: 390, side: 8 })), 374);
});

test("Page fits the whole page: the tighter of across and down", () => {
  const z = pageZoom(LETTER, room());
  // Down is tighter: 800 - 24 - 88 = 688 px for 792 pt.
  close(LETTER.h * CSS_PER_PT * z, 688);
  assert.ok(LETTER.w * CSS_PER_PT * z <= 900);
  // A landscape page in a tall room: across is tighter.
  const wide = { w: 792, h: 612 };
  const zw = pageZoom(wide, room({ w: 600, h: 1200 }));
  close(wide.w * CSS_PER_PT * zw, 500);
  assert.equal(presetZoom("width", LETTER, room()), widthZoom(LETTER, room()));
  assert.equal(presetZoom("page", LETTER, room()), pageZoom(LETTER, room()));
});

test("presets stay within the zoom limits and survive a room with no size", () => {
  assert.equal(widthZoom(LETTER, room({ w: 100000 })), ZOOM_MAX);
  assert.equal(pageZoom(LETTER, room({ w: 10, h: 10 })), ZOOM_MIN);
  assert.equal(widthZoom(LETTER, room({ w: 0 })), 1);
  assert.equal(pageZoom({ w: 0, h: 0 }, room()), 1);
});

// ---- wheel

test("the wheel zooms in going up, out going down, a mouse notch about 1.28x", () => {
  assert.ok(wheelZoomFactor(-10) > 1);
  assert.ok(wheelZoomFactor(10) < 1);
  close(wheelZoomFactor(-100), Math.exp(0.25));
  close(wheelZoomFactor(-1000), wheelZoomFactor(-100)); // capped
  close(wheelZoomFactor(0), 1);
  assert.equal(wheelDelta({ deltaY: 3, deltaMode: 1 }, 800), 48);
  assert.equal(wheelDelta({ deltaY: 1, deltaMode: 2 }, 800), 800);
  assert.equal(wheelDelta({ deltaY: 7, deltaMode: 0 }, 800), 7);
});

test("keepPoint scrolls so a point of the page stays under the pointer", () => {
  // The pointer at (500, 400) was a quarter across and half down page 2.
  // After the zoom page 2 is at (100, 200) and 1600 x 2000.
  const { dx, dy } = keepPoint({ left: 100, top: 200, width: 1600, height: 2000 }, 0.25, 0.5, 500, 400);
  assert.equal(100 + 0.25 * 1600 - dx, 500);
  assert.equal(200 + 0.5 * 2000 - dy, 400);
});

// ---- the current page

test("the current page is the one that fills most of the view", () => {
  const pages = [
    { top: -900, bottom: 100 },
    { top: 116, bottom: 1116 },
    { top: 1132, bottom: 2132 },
  ];
  assert.equal(currentPage(pages, 0, 800), 2);
  // Page 1 shows 50 px, page 2 shows 34 px: page 1.
  assert.equal(currentPage(pages, 50, 150), 1);
  // A tie goes to the upper page.
  assert.equal(currentPage([{ top: 0, bottom: 100 }, { top: 100, bottom: 200 }], 50, 150), 1);
});

test("between pages, or past them all, the nearest page is current", () => {
  const pages = [
    { top: 0, bottom: 1000 },
    { top: 1100, bottom: 2100 },
  ];
  assert.equal(currentPage(pages, 1010, 1090), 1); // as near: the upper one
  assert.equal(currentPage(pages, 1050, 1095), 2);
  assert.equal(currentPage(pages, 5000, 5800), 2);
  assert.equal(currentPage(pages, -900, -100), 1);
  assert.equal(currentPage([], 0, 100), 0);
});

test("a typed page is a whole number, kept within the document", () => {
  assert.equal(parsePage("3", 12), 3);
  assert.equal(parsePage(" 12 ", 12), 12);
  assert.equal(parsePage("40", 12), 12);
  assert.equal(parsePage("0", 12), 1);
  assert.equal(parsePage("2.5", 12), null);
  assert.equal(parsePage("x", 12), null);
  assert.equal(parsePage("1", 0), null);
});

// ---- rendering

test("a page renders at the screen's pixel ratio, less when the canvas would be too big", () => {
  assert.equal(renderRatio(800, 1000, 2), 2);
  assert.equal(renderRatio(800, 1000, 0), 1);
  const r = renderRatio(4000, 5000, 2);
  assert.ok(r < 2);
  close(4000 * r * 5000 * r, MAX_CANVAS_PIXELS, 1);
});

// ---- margin pins

test("pins sit at their anchors, and a crowded run steps down without overlapping", () => {
  assert.deepEqual(stackPins([100, 300], 24), [100, 300]);
  assert.deepEqual(stackPins([100, 110, 112], 24, 4), [100, 128, 156]);
  // In the anchors' order, whatever order they come in.
  assert.deepEqual(stackPins([112, 100, 110], 24, 4), [156, 100, 128]);
  // Equal anchors keep their order.
  assert.deepEqual(stackPins([50, 50], 24, 4), [50, 78]);
  assert.deepEqual(stackPins([], 24), []);
});
