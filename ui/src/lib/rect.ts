// Rect maths for marked areas on a page. Written for roast. Pure.
//
// A `Rect` (shared/types.ts) is in fractions of the page's width and height.
// Marks (components/marks) are in page widths: x and y both divided by the
// page's width, so circles stay round.

import type { Rect } from "../../../src/shared/types.ts";
import type { Bounds } from "../components/marks/render.ts";

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** Bounds in page widths to a Rect on a page `aspect` (height / width) tall, clipped to the page. Null when nothing is left. */
export function boundsToRect(b: Bounds, aspect: number): Rect | null {
  const x0 = clamp01(b.x0);
  const x1 = clamp01(b.x1);
  const y0 = clamp01(b.y0 / aspect);
  const y1 = clamp01(b.y1 / aspect);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
  return round({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
}

/** Rounded to 5 places, never past the page's edge. */
export function round(r: Rect): Rect {
  const q = (n: number) => Math.round(n * 1e5) / 1e5;
  const x = q(r.x);
  const y = q(r.y);
  return { x, y, w: Math.min(q(r.w), q(1 - x)), h: Math.min(q(r.h), q(1 - y)) };
}

/** The rect grown by `dx` and `dy` (fractions) on each side, clipped to the page. */
export function padRect(r: Rect, dx: number, dy: number): Rect {
  const x0 = clamp01(r.x - dx);
  const y0 = clamp01(r.y - dy);
  const x1 = clamp01(r.x + r.w + dx);
  const y1 = clamp01(r.y + r.h + dy);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Whole pixels of a `width` x `height` picture the rect covers: at least one, never outside. */
export function rectToPixels(r: Rect, width: number, height: number): { sx: number; sy: number; sw: number; sh: number } {
  const sx = Math.min(width - 1, Math.max(0, Math.floor(r.x * width)));
  const sy = Math.min(height - 1, Math.max(0, Math.floor(r.y * height)));
  const ex = Math.min(width, Math.max(sx + 1, Math.ceil((r.x + r.w) * width)));
  const ey = Math.min(height, Math.max(sy + 1, Math.ceil((r.y + r.h) * height)));
  return { sx, sy, sw: ex - sx, sh: ey - sy };
}

/** True when the point (fractions of the page) is inside the rect. */
export function containsPoint(r: Rect, fx: number, fy: number): boolean {
  return fx >= r.x && fx <= r.x + r.w && fy >= r.y && fy <= r.y + r.h;
}

/** The scale (at most 1) that brings a `w` x `h` picture within `maxSide` on its longer side. */
export function fitScale(w: number, h: number, maxSide: number): number {
  const side = Math.max(w, h);
  return side > maxSide ? maxSide / side : 1;
}
