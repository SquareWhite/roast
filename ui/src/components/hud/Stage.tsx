// The stage under the header: the reviewed file, full screen and edge to
// edge, with the HUD floating over it. Written for roast (see
// docs/ui-layout.md).
//
//   frame (relative, fills what the header leaves)
//   ├─ scroller   [data-stage]          scroll: overflow auto · fill: overflow hidden
//   │  └─ content [data-stage-content]  the view, and the popovers by its passages
//   ├─ HUD layer  [data-hud]            five slots views portal their docks and panels into
//   └─ overlay                          the pinned Threads panel
//
// A view never positions its own HUD: it wraps a ToolDock, a ZoomDock, a
// FloatingPanel or a HudPill in <HudSlot at="…">, and the slot puts it in
// its corner. The slots keep clear of the pinned Threads panel through the
// `--threads-inset` CSS variable (its width and margin, 0 when it's not
// pinned). Inside a dialog that has no HUD (a figure, enlarged), wrap the
// view in <HudInline>: its slots then render in place.

import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils.ts";
import { registerStage } from "../../lib/stage.ts";

/** Where a HUD piece goes on the stage. */
export type HudArea = "top-left" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";

const AREAS: HudArea[] = ["top-left", "top-right", "bottom-left", "bottom-center", "bottom-right"];

/** Each slot's place. They ignore the pointer; what's in them takes it back (pointer-events-auto). */
const SLOT_CLASS: Record<HudArea, string> = {
  "top-left": "top-4 left-4 flex max-w-[calc(100%-32px)] flex-col items-start gap-2",
  "top-right": "top-4 right-[calc(16px+var(--threads-inset))] flex flex-col items-end gap-2",
  "bottom-left": "bottom-5 left-4 flex flex-col items-start gap-2 max-sm:bottom-[76px]",
  "bottom-center": "bottom-5 left-3 right-[calc(12px+var(--threads-inset))] flex justify-center max-sm:bottom-3",
  "bottom-right": "bottom-5 right-[calc(16px+var(--threads-inset))] flex flex-col items-end gap-2 max-sm:bottom-[76px]",
};

type Slots = Partial<Record<HudArea, HTMLElement>>;

/** The HUD's slots; "inline" renders slots in place (no HUD); null: no stage at all (in place too). */
const HudContext = createContext<Slots | "inline" | null>(null);

/** Puts its children in a HUD slot of the stage (in place, outside a stage or inside <HudInline>). */
export function HudSlot({ at, children }: { at: HudArea; children: ReactNode }) {
  const hud = useContext(HudContext);
  if (hud === null || hud === "inline") return <>{children}</>;
  const el = hud[at];
  return el ? createPortal(children, el) : null;
}

/** Slots under this render in place: for a view drawn in a dialog of its own (FigureLightbox). */
export function HudInline({ children }: { children: ReactNode }) {
  return <HudContext.Provider value="inline">{children}</HudContext.Provider>;
}

export interface StageProps {
  /** "scroll": the view scrolls in the stage (text, diffs, pages). "fill": the view fills it, no scroll (a web page). */
  mode: "scroll" | "fill";
  /** The pinned Threads panel's room on the right (its width and margin), in CSS pixels; 0 when it's not pinned. */
  insetRight?: number;
  /** "scroll": keep the content clear of the pinned panel (padding on the right). Fill views float under it. */
  padForInset?: boolean;
  /** Over the stage, beside the HUD: the pinned Threads panel. */
  overlay?: ReactNode;
  children: ReactNode;
}

export function Stage({ mode, insetRight = 0, padForInset = mode === "scroll", overlay, children }: StageProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState<Slots>({});

  useLayoutEffect(() => {
    registerStage(scrollRef.current, contentRef.current);
    return () => registerStage(null, null);
  }, []);

  // One callback ref per slot, stable, so portals mount once their slot is in.
  const refs = useRef<Partial<Record<HudArea, (el: HTMLDivElement | null) => void>>>({});
  const slotRef = useCallback((area: HudArea) => {
    refs.current[area] ??= (el: HTMLDivElement | null) => setSlots((s) => (s[area] === (el ?? undefined) ? s : { ...s, [area]: el ?? undefined }));
    return refs.current[area]!;
  }, []);

  const style = { "--threads-inset": `${insetRight}px`, "--stage-h": STAGE_HEIGHT } as CSSProperties;
  return (
    <div data-stage-frame className="relative min-h-0 flex-1 overflow-hidden" style={style}>
      <div
        ref={scrollRef}
        data-stage
        data-stage-mode={mode}
        className={cn("absolute inset-0", mode === "scroll" ? "overflow-auto overscroll-contain" : "overflow-hidden")}
      >
        <div
          ref={contentRef}
          data-stage-content
          className={cn("relative", mode === "scroll" ? "min-h-full" : "h-full", padForInset && "lg:pr-[var(--threads-inset)]")}
        >
          <HudContext.Provider value={slots}>{children}</HudContext.Provider>
        </div>
      </div>
      <div data-hud className="pointer-events-none absolute inset-0 z-20">
        {AREAS.map((area) => (
          <div key={area} ref={slotRef(area)} data-hud-slot={area} className={cn("absolute", SLOT_CLASS[area])} />
        ))}
      </div>
      {overlay}
    </div>
  );
}

/** The stage's height in CSS, for a view's sticky parts: the viewport less the header (App sets `--header-h`). */
export const STAGE_HEIGHT = "calc(100dvh - var(--header-h, 53px))";
