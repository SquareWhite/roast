// The tab's model of a `roast diff` review: each file's patch as rows (hunk
// headers and numbered lines), rows picked in the gutter or by a selection as
// a diff anchor, where each thread sits, and threads grouped by file. Written
// for roast. Pure: no DOM, so it runs under node:test.
//
// Lines come from `diffHunkLines` (src/diff/files.ts, adapted from Plannotator's
// packages/core/diff-files.ts), the same parser the server's anchors use.

import type { DiffFile } from "../../../src/shared/api.ts";
import type { Anchor, DiffSide, Thread } from "../../../src/shared/types.ts";
import { diffHunkLines } from "../../../src/diff/files.ts";
import type { Span } from "./anchor.ts";
import { lineLabel } from "./anchor.ts";
import { highlightLines, type Piece } from "./highlight.ts";
import { CODE_DOCUMENT_HIGHLIGHT_LIMIT } from "./markdown.ts";
import { inTreeOrder } from "./diffTree.ts";

/** A hunk's `@@ -a,b +c,d @@ context` row. */
export interface HunkRow {
  kind: "hunk";
  /** Index of the hunk in the file, from 0. */
  hunk: number;
  label: string;
}

/** One line of a hunk, numbered on each side it exists on. */
export interface LineRow {
  kind: "context" | "add" | "del";
  hunk: number;
  oldLine: number | null;
  newLine: number | null;
  /** The line without its ` `/`+`/`-` prefix. */
  text: string;
}

export type DiffRow = HunkRow | LineRow;

/** `@@ -3,4 +3,6 @@ context`: the hunk's ranges as git prints them (an empty side names the line before it). */
function hunkLabel(h: { oldStart: number; oldEnd: number; newStart: number; newEnd: number; header: string }): string {
  const side = (start: number, end: number) => {
    const count = end - start;
    return `${count === 0 ? start - 1 : start},${count}`;
  };
  return `@@ -${side(h.oldStart, h.oldEnd)} +${side(h.newStart, h.newEnd)} @@${h.header ? ` ${h.header}` : ""}`;
}

/** A file's patch as rows, in order. [] for a binary file or a patch with no hunks; null when the patch can't be read. */
export function diffRows(patch: string): DiffRow[] | null {
  if (patch === "") return [];
  const hunks = diffHunkLines(patch);
  if (!hunks) return null;
  const rows: DiffRow[] = [];
  hunks.forEach((h, hunk) => {
    rows.push({ kind: "hunk", hunk, label: hunkLabel(h) });
    for (const l of h.lines) {
      if (l.kind === "context") rows.push({ kind: "context", hunk, oldLine: l.oldLine, newLine: l.newLine, text: l.text });
      else if (l.kind === "add") rows.push({ kind: "add", hunk, oldLine: null, newLine: l.newLine, text: l.text });
      else rows.push({ kind: "del", hunk, oldLine: l.oldLine, newLine: null, text: l.text });
    }
  });
  return rows;
}

/** The side a comment on this row counts on: removed lines the old side, added and unchanged lines the new. */
export function rowSide(row: LineRow): DiffSide {
  return row.kind === "del" ? "old" : "new";
}

/** The row's line number on `side`, or null when the row isn't on that side. */
export function lineOn(row: DiffRow, side: DiffSide): number | null {
  if (row.kind === "hunk") return null;
  return side === "old" ? row.oldLine : row.newLine;
}

export interface PickedLines {
  side: DiffSide;
  startLine: number;
  endLine: number;
}

/**
 * The lines rows `from`..`to` cover, as a gutter drag or a selection picks
 * them. The row the pick started on (`from`) sets the side; only rows on that
 * side and in that row's hunk count, so the lines are always contiguous on
 * one side. Null when the pick started on a hunk header or covers no line.
 */
export function pickLines(rows: readonly DiffRow[], from: number, to: number): PickedLines | null {
  const first = rows[from];
  if (!first || first.kind === "hunk") return null;
  const side = rowSide(first);
  let startLine = Infinity;
  let endLine = -Infinity;
  for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
    const row = rows[i];
    if (!row || row.hunk !== first.hunk) continue;
    const n = lineOn(row, side);
    if (n === null) continue;
    startLine = Math.min(startLine, n);
    endLine = Math.max(endLine, n);
  }
  return startLine <= endLine ? { side, startLine, endLine } : null;
}

/** Indices of the rows that show lines `startLine`..`endLine` of `side`. */
export function rowsOn(rows: readonly DiffRow[], side: DiffSide, startLine: number, endLine: number): number[] {
  const out: number[] = [];
  rows.forEach((row, i) => {
    const n = lineOn(row, side);
    if (n !== null && n >= startLine && n <= endLine) out.push(i);
  });
  return out;
}

