// Click or drag in a line-number gutter to pick rows: the code view (one row
// per source line) and the diff view (one row per diff row, per file).
// Written for roast; first written in CodeView.tsx, which follows Plannotator's
// packages/ui/components/CodeSnippetPreview.tsx (MIT OR Apache-2.0).
//
// Rows are elements with `data-row="<n>"` inside `rootRef`; a pick starts on a
// gutter cell (`gutter`, a selector) and follows the pointer row by row until
// the button comes up.

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from "react";

export interface RowDrag {
  /** The row the pick started on. */
  from: number;
  /** The row under the pointer now (or where it ended). */
  to: number;
}

export const rowOf = (target: EventTarget | Node | null): HTMLElement | null => {
  const el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  return el?.closest<HTMLElement>("[data-row]") ?? null;
};

export interface GutterDrag {
  /** The pick in progress, or null. */
  drag: RowDrag | null;
  onMouseDown: (e: ReactMouseEvent) => void;
  /** A gutter click picks rows; it doesn't reach handlers that focus a thread. */
  onClick: (e: ReactMouseEvent) => void;
}

export function useGutterDrag(rootRef: RefObject<HTMLElement | null>, gutter: string, onPick: (drag: RowDrag) => void): GutterDrag {
  const [drag, setDragState] = useState<RowDrag | null>(null);
  const dragRef = useRef(drag);
  const setDrag = (d: RowDrag | null) => {
    dragRef.current = d;
    setDragState(d);
  };
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;

  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const move = (e: MouseEvent) => {
      const row = rowOf(document.elementFromPoint(e.clientX, e.clientY));
      const d = dragRef.current;
      if (d && row && rootRef.current?.contains(row)) {
        const to = Number(row.dataset.row);
        if (to !== d.to) setDrag({ from: d.from, to });
      }
    };
    const up = () => {
      const d = dragRef.current;
      setDrag(null);
      if (d) onPickRef.current(d);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [dragging, rootRef]);

  const onMouseDown = (e: ReactMouseEvent) => {
    if (e.button !== 0 || !(e.target instanceof Element) || !e.target.closest(gutter)) return;
    const row = rowOf(e.target);
    if (!row) return;
    e.preventDefault(); // no text selection while picking lines
    window.getSelection()?.removeAllRanges();
    const n = Number(row.dataset.row);
    setDrag({ from: n, to: n });
  };

  const onClick = (e: ReactMouseEvent) => {
    if (e.target instanceof Element && e.target.closest(gutter)) e.stopPropagation();
  };

  return { drag, onMouseDown, onClick };
}
