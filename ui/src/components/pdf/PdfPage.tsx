// One PDF page: a white sheet with its rendered canvas, pdf.js's text layer
// (selection), the marks canvas (saved and pending marks), the outlines of
// marked areas, and whatever the view puts on it (popovers, margin pins).
// Adapted from roast's old page view (PageView); its marks canvas follows
// Plannotator's packages/ui/components/ImageAnnotator/Canvas.tsx.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// A page renders only near the viewport. A zoom doesn't wipe it: the text
// layer scales with `--total-scale-factor` (pdf.js sizes it in CSS), the old
// bitmap stretches for a moment, and the new one is drawn off screen and
// swapped in once it's done, at the screen's pixel ratio.

import { memo, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Thread } from "../../../../src/shared/types.ts";
import type { LoadedPdf } from "../../lib/pdf.ts";
import { renderRatio } from "../../lib/pdfView.ts";
import type { MarksState } from "../marks/history.ts";
import { renderStroke } from "../marks/render.ts";
import type { PageTool } from "../marks/types.ts";
import { isMarksHint } from "../marks/area.ts";

export interface PageBox {
  n: number;
  /** CSS pixels at the zoom now. */
  w: number;
  h: number;
}

interface PdfPageProps {
  page: PageBox;
  /** CSS pixels per PDF point. */
  scale: number;
  pdf: LoadedPdf;
  tool: PageTool;
  /** Marked-area threads on this page: open, resolved (drawn faint) and focused. */
  threads: Thread[];
  focusId: string | null;
  pending: MarksState | null;
  onLayer: () => void;
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onMouseUp: () => void;
  onClick: (e: ReactMouseEvent<HTMLDivElement>) => void;
  children?: ReactNode;
}

/** How long a zoom rests before the page is drawn again at its new size. */
const REDRAW_MS = 140;

export const PdfPage = memo(function PdfPage({ page, scale, pdf, tool, threads, focusId, pending, onLayer, onPointerDown, onPointerMove, onPointerUp, onMouseUp, onClick, children }: PdfPageProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const marksRef = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const dpr = window.devicePixelRatio || 1;
  /** The scale the text layer was made at (it then follows the CSS variable). */
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  // Render only pages near the viewport; drop far ones to save memory.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    // The stage is the root: it clips the pages, so a margin round the viewport alone would never reach past it.
    const io = new IntersectionObserver((entries) => setNear(entries.some((e) => e.isIntersecting)), { root: el.closest("[data-stage]"), rootMargin: "1200px 600px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // The text layer: once per page while it's near (a zoom only changes its CSS scale).
  useEffect(() => {
    if (!near) return;
    const layer = layerRef.current!;
    let cancelled = false;
    let textLayer: { cancel(): void } | null = null;
    void (async () => {
      const proxy = await pdf.doc.getPage(page.n);
      if (cancelled) return;
      const { TextLayer } = await import("../../lib/pdf.ts");
      if (cancelled) return;
      layer.replaceChildren();
      const tl = new TextLayer({ textContentSource: proxy.streamTextContent(), container: layer, viewport: proxy.getViewport({ scale: scaleRef.current }) });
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
      textLayer?.cancel();
      const had = layer.dataset.ready;
      delete layer.dataset.ready;
      layer.replaceChildren();
      if (had) onLayer();
    };
  }, [pdf, near, page.n, onLayer]);

  // The bitmap: drawn off screen at the zoom now, then swapped in. A zoom
  // waits for the wheel to rest; meanwhile the old bitmap stretches.
  const drawn = useRef(false);
  useEffect(() => {
    const canvas = canvasRef.current!;
    if (!near) {
      canvas.width = 0;
      canvas.height = 0;
      drawn.current = false;
      return;
    }
    let cancelled = false;
    let task: { cancel(): void; promise: Promise<unknown> } | null = null;
    const draw = async () => {
      const proxy = await pdf.doc.getPage(page.n);
      if (cancelled) return;
      const vp = proxy.getViewport({ scale });
      const ratio = renderRatio(vp.width, vp.height, dpr);
      const off = document.createElement("canvas");
      off.width = Math.max(1, Math.floor(vp.width * ratio));
      off.height = Math.max(1, Math.floor(vp.height * ratio));
      task = proxy.render({ canvas: off, viewport: vp, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined });
      await task.promise;
      if (cancelled) return;
      canvas.width = off.width;
      canvas.height = off.height;
      canvas.getContext("2d")?.drawImage(off, 0, 0);
      off.width = 0;
      off.height = 0;
      drawn.current = true;
    };
    const timer = window.setTimeout(() => void draw().catch(() => {}), drawn.current ? REDRAW_MS : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      task?.cancel();
    };
  }, [pdf, near, scale, page.n, dpr]);

  // Marks: the shown threads' and the ones being drawn.
  useLayoutEffect(() => {
    const c = marksRef.current;
    if (!c) return;
    const ratio = Math.min(dpr, 2);
    c.width = Math.round(page.w * ratio);
    c.height = Math.round(page.h * ratio);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    const scaleTo = page.w * ratio;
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
      className={`roast-page relative shrink-0 bg-white shadow-[0_2px_10px_rgb(40_44_52/0.12)] ${marking ? "cursor-crosshair" : "cursor-text"}`}
      // A finger scrolls the stage while you select text; drawing a mark takes it all (pinch zoom is the view's).
      style={{ width: page.w, height: page.h, touchAction: marking ? "none" : "pan-x pan-y", ["--total-scale-factor" as string]: scale }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onMouseUp={onMouseUp}
      onClick={onClick}
    >
      <canvas ref={canvasRef} data-render className="absolute inset-0 h-full w-full" />
      <div ref={layerRef} className="textLayer" style={{ pointerEvents: marking ? "none" : undefined }} />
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
