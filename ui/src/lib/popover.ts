// Where a popover goes next to the passage it belongs to, and the media
// query hook that picks the narrow layout. Pure maths, so tests can check it.
//
// Adapted from Plannotator's packages/ui/components/CommentPopover.tsx
// (computeCommentPopoverPosition: below the anchor, flipped above when there's
// more room there, centred on it and kept inside the bounds) and
// packages/ui/hooks/useIsMobile.ts (a matchMedia hook), cut down.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import { useEffect, useState } from "react";

/** A box in viewport pixels. */
export interface Box {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

export interface PopoverPlace {
  /** Page coordinates (scroll included): the popover moves with the page, the page never moves for it. */
  top: number;
  left: number;
  width: number;
  /** The popover grows upward from `top` (translateY(-100%)). */
  above: boolean;
  /** The room it has on its side of the anchor; its content scrolls past that. */
  maxHeight: number;
}

const MAX_WIDTH = 384;
const GAP = 8;
/** Below this much room under the anchor, the popover flips above when there's more room there. */
const ROOM = 280;
/** It never gets shorter than this, even when there's less room on both sides. */
const MIN_HEIGHT = 160;

/**
 * Places a popover by `anchor` (viewport pixels) inside `bounds` (the visible
 * part of the viewport: under the sticky header, inside the side gutters).
 * `scrollX`/`scrollY` turn the result into page coordinates.
 */
export function placePopover(anchor: Box, bounds: Box, scrollX: number, scrollY: number): PopoverPlace {
  const width = Math.min(MAX_WIDTH, bounds.right - bounds.left);
  const spaceBelow = Math.max(0, bounds.bottom - anchor.bottom - GAP);
  const spaceAbove = Math.max(0, anchor.top - bounds.top - GAP);
  const above = spaceBelow < ROOM && spaceAbove > spaceBelow;
  const top = above ? anchor.top - GAP : anchor.bottom + GAP;
  let left = (anchor.left + anchor.right) / 2 - width / 2;
  left = Math.max(bounds.left, Math.min(left, bounds.right - width));
  return { top: top + scrollY, left: left + scrollX, width, above, maxHeight: Math.max(MIN_HEIGHT, above ? spaceAbove : spaceBelow) };
}

/** Which line box to anchor on: a number picks one (clamped), else the first or last. Empty boxes don't count. */
export type RectPick = number | "first" | "last";

export function pickRect(rects: readonly Box[], at: RectPick): Box | null {
  const shown = rects.filter((r) => r.bottom > r.top && r.right > r.left);
  if (shown.length === 0) return null;
  if (at === "first") return shown[0]!;
  if (at === "last") return shown[shown.length - 1]!;
  return shown[Math.max(0, Math.min(at, shown.length - 1))]!;
}

/** The line box under a click, as a pick for `pickRect` (the first when none is). */
export function pickAt(rects: readonly Box[], x: number, y: number): number {
  const shown = rects.filter((r) => r.bottom > r.top && r.right > r.left);
  const hit = shown.findIndex((r) => y >= r.top && y <= r.bottom && x >= r.left - 2 && x <= r.right + 2);
  return hit >= 0 ? hit : Math.max(0, shown.findIndex((r) => y >= r.top && y <= r.bottom));
}

/** True while the media query matches. */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    mql.addEventListener("change", onChange);
    setMatches(mql.matches);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/** The layout with the threads sidebar beside the file (Tailwind's `lg`). Below it: popovers and a drawer. */
export const WIDE_QUERY = "(min-width: 1024px)";
