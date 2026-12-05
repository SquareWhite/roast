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

/** `widths` with column `col` moved by `dx`, never under MIN_COLUMN. The others keep theirs: the table grows or shrinks. */
export function resizeColumn(widths: readonly number[], col: number, dx: number): number[] {
  return widths.map((w, i) => (i === col ? Math.max(MIN_COLUMN, Math.round(w + dx)) : w));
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
