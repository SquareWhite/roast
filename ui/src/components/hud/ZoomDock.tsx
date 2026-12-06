// The zoom dock: −, the zoom level, +, and presets (Fit, 1:1), as a dark
// pill at the bottom right of the stage. Props only: the view that zooms
// keeps its own scale and does the maths. Written for roast from the
// approved mockups; the controls follow Plannotator's
// packages/ui/components/ImageLightbox.tsx (the scale as a percentage beside
// Fit / Actual size).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
//   <HudSlot at="bottom-right">
//     <ZoomDock zoom={scale} onZoomIn={…} onZoomOut={…} preset={mode} onPreset={setMode} />
//   </HudSlot>

import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { DockButton, DockSeparator, DockText, ToolDock } from "./ToolDock.tsx";

export interface ZoomPreset {
  id: string;
  /** What the button says: "Fit", "1:1", "Width", "Page". */
  label: string;
  /** Its tooltip, when the label is terse. */
  title?: string;
  /** Its key, shown in the tooltip. */
  keys?: string;
}

/** Fit (the whole thing) and 1:1 (its own pixels). */
export const DEFAULT_PRESETS: ZoomPreset[] = [
  { id: "fit", label: "Fit", title: "Fit to the screen" },
  { id: "actual", label: "1:1", title: "Actual size" },
];

export interface ZoomDockProps {
  /** The scale now: 1 is 100%. */
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  canZoomIn?: boolean;
  canZoomOut?: boolean;
  /** The buttons after the level (default Fit and 1:1). Empty: none. */
  presets?: ZoomPreset[];
  /** The preset the view is at now (pressed), or null after a zoom by hand. */
  preset?: string | null;
  onPreset?: (id: string) => void;
  className?: string;
}

export function ZoomDock({ zoom, onZoomIn, onZoomOut, canZoomIn = true, canZoomOut = true, presets = DEFAULT_PRESETS, preset = null, onPreset, className }: ZoomDockProps) {
  return (
    <ToolDock label="Zoom" end={false} className={cn("flex-nowrap", className)} data-zoom-dock>
      <DockButton label="Zoom out" onClick={onZoomOut} disabled={!canZoomOut}>
        <Minus />
      </DockButton>
      <DockText className="min-w-13" aria-live="polite" data-zoom-level>
        {Math.round(zoom * 100)}%
      </DockText>
      <DockButton label="Zoom in" onClick={onZoomIn} disabled={!canZoomIn}>
        <Plus />
      </DockButton>
      {presets.length > 0 && <DockSeparator />}
      {presets.map((p) => (
        <DockButton key={p.id} text label={p.title ?? p.label} keys={p.keys} active={preset === p.id} onClick={() => onPreset?.(p.id)} data-zoom-preset={p.id}>
          {p.label}
        </DockButton>
      ))}
    </ToolDock>
  );
}
