// PDF pages and images: render them, select text, draw marks, show threads.
// Marking (boxes, arrows, circles, pen) reuses Plannotator's ImageAnnotator
// pieces in ./marks; the stroke handling here (pointer capture, a stroke from
// down to up) and the picture (the image, then its marks scaled to its own
// pixels) are adapted from Plannotator's
// packages/ui/components/ImageAnnotator/Canvas.tsx and index.tsx.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// The rest is written for roast; pdf.js loads on demand (lib/pdf.ts).
//
// A PDF page stacks: the rendered canvas, pdf.js's text layer (selection),
// the marks canvas (saved and pending marks), region outlines, and the
// comment popover. Images are one page with no text layer. A figure in a
// markdown review (FigureLightbox.tsx) is an image page too, handed in ready.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ImageOff } from "lucide-react";
import type { StateResponse } from "../../../src/shared/api.ts";
import type { Anchor, Rect, Thread } from "../../../src/shared/types.ts";
import { buildLayers, canCut, emptyLayers } from "../lib/cut.ts";
import { paintHighlights } from "../lib/dom.ts";
import { spanOnPage, type PageHint } from "../lib/pages.ts";
import type { LoadedPdf } from "../lib/pdf.ts";
import { boundsToRect, containsPoint, fitScale, padRect, rectToPixels } from "../lib/rect.ts";
import { layerText, offsetOf, rangeFor, textInRect } from "../lib/textLayer.ts";
import { useLinger } from "../lib/linger.ts";
import { toStage } from "../lib/stage.ts";
import { CommentBox } from "./CommentBox.tsx";
import { HudSlot } from "./hud/index.ts";
import { NewThreadForm, SelectionButtons } from "./NewThread.tsx";
import { AnchoredPopover } from "./ui/popover.tsx";
import { Skeleton } from "./ui/skeleton.tsx";
import { EMPTY_MARKS, moveStroke, recordStroke, shiftStroke, undoStroke, type MarksState } from "./marks/history.ts";
import { strokeAt } from "./marks/hit.ts";
import { marksBounds, renderStroke } from "./marks/render.ts";
import { toolForKey } from "./marks/keys.ts";
import { Toolbar } from "./marks/Toolbar.tsx";
import { COLORS, STROKE_PX, type PageTool, type Point, type Stroke } from "./marks/types.ts";

/** Where a thread sits on screen: its boxes in viewport pixels; `exact` false when it's only its page (text not laid out yet). */
export interface Located {
  rects: DOMRect[];
  exact: boolean;
}
export type Locate = (id: string) => Located | null;

export interface PagedViewProps {
  loaded: StateResponse;
  threads: Thread[];
  focusId: string | null;
  /** A click on a thread's highlight or marked area, with where it landed. */
  onFocus: (id: string | null, at?: { x: number; y: number }) => void;
  /** Set to this view's thread locator, for the tab to scroll to a thread and put its popover by it. */
  locate?: MutableRefObject<Locate | null>;
  /** Starts a thread; `picture` for a marked area. */
  onCreate: (anchor: Anchor, text: string, picture?: string) => void;
  /** PDF text: cut the passage now; `at` (page pixels) is where its note box goes. Unset: no Cut button. */
  onCut?: (anchor: Anchor, at: { top: number; left: number }) => void;
  /** You moved a mark of your draft region comment: its new anchor and picture. */
  onMoveMarks?: (threadId: string, anchor: Anchor, picture?: string) => void;
  offline: boolean;
  /**
   * A figure from a markdown review, drawn as one image page in place of the
   * reviewed file. Its threads come in as page-1 region threads.
   */
  figure?: FigureImage;
  /** The tallest a page may be (a figure fits the screen). */
  fitHeight?: number;
  /** Whether a mark or a comment is under way: Escape drops that first. */
  onBusy?: (busy: boolean) => void;
}

