// Which mark is under the pointer, to grab and move it. Written for roast
// (Plannotator's ImageAnnotator has no hit testing). Pure, so tests can check it.
//
// Points and `tol` are in page widths, like the strokes. A mark is hit on its
// line, not inside it: a box or circle you drew around something leaves the
// inside free to draw in again.

import type { Point, Stroke } from "./types.ts";

/** Distance from `p` to the segment a–b. */
function toSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** How far `p` is from the stroke's line (its ink, roughly). */
export function strokeDistance(stroke: Stroke, p: Point): number {
  const pts = stroke.points;
  if (pts.length < 2) return Infinity;
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  switch (stroke.tool) {
    case "pen": {
      let d = Infinity;
      for (let i = 1; i < pts.length; i++) d = Math.min(d, toSegment(p, pts[i - 1]!, pts[i]!));
      return d;
    }
    case "arrow":
      return toSegment(p, a, b);
    case "circle": {
      const r = Math.hypot(b.x - a.x, b.y - a.y) / 2;
      return Math.abs(Math.hypot(p.x - (a.x + b.x) / 2, p.y - (a.y + b.y) / 2) - r);
    }
    case "box": {
      const c = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
      return Math.min(...c.map((q, i) => toSegment(p, q, c[(i + 1) % 4]!)));
    }
  }
}

/** The topmost stroke within `tol` of `p` (plus half its width), or null. */
export function strokeAt(strokes: readonly Stroke[], p: Point, tol: number): Stroke | null {
  for (let i = strokes.length - 1; i >= 0; i--) {
    const s = strokes[i]!;
    if (strokeDistance(s, p) <= tol + s.size / 2) return s;
  }
  return null;
}
