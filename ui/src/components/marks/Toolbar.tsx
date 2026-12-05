// Adapted from Plannotator: packages/ui/components/ImageAnnotator/Toolbar.tsx
// (tool buttons, colour swatches, undo, their icons), cut down: no stroke
// size, redo, clear or save. roast adds the box tool and, for PDFs, a text
// tool that leaves the page to plain text selection.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import type { FC } from "react";
import { COLORS, COLOR_NAMES, type Tool } from "./types.ts";

const icon = "h-4 w-4";

const TextIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
    <path d="M9 4h6M12 4v16M9 20h6" />
  </svg>
);

const BoxIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <rect x="4" y="5" width="16" height="14" rx="1" />
  </svg>
);

const PenIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <path d="M12 19l7-7 3 3-7 7-3-3z" />
    <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
    <path d="M2 2l7.586 7.586" />
    <circle cx="11" cy="11" r="2" />
  </svg>
);

const ArrowIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <line x1="5" y1="12" x2="19" y2="12" />
    <polyline points="12 5 19 12 12 19" />
  </svg>
);

const CircleIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <circle cx="12" cy="12" r="10" />
  </svg>
);

const UndoIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <path d="M3 7v6h6" />
    <path d="M21 17a9 9 0 00-9-9 9 9 0 00-6 2.3L3 13" />
  </svg>
);

/** "text": select text on a PDF page. The others draw a mark. */
export type PageTool = "text" | Tool;

const TOOLS: { id: PageTool; icon: FC; label: string }[] = [
  { id: "text", icon: TextIcon, label: "Select text" },
  { id: "box", icon: BoxIcon, label: "Box" },
  { id: "arrow", icon: ArrowIcon, label: "Arrow" },
  { id: "circle", icon: CircleIcon, label: "Circle" },
  { id: "pen", icon: PenIcon, label: "Pen" },
];

interface Props {
  tool: PageTool;
  /** Images have no text to select. */
  withText: boolean;
  color: string;
  canUndo: boolean;
  onToolChange: (tool: PageTool) => void;
  onColorChange: (color: string) => void;
  onUndo: () => void;
}

export function Toolbar({ tool, withText, color, canUndo, onToolChange, onColorChange, onUndo }: Props) {
  return (
    <div className="flex w-fit max-w-full flex-wrap items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 shadow-sm" role="toolbar" aria-label="Marking tools">
      <div className="flex items-center gap-1">
        {TOOLS.filter((t) => withText || t.id !== "text").map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => onToolChange(id)}
            title={label}
            aria-label={label}
            aria-pressed={tool === id}
            className={`rounded p-1.5 transition-colors ${
              tool === id ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--ink-soft)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            }`}
          >
            <Icon />
          </button>
        ))}
      </div>

      <div className="h-5 w-px bg-[var(--line)]" />

      <div className="flex items-center gap-1">
        {COLORS.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => onColorChange(c)}
            aria-label={`Colour: ${COLOR_NAMES[c] ?? c}`}
            aria-pressed={color === c}
            className={`h-5 w-5 rounded-full border-2 transition-transform ${color === c ? "scale-110 border-[var(--ink)]" : "border-transparent hover:scale-105"}`}
            style={{ backgroundColor: c }}
          />
        ))}
      </div>

      <div className="h-5 w-px bg-[var(--line)]" />

      <button
        type="button"
        onClick={onUndo}
        disabled={!canUndo}
        title="Undo the last mark"
        aria-label="Undo"
        className={`rounded p-1.5 transition-colors ${canUndo ? "text-[var(--ink-soft)] hover:bg-[var(--hover)] hover:text-[var(--ink)]" : "cursor-not-allowed text-[var(--muted)] opacity-40"}`}
      >
        <UndoIcon />
      </button>
    </div>
  );
}
