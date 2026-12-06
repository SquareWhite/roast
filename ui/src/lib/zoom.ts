// Zoom and pan maths for a picture on a canvas (components/image): fit,
// zoom about a point, pan, the limits, and screen <-> image coordinates.
// Adapted from Plannotator's packages/ui/components/imageZoom.ts (the view
// as a translate plus a scale, Fit never above 1, zoom about a point, the
// wheel's travel and zoom factor, the clamp that never loses the image).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// roast changes: Fit works in the box less a margin on each side (the docks,
// the pinned Threads panel), the image can't be zoomed past 5%–800%, +/−
// step through fixed levels, and a plain wheel always pans (only ⌘/Ctrl +
// wheel, or a pinch, zooms: no latch guessing which one a gesture meant).
// Holding ⌘ (Ctrl off a Mac) for the hand is roast's. Pure, so tests can check it.
//
// A view is where the image's top-left corner sits in the box (CSS pixels)
// and its scale (1 = the image's own pixels).

export interface Size {
  width: number;
  height: number;
}

export interface View {
  x: number;
  y: number;
  scale: number;
}

/** The box's margins that Fit keeps clear (CSS pixels): a dock, the pinned Threads panel. */
export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Limits {
  min: number;
  max: number;
}

export const NO_MARGINS: Margins = { top: 0, right: 0, bottom: 0, left: 0 };

/** 5%: a big screenshot still shows as a thumbnail. */
export const ZOOM_MIN = 0.05;
/** 800%: an image pixel is then 8 screen pixels, enough to read any screenshot. */
export const ZOOM_MAX = 8;
/** The levels + and − step through. */
export const ZOOM_STEPS = [0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
/** Wheel zoom: factor = exp(-deltaY * sensitivity), deltaY capped so a mouse notch is about 1.28x and a pinch stays smooth. */
export const WHEEL_ZOOM_SENSITIVITY = 0.01;
export const WHEEL_ZOOM_DELTA_CAP = 25;

const valid = (s: Size | null | undefined): s is Size => !!s && s.width > 0 && s.height > 0;

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** The box less its margins (never below 1 px). */
export function innerSize(box: Size, m: Margins = NO_MARGINS): Size {
  return { width: Math.max(1, box.width - m.left - m.right), height: Math.max(1, box.height - m.top - m.bottom) };
}

/** The scale at which the whole image fits the box inside its margins, never above `most` (1: a small image isn't blown up). */
export function fitScale(image: Size, box: Size, m: Margins = NO_MARGINS, most = 1): number {
  if (!valid(image) || !valid(box)) return 1;
  const inner = innerSize(box, m);
  return Math.min(most, inner.width / image.width, inner.height / image.height);
}

/** 5% to 800%, widened to take in Fit (a huge image's Fit can be below 5%). */
export function zoomLimits(fit: number): Limits {
  return { min: Math.min(ZOOM_MIN, fit), max: Math.max(ZOOM_MAX, fit) };
}

/** One axis: centred in the margins when it fits between them, else kept covering the space between them (never lost off screen). */
function placeAxis(pos: number, content: number, room: number, near: number, far: number): number {
  const inner = room - near - far;
  if (content <= inner) return near + (inner - content) / 2;
  return clamp(pos, room - far - content, near);
}

/** The scale within the limits, and the image centred, or covering the space inside the margins, on each axis. */
export function clampView(view: View, image: Size, box: Size, m: Margins, limits: Limits): View {
  const scale = clamp(view.scale, limits.min, limits.max);
  return {
    scale,
    x: placeAxis(view.x, image.width * scale, box.width, m.left, m.right),
    y: placeAxis(view.y, image.height * scale, box.height, m.top, m.bottom),
  };
}

/** Fit: the whole image, centred inside the margins. */
export function fitView(image: Size, box: Size, m: Margins = NO_MARGINS, most = 1): View {
  const fit = fitScale(image, box, m, most);
  return clampView({ x: 0, y: 0, scale: fit }, image, box, m, zoomLimits(fit));
}

/** Zoom to `scale` about a point of the box, so the image pixel under it stays under it (as far as the clamp allows). */
export function zoomTo(view: View, scale: number, px: number, py: number, image: Size, box: Size, m: Margins, limits: Limits): View {
  const s = clamp(scale, limits.min, limits.max);
  const ratio = s / view.scale;
  return clampView({ x: px - (px - view.x) * ratio, y: py - (py - view.y) * ratio, scale: s }, image, box, m, limits);
}

/** Zoom by `factor` about a point of the box. */
export function zoomAt(view: View, factor: number, px: number, py: number, image: Size, box: Size, m: Margins, limits: Limits): View {
  return zoomTo(view, view.scale * factor, px, py, image, box, m, limits);
}

/** The middle of the box inside its margins: where the keys and the dock zoom about. */
export function centreOf(box: Size, m: Margins = NO_MARGINS): { x: number; y: number } {
  const inner = innerSize(box, m);
  return { x: m.left + inner.width / 2, y: m.top + inner.height / 2 };
}

/** Moves the image by a pointer's travel (a scroll's, negated by the caller). */
export function panBy(view: View, dx: number, dy: number, image: Size, box: Size, m: Margins, limits: Limits): View {
  return clampView({ x: view.x + dx, y: view.y + dy, scale: view.scale }, image, box, m, limits);
}

/** Puts the image point (`ix`, `iy`, its own pixels) in the middle of the box's inside, as far as the clamp allows. */
export function centreOn(view: View, ix: number, iy: number, image: Size, box: Size, m: Margins, limits: Limits): View {
  const c = centreOf(box, m);
  return clampView({ x: c.x - ix * view.scale, y: c.y - iy * view.scale, scale: view.scale }, image, box, m, limits);
}

/** Whether the image is larger than the space inside the margins on either axis (so there's something to pan). */
export function overflows(view: View, image: Size, box: Size, m: Margins = NO_MARGINS): boolean {
  const inner = innerSize(box, m);
  return image.width * view.scale > inner.width + 0.5 || image.height * view.scale > inner.height + 0.5;
}

/** Two views the same on screen (half a pixel, a thousandth of scale). */
export function sameView(a: View, b: View): boolean {
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.scale - b.scale) < 0.001;
}

