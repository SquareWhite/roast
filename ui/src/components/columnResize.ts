// Resizable table columns: a handle on each header cell's right edge. Written
// for roast (Plannotator's tables scroll but don't resize).
//
// Until the user drags a handle, the table lays itself out (auto layout).
// The first real drag measures every column, switches the table to
// `table-layout: fixed` with those widths in its <colgroup>, and moves only
// the dragged column: the table grows or shrinks and scrolls inside its
// wrapper. While dragging, widths go straight to the DOM; React gets them
// once, on release. Nothing here adds or moves text nodes.

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { fitWidth, loadWidths, resizeColumn, saveWidths } from "../lib/tableWidths.ts";

/** Pixels a press must travel before it counts as a drag. */
const DRAG_START = 3;

export interface ColumnResize {
  tableRef: React.RefObject<HTMLTableElement | null>;
  /** Null: the table lays itself out. */
  widths: number[] | null;
  handle: (col: number) => {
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

const stop = (e: ReactMouseEvent<HTMLElement>) => {
  e.preventDefault();
  e.stopPropagation();
};

/** `storageKey`: where this table's widths live (null: not remembered). */
export function useColumnResize(storageKey: string | null, cols: number): ColumnResize {
  const tableRef = useRef<HTMLTableElement | null>(null);
  const [widths, setWidths] = useState<number[] | null>(() => (storageKey ? loadWidths(storageKey, cols) : null));
  useEffect(() => setWidths(storageKey ? loadWidths(storageKey, cols) : null), [storageKey, cols]);
  const widthsRef = useRef(widths);
  widthsRef.current = widths;

  const commit = (next: number[]) => {
    setWidths(next);
    if (storageKey) saveWidths(storageKey, next);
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
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!live && Math.abs(dx) < DRAG_START) return;
      start ??= widthsRef.current ?? measure(table);
      live = resizeColumn(start, col, dx);
      handle.classList.add("is-dragging");
      apply(table, live);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      handle.classList.remove("is-dragging");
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
    const base = widthsRef.current ?? measure(table);
    const cells = [...table.rows].map((r) => r.cells[col]).filter((c): c is HTMLTableCellElement => !!c);
    if (cells.length === 0) return;
    const before = cells.map((c) => c.style.whiteSpace);
    cells.forEach((c) => (c.style.whiteSpace = "nowrap"));
    const content = cells.map(oneLineWidth);
    cells.forEach((c, i) => (c.style.whiteSpace = before[i]!));
    const cs = getComputedStyle(cells[0]!);
    const padding = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"].reduce((n, p) => n + (parseFloat(cs[p as "paddingLeft"]) || 0), 0);
    const next = base.map((w, i) => (i === col ? fitWidth(content, padding) : w));
    apply(table, next);
    commit(next);
  };

  return {
    tableRef,
    widths,
    handle: (col) => ({ onPointerDown: onPointerDown(col), onMouseDown: stop, onClick: stop, onDoubleClick: onDoubleClick(col) }),
  };
}
