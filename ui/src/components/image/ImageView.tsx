// An image review, and a figure enlarged from a markdown review
// (FigureLightbox.tsx): the picture on a dot grid that fills the stage, to
// zoom, pan and mark. Written for roast from the approved mockups, with
// pieces adapted from Plannotator:
// - the gestures from packages/ui/components/ImageZoomStage.tsx: Ctrl/⌘ +
//   wheel (a trackpad pinch) zooming about the pointer, a plain wheel
//   panning (roast drops the latch that made it zoom at Fit: it always
//   pans), two fingers pinching about their
//   midpoint and panning with it, the finger left behind carrying on the pan,
//   Safari's gesture events, eased jumps (none under reduced motion);
// - the marks (drawing, dragging a mark, the picture of the area) and the
//   dock's colours and undo, as the PDF view has them, from
//   packages/ui/components/ImageAnnotator/Canvas.tsx, index.tsx and Toolbar.tsx.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// The image is laid out at its size on screen (its own pixels times the
// scale) and moved with a translate, so it's drawn sharp at every zoom. The
// marks live in page widths (marks/types.ts), so they scale and pan with it;
// they're drawn on one canvas the size of the stage, redrawn as the view
// moves. A thread's area is a fraction of the image (its anchor's rect), as
// before. The view's maths is lib/zoom.ts.
//
// Holding ⌘ (Ctrl off a Mac) is the hand while it's held, as Space is: the
// dock shows Pan, a drag pans, letting go gives the tool back. roast's own;
// Plannotator has no held hand.
//
//   root [data-image-view]       the dot grid; the comment box by the marks
//   ├─ surface [data-zoom-surface]   takes the pointer and the wheel
//   │  ├─ page [data-page="1"]       the image, its marked areas' outlines
//   │  └─ canvas                     the marks
//   └─ HUD: tool dock, zoom dock, minimap or hint (the stage's slots, or local ones in a dialog)

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ImageOff } from "lucide-react";
import type { StateResponse } from "../../../../src/shared/api.ts";
import type { Anchor, Thread } from "../../../../src/shared/types.ts";
import { cn } from "@/lib/utils.ts";
import { useLinger } from "../../lib/linger.ts";
import { useMedia } from "../../lib/popover.ts";
import { boundsToRect, containsPoint } from "../../lib/rect.ts";
import { dockRoom, stageMoved } from "../../lib/stage.ts";
import { contentKey } from "../../lib/fileModel.ts";
import { readView, saveView, viewFile } from "../../lib/viewStore.ts";
import { isImeCompositionKey } from "../../lib/submitKey.ts";
import { IMAGE_TOOLS, isTypingTarget, toolKey, type ImageTool } from "../../lib/toolKeys.ts";
import {
  centreOf,
  centreOn,
  clampView,
  fitScale,
  fitView,
  lerpView,
  overflows,
  panBy,
  sameView,
  handHeld,
  handKey,
  isMacPlatform,
  stepScale,
  toImage,
  wheelAction,
  wheelTravel,
  wheelZoomFactor,
  zoomAt,
  zoomLimits,
  zoomTo,
  type Margins,
  type Size,
  type View,
} from "../../lib/zoom.ts";
import { CommentBox } from "../CommentBox.tsx";
import { DockButton, HudSlot, ToolDock, ZoomDock, type HudArea, type ZoomPreset } from "../hud/index.ts";
import type { FigureImage } from "../../lib/figureDom.ts";
import type { Locate } from "../../lib/locate.ts";
import { AnchoredPopover } from "../ui/popover.tsx";
import { Skeleton } from "../ui/skeleton.tsx";
import { compactMarks, isMarksHint, makePicture, type MarksHint } from "../marks/area.ts";
import { EMPTY_MARKS, moveStroke, recordStroke, shiftStroke, undoStroke, type MarksState } from "../marks/history.ts";
import { strokeAt } from "../marks/hit.ts";
import { marksBounds, renderStroke } from "../marks/render.ts";
import { Toolbar } from "../marks/Toolbar.tsx";
import { COLORS, STROKE_PX, type Point, type Stroke } from "../marks/types.ts";
import { Minimap } from "./Minimap.tsx";



export interface ImageViewProps {
  loaded: StateResponse;
  threads: Thread[];
  focusId: string | null;
  /** A click on a thread's marked area, with where it landed. */
  onFocus: (id: string | null, at?: { x: number; y: number }) => void;
  /** Set to this view's thread locator, for the tab to put a thread's popover by it. */
  locate?: MutableRefObject<Locate | null>;
  /** Set to what shows a thread picked in the list: the view goes to its area (true when it has one). */
  reveal?: MutableRefObject<((id: string) => boolean) | null>;
  /** Starts a thread on a marked area, with its picture. */
  onCreate: (anchor: Anchor, text: string, picture?: string) => void;
  /** You moved a mark of your draft region comment: its new anchor and picture. */
  onMoveMarks?: (threadId: string, anchor: Anchor, picture?: string) => void;
  offline: boolean;
  /** A figure from a markdown review, drawn in place of the reviewed file. Its threads come in as page-1 region threads. */
  figure?: FigureImage;
  /** Whether a mark or a comment is under way: Escape drops that first. */
  onBusy?: (busy: boolean) => void;
  /** "stage": the docks go in the stage's HUD. "local": over the canvas itself (a dialog with no HUD). */
  hud?: "stage" | "local";
  /** The picture's own size in pixels, once it's loaded (the header's size badge). */
  onSize?: (size: { w: number; h: number } | null) => void;
}

/** The picture drawn: the file's image or a figure. */
interface Picture {
  key: string;
  url: string;
  img: HTMLImageElement;
  w: number;
  h: number;
  background?: string;
}

/** Under what viewStore keeps an image's zoom and pan. */
const IMAGE_VIEW = "image-view";

/** An image's zoom and pan as kept: the mode, the scale, and the image point at the middle of the view (shares of its size). */
interface KeptView {
  mode: "fit" | "actual" | null;
  scale: number;
  cx: number;
  cy: number;
}

