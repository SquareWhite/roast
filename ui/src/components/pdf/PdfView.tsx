// A PDF review: the pages in one column on a warm grey backdrop, full width
// of the stage, with zoom (Width, Page, −/+, ctrl/⌘+wheel and pinch around
// the pointer), a page step in the tool dock, page thumbnails in a floating
// panel, and a numbered pin in a page's right margin for each thread on it.
//
// Selecting text, drawing marks (areas, arrows, circles, pen), moving them
// and the comment popovers came from roast's old page view, cut down to
// PDFs; their stroke handling (pointer capture, a stroke from down to up)
// is adapted from Plannotator's
// packages/ui/components/ImageAnnotator/Canvas.tsx and index.tsx. The wheel's zoom factor is Plannotator's
// packages/ui/components/imageZoom.ts (see lib/pdfView.ts).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// The zoom around a point, the page step, the thumbnails and the margin pins
// are written for roast (Plannotator has no PDF view).
//
// The stage scrolls (mode "scroll"): a zoom changes the pages' size and then
// scrolls the stage so the point under the pointer stays put. So popovers by
// a passage, a picked thread's scroll and the cut's note box work as in the
// text views. After a zoom the view fires `roast-layout` on the window: App
// places the thread popover again.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronDown, ChevronUp, FileText } from "lucide-react";
import type { StateResponse } from "../../../../src/shared/api.ts";
import type { Anchor, Thread } from "../../../../src/shared/types.ts";
import { cn } from "@/lib/utils.ts";
import { buildLayers, canCut, emptyLayers } from "../../lib/cut.ts";
import { canThumbsUp } from "../../lib/thumbs.ts";
import { paintHighlights } from "../../lib/dom.ts";
import { useLinger } from "../../lib/linger.ts";
import { spanOnPage, type PageHint } from "../../lib/pages.ts";
import type { LoadedPdf } from "../../lib/pdf.ts";
import { contentKey } from "../../lib/fileModel.ts";
import { onContentZoom } from "../../lib/contentZoom.ts";
import { readView, saveView } from "../../lib/viewStore.ts";
import {
  CSS_PER_PT,
  clampZoom,
  currentPage,
  keepPoint,
  parsePage,
  presetZoom,
  stackPins,
  wheelDelta,
  wheelZoomFactor,
  zoomStep,
  ZOOM_MAX,
  ZOOM_MIN,
  type PdfPreset,
  type Room,
  type Size,
} from "../../lib/pdfView.ts";
import { useMedia } from "../../lib/popover.ts";
import { boundsToRect, containsPoint } from "../../lib/rect.ts";
import { dockRoom, toStage } from "../../lib/stage.ts";
import { isTypingTarget, PDF_TOOLS, toolKey, type PdfTool } from "../../lib/toolKeys.ts";
import { layerText, offsetOf, rangeFor, textInRect } from "../../lib/textLayer.ts";
import { CommentBox } from "../CommentBox.tsx";
import { DockButton, FloatingPanel, HudPill, HudSlot, ToolDock, ZoomDock, dockItem, hudButton, useDockFit, type ZoomPreset } from "../hud/index.ts";
import { EMPTY_MARKS, moveStroke, recordStroke, shiftStroke, undoStroke, type MarksState } from "../marks/history.ts";
import { strokeAt } from "../marks/hit.ts";
import { marksBounds } from "../marks/render.ts";
import { Toolbar } from "../marks/Toolbar.tsx";
import { COLORS, STROKE_PX, type Point, type Stroke } from "../marks/types.ts";
import { NewThreadForm, SelectionButtons } from "../NewThread.tsx";
import type { Locate } from "../../lib/locate.ts";
import { AnchoredPopover } from "../ui/popover.tsx";
import { Skeleton } from "../ui/skeleton.tsx";
import { compactMarks, isMarksHint, makePicture, type MarksHint } from "../marks/area.ts";
import { PdfPage, type PageBox } from "./PdfPage.tsx";
import { PdfThumbs } from "./PdfThumbs.tsx";

export interface PdfViewProps {
  loaded: StateResponse;
  threads: Thread[];
  focusId: string | null;
  /** A click on a thread's highlight, marked area or pin, with where it landed. */
  onFocus: (id: string | null, at?: { x: number; y: number }) => void;
  /** Set to this view's thread locator, for the tab to scroll to a thread and put its popover by it. */
  locate?: MutableRefObject<Locate | null>;
  /** Starts a thread; `picture` for a marked area. */
  onCreate: (anchor: Anchor, text: string, picture?: string) => void;
  /** Cut the passage now; `at` (stage pixels) is where its note box goes. Unset: no Cut button. */
  onCut?: (anchor: Anchor, at: { top: number; left: number }) => void;
  /** Give the passage a 👍 now; `at` as for `onCut`. Unset: no 👍 button. */
  onThumbsUp?: (anchor: Anchor, at: { top: number; left: number }) => void;
  /** You moved a mark of your draft region comment: its new anchor and picture. */
  onMoveMarks?: (threadId: string, anchor: Anchor, picture?: string) => void;
  offline: boolean;
}

/** How near a mark's line (CSS pixels) a press grabs it. */
const GRAB_PX = 7;
/** The gap between pages, and the room above the first. */
const GAP_PX = 16;
const TOP_PX = 24;
/** Room below the last page, clear of the tool dock. */
const BOTTOM_PX = 112;
/** A margin pin's size, and the margin a page needs to have its pins beside it rather than on it. */
const PIN_PX = 24;
const PIN_MARGIN_PX = 44;
/** The thumbnails panel: its width and where it sits, so Width leaves it room. */
const THUMBS_W = 112;
const THUMBS_ROOM = 16 + THUMBS_W + 12;
const PHONE_QUERY = "(max-width: 639px)";

const PRESETS: ZoomPreset[] = [
  { id: "width", label: "Width", title: "Fit the page's width", keys: "0" },
  { id: "page", label: "Page", title: "Fit the whole page" },
];

/** Under what viewStore keeps a PDF's zoom. */
const ZOOM_VIEW = "pdf-zoom";

