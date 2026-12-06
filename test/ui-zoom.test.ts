// The image view's zoom and pan maths (ui/src/lib/zoom.ts): fit, zoom about
// a point, the clamp that never loses the image, screen <-> image coordinates,
// the +/− steps and what a wheel event means.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  centreOn,
  clampView,
  fitScale,
  fitView,
  lerpView,
  overflows,
  panBy,
  sameView,
  stepScale,
  toBox,
  toImage,
  visibleRect,
  handHeld,
  handKey,
  isMacPlatform,
  wheelAction,
  wheelTravel,
  wheelZoomFactor,
  zoomAt,
  zoomLimits,
  zoomTo,
  ZOOM_MAX,
  ZOOM_MIN,
  type Margins,
} from "../ui/src/lib/zoom.ts";

const box = { width: 1000, height: 800 };
const m: Margins = { top: 20, right: 20, bottom: 80, left: 20 };
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test("Fit: the whole image inside the margins, centred; never above 100% (a figure may ask for more)", () => {
  const big = { width: 3200, height: 1600 };
  // Inside the margins: 960 x 700. Width rules: 960 / 3200 = 0.3.
  near(fitScale(big, box, m), 0.3);
  const v = fitView(big, box, m);
  near(v.scale, 0.3);
  near(v.x, 20); // fills the width between the margins
  near(v.y, 20 + (700 - 480) / 2); // centred between top and bottom margins
  const small = { width: 200, height: 100 };
  equalView(fitView(small, box, m), { scale: 1, x: 20 + (960 - 200) / 2, y: 20 + (700 - 100) / 2 });
  near(fitScale(small, box, m, 3), 3);
});

test("the limits: 5% to 800%, widened to take in a Fit below 5%", () => {
  assert.deepEqual(zoomLimits(0.3), { min: ZOOM_MIN, max: ZOOM_MAX });
  assert.deepEqual(zoomLimits(0.01), { min: 0.01, max: ZOOM_MAX });
  assert.deepEqual(zoomLimits(10), { min: ZOOM_MIN, max: 10 });
});

test("zoom about a point keeps the image pixel under it", () => {
  const image = { width: 2000, height: 2000 };
  const lim = zoomLimits(fitScale(image, box, m));
  const v = { x: -100, y: -200, scale: 1 };
  const at = { x: 400, y: 300 };
  const before = toImage(v, at.x, at.y);
  const after = zoomAt(v, 1.5, at.x, at.y, image, box, m, lim);
  near(after.scale, 1.5);
  const still = toImage(after, at.x, at.y);
  near(still.x, before.x);
  near(still.y, before.y);
  // zoomTo lands on the scale asked for, clamped to the limits.
  near(zoomTo(v, 20, at.x, at.y, image, box, m, lim).scale, ZOOM_MAX);
  near(zoomTo(v, 0.001, at.x, at.y, image, box, m, lim).scale, ZOOM_MIN);
});

test("the clamp: a small image is centred, a large one can't leave the space between the margins", () => {
  const image = { width: 2000, height: 1000 };
  const lim = zoomLimits(fitScale(image, box, m));
  // Small (at 10%: 200 x 100): centred, whatever the pan.
  const small = panBy({ x: 0, y: 0, scale: 0.1 }, 5000, -5000, image, box, m, lim);
  equalView(small, { scale: 0.1, x: 20 + (960 - 200) / 2, y: 20 + (700 - 100) / 2 });
  // Large (at 100%): its left edge stops at the left margin, its right edge at the right one.
  const right = panBy({ x: 0, y: 0, scale: 1 }, 99999, 0, image, box, m, lim);
  near(right.x, m.left);
  const left = panBy({ x: 0, y: 0, scale: 1 }, -99999, -99999, image, box, m, lim);
  near(left.x, box.width - m.right - 2000);
  near(left.y, box.height - m.bottom - 1000);
  // Something always shows.
  const seen = visibleRect(left, image, box);
  assert.ok(seen && seen.w > 0 && seen.h > 0);
  assert.equal(clampView({ x: 0, y: 0, scale: 100 }, image, box, m, lim).scale, ZOOM_MAX);
});

test("screen <-> image coordinates round-trip; the visible part of the image", () => {
  const v = { x: -250, y: 40, scale: 2.5 };
  const p = toImage(v, 600, 333);
  const back = toBox(v, p.x, p.y);
  near(back.x, 600);
  near(back.y, 333);
  near(p.x, (600 + 250) / 2.5);
  const image = { width: 1000, height: 1000 };
  const seen = visibleRect(v, image, box)!;
  near(seen.x, 100);
  near(seen.y, 0);
  near(seen.w, 400); // 1000 px of box / 2.5
  near(seen.h, (800 - 40) / 2.5);
  assert.equal(visibleRect({ x: 2000, y: 0, scale: 1 }, image, box), null);
});

