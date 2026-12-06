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
// pinned). The bottom docks fit the room (lib/dockFit.ts): the stage
// measures them and picks a level (labels go, the colours fold, the zoom
// dock folds into the tool dock, two rows on a phone) so the tool dock is
// one row, clear of the zoom dock and of a side panel that reaches down to
// it, centred over the visible stage (between an open side panel on the left
// and the pinned panel on the right), as the status pill over it is. The bottom-left and bottom-right pieces rise
// above the tool dock when they'd still meet it. `--dock-room` says how far
// up from the bottom the dock's top is. Outside a stage a slot renders in
// place; a dialog with docks of its own (the figure) uses `LocalHud`.

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils.ts";
import { BAND_MIN, bandLeft, dockFit, dockLeft, dockNeed, MAX_DOCK_LEVEL, nextLevel, stageMiddle } from "../../lib/dockFit.ts";
import { registerStage } from "../../lib/stage.ts";
import { DockFitProvider, type DockFitValue } from "./DockFit.tsx";

/** Where a HUD piece goes on the stage. */
export type HudArea = "top-left" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";

const AREAS: HudArea[] = ["top-left", "top-right", "bottom-left", "bottom-center", "bottom-right"];

/** Each slot's place. They ignore the pointer; what's in them takes it back (pointer-events-auto). The bottom-centre one is placed by measure (useHudLayout); this is where it starts. */
const SLOT_CLASS: Record<HudArea, string> = {
  "top-left": "top-4 left-4 flex max-w-[calc(100%-32px)] flex-col items-start gap-2",
  "top-right": "top-4 right-[calc(16px+var(--threads-inset,0px))] flex flex-col items-end gap-2",
  "bottom-left": "bottom-5 left-4 flex flex-col items-start gap-2",
  "bottom-center": "bottom-5 left-3 right-[calc(12px+var(--threads-inset,0px))] flex justify-center max-sm:bottom-3",
  "bottom-right": "bottom-5 right-[calc(12px+var(--threads-inset,0px))] flex flex-col items-end gap-2 max-sm:bottom-3",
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
/** The band's margin from the stage's sides. */
const BAND_MARGIN = 12;

export function Stage({ mode, insetRight = 0, padForInset = mode === "scroll", overlay, status, children }: StageProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const [slots, slotRef] = useSlots();

  useLayoutEffect(() => {
    registerStage(scrollRef.current, contentRef.current);
    return () => registerStage(null, null);
  }, []);

  const fit = useHudLayout(frameRef, slots, statusRef);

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
          <HudContext.Provider value={slots}>
            <DockFitProvider value={fit}>{children}</DockFitProvider>
          </HudContext.Provider>
        </div>
      </div>
      <div data-hud className="pointer-events-none absolute inset-0 z-20">
        {AREAS.map((area) => (
          <div key={area} ref={slotRef(area)} data-hud-slot={area} className={cn("absolute", SLOT_CLASS[area])} />
        ))}
        {status && (
          <div
            ref={statusRef}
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

/**
 * A HUD of its own over a box that isn't the stage (the figure dialog's
 * canvas): the same five slots and the same fitting of the bottom docks.
 * Its children portal into the slots with `HudSlot`.
 */
export function LocalHud({ className, children }: { className?: string; children: ReactNode }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [slots, slotRef] = useSlots();
  const fit = useHudLayout(frameRef, slots);
  return (
    <div ref={frameRef} data-local-hud className={cn("relative", className)}>
      <HudContext.Provider value={slots}>
        <DockFitProvider value={fit}>{children}</DockFitProvider>
      </HudContext.Provider>
      <div data-hud className="pointer-events-none absolute inset-0 z-20">
        {AREAS.map((area) => (
          <div key={area} ref={slotRef(area)} data-hud-slot={area} className={cn("absolute", SLOT_CLASS[area])} />
        ))}
      </div>
    </div>
  );
}

/** The stage's height in CSS, for a view's sticky parts: the whole viewport (there's no header). */
export const STAGE_HEIGHT = "100dvh";

/** The slots as they mount, and one stable callback ref per slot (portals mount once their slot is in). */
function useSlots(): [Slots, (area: HudArea) => (el: HTMLDivElement | null) => void] {
  const [slots, setSlots] = useState<Slots>({});
  const refs = useRef<Partial<Record<HudArea, (el: HTMLDivElement | null) => void>>>({});
  const slotRef = useCallback((area: HudArea) => {
    refs.current[area] ??= (el: HTMLDivElement | null) => setSlots((s) => (s[area] === (el ?? undefined) ? s : { ...s, [area]: el ?? undefined }));
    return refs.current[area]!;
  }, []);
  return [slots, slotRef];
}

/** Pixels from a computed style's custom property (0 when unset). */
const px = (el: Element, name: string) => parseFloat(getComputedStyle(el).getPropertyValue(name)) || 0;

/**
 * Fits the bottom docks to the frame (lib/dockFit.ts) and keeps the corners
 * clear of them:
 *
 * - the band: the frame less its margins, the pinned panel's inset, and a
 *   side panel (top left) that reaches down to the docks' row;
 * - the level: each level's width is measured as it shows and remembered
 *   until the docks' content changes; too wide, the next level; room for
 *   the one before, back to it;
 * - the tool dock: centred on the visible stage (between the open side
 *   panels, top left, and the pinned panel), kept in the band and left of
 *   the zoom dock; the status pill centred on the same middle;
 * - `--dock-room` on the frame (from its bottom to the dock's top), and the
 *   bottom-left and bottom-right slots lifted above the dock when what's in
 *   them would still meet it.
 *
 * Measured again whenever the frame, a dock, a corner or a panel changes
 * size or content, the pinned panel's inset changes, or the level does.
 */
function useHudLayout(frameRef: RefObject<HTMLDivElement | null>, slots: Slots, statusRef?: RefObject<HTMLDivElement | null>): DockFitValue {
  const [level, setLevel] = useState(0);
  const [zoomSlot, setZoomSlot] = useState<HTMLElement | null>(null);
  const levelRef = useRef(level);
  levelRef.current = level;
  /** What each level took across, as last measured with this content. */
  const need = useRef(new Map<number, number>());
  /** Level changes made without a frame between them: a guard against a loop. */
  const flips = useRef(0);
  const room = useRef(76);

  const update = useCallback(() => {
    const frame = frameRef.current;
    const center = slots["bottom-center"];
    if (!frame || !center) return;
    const fb = frame.getBoundingClientRect();
    const dock = center.querySelector<HTMLElement>("[data-tool-dock]");
    const shown = !!dock && dock.offsetWidth > 0 && dock.offsetHeight > 0;

    // The band, in the frame's pixels.
    const inset = px(frame, "--threads-inset");
    const right = fb.width - inset - BAND_MARGIN;
    const panels = Array.from(slots["top-left"]?.children ?? [])
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ right: r.right - fb.left, bottom: r.bottom - fb.top }));
    const left = bandLeft(BAND_MARGIN, right, panels, fb.height - room.current);
    const band = Math.max(0, right - left);
    // The visible stage's middle: right of the open side panels (however far down they reach), left of the pinned panel.
    // A panel in a gutter the view keeps on both sides (a PDF's Pages) leaves the middle where it is.
    const open = Array.from(slots["top-left"]?.querySelectorAll('[data-floating-panel][data-state="open"]:not([data-panel-gutter])') ?? [])
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ right: r.right - fb.left }));
    const middle = stageMiddle(fb.width - inset, open);
    const status = statusRef?.current;
    if (status) {
      // Centred on the same middle, as wide as fits round it; too narrow for that, the CSS default (the band).
      const half = Math.min(middle - BAND_MARGIN, right - middle);
      const place = 2 * half >= BAND_MIN ? { left: `${Math.round(middle - half)}px`, right: `${Math.round(fb.width - middle - half)}px` } : { left: "", right: "" };
      if (status.style.left !== place.left) status.style.left = place.left;
      if (status.style.right !== place.right) status.style.right = place.right;
    }

    if (shown) {
      const zoom = slots["bottom-right"]?.querySelector<HTMLElement>("[data-zoom-dock]");
      const z = zoom && zoom.offsetWidth > 0 ? zoom.offsetWidth : null;
      const d = dock.offsetWidth;
      const now = dockNeed(d, z);
      const lv = levelRef.current;
      const before = need.current.get(lv);
      // The docks' content changed (a count, a label, a dock that came or went): what other levels took is stale.
      if (before !== undefined && Math.abs(before - now) > 1) need.current.clear();
      need.current.set(lv, now);
      const next = nextLevel(lv, need.current, band);
      if (next !== lv && flips.current < 2 * (MAX_DOCK_LEVEL + 1)) {
        flips.current++;
        levelRef.current = next;
        setLevel(next);
        return; // measured again once the docks show the new level
      }
      const place = { left: `${Math.round(left)}px`, right: `${Math.round(fb.width - right)}px`, justifyContent: "flex-start", paddingLeft: `${Math.round(dockLeft(band, d, z, middle - left))}px` };
      for (const [k, v] of Object.entries(place) as [keyof typeof place, string][]) if (center.style[k] !== v) center.style[k] = v;
    }

    const db = shown ? dock.getBoundingClientRect() : null;
    room.current = db ? Math.max(0, Math.round(fb.bottom - db.top)) : 76;
    // Only when it changes: the frame's style is watched (the pinned panel's inset).
    if (frame.style.getPropertyValue("--dock-room") !== `${room.current}px`) frame.style.setProperty("--dock-room", `${room.current}px`);
    for (const slot of [slots["bottom-left"], slots["bottom-right"]]) {
      if (!slot) continue;
      let l = Infinity;
      let r = -Infinity;
      for (const child of Array.from(slot.children)) {
        const b = child.getBoundingClientRect();
        if (b.width === 0 && b.height === 0) continue;
        l = Math.min(l, b.left);
        r = Math.max(r, b.right);
      }
      const meets = !!db && l < r && l < db.right + LIFT_GAP && r > db.left - LIFT_GAP;
      const bottom = meets ? `${room.current + LIFT_GAP}px` : "";
      if (slot.style.bottom !== bottom) slot.style.bottom = bottom;
    }
  }, [frameRef, slots, statusRef]);

  // A new level shows: measure it before it's painted.
  useLayoutEffect(() => {
    update();
  }, [level, zoomSlot, update]);

  useEffect(() => {
    const frame = frameRef.current;
    const center = slots["bottom-center"];
    if (!frame || !center || typeof ResizeObserver === "undefined") return;
    const watched = [center, slots["bottom-left"], slots["bottom-right"], slots["top-left"]].filter((s): s is HTMLElement => !!s);
    let frameId = 0;
    const run = () => {
      frameId = 0;
      flips.current = 0;
      update();
    };
    const schedule = () => {
      if (!frameId) frameId = requestAnimationFrame(run);
    };
    const ro = new ResizeObserver(schedule);
    const observe = () => {
      ro.disconnect();
      ro.observe(frame);
      for (const el of watched) {
        ro.observe(el);
        for (const child of Array.from(el.querySelectorAll<HTMLElement>(":scope > *, [data-tool-dock]"))) ro.observe(child);
      }
      schedule();
    };
    const mo = new MutationObserver(observe);
    for (const el of watched) mo.observe(el, { childList: true, subtree: true });
    // Pinning the Threads panel changes `--threads-inset` on the frame.
    const style = new MutationObserver(schedule);
    style.observe(frame, { attributes: true, attributeFilter: ["style"] });
    observe();
    return () => {
      ro.disconnect();
      mo.disconnect();
      style.disconnect();
      cancelAnimationFrame(frameId);
    };
  }, [frameRef, slots, update]);

  return useMemo(() => ({ ...dockFit(level), zoomSlot, setZoomSlot }), [level, zoomSlot]);
}
