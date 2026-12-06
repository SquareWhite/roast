// Adapted from Plannotator: packages/ui/utils/mermaid.ts (the lazy runtime
// slot, MERMAID_CONFIG: strict security, the label pass, `secure` keys, no
// error graphic) and packages/ui/utils/diagram-render.ts (renderMermaidOnce,
// removeMermaidLeftovers, parseDiagramSvg: the svg re-sanitised with DOMPurify
// into a detached fragment, then a scrub).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// roast changes: no theme tokens read off the page; Mermaid's `base` theme
// with `themeVariables` from roast's two palettes (Atom One Light and Atom One
// Dark, as styles.css), picked by the theme on screen (lib/theme.ts); no
// Graphviz, no math, no hit areas, no host slots; renders run one at a time.
//
// This module never imports `mermaid` statically: `import("mermaid")` below is
// the only reference, so the runtime is a separate chunk that a doc with no
// diagram never downloads.

import type { Mermaid, MermaidConfig } from "mermaid";
import DOMPurify from "dompurify";

/** What a label's own HTML may not keep: what navigates or submits when clicked. */
const LABEL_FORBIDDEN_TAGS = ["style", "form", "button", "input", "select", "option", "optgroup", "datalist", "textarea", "map", "area", "base"];
const LABEL_FORBIDDEN_ATTRS = ["action", "formaction", "ping", "target", "usemap", "for", "accesskey"];

