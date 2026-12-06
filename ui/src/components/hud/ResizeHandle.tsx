// A drag handle on a floating panel's edge that sets its width: a thin track
// that shows on hover, a wider grab zone, window listeners for the drag (so
// a fast pointer never drops it), one width per animation frame, the width
// committed on release, a double-click back to the default. Adapted from
// Plannotator's packages/ui/hooks/useResizablePanel.ts and
// packages/ui/components/ResizeHandle.tsx, cut down: no snap-shut, no
// imperative apply, no tooltip or collapse button, and the width lives with
// the caller (it has a default that follows the stage). roast adds the
// separator role and the arrow keys.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "@/lib/utils.ts";

export interface ResizableWidth {
  /** The width now. */
  width: number;
  min: number;
  max: number;
  /** As it changes (each drag frame, each arrow key). */
  onChange: (width: number) => void;
  /** Once a drag ends, or after an arrow key: save it. */
  onCommit: (width: number) => void;
  /** A double-click: back to the default. */
  onReset: () => void;
}

const KEY_STEP = 16;

/** The handle's drag state and its props. The panel's right edge moves: dragging right widens it. */
export function useResizableWidth({ width, min, max, onChange, onCommit, onReset }: ResizableWidth) {
  const [dragging, setDragging] = useState(false);
  const live = useRef({ width, onChange, onCommit });
  live.current = { width, onChange, onCommit };
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const clamp = (n: number) => Math.round(Math.min(max, Math.max(min, n)));

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = live.current.width;
    let latestX = startX;
    let frame = 0;
    let last = startWidth;
    setDragging(true);
    const flush = () => {
      frame = 0;
      last = clamp(startWidth + latestX - startX);
      live.current.onChange(last);
    };
    const onMove = (ev: PointerEvent) => {
      latestX = ev.clientX;
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const cleanup = () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      stop.current = null;
    };
    function onUp() {
      if (frame) flush();
      cleanup();
      setDragging(false);
      if (last !== startWidth) live.current.onCommit(last); // a click alone saves nothing
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    stop.current = cleanup;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? KEY_STEP : e.key === "ArrowLeft" ? -KEY_STEP : 0;
    if (!step) return;
    e.preventDefault();
    const next = clamp(live.current.width + step);
    live.current.onChange(next);
    live.current.onCommit(next);
  };

  return { dragging, onPointerDown, onKeyDown, onDoubleClick: onReset };
}

export interface ResizeHandleProps extends ReturnType<typeof useResizableWidth> {
  /** What it resizes, for screen readers ("Resize contents"). */
  label: string;
  width: number;
  min: number;
  max: number;
}

/** On a left-side panel's right edge: the panel's section must be `relative`. */
export function ResizeHandle({ label, width, min, max, dragging, onPointerDown, onKeyDown, onDoubleClick }: ResizeHandleProps) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-resize-handle
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={onDoubleClick}
      title="Drag to resize; double-click for the default width"
      style={{ touchAction: "none" }}
      className="group/handle absolute inset-y-3 -right-1.5 z-10 w-3 cursor-col-resize rounded-full outline-none"
    >
      <div
        data-resize-track
        className={cn(
          "absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 rounded-full transition-colors duration-150",
          dragging ? "bg-ring" : "bg-transparent group-hover/handle:bg-border group-focus-visible/handle:bg-ring",
        )}
      />
    </div>
  );
}
