// Between a PDF page's text layer (pdf.js `TextLayer`) and roast's page text:
// DOM points <-> offsets, ranges for highlights, and the text inside a marked
// area. Written for roast.
//
// A layer's text is its text nodes in order, with a newline after a run that
// pdf.js ends with a <br>. Quotes are matched whitespace-insensitively
// (pages.ts), so this lines up with the text pdf.js reports for the page.

import type { Rect } from "../../../src/shared/types.ts";

export interface LayerText {
  text: string;
  nodes: { node: Text; start: number }[];
}

export function layerText(layer: HTMLElement): LayerText {
  const nodes: LayerText["nodes"] = [];
  let text = "";
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    nodes.push({ node: n, start: text.length });
    text += n.data;
    if (n.parentElement?.nextSibling?.nodeName === "BR") text += "\n";
  }
  return { text, nodes };
}

/** The offset of a DOM point in the layer's text. */
export function offsetOf(lt: LayerText, node: Node, offset: number): number {
  if (node.nodeType === Node.TEXT_NODE) {
    const hit = lt.nodes.find((e) => e.node === node);
    if (hit) return hit.start + Math.min(offset, hit.node.data.length);
  }
  const point = document.createRange();
  point.setStart(node, offset);
  point.collapse(true);
  for (const e of lt.nodes) if (point.comparePoint(e.node, 0) >= 0) return e.start;
  return lt.text.length;
}

function pointAt(lt: LayerText, offset: number, side: "start" | "end"): { node: Text; offset: number } | null {
  for (const e of lt.nodes) {
    const len = e.node.data.length;
    const local = offset - e.start;
    if (side === "start" ? local >= 0 && local < len : local > 0 && local <= len) return { node: e.node, offset: local };
  }
  return null;
}

/** A DOM range over the layer's text between two offsets. */
export function rangeFor(lt: LayerText, start: number, end: number): Range | null {
  const a = pointAt(lt, start, "start");
  const b = pointAt(lt, end, "end");
  if (!a || !b) return null;
  const r = document.createRange();
  try {
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset);
  } catch {
    return null;
  }
  return r;
}

/** The text of the runs whose middle lies inside the rect (fractions of the page), in reading order. */
export function textInRect(layer: HTMLElement, rect: Rect): string {
  const box = layer.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return "";
  const parts: string[] = [];
  for (const span of layer.querySelectorAll<HTMLElement>("span")) {
    if (span.querySelector("span") || !span.textContent) continue;
    const r = span.getBoundingClientRect();
    const fx = (r.left + r.width / 2 - box.left) / box.width;
    const fy = (r.top + r.height / 2 - box.top) / box.height;
    if (fx >= rect.x && fx <= rect.x + rect.w && fy >= rect.y && fy <= rect.y + rect.h) parts.push(span.textContent);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}
