// A markdown doc's Source view: the raw markdown in the code view, with the
// same threads. Threads anchor to the rendered doc's text (docModel.ts: a
// quote, its source lines and a hint), so the two views need a map between
// the rendered text and the raw source, both ways:
//
// - a thread's span in the rendered text → where to mark it in the source;
// - a selection (or gutter lines) in the source → the thread's anchor in the
//   rendered text, so a thread made in the Source view shows in the rendered
//   one, and the agent gets the same kind of quote.
//
// The map works line range by line range: the rendered text of lines a..b is
// (nearly always) a subsequence of the source of lines a..b, since rendering
// only drops syntax (`**`, `#`, a link's URL). A greedy walk pairs each
// rendered character (whitespace aside) with the next equal source
// character. Where that fails (raw HTML, an entity), a span falls back to its
// whole lines. Pure, so tests can check it. Written for roast.

import type { Anchor } from "../../../src/shared/types.ts";
import { anchorFor, trimSpan, type Span } from "./anchor.ts";
import type { DocModel } from "./docModel.ts";
import { isFigureAnchor } from "./figures.ts";

/** Offsets in `model.text` whose source line is within a..b, as [start, end). */
export function lineRange(model: DocModel, a: number, b: number): Span | null {
  let start = -1;
  let end = -1;
  for (let k = 0; k < model.lines.length; k++) {
    const l = model.lines[k]!;
    if (l < a) continue;
    if (l > b) break;
    if (start < 0) start = k;
    end = k + 1;
  }
  return start < 0 ? null : { start, end };
}

/** Rendered offsets paired with source offsets, for the lines a..b (each list in order). */
function align(doc: DocModel, src: DocModel, a: number, b: number): { doc: number[]; src: number[] } {
  const out = { doc: [] as number[], src: [] as number[] };
  const d = lineRange(doc, a, b);
  const s = lineRange(src, a, b);
  if (!d || !s) return out;
  let j = s.start;
  for (let k = d.start; k < d.end; k++) {
    const ch = doc.text[k]!;
    if (/\s/.test(ch)) continue;
    let at = j;
    while (at < s.end && src.text[at] !== ch) at++;
    if (at >= s.end) continue; // not in the source as drawn (raw HTML, an entity): skip it
    out.doc.push(k);
    out.src.push(at);
    j = at + 1;
  }
  return out;
}

/** Lines a..b of the source, without blank ends; null when they're blank. */
function wholeLines(src: DocModel, a: number, b: number): Span | null {
  const r = lineRange(src, a, b);
  return r ? trimSpan(src, r.start, r.end) : null;
}

/**
 * Where a thread sits in the source: its span in the rendered text, mapped;
 * its whole lines when the map can't place it; a figure thread on its
 * figure's lines. Null: lost, or nothing there to mark.
 */
export function sourceSpan(doc: DocModel, src: DocModel, anchor: Anchor, span: Span | null | undefined): Span | null {
  if (isFigureAnchor(anchor)) return wholeLines(src, anchor.startLine, anchor.endLine);
  if (!span) return null;
  const a = doc.lines[span.start] ?? anchor.startLine;
  const b = doc.lines[span.end - 1] ?? anchor.endLine;
  const m = align(doc, src, a, b);
  let first = -1;
  let last = -1;
  for (let i = 0; i < m.doc.length; i++) {
    const k = m.doc[i]!;
    if (k < span.start || k >= span.end) continue;
    if (first < 0) first = m.src[i]!;
    last = m.src[i]!;
  }
  return first >= 0 ? { start: first, end: last + 1 } : wholeLines(src, a, b);
}

/**
 * The anchor (in the rendered text) for a selection between two source
 * offsets: the rendered characters the selected source holds; when it holds
 * none (only syntax), its lines' rendered text. Null when those lines draw
 * no text (a blank line, a rule).
 */
export function anchorFromSource(doc: DocModel, src: DocModel, start: number, end: number): Anchor | null {
  const sel = trimSpan(src, start, end);
  if (!sel) return null;
  const a = src.lines[sel.start]!;
  const b = src.lines[sel.end - 1]!;
  const m = align(doc, src, a, b);
  let first = -1;
  let last = -1;
  for (let i = 0; i < m.src.length; i++) {
    const k = m.src[i]!;
    if (k < sel.start || k >= sel.end) continue;
    if (first < 0) first = m.doc[i]!;
    last = m.doc[i]!;
  }
  if (first >= 0) return anchorFor(doc, first, last + 1);
  const r = lineRange(doc, a, b);
  return r ? anchorFor(doc, r.start, r.end) : null;
}
