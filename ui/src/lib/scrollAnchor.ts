// Where the reader is in a view that scrolls, kept as a place in the content
// rather than pixels, so a new version of the file (live reload), a new
// `roast`, or a reload of the tab puts them back on the same passage even
// when text came or went above it.
//
// Adapted from Plannotator: packages/ui/utils/scrollAnchor.ts (the anchor is
// the first block still visible at the top of the scroll box, plus how far
// its top sat from the box's top; restoring scrolls that block back to that
// offset). Plannotator names a block by its id; roast's blocks are
// positional, so an item is named by what it says (its text and the next
// item's), its group (a diff's file) and its source line, and found again by
// the closest match. Copyright (c) backnotprop and Plannotator contributors.
// Licence: MIT OR Apache-2.0.

/** One thing in the view that can hold the reader's place: a markdown block, a code line, a diff line, a PDF page. */
export interface ScrollItem {
  /** What it belongs to: a diff's file path; "" elsewhere. Only an item of the same group matches. */
  group: string;
  /** Its source line (a PDF: its page). */
  line: number;
  /** What it says (whitespace folded, cut short). "" when it has no text worth matching (a page). */
  text: string;
}

export interface ScrollAnchor extends ScrollItem {
  /** The next item's text, to tell copies apart ("}" lines, blank lines). */
  next: string;
  /** How far the box's top is below the item's top, in CSS pixels (negative: the item starts lower down). */
  offset: number;
}

const TEXT_MAX = 160;

/** Text as an anchor keeps it: whitespace folded, cut to a length. */
export function anchorText(s: string): string {
  return s.replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
}

/**
 * The item that holds the anchor's place in a new version: the same group,
 * then the same text and next text, else the same text, else (no text
 * matched: it was edited) the item at its line or the last one above it.
 * Among equals, the one nearest the old line. -1 when the group is gone.
 */
export function matchAnchor(items: readonly ScrollItem[], a: Pick<ScrollAnchor, "group" | "line" | "text" | "next">): number {
  let best = -1;
  let bestScore = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (it.group !== a.group) continue;
    const sameText = a.text !== "" && it.text === a.text;
    const score = sameText ? ((items[i + 1]?.text ?? "") === a.next ? 3 : 2) : it.line <= a.line ? 1 : 0;
    const distance = Math.abs(it.line - a.line);
    if (score > bestScore || (score === bestScore && distance < bestDistance)) {
      best = i;
      bestScore = score;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * The first item whose box reaches below `top` (the box's top), by binary
 * search over boxes in document order. -1 when none does.
 */
export function firstBelow(count: number, bottomOf: (i: number) => number, top: number): number {
  let lo = 0;
  let hi = count - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bottomOf(mid) > top + 1) {
      found = mid;
      hi = mid - 1;
    } else lo = mid + 1;
  }
  return found;
}

/** How far to scroll (positive: down) to bring the item whose top is `itemTop` back under the anchor's offset from the box's `top`. */
export function scrollDelta(itemTop: number, top: number, offset: number): number {
  return itemTop + offset - top;
}

// ---- the DOM side

/** A view's items: their elements in document order, and what each one is (its text through `anchorText`). */
export interface ScrollTarget {
  elements(): HTMLElement[];
  describe(el: HTMLElement): ScrollItem;
}

/** Where the reader is in `scroller` now, or null when the view has no items. */
export function captureAnchor(scroller: HTMLElement, target: ScrollTarget): ScrollAnchor | null {
  const els = target.elements().filter((el) => el.getClientRects().length > 0);
  if (els.length === 0) return null;
  const top = scroller.getBoundingClientRect().top;
  const at = firstBelow(els.length, (i) => els[i]!.getBoundingClientRect().bottom, top);
  if (at < 0) return null;
  const el = els[at]!;
  const item = target.describe(el);
  const next = els[at + 1] ? target.describe(els[at + 1]!).text : "";
  return { ...item, next, offset: top - el.getBoundingClientRect().top };
}

/** Scrolls `scroller` so the anchor's item is where it was. False when nothing matched (the view isn't drawn yet, or the place is gone). */
export function restoreAnchor(scroller: HTMLElement, target: ScrollTarget, a: ScrollAnchor): boolean {
  const els = target.elements().filter((el) => el.getClientRects().length > 0);
  const at = matchAnchor(
    els.map((el) => target.describe(el)),
    a,
  );
  if (at < 0) return false;
  const el = els[at]!;
  // An item that got shorter keeps the reader inside it.
  const offset = Math.min(a.offset, Math.max(0, el.getBoundingClientRect().height - 1));
  const dy = scrollDelta(el.getBoundingClientRect().top, scroller.getBoundingClientRect().top, offset);
  if (Math.abs(dy) >= 1) scroller.scrollTop += dy;
  return true;
}

export function isScrollAnchor(v: unknown): v is ScrollAnchor {
  if (typeof v !== "object" || v === null) return false;
  const a = v as Record<string, unknown>;
  return typeof a.group === "string" && typeof a.line === "number" && typeof a.text === "string" && typeof a.next === "string" && typeof a.offset === "number";
}