/** A point of the box in the image's own pixels. Not clamped. */
export function toImage(view: View, px: number, py: number): { x: number; y: number } {
  return { x: (px - view.x) / view.scale, y: (py - view.y) / view.scale };
}

/** An image pixel's place in the box. */
export function toBox(view: View, ix: number, iy: number): { x: number; y: number } {
  return { x: view.x + ix * view.scale, y: view.y + iy * view.scale };
}

/** The part of the image the box shows, in its own pixels (clipped to the image); null when none of it does. */
export function visibleRect(view: View, image: Size, box: Size): { x: number; y: number; w: number; h: number } | null {
  const a = toImage(view, 0, 0);
  const b = toImage(view, box.width, box.height);
  const x0 = clamp(a.x, 0, image.width);
  const y0 = clamp(a.y, 0, image.height);
  const x1 = clamp(b.x, 0, image.width);
  const y1 = clamp(b.y, 0, image.height);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The next level up (`dir` 1) or down (-1) from `scale`, within the limits. */
export function stepScale(scale: number, dir: 1 | -1, limits: Limits): number {
  const eps = 1e-3;
  const next = dir > 0 ? ZOOM_STEPS.find((s) => s > scale * (1 + eps)) : [...ZOOM_STEPS].reverse().find((s) => s < scale * (1 - eps));
  return clamp(next ?? (dir > 0 ? limits.max : limits.min), limits.min, limits.max);
}

/**
 * A wheel event's travel in CSS pixels. Lines (Firefox's mouse wheel) count
 * 16 px and pages the box's height. Shift turns a vertical wheel sideways.
 */
export function wheelTravel(e: { deltaX: number; deltaY: number; deltaMode: number; shiftKey: boolean }, pageHeight: number): { dx: number; dy: number } {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? pageHeight : 1;
  let dx = e.deltaX * unit;
  let dy = e.deltaY * unit;
  if (e.shiftKey && dx === 0) {
    dx = dy;
    dy = 0;
  }
  return { dx, dy };
}

/** The zoom factor for a wheel's vertical travel: up (negative) zooms in. */
export function wheelZoomFactor(dy: number): number {
  return Math.exp(-clamp(dy, -WHEEL_ZOOM_DELTA_CAP, WHEEL_ZOOM_DELTA_CAP) * WHEEL_ZOOM_SENSITIVITY);
}

/**
 * What a wheel event does: with Ctrl or ⌘ held (a trackpad pinch arrives as
 * Ctrl + wheel) it zooms about the pointer; a plain wheel or two-finger
 * scroll always pans, at every zoom (at Fit there's nothing to pan, so it
 * does nothing).
 */
export function wheelAction(e: { ctrlKey: boolean; metaKey: boolean }): "zoom" | "pan" {
  return e.ctrlKey || e.metaKey ? "zoom" : "pan";
}

/** Whether a platform string (navigator.platform or the user agent) is Apple's: ⌘ there, Ctrl elsewhere. */
export function isMacPlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platform);
}

/** The key you hold for the hand (drag to pan, in any tool): ⌘ on a Mac, Ctrl elsewhere. */
export function handKey(mac: boolean): "Meta" | "Control" {
  return mac ? "Meta" : "Control";
}

/** Whether an event's modifiers still hold the hand's key (a missed keyup heals on the next pointer move). */
export function handHeld(e: { metaKey: boolean; ctrlKey: boolean }, mac: boolean): boolean {
  return mac ? e.metaKey : e.ctrlKey;
}

/** Between two views, `t` of the way (0–1): the scale eased in log space so a zoom looks even. */
export function lerpView(a: View, b: View, t: number): View {
  const scale = Math.exp(Math.log(a.scale) + (Math.log(b.scale) - Math.log(a.scale)) * t);
  // Keep the point that stays put still (zoom about it): interpolate the corner by the scale's progress.
  const k = a.scale === b.scale ? t : (scale - a.scale) / (b.scale - a.scale);
  return { scale, x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}
