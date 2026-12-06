// Adapted from Plannotator: packages/ui/components/ImageAnnotator/Toolbar.tsx
// (tool buttons, colour swatches, undo), cut down: no stroke size, redo,
// clear or save. roast adds the area tool, a text tool (PDFs) or the hand
// (images), and Hide marks. The dock is the mode switch: the pressed tool
// stays until you pick another, by click or by its key (lib/toolKeys.ts),
// and each tooltip shows that key.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// It's the HUD's dark tool dock (../hud/ToolDock.tsx): the tools and the
// colours are Radix toggle groups (one pressed, arrow keys move), each with
// a tooltip; the icons and labels are every dock's (../hud/tools.tsx). A
// view adds its own controls after the marks (`children`).

import type { ReactNode } from "react";
import type { ToolId } from "../../lib/toolKeys.ts";
import { DockSeparator, DockSwatches, DockTools, ToolDock } from "../hud/ToolDock.tsx";
import { dockTools, HideMarksButton, UndoButton } from "../hud/tools.tsx";
import { COLORS, COLOR_NAMES } from "./types.ts";

interface Props<T extends ToolId> {
  /** The view's tools, in the dock's order. */
  tools: readonly T[];
  tool: T;
  color: string;
  canUndo: boolean;
  hidden: boolean;
  onToolChange: (tool: T) => void;
  onColorChange: (color: string) => void;
  onUndo: () => void;
  onHide: () => void;
  /** What the picked tool does: for a screen reader (the dock has no room to say it). */
  hint?: string;
  /** Where the tooltips go: above (a dock at the bottom of the stage) or below. */
  tipSide?: "top" | "bottom";
  /** The view's own controls, after the marks (a page step, a comment on the whole image). */
  children?: ReactNode;
}

export function Toolbar<T extends ToolId>({ tools, tool, color, canUndo, hidden, onToolChange, onColorChange, onUndo, onHide, hint, tipSide = "top", children }: Props<T>) {
  return (
    <ToolDock label="Marking tools">
      <DockTools value={tool} onChange={onToolChange} tipSide={tipSide} tools={dockTools(tools)} />
      <DockSeparator />
      <DockSwatches value={color} onChange={onColorChange} colors={COLORS} name={(c) => COLOR_NAMES[c] ?? c} tipSide={tipSide} />
      <UndoButton canUndo={canUndo} onUndo={onUndo} tipSide={tipSide} />
      <DockSeparator />
      <HideMarksButton hidden={hidden} onHide={onHide} tipSide={tipSide} />
      {children && <DockSeparator />}
      {children}
      {hint && <span className="sr-only">{hint}</span>}
    </ToolDock>
  );
}
