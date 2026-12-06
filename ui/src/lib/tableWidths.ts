// Column widths of a markdown table the user resized. Written for roast
// (Plannotator's tables scroll but don't resize).
//
// Widths are CSS pixels, one per column, kept per table in localStorage under
// the reviewed file's path and the table's index in the doc. Every storage
// call is wrapped: a private window or full storage just forgets the widths.

/** Narrowest a dragged column gets. */
export const MIN_COLUMN = 48;
/** Widest a double-click fits a column to: a paragraph in a cell wraps past this. */
export const MAX_FIT = 640;

export function widthsKey(path: string, tableIndex: number): string {
  return `roast-table-widths:${path}:${tableIndex}`;
}

function store(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The saved widths, or null when there are none or they don't fit this table (columns added or removed). */
export function parseWidths(raw: string | null, cols: number): number[] | null {
  if (!raw) return null;
  try {
    const w = JSON.parse(raw) as unknown;
    if (!Array.isArray(w) || w.length !== cols) return null;
    if (!w.every((x) => typeof x === "number" && Number.isFinite(x) && x >= MIN_COLUMN)) return null;
    return w as number[];
  } catch {
    return null;
  }
}

export function loadWidths(key: string, cols: number): number[] | null {
  try {
    return parseWidths(store()?.getItem(key) ?? null, cols);
  } catch {
    return null;
  }
}

export function saveWidths(key: string, widths: readonly number[]): void {
  try {
    store()?.setItem(key, JSON.stringify(widths.map((w) => Math.round(w))));
  } catch {
    // no storage: the widths last until the tab reloads
  }
}

const sum = (ws: readonly number[]) => ws.reduce((a, b) => a + b, 0);

/**
 * `widths` after the right border of column `col` moved by `dx`.
 *
 * A border between two columns trades width between them: `col` grows by as
 * much as `col + 1` shrinks (or the other way), neither under MIN_COLUMN, so
 * the table keeps its width. The rightmost border changes the table's width:
 * never under MIN_COLUMN, never past `maxTotal` (the page's text column), but a
 * table already past it may stay as wide as it is.
 */
export function resizeColumn(widths: readonly number[], col: number, dx: number, maxTotal = Infinity): number[] {
  const next = [...widths];
  const w = widths[col];
  if (w === undefined) return next;
  const d = Math.round(dx);
  if (col < widths.length - 1) {
    const right = widths[col + 1]!;
    const moved = Math.min(Math.max(d, Math.min(0, MIN_COLUMN - w)), Math.max(0, right - MIN_COLUMN));
    next[col] = w + moved;
    next[col + 1] = right - moved;
    return next;
  }
  const room = Math.max(w, maxTotal - (sum(widths) - w));
  next[col] = Math.max(MIN_COLUMN, Math.min(w + d, room));
  return next;
}

/**
 * `widths` scaled down to fit `maxTotal`, never a column under MIN_COLUMN
 * (columns at the minimum stay there and the rest share what's left). Widths
 * that fit come back as they are; too many columns for the room end up all at
 * the minimum, and the table scrolls in its wrapper.
 */
export function fitToWidth(widths: readonly number[], maxTotal: number): number[] {
  if (sum(widths) <= maxTotal) return [...widths];
  const pinned = widths.map((w) => w <= MIN_COLUMN);
  for (;;) {
    const fixed = sum(widths.filter((_, i) => pinned[i]).map(() => MIN_COLUMN));
    const free = sum(widths.filter((_, i) => !pinned[i]));
    if (free === 0) return widths.map(() => MIN_COLUMN);
    const scale = Math.max(0, maxTotal - fixed) / free;
    const next = widths.map((w, i) => (pinned[i] ? MIN_COLUMN : Math.floor(w * scale)));
    const under = next.findIndex((w, i) => !pinned[i] && w < MIN_COLUMN);
    if (under < 0) return next;
    next.forEach((w, i) => {
      if (w < MIN_COLUMN) pinned[i] = true;
    });
  }
}

/** The width that shows a column's widest content on one line, padding included, within MIN_COLUMN..MAX_FIT. */
export function fitWidth(contentWidths: readonly number[], padding: number): number {
  const widest = contentWidths.reduce((a, b) => Math.max(a, b), 0);
  return Math.min(MAX_FIT, Math.max(MIN_COLUMN, Math.ceil(widest + padding)));
}

/** A cell that reads badly broken across lines: a number, a date, a word or two. */
export function isShortCell(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && t.length <= 24 && t.split(/\s+/).length <= 3;
}

/** A cell with a sentence or more in it: it gets room before it wraps. */
export function isLongCell(text: string): boolean {
  return text.trim().length > 60;
}
