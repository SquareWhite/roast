// Finding a quote in a web page's text, whitespace ignored, and telling its
// copies apart by the text around it. Pure, so tests can check it; the bridge
// (main.ts) builds the page text from its text nodes.
//
// The whitespace-blind search follows Plannotator's
// packages/ui/hooks/useAnnotationHighlighter.ts (findTextInDOM, as roast's
// ui/src/lib/anchor.ts does); choosing the copy by its surrounding text is
// written for roast. Copyright (c) backnotprop and Plannotator contributors.
// Licence: MIT OR Apache-2.0.

/** How many characters of context a web page anchor keeps on each side. */
export const CONTEXT_CHARS = 40;

/** Whitespace collapsed to single spaces, ends trimmed: how quotes and context are stored. */
export const flat = (s: string) => s.replace(/\s+/g, " ").trim();

const isSpace = (c: string) => /\s/.test(c);

/** The text without whitespace, and for each of its characters the offset in `text`. */
export function compactIndex(text: string): { compact: string; map: number[] } {
  let compact = "";
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (isSpace(c)) continue;
    compact += c;
    map.push(i);
  }
  return { compact, map };
}

export interface Span {
  start: number;
  end: number;
}

/** Every place `quote` occurs in `text`, whitespace ignored, as offsets in `text`. */
export function findCopies(text: string, quote: string): Span[] {
  const needle = quote.replace(/\s+/g, "");
  if (!needle) return [];
  const { compact, map } = compactIndex(text);
  const out: Span[] = [];
  for (let at = compact.indexOf(needle); at !== -1; at = compact.indexOf(needle, at + 1)) {
    out.push({ start: map[at]!, end: map[at + needle.length - 1]! + 1 });
  }
  return out;
}

/** Up to `n` characters of flattened text before and after a span. */
export function contextAround(text: string, span: Span, n = CONTEXT_CHARS): { before: string; after: string } {
  const before = flat(text.slice(Math.max(0, span.start - n * 3), span.start));
  const after = flat(text.slice(span.end, span.end + n * 3));
  return { before: before.slice(-n), after: after.slice(0, n) };
}

/** How many characters agree, whitespace ignored: `a` and `b` read from their ends (`fromEnd`) or starts. */
function agreement(a: string, b: string, fromEnd: boolean): number {
  const x = a.replace(/\s+/g, "");
  const y = b.replace(/\s+/g, "");
  let n = 0;
  while (n < x.length && n < y.length) {
    const cx = fromEnd ? x[x.length - 1 - n] : x[n];
    const cy = fromEnd ? y[y.length - 1 - n] : y[n];
    if (cx !== cy) break;
    n++;
  }
  return n;
}

/**
 * The copy of `quote` in `text` whose surroundings best match `context`
 * (the first copy on a tie, or with no context). Null when there's none.
 */
export function bestCopy(text: string, quote: string, context?: { before: string; after: string }): Span | null {
  const copies = findCopies(text, quote);
  if (copies.length <= 1 || !context) return copies[0] ?? null;
  let best = copies[0]!;
  let bestScore = -1;
  for (const c of copies) {
    const around = contextAround(text, c);
    const score = agreement(around.before, context.before, true) + agreement(around.after, context.after, false);
    if (score > bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}

/** The page a frame shows, as an anchor names it: path and query; a hash only when it looks like a route (`#/…`, `#!…`). */
export function pageUrlOf(loc: { pathname: string; search: string; hash: string }): string {
  const route = /^#!?\//.test(loc.hash) ? loc.hash : "";
  return (loc.pathname + loc.search + route).slice(0, 2048);
}