/**
 * The anchor for rows `from`..`to` of a file: `{ path, side, startLine,
 * endLine, quote }`. The server fills `quote` and `context` from the diff
 * itself; the quote sent here is the same lines, so a comment still queued
 * (roast away) shows them too.
 */
export function diffAnchor(path: string, rows: readonly DiffRow[], from: number, to: number): Anchor | null {
  const picked = pickLines(rows, from, to);
  if (!picked) return null;
  const quote = rowsOn(rows, picked.side, picked.startLine, picked.endLine)
    .map((i) => (rows[i] as LineRow).text)
    .join("\n");
  return { quote, startLine: picked.startLine, endLine: picked.endLine, path, side: picked.side };
}

/** A comment on a whole file of the diff. */
export function wholeFileAnchor(path: string): Anchor {
  return { quote: "", startLine: 0, endLine: 0, path };
}

/** A line comment on a diff (not a whole-file one). */
export function isLineAnchor(anchor: Anchor | null): anchor is Anchor & { path: string; side: DiffSide } {
  return anchor !== null && anchor.path !== undefined && anchor.side !== undefined && anchor.startLine > 0;
}

/** True when `anchor` is a comment on a diff file (lines or the whole file). */
export const isDiffAnchor = (anchor: Anchor | null): anchor is Anchor & { path: string } => anchor !== null && anchor.path !== undefined;

const FILE_STRIDE = 1e8;

/**
 * Where each anchored thread sits, for the threads panel's order: by file in
 * the order the view draws them (its file tree's, lib/diffTree.ts), a
 * whole-file comment first, then by line. Null for a
 * thread that's lost (its file left the diff) or changed (its lines are gone):
 * the panel lists those apart.
 */
export function diffSpans(threads: readonly Thread[], files: readonly Pick<DiffFile, "path">[]): Map<string, Span | null> {
  const m = new Map<string, Span | null>();
  const order = inTreeOrder(files);
  for (const t of threads) {
    if (!t.anchor) continue;
    const at = isDiffAnchor(t.anchor) ? order.findIndex((f) => f.path === t.anchor!.path) : -1;
    if (at < 0 || t.lost || t.changed) {
      m.set(t.id, null);
      continue;
    }
    const start = (at + 1) * FILE_STRIDE + (isLineAnchor(t.anchor) ? t.anchor.startLine * 2 + (t.anchor.side === "new" ? 1 : 0) : 0);
    m.set(t.id, { start, end: start + 1 });
  }
  return m;
}

/** Threads in a row, cut into runs by file (`anchor.path`), keeping their order. */
export function groupByFile(threads: readonly Thread[]): { path: string; threads: Thread[] }[] {
  const groups: { path: string; threads: Thread[] }[] = [];
  for (const t of threads) {
    const path = t.anchor?.path ?? "";
    const last = groups[groups.length - 1];
    if (last && last.path === path) last.threads.push(t);
    else groups.push({ path, threads: [t] });
  }
  return groups;
}

/** Open threads on each file (line and whole-file comments, changed ones too; not lost ones). */
export function openByPath(threads: readonly Thread[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of threads) {
    if (t.state !== "open" || t.lost || !isDiffAnchor(t.anchor)) continue;
    m.set(t.anchor.path, (m.get(t.anchor.path) ?? 0) + 1);
  }
  return m;
}

/**
 * Where a diff thread is, for its card: `lines 4–6 (new)`, or with the file
 * when the card isn't under its file's heading (`src/app.ts, line 4 (old)`).
 * A whole-file comment: "" or the path.
 */
export function diffWhere(anchor: Anchor, withPath: boolean): string {
  const path = anchor.path ?? "";
  if (!isLineAnchor(anchor)) return withPath ? path : "";
  const lines = `${lineLabel(anchor)} (${anchor.side})`;
  return withPath ? `${path}, ${lines}` : lines;
}

// --- Highlighting

/** Each line of one side, coloured, or null to draw it plain. A side over the code-file limit stays plain. */
export function highlightSide(text: string | null, language: string | undefined): Piece[][] | null {
  if (text === null || !language || text.length > CODE_DOCUMENT_HIGHLIGHT_LIMIT) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return highlightLines(lines, language);
}

/** The coloured pieces for one row from its side's highlighting, or null when they don't read exactly as the row. */
export function rowPieces(row: LineRow, sides: { old: Piece[][] | null; new: Piece[][] | null } | null): Piece[] | null {
  if (!sides) return null;
  const side = rowSide(row);
  const n = lineOn(row, side);
  const pieces = n === null ? undefined : sides[side]?.[n - 1];
  if (!pieces) return null;
  return pieces.map((p) => p.text).join("") === row.text.replace(/\r$/, "") ? pieces : null;
}

