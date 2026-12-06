// A picture of a marked area of a web page, taken by the bridge inside the
// page (the tab can't read another origin's pixels). Best effort: the part of
// the page around the area is copied with its computed styles inlined, put
// in an SVG <foreignObject>, drawn to a canvas, cropped, and the marks drawn
// on top: a PNG data URL, as the PDF view makes (marks/area.ts makePicture).
//
// Same-origin images, canvases, background images and web fonts are inlined
// as data URLs (an SVG drawn as an image loads nothing). A cross-origin one
// that won't come over CORS is left blank. When the browser won't draw it or
// read it back (a tainted canvas, a timeout, a page too big), there's no
// picture: the comment goes without one, as before. Written for roast: no
// dependency, and Plannotator has no DOM snapshot to copy.

import { renderStroke } from "../components/marks/render.ts";
import type { Stroke } from "../components/marks/types.ts";
import type { Box } from "./protocol.ts";

/** Room around the marked area, CSS pixels. (marks/area.ts's PICTURE_PAD_PX.) */
const PAD = 12;
/** Longest side of the picture, and its size limit. (marks/area.ts's.) */
const MAX_SIDE = 2000;
const MAX_BYTES = 2 * 1024 * 1024;
/** Copying more elements than this isn't worth it: no picture. */
const MAX_ELEMENTS = 1500;
/** ...or copying them for longer than this (it holds up the page). */
const COPY_MS = 800;
/** Images, backgrounds and fonts inlined at most, and their bytes in all. */
const MAX_INLINED = 40;
const MAX_INLINED_BYTES = 8 * 1024 * 1024;
/** Give up after this long. */
const TIME_MS = 4000;

const SKIP = new Set(["SCRIPT", "NOSCRIPT", "TEMPLATE", "LINK", "META", "STYLE", "BASE", "TITLE", "HEAD"]);
const XHTML = "http://www.w3.org/1999/xhtml";

/**
 * A PNG data URL of `area` (viewport pixels) with `strokes` (document pixels)
 * drawn on it, copied from `el` (the element around the area); undefined when
 * it can't be made. `skip`: elements left out (the bridge's own overlay).
 */
