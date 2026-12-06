// Scrolling a `roast diff` review. Written for roast (docs/code-review.md).
//
// - `tailRoom`: the room under the last file, so any file's header can reach
//   the stage's top (a short last file, a short diff), and none when the last
//   file is tall enough by itself.
// - `wheelDx`: how far a wheel or trackpad move scrolls code sideways when
//   lines don't wrap (each side of a Split, or a Unified file as one).

/**
 * The room to add after the last file so its top can scroll to the stage's
 * top: the stage's height less what's already under that top (the last file
 * and the padding after it). 0 when that's enough already.
 */
export function tailRoom(stageHeight: number, belowLastTop: number): number {
  if (!(stageHeight > 0) || !Number.isFinite(belowLastTop)) return 0;
  return Math.max(0, Math.ceil(stageHeight - Math.max(0, belowLastTop)));
}

/** Pixels per wheel line (deltaMode 1) and page (deltaMode 2), as browsers roughly use. */
const LINE = 16;
const PAGE = 400;

/**
 * The sideways part of a wheel event, in pixels: a mostly-sideways move
 * (a trackpad swipe, a tilt wheel), or Shift with a plain wheel. 0 for a
 * mostly-vertical move, so the stage scrolls as usual.
 */
export function wheelDx(e: { deltaX: number; deltaY: number; deltaMode: number; shiftKey: boolean }): number {
  const unit = e.deltaMode === 1 ? LINE : e.deltaMode === 2 ? PAGE : 1;
  if (e.shiftKey && e.deltaX === 0) return e.deltaY * unit;
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return e.deltaX * unit;
  return 0;
}
