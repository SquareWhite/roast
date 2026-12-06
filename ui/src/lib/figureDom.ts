// Figures in the rendered markdown: finding them, marking the ones with
// threads, and turning one into a picture to draw on (FigureLightbox.tsx).
// Written for roast.
//
// The renderer marks every figure with `data-figure-kind` ("image" or
// "diagram"), `data-figure-src` (images), `data-start-line` and
// `data-end-line`, and `tabindex="0"`; it holds an <img> or an inline <svg>.

import type { Thread } from "../../../src/shared/types.ts";
import { threadsOnFigures, type FigureSpot } from "./figures.ts";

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

export const FIGURE_SELECTOR = "[data-figure-kind]";

/** A figure on the page. */
export interface FigureEl extends FigureSpot {
  el: HTMLElement;
  /** An image's alt text; "" for a diagram. */
  alt: string;
}

/** The figure an element is, or null when its marks are missing or wrong. */
export function readFigure(el: HTMLElement): FigureEl | null {
  const kind = el.dataset.figureKind;
  const startLine = Number(el.dataset.startLine);
  const endLine = Number(el.dataset.endLine || el.dataset.startLine);
  if ((kind !== "image" && kind !== "diagram") || !Number.isInteger(startLine) || startLine < 1 || !Number.isInteger(endLine) || endLine < startLine) return null;
  if (kind === "diagram") return { el, kind, startLine, endLine, alt: "" };
  const src = el.dataset.figureSrc ?? "";
  if (!src) return null;
  const img = el instanceof HTMLImageElement ? el : el.querySelector("img");
  return { el, kind, src, startLine, endLine, alt: (img?.alt ?? "").trim() };
}

/** Every figure in the rendered doc, in page order. */
export function readFigures(root: ParentNode | null): FigureEl[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>(FIGURE_SELECTOR)].map(readFigure).filter((f): f is FigureEl => f !== null);
}

/**
 * Marks the figures that have threads: `data-figure-threads` (how many, for
 * the badge) and `data-figure-state` ("focus", "open" or "resolved", for the
 * outline). The styles are in styles.css.
 */
export function decorateFigures(root: ParentNode | null, threads: readonly Thread[], focusId: string | null): void {
  const figures = readFigures(root);
  const on = threadsOnFigures(figures, threads);
  const counts = figures.map(() => ({ all: 0, open: 0, focus: false }));
  for (const t of threads) {
    const i = on.get(t.id);
    if (i === undefined) continue;
    const c = counts[i]!;
    c.all++;
    if (t.state === "open") c.open++;
    if (t.id === focusId) c.focus = true;
  }
  figures.forEach((f, i) => {
    const c = counts[i]!;
    const set = (name: string, value: string | null) => {
      if (value === null) f.el.removeAttribute(name);
      else if (f.el.getAttribute(name) !== value) f.el.setAttribute(name, value);
    };
    set("data-figure-threads", c.all > 0 ? String(c.all) : null);
    set("data-figure-state", c.focus ? "focus" : c.open > 0 ? "open" : c.all > 0 ? "resolved" : null);
  });
}

/** The figure among `figures` that `open` was: the same element, else the same kind (and src) nearest its lines. */
export function sameFigure(figures: readonly FigureEl[], open: FigureEl): number {
  const exact = figures.findIndex((f) => f.el === open.el);
  if (exact >= 0) return exact;
  let best = -1;
  let bestDistance = Infinity;
  figures.forEach((f, i) => {
    if (f.kind !== open.kind || f.src !== open.src) return;
    const d = Math.abs(f.startLine - open.startLine);
    if (d < bestDistance) {
      best = i;
      bestDistance = d;
    }
  });
  return best;
}

function loadImage(url: string, cors: boolean): Promise<HTMLImageElement> {
  const img = new Image();
  if (cors) img.crossOrigin = "anonymous";
  img.src = url;
  return img.decode().then(() => img);
}