/** A figure, loaded and ready to draw: its picture at `w` x `h` pixels. */
export interface FigureImage {
  /** Tells figures apart (a new one starts afresh). */
  key: string;
  url: string;
  img: HTMLImageElement;
  w: number;
  h: number;
  /** Behind the figure and its picture (a diagram's page colour). White when unset. */
  background?: string;
}

/** How near a mark's line (CSS pixels) a press grabs it. */
const GRAB_PX = 7;

/** What roast keeps in a marked area's `hint`: the marks, in page widths, so the tab can draw them again. */
interface MarksHint {
  v: "marks";
  marks: Stroke[];
}

function isMarksHint(x: unknown): x is MarksHint {
  return typeof x === "object" && x !== null && (x as MarksHint).v === "marks" && Array.isArray((x as MarksHint).marks);
}

/** The marks, rounded and thinned so the hint stays small. */
function compactMarks(strokes: Stroke[]): Stroke[] {
  const q = (n: number) => Math.round(n * 1e4) / 1e4;
  return strokes.map((s) => {
    const step = Math.max(1, Math.ceil(s.points.length / 120));
    const pts = s.points.filter((_, i) => i % step === 0 || i === s.points.length - 1);
    return { ...s, size: q(s.size), points: pts.map((p) => ({ x: q(p.x), y: q(p.y), ...(p.pressure !== undefined ? { pressure: q(p.pressure) } : {}) })) };
  });
}

const PICTURE_MAX_SIDE = 2000;
const PICTURE_MAX_BYTES = 2 * 1024 * 1024;
/** Context around a marked area in its picture, in CSS pixels on the page. */
const PICTURE_PAD_PX = 12;

type Source =
  | { kind: "pdf"; session: string; pdf: LoadedPdf; sizes: { w: number; h: number }[] }
  | { kind: "image"; session: string; url: string; img: HTMLImageElement; sizes: { w: number; h: number }[] };

interface PageBox {
  n: number;
  w: number;
  h: number;
}

/** A PNG data URL of the marked area with its marks, within 2 MB. Undefined when the browser won't draw one (a cross-origin image). */
function makePicture(src: CanvasImageSource, srcW: number, srcH: number, rect: Rect, pageW: number, pageH: number, strokes: Stroke[], background = "#ffffff"): string | undefined {
  try {
    return drawPicture(src, srcW, srcH, rect, pageW, pageH, strokes, background);
  } catch {
    return undefined; // a tainted canvas
  }
}

function drawPicture(src: CanvasImageSource, srcW: number, srcH: number, rect: Rect, pageW: number, pageH: number, strokes: Stroke[], background: string): string | undefined {
  const padded = padRect(rect, PICTURE_PAD_PX / pageW, PICTURE_PAD_PX / pageH);
  const { sx, sy, sw, sh } = rectToPixels(padded, srcW, srcH);
  for (let k = fitScale(sw, sh, PICTURE_MAX_SIDE); k > 0.02; k *= 0.7) {
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(sw * k));
    out.height = Math.max(1, Math.round(sh * k));
    const ctx = out.getContext("2d");
    if (!ctx) return undefined;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.scale(out.width / sw, out.height / sh);
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
    ctx.translate(-sx, -sy);
    for (const s of strokes) renderStroke(ctx, s, srcW);
    const url = out.toDataURL("image/png");
    if (((url.length - 22) * 3) / 4 <= PICTURE_MAX_BYTES) return url;
  }
  return undefined;
}

interface TextDraft {
  page: number;
  anchor: Anchor;
  writing: boolean;
  /** Where the popover goes, in the page's CSS pixels. */
  x: number;
  y: number;
}

