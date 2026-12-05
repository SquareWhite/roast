// Inline markdown, as a token tree whose text leaves keep their source offset.
// Inline raw HTML: see inlineHtml.ts (adapted from Plannotator).
//
// The renderer draws exactly the leaves' text and nothing else, so the
// rendered text of a block is the concatenation of its leaves and every
// rendered character maps back to a character of the source (see docModel.ts).

export type Inline =
  | { t: "text"; text: string; src: number }
  | { t: "code"; text: string; src: number }
  | { t: "strong" | "em" | "del"; children: Inline[] }
  | { t: "link"; href: string; children: Inline[] }
  /** Raw inline HTML drawn as itself (`<kbd>`, `<sub>`, `<span>` …), sanitised: no attributes but `title`. */
  | { t: "tag"; tag: InlineTag; title?: string; children: Inline[] }
  | { t: "br" }
  /**
   * `![alt](src)` or an inline `<img>`: a figure that draws no text (see
   * docModel.ts). `from`/`to`: its source offsets, for the figure's lines.
   */
  | { t: "image"; src: string; alt: string; title?: string; width?: string; height?: string; from: number; to: number };

/** An image's `alt` as plain text: markdown markers and escapes dropped. */
function plainAlt(label: string): string {
  let out = "";
  walkLeaves(parseInline(label), (text) => (out += text));
  return out;
}

import { INLINE_TAGS, matchInlineHtml, type InlineTag } from "./inlineHtml.ts";

