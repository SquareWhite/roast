// Adapted from Plannotator: packages/ui/utils/sanitizeHtml.ts (the DOMPurify
// allowlist for raw HTML blocks, a private DOMPurify instance).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// roast changes: no markdown pass inside blocks, no author colours, no
// video/source/srcset (they'd load from anywhere), no class, style or id; the
// result is a DOM fragment that Doc.tsx turns into React elements, so images
// and links go through roast's own components.

import DOMPurify from "dompurify";

export const ALLOWED_TAGS = [
  "sub", "sup", "b", "i", "u", "s", "em", "strong", "br", "hr", "p", "span",
  "del", "ins", "mark", "small", "abbr", "kbd", "var", "samp", "q", "cite", "dfn", "time",
  "details", "summary", "blockquote", "ul", "ol", "li", "dl", "dt", "dd",
  "h1", "h2", "h3", "h4", "h5", "h6", "pre", "code",
  "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "colgroup", "col",
  "a", "img", "picture", "figure", "figcaption", "center",
  "div", "section", "article", "aside", "header", "footer", "main", "nav",
];

export const ALLOWED_ATTR = [
  "href", "src", "alt", "title", "width", "height", "align", "valign",
  "open", // <details open>
  "colspan", "rowspan", "span", "start", "reversed", "datetime",
];

let purifier: ReturnType<typeof DOMPurify> | null = null;

/**
 * The block's HTML with everything but the allowlist removed: no `<style>`,
 * `<script>`, `<link>`, `<meta>`, frames or forms, no event handlers, no
 * `javascript:` or other unsafe URLs, no comments. Browser only.
 */
export function sanitizeHtml(html: string): DocumentFragment {
  // A private instance: a hook or setting here never reaches anything else.
  purifier ??= DOMPurify(window);
  return purifier.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
}
