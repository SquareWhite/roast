// Adapted from Plannotator: packages/ui/utils/inlineHtmlTags.ts (matchInlineHtml:
// which raw tags in a line of text draw as elements, which are dropped with
// their content, which stay text; same-name nesting; never closed in a code span)
// and packages/core/markdown-structure.ts (DROPPED_HTML_BLOCK_TAGS, isHtmlTagSpelling).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// roast changes: more inline elements (b, i, u, s, small, abbr, span …), `<br>`,
// `<img>` and `<a href>`; nothing is ever handed to the page as markup: the
// result is a token for inline.ts, drawn as React elements.

/** Inline elements drawn as themselves around their (markdown) content. */
export const INLINE_TAGS = new Set([
  "kbd", "sub", "sup", "mark", "b", "strong", "i", "em", "u", "s", "del", "ins", "strike",
  "small", "abbr", "var", "samp", "q", "cite", "dfn", "span", "code", "tt", "big", "time", "bdi",
]);
export type InlineTag = string;

/** Tags dropped together with everything up to their close tag: code, never prose. */
const CONTENT_DROPPED = new Set(["script", "style", "template", "noscript", "iframe", "svg", "math", "textarea", "title", "object"]);
/** Tags dropped on their own; the words inside them stay. */
const TAG_DROPPED = new Set([
  "form", "input", "button", "select", "option", "label", "embed", "applet", "frame", "frameset", "canvas",
  "link", "meta", "base", "video", "audio", "source", "track", "picture", "wbr", "font", "center", "details", "summary",
]);

const MAX_ELEMENT_CHARS = 5000;

/** An opening or closing tag at the start of the text: 1 slash, 2 name, 3 attributes, 4 self-closing slash. */
const TAG_RE = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?)(\/?)>/;

export const isHtmlTagSpelling = (name: string) => name === name.toLowerCase() || name === name.toUpperCase();

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** `&amp;`, `&#39;`, `&#x2F;` and a few named ones; anything else stays as written. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** A tag's attributes, names lower-cased, values decoded. */
export function parseAttributes(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([a-zA-Z_:][\w.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = m[1]!.toLowerCase();
    if (!(name in out)) out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

/** Where a code span starting at `at` (a run of backticks) ends, or -1 when the run has no closing run. */
function codeSpanEnd(text: string, at: number, limit: number): number {
  let n = 0;
  while (text[at + n] === "`") n++;
  for (let i = at + n; i < limit; ) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    let m = 0;
    while (text[i + m] === "`") m++;
    if (m === n) return i + m;
    i += m;
  }
  return -1;
}

/** The close tag ending the `name` element opened before `from`; same-name tags nest; never inside a code span. */
function closeAfter(text: string, from: number, name: string): { at: number; length: number } | null {
  const limit = Math.min(text.length, from + MAX_ELEMENT_CHARS);
  const tagRe = new RegExp(`^<(/?)${name}(?=[\\s/>])(?:\\s(?:[^>"']|"[^"]*"|'[^']*')*)?(/?)>`, "i");
  let depth = 1;
  for (let i = from; i < limit; i++) {
    const ch = text[i];
    if (ch === "`") {
      // A code span is skipped whole: a close tag inside backticks closes nothing.
      const end = codeSpanEnd(text, i, limit);
      if (end !== -1) i = end - 1;
      else while (text[i + 1] === "`") i++;
      continue;
    }
    if (ch !== "<") continue;
    const tag = tagRe.exec(text.slice(i, Math.min(limit, i + 512)));
    if (!tag) continue;
    if (tag[1]) {
      depth--;
      if (depth === 0) return { at: i, length: tag[0].length };
    } else if (!tag[2]) depth++;
    i += tag[0].length - 1;
  }
  return null;
}

export type InlineHtmlMatch =
  /** Draw `tag` around the content between `innerStart` and `innerEnd` (markdown). */
  | { kind: "element"; tag: InlineTag; attrs: Record<string, string>; innerStart: number; innerEnd: number; length: number }
  /** A void element: `<br>` or `<img>`. */
  | { kind: "void"; tag: "br" | "img"; attrs: Record<string, string>; length: number }
  /** Draw the content between `innerStart` and `innerEnd` without the tags around it. */
  | { kind: "unwrap"; innerStart: number; innerEnd: number; length: number }
  /** Draw nothing for these characters. */
  | { kind: "drop"; length: number };

/** What the raw HTML at the start of `text` draws as, or null when it is text. */
export function matchInlineHtml(text: string): InlineHtmlMatch | null {
  if (text[0] !== "<") return null;
  if (text.startsWith("<!--")) {
    const end = text.indexOf("-->", 4);
    return end === -1 ? null : { kind: "drop", length: end + 3 };
  }
  const tag = TAG_RE.exec(text);
  if (!tag) return null;
  const [whole, slash, rawName, attributes, selfClosing] = tag;
  // A capitalised name (`<Button>`, `<Kbd>`) is an MDX or JSX component: text.
  if (!isHtmlTagSpelling(rawName!)) return null;
  const name = rawName!.toLowerCase();
  const known = INLINE_TAGS.has(name) || CONTENT_DROPPED.has(name) || TAG_DROPPED.has(name) || name === "a" || name === "br" || name === "img";
  // A stray close tag of a known element draws nothing; of anything else it's text.
  if (slash) return known ? { kind: "drop", length: whole!.length } : null;
  const attrs = parseAttributes(attributes!);
  if (name === "br" || name === "img") return { kind: "void", tag: name, attrs, length: whole!.length };
  if (INLINE_TAGS.has(name) || name === "a") {
    if (selfClosing) return { kind: "drop", length: whole!.length };
    const close = closeAfter(text, whole!.length, name);
    if (!close) return null;
    return { kind: "element", tag: name, attrs, innerStart: whole!.length, innerEnd: close.at, length: close.at + close.length };
  }
  if (CONTENT_DROPPED.has(name) || TAG_DROPPED.has(name)) {
    const close = selfClosing ? null : closeAfter(text, whole!.length, name);
    if (close) {
      return CONTENT_DROPPED.has(name)
        ? { kind: "drop", length: close.at + close.length }
        : { kind: "unwrap", innerStart: whole!.length, innerEnd: close.at, length: close.at + close.length };
    }
    // No close: markup only when written as markup (attributes, or `/>`); "the <iframe> tag" is prose.
    return attributes!.trim() || selfClosing ? { kind: "drop", length: whole!.length } : null;
  }
  return null;
}
