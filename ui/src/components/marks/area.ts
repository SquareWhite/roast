// A marked area's saved form: its marks in the anchor's hint, and its
// picture (the area of the page or image with the marks on it). One module
// for the PDF view (components/pdf) and the image view (components/image).
// The picture compositing (the image, then its marks scaled to the image's
// own pixels) is adapted from Plannotator's
// packages/ui/components/ImageAnnotator/Canvas.tsx and index.tsx.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import type { Rect } from "../../../../src/shared/types.ts";
import { fitScale, padRect, rectToPixels } from "../../lib/rect.ts";
import { renderStroke } from "./render.ts";
import type { Stroke } from "./types.ts";

/** What roast keeps in a marked area's `hint`: the marks, in page widths, so the tab can draw them again. */
export interface MarksHint {
  v: "marks";
  marks: Stroke[];
}

export function isMarksHint(x: unknown): x is MarksHint {
  return typeof x === "object" && x !== null && (x as MarksHint).v === "marks" && Array.isArray((x as MarksHint).marks);
}

/** The marks, rounded and thinned so the hint stays small. */
export function compactMarks(strokes: Stroke[]): Stroke[] {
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

/**
 * A PNG data URL of the marked area with its marks, within 2 MB. `pageW` x
 * `pageH` is the page's size on screen (for the context around the area).
 * Undefined when the browser won't draw one (a cross-origin image).
 */
export function makePicture(src: CanvasImageSource, srcW: number, srcH: number, rect: Rect, pageW: number, pageH: number, strokes: Stroke[], background = "#ffffff"): string | undefined {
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
