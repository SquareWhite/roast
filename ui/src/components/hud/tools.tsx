// The tools as every dock shows them: one icon, one label and one key per
// tool (lib/toolKeys.ts), so a tool looks and answers the same in every
// view; and the Hide marks and Undo buttons the marking docks share.
// Written for roast from the approved mockup; the icons are lucide's.

import type { ReactNode } from "react";
import { ArrowUpRight, Circle, Eye, EyeOff, Hand, Pencil, Scissors, Square, Type, Undo2 } from "lucide-react";
import { HIDE_KEY, TOOL_KEYS, TOOL_LABELS, type ToolId } from "../../lib/toolKeys.ts";
import { DockButton, type DockTool } from "./ToolDock.tsx";

export const TOOL_ICONS: Record<ToolId, ReactNode> = {
  text: <Type />,
  pan: <Hand />,
  box: <Square />,
  arrow: <ArrowUpRight />,
  circle: <Circle />,
  pen: <Pencil />,
  cut: <Scissors />,
};

/** These tools, in this order, for `DockTools`. */
export function dockTools<T extends ToolId>(ids: readonly T[]): DockTool<T>[] {
  return ids.map((id) => ({ id, label: TOOL_LABELS[id], icon: TOOL_ICONS[id], keys: TOOL_KEYS[id] }));
}

/** ⌘Z on a Mac, Ctrl+Z elsewhere: Undo's tooltip. */
export const UNDO_KEYS = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "") ? "⌘Z" : "Ctrl+Z";

interface TipSide {
  tipSide?: "top" | "bottom";
}

/** Hide (and show) every thread's highlight and marks: H. */
export function HideMarksButton({ hidden, onHide, tipSide }: { hidden: boolean; onHide: () => void } & TipSide) {
  return (
    <DockButton label="Hide marks" keys={HIDE_KEY} active={hidden} onClick={onHide} tipSide={tipSide} data-hide-marks>
      {hidden ? <EyeOff /> : <Eye />}
    </DockButton>
  );
}

/** Takes back the last stroke of the mark under way: ⌘/Ctrl+Z. */
export function UndoButton({ canUndo, onUndo, tipSide }: { canUndo: boolean; onUndo: () => void } & TipSide) {
  return (
    <DockButton label="Undo" keys={UNDO_KEYS} onClick={onUndo} disabled={!canUndo} tipSide={tipSide} data-undo className="disabled:pointer-events-auto disabled:cursor-not-allowed">
      <Undo2 />
    </DockButton>
  );
}