/** Mermaid's own secure keys, plus the ones that would let a diagram write CSS (`themeCSS`) or swap the label pass. */
const SECURE = ["secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "maxEdges", "dompurifyConfig", "themeCSS", "fontFamily", "altFontFamily"];

/**
 * A diagram in roast's colours: Atom One Light or Atom One Dark (styles.css).
 * Nodes on a tint of Atom's blue, clusters and notes on its grey and gold,
 * lines in the muted ink; every text on its fill at WCAG AA. Written for roast.
 */
export function mermaidThemeVariables(dark: boolean): Record<string, string | boolean> {
  const p = dark
    ? { bg: "#21252b", fg: "#abb2bf", muted: "#9398a1", node: "#2c3a4d", border: "#61afef", second: "#3a3046", secondBorder: "#c678dd", third: "#2c313a", note: "#44423f", noteBorder: "#e5c07b", line: "#8b919c", label: "#282c34", red: "#e06c75", green: "#98c379" }
    : { bg: "#ffffff", fg: "#383a42", muted: "#696c77", node: "#eaf0fd", border: "#4078f2", second: "#f6e9f6", secondBorder: "#a626a4", third: "#f2f2f3", note: "#f7efde", noteBorder: "#c18401", line: "#696c77", label: "#fafafa", red: "#bd473d", green: "#3a753a" };
  return {
    darkMode: dark,
    background: p.bg,
    fontSize: "14px",
    primaryColor: p.node,
    primaryTextColor: p.fg,
    primaryBorderColor: p.border,
    secondaryColor: p.second,
    secondaryTextColor: p.fg,
    secondaryBorderColor: p.secondBorder,
    tertiaryColor: p.third,
    tertiaryTextColor: p.fg,
    tertiaryBorderColor: p.line,
    mainBkg: p.node,
    nodeBorder: p.border,
    nodeTextColor: p.fg,
    textColor: p.fg,
    titleColor: p.fg,
    lineColor: p.line,
    defaultLinkColor: p.line,
    edgeLabelBackground: p.label,
    clusterBkg: p.third,
    clusterBorder: p.line,
    noteBkgColor: p.note,
    noteTextColor: p.fg,
    noteBorderColor: p.noteBorder,
    actorBkg: p.node,
    actorBorder: p.border,
    actorTextColor: p.fg,
    actorLineColor: p.line,
    signalColor: p.fg,
    signalTextColor: p.fg,
    labelBoxBkgColor: p.third,
    labelBoxBorderColor: p.line,
    labelTextColor: p.fg,
    loopTextColor: p.fg,
    activationBkgColor: p.third,
    activationBorderColor: p.line,
    sequenceNumberColor: p.label,
    labelColor: p.fg,
    altBackground: p.third,
    errorBkgColor: p.bg,
    errorTextColor: p.red,
    git0: p.border,
    git1: p.secondBorder,
    git2: p.green,
    git3: p.noteBorder,
  };
}

export function mermaidConfig(dark: boolean): MermaidConfig {
  return {
    startOnLoad: false,
    securityLevel: "strict",
    dompurifyConfig: { FORBID_TAGS: LABEL_FORBIDDEN_TAGS, FORBID_ATTR: LABEL_FORBIDDEN_ATTRS },
    secure: SECURE,
    // The block shows a failure itself (the source, with a note).
    suppressErrorRendering: true,
    theme: "base",
    themeVariables: mermaidThemeVariables(dark),
    flowchart: { htmlLabels: true, curve: "basis", wrappingWidth: 140 },
    state: { wrappingWidth: 140 },
  };
}

let pending: Promise<Mermaid> | null = null;

/** The runtime, imported on first use. A failed import is forgotten, so the next call tries again. */
export function loadMermaid(): Promise<Mermaid> {
  if (!pending) {
    const attempt = import("mermaid").then(({ default: mermaid }) => mermaid);
    attempt.catch(() => {
      if (pending === attempt) pending = null;
    });
    pending = attempt;
  }
  return pending;
}

let queue: Promise<unknown> = Promise.resolve();
let renders = 0;

export type MermaidResult = { ok: true; svg: SVGSVGElement } | { ok: false; message: string };

/**
 * Renders one diagram. Mermaid's config is global, so renders run one at a
 * time, each with the theme it asks for.
 */
export function renderMermaid(source: string, dark: boolean): Promise<MermaidResult> {
  const run = async (): Promise<MermaidResult> => {
    let mermaid: Mermaid;
    try {
      mermaid = await loadMermaid();
    } catch {
      return { ok: false, message: "The diagram renderer didn't load." };
    }
    const id = `roast-mermaid-${++renders}`;
    try {
      mermaid.initialize(mermaidConfig(dark));
      const { svg } = await mermaid.render(id, source);
      const root = cleanSvg(svg);
      return root ? { ok: true, svg: root } : { ok: false, message: "The diagram could not be drawn." };
    } catch (err) {
      // Mermaid leaves its temporary node on the page when it throws.
      document.getElementById(`d${id}`)?.remove();
      document.getElementById(`i${id}`)?.remove();
      const message = err instanceof Error ? err.message : String(err);
      // "Parse error on line 2:" then the line and a caret: the first line says enough.
      const first = message.split("\n").find((l) => l.trim())?.trim().replace(/:$/, "");
      return { ok: false, message: first ? `${first}.` : "The diagram could not be drawn." };
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}

/** A `url(…)` that isn't a reference into the svg itself (`url(#arrowhead)`). */
const OUTSIDE_URL = /url\(\s*(?!['"]?#)[^)]*\)/gi;

/**
 * The svg re-sanitised (DOMPurify, svg and html profiles, into a detached
 * fragment: nothing runs, nothing loads), then scrubbed: links lose their
 * targets, references keep only fragments and data pictures, styles fetch nothing.
 */
export function cleanSvg(svg: string): SVGSVGElement | null {
  const fragment = DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    ADD_TAGS: ["foreignobject"],
    ADD_ATTR: ["dominant-baseline"],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    RETURN_DOM_FRAGMENT: true,
  });
  const root = fragment.querySelector("svg");
  if (!root) return null;
  for (const el of Array.from(root.querySelectorAll("*"))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "target") el.removeAttribute(attr.name);
      else if (name === "href" || name === "xlink:href" || name === "src") {
        const v = attr.value.trim();
        if (!v.startsWith("#") && !/^data:image\//i.test(v)) el.removeAttribute(attr.name);
      } else if (name === "style" && OUTSIDE_URL.test(attr.value)) el.setAttribute(attr.name, attr.value.replace(OUTSIDE_URL, "none"));
      OUTSIDE_URL.lastIndex = 0;
    }
  }
  // Once mounted, a `<style>` in the svg is a page stylesheet: keep only the
  // rules scoped under the svg's own id, and nothing that fetches.
  for (const style of Array.from(root.querySelectorAll("style"))) {
    style.textContent = root.id ? scopeCss(style.textContent ?? "", root.id) : "";
  }
  return document.adoptNode(root);
}

/** The style rules whose every selector starts with `#id`, and keyframes; `url(…)` out of the svg dropped. Written for roast. */
export function scopeCss(css: string, id: string): string {
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(css);
  } catch {
    return "";
  }
  const scope = `#${CSS.escape(id)}`;
  const kept: string[] = [];
  for (const rule of Array.from(sheet.cssRules)) {
    if (rule instanceof CSSStyleRule) {
      const scoped = rule.selectorText.split(",").every((sel) => {
        const t = sel.trim();
        return t === scope || t.startsWith(scope + " ") || t.startsWith(scope + ".") || t.startsWith(scope + ">") || t.startsWith(scope + ":");
      });
      if (scoped) kept.push(rule.cssText);
    } else if (rule instanceof CSSKeyframesRule) kept.push(rule.cssText);
  }
  return kept.join("\n").replace(OUTSIDE_URL, "none");
}
