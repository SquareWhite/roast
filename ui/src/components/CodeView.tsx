// Code and plain-text files: line numbers, monospace, syntax highlighting.
// Adapted from Plannotator: packages/ui/components/CodeSnippetPreview.tsx
// (a row per line, a number cell nobody can select, marked rows for the lines
// a comment covers), rewritten for highlight.js and gutter comments.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// The whole file is ONE `[data-block="0"]` element (codeModel.ts). Rule, as in
// Doc.tsx: inside it, draw exactly the model text and no other text. So each
// line's newline sits in a hidden span, and the line numbers come from CSS
// (`::before`): they're never part of a selection or a quote.
//
// Click or drag in the line-number gutter to comment on whole lines.

import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { Anchor } from "../../../src/shared/types.ts";
import type { DocModel } from "../lib/docModel.ts";
import { anchorForLines, codeLines } from "../lib/codeModel.ts";
import { highlightLines, type Piece } from "../lib/highlight.ts";

export interface LineRange {
  startLine: number;
  endLine: number;
}

const LineText = memo(function LineText({ text, pieces, newline }: { text: string; pieces: Piece[] | undefined; newline: boolean }) {
  return (
    <>
      <span className="code-text">
        {pieces ? pieces.map((p, k) => <span key={k}>{p.classes.reduceRight<ReactNode>((child, cls) => <span className={cls}>{child}</span>, p.text)}</span>) : text}
      </span>
      {newline && <span className="code-nl">{"\n"}</span>}
    </>
  );
});

const rowOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>("[data-row]") : null);

export function CodeView({ model, marked, onLines }: { model: DocModel; marked: LineRange | null; onLines: (anchor: Anchor, at: DOMRect) => void }) {
  const language = model.blocks[0]?.language ?? "text";
  const lines = useMemo(() => codeLines(model), [model]);
  const pieces = useMemo(() => highlightLines(lines.map((l) => l.text), language), [lines, language]);
  const rootRef = useRef<HTMLDivElement>(null);
  const [drag, setDragState] = useState<{ from: number; to: number } | null>(null);
  const dragRef = useRef(drag);
  const setDrag = (d: typeof drag) => {
    dragRef.current = d;
    setDragState(d);
  };
  const onLinesRef = useRef(onLines);
  onLinesRef.current = onLines;

  // While dragging in the gutter: follow the pointer row by row, finish on release.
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
      if (!d) return;
      const anchor = anchorForLines(model, lines, d.from, d.to);
      const el = anchor && rootRef.current?.querySelector(`[data-row="${anchor.endLine}"] .code-ln`);
      if (anchor && el) onLinesRef.current(anchor, el.getBoundingClientRect());
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [dragging, model, lines]);

  const onMouseDown = (e: ReactMouseEvent) => {
    if (e.button !== 0 || !(e.target instanceof Element) || !e.target.closest(".code-ln")) return;
    const row = rowOf(e.target);
    if (!row) return;
    e.preventDefault(); // no text selection while picking lines
    window.getSelection()?.removeAllRanges();
    const n = Number(row.dataset.row);
    setDrag({ from: n, to: n });
  };

  const range: LineRange | null = drag ? { startLine: Math.min(drag.from, drag.to), endLine: Math.max(drag.from, drag.to) } : marked;

  return (
    <div
      ref={rootRef}
      className="code-view"
      data-language={language}
      style={{ "--ln-digits": String(lines.length).length } as CSSProperties}
      onMouseDown={onMouseDown}
      // A gutter click picks lines; it doesn't focus the thread under it.
      onClick={(e) => e.target instanceof Element && e.target.closest(".code-ln") && e.stopPropagation()}
    >
      <div data-block={0}>
        {lines.map((line, i) => {
          const n = i + 1;
          const on = range !== null && n >= range.startLine && n <= range.endLine;
          return (
            <div key={i} className={on ? "code-row is-marked" : "code-row"} data-row={n}>
              <span className="code-ln" data-ln={n} title={`Comment on line ${n} (drag for more)`} aria-hidden="true" />
              <LineText text={line.text} pieces={pieces?.[i]} newline={line.end < model.text.length} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
