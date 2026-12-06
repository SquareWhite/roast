// Resizable table columns: a thin handle on every cell's right edge, so a
// column's border drags from any row. Written for roast (Plannotator's tables
// scroll but don't resize).
//
// Until the user drags a handle, the table lays itself out (auto layout).
// The first real drag measures every column, switches the table to
// `table-layout: fixed` with those widths in its <colgroup>, and moves the
// dragged border: an inner border trades width between its two columns (the
// table keeps its width), the rightmost one changes the table's width, never
// past the page's text column. Saved widths too wide for the column (a
// narrower window) are drawn scaled down to fit. While dragging, widths go
// straight to the DOM; React gets them once, on release. Nothing here adds or
// moves text nodes.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { fitToWidth, fitWidth, loadWidths, resizeColumn, saveWidths } from "../lib/tableWidths.ts";

/** Pixels a press must travel before it counts as a drag. */
const DRAG_START = 3;

export interface ColumnResize {
  /** The table's wrapper: its width is the most the table gets. */
  wrapRef: React.RefObject<HTMLDivElement | null>;
  tableRef: React.RefObject<HTMLTableElement | null>;
  /** Null: the table lays itself out. */
  widths: number[] | null;
  handle: (col: number) => {
    "data-col": number;
    onPointerEnter: () => void;
    onPointerLeave: () => void;
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
    onMouseDown: (e: ReactMouseEvent<HTMLElement>) => void;
    onClick: (e: ReactMouseEvent<HTMLElement>) => void;
    onDoubleClick: (e: ReactMouseEvent<HTMLElement>) => void;
  };
}

/** Widths of the table's columns as drawn, from its first row. */
function measure(table: HTMLTableElement): number[] {
  const row = table.rows[0];
  return row ? [...row.cells].map((c) => c.getBoundingClientRect().width) : [];
}

function apply(table: HTMLTableElement, widths: readonly number[]): void {
  table.style.tableLayout = "fixed";
  table.style.width = `${widths.reduce((a, b) => a + b, 0)}px`;
  table.dataset.resized = "";
  table.querySelectorAll("col").forEach((col, i) => {
    if (widths[i] !== undefined) col.style.width = `${widths[i]}px`;
  });
}

/** Width of a cell's text on one line: its text nodes' boxes, so the handle doesn't count. */
function oneLineWidth(cell: HTMLTableCellElement): number {
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  let left = Infinity;
  let right = -Infinity;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const r = document.createRange();
    r.selectNodeContents(n);
    for (const box of r.getClientRects()) {
      left = Math.min(left, box.left);
      right = Math.max(right, box.right);
    }
  }
  return right > left ? right - left : 0;
}

/** Every handle on column `col`'s border, one per row: they light up together. */
function borderHandles(table: HTMLTableElement, col: number): NodeListOf<HTMLElement> {
  return table.querySelectorAll<HTMLElement>(`.doc-col-handle[data-col="${col}"]`);
}

/**
 * The cells' border width (styles.css): collapsed, half of each outer border
 * lies outside the columns' widths, so the table draws this much wider than
 * their sum.
 */
const OUTER_BORDER = 1;

/** The most the columns get together: the wrapper's width (the page's text column), less the outer border. */
function roomOf(wrap: HTMLElement | null): number {
  return wrap && wrap.clientWidth > OUTER_BORDER ? wrap.clientWidth - OUTER_BORDER : Infinity;
}

const stop = (e: ReactMouseEvent<HTMLElement>) => {
  e.preventDefault();
  e.stopPropagation();
};

/** `storageKey`: where this table's widths live (null: not remembered). */
export function useColumnResize(storageKey: string | null, cols: number): ColumnResize {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const [saved, setSaved] = useState<number[] | null>(() => (storageKey ? loadWidths(storageKey, cols) : null));
  useEffect(() => setSaved(storageKey ? loadWidths(storageKey, cols) : null), [storageKey, cols]);

  // The wrapper's width, followed as the window resizes: saved widths scale down to fit it.
  const [room, setRoom] = useState(Infinity);
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    setRoom(roomOf(wrap));
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setRoom(roomOf(wrap)));
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);
  const widths = useMemo(() => (saved ? fitToWidth(saved, room) : null), [saved, room]);
  const widthsRef = useRef(widths);
  widthsRef.current = widths;

  const commit = (next: number[]) => {
    setSaved(next);
    if (storageKey) saveWidths(storageKey, next);
  };

  const hot = (col: number, on: boolean) => () => {
    const table = tableRef.current;
    if (table) borderHandles(table, col).forEach((h) => h.classList.toggle("is-hot", on));
  };

  const onPointerDown = (col: number) => (e: ReactPointerEvent<HTMLElement>) => {
    const table = tableRef.current;
    if (!table || e.button !== 0) return;
    // No text selection, no comment, no thread focus: this press is the handle's.
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    let start: number[] | null = null;
    let live: number[] | null = null;
    let max = Infinity;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!live && Math.abs(dx) < DRAG_START) return;
      if (!start) {
        max = roomOf(wrapRef.current);
        // A table that laid itself out past the page fits it the moment it's resized.
        start = fitToWidth(widthsRef.current ?? measure(table), max);
        borderHandles(table, col).forEach((h) => h.classList.add("is-dragging"));
      }
      live = resizeColumn(start, col, dx, max);
      apply(table, live);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      borderHandles(table, col).forEach((h) => h.classList.remove("is-dragging"));
      if (live) commit(live);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  const onDoubleClick = (col: number) => (e: ReactMouseEvent<HTMLElement>) => {
    stop(e);
    const table = tableRef.current;
    if (!table) return;
    const max = roomOf(wrapRef.current);
    const base = fitToWidth(widthsRef.current ?? measure(table), max);
    const cells = [...table.rows].map((r) => r.cells[col]).filter((c): c is HTMLTableCellElement => !!c);
    if (cells.length === 0 || base[col] === undefined) return;
    const before = cells.map((c) => c.style.whiteSpace);
    cells.forEach((c) => (c.style.whiteSpace = "nowrap"));
    const content = cells.map(oneLineWidth);
    cells.forEach((c, i) => (c.style.whiteSpace = before[i]!));
    const cs = getComputedStyle(cells[0]!);
    const padding = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"].reduce((n, p) => n + (parseFloat(cs[p as "paddingLeft"]) || 0), 0);
    // The same move as dragging this border: the neighbour on the right gives or takes the difference.
    const next = resizeColumn(base, col, fitWidth(content, padding) - base[col]!, max);
    apply(table, next);
    commit(next);
  };

  return {
    wrapRef,
    tableRef,
    widths,
    handle: (col) => ({
      "data-col": col,
      onPointerEnter: hot(col, true),
      onPointerLeave: hot(col, false),
      onPointerDown: onPointerDown(col),
      onMouseDown: stop,
      onClick: stop,
      onDoubleClick: onDoubleClick(col),
    }),
  };
}