function keptZoom(): { preset: PdfPreset | null; manual: number } | null {
  const v = readView(ZOOM_VIEW) as { preset?: unknown; manual?: unknown } | null;
  if (!v || typeof v.manual !== "number" || !(v.manual > 0)) return null;
  const preset = v.preset === "width" || v.preset === "page" ? v.preset : null;
  return { preset, manual: v.manual };
}

interface TextDraft {
  page: number;
  anchor: Anchor;
  writing: boolean;
  /** Where the popover goes, as shares of the page's width and height (a zoom keeps it by the passage). */
  fx: number;
  fy: number;
}

/** A point on a page kept still through a zoom: the page, the point as shares of it, and where it is on screen. */
interface Keep {
  n: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  /** Bring the page's top to the stage's top instead (Page). */
  top?: true;
}

interface Doc {
  /** The version it is (`contentKey`). */
  key: string;
  pdf: LoadedPdf;
  /** Each page's size in points. */
  sizes: Size[];
}

export function PdfView({ loaded, threads, focusId, onFocus, locate, onCreate, onCut, onThumbsUp, onMoveMarks, offline }: PdfViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const phone = useMedia(PHONE_QUERY);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The mode: text selection to start. It stays until you pick another tool (a click or its key).
  const [tool, setTool] = useState<PdfTool>("text");
  const [color, setColor] = useState<string>(COLORS[0]);
  /** Hide marks (H): every highlight, marked area and pin goes until H again (or a thread is picked). */
  const [hidden, setHidden] = useState(false);
  const [marks, setMarks] = useState<{ page: number; state: MarksState } | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const textPop = useLinger(textDraft);
  const marksPop = useLinger(marks && marks.state.strokes.length > 0 ? marks : null);
  /** Goes up whenever a page's text layer is drawn or dropped, so highlights and pins follow. */
  const [layers, setLayers] = useState(0);
  const bumpLayers = useCallback(() => setLayers((n) => n + 1), []);

  // ---- zoom: a preset (Width, Page) or a zoom by hand ----

  // Kept per file (viewStore.ts): a reload of the tab or the next `roast` opens at the same zoom; useKeepScroll (App) puts the page back.
  const [preset, setPreset] = useState<PdfPreset | null>(() => {
    const kept = keptZoom();
    return kept ? kept.preset : "width";
  });
  const [manual, setManual] = useState(() => keptZoom()?.manual ?? 1);
  useEffect(() => saveView(ZOOM_VIEW, { preset, manual }), [preset, manual]);
  const [room, setRoom] = useState<Room | null>(null);
  const [current, setCurrent] = useState(1);
  const [thumbsOpen, setThumbsOpen] = useState<boolean | null>(null);
  const showThumbs = thumbsOpen ?? !phone;
  // A phone reads a page at its width: going to one (a window made narrow) goes back to Width.
  useEffect(() => {
    if (phone) setPreset("width");
  }, [phone]);

  // The file, again for every version: a new `roast`, or an edit while it waits (live reload).
  const key = contentKey(loaded);
  useEffect(() => {
    let alive = true;
    setError(null);
    (async (): Promise<Doc> => {
      const { loadPdf } = await import("../../lib/pdf.ts");
      const pdf = await loadPdf(key);
      const sizes = await Promise.all(
        Array.from({ length: pdf.doc.numPages }, async (_, i) => {
          const vp = (await pdf.doc.getPage(i + 1)).getViewport({ scale: 1 });
          return { w: vp.width, h: vp.height };
        }),
      );
      return { key, pdf, sizes };
    })().then(
      (d) => alive && setDoc(d),
      (err: unknown) => alive && setError((err as Error).message || "couldn't load the PDF"),
    );
    return () => {
      alive = false;
    };
  }, [key]);

  const stageEl = useCallback(() => rootRef.current?.closest<HTMLElement>("[data-stage]") ?? null, []);
  const roomRef = useRef<Room | null>(null);
  /** Where the next zoom keeps still: the pointer (wheel, pinch), else the middle of the stage. */
  const keepNext = useRef<Keep | null>(null);
  /** The middle of the stage as a point on a page (set below, once `keepAt` is). */
  const middleRef = useRef<() => Keep | null>(() => null);

  // The room the pages have: the stage less the pinned Threads panel, and gutters for the pins and the thumbnails.
  const measure = useCallback(() => {
    const s = stageEl();
    if (!s) return;
    const inset = parseFloat(getComputedStyle(s).getPropertyValue("--threads-inset")) || 0;
    const side = phone ? 8 : Math.max(PIN_MARGIN_PX + 12, showThumbs ? THUMBS_ROOM : 0);
    // The bottom band clears the tool dock: taller when it's on two rows (a phone, or a narrow stage beside the pinned panel).
    const next: Room = { w: Math.max(0, s.clientWidth - inset), h: s.clientHeight, side, top: TOP_PX, bottom: Math.max(phone ? 132 : 88, dockRoom() + 20) };
    const r = roomRef.current;
    if (r && r.w === next.w && r.h === next.h && r.side === next.side && r.bottom === next.bottom) return;
    // A fitted zoom follows the room: keep what you were reading where it was.
    keepNext.current ??= middleRef.current();
    roomRef.current = next;
    setRoom(next);
  }, [stageEl, phone, showThumbs]);

  useLayoutEffect(() => {
    measure();
    const s = stageEl();
    if (!s) return;
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const ro = new ResizeObserver(later);
    ro.observe(s);
    // Pinning the Threads panel changes `--threads-inset` on the stage's frame.
    const mo = new MutationObserver(later);
    if (s.parentElement) mo.observe(s.parentElement, { attributes: true, attributeFilter: ["style"] });
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      mo.disconnect();
    };
  }, [measure, stageEl, doc]);

  /** The largest page: Width and Page fit it, so no page is cut off. */
  const biggest = useMemo<Size | null>(() => (doc ? { w: Math.max(...doc.sizes.map((s) => s.w)), h: Math.max(...doc.sizes.map((s) => s.h)) } : null), [doc]);
  const zoom = preset && room && biggest ? presetZoom(preset, biggest, room) : manual;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const scale = zoom * CSS_PER_PT;

  const pages = useMemo<PageBox[] | null>(() => (doc && room ? doc.sizes.map((s, i) => ({ n: i + 1, w: s.w * scale, h: s.h * scale })) : null), [doc, room, scale]);

  const pageEl = useCallback((n: number) => rootRef.current?.querySelector<HTMLElement>(`[data-page="${n}"]`) ?? null, []);
  const readyLayer = useCallback((n: number) => {
    const layer = pageEl(n)?.querySelector<HTMLElement>(".textLayer");
    return layer?.dataset.ready ? layer : null;
  }, [pageEl]);

  /** A point on screen as a point on a page (the page under it, or the nearest one down the column). */
  const keepAt = useCallback((cx: number, cy: number): Keep | null => {
    const els = rootRef.current ? Array.from(rootRef.current.querySelectorAll<HTMLElement>("[data-page]")) : [];
    let pick: HTMLElement | null = null;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      pick = el;
      if (cy <= r.bottom + GAP_PX / 2) break;
    }
    if (!pick) return null;
    const r = pick.getBoundingClientRect();
    return { n: Number(pick.dataset.page), fx: (cx - r.left) / r.width, fy: (cy - r.top) / r.height, cx, cy };
  }, []);

  const stageMiddle = useCallback((): Keep | null => {
    const s = stageEl();
    if (!s) return null;
    const b = s.getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(s).getPropertyValue("--threads-inset")) || 0;
    return keepAt(b.left + (s.clientWidth - inset) / 2, b.top + Math.min(s.clientHeight / 2, 240));
  }, [stageEl, keepAt]);
  middleRef.current = stageMiddle;

  /** Zooms to `next` (a zoom by hand: no preset), keeping the point at `at` (screen pixels) still. */
  const zoomTo = useCallback((next: number, at?: { x: number; y: number }) => {
    keepNext.current = at ? keepAt(at.x, at.y) : stageMiddle();
    setPreset(null);
    setManual(clampZoom(next));
  }, [keepAt, stageMiddle]);
  const choosePreset = (p: PdfPreset) => {
    // Width keeps the middle of what you're reading; Page shows the current page whole, from its top.
    keepNext.current = p === "page" ? { n: current, fx: 0.5, fy: 0, cx: 0, cy: 0, top: true } : stageMiddle();
    setPreset(p);
  };

  // After a zoom the pages have their new size: scroll so the kept point is where it was.
  const lastZoom = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!pages) return;
    const before = lastZoom.current;
    lastZoom.current = zoom;
    const keep = keepNext.current;
    keepNext.current = null;
    if (before === null || Math.abs(before - zoom) < 1e-6) return;
    const s = stageEl();
    const el = keep ? pageEl(keep.n) : null;
    if (s && el && keep) {
      const r = el.getBoundingClientRect();
      if (keep.top) {
        // The page's top, a gap under the stage's top.
        s.scrollTop += r.top - s.getBoundingClientRect().top - GAP_PX;
        s.scrollLeft += r.left + r.width / 2 - (s.getBoundingClientRect().left + (room?.w ?? s.clientWidth) / 2);
      } else {
        const { dx, dy } = keepPoint(r, keep.fx, keep.fy, keep.cx, keep.cy);
        s.scrollLeft += dx;
        s.scrollTop += dy;
      }
    }
    window.dispatchEvent(new Event("roast-layout"));
  }, [zoom, pages, pageEl, stageEl, room]);

  // ---- the current page, from the stage's scroll ----

  const readCurrent = useCallback(() => {
    const s = stageEl();
    const root = rootRef.current;
    if (!s || !root) return;
    const b = s.getBoundingClientRect();
    const spans = Array.from(root.querySelectorAll<HTMLElement>("[data-page]")).map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
    const n = currentPage(spans, b.top, b.top + s.clientHeight);
    if (n > 0) setCurrent(n);
  }, [stageEl]);

  useEffect(() => {
    const s = stageEl();
    if (!s) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(readCurrent);
    };
    s.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      cancelAnimationFrame(frame);
      s.removeEventListener("scroll", onScroll);
    };
  }, [stageEl, readCurrent, pages]);

  /** Scrolls the stage to page `n`'s top. */
  const goTo = useCallback((n: number) => {
    const s = stageEl();
    const el = pageEl(n);
    if (!s || !el) return;
    s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top - GAP_PX;
    setCurrent(n);
  }, [stageEl, pageEl]);
  const count = doc?.sizes.length ?? 0;

  // ---- ctrl/⌘ + wheel and pinch: zoom around the pointer ----

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // A trackpad sends many small wheel events: add them up, one zoom a frame.
    let factor = 1;
    let at = { x: 0, y: 0 };
    let frame = 0;
    const flush = () => {
      frame = 0;
      const f = factor;
      factor = 1;
      zoomTo(zoomRef.current * f, at);
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      factor *= wheelZoomFactor(wheelDelta(e, window.innerHeight));
      at = { x: e.clientX, y: e.clientY };
      if (!frame) frame = requestAnimationFrame(flush);
    };
    let pinch: { d: number; zoom: number } | null = null;
    const spread = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) pinch = { d: spread(e.touches), zoom: zoomRef.current };
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const d = spread(e.touches);
      if (!(pinch.d > 0) || !(d > 0)) return;
      factor = (pinch.zoom * (d / pinch.d)) / zoomRef.current;
      at = { x: (e.touches[0]!.clientX + e.touches[1]!.clientX) / 2, y: (e.touches[0]!.clientY + e.touches[1]!.clientY) / 2 };
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    root.addEventListener("touchstart", onTouchStart, { passive: true });
    root.addEventListener("touchmove", onTouchMove, { passive: false });
    root.addEventListener("touchend", onTouchEnd);
    root.addEventListener("touchcancel", onTouchEnd);
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("touchstart", onTouchStart);
      root.removeEventListener("touchmove", onTouchMove);
      root.removeEventListener("touchend", onTouchEnd);
      root.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [zoomTo, doc]);

  // ---- keys: + − 0 zoom, PageUp / PageDown step pages ----

  const keysRef = useRef({ zoomTo, choosePreset, goTo, current, count });
  keysRef.current = { zoomTo, choosePreset, goTo, current, count };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const target = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
      if (target instanceof Element && (isTypingTarget(target) || target.closest('[role="dialog"],[role="alertdialog"]'))) return;
      const k = keysRef.current;
      if (e.key === "+" || e.key === "=") k.zoomTo(zoomStep(zoomRef.current, 1));
      else if (e.key === "-" || e.key === "_") k.zoomTo(zoomStep(zoomRef.current, -1));
      else if (e.key === "0") k.choosePreset("width");
      else if (e.key === "PageDown" && k.current < k.count) k.goTo(k.current + 1);
      else if (e.key === "PageUp" && k.current > 1) k.goTo(k.current - 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ⌘ = / ⌘ − / ⌘ 0 (Ctrl off a Mac) zoom the pages, not the browser's page: the zoom dock's steps, and back to Width.
  useEffect(
    () =>
      onContentZoom((a) => {
        const k = keysRef.current;
        if (a === "reset") k.choosePreset("width");
        else k.zoomTo(zoomStep(zoomRef.current, a === "in" ? 1 : -1));
      }),
    [],
  );

  // ---- threads on the pages ----

  // Every placed thread shows: open ones as they are, resolved ones faint (and still clickable).
  const placed = useMemo(() => threads.filter((t) => t.anchor?.page !== undefined && !t.lost), [threads]);
  /** The threads drawn on the pages: none while marks are hidden. */
  const visible = useMemo(() => (hidden ? [] : placed), [hidden, placed]);
  // A thread picked (in the list, by N): its marks show again.
  useEffect(() => {
    if (focusId) setHidden(false);
  }, [focusId]);

  /** A text thread's range on its page, when the page's text layer is drawn. */
  const textRange = useCallback(
    (anchor: Anchor): Range | null => {
      const layer = readyLayer(anchor.page!);
      if (!layer) return null;
      const lt = layerText(layer);
      const span = spanOnPage(lt.text, anchor);
      return span ? rangeFor(lt, span.start, span.end) : null;
    },
    [readyLayer],
  );

  // Highlights for text threads and the passage being commented on.
  useLayoutEffect(() => {
    const pending = textDraft?.writing ? textRange(textDraft.anchor) : null;
    paintHighlights(buildLayers(visible, (t) => (t.anchor!.rect ? null : textRange(t.anchor!)), focusId, pending));
  });
  useEffect(() => () => paintHighlights(emptyLayers()), []);

  // Where a text thread's pin goes: its passage's top, as a share of its page (a zoom doesn't change it).
  const [textTops, setTextTops] = useState<ReadonlyMap<string, number>>(new Map());
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    for (const t of placed) {
      if (t.anchor!.rect) continue;
      const page = pageEl(t.anchor!.page!);
      const first = textRange(t.anchor!)?.getClientRects()[0];
      if (!page || !first) continue;
      const box = page.getBoundingClientRect();
      next.set(t.id, (first.top - box.top) / box.height);
    }
    setTextTops((m) => (m.size === next.size && [...next].every(([k, v]) => Math.abs((m.get(k) ?? -1) - v) < 1e-4) ? m : next));
  }, [layers, placed, textRange, pageEl]);

  /** A thread's number on its pin: its place among the threads on pages, oldest first. */
  const pinNo = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of threads) if (t.anchor?.page !== undefined) m.set(t.id, m.size + 1);
    return m;
  }, [threads]);

  /** Pages with open threads: a dot on their thumbnails. */
  const dots = useMemo(() => new Set(placed.filter((t) => t.state !== "resolved").map((t) => t.anchor!.page!)), [placed]);

  const busy = marks !== null || textDraft?.writing === true;
  /** Whether something was under way before this key: read before the key's own handlers drop it. */
  const busyRef = useRef(busy);
  busyRef.current = busy;

  // Where a thread sits on screen, for the tab: it scrolls to a thread picked
  // in the list and puts the popover by it. This view never scrolls by itself.
  useEffect(() => {
    if (!locate) return;
    const find: Locate = (id) => {
      const t = placed.find((x) => x.id === id);
      const page = t ? pageEl(t.anchor!.page!) : null;
      if (!t || !page) return null;
      const box = page.getBoundingClientRect();
      const a = t.anchor!;
      if (a.rect) return { rects: [new DOMRect(box.left + a.rect.x * box.width, box.top + a.rect.y * box.height, a.rect.w * box.width, a.rect.h * box.height)], exact: true };
      const r = textRange(a);
      return r ? { rects: Array.from(r.getClientRects()), exact: true } : { rects: [box], exact: false };
    };
    locate.current = find;
    return () => {
      if (locate.current === find) locate.current = null;
    };
  });

  // Escape drops what you're commenting on.
  useEffect(() => {
    if (!marks && !textDraft?.writing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMarks(null);
      setTextDraft(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [marks, textDraft?.writing]);

  const undo = () =>
    setMarks((m) => {
      if (!m) return m;
      const state = undoStroke(m.state);
      return state.strokes.length === 0 ? null : { ...m, state };
    });
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const canUndoRef = useRef(false);
  canUndoRef.current = (marks?.state.strokes.length ?? 0) > 0;

  // The dock's keys (lib/toolKeys.ts): a tool's letter picks it, H hides the
  // marks, Cmd/Ctrl+Z undoes a mark under way; Escape with nothing under way
  // goes back to text. Read on the way down (capture), so the Escape that
  // drops a comment box doesn't also change the tool.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
      const dialog = target instanceof Element ? target.closest('[role="dialog"],[role="alertdialog"]') : null;
      if (dialog && rootRef.current && !dialog.contains(rootRef.current)) return;
      const a = toolKey(
        { key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, isComposing: e.isComposing, keyCode: e.keyCode, target },
        { tools: PDF_TOOLS, initial: "text", busy: busyRef.current, hide: true, canUndo: canUndoRef.current },
      );
      if (!a) return;
      if (e.key !== "Escape") e.preventDefault();
      if ("tool" in a) setTool(a.tool);
      else if ("hide" in a) setHidden((h) => !h);
      else if ("undo" in a) undoRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // A collapsed selection drops the Comment button (not the box you're writing in).
  useEffect(() => {
    const onChange = () => {
      const s = window.getSelection();
      if ((!s || s.isCollapsed) && textDraft && !textDraft.writing) setTextDraft(null);
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, [textDraft]);

  /** The selection on a page as an anchor, clipped to the page it starts on. */
  const readSelection = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const startEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    const layer = startEl?.closest<HTMLElement>(".textLayer");
    const page = layer?.closest<HTMLElement>("[data-page]");
    if (!layer || !page || !layer.dataset.ready || !rootRef.current?.contains(page)) return;
    const lt = layerText(layer);
    const start = offsetOf(lt, range.startContainer, range.startOffset);
    const end = layer.contains(range.endContainer) ? offsetOf(lt, range.endContainer, range.endOffset) : lt.text.length;
    let s = start;
    let e = end;
    while (s < e && /\s/.test(lt.text[s]!)) s++;
    while (e > s && /\s/.test(lt.text[e - 1]!)) e--;
    if (s >= e) return;
    const quote = lt.text.slice(s, e).replace(/\s+/g, " ");
    const hint: PageHint = { v: "page", start: s, end: e };
    const n = Number(page.dataset.page);
    const box = page.getBoundingClientRect();
    const rects = range.getClientRects();
    const last = rects[rects.length - 1] ?? range.getBoundingClientRect();
    setMarks(null);
    setTextDraft({
      page: n,
      anchor: { quote, startLine: 0, endLine: 0, page: n, hint },
      writing: false,
      fx: Math.max(0, Math.min(last.right - box.left - 40, box.width - 330)) / box.width,
      fy: (last.bottom - box.top + 8) / box.height,
    });
  }, []);

  /** The thread under a point on a page: the smallest marked area around it, else a highlighted passage. */
  const threadAt = useCallback(
    (n: number, fx: number, fy: number, clientX: number, clientY: number): string | null => {
      let best: string | null = null;
      let bestArea = Infinity;
      for (const t of visible) {
        const a = t.anchor!;
        if (a.page !== n || !a.rect || !containsPoint(a.rect, fx, fy)) continue;
        if (a.rect.w * a.rect.h < bestArea) {
          best = t.id;
          bestArea = a.rect.w * a.rect.h;
        }
      }
      if (best) return best;
      for (const t of visible) {
        const a = t.anchor!;
        if (a.page !== n || a.rect) continue;
        const r = textRange(a);
        if (r && Array.from(r.getClientRects()).some((b) => clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom)) return t.id;
      }
      return null;
    },
    [visible, textRange],
  );

  // ---- drawing marks ----

  const drawing = useRef<{ page: number; w: number; stroke: Stroke; moved: boolean; clientX: number; clientY: number } | null>(null);
  /** The click that ends a drawn mark isn't a click on the page. */
  const drew = useRef(false);

  const pointOn = (e: { clientX: number; clientY: number; pressure?: number }, el: HTMLElement, w: number): Point => {
    const box = el.getBoundingClientRect();
    return { x: (e.clientX - box.left) / w, y: (e.clientY - box.top) / w, pressure: e.pressure || 0.5 };
  };

  // ---- moving marks: the ones you're drawing, and your draft comments' ----

  /** A mark being dragged: whose (null: the comment you're writing), which stroke, from where. */
  const grab = useRef<{ page: number; w: number; threadId: string | null; strokeId: string; base: Stroke[]; from: Point; clientX: number; clientY: number; moved: boolean } | null>(null);
  /** A draft comment's marks while you drag one of them. */
  const [threadMove, setThreadMove] = useState<{ id: string; marks: Stroke[] } | null>(null);

  /** The marks you can move on a page: the ones you're drawing, then your draft-only region comments'. */
  const movable = (n: number): { threadId: string | null; strokes: Stroke[] }[] => {
    const out: { threadId: string | null; strokes: Stroke[] }[] = [];
    if (marks?.page === n) out.push({ threadId: null, strokes: marks.state.strokes });
    for (const t of visible) {
      const a = t.anchor!;
      if (a.page === n && a.rect && isMarksHint(a.hint) && t.messages.every((m) => m.status === "draft")) out.push({ threadId: t.id, strokes: a.hint.marks });
    }
    return out;
  };
  const markAt = (n: number, p: Point, w: number) => {
    for (const m of movable(n)) {
      const s = strokeAt(m.strokes, p, GRAB_PX / w);
      if (s) return { threadId: m.threadId, stroke: s, strokes: m.strokes };
    }
    return null;
  };

  /** The marked area for these marks on page `n`: its anchor (box, text inside) and a picture with the marks. */
  const areaOf = (n: number, strokes: Stroke[]): { anchor: Anchor; picture?: string } | null => {
    const page = pages?.[n - 1];
    const el = pageEl(n);
    const bounds = marksBounds(strokes);
    if (!page || !el || !bounds) return null;
    const rect = boundsToRect(bounds, page.h / page.w);
    if (!rect) return null;
    const layer = el.querySelector<HTMLElement>(".textLayer");
    const quote = layer ? textInRect(layer, rect) : "";
    const canvas = el.querySelector<HTMLCanvasElement>("canvas[data-render]");
    const picture = canvas && canvas.width > 0 ? makePicture(canvas, canvas.width, canvas.height, rect, page.w, page.h, strokes) : undefined;
    return { anchor: { quote, startLine: 0, endLine: 0, page: n, rect, hint: { v: "marks", marks: compactMarks(strokes) } satisfies MarksHint }, picture };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>, page: PageBox) => {
    if (e.button !== 0 || (e.target as Element).closest("[data-popover],[data-pin]")) return;
    drew.current = false;
    const at = pointOn(e, e.currentTarget, page.w);
    const hit = markAt(page.n, at, page.w);
    if (hit) {
      // Pressed on a mark: drag it.
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      e.currentTarget.setPointerCapture(e.pointerId);
      grab.current = { page: page.n, w: page.w, threadId: hit.threadId, strokeId: hit.stroke.id, base: hit.strokes, from: at, clientX: e.clientX, clientY: e.clientY, moved: false };
      return;
    }
    if (tool === "text") {
      rootRef.current?.querySelectorAll(".textLayer").forEach((l) => l.classList.add("selecting"));
      return;
    }
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    setTextDraft(null);
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = {
      page: page.n,
      w: page.w,
      moved: false,
      clientX: e.clientX,
      clientY: e.clientY,
      stroke: { id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, tool, points: [at], color, size: STROKE_PX / page.w },
    };
    // Marks belong to one page: drawing on another starts over.
    setMarks((m) => (m && m.page === page.n ? { ...m, state: { ...m.state, currentStroke: drawing.current!.stroke } } : { page: page.n, state: { ...EMPTY_MARKS, currentStroke: drawing.current!.stroke } }));
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>, page: PageBox) => {
    const g = grab.current;
    if (g) {
      if (!g.moved && Math.hypot(e.clientX - g.clientX, e.clientY - g.clientY) < 3) return;
      g.moved = true;
      const p = pointOn(e, e.currentTarget, g.w);
      const moved = g.base.map((s) => (s.id === g.strokeId ? shiftStroke(s, p.x - g.from.x, p.y - g.from.y) : s));
      if (g.threadId === null) setMarks((m) => (m ? { ...m, state: { ...m.state, strokes: moved } } : m));
      else setThreadMove({ id: g.threadId, marks: moved });
      return;
    }
    const d = drawing.current;
    if (!d) {
      // Over a mark you can move: a move cursor.
      if (e.pointerType === "mouse") e.currentTarget.classList.toggle("roast-grab", markAt(page.n, pointOn(e, e.currentTarget, page.w), page.w) !== null);
      return;
    }
    if (!d.moved && Math.hypot(e.clientX - d.clientX, e.clientY - d.clientY) < 4) return;
    d.moved = true;
    const p = pointOn(e, e.currentTarget, d.w);
    d.stroke = { ...d.stroke, points: d.stroke.tool === "pen" ? [...d.stroke.points, p] : [d.stroke.points[0]!, p] };
    const stroke = d.stroke;
    setMarks((m) => (m ? { ...m, state: { ...m.state, currentStroke: stroke } } : m));
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>, page: PageBox) => {
    const g = grab.current;
    if (g) {
      grab.current = null;
      drew.current = true;
      if (!g.moved) {
        // A click on a mark: a draft comment's opens its thread.
        if (g.threadId) onFocus(g.threadId, { x: e.clientX, y: e.clientY });
        return;
      }
      const p = pointOn(e, e.currentTarget, g.w);
      const [dx, dy] = [p.x - g.from.x, p.y - g.from.y];
      if (g.threadId === null) {
        setMarks((m) => (m ? { ...m, state: moveStroke({ ...m.state, strokes: g.base }, g.strokeId, dx, dy) } : m));
        return;
      }
      const area = areaOf(g.page, g.base.map((s) => (s.id === g.strokeId ? shiftStroke(s, dx, dy) : s)));
      if (area) onMoveMarks?.(g.threadId, area.anchor, area.picture);
      setThreadMove(null);
      return;
    }
    const d = drawing.current;
    if (!d) return;
    drawing.current = null;
    if (!d.moved || d.stroke.points.length < 2) {
      // A click, not a mark: focus the thread under it, if any.
      setMarks((m) => (m && m.state.strokes.length > 0 ? { ...m, state: { ...m.state, currentStroke: null } } : null));
      const box = e.currentTarget.getBoundingClientRect();
      const id = threadAt(page.n, (e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height, e.clientX, e.clientY);
      if (id) onFocus(id, { x: e.clientX, y: e.clientY });
      return;
    }
    const stroke = d.stroke;
    drew.current = true;
    setMarks((m) => (m ? { ...m, state: recordStroke(m.state, stroke) } : m));
  };

  const onPageClick = (e: ReactMouseEvent<HTMLDivElement>, page: PageBox) => {
    const afterMark = drew.current;
    drew.current = false;
    if (afterMark || tool !== "text" || (e.target as Element).closest("[data-popover],[data-pin]")) return;
    const s = window.getSelection();
    if (s && !s.isCollapsed) return;
    const box = e.currentTarget.getBoundingClientRect();
    const id = threadAt(page.n, (e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height, e.clientX, e.clientY);
    if (id) onFocus(id, { x: e.clientX, y: e.clientY });
  };

  useEffect(() => {
    const up = () => rootRef.current?.querySelectorAll(".textLayer.selecting").forEach((l) => l.classList.remove("selecting"));
    document.addEventListener("pointerup", up);
    return () => document.removeEventListener("pointerup", up);
  }, []);

  /** The selection's Comment button: the box for the comment. */
  const writeText = () => {
    if (!textDraft) return;
    setTextDraft({ ...textDraft, writing: true });
    window.getSelection()?.removeAllRanges();
  };

  /** Cut: the tab cuts the passage now and puts its note box where this popover was. */
  const cutText = () => quickText(onCut);
  /** 👍: as Cut, a 👍 made now and its note box where this popover was. */
  const thumbsUpPassage = () => quickText(onThumbsUp);
  const quickText = (make: PdfViewProps["onCut"]) => {
    const page = textDraft ? pageEl(textDraft.page) : null;
    if (!textDraft || !page || !make) return;
    const box = page.getBoundingClientRect();
    make(textDraft.anchor, toStage(box.left + textDraft.fx * box.width, box.top + textDraft.fy * box.height));
    setTextDraft(null);
    window.getSelection()?.removeAllRanges();
  };

  /** Sends the marked area: its box, the text inside it, and a picture with the marks. */
  const sendMarks = (text: string) => {
    if (!marks) return;
    const area = areaOf(marks.page, marks.state.strokes);
    if (!area) return;
    onCreate(area.anchor, text, area.picture);
    setMarks(null);
  };

  /** Each page's marked-area threads (a draft's marks where you're dragging them), kept from render to render so a page redraws its marks only when they change. */
  const areasByPage = useMemo(() => {
    const m = new Map<number, Thread[]>();
    for (const t of visible) {
      const a = t.anchor!;
      if (!a.rect) continue;
      let shown = t;
      if (t.id === threadMove?.id) {
        const size = doc?.sizes[a.page! - 1];
        const b = marksBounds(threadMove.marks);
        const rect = b && size ? boundsToRect(b, size.h / size.w) : null;
        shown = { ...t, anchor: { ...a, ...(rect ? { rect } : {}), hint: { v: "marks", marks: threadMove.marks } satisfies MarksHint } };
      }
      m.set(a.page!, [...(m.get(a.page!) ?? []), shown]);
    }
    return m;
  }, [visible, threadMove, doc]);
  const NONE: Thread[] = useMemo(() => [], []);

  /** The part of page `n` on the stage clear of the docks, in the page's pixels (where a comment box may go). */
  const roomOnPage = (n: number): { top: number; bottom: number } | null => {
    const s = stageEl();
    const el = pageEl(n);
    if (!s || !el) return null;
    const b = s.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return { top: b.top + 8 - r.top, bottom: b.top + s.clientHeight - dockRoom() - 8 - r.top };
  };

  /** A page's margin pins: each thread at its anchor's top, stacked so none overlap. */
  const pagePins = (page: PageBox) => {
    const on = visible.filter((t) => t.anchor!.page === page.n);
    const shown = on
      .map((t) => ({ t, fy: t.anchor!.rect ? t.anchor!.rect.y : textTops.get(t.id) }))
      .filter((p): p is { t: Thread; fy: number } => p.fy !== undefined)
      .sort((a, b) => a.fy - b.fy);
    const tops = stackPins(shown.map((p) => Math.max(0, p.fy * page.h - 4)), PIN_PX);
    return shown.map((p, i) => ({ t: p.t, top: tops[i]! }));
  };

  if (error) {
    return (
      <div className="flex flex-col items-center gap-3 py-20 text-center" role="alert">
        <span className="flex size-10 items-center justify-center rounded-full bg-muted text-destructive">
          <FileText className="size-4.5" />
        </span>
        <p className="max-w-[48ch] text-sm text-destructive">{error}</p>
        {/* No tools without pages; Threads and Submit stay in reach. */}
        <HudSlot at="bottom-center">
          <ToolDock label="Review" />
        </HudSlot>
      </div>
    );
  }

  /** Stops a press in a popover or on a pin from reaching the page under it (drawing, selecting, focusing). */
  const keep = { onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(), onMouseUp: (e: { stopPropagation(): void }) => e.stopPropagation(), onClick: (e: { stopPropagation(): void }) => e.stopPropagation() };

  const step = (
    <PageStep current={current} count={count} onGo={goTo} compact={phone} />
  );

  return (
    <div
      ref={rootRef}
      data-pdf-view
      data-zoom={zoom.toFixed(4)}
      // The backdrop runs under the pinned Threads panel too; the pages keep clear of it.
      className="w-max min-w-full bg-pdf-backdrop lg:-mr-[var(--threads-inset)] lg:min-w-[calc(100%+var(--threads-inset))] lg:pr-[var(--threads-inset)]"
      style={{ minHeight: "var(--stage-h, 100dvh)", touchAction: "pan-x pan-y" }}
    >
      <HudSlot at="bottom-center">
        <Toolbar
          tools={PDF_TOOLS}
          tool={tool}
          color={color}
          canUndo={(marks?.state.strokes.length ?? 0) > 0}
          hidden={hidden}
          onToolChange={setTool}
          onColorChange={setColor}
          onUndo={undo}
          onHide={() => setHidden((h) => !h)}
          hint="Select text to comment (T), or pick a tool (R, A, O, P) to mark an area"
        >
          {!phone && count > 0 && step}
        </Toolbar>
      </HudSlot>
      {doc && (
        <>
          <HudSlot at="bottom-right">
            <ZoomDock
              zoom={zoom}
              onZoomIn={() => zoomTo(zoomStep(zoom, 1))}
              onZoomOut={() => zoomTo(zoomStep(zoom, -1))}
              canZoomIn={zoom < ZOOM_MAX - 1e-3}
              canZoomOut={zoom > ZOOM_MIN + 1e-3}
              presets={PRESETS}
              preset={preset}
              onPreset={(id) => choosePreset(id as PdfPreset)}
            />
          </HudSlot>
          <HudSlot at="top-left">
            <FloatingPanel title="Pages" open={showThumbs} onOpenChange={setThumbsOpen} gutter className="w-[112px]">
              <PdfThumbs
                pdf={doc.pdf}
                sizes={doc.sizes}
                current={current}
                dots={dots}
                onJump={(n) => {
                  goTo(n);
                  if (phone) setThumbsOpen(false);
                }}
              />
            </FloatingPanel>
          </HudSlot>
          {phone && count > 0 && (
            <HudSlot at="top-right">
              <HudPill data-page-pill>{step}</HudPill>
            </HudSlot>
          )}
        </>
      )}
      {!doc || !pages || !room ? (
        <div role="status" className="flex justify-center px-4 pt-6">
          <span className="sr-only">Loading…</span>
          <Skeleton className="aspect-[612/792] w-full max-w-[640px] rounded-sm" />
        </div>
      ) : (
        <div className="flex flex-col items-center" style={{ gap: GAP_PX, padding: `${TOP_PX}px ${room.side}px ${BOTTOM_PX}px` }}>
          {pages.map((page) => {
            const outside = (Math.max(room.w, page.w + 2 * room.side) - page.w) / 2 >= PIN_MARGIN_PX;
            return (
              <PdfPage
                key={`${doc.key}:${page.n}`}
                page={page}
                scale={scale}
                pdf={doc.pdf}
                tool={tool}
                threads={areasByPage.get(page.n) ?? NONE}
                focusId={focusId}
                pending={marks?.page === page.n ? marks.state : null}
                onLayer={bumpLayers}
                onPointerDown={(e) => onPointerDown(e, page)}
                onPointerMove={(e) => onPointerMove(e, page)}
                onPointerUp={(e) => onPointerUp(e, page)}
                onMouseUp={() => tool === "text" && requestAnimationFrame(readSelection)}
                onClick={(e) => onPageClick(e, page)}
              >
                {pagePins(page).map(({ t, top }) => {
                  const no = pinNo.get(t.id) ?? 0;
                  const resolved = t.state === "resolved";
                  return (
                    <button
                      key={t.id}
                      type="button"
                      data-pin={t.id}
                      data-state={t.state}
                      aria-label={`Thread ${no}${resolved ? ", resolved" : ""}`}
                      className={cn(
                        "absolute z-[6] flex size-6 items-center justify-center rounded-full bg-highlight text-[12px] font-bold text-highlight-foreground tabular-nums shadow-[0_1px_3px_rgb(0_0_0/0.2)] outline-none transition-[opacity,box-shadow] hover:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring/45",
                        resolved && t.id !== focusId && "opacity-45",
                        t.id === focusId && "ring-2 ring-highlight ring-offset-2 ring-offset-pdf-backdrop",
                      )}
                      style={{ top, ...(outside ? { left: page.w + 12 } : { right: 6 }) }}
                      {...keep}
                      onClick={(e) => {
                        e.stopPropagation();
                        const r = e.currentTarget.getBoundingClientRect();
                        onFocus(t.id, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
                      }}
                    >
                      {no}
                    </button>
                  );
                })}
                {marksPop.value?.page === page.n && (
                  <MarksPopover page={page} state={marksPop.value.state} open={marksPop.open} offline={offline} onSend={sendMarks} onCancel={() => setMarks(null)} keep={keep} room={roomOnPage(page.n)} />
                )}
                {textPop.value?.page === page.n && (
                  <AnchoredPopover
                    data-popover
                    open={textPop.open}
                    at={{ top: textPop.value.fy * page.h, left: textPop.value.fx * page.w }}
                    className={textPop.value.writing ? "w-80 max-w-[calc(100vw-16px)] p-3" : "p-1"}
                    {...keep}
                  >
                    {textPop.value.writing ? (
                      <NewThreadForm
                        quote={textPop.value.anchor.quote}
                        offline={offline}
                        onThumbsUp={onThumbsUp && canThumbsUp(textPop.value.anchor) ? thumbsUpPassage : undefined}
                        onCut={onCut && canCut(textPop.value.anchor) ? cutText : undefined}
                        onSend={(text) => {
                          if (!textDraft) return;
                          onCreate(textDraft.anchor, text);
                          setTextDraft(null);
                        }}
                        onCancel={() => setTextDraft(null)}
                      />
                    ) : (
                      <SelectionButtons
                        onComment={writeText}
                        onThumbsUp={onThumbsUp && canThumbsUp(textPop.value.anchor) ? thumbsUpPassage : undefined}
                        onCut={onCut && canCut(textPop.value.anchor) ? cutText : undefined}
                      />
                    )}
                  </AnchoredPopover>
                )}
              </PdfPage>
            );
          })}
        </div>
      )}
      <span hidden data-layers={layers} />
    </div>
  );
}

/** The page step: ↑, "3 / 12" (click it to type a page), ↓. Compact (a phone's pill): the light HUD's buttons. */
function PageStep({ current, count, onGo, compact }: { current: number; count: number; onGo: (n: number) => void; compact: boolean }) {
  // A dock short of room (lib/dockFit.ts) keeps only "3 / 12": PgUp / PgDn and the thumbnails still step.
  const arrows = !useDockFit().compact || compact;
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (typing) inputRef.current?.select();
  }, [typing]);
  const go = () => {
    const n = parsePage(text, count);
    setTyping(false);
    if (n !== null) onGo(n);
  };
  const button = compact ? hudButton : dockItem;
  const arrow = (dir: 1 | -1) =>
    compact ? (
      <button type="button" aria-label={dir < 0 ? "Previous page" : "Next page"} className={hudButton} disabled={dir < 0 ? current <= 1 : current >= count} onClick={() => onGo(current + dir)}>
        {dir < 0 ? <ChevronUp /> : <ChevronDown />}
      </button>
    ) : (
      <DockButton label={dir < 0 ? "Previous page" : "Next page"} keys={dir < 0 ? "PgUp" : "PgDn"} disabled={dir < 0 ? current <= 1 : current >= count} onClick={() => onGo(current + dir)}>
        {dir < 0 ? <ChevronUp /> : <ChevronDown />}
      </DockButton>
    );
  return (
    <span className="flex items-center gap-0.5" data-page-step>
      {arrows && arrow(-1)}
      {typing ? (
        <span className={cn("inline-flex h-9 items-center gap-1 px-1 text-[13px] tabular-nums", compact ? "h-8 text-foreground" : "text-dock-foreground")}>
          <input
            ref={inputRef}
            aria-label="Go to page"
            inputMode="numeric"
            value={text}
            onChange={(e) => setText(e.target.value.replace(/[^\d]/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                go();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setTyping(false);
              }
            }}
            onBlur={() => setTyping(false)}
            className={cn("h-7 w-10 rounded-md border px-1 text-center outline-none", compact ? "border-input bg-background" : "border-dock-field-ring bg-dock-field text-dock-on-foreground focus:border-dock-field-ring-focus")}
          />
          <span aria-hidden="true">/ {count}</span>
        </span>
      ) : (
        <button
          type="button"
          aria-label={`Page ${current} of ${count}: type a page`}
          data-page-number
          className={cn(button, "min-w-14 px-2 tabular-nums")}
          onClick={() => {
            setText(String(current));
            setTyping(true);
          }}
        >
          {current} / {count}
        </button>
      )}
      {arrows && arrow(1)}
    </span>
  );
}

type KeepHandlers = Record<"onPointerDown" | "onMouseUp" | "onClick", (e: { stopPropagation(): void }) => void>;

/** About how tall the comment box is. */
const BOX_PX = 190;

/**
 * The comment box under the marks, or above them when under would run into
 * the tool dock (`room`: the page's pixels on the stage, clear of the dock).
 */
function MarksPopover({ page, state, open, offline, onSend, onCancel, keep, room }: { page: PageBox; state: MarksState; open: boolean; offline: boolean; onSend: (text: string) => void; onCancel: () => void; keep: KeepHandlers; room: { top: number; bottom: number } | null }) {
  const b = marksBounds(state.strokes);
  if (!b) return null;
  const x = Math.max(0, Math.min(b.x0 * page.w, page.w - 330));
  let y = Math.min(b.y1 * page.w, page.h) + 10;
  const top = Math.max(0, b.y0 * page.w) - 10;
  const above = !!room && y + BOX_PX > room.bottom && top - BOX_PX >= room.top;
  if (above) y = top;
  return (
    <AnchoredPopover data-popover open={open} at={{ top: y, left: x }} above={above} className="w-80 max-w-[calc(100vw-16px)] p-3" {...keep}>
      <div className="mb-2.5 border-l-2 border-highlight pl-2 text-[12.5px] leading-snug text-soft-foreground">Marked area — keep drawing to add marks</div>
      <CommentBox mode="comment" autoFocus offline={offline} onSend={onSend} onCancel={onCancel} />
    </AnchoredPopover>
  );
}
