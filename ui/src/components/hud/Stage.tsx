// The stage: the reviewed file, the whole viewport, edge to edge (there's
// no header), with the HUD floating over it. Written for roast (see
// docs/ui-layout.md).
//
//   frame (relative, fills the viewport)
//   ├─ scroller   [data-stage]          scroll: overflow auto · fill: overflow hidden
//   │  └─ content [data-stage-content]  the view, and the popovers by its passages
//   ├─ HUD layer  [data-hud]            five slots views portal their docks and panels into;
//   │                                   the status pill sits over the bottom-centre one
//   └─ overlay                          the pinned Threads panel
//
// A view never positions its own HUD: it wraps a ToolDock, a ZoomDock, a
// FloatingPanel or a HudPill in <HudSlot at="…">, and the slot puts it in
// its corner. The slots keep clear of the pinned Threads panel through the
// `--threads-inset` CSS variable (its width and margin, 0 when it's not
// pinned), and the bottom-left and bottom-right ones rise above the tool
// dock whenever what's in them would meet it (a wide dock, a phone's dock on
// two rows). `--dock-room` says how far up from the bottom the dock's top
// is. Outside a stage a slot renders in place.

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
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
  "bottom-left": "bottom-5 left-4 flex flex-col items-start gap-2",
  "bottom-center": "bottom-5 left-3 right-[calc(12px+var(--threads-inset))] flex justify-center max-sm:bottom-3",
  "bottom-right": "bottom-5 right-[calc(16px+var(--threads-inset))] flex flex-col items-end gap-2",
};

type Slots = Partial<Record<HudArea, HTMLElement>>;

/** The HUD's slots; null: no stage (slots render in place). */
const HudContext = createContext<Slots | null>(null);

/** Puts its children in a HUD slot of the stage (in place, outside a stage). */
export function HudSlot({ at, children }: { at: HudArea; children: ReactNode }) {
  const hud = useContext(HudContext);
  if (hud === null) return <>{children}</>;
  const el = hud[at];
  return el ? createPortal(children, el) : null;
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
  /** A status pill over the tool dock (the agent is working, changes queued, a notice). */
  status?: ReactNode;
  children: ReactNode;
}

/** The gap between the tool dock and a corner piece lifted above it. */
const LIFT_GAP = 10;

export function Stage({ mode, insetRight = 0, padForInset = mode === "scroll", overlay, status, children }: StageProps) {
  const frameRef = useRef<HTMLDivElement>(null);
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

  useDockClearance(frameRef, slots);

  const style = { "--threads-inset": `${insetRight}px`, "--stage-h": STAGE_HEIGHT } as CSSProperties;
  return (
    <div ref={frameRef} data-stage-frame className="relative min-h-0 flex-1 overflow-hidden" style={style}>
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
        {status && (
          <div
            data-hud-status
            className="absolute right-[calc(12px+var(--threads-inset))] left-3 flex justify-center"
            style={{ bottom: `calc(var(--dock-room, 76px) + ${LIFT_GAP}px)` }}
          >
            {status}
          </div>
        )}
      </div>
      {overlay}
    </div>
  );
}

/** The stage's height in CSS, for a view's sticky parts: the whole viewport (there's no header). */
export const STAGE_HEIGHT = "100dvh";

/**
 * Keeps the bottom corners clear of the tool dock: sets `--dock-room` on the
 * frame (from its bottom to the dock's top), and lifts the bottom-left and
 * bottom-right slots above the dock when what's in them would meet it side
 * to side. Measured again whenever the dock, a corner or the stage changes
 * size, or a corner gets new content.
 */
function useDockClearance(frameRef: RefObject<HTMLDivElement | null>, slots: Slots): void {
  useEffect(() => {
    const frame = frameRef.current;
    const center = slots["bottom-center"];
    if (!frame || !center || typeof ResizeObserver === "undefined") return;
    const corners = [slots["bottom-left"], slots["bottom-right"]].filter((s): s is HTMLElement => !!s);
    let frameId = 0;
    const update = () => {
      frameId = 0;
      const dock = center.querySelector<HTMLElement>("[data-tool-dock]");
      const fb = frame.getBoundingClientRect();
      const db = dock?.getBoundingClientRect();
      const has = !!db && db.width > 0 && db.height > 0;
      const room = has ? Math.max(0, Math.round(fb.bottom - db.top)) : 0;
      frame.style.setProperty("--dock-room", `${has ? room : 76}px`);
      for (const slot of corners) {
        let left = Infinity;
        let right = -Infinity;
        for (const child of Array.from(slot.children)) {
          const r = child.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          left = Math.min(left, r.left);
          right = Math.max(right, r.right);
        }
        const meets = has && left < right && left < db.right + LIFT_GAP && right > db.left - LIFT_GAP;
        const bottom = meets ? `${room + LIFT_GAP}px` : "";
        if (slot.style.bottom !== bottom) slot.style.bottom = bottom;
      }
    };
    const schedule = () => {
      if (!frameId) frameId = requestAnimationFrame(update);
    };
    const ro = new ResizeObserver(schedule);
    const observe = () => {
      ro.disconnect();
      ro.observe(frame);
      for (const el of [center, ...corners]) {
        ro.observe(el);
        for (const child of Array.from(el.querySelectorAll<HTMLElement>(":scope > *, [data-tool-dock]"))) ro.observe(child);
      }
      schedule();
    };
    const mo = new MutationObserver(observe);
    for (const el of [center, ...corners]) mo.observe(el, { childList: true, subtree: true });
    observe();
    update();
    return () => {
      ro.disconnect();
      mo.disconnect();
      cancelAnimationFrame(frameId);
    };
  }, [frameRef, slots]);
}