const PUNCT = /[!-/:-@[-`{-~]/;

/** Index of a closing delimiter `delim` after `from`, or -1. The text between must not start or end with whitespace. */
function findClose(s: string, delim: string, from: number): number {
  for (let j = s.indexOf(delim, from); j !== -1; j = s.indexOf(delim, j + 1)) {
    if (j === from) continue;
    if (/\s/.test(s[j - 1]!)) continue;
    // `*a**` — a single `*` must not close on part of a `**`.
    if (delim.length === 1 && (s[j + 1] === delim || s[j - 1] === delim)) continue;
    if (s[j - 1] === "\\") continue;
    return j;
  }
  return -1;
}

/** `[label](href)` starting at `i` (the `[`): the label's end and the link's end, or null. */
function matchLink(s: string, i: number): { labelEnd: number; href: string; end: number } | null {
  let depth = 0;
  let j = i;
  for (; j < s.length; j++) {
    const ch = s[j];
    if (ch === "\\") {
      j++;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) break;
  }
  if (j >= s.length || s[j + 1] !== "(") return null;
  const close = s.indexOf(")", j + 2);
  if (close === -1) return null;
  const target = s.slice(j + 2, close).trim();
  const href = target.replace(/\s+(".*"|'.*')$/, "").replace(/^<(.*)>$/, "$1");
  return { labelEnd: j, href, end: close + 1 };
}

/**
 * What a link in the reviewed file does in the tab:
 * - `anchor`: a heading on this page (`#rollout`); scrolls there.
 * - `external`: web or mail; opens in a new tab.
 * - `file`: a path relative to the file (`./plan.md`, `/docs/a.md#x`): roast
 *   doesn't serve it, so the tab shows the target and doesn't follow it.
 * - `blocked`: any other scheme (`javascript:`, `data:`, ...); never followed.
 */
export type LinkKind = { kind: "anchor"; fragment: string } | { kind: "external"; href: string } | { kind: "file"; href: string } | { kind: "blocked" };

export function linkKind(href: string): LinkKind {
  const h = href.trim();
  if (h.startsWith("#")) return { kind: "anchor", fragment: h.slice(1) };
  if (/^(https?:|mailto:)/i.test(h)) return { kind: "external", href: h };
  // `//host/x` is a web link without its scheme: not a file either.
  if (/^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith("//")) return { kind: "blocked" };
  return { kind: "file", href: h };
}

export function parseInline(s: string, base = 0): Inline[] {
  const out: Inline[] = [];
  let textStart = 0;
  const flushText = (end: number) => {
    if (end > textStart) out.push({ t: "text", text: s.slice(textStart, end), src: base + textStart });
  };

  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;

    if (ch === "\\" && i + 1 < s.length && PUNCT.test(s[i + 1]!)) {
      flushText(i);
      out.push({ t: "text", text: s[i + 1]!, src: base + i + 1 });
      i += 2;
      textStart = i;
      continue;
    }

    if (ch === "`") {
      const run = s.slice(i).match(/^`+/)![0];
      let j = i + run.length;
      let close = -1;
      while ((j = s.indexOf(run, j)) !== -1) {
        if (s[j + run.length] !== "`" && s[j - 1] !== "`") {
          close = j;
          break;
        }
        j += run.length;
      }
      if (close !== -1) {
        flushText(i);
        let from = i + run.length;
        let to = close;
        if (to - from >= 2 && s[from] === " " && s[to - 1] === " " && s.slice(from, to).trim() !== "") {
          from++;
          to--;
        }
        out.push({ t: "code", text: s.slice(from, to), src: base + from });
        i = close + run.length;
        textStart = i;
        continue;
      }
      i += run.length;
      continue;
    }

    if ((ch === "*" || ch === "_" || ch === "~") && i + 1 < s.length) {
      const double = s[i + 1] === ch;
      if (ch === "~" && !double) {
        i++;
        continue;
      }
      const delim = double ? ch + ch : ch;
      const prevCh = i > 0 ? s[i - 1]! : " ";
      const after = s[i + delim.length];
      // `snake_case_name` is not emphasis.
      const intraword = ch === "_" && /\w/.test(prevCh);
      if (after !== undefined && !/\s/.test(after) && !intraword) {
        const close = findClose(s, delim, i + delim.length);
        if (close !== -1 && !(ch === "_" && /\w/.test(s[close + delim.length] ?? ""))) {
          flushText(i);
          const inner = s.slice(i + delim.length, close);
          const t = ch === "~" ? "del" : double ? "strong" : "em";
          out.push({ t, children: parseInline(inner, base + i + delim.length) });
          i = close + delim.length;
          textStart = i;
          continue;
        }
      }
      i += delim.length;
      continue;
    }

    if (ch === "[" || (ch === "!" && s[i + 1] === "[")) {
      const at = ch === "!" ? i + 1 : i;
      const link = matchLink(s, at);
      if (link && ch === "!") {
        flushText(i);
        const title = s.slice(link.labelEnd + 2, link.end - 1).trim().match(/\s+(?:"(.*)"|'(.*)')$/s);
        const image: Inline = { t: "image", src: link.href, alt: plainAlt(s.slice(at + 1, link.labelEnd)), from: base + i, to: base + link.end };
        if (title) image.title = title[1] ?? title[2];
        out.push(image);
        i = link.end;
        textStart = i;
        continue;
      }
      if (link) {
        flushText(i);
        const label = s.slice(at + 1, link.labelEnd);
        const children = label
          ? parseInline(label, base + at + 1)
          : [{ t: "text" as const, text: link.href, src: base + link.labelEnd + 2 }];
        out.push({ t: "link", href: link.href, children });
        i = link.end;
        textStart = i;
        continue;
      }
    }

    if (ch === "<") {
      const auto = s.slice(i).match(/^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i);
      if (auto) {
        flushText(i);
        out.push({ t: "link", href: auto[1]!, children: [{ t: "text", text: auto[1]!, src: base + i + 1 }] });
        i += auto[0].length;
        textStart = i;
        continue;
      }
      const html = matchInlineHtml(s.slice(i));
      if (html) {
        flushText(i);
        const inner = (a: number, b: number) => parseInline(s.slice(i + a, i + b), base + i + a);
        switch (html.kind) {
          case "void":
            if (html.tag === "br") out.push({ t: "br" });
            else if (html.attrs.src) {
              const { src, alt = "", title, width, height } = html.attrs;
              out.push({ t: "image", src, alt, title, width, height, from: base + i, to: base + i + html.length });
            }
            break;
          case "element": {
            const children = inner(html.innerStart, html.innerEnd);
            if (html.tag === "a") {
              if (html.attrs.href) out.push({ t: "link", href: html.attrs.href, children });
              else out.push(...children);
            } else if (INLINE_TAGS.has(html.tag)) out.push({ t: "tag", tag: html.tag, title: html.attrs.title, children });
            break;
          }
          case "unwrap":
            out.push(...inner(html.innerStart, html.innerEnd));
            break;
          case "drop":
            break;
        }
        i += html.length;
        textStart = i;
        continue;
      }
    }

    i++;
  }
  flushText(s.length);
  return out;
}

/** Calls `leaf` for every text and code leaf, in render order. */
export function walkLeaves(nodes: Inline[], leaf: (text: string, src: number) => void): void {
  for (const n of nodes) {
    if (n.t === "text" || n.t === "code") leaf(n.text, n.src);
    else if ("children" in n) walkLeaves(n.children, leaf);
  }
}

/** Calls `fn` for every image, in render order. */
export function walkImages(nodes: Inline[], fn: (image: Extract<Inline, { t: "image" }>) => void): void {
  for (const n of nodes) {
    if (n.t === "image") fn(n);
    else if ("children" in n) walkImages(n.children, fn);
  }
}
