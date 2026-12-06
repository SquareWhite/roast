// The PDF view's maths, kept pure so tests need no layout engine: zoom steps
// and presets (Width, Page), the wheel's zoom factor, which page is current,
// how big a page's canvas may get, and stacking the margin pins.
//
// The wheel zoom (the factor from a wheel's travel, its cap and sensitivity,
// and turning lines and pages into pixels) is adapted from Plannotator's
// packages/ui/components/imageZoom.ts (wheelZoomFactor, wheelTravel,
// clampNumber). Copyright (c) backnotprop and Plannotator contributors.
// Licence: MIT OR Apache-2.0. The rest is written for roast.
//
// Zoom 1 (100%) is a PDF at its real size on screen: 96 CSS pixels to the
// inch, as pdf.js's own viewer has it, so a point is 4/3 CSS pixels.

/** CSS pixels per PDF point at 100%. */
export const CSS_PER_PT = 96 / 72;
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 5;
/** What − and + step through. */
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const;

/** Wheel zoom: factor = exp(-deltaY * sensitivity), deltaY capped, so a mouse notch is about 1.28x and a pinch stays smooth. */
export const WHEEL_ZOOM_SENSITIVITY = 0.01;
export const WHEEL_ZOOM_DELTA_CAP = 25;

export type PdfPreset = "width" | "page";

export interface Size {
  w: number;
  h: number;
}

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampZoom(zoom: number): number {
  return clampNumber(zoom, ZOOM_MIN, ZOOM_MAX);
}

/** The next step up (dir 1) or down (-1) from `zoom`; a zoom between steps goes to the nearer one that way. */
export function zoomStep(zoom: number, dir: 1 | -1): number {
  const eps = 0.005;
  if (dir > 0) return ZOOM_STEPS.find((s) => s > zoom + eps) ?? ZOOM_MAX;
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) if (ZOOM_STEPS[i]! < zoom - eps) return ZOOM_STEPS[i]!;
  return ZOOM_MIN;
}

/** The room the pages have on the stage: its size less the gutters on each side and the bands at the top and bottom. */
export interface Room {
  /** The stage's width and height (less the pinned Threads panel), CSS pixels. */
  w: number;
  h: number;
  /** Kept clear on each side (the margin pins, a panel on the left). */
  side: number;
  /** Kept clear at the top and at the bottom (the tool dock). */
  top: number;
  bottom: number;
}

/** Width: the page (in points) as wide as the room allows. */
export function widthZoom(page: Size, room: Room): number {
  if (!(page.w > 0) || !(room.w > 0)) return 1;
  return clampZoom(Math.max(1, room.w - 2 * room.side) / (page.w * CSS_PER_PT));
}

/** Page: the whole page fits, across and down. */
export function pageZoom(page: Size, room: Room): number {
  if (!(page.w > 0) || !(page.h > 0) || !(room.w > 0) || !(room.h > 0)) return 1;
  const across = Math.max(1, room.w - 2 * room.side) / (page.w * CSS_PER_PT);
  const down = Math.max(1, room.h - room.top - room.bottom) / (page.h * CSS_PER_PT);
  return clampZoom(Math.min(across, down));
}

export function presetZoom(preset: PdfPreset, page: Size, room: Room): number {
  return preset === "width" ? widthZoom(page, room) : pageZoom(page, room);
}

/**
 * A wheel event's travel in CSS pixels: lines count 16 px, pages the
 * stage's height. (Plannotator's wheelTravel, vertical only.)
 */
export function wheelDelta(e: { deltaY: number; deltaMode: number }, pageHeight: number): number {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? pageHeight : 1;
  return e.deltaY * unit;
}

/** The zoom factor for a wheel's vertical travel: up (negative) zooms in. */
export function wheelZoomFactor(dy: number): number {
  return Math.exp(-clampNumber(dy, -WHEEL_ZOOM_DELTA_CAP, WHEEL_ZOOM_DELTA_CAP) * WHEEL_ZOOM_SENSITIVITY);
}

/** A page's box on screen, top and bottom (viewport pixels). */
export interface Span {
  top: number;
  bottom: number;
}

/**
 * The current page (1-based): the one that fills most of the view. On a
 * tie, the upper one. When none shows (between pages, far off), the
 * nearest one. 0 when there are no pages.
 */
export function currentPage(pages: readonly Span[], viewTop: number, viewBottom: number): number {
  let best = 0;
  let bestSeen = 0;
  let nearest = 0;
  let nearestGap = Infinity;
  pages.forEach((p, i) => {
    const seen = Math.min(p.bottom, viewBottom) - Math.max(p.top, viewTop);
    if (seen > bestSeen + 0.5) {
      best = i + 1;
      bestSeen = seen;
    }
    const gap = p.bottom < viewTop ? viewTop - p.bottom : p.top > viewBottom ? p.top - viewBottom : 0;
    if (gap < nearestGap) {
      nearest = i + 1;
      nearestGap = gap;
    }
  });
  return best || nearest;
}

/** The page a typed number means: a whole number within 1..count, else null. */
export function parsePage(text: string, count: number): number | null {
  const n = Number(text.trim());
  if (!Number.isInteger(n) || count < 1) return null;
  return clampNumber(n, 1, count);
}

/** pdf.js's own limit is 2^25; half that keeps zoomed pages light. Past it a page's bitmap is stretched a little. */
export const MAX_CANVAS_PIXELS = 2 ** 24;

/** The device pixels per CSS pixel to render a page `w` x `h` CSS pixels at: the screen's, less when that would be too big a canvas. */
export function renderRatio(w: number, h: number, dpr: number, maxPixels = MAX_CANVAS_PIXELS): number {
  const want = Math.max(1, Math.min(dpr || 1, 3));
  if (!(w > 0) || !(h > 0)) return want;
  return Math.min(want, Math.sqrt(maxPixels / (w * h)));
}

/**
 * The scroll that keeps a point of a page under the same screen point after
 * a zoom: the page's box after the zoom, the point as a share of the page
 * (`fx`, `fy`), and where it was on screen. Returns how far to scroll.
 */
export function keepPoint(after: { left: number; top: number; width: number; height: number }, fx: number, fy: number, clientX: number, clientY: number): { dx: number; dy: number } {
  return { dx: after.left + fx * after.width - clientX, dy: after.top + fy * after.height - clientY };
}

/**
 * Margin pins down a page: each wants to sit at its anchor's top (CSS
 * pixels from the page's top, in order of the anchors); none may overlap the
 * one above it, so a crowded run steps down `size + gap` at a time.
 */
export function stackPins(wants: readonly number[], size: number, gap = 4): number[] {
  const order = wants.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y || a.i - b.i);
  const out = new Array<number>(wants.length);
  let next = -Infinity;
  for (const { y, i } of order) {
    const at = Math.max(y, next);
    out[i] = at;
    next = at + size + gap;
  }
  return out;
}
