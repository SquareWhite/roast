// Adapted from Plannotator: packages/ui/components/ImageAnnotator/utils.ts
// (pen strokes through perfect-freehand, arrows, circles), cut down; roast
// adds the box and the mark's bounds.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import { getStroke } from "perfect-freehand";
import type { Point, Stroke } from "./types.ts";

const STROKE_OPTIONS = {
  size: 4,
  thinning: 0.5,
  smoothing: 0.5,
  streamline: 0.5,
};

/** Convert perfect-freehand output to SVG path data. */
function getSvgPathFromStroke(stroke: number[][]): string {
  if (!stroke.length) return "";
  const d: (string | number)[] = ["M", ...stroke[0]!, "Q"];
  stroke.forEach(([x0, y0], i, arr) => {
    const [x1, y1] = arr[(i + 1) % arr.length]!;
    d.push(x0!, y0!, (x0! + x1!) / 2, (y0! + y1!) / 2);
  });
  d.push("Z");
  return d.join(" ");
}

/** Render a freehand pen stroke using perfect-freehand. */
export function renderPenStroke(ctx: CanvasRenderingContext2D, points: Point[], color: string, size: number, scale = 1): void {
  if (points.length < 2) return;
  const scaled = points.map((p) => [p.x * scale, p.y * scale, p.pressure ?? 0.5]);
  const stroke = getStroke(scaled, { ...STROKE_OPTIONS, size: size * scale * 1.6 });
  ctx.fillStyle = color;
  ctx.fill(new Path2D(getSvgPathFromStroke(stroke)));
}

/** How far an arrowhead reaches back from the tip, for a stroke of this size. */
const headLength = (size: number) => size * 4;

/** Render an arrow from start to end point. */
export function renderArrow(ctx: CanvasRenderingContext2D, start: Point, end: Point, color: string, size: number, scale = 1): void {
  const x1 = start.x * scale;
  const y1 = start.y * scale;
  const x2 = end.x * scale;
  const y2 = end.y * scale;
  const head = headLength(size) * scale;
  ctx.strokeStyle = color;
  ctx.lineWidth = size * scale;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  const angle = Math.atan2(y2 - y1, x2 - x1);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
}

/** Render a circle from edge to edge (first point is one edge, drag to the opposite edge). */
export function renderCircle(ctx: CanvasRenderingContext2D, start: Point, end: Point, color: string, size: number, scale = 1): void {
  const x1 = start.x * scale;
  const y1 = start.y * scale;
  const x2 = end.x * scale;
  const y2 = end.y * scale;
  ctx.strokeStyle = color;
  ctx.lineWidth = size * scale;
  ctx.beginPath();
  ctx.arc((x1 + x2) / 2, (y1 + y2) / 2, Math.hypot(x2 - x1, y2 - y1) / 2, 0, Math.PI * 2);
  ctx.stroke();
}

/** Render a box between two corners. Written for roast. */
export function renderBox(ctx: CanvasRenderingContext2D, start: Point, end: Point, color: string, size: number, scale = 1): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = size * scale;
  ctx.lineJoin = "round";
  ctx.strokeRect(Math.min(start.x, end.x) * scale, Math.min(start.y, end.y) * scale, Math.abs(end.x - start.x) * scale, Math.abs(end.y - start.y) * scale);
}

/** Render a stroke based on its tool type. */
export function renderStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, scale = 1): void {
  if (stroke.points.length < 2) return;
  const first = stroke.points[0]!;
  const last = stroke.points[stroke.points.length - 1]!;
  switch (stroke.tool) {
    case "pen":
      renderPenStroke(ctx, stroke.points, stroke.color, stroke.size, scale);
      break;
    case "arrow":
      renderArrow(ctx, first, last, stroke.color, stroke.size, scale);
      break;
    case "circle":
      renderCircle(ctx, first, last, stroke.color, stroke.size, scale);
      break;
    case "box":
      renderBox(ctx, first, last, stroke.color, stroke.size, scale);
      break;
  }
}

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What a stroke covers, in its own units, ink included. Written for roast. */
export function strokeBounds(stroke: Stroke): Bounds | null {
  const pts = stroke.points;
  if (pts.length < 2) return null;
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  let b: Bounds;
  let ink = stroke.size / 2;
  if (stroke.tool === "circle") {
    const cx = (first.x + last.x) / 2;
    const cy = (first.y + last.y) / 2;
    const r = Math.hypot(last.x - first.x, last.y - first.y) / 2;
    b = { x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r };
  } else {
    const use = stroke.tool === "pen" ? pts : [first, last];
    b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const p of use) {
      b.x0 = Math.min(b.x0, p.x);
      b.y0 = Math.min(b.y0, p.y);
      b.x1 = Math.max(b.x1, p.x);
      b.y1 = Math.max(b.y1, p.y);
    }
    if (stroke.tool === "arrow") ink = Math.max(ink, headLength(stroke.size));
    if (stroke.tool === "pen") ink = stroke.size;
  }
  return { x0: b.x0 - ink, y0: b.y0 - ink, x1: b.x1 + ink, y1: b.y1 + ink };
}

/** What all the strokes cover together, or null when none draws anything. */
export function marksBounds(strokes: readonly Stroke[]): Bounds | null {
  let out: Bounds | null = null;
  for (const s of strokes) {
    const b = strokeBounds(s);
    if (!b) continue;
    out = out ? { x0: Math.min(out.x0, b.x0), y0: Math.min(out.y0, b.y0), x1: Math.max(out.x1, b.x1), y1: Math.max(out.y1, b.y1) } : b;
  }
  return out;
}
