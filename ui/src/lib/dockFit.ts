// How the bottom docks fit the stage: one row, never wrapping, never meeting
// the zoom dock or a side panel. As room runs out the dock gives things up in
// steps, each measured, rather than wrapping into ragged rows. Pure, so tests
// need no layout engine; hud/Stage.tsx measures and applies it.
//
// The shape (a measured width resolved to a few named layouts, wide to
// narrow) follows Plannotator's
// packages/ui/components/compactHeaderLayout.ts (resolveCompactHeaderGeometry).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR
// Apache-2.0. The steps, the try-and-remember search and the placement are
// written for roast.
//
// The steps, in order (each keeps the ones before it):
//   0 full     everything, the zoom dock beside the tool dock
//   1 icons    Comment loses its word (an icon with a tooltip)
//   2 compact  the page step is just "3 / 12" (PgUp / PgDn still step), a
//              web page's address is shorter, a word switch (Split / Unified,
//              Rendered / Source) is one button that flips
//   3 swatch   the colours fold into one swatch that opens them
//   4 zoom     the zoom dock folds into the tool dock: "100%" opens − + and
//              the presets
//   5 stacked  two tidy rows (a phone): the view's tools, then the zoom,
//              Comment, theme, Threads and Submit

export const DOCK_LEVELS = ["full", "icons", "compact", "swatch", "zoom", "stacked"] as const;
export type DockLevelName = (typeof DOCK_LEVELS)[number];
export const MAX_DOCK_LEVEL = DOCK_LEVELS.length - 1;

/** What a dock's parts do at a level. */
export interface DockFit {
  level: number;
  /** Comment is an icon. */
  icons: boolean;
  /** Page step, address and word switches are compact. */
  compact: boolean;
  /** The colours are one swatch with a popover. */
  swatch: boolean;
  /** The zoom dock lives in the tool dock, as a "100%" button. */
  foldZoom: boolean;
  /** Two rows: the view's tools, then the rest. */
  stacked: boolean;
}

export function dockFit(level: number): DockFit {
  const at = (name: DockLevelName) => level >= DOCK_LEVELS.indexOf(name);
  return { level, icons: at("icons"), compact: at("compact"), swatch: at("swatch"), foldZoom: at("zoom"), stacked: at("stacked") };
}

/** The gap between the tool dock and the zoom dock beside it. */
export const DOCK_GAP = 12;

/** What the docks take across at a level: the tool dock, and the zoom dock beside it (with the gap) while it's its own. */
export function dockNeed(dock: number, zoom: number | null): number {
  return zoom && zoom > 0 ? dock + DOCK_GAP + zoom : dock;
}

/**
 * The level to show next, from what each level was measured to need
 * (`need`, by level; missing: not seen since the content last changed) and
 * the room the docks have. Too wide: one step further. Room to spare: one
 * step back when that step is known to fit, or isn't known (try it: if it
 * doesn't fit, the next measure steps forward again, and it's known then).
 */
export function nextLevel(level: number, need: ReadonlyMap<number, number>, room: number, max = MAX_DOCK_LEVEL): number {
  const now = need.get(level);
  if (now === undefined) return level;
  if (now > room + 0.5) return Math.min(max, level + 1);
  if (level > 0) {
    const below = need.get(level - 1);
    if (below === undefined || below <= room + 0.5) return level - 1;
  }
  return level;
}

/**
 * Where the tool dock's left edge goes in the band (0 = the band's left):
 * centred on `centre` (band pixels; the band's middle by default, else the
 * visible stage's: see `stageMiddle`), moved left just enough to keep clear
 * of a zoom dock at the band's right end, never past either end of the band.
 */
export function dockLeft(band: number, dock: number, zoom: number | null, centre = band / 2): number {
  const centred = centre - dock / 2;
  const most = zoom && zoom > 0 ? band - zoom - DOCK_GAP - dock : band - dock;
  return Math.max(0, Math.min(centred, most));
}

/** The least room the band keeps when it moves right of a side panel; less than that, it doesn't (a phone: the panel's an overlay). */
export const BAND_MIN = 320;

/**
 * The band's left edge (stage pixels): the stage's own margin, or past a side
 * panel (Pages, Contents, Files) that reaches down into the docks' row, when
 * that leaves the band `BAND_MIN` at least.
 */
export function bandLeft(margin: number, right: number, panels: readonly { right: number; bottom: number }[], rowTop: number): number {
  let left = margin;
  for (const p of panels) {
    if (p.bottom <= rowTop - 8) continue; // above the docks' row
    const past = p.right + DOCK_GAP;
    if (right - past >= BAND_MIN) left = Math.max(left, past);
  }
  return left;
}

/**
 * The middle of the visible stage (frame pixels): the part between the open
 * side panels on the left (Contents, Pages, Files; their right edges, however
 * far down they reach) and `right` (the frame's right less the pinned
 * Threads panel), where the view centres its column. A panel that would leave
 * less than `BAND_MIN` beside it is an overlay (a phone) and doesn't count.
 */
export function stageMiddle(right: number, panels: readonly { right: number }[]): number {
  let left = 0;
  for (const p of panels) if (right - p.right >= BAND_MIN) left = Math.max(left, p.right);
  return (left + right) / 2;
}
