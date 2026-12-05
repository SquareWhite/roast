// Between the page and the model: DOM points <-> model offsets, and painting
// highlights with the CSS Custom Highlight API (no DOM changes, so React's
// tree is never touched).
//
// Each block element has `data-block="<index>"` and holds exactly the block's
// model text (see Doc.tsx), so a point's offset inside a block is the length of
// the text before it. Except an atomic block (`data-atomic`, a raw HTML block):
// a point inside it is the block's start or end, never in between.

import { blockAt, type DocModel } from "./docModel.ts";

const blockEls = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("[data-block]"));

function blockElOf(node: Node, root: HTMLElement): HTMLElement | null {
  const el = node instanceof Element ? node : node.parentElement;
  const block = el?.closest<HTMLElement>("[data-block]") ?? null;
  return block && root.contains(block) ? block : null;
}

/** Model offset of a DOM point. `side` picks the nearest block edge when the point is between blocks. */
export function pointToOffset(model: DocModel, root: HTMLElement, node: Node, offset: number, side: "start" | "end"): number | null {
  const block = blockElOf(node, root);
  if (block) {
    const i = Number(block.dataset.block);
    if (block.hasAttribute("data-atomic")) return (model.starts[i] ?? 0) + (side === "end" ? (model.lengths[i] ?? 0) : 0);
    const r = document.createRange();
    r.setStart(block, 0);
    r.setEnd(node, offset);
    const local = Math.min(r.toString().length, model.lengths[i] ?? 0);
    return (model.starts[i] ?? 0) + local;
  }
  // Between blocks: the next block's start, or the previous block's end.
  const point = document.createRange();
  point.setStart(node, offset);
  const els = blockEls(root);
  if (side === "start") {
    for (const el of els) if (point.comparePoint(el, 0) >= 0) return model.starts[Number(el.dataset.block)] ?? null;
    return null;
  }
  for (let k = els.length - 1; k >= 0; k--) {
    const el = els[k]!;
    if (point.comparePoint(el, el.childNodes.length) <= 0) {
      const i = Number(el.dataset.block);
      return (model.starts[i] ?? 0) + (model.lengths[i] ?? 0);
    }
  }
  return null;
}

/** The model span of the current selection inside `root`, or null. */
export function selectionToSpan(model: DocModel, root: HTMLElement): { start: number; end: number; range: Range } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer) && !range.intersectsNode(root)) return null;
  const start = pointToOffset(model, root, range.startContainer, range.startOffset, "start");
  const end = pointToOffset(model, root, range.endContainer, range.endOffset, "end");
  if (start === null || end === null || end <= start) return null;
  return { start, end, range };
}

function offsetToPoint(model: DocModel, root: HTMLElement, offset: number, side: "start" | "end"): { node: Node; offset: number } | null {
  let i = blockAt(model, offset);
  // An end offset on a block's first character belongs to the block before.
  if (side === "end" && i > 0 && offset === model.starts[i]) {
    i--;
    while (i > 0 && model.lengths[i] === 0) i--;
  }
  const el = root.querySelector<HTMLElement>(`[data-block="${i}"]`);
  if (!el) return null;
  if (el.hasAttribute("data-atomic")) return side === "start" ? { node: el, offset: 0 } : { node: el, offset: el.childNodes.length };
  let left = offset - model.starts[i]!;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const len = n.data.length;
    if (side === "start" ? left < len : left <= len) return { node: n, offset: left };
    left -= len;
    last = n;
  }
  return last ? { node: last, offset: last.data.length } : { node: el, offset: 0 };
}

export function spanToRange(model: DocModel, root: HTMLElement, start: number, end: number): Range | null {
  const a = offsetToPoint(model, root, start, "start");
  const b = offsetToPoint(model, root, end, "end");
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

/** Model offset under a screen point, or null. */
export function offsetAtPoint(model: DocModel, root: HTMLElement, x: number, y: number): number | null {
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  let node: Node | null = null;
  let offset = 0;
  if (typeof document.caretPositionFromPoint === "function") {
    const p = document.caretPositionFromPoint(x, y);
    if (p) {
      node = p.offsetNode;
      offset = p.offset;
    }
  } else if (typeof doc.caretRangeFromPoint === "function") {
    const r = doc.caretRangeFromPoint(x, y);
    if (r) {
      node = r.startContainer;
      offset = r.startOffset;
    }
  }
  if (!node || !blockElOf(node, root)) return null;
  return pointToOffset(model, root, node, offset, "start");
}

const supportsHighlights = () => typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";

/** Paint named highlights. Names not passed are cleared. */
export function paintHighlights(layers: Record<string, Range[]>): void {
  if (!supportsHighlights()) return;
  // Later layers draw over earlier ones where they overlap.
  Object.entries(layers).forEach(([name, ranges], i) => {
    if (ranges.length === 0) return CSS.highlights.delete(name);
    const h = new Highlight(...ranges);
    h.priority = i;
    CSS.highlights.set(name, h);
  });
}