// --- Rows and threads

/**
 * For one file's rows: the threads drawn on each row, open and resolved (the
 * view draws resolved ones faint), keyed by row index. Lost and changed
 * threads aren't drawn.
 */
export function threadsByRow(rows: readonly DiffRow[], path: string, threads: readonly Thread[]): Map<number, Thread[]> {
  const m = new Map<number, Thread[]>();
  for (const t of threads) {
    if (!isLineAnchor(t.anchor) || t.anchor.path !== path || t.lost || t.changed) continue;
    for (const i of rowsOn(rows, t.anchor.side, t.anchor.startLine, t.anchor.endLine)) m.set(i, [...(m.get(i) ?? []), t]);
  }
  return m;
}

/** The thread a click on a row focuses: the one covering the fewest lines. */
export function smallestThread(threads: readonly Thread[] | undefined): Thread | null {
  let best: Thread | null = null;
  for (const t of threads ?? []) {
    const size = (t.anchor?.endLine ?? 0) - (t.anchor?.startLine ?? 0);
    if (!best || size < (best.anchor!.endLine - best.anchor!.startLine)) best = t;
  }
  return best;
}

/** Added and removed lines in all files. */
export function totals(files: readonly Pick<DiffFile, "additions" | "deletions">[]): { additions: number; deletions: number } {
  return files.reduce((s, f) => ({ additions: s.additions + f.additions, deletions: s.deletions + f.deletions }), { additions: 0, deletions: 0 });
}

// --- Split layout, changed pairs and inline threads

/**
 * Changed pairs: in each run of removed lines followed by added lines, the
 * k-th removed line pairs with the k-th added one (both ways, by row index).
 * The word-level highlights compare a pair; the split layout draws it on one row.
 */
export function pairRows(rows: readonly DiffRow[]): Map<number, number> {
  const m = new Map<number, number>();
  let i = 0;
  while (i < rows.length) {
    if (rows[i]!.kind !== "del") {
      i++;
      continue;
    }
    const dels: number[] = [];
    while (i < rows.length && rows[i]!.kind === "del") dels.push(i++);
    const adds: number[] = [];
    while (i < rows.length && rows[i]!.kind === "add") adds.push(i++);
    for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
      m.set(dels[k]!, adds[k]!);
      m.set(adds[k]!, dels[k]!);
    }
  }
  return m;
}

/** One row of the split layout: a hunk header, or the old line on the left and the new one on the right (null: filler). */
export type SplitRow = { kind: "hunk"; row: number } | { kind: "line"; left: number | null; right: number | null };

/**
 * The rows side by side: an unchanged line on both sides, a removed line
 * beside the added line it pairs with (`pairRows`), and filler where a side
 * has no line (more removed than added lines, or the other way round).
 */
export function splitRows(rows: readonly DiffRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i]!;
    if (row.kind === "hunk") out.push({ kind: "hunk", row: i++ });
    else if (row.kind === "context") {
      out.push({ kind: "line", left: i, right: i });
      i++;
    } else {
      const dels: number[] = [];
      while (i < rows.length && rows[i]!.kind === "del") dels.push(i++);
      const adds: number[] = [];
      while (i < rows.length && rows[i]!.kind === "add") adds.push(i++);
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) out.push({ kind: "line", left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return out;
}

/** True when the view draws this thread as a card in the diff: a line or whole-file comment whose place is still there. */
export function showsInline(t: Thread | null | undefined): boolean {
  return !!t && isDiffAnchor(t.anchor) && !t.lost && !t.changed;
}

/**
 * For one file: the line threads drawn as cards under their rows, keyed by
 * the index of the thread's last row on its side; and its whole-file threads
 * (cards at the top of the file). Order kept.
 */
export function inlineThreads(rows: readonly DiffRow[], path: string, threads: readonly Thread[]): { after: Map<number, Thread[]>; file: Thread[] } {
  const after = new Map<number, Thread[]>();
  const file: Thread[] = [];
  for (const t of threads) {
    if (!showsInline(t) || t.anchor!.path !== path) continue;
    if (!isLineAnchor(t.anchor)) {
      file.push(t);
      continue;
    }
    const last = rowsOn(rows, t.anchor.side, t.anchor.startLine, t.anchor.endLine).at(-1);
    if (last !== undefined) after.set(last, [...(after.get(last) ?? []), t]);
  }
  return { after, file };
}
