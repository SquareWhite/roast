// The bridge: the script the frame server adds to every page the tab shows
// rendered (an HTML file, or a `roast url` app). It owns the page's side of
// a review: it reports text you select and marks you draw, finds each
// thread's passage on the page and draws its highlight or marks, reports
// clicks on them, where they are as the page (and its scrolling panels)
// scrolls, and where the page goes (loads, history.pushState, back). It lets
// you drag your draft marks, and takes a picture of a marked area
// (snapshot.ts). In `roast url` it keeps the app's own addresses inside the
// proxy (selfUrls.ts). It goes back and forward for the tab's dock;
// in Interact it leaves the page alone, and it can hide every thread's
// highlight and marks. It talks to the tab over postMessage only
// (protocol.ts); it never calls roast.
//
// Built as its own bundle (`npm run build:ui` writes dist/ui/roast-bridge.js).
// It changes nothing in the page's DOM tree but one overlay element on <html>
// (a shadow root with a canvas, for marks), a hidden one while it takes a
// picture, and (`roast url`) the address of a link or form you follow to the
// app's own origin; highlights use the CSS Custom Highlight API with an
// adopted style sheet.
//
// Adapted from Plannotator: packages/ui/components/html-viewer/bridge-script.ts
// (the parent check on every message and a post per parent origin; the
// shadow-rooted fixed overlay host on <html>; reporting history.pushState,
// replaceState and popstate as page changes; the text-search restore ladder:
// the anchored element first, then the whole page, else unanchored), cut down
// to what roast needs and rewritten in TypeScript. The marks reuse
// ui/src/components/marks (Plannotator's ImageAnnotator pieces).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import { strokeAt } from "../components/marks/hit.ts";
import { marksBounds, renderStroke } from "../components/marks/render.ts";
import { STROKE_PX, type PageTool, type Stroke } from "../components/marks/types.ts";
import { buildLayers, LAYERS } from "../lib/cut.ts";
import { BRIDGE_TAG, type Box, type BridgeThread, type FromBridge, type PageAnchor, type ToBridge } from "./protocol.ts";
import { buildSelector, selectOne } from "./selector.ts";
import { installSelfUrls } from "./selfUrls.ts";
import { snapshotArea } from "./snapshot.ts";
import { bestCopy, contextAround, flat, pageUrlOf, type Span } from "./text.ts";

type Win = Window & { __roastBridge?: { parents?: unknown; appPort?: unknown }; __roastBridgeRunning?: boolean; __roastSelfUrls?: boolean };
const win = window as Win;
const parents = Array.isArray(win.__roastBridge?.parents) ? (win.__roastBridge!.parents as unknown[]).filter((p): p is string => typeof p === "string") : [];

// `roast url`: the app's own absolute addresses stay inside the proxy (framed or not).
const appPort = win.__roastBridge?.appPort;
if (typeof appPort === "string" && /^\d{1,5}$/.test(appPort) && !win.__roastSelfUrls) {
  win.__roastSelfUrls = true;
  try {
    installSelfUrls(appPort);
  } catch {
    // the page works as it is
  }
}

/** Longest quote the bridge reports. */
const MAX_QUOTE = 2000;
/** Longest text-inside-the-area it reports. */
const MAX_AREA_TEXT = 500;
/** No more than this many boxes per thread go to the tab. */
const MAX_BOXES = 12;
/** How near a mark's line (CSS pixels) a press grabs it. (The PDF and image views'.) */
const GRAB_PX = 7;
/** The page counts as settled this long after its last change (and its load). */
const SETTLE_MS = 1200;
/** ...or this long after it started, whatever it's doing. */
const SETTLE_MAX_MS = 8000;

const HIGHLIGHT_CSS = `
::highlight(roast-thread) { background-color: rgb(229 192 123 / 0.4); }
::highlight(roast-focus) { background-color: rgb(229 192 123 / 0.7); }
::highlight(roast-pending) { background-color: rgb(64 120 242 / 0.3); }
::highlight(roast-resolved) { background-color: rgb(105 108 119 / 0.14); text-decoration: underline dotted rgb(105 108 119 / 0.6); }
::highlight(roast-cut) { background-color: rgb(228 86 73 / 0.14); text-decoration-line: line-through; text-decoration-color: rgb(189 71 61 / 0.9); text-decoration-thickness: 2px; }
::highlight(roast-cut-focus) { background-color: rgb(228 86 73 / 0.28); text-decoration-line: line-through; text-decoration-color: rgb(189 71 61 / 1); text-decoration-thickness: 2px; }
::highlight(roast-cut-resolved) { background-color: rgb(105 108 119 / 0.08); text-decoration-line: line-through; text-decoration-color: rgb(189 71 61 / 0.35); }
`;

if (window.parent !== window && parents.length > 0 && !win.__roastBridgeRunning) {
  win.__roastBridgeRunning = true;
  try {
    start();
  } catch {
    // a page the bridge can't work with still shows
  }
}

interface Located {
  /** A text thread's passage. */
  range?: Range;
  /** A marked area's element. */
  el?: Element;
  /** ...and what clips it: it and its ancestors whose overflow isn't visible (scrolling panels). */
  clips?: Element[];
  moved?: { selector: string; context: { before: string; after: string } };
}