function isKeptView(v: unknown): v is KeptView {
  if (typeof v !== "object" || v === null) return false;
  const k = v as Record<string, unknown>;
  return (k.mode === "fit" || k.mode === "actual" || k.mode === null) && typeof k.scale === "number" && k.scale > 0 && typeof k.cx === "number" && typeof k.cy === "number";
}

/** How near a mark's line (CSS pixels) a press grabs it. */
const GRAB_PX = 7;
/** A press that travels less than this is a click, not a drag. */
const SLOP_MOUSE_PX = 4;
const SLOP_TOUCH_PX = 10;
/** About how tall the comment box is, to put it above the marks when there's no room below. */
const BOX_PX = 190;
const BOX_W = 320;
/** Eased jumps (Fit, 1:1, + and −, to a thread): 180 ms, none under reduced motion. */
const EASE_MS = 180;
/** The image is drawn pixel by pixel (no smoothing) from this zoom up. */
const PIXELATED_FROM = 2;

const PHONE_QUERY = "(max-width: 639.98px)";

/** The dot grid behind the image, on roast's tokens (light and dark). */
const DOT_GRID: CSSProperties = {
  backgroundColor: "color-mix(in oklab, var(--foreground) 6%, var(--background))",
  backgroundImage: "radial-gradient(color-mix(in oklab, var(--foreground) 14%, transparent) 1px, transparent 1px)",
  backgroundSize: "20px 20px",
};

/** Where the docks go in a dialog with no HUD: as the stage's slots (hud/Stage.tsx). */
const LOCAL_SLOT: Record<HudArea, string> = {
  "top-left": "top-4 left-4 flex flex-col items-start gap-2",
  "top-right": "top-4 right-4 flex flex-col items-end gap-2",
  "bottom-left": "bottom-5 left-4 flex flex-col items-start gap-2 max-sm:bottom-[76px]",
  "bottom-center": "bottom-5 left-3 right-3 flex justify-center max-sm:bottom-3",
  "bottom-right": "bottom-5 right-4 flex flex-col items-end gap-2 max-sm:bottom-[76px]",
};

/** ⌘ on a Mac, Ctrl elsewhere: the key held for the hand, and the one that zooms with the wheel. */
const MAC = typeof navigator !== "undefined" && isMacPlatform(navigator.platform || navigator.userAgent);
const MOD = MAC ? "⌘" : "Ctrl";
const HAND_KEY = handKey(MAC);

const reducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const PRESETS: ZoomPreset[] = [
  { id: "fit", label: "Fit", title: "Fit to the screen", keys: "0" },
  { id: "actual", label: "1:1", title: "Actual size", keys: "1" },
];

type Mode = "fit" | "actual" | null;

/** A press on the canvas: panning, drawing a mark, or dragging one. */
type Press =
  | { kind: "pan"; id: number; startX: number; startY: number; lastX: number; lastY: number; slop: number; moved: boolean }
  | { kind: "draw"; id: number; startX: number; startY: number; slop: number; moved: boolean; stroke: Stroke }
  | { kind: "grab"; id: number; startX: number; startY: number; slop: number; moved: boolean; threadId: string | null; strokeId: string; base: Stroke[]; from: Point };

/** Safari's GestureEvent (its trackpad pinch). */
interface GestureLike extends Event {
  scale: number;
  clientX: number;
  clientY: number;
}