export function PagedView({ loaded, threads, focusId, onFocus, locate, onCreate, onCut, onMoveMarks, offline, figure, fitHeight, onBusy }: PagedViewProps) {
  const isPdf = !figure && loaded.kind === "pdf";
  const rootRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [fileSource, setSource] = useState<Source | null>(null);
  const figureSource = useMemo<Source | null>(
    () => (figure ? { kind: "image", session: figure.key, url: figure.url, img: figure.img, sizes: [{ w: figure.w, h: figure.h }] } : null),
    [figure],
  );
  const source = figureSource ?? fileSource;
  const isFigure = !!figure;
  const [error, setError] = useState<string | null>(null);
  // The mode: a PDF starts on text selection, an image or a figure on the box.
  // It stays until you pick another tool (a click or its key), comment after comment.
  const [tool, setTool] = useState<PageTool>(isPdf ? "text" : "box");
  const [color, setColor] = useState<string>(COLORS[0]);
  const [marks, setMarks] = useState<{ page: number; state: MarksState } | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  // The popovers keep their last content while they animate out.
  const textPop = useLinger(textDraft);
  const marksPop = useLinger(marks && marks.state.strokes.length > 0 ? marks : null);
  /** Goes up whenever a page's text layer is drawn or dropped, so highlights repaint. */
  const [layers, setLayers] = useState(0);
  const bumpLayers = useCallback(() => setLayers((n) => n + 1), []);

  useEffect(() => setTool(isPdf ? "text" : "box"), [isPdf]);

  // The column's width: pages fit it.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => setWidth(Math.floor(el.clientWidth));
    measure();
    let timer = 0;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, 150);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(timer);
    };
  }, []);

  // The file, again for every session: a new `roast` may bring a new version.
  useEffect(() => {
    if (isFigure) return;
    let alive = true;
    setError(null);
    const session = loaded.session;
    const load = async (): Promise<Source> => {
      if (loaded.kind === "pdf") {
        const { loadPdf } = await import("../lib/pdf.ts");
        const pdf = await loadPdf(session);
        const sizes = await Promise.all(
          Array.from({ length: pdf.doc.numPages }, async (_, i) => {
            const vp = (await pdf.doc.getPage(i + 1)).getViewport({ scale: 1 });
            return { w: vp.width, h: vp.height };
          }),
        );
        return { kind: "pdf", session, pdf, sizes };
      }
      const res = await fetch(`/api/file?session=${encodeURIComponent(session)}`, { cache: "no-store" });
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
      return { kind: "image", session, url, img, sizes: [{ w: img.naturalWidth, h: img.naturalHeight }] };
    };
    load().then(
      (s) => {
        if (alive) setSource(s);
        else if (s.kind === "image") URL.revokeObjectURL(s.url);
      },
      (err: unknown) => alive && setError((err as Error).message || "couldn't load the file"),
    );
    return () => {
      alive = false;
    };
  }, [loaded.kind, loaded.session, isFigure]);

  useEffect(() => () => {
    if (fileSource?.kind === "image") URL.revokeObjectURL(fileSource.url);
  }, [fileSource]);

  const layout = useMemo(() => {
    if (!source || width <= 0) return null;
    const widest = Math.max(...source.sizes.map((s) => s.w));
    const tallest = Math.max(...source.sizes.map((s) => s.h));
    // A figure is enlarged to fit the screen (up to 3x its pixels); a file's pages fit the column.
    const scale = Math.min(width / widest, fitHeight ? fitHeight / tallest : Infinity, isFigure ? 3 : 2);
    const pages: PageBox[] = source.sizes.map((s, i) => ({ n: i + 1, w: s.w * scale, h: s.h * scale }));
    return { scale, pages };
  }, [source, width, fitHeight, isFigure]);

  const pageEl = useCallback((n: number) => rootRef.current?.querySelector<HTMLElement>(`[data-page="${n}"]`) ?? null, []);
  const readyLayer = useCallback((n: number) => {
    const layer = pageEl(n)?.querySelector<HTMLElement>(".textLayer");
    return layer?.dataset.ready ? layer : null;
  }, [pageEl]);

  // Every placed thread shows: open ones as they are, resolved ones faint (and still clickable).
  const placed = useMemo(() => threads.filter((t) => t.anchor?.page !== undefined && !t.lost), [threads]);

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

  // Highlights for text threads and the passage being commented on. A figure
  // has no text: the doc's highlights under it stay.
  useLayoutEffect(() => {
    if (isFigure) return;
    const pending = textDraft?.writing ? textRange(textDraft.anchor) : null;
    paintHighlights(buildLayers(placed, (t) => (t.anchor!.rect ? null : textRange(t.anchor!)), focusId, pending));
  });
  useEffect(() => () => {
    if (!isFigure) paintHighlights(emptyLayers());
  }, [isFigure]);

  const busy = marks !== null || textDraft?.writing === true;
  useEffect(() => onBusy?.(busy), [busy, onBusy]);
  /** Whether something was under way before this key: read before the key's own handlers drop it. */
  const busyRef = useRef(busy);
  busyRef.current = busy;

  // Where a thread sits on screen, for the tab: it scrolls to a thread picked
  // in the list and puts the popover by it. This view never scrolls the page.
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

  // A tool's key picks it: V text (PDFs), B box, A arrow, C circle, P pen; Escape
  // with nothing under way goes back to text. Read on the way down (capture), so
  // the Escape that drops a comment box doesn't also change the tool. Keys in a
  // dialog this view isn't in (the threads drawer, a confirm) are left alone.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
      const dialog = target instanceof Element ? target.closest('[role="dialog"],[role="alertdialog"]') : null;
      if (dialog && rootRef.current && !dialog.contains(rootRef.current)) return;
      const next = toolForKey({ key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, isComposing: e.isComposing, keyCode: e.keyCode, target }, { withText: isPdf, busy: busyRef.current });
      if (!next) return;
      if (e.key !== "Escape") e.preventDefault();
      setTool(next);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isPdf]);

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
      x: Math.max(0, Math.min(last.right - box.left - 40, box.width - 330)),
      y: last.bottom - box.top + 8,
    });
  }, []);

  /** The thread under a point on a page: the smallest marked area around it, else a highlighted passage. */
  const threadAt = useCallback(
    (n: number, fx: number, fy: number, clientX: number, clientY: number): string | null => {
      let best: string | null = null;
      let bestArea = Infinity;
      for (const t of placed) {
        const a = t.anchor!;
        if (a.page !== n || !a.rect || !containsPoint(a.rect, fx, fy)) continue;
        if (a.rect.w * a.rect.h < bestArea) {
          best = t.id;
          bestArea = a.rect.w * a.rect.h;
        }
      }
      if (best) return best;
      for (const t of placed) {
        const a = t.anchor!;
        if (a.page !== n || a.rect) continue;
        const r = textRange(a);
        if (r && Array.from(r.getClientRects()).some((b) => clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom)) return t.id;
      }
      return null;
    },
    [placed, textRange],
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
    for (const t of placed) {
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
    if (!layout || !source) return null;
    const page = layout.pages[n - 1];
    const el = pageEl(n);
    const bounds = marksBounds(strokes);
    if (!page || !el || !bounds) return null;
    const rect = boundsToRect(bounds, page.h / page.w);
    if (!rect) return null;
    const layer = el.querySelector<HTMLElement>(".textLayer");
    const quote = layer ? textInRect(layer, rect) : "";
    let picture: string | undefined;
    if (figure) picture = makePicture(figure.img, figure.w, figure.h, rect, page.w, page.h, strokes, figure.background);
    else if (source.kind === "image") picture = makePicture(source.img, source.img.naturalWidth, source.img.naturalHeight, rect, page.w, page.h, strokes);
    else {
      const canvas = el.querySelector<HTMLCanvasElement>("canvas[data-render]");
      if (canvas && canvas.width > 0) picture = makePicture(canvas, canvas.width, canvas.height, rect, page.w, page.h, strokes);
    }
    return { anchor: { quote, startLine: 0, endLine: 0, page: n, rect, hint: { v: "marks", marks: compactMarks(strokes) } satisfies MarksHint }, picture };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>, page: PageBox) => {
    if (e.button !== 0 || (e.target as Element).closest("[data-popover]")) return;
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
    const p = pointOn(e, e.currentTarget, page.w);
    drawing.current = {
      page: page.n,
      w: page.w,
      moved: false,
      clientX: e.clientX,
      clientY: e.clientY,
      stroke: { id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, tool, points: [p], color, size: STROKE_PX / page.w },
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
      if (!g.moved) {
        // A click on a mark: a draft comment's opens its thread.
        if (g.threadId) onFocus(g.threadId, { x: e.clientX, y: e.clientY });
        drew.current = true;
        return;
      }
      drew.current = true;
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
    if (afterMark || tool !== "text" || (e.target as Element).closest("[data-popover]")) return;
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
  const cutText = () => {
    const page = textDraft ? pageEl(textDraft.page) : null;
    if (!textDraft || !page || !onCut) return;
    const box = page.getBoundingClientRect();
    onCut(textDraft.anchor, toStage(box.left + textDraft.x, box.top + textDraft.y));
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

  /** A page's marked-area threads, a draft's marks where you're dragging them. */
  const pageThreads = (page: PageBox): Thread[] =>
    placed
      .filter((t) => t.anchor!.page === page.n && t.anchor!.rect)
      .map((t) => {
        if (t.id !== threadMove?.id) return t;
        const b = marksBounds(threadMove.marks);
        const rect = b ? boundsToRect(b, page.h / page.w) : null;
        return { ...t, anchor: { ...t.anchor!, ...(rect ? { rect } : {}), hint: { v: "marks", marks: threadMove.marks } satisfies MarksHint } };
      });

  if (error) {
    return (
      <div className="flex flex-col items-center gap-3 py-20 text-center" role="alert">
        <span className="flex size-10 items-center justify-center rounded-full bg-muted text-destructive">
          <ImageOff className="size-4.5" />
        </span>
        <p className="max-w-[48ch] text-sm text-destructive">{error}</p>
      </div>
    );
  }

  /** Stops a press in a popover from reaching the page under it (drawing, selecting, focusing). */
  const keep = { onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(), onMouseUp: (e: { stopPropagation(): void }) => e.stopPropagation(), onClick: (e: { stopPropagation(): void }) => e.stopPropagation() };

  return (
    <div ref={rootRef} className={isFigure ? "min-w-0" : "mx-auto w-full max-w-[860px] min-w-0"}>
      {/* The dock floats at the bottom of the stage; in a figure's dialog (HudInline) it sits above the figure. */}
      <HudSlot at="bottom-center">
        <div className={isFigure ? "relative z-20 mb-3 flex justify-center" : "contents"}>
        <Toolbar
          tipSide={isFigure ? "bottom" : "top"}
          tool={tool}
          withText={isPdf}
          color={color}
          canUndo={(marks?.state.strokes.length ?? 0) > 0}
          onToolChange={setTool}
          onColorChange={setColor}
          onUndo={() =>
            setMarks((m) => {
              if (!m) return m;
              const state = undoStroke(m.state);
              return state.strokes.length === 0 ? null : { ...m, state };
            })
          }
          hint={isPdf ? "Select text to comment, or pick a tool (B, A, C, P) to mark an area" : "Pick a tool (B, A, C, P) and draw on the image"}
        />
        </div>
      </HudSlot>
      {!source || !layout ? (
        <div role="status">
          <span className="sr-only">Loading…</span>
          <Skeleton className="aspect-[612/792] w-full max-w-[640px] rounded-sm" />
        </div>
      ) : (
      <div className={isFigure ? "flex justify-center" : "flex flex-col items-center gap-6"}>
        {layout.pages.map((page) => (
          <PageView
            key={`${source.session}:${page.n}`}
            page={page}
            scale={layout.scale}
            source={source}
            tool={tool}
            threads={pageThreads(page)}
            focusId={focusId}
            pending={marks?.page === page.n ? marks.state : null}
            background={figure?.background}
            onLayer={bumpLayers}
            onPointerDown={(e) => onPointerDown(e, page)}
            onPointerMove={(e) => onPointerMove(e, page)}
            onPointerUp={(e) => onPointerUp(e, page)}
            onMouseUp={() => tool === "text" && requestAnimationFrame(readSelection)}
            onClick={(e) => onPageClick(e, page)}
          >
            {marksPop.value?.page === page.n && (
              <MarksPopover page={page} state={marksPop.value.state} open={marksPop.open} offline={offline} onSend={sendMarks} onCancel={() => setMarks(null)} keep={keep} flip={isFigure} />
            )}
            {textPop.value?.page === page.n && (
              <AnchoredPopover
                data-popover
                open={textPop.open}
                at={{ top: textPop.value.y, left: textPop.value.x }}
                className={textPop.value.writing ? "w-80 max-w-[calc(100vw-16px)] p-3" : "p-1"}
                {...keep}
              >
                {textPop.value.writing ? (
                  <NewThreadForm
                    quote={textPop.value.anchor.quote}
                    offline={offline}
                    onCut={onCut && canCut(textPop.value.anchor) ? cutText : undefined}
                    onSend={(text) => {
                      if (!textDraft) return;
                      onCreate(textDraft.anchor, text);
                      setTextDraft(null);
                    }}
                    onCancel={() => setTextDraft(null)}
                  />
                ) : (
                  <SelectionButtons onComment={writeText} onCut={onCut && canCut(textPop.value.anchor) ? cutText : undefined} />
                )}
              </AnchoredPopover>
            )}
          </PageView>
        ))}
      </div>
      )}
      <span hidden data-layers={layers} />
    </div>
  );
}

type Keep = Record<"onPointerDown" | "onMouseUp" | "onClick", (e: { stopPropagation(): void }) => void>;

/** About how tall the comment box is, for `flip`. */
const BOX_PX = 190;

/** `flip`: a page that fills the screen (a figure) puts the box above marks low on it, or over the page when neither side has room. */
function MarksPopover({ page, state, open, offline, onSend, onCancel, keep, flip = false }: { page: PageBox; state: MarksState; open: boolean; offline: boolean; onSend: (text: string) => void; onCancel: () => void; keep: Keep; flip?: boolean }) {
  const b = marksBounds(state.strokes);
  if (!b) return null;
  const x = Math.max(0, Math.min(b.x0 * page.w, page.w - 330));
  let y = Math.min(b.y1 * page.w, page.h) + 10;
  let above = false;
  if (flip && y + BOX_PX > page.h) {
    const top = Math.max(0, b.y0 * page.w) - 10;
    if (top >= BOX_PX) {
      y = top;
      above = true;
    } else y = Math.max(0, page.h - BOX_PX);
  }
  return (
    <AnchoredPopover data-popover open={open} at={{ top: y, left: x }} above={above} className="w-80 max-w-[calc(100vw-16px)] p-3" {...keep}>
      <div className="mb-2.5 border-l-2 border-highlight pl-2 text-[12.5px] leading-snug text-soft-foreground">Marked area — keep drawing to add marks</div>
      <CommentBox mode="comment" autoFocus offline={offline} onSend={onSend} onCancel={onCancel} />
    </AnchoredPopover>
  );
}

interface PageViewProps {
  page: PageBox;
  scale: number;
  source: Source;
  tool: PageTool;
  /** Marked-area threads on this page: open, resolved (drawn faint) and focused. */
  threads: Thread[];
  focusId: string | null;
  pending: MarksState | null;
  /** The page's colour (a figure's); white when unset. */
  background?: string;
  onLayer: () => void;
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onMouseUp: () => void;
  onClick: (e: ReactMouseEvent<HTMLDivElement>) => void;
  children?: ReactNode;
}

const PageView = memo(function PageView({ page, scale, source, tool, threads, focusId, pending, background, onLayer, onPointerDown, onPointerMove, onPointerUp, onMouseUp, onClick, children }: PageViewProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const marksRef = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  // Render only pages near the viewport; drop far ones to save memory.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver((entries) => setNear(entries.some((e) => e.isIntersecting)), { rootMargin: "1200px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (source.kind !== "pdf" || !near) return;
    const canvas = canvasRef.current!;
    const layer = layerRef.current!;
    let cancelled = false;
    let task: { cancel(): void; promise: Promise<unknown> } | null = null;
    let textLayer: { cancel(): void } | null = null;
    void (async () => {
      const proxy = await source.pdf.doc.getPage(page.n);
      if (cancelled) return;
      const vp = proxy.getViewport({ scale });
      canvas.width = Math.floor(vp.width * dpr);
      canvas.height = Math.floor(vp.height * dpr);
      task = proxy.render({ canvas, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
      await task.promise;
      if (cancelled) return;
      const { TextLayer } = await import("../lib/pdf.ts");
      layer.replaceChildren();
      const tl = new TextLayer({ textContentSource: proxy.streamTextContent(), container: layer, viewport: vp });
      textLayer = tl;
      await tl.render();
      if (cancelled) return;
      const end = document.createElement("div");
      end.className = "endOfContent";
      layer.append(end);
      layer.dataset.ready = "1";
      onLayer();
    })().catch(() => {});
    return () => {
      cancelled = true;
      task?.cancel();
      textLayer?.cancel();
      const had = layer.dataset.ready;
      delete layer.dataset.ready;
      layer.replaceChildren();
      canvas.width = 0;
      canvas.height = 0;
      if (had) onLayer();
    };
  }, [source, near, scale, page.n, dpr, onLayer]);

  // Marks: the shown threads' and the ones being drawn.
  useLayoutEffect(() => {
    const c = marksRef.current;
    if (!c) return;
    c.width = Math.round(page.w * dpr);
    c.height = Math.round(page.h * dpr);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    const scaleTo = page.w * dpr;
    // Each thread's marks go on a layer of their own first, so where its marks
    // cross they don't add up: the whole set fades as one.
    const layer = document.createElement("canvas");
    layer.width = c.width;
    layer.height = c.height;
    const lctx = layer.getContext("2d");
    for (const t of threads) {
      const a = t.anchor!;
      if (!lctx || !isMarksHint(a.hint)) continue;
      lctx.clearRect(0, 0, layer.width, layer.height);
      for (const s of a.hint.marks) renderStroke(lctx, s, scaleTo);
      // Resolved marks stay, faint and washed out, so you can still find and reopen them.
      const faint = t.state === "resolved" && t.id !== focusId;
      ctx.globalAlpha = t.id === focusId ? 1 : faint ? 0.35 : 0.75;
      ctx.filter = faint ? "saturate(0.3)" : "none";
      ctx.drawImage(layer, 0, 0);
      ctx.globalAlpha = 1;
      ctx.filter = "none";
    }
    if (pending) {
      for (const s of pending.strokes) renderStroke(ctx, s, scaleTo);
      if (pending.currentStroke) renderStroke(ctx, pending.currentStroke, scaleTo);
    }
  }, [threads, focusId, pending, page.w, page.h, dpr]);

  const marking = tool !== "text";
  return (
    <div
      ref={wrapRef}
      data-page={page.n}
      data-tool={tool}
      className={`roast-page relative shrink-0 bg-white shadow-[0_1px_3px_rgb(0_0_0/0.15),0_0_0_1px_rgb(0_0_0/0.06)] ${marking ? "cursor-crosshair" : "cursor-text"}`}
      style={{ width: page.w, height: page.h, ["--total-scale-factor" as string]: scale, ...(background ? { background } : {}) }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onMouseUp={onMouseUp}
      onClick={onClick}
    >
      {source.kind === "pdf" ? (
        <>
          <canvas ref={canvasRef} data-render className="absolute inset-0 h-full w-full" />
          <div ref={layerRef} className="textLayer" style={{ pointerEvents: marking ? "none" : undefined }} />
        </>
      ) : (
        <img src={source.url} alt="" draggable={false} data-render className="absolute inset-0 h-full w-full select-none" />
      )}
      <canvas ref={marksRef} className="pointer-events-none absolute inset-0 z-[2] h-full w-full" />
      {threads.map((t) => {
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
      {children}
    </div>
  );
});
