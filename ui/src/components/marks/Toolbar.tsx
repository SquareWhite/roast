// Adapted from Plannotator: packages/ui/components/ImageAnnotator/Toolbar.tsx
// (tool buttons, colour swatches, undo, their icons), cut down: no stroke
// size, redo, clear or save. roast adds the box tool and, for PDFs and web
// pages, a text tool that leaves the page to plain text selection. The dock
// is the mode switch: the pressed tool stays until you pick another, by
// click or by its key (keys.ts), and each tooltip shows that key.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// It's the HUD's dark tool dock (../hud/ToolDock.tsx): the tools and the
// colours are Radix toggle groups (one pressed, arrow keys move), each with
// a tooltip. A view adds its own controls after the marks (`children`).

import type { FC, ReactNode } from "react";
import { DockButton, DockSeparator, DockSwatches, DockTools, ToolDock } from "../hud/ToolDock.tsx";
import { TOOL_KEYS } from "./keys.ts";
import { COLORS, COLOR_NAMES, type PageTool } from "./types.ts";

export type { PageTool };

const icon = "size-[18px]";

const TextIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 7V4h16v3" />
    <path d="M9 20h6" />
    <path d="M12 4v16" />
  </svg>
);

const BoxIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
  </svg>
);

const PenIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);

const ArrowIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 19 19 5" />
    <path d="M9 5h10v10" />
  </svg>
);

const CircleIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
    <circle cx="12" cy="12" r="9" />
  </svg>
);

const UndoIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 7v6h6" />
    <path d="M21 17a9 9 0 00-9-9 9 9 0 00-6 2.3L3 13" />
  </svg>
);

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
  /** What the picked tool does: for a screen reader (the dock has no room to say it). */
  hint?: string;
  /** Where the tooltips go: above (a dock at the bottom of the stage) or below (a dock on top, as in a figure's dialog). */
  tipSide?: "top" | "bottom";
  /** The view's own controls, after the marks (a page step, the Rendered/Source switch). */
  children?: ReactNode;
}

export function Toolbar({ tool, withText, color, canUndo, onToolChange, onColorChange, onUndo, hint, tipSide = "top", children }: Props) {
  return (
    <ToolDock label="Marking tools">
      <DockTools
        value={tool}
        onChange={onToolChange}
        tipSide={tipSide}
        tools={TOOLS.filter((t) => withText || t.id !== "text").map(({ id, icon: Icon, label }) => ({ id, label, icon: <Icon />, keys: TOOL_KEYS[id] }))}
      />
      <DockSeparator />
      <DockSwatches value={color} onChange={onColorChange} colors={COLORS} name={(c) => COLOR_NAMES[c] ?? c} tipSide={tipSide} />
      <DockSeparator />
      <DockButton label="Undo" onClick={onUndo} disabled={!canUndo} tipSide={tipSide} className="disabled:pointer-events-auto disabled:cursor-not-allowed">
        <UndoIcon />
      </DockButton>
      {children && <DockSeparator />}
      {children}
      {hint && <span className="sr-only">{hint}</span>}
    </ToolDock>
  );
}
