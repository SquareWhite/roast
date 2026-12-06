// The PDF's page thumbnails, in a floating panel at the top left: small,
// low-resolution renders, drawn as they scroll into the panel. The current
// page is ringed; an amber dot marks a page with open threads; a click goes
// to that page. Written for roast from the approved mockup (no thumbnails in
// Plannotator).

import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils.ts";
import type { LoadedPdf } from "../../lib/pdf.ts";
import type { Size } from "../../lib/pdfView.ts";

/** A thumbnail's width in CSS pixels (the panel is 112 px across). */
const THUMB_W = 92;

interface PdfThumbsProps {
  pdf: LoadedPdf;
  /** Each page's size in points. */
  sizes: Size[];
  current: number;
  /** Pages with open threads. */
  dots: ReadonlySet<number>;
  onJump: (n: number) => void;
}

export function PdfThumbs({ pdf, sizes, current, dots, onJump }: PdfThumbsProps) {
  const listRef = useRef<HTMLOListElement>(null);

  // Keep the current page's thumbnail in the panel's view (the panel scrolls, nothing else does).
  useLayoutEffect(() => {
    const list = listRef.current;
    const scroller = list?.parentElement;
    const el = list?.querySelector<HTMLElement>(`[data-thumb="${current}"]`);
    if (!scroller || !el) return;
    const top = el.offsetTop - list!.offsetTop;
    if (top < scroller.scrollTop) scroller.scrollTop = top - 4;
    else if (top + el.offsetHeight > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + el.offsetHeight - scroller.clientHeight + 4;
  }, [current]);

  return (
    <ol ref={listRef} aria-label="Pages" className="flex flex-col items-center gap-2 px-1 pb-1">
      {sizes.map((s, i) => (
        <li key={i}>
          <Thumb pdf={pdf} n={i + 1} size={s} current={current === i + 1} dot={dots.has(i + 1)} onJump={onJump} />
        </li>
      ))}
    </ol>
  );
}

const Thumb = memo(function Thumb({ pdf, n, size, current, dot, onJump }: { pdf: LoadedPdf; n: number; size: Size; current: boolean; dot: boolean; onJump: (n: number) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const h = Math.round((THUMB_W * size.h) / size.w);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setNear(true);
        io.disconnect();
      }
    }, { root: el.closest("ol")?.parentElement ?? null, rootMargin: "400px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    const canvas = canvasRef.current!;
    let cancelled = false;
    let task: { cancel(): void; promise: Promise<unknown> } | null = null;
    void (async () => {
      const proxy = await pdf.doc.getPage(n);
      if (cancelled) return;
      // Low resolution: twice the CSS size at most.
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const vp = proxy.getViewport({ scale: (THUMB_W * ratio) / size.w });
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      task = proxy.render({ canvas, viewport: vp });
      await task.promise;
      if (!cancelled) canvas.dataset.ready = "1";
    })().catch(() => {});
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [near, pdf, n, size.w]);

  return (
    <button
      ref={ref}
      type="button"
      data-thumb={n}
      data-current={current || undefined}
      data-dot={dot || undefined}
      aria-label={`Page ${n}${dot ? ", open threads" : ""}`}
      aria-current={current ? "page" : undefined}
      onClick={() => onJump(n)}
      className={cn(
        "relative block overflow-hidden rounded-[4px] bg-white outline-none transition-shadow focus-visible:ring-[3px] focus-visible:ring-ring/45",
        current ? "ring-2 ring-dock-active" : "ring-1 ring-border hover:ring-soft-foreground/40",
      )}
      style={{ width: THUMB_W, height: h }}
    >
      <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-0 h-full w-full" />
      {dot && <span aria-hidden="true" className="absolute top-1.5 right-1.5 size-2 rounded-full bg-highlight shadow-[0_0_0_2px_#fff]" />}
      <span className={cn("absolute inset-x-0 bottom-1 text-center text-[10px] tabular-nums", current ? "font-bold text-primary" : "text-muted-foreground")}>
        <span className="rounded bg-white/85 px-1">{n}</span>
      </span>
    </button>
  );
});
