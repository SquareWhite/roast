// The focused passage pulses once: a ring that fades out over its lines.
// CSS highlights (lib/dom.ts) can't animate, so this draws short-lived boxes
// over the passage's line boxes, outside the document's text, and removes
// them. They go in the stage's content box (lib/stage.ts), so they move with
// it if it scrolls meanwhile. Written for roast.

import { stageContent, toStage } from "./stage.ts";

const PULSE_MS = 700;

export function pulseRects(rects: readonly DOMRect[]): void {
  if (rects.length === 0 || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;z-index:5";
  for (const r of rects) {
    if (r.width < 1 || r.height < 1) continue;
    const at = toStage(r.left, r.top);
    const box = document.createElement("div");
    box.className = "roast-pulse";
    box.style.cssText = `left:${at.left - 2}px;top:${at.top - 1}px;width:${r.width + 4}px;height:${r.height + 2}px`;
    layer.append(box);
  }
  (stageContent() ?? document.body).append(layer);
  window.setTimeout(() => layer.remove(), PULSE_MS);
}
