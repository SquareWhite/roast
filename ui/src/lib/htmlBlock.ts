// A raw HTML block as plain text, for the model (docModel.ts). Pure: the
// browser renders the block through the sanitiser (sanitize.ts), but the model
// is built anywhere, so the block's text here is an approximation. That is
// fine because an HTML block is atomic: a selection never stops inside it.
// Written for roast; the dropped-tag sets follow Plannotator's
// packages/core/markdown-structure.ts (DROPPED_HTML_BLOCK_TAGS).

import { decodeEntities, INLINE_TAGS, isHtmlTagSpelling, parseAttributes } from "./inlineHtml.ts";

/** Elements whose content never shows: code, styles, embeds. */
const CONTENT_DROPPED = ["script", "style", "template", "noscript", "iframe", "svg", "math", "textarea", "title", "object", "head"];
/** Tags whose presence alone the chip names when the block draws nothing else. */
const HIDDEN_TAGS = new Set([...CONTENT_DROPPED, "link", "meta", "base", "embed", "form", "input", "button", "select", "video", "audio", "canvas"]);

/** The source with comments and content-dropped elements blanked to spaces (newlines kept), so offsets still line up. */
export function blankOut(source: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  let out = source.replace(/<!--[\s\S]*?(?:-->|$)/g, blank);
  for (const tag of CONTENT_DROPPED) {
    out = out.replace(new RegExp(`<${tag}(?=[\\s/>])[\\s\\S]*?(?:</${tag}\\s*>|$)`, "gi"), blank);
  }
  return out;
}

export interface HtmlBlockInfo {
  /** What the model holds for the block: its visible text, or the chip's label. "" when it draws nothing. */
  text: string;
  /** The block draws nothing but holds a hidden element: the chip's label ("style block, hidden"). */
  chip: string | null;
  /** Each `<img src>` tag the block draws, in order: its `src` and its source offsets. */
  images: { src: string; from: number; to: number }[];
}

export function htmlBlockInfo(source: string): HtmlBlockInfo {
  const blanked = blankOut(source);
  const images = [...blanked.matchAll(/<img(?=[\s/>])((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)]
    .map((m) => ({ src: parseAttributes(m[1]!).src ?? "", from: m.index, to: m.index + m[0].length }))
    .filter((img) => img.src.trim() !== "");
  const text = decodeEntities(
    blanked.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)(?:[^>"']|"[^"]*"|'[^']*')*>/g, (_tag, name: string) =>
      INLINE_TAGS.has(name.toLowerCase()) || name.toLowerCase() === "a" ? "" : " ",
    ),
  )
    .replace(/\s+/g, " ")
    .trim();
  if (text || images.length > 0) return { text, chip: null, images };
  const hidden = [...source.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)(?=[\s/>])/g)]
    .map((m) => m[1]!)
    .find((name) => isHtmlTagSpelling(name) && HIDDEN_TAGS.has(name.toLowerCase()));
  const chip = hidden ? `${hidden.toLowerCase()} block, hidden` : null;
  return { text: chip ?? "", chip, images };
}
