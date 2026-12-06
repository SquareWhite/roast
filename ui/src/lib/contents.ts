// A markdown doc's Contents panel: its headings (h1 to h3), how many open
// threads each section holds, and which section you're reading as the stage
// scrolls. Pure, so tests can check it.
//
// Adapted from Plannotator: packages/ui/utils/headingScrollSpy.ts
// (`currentBinding`: the last heading at or above the activation line, by
// binary search; the last heading at the document's end; the activation line
// 80 px down and one pixel's snap tolerance) and packages/ui/utils/
// annotationHelpers.ts (`buildTocHierarchy`, `getAnnotationCountBySection`:
// headings to level 3, a count per section).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// roast changes: a flat list (depth by indent, as Plannotator's
// TableOfContents draws it); a section runs to the next listed heading of
// any level, so a parent's count isn't its children's again; the counts are
// open threads by their current source line; heading tops come in as numbers.

import type { Thread } from "../../../src/shared/types.ts";
import type { Span } from "./anchor.ts";
import { displayText, type DocModel } from "./docModel.ts";
import { headingIds } from "./slug.ts";

/** How far below the stage's top a heading becomes the current one. */
export const ACTIVATION_OFFSET = 80;
/** A heading a pixel below the line still counts (a scroll lands on whole pixels). */
const SNAP_TOLERANCE = 1;
/** The deepest heading listed. */
export const MAX_LEVEL = 3;

export interface ContentsItem {
  /** The heading's block index in the model (`[data-block]`). */
  block: number;
  /** Its slug id on the page (null: no letters or digits). */
  id: string | null;
  level: number;
  text: string;
  /** Its source line. */
  line: number;
}

/** The doc's headings to level 3, in order. */
export function contentsOf(model: DocModel): ContentsItem[] {
  const ids = headingIds(model.blocks, model.bodies);
  const items: ContentsItem[] = [];
  model.blocks.forEach((b, i) => {
    if (b.type !== "heading" || (b.level ?? 1) > MAX_LEVEL) return;
    const start = model.starts[i]!;
    const text = displayText(model, start, start + model.lengths[i]!);
    if (text) items.push({ block: i, id: ids[i] ?? null, level: b.level ?? 1, text, line: b.startLine });
  });
  return items;
}

/** The section a source line falls in: the last heading at or above it (-1: before the first). */
export function sectionOf(items: readonly ContentsItem[], line: number): number {
  let at = -1;
  for (let i = 0; i < items.length && items[i]!.line <= line; i++) at = i;
  return at;
}

/** Open threads per section, by the line each sits on now (lost and whole-file ones count nowhere). */
export function sectionCounts(items: readonly ContentsItem[], threads: readonly Thread[], spans: ReadonlyMap<string, Span | null>, model: DocModel): number[] {
  const counts = items.map(() => 0);
  for (const t of threads) {
    if (t.state !== "open" || !t.anchor) continue;
    const s = spans.get(t.id);
    if (!s) continue;
    const at = sectionOf(items, model.lines[s.start] ?? t.anchor.startLine);
    if (at >= 0) counts[at]!++;
  }
  return counts;
}

/**
 * The section being read: the last heading whose top (in the scroller's
 * content pixels, in order) is at or above the activation line, the first
 * when none is yet, or the last once the stage is scrolled to its end.
 * -1 with no headings.
 */
export function activeSection(tops: readonly number[], scrollTop: number, maxScroll: number, offset = ACTIVATION_OFFSET): number {
  if (tops.length === 0) return -1;
  if (maxScroll > 0 && scrollTop >= maxScroll - 1) return tops.length - 1;
  const line = scrollTop + offset + SNAP_TOLERANCE;
  let low = 0;
  let high = tops.length - 1;
  let result = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (tops[mid]! <= line) {
      result = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return result;
}
