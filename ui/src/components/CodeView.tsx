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
// Click or drag in the line-number gutter to comment on whole lines
// (lib/gutterDrag.ts, shared with the diff view).

import { memo, useMemo, useRef, type CSSProperties } from "react";
import type { Anchor } from "../../../src/shared/types.ts";
import type { DocModel } from "../lib/docModel.ts";
import { anchorForLines, codeLines } from "../lib/codeModel.ts";
import { useGutterDrag } from "../lib/gutterDrag.ts";
import { highlightLines, type Piece } from "../lib/highlight.ts";
import { Pieces } from "./Pieces.tsx";

export interface LineRange {
  startLine: number;
  endLine: number;
}

const LineText = memo(function LineText({ text, pieces, newline }: { text: string; pieces: Piece[] | undefined; newline: boolean }) {
  return (
    <>
      <span className="code-text">
        {pieces ? <Pieces pieces={pieces} /> : text}
      </span>
      {newline && <span className="code-nl">{"\n"}</span>}
    </>
  );
});

export function CodeView({ model, marked, onLines }: { model: DocModel; marked: LineRange | null; onLines: (anchor: Anchor, at: DOMRect) => void }) {
  const language = model.blocks[0]?.language ?? "text";
  const lines = useMemo(() => codeLines(model), [model]);
  const pieces = useMemo(() => highlightLines(lines.map((l) => l.text), language), [lines, language]);
  const rootRef = useRef<HTMLDivElement>(null);
  // Click or drag in the gutter: the picked lines open the comment box.
  const { drag, onMouseDown, onClick } = useGutterDrag(rootRef, ".code-ln", (d) => {
    const anchor = anchorForLines(model, lines, d.from, d.to);
    const el = anchor && rootRef.current?.querySelector(`[data-row="${anchor.endLine}"] .code-ln`);
    if (anchor && el) onLines(anchor, el.getBoundingClientRect());
  });

  const range: LineRange | null = drag ? { startLine: Math.min(drag.from, drag.to), endLine: Math.max(drag.from, drag.to) } : marked;

  return (
    <div
      ref={rootRef}
      className="code-view"
      data-language={language}
      style={{ "--ln-digits": String(lines.length).length } as CSSProperties}
      onMouseDown={onMouseDown}
      onClick={onClick}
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