/** A marked area as the bridge works it out: its anchor, its box on screen, the element it sits on. */
interface Area {
  anchor: PageAnchor;
  box: Box;
  el: Element;
}

interface PageText {
  text: string;
  nodes: { node: Text; start: number }[];
}

function start(): void {
  const send = (msg: FromBridge) => {
    for (const origin of parents) {
      try {
        window.parent.postMessage({ roast: BRIDGE_TAG, ...msg }, origin); // only the post to the tab's own origin arrives
      } catch {
        // a bad origin string
      }
    }
  };

  let threads: BridgeThread[] = [];
  let focusId: string | null = null;
  let tool: PageTool = "text";
  let color = "#ef4444";
  /** Interact: the page is the page's (no selections, drawing or thread clicks). */
  let interact = false;
  /** Hide marks: no thread highlights or marked areas drawn. */
  let hidden = false;
  let located = new Map<string, Located>();
  let url = pageUrlOf(location);

  // ---- the page's text ----

  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA"]);
  const pageText = (): PageText => {
    const nodes: PageText["nodes"] = [];
    let text = "";
    if (!document.body) return { text, nodes };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && SKIP.has(n.parentElement.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      nodes.push({ node: n, start: text.length });
      text += n.data;
    }
    return { text, nodes };
  };

  const rangeFor = (pt: PageText, span: Span): Range | null => {
    const at = (offset: number, end: boolean) => {
      for (const e of pt.nodes) {
        const stop = e.start + e.node.data.length;
        if (end ? offset <= stop : offset < stop) return { node: e.node, offset: offset - e.start };
      }
      return null;
    };
    const a = at(span.start, false);
    const b = at(span.end, true);
    if (!a || !b) return null;
    try {
      const r = document.createRange();
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
      return r;
    } catch {
      return null;
    }
  };

  /** A boundary point's offset in the page text. */
  const offsetOf = (pt: PageText, node: Node, offset: number): number => {
    if (node.nodeType === Node.TEXT_NODE) {
      const e = pt.nodes.find((x) => x.node === node);
      if (e) return e.start + Math.min(offset, e.node.data.length);
    }
    const r = document.createRange();
    try {
      r.setStart(node, offset);
    } catch {
      return pt.text.length;
    }
    for (const e of pt.nodes) if (r.comparePoint(e.node, 0) >= 0) return e.start;
    return pt.text.length;
  };

  /** The part of the page text inside `el`. */
  const spanOf = (pt: PageText, el: Element): Span | null => {
    let start = -1;
    let end = -1;
    for (const e of pt.nodes) {
      if (!el.contains(e.node)) continue;
      if (start === -1) start = e.start;
      end = e.start + e.node.data.length;
    }
    return start === -1 ? null : { start, end };
  };

  const elementOf = (n: Node): Element => (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : (n.parentElement ?? document.body));

  // ---- scrolling panels ----
  // A marked area sits on an element, as fractions of its box. When the
  // element scrolls itself (a panel with overflow: auto), its content moves
  // but its box doesn't: the marks shift by how far it scrolled since they
  // were made. Marks are cut to what the panels around them show.

  /** How far an element has scrolled its own content (the page's own scrolling moves its box instead). */
  const ownScroll = (el: Element) => (el === document.scrollingElement || el === document.documentElement ? { x: 0, y: 0 } : { x: el.scrollLeft, y: el.scrollTop });

  /** The element and its ancestors that clip it: overflow other than visible, up to the page (or a fixed box). */
  const clipsOf = (el: Element): Element[] => {
    const out: Element[] = [];
    for (let e: Element | null = el; e && e !== document.documentElement && e !== document.body; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if ((cs.overflowX !== "visible" || cs.overflowY !== "visible") && cs.display !== "inline" && cs.display !== "contents") out.push(e);
      if (cs.position === "fixed") break;
    }
    return out;
  };

  /** What the clipping elements (and the viewport) let show, in viewport pixels; null when nothing. */
  const clipBox = (clips: readonly Element[] | undefined): Box | null => {
    let x0 = 0;
    let y0 = 0;
    let x1 = window.innerWidth;
    let y1 = window.innerHeight;
    for (const c of clips ?? []) {
      const r = c.getBoundingClientRect();
      const left = r.left + c.clientLeft;
      const top = r.top + c.clientTop;
      x0 = Math.max(x0, left);
      y0 = Math.max(y0, top);
      x1 = Math.min(x1, left + c.clientWidth);
      y1 = Math.min(y1, top + c.clientHeight);
    }
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  };

  const intersect = (a: Box, b: Box): Box | null => {
    const x0 = Math.max(a.x, b.x);
    const y0 = Math.max(a.y, b.y);
    const x1 = Math.min(a.x + a.w, b.x + b.w);
    const y1 = Math.min(a.y + a.h, b.y + b.h);
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  };

  /** Where a marked area's frame is now (viewport pixels): the element's box, moved by how far it scrolled since. */
  const frameOf = (el: Element, saved: BridgeThread["scroll"]): Box => {
    const r = el.getBoundingClientRect();
    const now = ownScroll(el);
    return { x: r.left + (saved?.x ?? 0) - now.x, y: r.top + (saved?.y ?? 0) - now.y, w: r.width, h: r.height };
  };

  // ---- finding threads on the page ----

  const locate = (t: BridgeThread, pt: PageText): Located | null => {
    const el = selectOne(document, t.dom.selector);
    if (t.rect) return el ? { el, clips: clipsOf(el) } : null;
    if (el) {
      const within = spanOf(pt, el);
      if (within) {
        const c = bestCopy(pt.text.slice(within.start, within.end), t.quote, t.dom.context);
        const range = c && rangeFor(pt, { start: c.start + within.start, end: c.end + within.start });
        if (range) return { range };
      }
    }
    // Not where it was: the copy of the quote on the page whose surroundings match best.
    const c = bestCopy(pt.text, t.quote, t.dom.context);
    const range = c && rangeFor(pt, c);
    if (!c || !range) return null;
    const selector = buildSelector(elementOf(range.commonAncestorContainer));
    return selector === t.dom.selector ? { range } : { range, moved: { selector, context: contextAround(pt.text, c) } };
  };

  const onThisPage = () => threads.filter((t) => t.dom.url === url);

  let settled = false;
  let lastReport = "";
  const attach = () => {
    if (!document.body) return;
    const pt = pageText();
    const next = new Map<string, Located>();
    const found: string[] = [];
    const missing: string[] = [];
    const moved: { id: string; selector: string; context?: { before: string; after: string } }[] = [];
    for (const t of onThisPage()) {
      const l = locate(t, pt);
      if (!l) {
        missing.push(t.id);
        continue;
      }
      next.set(t.id, l);
      found.push(t.id);
      if (l.moved) moved.push({ id: t.id, ...l.moved });
    }
    located = next;
    watchAreas();
    const report: FromBridge = { type: "attached", url, found, missing, moved, settled };
    const key = JSON.stringify(report);
    if (key !== lastReport) {
      lastReport = key;
      send(report);
    }
    scheduleRender();
  };

  // Marked areas move without a scroll or a window resize too: a panel that
  // grows, a class that opens a sidebar, a transition. Their elements and
  // panels are watched for size; style and class changes anywhere, and
  // transitions ending, repaint (once a frame at most) while there are any.
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => scheduleRender());
  const hasAreas = () => [...located.values()].some((l) => l.el);
  const watchAreas = () => {
    if (!sizes) return;
    sizes.disconnect();
    for (const l of located.values()) for (const el of l.el ? [l.el, ...(l.clips ?? [])] : []) sizes.observe(el);
  };
  const repaintIfAreas = () => {
    if (hasAreas()) scheduleRender();
  };

  let attachTimer = 0;
  const scheduleAttach = (ms = 120) => {
    window.clearTimeout(attachTimer);
    attachTimer = window.setTimeout(attach, ms);
  };

  // Settled: the page has loaded and stopped changing for a moment (or it's
  // been long enough). Only then may a thread that isn't found count as lost.
  let settleTimer = 0;
  let settleBy = Date.now() + SETTLE_MAX_MS;
  const unsettle = () => {
    settled = false;
    settleBy = Date.now() + SETTLE_MAX_MS;
    bumpSettle();
  };
  const bumpSettle = () => {
    if (settled) return;
    window.clearTimeout(settleTimer);
    const wait = Math.max(0, Math.min(SETTLE_MS, settleBy - Date.now()));
    settleTimer = window.setTimeout(() => {
      if (document.readyState !== "complete" && Date.now() < settleBy) return bumpSettle();
      settled = true;
      attach();
    }, wait);
  };

  // ---- drawing: highlights and the overlay ----

  let sheetAdded = false;
  const addSheet = () => {
    if (sheetAdded) return;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(HIGHLIGHT_CSS);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      sheetAdded = true;
    } catch {
      // no constructable style sheets: no highlights
    }
  };

  const paint = (layers: Record<string, Range[]>) => {
    if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") return;
    LAYERS.forEach((name, i) => {
      const ranges = layers[name] ?? [];
      if (ranges.length === 0) return CSS.highlights.delete(name);
      const h = new Highlight(...ranges);
      h.priority = i;
      CSS.highlights.set(name, h);
    });
  };

  let host: HTMLElement | null = null;
  let canvas: HTMLCanvasElement | null = null;
  const overlay = (): HTMLCanvasElement => {
    if (!host) {
      host = document.createElement("roast-overlay");
      const s = host.style;
      for (const [k, v] of [["position", "fixed"], ["inset", "0"], ["z-index", "2147483647"], ["pointer-events", "none"], ["display", "block"]]) s.setProperty(k!, v!, "important");
      const root = host.attachShadow({ mode: "open" });
      canvas = document.createElement("canvas");
      canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;touch-action:none";
      root.append(canvas);
      canvas.addEventListener("pointerdown", onPointerDown);
      canvas.addEventListener("pointermove", onPointerMove);
      canvas.addEventListener("pointerup", onPointerUp);
      canvas.addEventListener("pointercancel", onPointerUp);
    }
    if (!host.isConnected) document.documentElement.append(host);
    return canvas!;
  };
  const setDrawing = () => {
    const drawing = tool !== "text" && !interact;
    if (!drawing && !host) return;
    overlay();
    grabbing = false;
    host!.style.setProperty("pointer-events", drawing ? "auto" : "none", "important");
    canvas!.style.cursor = drawing ? "crosshair" : "";
  };

  /** Marks being drawn for a new comment, in document pixels. */
  let pending: Stroke[] = [];
  let current: Stroke | null = null;
  /** The selection whose comment box is open: drawn as pending once the real selection goes. */
  let held: Range | null = null;

  const boxOf = (r: DOMRect): Box => ({ x: r.left, y: r.top, w: r.width, h: r.height });
  /** A marked area now: the element's frame (scrolled with it), the area's box in it, and what its panels show (null: none of it). */
  const areaNow = (t: BridgeThread, l: Located): { frame: Box; box: Box; clip: Box | null } => {
    const frame = frameOf(l.el!, t.scroll);
    const rect = t.rect!;
    const box = { x: frame.x + rect.x * frame.w, y: frame.y + rect.y * frame.h, w: rect.w * frame.w, h: rect.h * frame.h };
    return { frame, box, clip: clipBox(l.clips) };
  };
  /** The part of a marked area you can see (or all of it when none is, so the tab can still find it). */
  const shownBox = (a: ReturnType<typeof areaNow>): Box => (a.clip && intersect(a.box, a.clip)) || a.box;

  const drawCanvas = () => {
    const areas = hidden ? [] : onThisPage().filter((t) => t.rect && located.get(t.id)?.el);
    if (!host && areas.length === 0 && pending.length === 0 && !current) return;
    const c = overlay();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const t of areas) {
      const a = areaNow(t, located.get(t.id)!);
      const moving = dragged?.id === t.id ? dragged.strokes : null;
      if (!a.clip && !moving) continue; // its panel is scrolled (or the page is) past it
      const focused = t.id === focusId;
      const faint = t.state === "resolved" && !focused;
      ctx.save();
      if (a.clip && !moving) {
        ctx.beginPath();
        ctx.rect(a.clip.x, a.clip.y, a.clip.w, a.clip.h);
        ctx.clip();
      }
      ctx.globalAlpha = focused ? 1 : faint ? 0.35 : 0.8;
      ctx.save();
      let b = a.box;
      if (moving) {
        // Being dragged: where the pointer has it, its box around its marks.
        ctx.translate(-window.scrollX, -window.scrollY);
        for (const s of moving) renderStroke(ctx, s, 1);
        const m = marksBounds(moving);
        if (m) b = { x: m.x0 - window.scrollX, y: m.y0 - window.scrollY, w: m.x1 - m.x0, h: m.y1 - m.y0 };
      } else {
        ctx.translate(a.frame.x, a.frame.y);
        for (const s of t.marks ?? []) renderStroke(ctx, s, a.frame.w);
      }
      ctx.restore();
      ctx.setLineDash(focused ? [] : [5, 4]);
      ctx.lineWidth = focused ? 2.5 : 1.5;
      ctx.strokeStyle = faint ? "rgb(105 108 119)" : "#c18401";
      ctx.strokeRect(b.x - 1, b.y - 1, b.w + 2, b.h + 2);
      ctx.restore();
    }
    ctx.save();
    ctx.translate(-window.scrollX, -window.scrollY);
    for (const s of pending) renderStroke(ctx, s, 1);
    if (current) renderStroke(ctx, current, 1);
    ctx.restore();
  };

  let lastRects = "";
  const postRects = () => {
    const rects: Record<string, Box[]> = {};
    for (const t of onThisPage()) {
      const l = located.get(t.id);
      if (!l) continue;
      if (l.el && t.rect) rects[t.id] = [shownBox(areaNow(t, l))];
      else if (l.range) rects[t.id] = [...l.range.getClientRects()].slice(0, MAX_BOXES).map(boxOf);
    }
    let pendingBox: Box | null = null;
    if (held) {
      const list = held.getClientRects();
      const last = list[list.length - 1];
      if (last) pendingBox = boxOf(last);
    } else if (pending.length) pendingBox = pendingArea()?.box ?? null;
    const key = JSON.stringify([rects, pendingBox]);
    if (key === lastRects) return;
    lastRects = key;
    send({ type: "rects", rects, pending: pendingBox });
  };

  let frame = 0;
  const render = () => {
    frame = 0;
    const mine = hidden ? [] : onThisPage();
    paint(buildLayers(mine,(t) => (t.rect ? null : (located.get(t.id)?.range ?? null)), focusId, held));
    drawCanvas();
    postRects();
  };
  const scheduleRender = () => {
    if (!frame) frame = requestAnimationFrame(render);
  };

  // ---- selecting text ----

  const isOverlay = (n: Node | null) => !!n && !!host && (n === host || host.contains(n));

  const readSelection = () => {
    if (tool !== "text" || interact) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!document.body?.contains(range.commonAncestorContainer) || isOverlay(range.commonAncestorContainer)) return;
    const pt = pageText();
    let s = offsetOf(pt, range.startContainer, range.startOffset);
    let e = offsetOf(pt, range.endContainer, range.endOffset);
    while (s < e && /\s/.test(pt.text[s]!)) s++;
    while (e > s && /\s/.test(pt.text[e - 1]!)) e--;
    const quote = (s < e ? flat(pt.text.slice(s, e)) : flat(sel.toString())).slice(0, MAX_QUOTE);
    if (!quote) return;
    const holder = elementOf(range.commonAncestorContainer);
    const anchor: PageAnchor = { quote, dom: { url, selector: buildSelector(holder), context: contextAround(pt.text, { start: s, end: e }) } };
    const list = range.getClientRects();
    const last = list[list.length - 1] ?? range.getBoundingClientRect();
    held = null;
    pending = [];
    selected = range.cloneRange();
    send({ type: "selection", anchor, box: boxOf(last) });
  };
  /** The selection last reported. */
  let selected: Range | null = null;

  document.addEventListener("mouseup", () => window.setTimeout(readSelection, 0), true);
  document.addEventListener("keyup", (e) => e.shiftKey && readSelection(), true);
  document.addEventListener("selectionchange", () => {
    const sel = window.getSelection();
    if ((!sel || sel.isCollapsed) && selected && !held) {
      selected = null;
      send({ type: "selection-clear" });
    }
  });

  // ---- clicking a thread ----

  const inBox = (b: Box, x: number, y: number) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  document.addEventListener("click", (e) => {
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    if (tool !== "text" || interact || hidden) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    let best: string | null = null;
    let bestArea = Infinity;
    for (const t of onThisPage()) {
      const l = located.get(t.id);
      let boxes: Box[] = [];
      if (l?.el && t.rect) {
        const a = areaNow(t, l);
        const seen = a.clip && intersect(a.box, a.clip);
        if (seen) boxes = [seen];
      } else if (l?.range) boxes = [...l.range.getClientRects()].map(boxOf);
      for (const b of boxes) {
        if (!inBox(b, e.clientX, e.clientY) || b.w * b.h >= bestArea) continue;
        best = t.id;
        bestArea = b.w * b.h;
      }
    }
    if (best) send({ type: "open", id: best, x: e.clientX, y: e.clientY });
  });

  // ---- moving marks: press on a mark's line and drag ----
  // As on PDF pages and images (pdf/PdfView, image/ImageView): the marks you're drawing for a
  // new comment, and the marks of your comments still all drafts, resolved or
  // not. A press on a mark's line grabs it, in any tool; a press that doesn't
  // move opens the thread. In the text tool the overlay lets presses through,
  // so it takes them only while the pointer is over a mark you can move.

  /** A mark being dragged: whose (null: the comment you're drawing), which stroke, its marks before, from where. */
  let grab: { id: string | null; strokeId: string; from: { x: number; y: number }; moved: boolean } | null = null;
  /** A thread's marks while you drag one of them (document pixels). */
  let dragged: { id: string; strokes: Stroke[] } | null = null;
  /** The click that ends a press on a mark isn't a click on the page. */
  let swallowClick = false;
  /** The overlay takes presses in the text tool: the pointer is over a mark you can move. */
  let grabbing = false;

  /** A thread's marks in document pixels, from where its element is now. */
  const strokesInPage = (t: BridgeThread, l: Located): Stroke[] => {
    const f = areaNow(t, l).frame;
    return (t.marks ?? []).map((s) => ({ ...s, size: s.size * f.w, points: s.points.map((p) => ({ ...p, x: f.x + p.x * f.w + window.scrollX, y: f.y + p.y * f.w + window.scrollY })) }));
  };

  /** The mark you can move under a point (viewport pixels): the ones you're drawing first, then your draft comments'. */
  const markAt = (x: number, y: number): { id: string | null; stroke: Stroke } | null => {
    if (interact) return null; // the page's own presses
    const p = { x: x + window.scrollX, y: y + window.scrollY };
    const mine = strokeAt(pending, p, GRAB_PX);
    if (mine) return { id: null, stroke: mine };
    if (hidden) return null; // hidden marks can't be grabbed
    for (const t of onThisPage()) {
      const l = located.get(t.id);
      if (!t.movable || !t.rect || !l?.el) continue;
      const a = areaNow(t, l);
      if (!a.clip || !inBox(a.clip, x, y)) continue;
      const s = strokeAt(strokesInPage(t, l), p, GRAB_PX);
      if (s) return { id: t.id, stroke: s };
    }
    return null;
  };

  const shift = (strokes: Stroke[], id: string, dx: number, dy: number) => strokes.map((s) => (s.id === id ? { ...s, points: s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) } : s));

  // Over a mark you can move: a move cursor (and, in the text tool, the overlay takes the press).
  document.addEventListener(
    "pointermove",
    (e) => {
      if (grab || current || e.buttons) return;
      const over = markAt(e.clientX, e.clientY) !== null;
      if ((tool === "text" || interact) && over !== grabbing) {
        grabbing = over;
        overlay();
        host!.style.setProperty("pointer-events", over ? "auto" : "none", "important");
      }
      if (canvas) canvas.style.cursor = over ? "move" : tool === "text" || interact ? "" : "crosshair";
    },
    { capture: true, passive: true },
  );

  // ---- drawing marks (and grabbing them) ----

  let drawingId = 0;
  function onPointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const hit = markAt(e.clientX, e.clientY);
    if (hit) {
      e.preventDefault();
      e.stopPropagation();
      window.getSelection()?.removeAllRanges();
      canvas!.setPointerCapture(e.pointerId);
      grab = { id: hit.id, strokeId: hit.stroke.id, from: { x: e.clientX, y: e.clientY }, moved: false };
      return;
    }
    if (tool === "text" || interact) {
      // The pointer left the mark before the press: let the page have the next one.
      grabbing = false;
      host?.style.setProperty("pointer-events", "none", "important");
      return;
    }
    e.preventDefault();
    held = null;
    canvas!.setPointerCapture(e.pointerId);
    const p = { x: e.clientX + window.scrollX, y: e.clientY + window.scrollY, pressure: e.pressure || 0.5 };
    current = { id: `w${Date.now().toString(36)}${++drawingId}`, tool, points: [p], color, size: STROKE_PX };
    scheduleRender();
  }
  function onPointerMove(e: PointerEvent) {
    if (grab) {
      if (!grab.moved && Math.hypot(e.clientX - grab.from.x, e.clientY - grab.from.y) < 3) return;
      grab.moved = true;
      const dx = e.clientX - grab.from.x;
      const dy = e.clientY - grab.from.y;
      grab.from = { x: e.clientX, y: e.clientY };
      if (grab.id === null) pending = shift(pending, grab.strokeId, dx, dy);
      else {
        const t = onThisPage().find((x) => x.id === grab!.id);
        const l = t && located.get(t.id);
        if (!t || !l) return;
        dragged = { id: t.id, strokes: shift(dragged?.id === t.id ? dragged.strokes : strokesInPage(t, l), grab.strokeId, dx, dy) };
      }
      scheduleRender();
      return;
    }
    if (!current) return;
    const p = { x: e.clientX + window.scrollX, y: e.clientY + window.scrollY, pressure: e.pressure || 0.5 };
    current = { ...current, points: current.tool === "pen" ? [...current.points, p] : [current.points[0]!, p] };
    scheduleRender();
  }
  function onPointerUp(e: PointerEvent) {
    if (grab) {
      const g = grab;
      grab = null;
      swallowClick = true;
      window.setTimeout(() => (swallowClick = false), 0);
      if (!g.moved) {
        // A press on a draft comment's mark that didn't move: open its thread.
        if (g.id) send({ type: "open", id: g.id, x: e.clientX, y: e.clientY });
        return;
      }
      if (g.id === null) {
        const area = pendingArea();
        if (area) sendArea(area);
      } else if (dragged?.id === g.id) {
        const area = areaFor(dragged.strokes);
        const t = threads.find((x) => x.id === g.id);
        if (area && t) {
          // Show it where you dropped it now; the tab sends the new anchor on.
          Object.assign(t, { dom: area.anchor.dom, rect: area.anchor.rect, marks: area.anchor.marks, scroll: area.anchor.scroll, quote: area.anchor.quote });
          if (!area.anchor.scroll) delete t.scroll;
          send({ type: "moved", id: g.id, anchor: area.anchor });
          // Then its picture, once the page has taken one (the same anchor, with it).
          const id = g.id;
          const strokes = dragged.strokes;
          void snapshotArea(area.el, area.box, strokes, isOverlay).then((picture) => {
            if (picture) send({ type: "moved", id, anchor: area.anchor, picture });
          });
        }
        dragged = null;
        attach();
      }
      scheduleRender();
      return;
    }
    const stroke = current;
    current = null;
    if (!stroke) return;
    const a = stroke.points[0]!;
    const b = stroke.points[stroke.points.length - 1]!;
    if (stroke.points.length < 2 || Math.hypot(b.x - a.x, b.y - a.y) < 4) {
      scheduleRender();
      return;
    }
    pending = [...pending, stroke];
    const area = pendingArea();
    if (area) sendArea(area);
    scheduleRender();
  }

  /** The element around a box (viewport pixels): the smallest one under its middle that holds it all. */
  const elementAround = (b: Box): Element => {
    const was = host?.style.getPropertyValue("pointer-events");
    host?.style.setProperty("pointer-events", "none", "important");
    let el = document.elementFromPoint(b.x + b.w / 2, b.y + b.h / 2);
    if (host && was) host.style.setProperty("pointer-events", was, "important");
    while (el && el !== document.body && el !== document.documentElement) {
      const r = el.getBoundingClientRect();
      if (r.left <= b.x + 2 && r.top <= b.y + 2 && r.right >= b.x + b.w - 2 && r.bottom >= b.y + b.h - 2) return el;
      el = el.parentElement;
    }
    return document.documentElement;
  };

  /** The page's text inside a box (viewport pixels). */
  const textIn = (b: Box): string => {
    const parts: string[] = [];
    for (const e of pageText().nodes) {
      if (!e.node.data.trim()) continue;
      const r = document.createRange();
      r.selectNodeContents(e.node);
      const hit = [...r.getClientRects()].some((c) => inBox(b, c.left + c.width / 2, c.top + c.height / 2));
      if (hit) parts.push(e.node.data);
      if (parts.join(" ").length > MAX_AREA_TEXT) break;
    }
    return flat(parts.join(" ")).slice(0, MAX_AREA_TEXT);
  };

  const q = (n: number) => Math.round(n * 1e4) / 1e4;
  const pendingArea = () => areaFor(pending);

  // The area being drawn goes to the tab at once; its picture follows once the
  // marks have stopped changing for a moment (each change numbers the area anew).
  let areaSeq = 0;
  let pictureTimer = 0;
  const sendArea = (area: Area) => {
    const seq = ++areaSeq;
    send({ type: "area", anchor: area.anchor, box: area.box, seq });
    window.clearTimeout(pictureTimer);
    pictureTimer = window.setTimeout(() => {
      const strokes = pending;
      const now = areaFor(strokes) ?? area; // where it is on screen now (the page may have scrolled)
      void snapshotArea(now.el, now.box, strokes, isOverlay).then((picture) => {
        if (picture && seq === areaSeq && strokes === pending) send({ type: "picture", seq, picture });
      });
    }, 200);
  };
  /** The marked area for marks in document pixels: its anchor (element, box on it, marks on it, text inside) and its box on screen. */
  const areaFor = (strokes: Stroke[]): Area | null => {
    const bounds = marksBounds(strokes);
    if (!bounds) return null;
    const box: Box = { x: bounds.x0 - window.scrollX, y: bounds.y0 - window.scrollY, w: bounds.x1 - bounds.x0, h: bounds.y1 - bounds.y0 };
    const el = elementAround(box);
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    const x = clamp((box.x - r.left) / r.width);
    const y = clamp((box.y - r.top) / r.height);
    const rect = { x: q(x), y: q(y), w: q(Math.max(1e-4, clamp((box.x + box.w - r.left) / r.width) - x)), h: q(Math.max(1e-4, clamp((box.y + box.h - r.top) / r.height) - y)) };
    if (rect.x + rect.w > 1) rect.w = q(1 - rect.x);
    if (rect.y + rect.h > 1) rect.h = q(1 - rect.y);
    // The marks, in widths of the element from its top-left corner, thinned so the anchor stays small.
    const marks: Stroke[] = strokes.map((s) => {
      const step = Math.max(1, Math.ceil(s.points.length / 120));
      const pts = s.points.filter((_, i) => i % step === 0 || i === s.points.length - 1);
      return {
        ...s,
        size: q(s.size / r.width),
        points: pts.map((p) => ({ x: q((p.x - window.scrollX - r.left) / r.width), y: q((p.y - window.scrollY - r.top) / r.width), ...(p.pressure !== undefined ? { pressure: q(p.pressure) } : {}) })),
      };
    });
    const anchor: PageAnchor = { quote: textIn(box), dom: { url, selector: buildSelector(el) }, rect, marks };
    // An element that scrolls its own content: where it was scrolled to, so the marks follow the content.
    const own = ownScroll(el);
    if (own.x || own.y) anchor.scroll = { x: Math.round(own.x), y: Math.round(own.y) };
    return { anchor, box, el };
  };

  // ---- the frame's own history: back, forward ----
  // Through the Navigation API where there is one: it moves this frame only
  // and says whether there's a page before and after (history.go can't tell,
  // and moves the tab's joint history). Written for roast.

  interface NavResult {
    committed: Promise<unknown>;
    finished: Promise<unknown>;
  }
  interface NavLike {
    canGoBack: boolean;
    canGoForward: boolean;
    back(): NavResult;
    forward(): NavResult;
    addEventListener(type: "currententrychange", fn: () => void): void;
  }
  const nav = (window as unknown as { navigation?: NavLike }).navigation;
  const goInHistory = (step: -1 | 1) => {
    if (!nav) return history.go(step);
    try {
      const r = step === -1 ? nav.back() : nav.forward();
      r.committed.catch(() => {});
      r.finished.catch(() => {});
    } catch {
      // nothing there
    }
  };
  const sendHistory = () => {
    if (nav) send({ type: "history", back: !!nav.canGoBack, forward: !!nav.canGoForward });
  };
  nav?.addEventListener("currententrychange", sendHistory);

  // ---- the tab ----

  window.addEventListener("message", (e: MessageEvent) => {
    if (e.source !== window.parent || !parents.includes(e.origin)) return;
    const m = e.data as (ToBridge & { roast?: unknown }) | null;
    if (!m || m.roast !== BRIDGE_TAG) return;
    switch (m.type) {
      case "threads":
        threads = Array.isArray(m.threads) ? m.threads : [];
        focusId = m.focusId ?? null;
        lastReport = "";
        attach();
        return;
      case "tool":
        tool = m.tool;
        color = m.color;
        interact = m.interact === true;
        hidden = m.hidden === true;
        setDrawing();
        scheduleRender();
        return;
      case "go":
        if (m.step === -1 || m.step === 1) goInHistory(m.step);
        return;
      case "hold-selection": {
        if (!selected) return;
        held = selected;
        window.getSelection()?.removeAllRanges();
        scheduleRender();
        return;
      }
      case "clear-pending":
        held = null;
        selected = null;
        pending = [];
        current = null;
        scheduleRender();
        return;
      case "undo":
        undoMark();
        return;
      case "scroll-to":
        if (Number.isFinite(m.x) && Number.isFinite(m.y)) scrollBack(m.x, m.y);
        return;
      case "reveal": {
        const l = located.get(m.id);
        const el = l?.el ?? (l?.range ? elementOf(l.range.startContainer) : null);
        el?.scrollIntoView({ block: "center", behavior: "smooth" });
        return;
      }
    }
  });

  // ---- keys: a tool's letter typed in the page goes to the tab ----
  // In Interact the page has its keys first: a letter goes to the tab only
  // when the page didn't use it (no handler cancelled it or stopped it on its
  // way up to the window), after every handler had its turn; Escape stays
  // the page's. Adapted from Plannotator's bridge-script.ts (offerUnusedEscape,
  // offerStepKey). Copyright (c) backnotprop and Plannotator contributors.
  // Licence: MIT OR Apache-2.0.

  /** Takes back the last stroke of the marks under way (the dock's Undo, Cmd/Ctrl+Z). */
  function undoMark() {
    pending = pending.slice(0, -1);
    if (pending.length === 0) send({ type: "area-clear" });
    else {
      const area = pendingArea();
      if (area) sendArea(area);
    }
    scheduleRender();
  }

  /** The last keydown that bubbled up to the window. */
  let reachedWindow: KeyboardEvent | null = null;
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      const t = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
      const tag = t?.tagName ?? "";
      const typing = !!t?.isContentEditable || tag === "TEXTAREA" || tag === "SELECT" || (tag === "INPUT" && !["button", "checkbox", "radio", "submit", "reset", "range", "color", "file"].includes((t as HTMLInputElement).type));
      // ⌘↵ / Ctrl+Enter: the tab's Submit (it decides which modifier counts). In Interact, or
      // typing in the page's own field, only when the page didn't use it; else at once.
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        if (e.repeat) return;
        const key = { type: "key", key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey } as const;
        if (interact || typing) window.setTimeout(() => reachedWindow === e && !e.defaultPrevented && send(key), 0);
        else {
          e.preventDefault();
          send(key);
        }
        return;
      }
      if (typing) return;
      // Cmd/Ctrl+Z takes back a mark under way (not in Interact: the page's own undo).
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "z" || e.code === "KeyZ")) {
        if (!interact && pending.length > 0) {
          e.preventDefault();
          undoMark();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const letter = /^[a-z]$/i.test(e.key) || (e.key.length === 1 && /^Key[A-Z]$/.test(e.code));
      if (interact) {
        if (letter) window.setTimeout(() => reachedWindow === e && !e.defaultPrevented && send({ type: "key", key: e.key, code: e.code }), 0);
        return;
      }
      if (e.key === "Escape" || letter) send({ type: "key", key: e.key, code: e.code });
    },
    true,
  );
  window.addEventListener("keydown", (e) => (reachedWindow = e));

  // ---- where the page is ----

  const moved = () => {
    const next = pageUrlOf(location);
    if (next === url) return;
    url = next;
    located = new Map();
    held = null;
    selected = null;
    pending = [];
    send({ type: "nav", url });
    unsettle();
    scheduleAttach(0);
  };
  for (const name of ["pushState", "replaceState"] as const) {
    const original = history[name];
    history[name] = function (this: History, ...args: Parameters<History["pushState"]>) {
      const result = original.apply(this, args);
      queueMicrotask(moved);
      return result;
    };
  }
  window.addEventListener("popstate", moved);
  window.addEventListener("hashchange", moved);

  const begin = () => {
    addSheet();
    new MutationObserver(() => {
      bumpSettle();
      scheduleAttach();
    }).observe(document.body ?? document.documentElement, { childList: true, subtree: true, characterData: true });
    new MutationObserver(repaintIfAreas).observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ["style", "class", "hidden", "open"] });
    attach();
    bumpSettle();
  };
  for (const name of ["transitionend", "animationend"]) window.addEventListener(name, repaintIfAreas, { passive: true, capture: true });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", begin, { once: true });
  else begin();
  window.addEventListener("load", bumpSettle);
  window.addEventListener("scroll", scheduleRender, { passive: true, capture: true });
  window.addEventListener("resize", scheduleRender, { passive: true });
  window.addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    send({ type: "ready", url, title: document.title, scroll: scrollNow() });
    sendHistory();
  });
  send({ type: "ready", url, title: document.title, scroll: scrollNow() });
  sendHistory();

  // ---- the page's scroll: the tab keeps it, and asks for it back when it loads the frame again ----

  function scrollNow(): { x: number; y: number } {
    return { x: Math.round(window.scrollX), y: Math.round(window.scrollY) };
  }
  /** Set while the scroll is being put back: what it passes through isn't reported. */
  let restoring: ((report: boolean) => void) | null = null;
  let scrollTimer = 0;
  window.addEventListener(
    "scroll",
    () => {
      if (restoring) return;
      window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(() => send({ type: "scroll", url, ...scrollNow() }), 150);
    },
    { passive: true },
  );

  /** Scrolls to (x, y), again and again while the page settles (it may still be drawing), until you take over or 2 s pass. */
  function scrollBack(x: number, y: number) {
    restoring?.(false);
    const started = performance.now();
    let timer = 0;
    const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const onInput = () => stop(true);
    const stop = (report: boolean) => {
      if (restoring !== stop) return;
      restoring = null;
      window.clearTimeout(timer);
      for (const type of events) window.removeEventListener(type, onInput, { capture: true });
      if (report) send({ type: "scroll", url, ...scrollNow() });
    };
    /** Got there once: from then on, a scroll that isn't ours (the page's own script, a jump to a link) wins. */
    let reached = false;
    const there = () => Math.abs(window.scrollX - x) < 2 && Math.abs(window.scrollY - y) < 2;
    const step = () => {
      if (reached && !there()) return stop(true);
      window.scrollTo({ left: x, top: y, behavior: "instant" });
      reached ||= there();
      if (performance.now() - started > 2000) stop(true);
      else timer = window.setTimeout(step, 100);
    };
    for (const type of events) window.addEventListener(type, onInput, { capture: true, passive: true });
    restoring = stop;
    step();
  }
}
