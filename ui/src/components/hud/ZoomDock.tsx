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
//
// When the stage is short of room (lib/dockFit.ts) it folds into the tool
// dock: a "100%" button there opens the same controls above it.

import { createPortal } from "react-dom";
import { Minus, Plus } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { cn } from "@/lib/utils.ts";
import { zoomKeysLabel } from "../../lib/contentZoom.ts";
import { Tip } from "../ui/tooltip.tsx";
import { useDockFit } from "./DockFit.tsx";
import { DockButton, DockSeparator, DockText, ToolDock, dockItem, dockPop, dockSurface, useDockPop } from "./ToolDock.tsx";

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

const percent = (zoom: number) => `${Math.round(zoom * 100)}%`;

/** −, the level, +, then the presets: the dock's own controls, and the folded dock's popover. */
function ZoomControls({ zoom, onZoomIn, onZoomOut, canZoomIn = true, canZoomOut = true, presets = DEFAULT_PRESETS, preset = null, onPreset }: ZoomDockProps) {
  return (
    <>
      <DockButton label="Zoom out" keys={zoomKeysLabel("out")} onClick={onZoomOut} disabled={!canZoomOut}>
        <Minus />
      </DockButton>
      <DockText className="min-w-13" aria-live="polite" data-zoom-level>
        {percent(zoom)}
      </DockText>
      <DockButton label="Zoom in" keys={zoomKeysLabel("in")} onClick={onZoomIn} disabled={!canZoomIn}>
        <Plus />
      </DockButton>
      {presets.length > 0 && <DockSeparator />}
      {presets.map((p) => (
        <DockButton key={p.id} text label={p.title ?? p.label} keys={p.keys} active={preset === p.id} onClick={() => onPreset?.(p.id)} data-zoom-preset={p.id}>
          {p.label}
        </DockButton>
      ))}
    </>
  );
}

export function ZoomDock(props: ZoomDockProps) {
  const fit = useDockFit();
  if (fit.foldZoom && fit.zoomSlot) return createPortal(<ZoomFold {...props} />, fit.zoomSlot);
  return (
    <ToolDock label="Zoom" end={false} className={props.className} data-zoom-dock>
      <ZoomControls {...props} />
    </ToolDock>
  );
}

/** The zoom dock folded into the tool dock: the level, as a button that opens − + and the presets above it. */
function ZoomFold(props: ZoomDockProps) {
  const { open, onOpenChange, offset, triggerRef } = useDockPop();
  return (
    <>
      <DockSeparator />
      <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
        <Tip label={`Zoom · ${zoomKeysLabel("out")} ${zoomKeysLabel("in")} ${zoomKeysLabel("reset")}`} side="top" hidden={open}>
          <PopoverPrimitive.Trigger asChild>
            <button ref={triggerRef} type="button" data-zoom-fold="" data-zoom-preset-now={props.preset ?? undefined} aria-label={`Zoom: ${percent(props.zoom)}`} className={cn(dockItem, "min-w-13 px-2 tabular-nums", open && "bg-white/10")}>
              {percent(props.zoom)}
            </button>
          </PopoverPrimitive.Trigger>
        </Tip>
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content side="top" align="center" sideOffset={offset} collisionPadding={8} aria-label="Zoom" data-zoom-pop="" className={cn(dockSurface, dockPop)}>
            <ZoomControls {...props} />
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </>
  );
}