export async function snapshotArea(el: Element, area: Box, strokes: readonly Stroke[], skip: (el: Element) => boolean): Promise<string | undefined> {
  let timer = 0;
  try {
    return await Promise.race([
      take(el, area, strokes, skip),
      new Promise<undefined>((resolve) => {
        timer = window.setTimeout(() => resolve(undefined), TIME_MS);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    window.clearTimeout(timer);
  }
}

const intersects = (a: Box, b: DOMRect) => b.right >= a.x && b.left <= a.x + a.w && b.bottom >= a.y && b.top <= a.y + a.h;

/** The url(…)s in a style value. */
const URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/g;

async function take(el: Element, area: Box, strokes: readonly Stroke[], skip: (el: Element) => boolean): Promise<string | undefined> {
  const root = el === document.documentElement ? document.body : el;
  if (!root) return undefined;
  const rootBox = root.getBoundingClientRect();
  if (rootBox.width < 1 || rootBox.height < 1) return undefined;
  // What the picture shows: the area and a little around it, within the element.
  const x0 = Math.max(rootBox.left, area.x - PAD);
  const y0 = Math.max(rootBox.top, area.y - PAD);
  const x1 = Math.min(rootBox.right, area.x + area.w + PAD);
  const y1 = Math.min(rootBox.bottom, area.y + area.h + PAD);
  if (x1 - x0 < 1 || y1 - y0 < 1) return undefined;
  const crop: Box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };

  let count = 0;
  const copyBy = performance.now() + COPY_MS;
  const styled: { el: Element; style: string }[] = [];
  const urls = new Map<string, string | null>();
  const families = new Set<string>();

  // Only what the copy needs written down: a value the element's tag has by
  // default anyway, and that its parent has too (so inheriting it is no
  // different), is left out. (The root keeps everything.)
  const defaults = new Map<string, Map<string, string>>();
  let sandbox: ShadowRoot | null = null;
  const defaultsFor = (ns: string | null, name: string): Map<string, string> => {
    const key = `${ns} ${name}`;
    let d = defaults.get(key);
    if (d) return d;
    if (!sandbox) {
      const host = document.createElement("roast-snapshot");
      host.style.setProperty("display", "none", "important");
      document.documentElement.append(host);
      sandbox = host.attachShadow({ mode: "open" });
      const wrap = document.createElement("div");
      wrap.style.cssText = "all:initial";
      sandbox.append(wrap);
    }
    const probe = document.createElementNS(ns ?? XHTML, name);
    sandbox.firstElementChild!.append(probe);
    const cs = getComputedStyle(probe);
    d = new Map();
    for (let i = 0; i < cs.length; i++) d.set(cs[i]!, cs.getPropertyValue(cs[i]!));
    probe.remove();
    defaults.set(key, d);
    return d;
  };

  const styleOf = (cs: CSSStyleDeclaration, extra = "", parent?: CSSStyleDeclaration, d?: Map<string, string>): string => {
    let s = "";
    for (let i = 0; i < cs.length; i++) {
      const p = cs[i]!;
      const v = cs.getPropertyValue(p);
      if (parent && d && d.get(p) === v && parent.getPropertyValue(p) === v) continue;
      if (v.includes("url(")) for (const m of v.matchAll(URL_RE)) noteUrl(m[1] ?? m[2] ?? m[3] ?? "");
      s += `${p}:${v};`;
    }
    for (const f of cs.fontFamily.split(",")) families.add(f.trim().replace(/^["']|["']$/g, "").toLowerCase());
    return s + extra;
  };
  const noteUrl = (u: string) => {
    if (u && !u.startsWith("data:") && !urls.has(u)) urls.set(u, null);
  };

  /** A pseudo-element with plain text content (an icon, a bullet, a label), as a span. */
  const pseudo = (src: Element, which: "::before" | "::after", parent: CSSStyleDeclaration): Element | null => {
    const cs = getComputedStyle(src, which);
    const m = /^"((?:[^"\\]|\\.)*)"$/.exec(cs.content);
    if (!m || cs.display === "none") return null;
    const span = document.createElementNS(XHTML, "span");
    span.textContent = m[1]!.replace(/\\(.)/g, "$1");
    styled.push({ el: span, style: styleOf(cs, "", parent, defaultsFor(XHTML, "span")) });
    return span;
  };

  const copy = (src: Element, parent?: CSSStyleDeclaration): Element | null => {
    const top = !parent;
    if (SKIP.has(src.tagName) || skip(src)) return null;
    if (++count > MAX_ELEMENTS || performance.now() > copyBy) throw new Error("too big");
    const cs = getComputedStyle(src);
    if (cs.display === "none") return null;
    const tag = src.tagName;
    let out: Element;
    if (tag === "IFRAME" || tag === "OBJECT" || tag === "EMBED") out = document.createElementNS(XHTML, "div");
    else if (tag === "CANVAS" || tag === "VIDEO") {
      out = document.createElementNS(XHTML, "img");
      const data = pixels(src as HTMLCanvasElement | HTMLVideoElement);
      if (data) out.setAttribute("src", data);
    } else {
      out = src.cloneNode(false) as Element;
      for (const a of [...out.attributes]) if (/^on/i.test(a.name) || a.name === "srcset" || a.name === "style" || a.name === "loading") out.removeAttribute(a.name);
    }
    // Where the root sits in the picture is the crop's business, not its own margins and offsets.
    const fix = top ? "margin:0;position:relative;inset:auto;transform:none;translate:none;rotate:none;scale:none;" : "";
    styled.push({ el: out, style: styleOf(cs, fix, parent, parent && defaultsFor(out.namespaceURI, out.localName)) });

    if (tag === "IMG") {
      out.removeAttribute("src");
      const data = pixels(src as HTMLImageElement);
      if (data) out.setAttribute("src", data);
      return out;
    }
    if (tag === "INPUT") {
      const input = src as HTMLInputElement;
      if (input.type === "checkbox" || input.type === "radio") {
        if (input.checked) out.setAttribute("checked", "");
        else out.removeAttribute("checked");
      } else out.setAttribute("value", input.value);
      return out;
    }
    if (tag === "TEXTAREA") {
      out.textContent = (src as HTMLTextAreaElement).value;
      return out;
    }
    // A panel scrolled inside: its content, moved by how far it's scrolled.
    const sx = src === document.scrollingElement ? 0 : src.scrollLeft;
    const sy = src === document.scrollingElement ? 0 : src.scrollTop;
    const before = pseudo(src, "::before", cs);
    if (before) out.append(before);
    for (const n of src.childNodes) {
      let child: Node | null = null;
      if (n.nodeType === Node.TEXT_NODE) {
        child = document.createTextNode((n as Text).data);
        if (sx || sy) {
          const span = document.createElementNS(XHTML, "span");
          span.setAttribute("style", `position:relative;left:${-sx}px;top:${-sy}px`);
          span.append(child);
          child = span;
        }
      } else if (n.nodeType === Node.ELEMENT_NODE) {
        const e = n as Element;
        const ccs = getComputedStyle(e);
        // A block well outside the picture: its box only (its size is in its style), not what's in it.
        const far = /^(block|flex|grid|flow-root|list-item|table)$/.test(ccs.display) && !intersects({ x: crop.x - 4, y: crop.y - 4, w: crop.w + 8, h: crop.h + 8 }, e.getBoundingClientRect());
        if (far) {
          if (SKIP.has(e.tagName) || skip(e)) continue;
          if (++count > MAX_ELEMENTS || performance.now() > copyBy) throw new Error("too big");
          const shell = document.createElementNS(e.namespaceURI ?? XHTML, e.localName);
          styled.push({ el: shell, style: styleOf(ccs, "", cs, defaultsFor(shell.namespaceURI, shell.localName)) });
          child = shell;
        } else child = copy(e, cs);
        if (child && (sx || sy)) shiftBy(child as Element, ccs, sx, sy);
      }
      if (child) out.append(child);
    }
    const after = pseudo(src, "::after", cs);
    if (after) out.append(after);
    return out;
  };

  let clone: Element | null;
  try {
    clone = copy(root);
  } finally {
    (sandbox as ShadowRoot | null)?.host.remove();
  }
  if (!clone) return undefined;

  // Images in styles (backgrounds, masks, list markers) and fonts, inlined.
  const budget = { left: MAX_INLINED, bytes: MAX_INLINED_BYTES };
  await Promise.all([...urls.keys()].map(async (u) => urls.set(u, await asDataUrl(u, budget))));
  for (const s of styled) {
    const style = s.style.includes("url(") ? s.style.replace(URL_RE, (_m, a, b, c) => {
      const data = urls.get(a ?? b ?? c ?? "");
      return data ? `url("${data}")` : "none";
    }) : s.style;
    s.el.setAttribute("style", style + (s.el.getAttribute("style") ?? "")); // after the computed style: a scrolled panel's shift
  }
  const fonts = await fontFaces(families, budget);

  const W = rootBox.width;
  const H = rootBox.height;
  const holder = document.createElementNS(XHTML, "div");
  holder.setAttribute("style", `width:${W}px;height:${H}px;overflow:hidden`);
  if (fonts) {
    const style = document.createElementNS(XHTML, "style");
    style.textContent = fonts;
    holder.append(style);
  }
  holder.append(clone);
  const body = new XMLSerializer().serializeToString(holder);
  const vx = crop.x - rootBox.left;
  const vy = crop.y - rootBox.top;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${crop.w}" height="${crop.h}" viewBox="${vx} ${vy} ${crop.w} ${crop.h}"><foreignObject x="0" y="0" width="${W}" height="${H}">${body}</foreignObject></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();

  const background = backgroundOf(root);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  for (let k = Math.min(dpr, MAX_SIDE / Math.max(crop.w, crop.h)); k > 0.05; k *= 0.7) {
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(crop.w * k));
    out.height = Math.max(1, Math.round(crop.h * k));
    const ctx = out.getContext("2d");
    if (!ctx) return undefined;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(img, 0, 0, out.width, out.height);
    ctx.scale(out.width / crop.w, out.height / crop.h);
    ctx.translate(-(crop.x + window.scrollX), -(crop.y + window.scrollY));
    for (const s of strokes) renderStroke(ctx, s, 1);
    const url = out.toDataURL("image/png"); // throws on a tainted canvas
    if (((url.length - 22) * 3) / 4 <= MAX_BYTES) return url;
  }
  return undefined;
}

/** Moves a copied child of a scrolled panel by the panel's scroll offset. */
function shiftBy(child: Element, cs: CSSStyleDeclaration, sx: number, sy: number): void {
  const px = (v: string) => (v.endsWith("px") ? parseFloat(v) : 0);
  let extra: string;
  if (cs.position === "static") extra = `position:relative;left:${-sx}px;top:${-sy}px;`;
  else if (cs.position === "relative" || cs.position === "absolute") extra = `left:${px(cs.left) - sx}px;top:${px(cs.top) - sy}px;`;
  else return; // fixed and sticky: they don't scroll with the panel
  child.setAttribute("style", (child.getAttribute("style") ?? "") + extra);
}

/** A same-origin (or CORS-clean) image, canvas or video frame as a PNG data URL; null when the browser won't give its pixels. */
function pixels(src: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement): string | null {
  try {
    if (src instanceof HTMLCanvasElement) return src.width && src.height ? src.toDataURL("image/png") : null;
    const w = src instanceof HTMLImageElement ? src.naturalWidth : src.videoWidth;
    const h = src instanceof HTMLImageElement ? src.naturalHeight : src.videoHeight;
    if (!w || !h || (src instanceof HTMLImageElement && !src.complete)) return null;
    const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  } catch {
    return null; // another origin's pixels
  }
}

/** A file the page can fetch (its own origin, or CORS), as a data URL, within the budget; null when not. */
async function asDataUrl(u: string, budget: { left: number; bytes: number }): Promise<string | null> {
  if (budget.left <= 0) return null;
  budget.left--;
  try {
    const res = await fetch(new URL(u, document.baseURI).href, { credentials: "same-origin", cache: "force-cache" });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (blob.size > budget.bytes) return null;
    budget.bytes -= blob.size;
    return await new Promise<string | null>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/** @font-face rules for the families the copy uses, their files inlined: from the page's own style sheets (others can't be read). */
async function fontFaces(families: Set<string>, budget: { left: number; bytes: number }): Promise<string> {
  const rules: CSSFontFaceRule[] = [];
  const walk = (list: CSSRuleList) => {
    for (const r of list) {
      if (r instanceof CSSFontFaceRule) {
        const family = r.style.getPropertyValue("font-family").trim().replace(/^["']|["']$/g, "").toLowerCase();
        if (families.has(family)) rules.push(r);
      } else if (r instanceof CSSImportRule) {
        try {
          if (r.styleSheet) walk(r.styleSheet.cssRules);
        } catch {
          // another origin's sheet
        }
      } else if ("cssRules" in r) walk((r as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules);
    } catch {
      // another origin's sheet
    }
  }
  const out = await Promise.all(
    rules.slice(0, 12).map(async (r) => {
      const base = r.parentStyleSheet?.href ?? document.baseURI;
      const src = r.style.getPropertyValue("src");
      const urls = [...src.matchAll(URL_RE)].map((m) => m[1] ?? m[2] ?? m[3] ?? "").filter(Boolean);
      const pick = urls.find((u) => /\.woff2(\?|#|$)/i.test(u)) ?? urls[0];
      if (!pick) return "";
      const data = pick.startsWith("data:") ? pick : await asDataUrl(new URL(pick, base).href, budget);
      if (!data) return "";
      let face = `@font-face{src:url("${data}");`;
      for (const p of ["font-family", "font-style", "font-weight", "font-stretch", "unicode-range"]) {
        const v = r.style.getPropertyValue(p);
        if (v) face += `${p}:${v};`;
      }
      return `${face}}`;
    }),
  );
  return out.join("");
}

/** The colour behind the element: its own background, else the nearest one behind it, else white. */
function backgroundOf(el: Element): string {
  for (let e: Element | null = el; e; e = e.parentElement) {
    const c = getComputedStyle(e).backgroundColor;
    if (c && c !== "transparent" && !/rgba\(.*,\s*0\)$/.test(c)) return c;
  }
  return "#ffffff";
}