test("centre on an image point, as far as the clamp allows", () => {
  const image = { width: 4000, height: 4000 };
  const lim = zoomLimits(fitScale(image, box, m));
  const v = centreOn({ x: 0, y: 0, scale: 1 }, 2000, 2000, image, box, m, lim);
  const mid = toImage(v, 20 + 960 / 2, 20 + 700 / 2);
  near(mid.x, 2000);
  near(mid.y, 2000);
  // A corner: the image still covers the space between the margins.
  const corner = centreOn({ x: 0, y: 0, scale: 1 }, 0, 0, image, box, m, lim);
  near(corner.x, m.left);
  near(corner.y, m.top);
});

test("overflows: only when the image is larger than the space between the margins", () => {
  const image = { width: 960, height: 700 };
  assert.equal(overflows({ x: 0, y: 0, scale: 1 }, image, box, m), false);
  assert.equal(overflows({ x: 0, y: 0, scale: 1.01 }, image, box, m), true);
});

test("+ and − step through the levels, within the limits", () => {
  const lim = { min: ZOOM_MIN, max: ZOOM_MAX };
  assert.equal(stepScale(1, 1, lim), 1.25);
  assert.equal(stepScale(1, -1, lim), 0.75);
  assert.equal(stepScale(0.3, 1, lim), 0.33);
  assert.equal(stepScale(0.3, -1, lim), 0.25);
  assert.equal(stepScale(8, 1, lim), 8);
  assert.equal(stepScale(0.05, -1, lim), 0.05);
  assert.equal(stepScale(0.02, -1, { min: 0.02, max: 8 }), 0.02);
});

test("the wheel: travel in pixels and its zoom factor", () => {
  assert.deepEqual(wheelTravel({ deltaX: 0, deltaY: 3, deltaMode: 1, shiftKey: false }, 800), { dx: 0, dy: 48 });
  assert.deepEqual(wheelTravel({ deltaX: 0, deltaY: 10, deltaMode: 0, shiftKey: true }, 800), { dx: 10, dy: 0 });
  assert.ok(wheelZoomFactor(-100) > 1 && wheelZoomFactor(100) < 1);
  near(wheelZoomFactor(-1000), wheelZoomFactor(-25)); // capped
});

test("the wheel: a plain wheel always pans, ⌘ or Ctrl + wheel (a pinch) zooms", () => {
  // A mouse notch, a trackpad's two-finger scroll, a sideways swipe, Shift + wheel: all pan, whatever the zoom.
  assert.equal(wheelAction({ ctrlKey: false, metaKey: false }), "pan");
  // ⌘ + wheel (a Mac), Ctrl + wheel (elsewhere), and a pinch (Chrome sends it as Ctrl + wheel): zoom.
  assert.equal(wheelAction({ ctrlKey: false, metaKey: true }), "zoom");
  assert.equal(wheelAction({ ctrlKey: true, metaKey: false }), "zoom");
  assert.equal(wheelAction({ ctrlKey: true, metaKey: true }), "zoom");
});

test("a plain wheel at Fit has nothing to pan: the view stays put", () => {
  const image = { width: 1600, height: 1000 };
  const box = { width: 800, height: 600 };
  const m = { top: 24, right: 24, bottom: 88, left: 24 };
  const fit = fitView(image, box, m);
  const lim = zoomLimits(fit.scale);
  assert.ok(sameView(panBy(fit, 0, -120, image, box, m, lim), fit));
  assert.ok(sameView(panBy(fit, -80, 0, image, box, m, lim), fit));
  // Zoomed in, the same wheel moves the image.
  const zoomed = zoomTo(fit, 3, 400, 300, image, box, m, lim);
  const moved = panBy(zoomed, 0, -120, image, box, m, lim);
  near(moved.y, zoomed.y - 120);
  near(moved.x, zoomed.x);
});

test("the hand's key: ⌘ on a Mac, Ctrl elsewhere", () => {
  assert.equal(isMacPlatform("MacIntel"), true);
  assert.equal(isMacPlatform("iPad"), true);
  assert.equal(isMacPlatform("Win32"), false);
  assert.equal(isMacPlatform("Linux x86_64"), false);
  assert.equal(handKey(true), "Meta");
  assert.equal(handKey(false), "Control");
  assert.equal(handHeld({ metaKey: true, ctrlKey: false }, true), true);
  assert.equal(handHeld({ metaKey: false, ctrlKey: true }, true), false);
  assert.equal(handHeld({ metaKey: false, ctrlKey: true }, false), true);
  assert.equal(handHeld({ metaKey: true, ctrlKey: false }, false), false);
});

test("an eased jump keeps a zoom's fixed point still on the way", () => {
  const a = { x: 0, y: 0, scale: 1 };
  // Zoom to 2x about (100, 100): the corner goes to (-100, -100).
  const b = { x: -100, y: -100, scale: 2 };
  const mid = lerpView(a, b, 0.5);
  const p = toImage(mid, 100, 100);
  near(p.x, 100);
  near(p.y, 100);
  equalView(lerpView(a, b, 1), b);
});

function equalView(a: { x: number; y: number; scale: number }, b: { x: number; y: number; scale: number }): void {
  near(a.scale, b.scale);
  near(a.x, b.x);
  near(a.y, b.y);
}