/** The colour behind an element: the first ancestor with a background, else the page's. */
function backgroundOf(el: Element): string {
  for (let up: Element | null = el; up; up = up.parentElement) {
    const bg = getComputedStyle(up).backgroundColor;
    if (bg && bg !== "transparent" && !/^rgba\(.*,\s*0\)$/.test(bg)) return bg;
  }
  return "#ffffff";
}

/** Computed styles copied onto a diagram's copy, so it draws the same outside the page (no page CSS, no CSS variables). */
const COPIED = [
  "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linecap", "stroke-linejoin",
  "opacity", "color", "font-family", "font-size", "font-weight", "font-style", "letter-spacing", "text-anchor",
  "dominant-baseline", "line-height", "text-align", "white-space", "background-color", "visibility",
];

/** An inline <svg> as a standalone SVG image, `k` times its size on the page. */
function svgAsImage(svg: SVGSVGElement, k: number): { url: string; w: number; h: number } {
  const box = svg.getBoundingClientRect();
  const w = Math.max(1, box.width);
  const h = Math.max(1, box.height);
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const from = [svg, ...svg.querySelectorAll("*")];
  const to = [copy, ...copy.querySelectorAll("*")];
  from.forEach((el, i) => {
    const target = to[i] as HTMLElement | SVGElement | undefined;
    if (!target?.style) return;
    const cs = getComputedStyle(el);
    for (const p of COPIED) {
      const v = cs.getPropertyValue(p);
      if (v) target.style.setProperty(p, v);
    }
    if (cs.display === "none") target.style.setProperty("display", "none");
  });
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  if (!copy.getAttribute("viewBox")) copy.setAttribute("viewBox", `0 0 ${w} ${h}`);
  const W = Math.round(w * k);
  const H = Math.round(h * k);
  copy.setAttribute("width", String(W));
  copy.setAttribute("height", String(H));
  copy.style.removeProperty("max-width");
  copy.style.removeProperty("width");
  copy.style.removeProperty("height");
  copy.style.setProperty("background-color", "transparent");
  const xml = new XMLSerializer().serializeToString(copy);
  return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`, w: W, h: H };
}

/** The scale a diagram is drawn at: sharp when enlarged, never huge. */
function diagramScale(w: number, h: number): number {
  return Math.min(4, Math.max(2, 2400 / Math.max(w, h, 1)));
}

/** A figure, loaded as an image to draw on and cut pictures from. Rejects when it can't be. */
export async function loadFigureImage(f: FigureEl, key: string): Promise<FigureImage> {
  if (f.kind === "diagram") {
    const svg = f.el.querySelector("svg");
    if (!svg) throw new Error("the diagram hasn't drawn yet");
    const box = svg.getBoundingClientRect();
    const { url, w, h } = svgAsImage(svg, diagramScale(box.width, box.height));
    const img = await loadImage(url, false);
    return { key, url, img, w, h, background: backgroundOf(f.el) };
  }
  const shown = f.el instanceof HTMLImageElement ? f.el : f.el.querySelector("img");
  const url = shown?.currentSrc || shown?.src;
  if (!shown || !url) throw new Error("the image has no source");
  // Another origin's image would taint the picture's canvas: ask for CORS, else show it without a picture.
  const foreign = !/^(data|blob):/i.test(url) && new URL(url, location.href).origin !== location.origin;
  let img: HTMLImageElement;
  try {
    img = await loadImage(url, foreign);
  } catch (err) {
    if (!foreign) throw err;
    img = await loadImage(url, false);
  }
  let w = img.naturalWidth;
  let h = img.naturalHeight;
  if (!w || !h) {
    // An SVG with no size of its own: draw it at twice its size on the page.
    const box = shown.getBoundingClientRect();
    w = Math.max(1, Math.round(box.width * 2));
    h = Math.max(1, Math.round(box.height * 2));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d")?.drawImage(img, 0, 0, w, h);
    img = await loadImage(c.toDataURL("image/png"), false);
  }
  return { key, url, img, w, h };
}
