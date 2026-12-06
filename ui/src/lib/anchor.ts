// Adapted from Plannotator: packages/ui/hooks/useAnnotationHighlighter.ts
// (findTextInDOM: whitespace-normalised quote search, nearest copy to the
// comment's old place, later copy on a tie; the restore pass's moved/unanchored
// report) and packages/editor/restoredAnchors.ts (write back only what moved).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// roast works on the plain-text model (docModel.ts) instead of the DOM, so this
// module is pure and runs under node:test.

import type { Anchor, Thread } from "../../../src/shared/types.ts";
import { displayText, type DocModel } from "./docModel.ts";

/** What roast keeps in `Anchor.hint`: the quote's offsets in the model text. */
export interface Hint {
  v: 1;
  start: number;
  end: number;
}

export function isHint(x: unknown): x is Hint {
  if (typeof x !== "object" || x === null) return false;
  const h = x as Record<string, unknown>;
  return h.v === 1 && Number.isInteger(h.start) && Number.isInteger(h.end) && (h.start as number) < (h.end as number);
}

export interface Span {
  start: number;
  end: number;
}

const compactOf = (s: string) => s.replace(/\s+/g, "");

/** The span without whitespace at either end, or null when nothing is left. */
export function trimSpan(model: DocModel, start: number, end: number): Span | null {
  let s = Math.max(0, start);
  let e = Math.min(model.text.length, end);
  while (s < e && /\s/.test(model.text[s]!)) s++;
  while (e > s && /\s/.test(model.text[e - 1]!)) e--;
  return s < e ? { start: s, end: e } : null;
}

/** Source lines a span covers: the lines of its first and last characters. */
export function linesOf(model: DocModel, span: Span): { startLine: number; endLine: number } {
  return { startLine: model.lines[span.start]!, endLine: model.lines[span.end - 1]! };
}

/** The anchor for a selection between two model offsets, or null for a blank selection. */
export function anchorFor(model: DocModel, start: number, end: number): Anchor | null {
  const span = trimSpan(model, start, end);
  if (!span) return null;
  const quote = displayText(model, span.start, span.end);
  if (!quote) return null;
  const hint: Hint = { v: 1, start: span.start, end: span.end };
  return { quote, ...linesOf(model, span), hint };
}

/** Every place the quote occurs, whitespace ignored. */
export function findQuote(model: DocModel, quote: string): Span[] {
  const needle = compactOf(quote);
  if (!needle) return [];
  const found: Span[] = [];
  for (let at = model.compact.indexOf(needle); at !== -1; at = model.compact.indexOf(needle, at + 1)) {
    found.push({ start: model.cmap[at]!, end: model.cmap[at + needle.length - 1]! + 1 });
  }
  return found;
}

/** The hint's span when it still holds the quote. */
function spanFromHint(model: DocModel, anchor: Anchor): Span | null {
  if (!isHint(anchor.hint)) return null;
  const { start, end } = anchor.hint;
  if (end > model.text.length) return null;
  return compactOf(model.text.slice(start, end)) === compactOf(anchor.quote) ? { start, end } : null;
}

/**
 * Where an anchor sits in this version of the file: its hint when that still
 * lands on the quote, else the copy of the quote nearest its old start line
 * (the later copy on a tie: text added above pushes words down). Null when the
 * quote is gone.
 */
export function locate(model: DocModel, anchor: Anchor): Span | null {
  const hinted = spanFromHint(model, anchor);
  if (hinted) return hinted;
  const copies = findQuote(model, anchor.quote);
  let best: Span | null = null;
  let bestDistance = Infinity;
  for (const copy of copies) {
    const distance = Math.abs(model.lines[copy.start]! - anchor.startLine);
    if (distance <= bestDistance) {
      best = copy;
      bestDistance = distance;
    }
  }
  return best;
}

export interface ThreadPatch {
  id: string;
  anchor?: Anchor;
  lost?: boolean;
}

/**
 * Re-attach anchored threads to a new version of the file. Returns a patch for
 * each thread whose anchor (lines or hint) or lost flag changed, and nothing
 * for the rest. A lost thread keeps its old anchor. Figure threads are left
 * to `reanchorFigures` (figures.ts), and threads on a rendered web page to the page.
 */
export function reanchor(model: DocModel, threads: readonly Thread[]): ThreadPatch[] {
  const patches: ThreadPatch[] = [];
  for (const thread of threads) {
    const anchor = thread.anchor;
    if (!anchor || anchor.figure || anchor.dom) continue; // figures re-attach by figure (figures.ts), web page threads in the page (WebView)
    const span = locate(model, anchor);
    if (!span) {
      if (!thread.lost) patches.push({ id: thread.id, lost: true });
      continue;
    }
    const lines = linesOf(model, span);
    const hint = isHint(anchor.hint) ? anchor.hint : null;
    const moved =
      lines.startLine !== anchor.startLine ||
      lines.endLine !== anchor.endLine ||
      !hint ||
      hint.start !== span.start ||
      hint.end !== span.end;
    const patch: ThreadPatch = { id: thread.id };
    if (moved) patch.anchor = { quote: anchor.quote, ...lines, hint: { v: 1, start: span.start, end: span.end } satisfies Hint };
    if (thread.lost) patch.lost = false;
    if (patch.anchor || patch.lost !== undefined) patches.push(patch);
  }
  return patches;
}

/** "line 4" or "lines 4–6". */
export function lineLabel(a: { startLine: number; endLine: number }): string {
  return a.endLine > a.startLine ? `lines ${a.startLine}–${a.endLine}` : `line ${a.startLine}`;
}
