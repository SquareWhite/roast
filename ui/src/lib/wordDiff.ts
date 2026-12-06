// Word-level highlights inside a changed pair of lines (a removed line and
// the added line that took its place): which words changed on each side.
// Written for roast: a small token LCS, no diff library. Plannotator runs
// the `diff` package's `diffWordsWithSpace` for this; roast's lines are
// short, so a table over their tokens does.
//
// `markPieces` lays the changed ranges over a line's highlighted pieces. Its
// walk follows `slicePieces` in Plannotator's packages/ui/utils/codeDiffSegments.ts
// (cut a line's colour runs at the diff's boundaries).
// Licence of the adapted part: MIT OR Apache-2.0.

import type { Piece } from "./highlight.ts";

/** A range of a line's characters, `[start, end)`. */
export type CharRange = [number, number];

/** The changed ranges on each side of a pair. */
export interface WordDiff {
  old: CharRange[];
  new: CharRange[];
}

/** Past this many token pairs (n × m) a pair isn't diffed: no word highlights. */
export const WORD_DIFF_LIMIT = 40_000;
/** Below this share of unchanged text the lines read as rewritten: no word highlights. */
export const WORD_DIFF_MIN_SAME = 0.4;

/** Words, runs of white space, and single other characters. */
export function tokens(line: string): string[] {
  return line.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
}

const blank = (s: string) => /^\s*$/.test(s);
const solid = (s: string) => s.replace(/\s+/g, "").length;

/** Which tokens of `a` and `b` are kept (in their longest common run), by index. */
function kept(a: readonly string[], b: readonly string[]): { a: boolean[]; b: boolean[] } | null {
  const keepA = a.map(() => false);
  const keepB = b.map(() => false);
  // The same start and end cost nothing.
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) keepA[lo] = keepB[lo++] = true;
  let ea = a.length;
  let eb = b.length;
  while (ea > lo && eb > lo && a[ea - 1] === b[eb - 1]) keepA[--ea] = keepB[--eb] = true;
  const n = ea - lo;
  const m = eb - lo;
  if (n === 0 || m === 0) return { a: keepA, b: keepB };
  if (n * m > WORD_DIFF_LIMIT) return null;
  // len[i][j]: the longest common run of a[lo+i..ea) and b[lo+j..eb).
  const w = m + 1;
  const len = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i * w + j] = a[lo + i] === b[lo + j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[lo + i] === b[lo + j]) {
      keepA[lo + i++] = true;
      keepB[lo + j++] = true;
    } else if (len[(i + 1) * w + j]! >= len[i * w + j + 1]!) i++;
    else j++;
  }
  return { a: keepA, b: keepB };
}

/** The changed tokens' ranges, merged across white space between them; changes of white space alone are dropped. */
function ranges(toks: readonly string[], keep: readonly boolean[]): CharRange[] {
  const out: CharRange[] = [];
  let at = 0;
  let gap = true; // only white space since the last range
  toks.forEach((t, k) => {
    const end = at + t.length;
    if (!keep[k] && !blank(t)) {
      const last = out[out.length - 1];
      if (last && gap) last[1] = end;
      else out.push([at, end]);
      gap = true;
    } else if (!blank(t)) gap = false;
    at = end;
  });
  return out;
}

/**
 * The words that changed between a removed line and the added line that
 * replaced it, or null when there's nothing to show: the lines are the same,
 * too long to diff, or too different (most of the line was rewritten, so the
 * whole row's colour says it already).
 */
export function wordDiff(before: string, after: string): WordDiff | null {
  if (before === after) return null;
  const a = tokens(before);
  const b = tokens(after);
  const keep = kept(a, b);
  if (!keep) return null;
  const same = a.reduce((s, t, k) => s + (keep.a[k] ? solid(t) : 0), 0);
  const most = Math.max(solid(before), solid(after));
  if (most === 0 || same / most < WORD_DIFF_MIN_SAME) return null;
  const d = { old: ranges(a, keep.a), new: ranges(b, keep.b) };
  return d.old.length === 0 && d.new.length === 0 ? null : d;
}

/**
 * A line's pieces with the ranges marked: each piece cut at the ranges'
 * edges, and the parts inside wrapped in `cls` (outermost, so a word keeps
 * its syntax colour inside the mark).
 */
export function markPieces(pieces: readonly Piece[], marks: readonly CharRange[], cls = "diff-word"): Piece[] {
  if (marks.length === 0) return [...pieces];
  const out: Piece[] = [];
  let at = 0;
  for (const p of pieces) {
    const start = at;
    const end = at + p.text.length;
    let cut = start;
    for (const [ms, me] of marks) {
      if (me <= cut || ms >= end) continue;
      const from = Math.max(ms, cut);
      const to = Math.min(me, end);
      if (from > cut) out.push({ text: p.text.slice(cut - start, from - start), classes: p.classes });
      out.push({ text: p.text.slice(from - start, to - start), classes: [cls, ...p.classes] });
      cut = to;
    }
    if (cut < end) out.push({ text: p.text.slice(cut - start), classes: p.classes });
    at = end;
  }
  return out;
}