export function ImageView({ loaded, threads, focusId, onFocus, locate, reveal, onCreate, onMoveMarks, offline, figure, onBusy, hud = "stage", onSize }: ImageViewProps) {
  const phone = useMedia(PHONE_QUERY);
  const local = hud === "local";
  const rootRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const insetRef = useRef<HTMLSpanElement>(null);

  // ---- the picture ----

  const [file, setFile] = useState<Picture | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pic: Picture | null = figure ?? file;

  // The file, again for every version: a new `roast`, or an edit while it waits (live reload).
  const fileKey = contentKey(loaded);
  useEffect(() => {
    if (figure) return;
    let alive = true;
    setError(null);
    const key = fileKey;
    (async (): Promise<Picture> => {
      const res = await fetch(`/api/file?v=${encodeURIComponent(key)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`couldn't load the image (${res.status})`);
      const url = URL.createObjectURL(await res.blob());
      const img = new Image();
      img.src = url;
      try {
        await img.decode();
      } catch {
        URL.revokeObjectURL(url);
        throw new Error("couldn't decode the image");
      }
      return { key, url, img, w: img.naturalWidth, h: img.naturalHeight };
    })().then(
      (p) => {
        if (alive) setFile(p);
        else URL.revokeObjectURL(p.url);
      },
      (err: unknown) => alive && setError((err as Error).message || "couldn't load the file"),
    );
    return () => {
      alive = false;
    };
  }, [fileKey, figure]);

  // The picture's own size, for the header.
  const picW = pic?.w ?? 0;
  const picH = pic?.h ?? 0;
  useEffect(() => {
    if (!onSize) return;
    onSize(picW > 0 && picH > 0 ? { w: picW, h: picH } : null);
  }, [onSize, picW, picH]);

  useEffect(() => () => {
    if (file) URL.revokeObjectURL(file.url);
  }, [file]);

  // ---- the canvas's size, the margins Fit keeps clear, the view ----

  const [box, setBox] = useState<Size | null>(null);
  const [inset, setInset] = useState(0);
  useLayoutEffect(() => {
    const el = surfaceRef.current;
    const sentinel = insetRef.current;
    if (!el || !sentinel) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setBox((b) => (b && b.width === r.width && b.height === r.height ? b : { width: r.width, height: r.height }));
      // The pinned Threads panel's room (--threads-inset), read off a span that's that wide.
      setInset(sentinel.getBoundingClientRect().width);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(sentinel);
    return () => ro.disconnect();
  }, [pic === null]);

  const margins = useMemo<Margins>(
    () => (phone ? { top: 12, right: 12 + inset, bottom: 132, left: 12 } : { top: 24, right: 24 + inset, bottom: 88, left: 24 }),
    [phone, inset],
  );
  /** A file opens at Fit, never past 100%; a figure is enlarged up to 3x (it's small on the page). */
  const most = figure ? 3 : 1;
  const image = useMemo<Size | null>(() => (pic ? { width: pic.w, height: pic.h } : null), [pic]);

  const [view, setView] = useState<View | null>(null);
  const [mode, setMode] = useState<Mode>("fit");
  const viewRef = useRef<View | null>(null);
  const modeRef = useRef<Mode>("fit");
  modeRef.current = mode;
  /** The latest sizes, for the native listeners. */
  const geo = useRef<{ image: Size; box: Size; m: Margins } | null>(null);
  geo.current = image && box && box.width > 0 && box.height > 0 ? { image, box, m: margins } : null;
  const anim = useRef(0);
  /** Where a running jump ends: keys pressed during it step on from there. */
  const target = useRef<View | null>(null);
  /** The view as it is, or as a running jump will leave it. */
  const settled = () => target.current ?? viewRef.current;

  const limitsNow = () => {
    const g = geo.current!;
    return zoomLimits(fitScale(g.image, g.box, g.m, most));
  };
  const fitNow = () => {
    const g = geo.current!;
    return fitView(g.image, g.box, g.m, most);
  };

  const commit = useCallback((v: View) => {
    viewRef.current = v;
    setView(v);
  }, []);

  /** A jump (Fit, 1:1, a key, the minimap, a thread): eased unless reduced motion. */
  const jump = (to: View, next: Mode) => {
    cancelAnimationFrame(anim.current);
    target.current = null;
    setMode(next);
    const from = viewRef.current;
    if (!from || reducedMotion() || sameView(from, to)) return commit(to);
    target.current = to;
    let t0 = -1;
    const tick = (now: number) => {
      if (t0 < 0) t0 = now;
      const t = Math.min(1, Math.max(0, (now - t0) / EASE_MS));
      commit(t >= 1 ? to : lerpView(from, to, 1 - (1 - t) ** 3));
      if (t < 1) anim.current = requestAnimationFrame(tick);
      else target.current = null;
    };
    anim.current = requestAnimationFrame(tick);
  };
  const stopJump = () => {
    cancelAnimationFrame(anim.current);
    target.current = null;
  };

  /** A gesture moved the image: Fit stays pressed only when it's back at Fit. */
  const gesture = (v: View) => {
    stopJump();
    commit(v);
    const next: Mode = sameView(v, fitNow()) ? "fit" : Math.abs(v.scale - 1) < 1e-3 ? "actual" : null;
    if (next !== modeRef.current) setMode(next);
  };
  const gestureRef = useRef(gesture);
  gestureRef.current = gesture;

  useEffect(() => () => cancelAnimationFrame(anim.current), []);

  // The zoom and pan as kept (the file's, not a figure's): a new version of the picture (live reload), the
  // next `roast` and a reload of the tab show the same part of it at the same zoom.
  const keptRef = useRef<KeptView | null>(null);
  useEffect(() => {
    const g = geo.current;
    if (figure || !view || !g) return;
    const c = centreOf(g.box, g.m);
    const at = toImage(view, c.x, c.y);
    const kept: KeptView = { mode, scale: view.scale, cx: at.x / g.image.width, cy: at.y / g.image.height };
    keptRef.current = kept;
    const timer = window.setTimeout(() => saveView(IMAGE_VIEW, kept), 150);
    return () => window.clearTimeout(timer);
  }, [view, mode, figure]);

  // A new picture opens at Fit, or (the file again) where it was; a resize (the window, the pinned panel) refits at Fit and keeps the view within the limits otherwise.
  const picKey = pic?.key ?? null;
  const lastKey = useRef<string | null>(null);
  /** The file the last picture was of: another file's review on this port starts from what was kept for it. */
  const lastFile = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!geo.current) return;
    const g = geo.current;
    stopJump();
    if (lastKey.current !== picKey || !viewRef.current) {
      const first = lastKey.current === null || lastFile.current !== viewFile();
      lastKey.current = picKey;
      lastFile.current = viewFile();
      const stored = first && !figure ? readView(IMAGE_VIEW) : null;
      const kept = figure ? null : first ? (isKeptView(stored) ? stored : null) : keptRef.current;
      if (kept && kept.mode !== "fit") {
        const lim = zoomLimits(fitScale(g.image, g.box, g.m, most));
        const scale = Math.min(lim.max, Math.max(lim.min, kept.scale));
        setMode(kept.mode);
        commit(centreOn({ x: 0, y: 0, scale }, kept.cx * g.image.width, kept.cy * g.image.height, g.image, g.box, g.m, lim));
        return;
      }
      setMode("fit");
      commit(fitView(g.image, g.box, g.m, most));
      return;
    }
    if (modeRef.current === "fit") commit(fitView(g.image, g.box, g.m, most));
    else commit(clampView(viewRef.current, g.image, g.box, g.m, zoomLimits(fitScale(g.image, g.box, g.m, most))));
    // `geo` is this render's.
  }, [picKey, box, margins, most, commit]);

  const fit = () => geo.current && jump(fitNow(), "fit");
  const actual = () => {
    const g = geo.current;
    const v = settled();
    if (!g || !v) return;
    const c = centreOf(g.box, g.m);
    jump(zoomTo(v, 1, c.x, c.y, g.image, g.box, g.m, limitsNow()), "actual");
  };
  const zoomStep = (dir: 1 | -1) => {
    const g = geo.current;
    const v = settled();
    if (!g || !v) return;
    const lim = limitsNow();
    const c = centreOf(g.box, g.m);
    const to = zoomTo(v, stepScale(v.scale, dir, lim), c.x, c.y, g.image, g.box, g.m, lim);
    jump(to, sameView(to, fitNow()) ? "fit" : Math.abs(to.scale - 1) < 1e-3 ? "actual" : null);
  };
  const centreOnImage = (ix: number, iy: number, animate: boolean) => {
    const g = geo.current;
    const v = animate ? settled() : viewRef.current;
    if (!g || !v) return;
    const to = centreOn(v, ix, iy, g.image, g.box, g.m, limitsNow());
    if (animate) jump(to, sameView(to, fitNow()) ? "fit" : modeRef.current === "actual" ? "actual" : null);
    else gesture(to);
  };

  // ---- marks and threads ----

  // An image review opens on the hand (look first); a figure, opened to be marked, on the area tool.
  const [tool, setTool] = useState<ImageTool>(figure ? "box" : "pan");
  const [hidden, setHidden] = useState(false);
  const [color, setColor] = useState<string>(COLORS[0]);
  const [marks, setMarks] = useState<MarksState | null>(null);
  const marksPop = useLinger(marks && marks.strokes.length > 0 ? marks : null);
  /** A draft comment's marks while you drag one of them. */
  const [threadMove, setThreadMove] = useState<{ id: string; marks: Stroke[] } | null>(null);
  const [space, setSpace] = useState(false);
  const spaceRef = useRef(space);
  spaceRef.current = space;
  /** ⌘ (Ctrl off a Mac) held on its own: the hand until it's let go. */
  const [held, setHeld] = useState(false);
  const heldRef = useRef(held);
  heldRef.current = held;
  /** ⌘ went into a shortcut (⌘Z, ⌘C…): no hand until it's let go. */
  const chord = useRef(false);
  const [panning, setPanning] = useState(false);
  /** A mark being drawn or dragged: it finishes in its tool, whatever's held meanwhile. */
  const [marking, setMarking] = useState(false);
  /** The hand for now (Space or ⌘ held), over the dock's tool. */
  const hand = (space || held) && !marking;
  // The hand over a mark you could move: the hand's cursor, not the move one.
  useEffect(() => {
    if (hand) surfaceRef.current?.classList.remove("roast-grab");
  }, [hand]);

  useEffect(() => {
    setMarks(null);
    setThreadMove(null);
  }, [picKey]);

  const busy = marks !== null;
  useEffect(() => onBusy?.(busy), [busy, onBusy]);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const canUndo = (marks?.strokes.length ?? 0) > 0;
  const canUndoRef = useRef(canUndo);
  canUndoRef.current = canUndo;

  // Every placed area thread shows: open ones as they are, resolved ones faint (and still clickable).
  const placed = useMemo(() => threads.filter((t) => t.anchor?.page !== undefined && t.anchor.rect && !t.lost), [threads]);
  const aspect = pic ? pic.h / pic.w : 1;

  /** The area threads drawn, a draft's marks where you're dragging them. */
  const shown = useMemo(
    () =>
      placed.map((t) => {
        if (t.id !== threadMove?.id) return t;
        const b = marksBounds(threadMove.marks);
        const rect = b ? boundsToRect(b, aspect) : null;
        return { ...t, anchor: { ...t.anchor!, ...(rect ? { rect } : {}), hint: { v: "marks", marks: threadMove.marks } satisfies MarksHint } };
      }),
    [placed, threadMove, aspect],
  );

  /** The image's width on screen now. */
  const pageW = pic && view ? pic.w * view.scale : 1;

  /** A point of the viewport in page widths (marks' units). */
  const pagePoint = (clientX: number, clientY: number, pressure?: number): Point => {
    const s = surfaceRef.current!.getBoundingClientRect();
    const v = viewRef.current!;
    const w = pic!.w * v.scale;
    return { x: (clientX - s.left - v.x) / w, y: (clientY - s.top - v.y) / w, pressure: pressure || 0.5 };
  };

  /** The marks you can move: the ones you're drawing, then your draft-only region comments' (unless marks are hidden). */
  const movable = (): { threadId: string | null; strokes: Stroke[] }[] => {
    const out: { threadId: string | null; strokes: Stroke[] }[] = [];
    if (marks) out.push({ threadId: null, strokes: marks.strokes });
    if (hidden) return out;
    for (const t of placed) {
      const a = t.anchor!;
      if (isMarksHint(a.hint) && t.messages.every((m) => m.status === "draft")) out.push({ threadId: t.id, strokes: a.hint.marks });
    }
    return out;
  };
  const markAt = (p: Point) => {
    const w = pic!.w * viewRef.current!.scale;
    for (const m of movable()) {
      const s = strokeAt(m.strokes, p, GRAB_PX / w);
      if (s) return { threadId: m.threadId, stroke: s, strokes: m.strokes };
    }
    return null;
  };

  /** The thread under a point (page widths): the smallest marked area around it. */
  const threadAt = (p: Point): string | null => {
    if (hidden) return null;
    let best: string | null = null;
    let bestArea = Infinity;
    for (const t of placed) {
      const r = t.anchor!.rect!;
      if (!containsPoint(r, p.x, p.y / aspect)) continue;
      if (r.w * r.h < bestArea) {
        best = t.id;
        bestArea = r.w * r.h;
      }
    }
    return best;
  };

  /** The marked area for these marks: its anchor (box, marks) and a picture with the marks. */
  const areaOf = (strokes: Stroke[]): { anchor: Anchor; picture?: string } | null => {
    const v = viewRef.current;
    const bounds = marksBounds(strokes);
    if (!pic || !v || !bounds) return null;
    const rect = boundsToRect(bounds, aspect);
    if (!rect) return null;
    const picture = makePicture(pic.img, pic.w, pic.h, rect, pic.w * v.scale, pic.h * v.scale, strokes, pic.background);
    return { anchor: { quote: "", startLine: 0, endLine: 0, page: 1, rect, hint: { v: "marks", marks: compactMarks(strokes) } satisfies MarksHint }, picture };
  };

  const sendMarks = (text: string) => {
    if (!marks) return;
    const area = areaOf(marks.strokes);
    if (!area) return;
    onCreate(area.anchor, text, area.picture);
    setMarks(null);
  };
  const undo = () =>
    setMarks((m) => {
      if (!m) return m;
      const state = undoStroke(m);
      return state.strokes.length === 0 ? null : state;
    });

  // Where a thread sits on screen, for the tab (its popover goes by it).
  useEffect(() => {
    if (!locate) return;
    const find: Locate = (id) => {
      const t = placed.find((x) => x.id === id);
      const page = pageRef.current;
      if (!t || !page) return null;
      const b = page.getBoundingClientRect();
      const r = t.anchor!.rect!;
      return { rects: [new DOMRect(b.left + r.x * b.width, b.top + r.y * b.height, r.w * b.width, r.h * b.height)], exact: true };
    };
    locate.current = find;
    return () => {
      if (locate.current === find) locate.current = null;
    };
  });

  // The tab's popover by a passage follows the image as it pans and zooms.
  useLayoutEffect(() => {
    if (!local && view) stageMoved();
  }, [view, local]);

  /** Brings a thread's area on screen (into the free part of the canvas) when it isn't; hidden marks show again. False: no area. */
  const showThread = (id: string): boolean => {
    const t = placed.find((x) => x.id === id);
    const g = geo.current;
    const v = settled();
    if (!t || !g || !v || !pic) return false;
    setHidden(false);
    const r = t.anchor!.rect!;
    const x0 = v.x + r.x * pic.w * v.scale;
    const y0 = v.y + r.y * pic.h * v.scale;
    const x1 = x0 + r.w * pic.w * v.scale;
    const y1 = y0 + r.h * pic.h * v.scale;
    const inside = x0 >= g.m.left && y0 >= g.m.top && x1 <= g.box.width - g.m.right && y1 <= g.box.height - g.m.bottom;
    if (!inside) centreOnImage((r.x + r.w / 2) * pic.w, (r.y + r.h / 2) * pic.h, true);
    return true;
  };
  const showRef = useRef(showThread);
  showRef.current = showThread;

  // A thread focused elsewhere (the list beside a figure, N): its area comes on screen.
  useEffect(() => {
    if (focusId) showRef.current(focusId);
  }, [focusId]);

  // A thread picked in the tab's list, even the focused one again.
  useEffect(() => {
    if (!reveal) return;
    const show = (id: string) => showRef.current(id);
    reveal.current = show;
    return () => {
      if (reveal.current === show) reveal.current = null;
    };
  }, [reveal]);

  // ---- keys: tools, zoom, hide marks, Space to pan ----

  const actions = useRef({ fit, actual, zoomStep, undo });
  actions.current = { fit, actual, zoomStep, undo };
  useEffect(() => {
    const act = actions;
    const outside = (target: EventTarget | null) => {
      const dialog = target instanceof Element ? target.closest('[role="dialog"],[role="alertdialog"]') : null;
      return !!dialog && !!rootRef.current && !dialog.contains(rootRef.current);
    };
    const onKey = (e: KeyboardEvent) => {
      const target = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
      if (outside(target)) return;
      // ⌘ (Ctrl off a Mac) on its own holds the hand; any key pressed with it makes a shortcut, which gives the tool back.
      if (e.key === HAND_KEY) {
        if (!e.repeat && !e.altKey && !e.shiftKey && !chord.current) setHeld(true);
      } else if (heldRef.current || handHeld(e, MAC)) {
        chord.current = true;
        setHeld(false);
      }
      if (e.defaultPrevented || isTypingTarget(target) || isImeCompositionKey(e)) return;
      // The dock's keys (lib/toolKeys.ts): a tool's letter, H, Escape back to the hand, Cmd/Ctrl+Z.
      const k = toolKey(
        { key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, isComposing: e.isComposing, keyCode: e.keyCode, target },
        { tools: IMAGE_TOOLS, initial: "pan", busy: busyRef.current, hide: true, canUndo: canUndoRef.current },
      );
      if (k) {
        // Escape also drops a mark under way (below); with nothing under way it's back to the hand.
        if (e.key !== "Escape") e.preventDefault();
        if ("tool" in k) setTool(k.tool);
        else if ("hide" in k) setHidden((h) => !h);
        else if ("undo" in k) act.current.undo();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === " ") {
        // Space on a button presses it (not on this view's docks: a tool just picked keeps the focus); anywhere else it holds the hand.
        if (target instanceof Element && target.closest('button,[role="button"],[role="radio"],a[href]') && (!target.closest("[data-tool-dock]") || target.closest("[data-dock-actions]"))) return;
        e.preventDefault();
        setSpace(true);
        return;
      }
      const a = act.current;
      const zoomKey = { "0": a.fit, "1": a.actual, "+": () => a.zoomStep(1), "=": () => a.zoomStep(1), "-": () => a.zoomStep(-1), _: () => a.zoomStep(-1) }[e.key];
      if (zoomKey) {
        e.preventDefault();
        zoomKey();
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === HAND_KEY) {
        chord.current = false;
        setHeld(false);
        return;
      }
      if (e.key !== " ") return;
      // The Space that held the hand doesn't also press the dock button that has the focus.
      if (spaceRef.current) e.preventDefault();
      setSpace(false);
    };
    // Away from the tab (⌘Tab, another window), a held key's keyup never comes: let go of it now.
    const onBlur = () => {
      setSpace(false);
      setHeld(false);
      chord.current = false;
    };
    const onVisible = () => document.visibilityState === "hidden" && onBlur();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onUp, true);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onUp, true);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // The handlers read refs and stable setters.
  }, []);

  // Escape drops the marks under way.
  useEffect(() => {
    if (!marks) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMarks(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [marks]);

  // ---- the wheel, and Safari's pinch ----

  const safariPinch = useRef<{ scale: number } | null>(null);
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const local = (clientX: number, clientY: number) => {
      const r = el.getBoundingClientRect();
      return { x: Number.isFinite(clientX) ? clientX - r.left : r.width / 2, y: Number.isFinite(clientY) ? clientY - r.top : r.height / 2 };
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const g = geo.current;
      const v = viewRef.current;
      if (!g || !v) return;
      const { dx, dy } = wheelTravel(e, g.box.height);
      const p = local(e.clientX, e.clientY);
      const lim = limitsNow();
      // ⌘/Ctrl + wheel (and a pinch, sent as Ctrl + wheel) zooms about the cursor; a plain wheel always pans.
      if (wheelAction(e) === "zoom") {
        if (Math.abs(dy) < 0.1 || safariPinch.current) return;
        gestureRef.current(zoomAt(v, wheelZoomFactor(dy), p.x, p.y, g.image, g.box, g.m, lim));
        return;
      }
      if (Math.abs(dx) < 0.1 && Math.abs(dy) < 0.1) return;
      const to = panBy(v, -dx, -dy, g.image, g.box, g.m, lim);
      // At Fit there's nothing to pan: the view (and Fit) stays as it is.
      if (!sameView(to, v)) gestureRef.current(to);
    };
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      safariPinch.current = { scale: 1 };
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as GestureLike;
      const last = safariPinch.current ?? { scale: 1 };
      const scale = Number.isFinite(ge.scale) && ge.scale > 0 ? ge.scale : last.scale;
      safariPinch.current = { scale };
      const g = geo.current;
      const v = viewRef.current;
      if (pointers.current.size >= 2 || !g || !v) return;
      const p = local(ge.clientX, ge.clientY);
      gestureRef.current(zoomAt(v, scale / last.scale, p.x, p.y, g.image, g.box, g.m, limitsNow()));
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      safariPinch.current = null;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
    };
    // The surface mounts once the picture is in; the handlers read refs.
  }, [pic === null]);

  // ---- the pointer: pan, draw, drag a mark, pinch ----

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; midX: number; midY: number } | null>(null);
  const press = useRef<Press | null>(null);

  const pinchState = () => {
    const [a, b] = [...pointers.current.values()];
    return { dist: Math.max(1, Math.hypot(a!.x - b!.x, a!.y - b!.y)), midX: (a!.x + b!.x) / 2, midY: (a!.y + b!.y) / 2 };
  };

  /** Drops a press under way (a second finger came): a stroke being drawn goes, a dragged mark goes back. */
  const dropPress = () => {
    const p = press.current;
    press.current = null;
    if (p?.kind === "draw") setMarks((m) => (m && m.strokes.length > 0 ? { ...m, currentStroke: null } : null));
    if (p?.kind === "grab") {
      if (p.threadId === null) setMarks((m) => (m ? { ...m, strokes: p.base } : m));
      else setThreadMove(null);
    }
    setPanning(false);
    setMarking(false);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const surface = surfaceRef.current;
    // Presses in the HUD (a portal: React still bubbles them here) aren't on the canvas.
    if (!surface || !(e.target instanceof Node) || !surface.contains(e.target) || !geo.current || !viewRef.current || !pic) return;
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    stopJump();
    // ⌘ let go while away (its keyup missed): the hand goes too.
    const handNow = space || (held && handHeld(e, MAC));
    if (held && !handHeld(e, MAC)) setHeld(false);
    // A mouse has one pointer: a press whose release went missing (outside the window) is over.
    if (e.pointerType === "mouse" && pointers.current.size > 0) {
      pointers.current.clear();
      pinch.current = null;
      dropPress();
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      surface.setPointerCapture(e.pointerId);
    } catch {
      // a synthetic pointer
    }
    if (pointers.current.size === 2) {
      dropPress();
      pinch.current = pinchState();
      return;
    }
    if (pointers.current.size > 2) return;
    const slop = e.pointerType === "touch" ? SLOP_TOUCH_PX : SLOP_MOUSE_PX;
    const base = { id: e.pointerId, startX: e.clientX, startY: e.clientY, slop, moved: false };
    const pan = () => {
      press.current = { kind: "pan", ...base, lastX: e.clientX, lastY: e.clientY };
    };
    if (e.button === 1 || handNow) return pan();
    const at = pagePoint(e.clientX, e.clientY, e.pressure);
    const hit = markAt(at);
    if (hit) {
      press.current = { kind: "grab", ...base, threadId: hit.threadId, strokeId: hit.stroke.id, base: hit.strokes, from: at };
      setMarking(true);
      return;
    }
    const onImage = at.x >= 0 && at.x <= 1 && at.y >= 0 && at.y <= aspect;
    if (tool === "pan" || !onImage) return pan();
    const stroke: Stroke = { id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, tool, points: [at], color, size: STROKE_PX / (pic.w * viewRef.current.scale) };
    press.current = { kind: "draw", ...base, stroke };
    setMarking(true);
    setMarks((m) => ({ ...(m ?? EMPTY_MARKS), currentStroke: stroke }));
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = geo.current;
    const v = viewRef.current;
    if (!g || !v || !pic) return;
    if (heldRef.current && e.pointerType === "mouse" && !handHeld(e, MAC)) setHeld(false);
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size >= 2) {
      const next = pinchState();
      const prev = pinch.current;
      const r = surfaceRef.current!.getBoundingClientRect();
      const lim = limitsNow();
      let to = zoomAt(v, next.dist / prev.dist, next.midX - r.left, next.midY - r.top, g.image, g.box, g.m, lim);
      to = panBy(to, next.midX - prev.midX, next.midY - prev.midY, g.image, g.box, g.m, lim);
      pinch.current = next;
      gesture(to);
      return;
    }
    const p = press.current;
    if (!p) {
      // Over a mark you can move: a move cursor.
      if (e.pointerType === "mouse") surfaceRef.current?.classList.toggle("roast-grab", !hand && markAt(pagePoint(e.clientX, e.clientY)) !== null);
      return;
    }
    if (p.id !== e.pointerId) return;
    if (!p.moved) {
      if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) < p.slop) return;
      p.moved = true;
      if (p.kind === "pan") setPanning(true);
    }
    if (p.kind === "pan") {
      const dx = e.clientX - p.lastX;
      const dy = e.clientY - p.lastY;
      p.lastX = e.clientX;
      p.lastY = e.clientY;
      gesture(panBy(v, dx, dy, g.image, g.box, g.m, limitsNow()));
      return;
    }
    const at = pagePoint(e.clientX, e.clientY, e.pressure);
    if (p.kind === "grab") {
      const moved = p.base.map((s) => (s.id === p.strokeId ? shiftStroke(s, at.x - p.from.x, at.y - p.from.y) : s));
      if (p.threadId === null) setMarks((m) => (m ? { ...m, strokes: moved } : m));
      else setThreadMove({ id: p.threadId, marks: moved });
      return;
    }
    p.stroke = { ...p.stroke, points: p.stroke.tool === "pen" ? [...p.stroke.points, at] : [p.stroke.points[0]!, at] };
    const stroke = p.stroke;
    setMarks((m) => (m ? { ...m, currentStroke: stroke } : m));
  };

  const endPointer = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null;
      // The finger left behind carries on panning from where it is, never as a click.
      const rest = [...pointers.current.entries()][0];
      press.current = rest ? { kind: "pan", id: rest[0], startX: rest[1].x, startY: rest[1].y, lastX: rest[1].x, lastY: rest[1].y, slop: 0, moved: true } : null;
      return;
    }
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    setPanning(false);
    setMarking(false);
    const at = { x: e.clientX, y: e.clientY };
    if (p.kind === "pan") {
      // A click, not a pan: focus the thread under it, if any.
      if (!p.moved && !cancelled) {
        const id = threadAt(pagePoint(e.clientX, e.clientY));
        if (id) onFocus(id, at);
      }
      return;
    }
    if (p.kind === "grab") {
      if (!p.moved) {
        // A click on a mark: a draft comment's opens its thread.
        if (p.threadId && !cancelled) onFocus(p.threadId, at);
        return;
      }
      const end = pagePoint(e.clientX, e.clientY);
      const [dx, dy] = [end.x - p.from.x, end.y - p.from.y];
      if (p.threadId === null) {
        setMarks((m) => (m ? moveStroke({ ...m, strokes: p.base }, p.strokeId, dx, dy) : m));
        return;
      }
      const area = cancelled ? null : areaOf(p.base.map((s) => (s.id === p.strokeId ? shiftStroke(s, dx, dy) : s)));
      if (area) onMoveMarks?.(p.threadId, area.anchor, area.picture);
      setThreadMove(null);
      return;
    }
    if (cancelled || !p.moved || p.stroke.points.length < 2) {
      // A click, not a mark: focus the thread under it, if any.
      setMarks((m) => (m && m.strokes.length > 0 ? { ...m, currentStroke: null } : null));
      if (!cancelled) {
        const id = threadAt(pagePoint(e.clientX, e.clientY));
        if (id) onFocus(id, at);
      }
      return;
    }
    const stroke = p.stroke;
    setMarks((m) => (m ? recordStroke(m, stroke) : m));
  };

  // ---- the marks canvas: the shown threads' marks and the ones being drawn, in the view ----

  useLayoutEffect(() => {
    const c = canvasRef.current;
    if (!c || !box || !view || !pic) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(box.width * dpr);
    const h = Math.round(box.height * dpr);
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const scaleTo = pic.w * view.scale;
    const place = (g: CanvasRenderingContext2D) => g.setTransform(dpr, 0, 0, dpr, view.x * dpr, view.y * dpr);
    if (!hidden) {
      // Each thread's marks go on a layer of their own first, so where its marks cross they don't add up: the set fades as one.
      const layer = document.createElement("canvas");
      layer.width = w;
      layer.height = h;
      const lctx = layer.getContext("2d");
      for (const t of shown) {
        const a = t.anchor!;
        if (!lctx || !isMarksHint(a.hint)) continue;
        lctx.setTransform(1, 0, 0, 1, 0, 0);
        lctx.clearRect(0, 0, w, h);
        place(lctx);
        for (const s of a.hint.marks) renderStroke(lctx, s, scaleTo);
        // Resolved marks stay, faint and washed out, so you can still find and reopen them.
        const faint = t.state === "resolved" && t.id !== focusId;
        ctx.globalAlpha = t.id === focusId ? 1 : faint ? 0.35 : 0.75;
        ctx.filter = faint ? "saturate(0.3)" : "none";
        ctx.drawImage(layer, 0, 0);
        ctx.globalAlpha = 1;
        ctx.filter = "none";
      }
    }
    if (marks) {
      place(ctx);
      for (const s of marks.strokes) renderStroke(ctx, s, scaleTo);
      if (marks.currentStroke) renderStroke(ctx, marks.currentStroke, scaleTo);
    }
  }, [box, view, pic, shown, focusId, marks, hidden]);

  // In a dialog (the figure, `hud="local"`), the zoom dock rises above the
  // tool dock when the two would meet (a phone, where the tool dock takes two
  // rows; a narrow figure): by how much its slot's bottom (where it sits
  // unlifted) runs past the tool dock's top. On the stage, Stage.tsx lifts
  // the corners itself.
  const zoomWrapRef = useRef<HTMLDivElement>(null);
  const [lift, setLift] = useState(0);
  useLayoutEffect(() => {
    if (!local) return;
    const wrap = zoomWrapRef.current;
    const toolsEl = rootRef.current?.querySelector('[role="toolbar"][aria-label="Marking tools"]');
    const tools = toolsEl?.getBoundingClientRect();
    const zoomDock = wrap?.firstElementChild?.getBoundingClientRect();
    const slotBox = wrap?.parentElement?.getBoundingClientRect();
    let next = 0;
    if (tools && zoomDock && slotBox && tools.right + 8 > zoomDock.left && zoomDock.right + 8 > tools.left) next = Math.max(0, Math.ceil(slotBox.bottom - (tools.top - 10)));
    if (Math.abs(next - lift) > 1) setLift(next);
  });

  // ---- render ----

  const slot = (at: HudArea, children: ReactNode) =>
    local ? (
      <div className={cn("pointer-events-none absolute z-20", LOCAL_SLOT[at])}>{children}</div>
    ) : (
      <HudSlot at={at}>{children}</HudSlot>
    );

  const dock = (
    <Toolbar
      tools={IMAGE_TOOLS}
      tool={hand ? "pan" : tool}
      color={color}
      canUndo={canUndo}
      hidden={hidden}
      onToolChange={setTool}
      onColorChange={setColor}
      onUndo={undo}
      onHide={() => setHidden((h) => !h)}
      hint="Pan with V, or pick a tool (R, A, O, P) and draw on the image to comment on an area"
    >
    </Toolbar>
  );

  if (error) {
    return (
      <div className="flex h-full flex-col items-center gap-3 py-20 text-center" role="alert" style={DOT_GRID}>
        <span className="flex size-10 items-center justify-center rounded-full bg-muted text-destructive">
          <ImageOff className="size-4.5" />
        </span>
        <p className="max-w-[48ch] text-sm text-destructive">{error}</p>
        {/* No tools without a picture; on the stage, Threads and Submit stay in reach. */}
        {!local && (
          <HudSlot at="bottom-center">
            <ToolDock label="Review" />
          </HudSlot>
        )}
      </div>
    );
  }

  const lim = geo.current ? limitsNow() : null;
  const overflowing = !!(view && geo.current && overflows(view, geo.current.image, geo.current.box, geo.current.m));
  const keep = { onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation() };

  /** The comment box by the marks under way: below them, above when there's no room, always on the canvas. */
  const popAt = (() => {
    const m = marksPop.value;
    const b = m ? marksBounds(m.strokes) : null;
    if (!b || !view || !box || !pic) return null;
    const left = Math.max(8, Math.min(view.x + b.x0 * pageW, box.width - Math.min(BOX_W, box.width - 16) - 8));
    const top = view.y + b.y0 * pageW;
    const bottom = view.y + b.y1 * pageW;
    const floor = box.height - (local ? (phone ? 72 : 80) : dockRoom() + 4);
    if (bottom + 10 + BOX_PX <= floor) return { left, top: Math.max(8, bottom + 10), above: false };
    if (top - 10 - BOX_PX >= 8) return { left, top: Math.min(floor, top - 10), above: true };
    return { left, top: Math.max(8, floor - BOX_PX), above: false };
  })();

  const cursor = hand || tool === "pan" ? (panning ? "cursor-grabbing" : "cursor-grab") : "cursor-crosshair";
  const showMinimap = overflowing && view && box && pic;
  const showHint = !overflowing && mode === "fit" && !phone && !figure;

  return (
    <div ref={rootRef} data-image-view className="relative h-full w-full overflow-clip" style={DOT_GRID}>
      <span ref={insetRef} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 h-px" style={{ width: "var(--threads-inset, 0px)" }} />
      {!pic ? (
        <div role="status" className="flex h-full items-center justify-center p-8">
          <span className="sr-only">Loading…</span>
          <Skeleton className="aspect-[4/3] w-full max-w-[560px] rounded-sm" />
        </div>
      ) : (
        <div
          ref={surfaceRef}
          data-zoom-surface
          data-tool={hand ? "pan" : tool}
          data-hand-held={hand ? "" : undefined}
          role="group"
          aria-label={`${figure ? "The figure" : "The image"}: drag to pan or mark, scroll to pan, ${MOD} + scroll or pinch to zoom, hold ${MOD} or Space to drag`}
          className={cn("absolute inset-0 touch-none overflow-clip outline-none select-none", cursor)}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endPointer(e, false)}
          onPointerCancel={(e) => endPointer(e, true)}
          onLostPointerCapture={(e) => endPointer(e, true)}
          onContextMenu={(e) => press.current && e.preventDefault()}
        >
          {view && (
            <div
              ref={pageRef}
              data-page="1"
              data-tool={tool}
              className="roast-page absolute top-0 left-0 shadow-[0_1px_2px_rgb(40_44_52/0.08),0_18px_48px_rgb(40_44_52/0.16)]"
              style={{ width: pic.w * view.scale, height: pic.h * view.scale, transform: `translate(${view.x}px, ${view.y}px)`, background: pic.background ?? "#ffffff" }}
            >
              <img
                src={pic.url}
                alt=""
                draggable={false}
                data-render
                className="pointer-events-none absolute inset-0 h-full w-full select-none"
                style={view.scale >= PIXELATED_FROM ? { imageRendering: "pixelated" } : undefined}
              />
              {!hidden &&
                shown.map((t) => {
                  const r = t.anchor!.rect!;
                  return (
                    <div
                      key={t.id}
                      data-region={t.id}
                      data-state={t.state}
                      className={`pointer-events-none absolute z-[3] rounded-[2px] ${t.id === focusId ? "roast-region-focus" : t.state === "resolved" ? "roast-region-resolved" : "roast-region"}`}
                      style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}
                    />
                  );
                })}
            </div>
          )}
          <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 z-[4] h-full w-full" />
        </div>
      )}
      {marksPop.value && popAt && (
        <AnchoredPopover data-popover open={marksPop.open} at={{ top: popAt.top, left: popAt.left }} above={popAt.above} className="w-80 max-w-[calc(100%-16px)] p-3" {...keep}>
          <div className="mb-2.5 border-l-2 border-highlight pl-2 text-[12.5px] leading-snug text-soft-foreground">Marked area — keep drawing to add marks</div>
          <CommentBox mode="comment" autoFocus offline={offline} onSend={sendMarks} onCancel={() => setMarks(null)} />
        </AnchoredPopover>
      )}
      {slot("bottom-center", dock)}
      {view &&
        lim &&
        slot(
          "bottom-right",
          <div ref={zoomWrapRef} style={{ marginBottom: lift }}>
            <ZoomDock
              zoom={view.scale}
              onZoomIn={() => zoomStep(1)}
              onZoomOut={() => zoomStep(-1)}
              canZoomIn={view.scale < lim.max - 1e-3}
              canZoomOut={view.scale > lim.min + 1e-3}
              presets={phone ? PRESETS.slice(0, 1) : PRESETS}
              preset={mode}
              onPreset={(id) => (id === "fit" ? fit() : actual())}
            />
          </div>,
        )}
      {showMinimap &&
        slot(
          phone ? "top-left" : "bottom-left",
          <Minimap
            url={pic.url}
            image={{ width: pic.w, height: pic.h }}
            view={view}
            box={box}
            background={pic.background}
            room={phone ? { width: 112, height: 72 } : { width: 160, height: 100 }}
            onCentre={(ix, iy) => centreOnImage(ix, iy, true)}
            onPan={(dix, diy) => {
              const g = geo.current;
              const v = viewRef.current;
              if (g && v) gesture(panBy(v, -dix * v.scale, -diy * v.scale, g.image, g.box, g.m, limitsNow()));
            }}
          />,
        )}
      {showHint &&
        slot(
          "bottom-left",
          <div data-zoom-hint className="roast-hud-in rounded-lg bg-background/90 px-2.5 py-1.5 text-xs text-muted-foreground">
            Scroll to pan · {MOD} + scroll or pinch to zoom · hold {MOD} or Space to drag
          </div>,
        )}
    </div>
  );
}
