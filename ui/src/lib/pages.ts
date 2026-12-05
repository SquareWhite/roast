// PDF and image anchors: finding a quote on a page, re-attaching threads when
// the file changes, and their labels. Written for roast. Pure: runs under node:test.
//
// A page's text is its text items joined (pdf.js), whitespace ignored when
// matching, as for markdown (anchor.ts).

import type { FileKind } from "../../../src/shared/fileKinds.ts";
import type { Anchor, Thread } from "../../../src/shared/types.ts";
import type { Span, ThreadPatch } from "./anchor.ts";

/** What roast keeps in a page text anchor's `hint`: the quote's offsets in the page's text. */
export interface PageHint {
  v: "page";
  start: number;
  end: number;
}

export function isPageHint(x: unknown): x is PageHint {
  if (typeof x !== "object" || x === null) return false;
  const h = x as Record<string, unknown>;
  return h.v === "page" && Number.isInteger(h.start) && Number.isInteger(h.end) && (h.start as number) < (h.end as number);
}

const compactOf = (s: string) => s.replace(/\s+/g, "");

/** Every place the quote occurs in the text, whitespace ignored, as offsets in the text. */
export function findInText(text: string, quote: string): Span[] {
  const needle = compactOf(quote);
  if (!needle) return [];
  let compact = "";
  const cmap: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i]!)) continue;
    compact += text[i];
    cmap.push(i);
  }
  const found: Span[] = [];
  for (let at = compact.indexOf(needle); at !== -1; at = compact.indexOf(needle, at + 1)) {
    found.push({ start: cmap[at]!, end: cmap[at + needle.length - 1]! + 1 });
  }
  return found;
}

/** Where a text anchor sits on its page now: its hint when that still holds the quote, else the first copy. */
export function spanOnPage(text: string, anchor: Anchor): Span | null {
  const h = anchor.hint;
  if (isPageHint(h) && h.end <= text.length && compactOf(text.slice(h.start, h.end)) === compactOf(anchor.quote)) {
    return { start: h.start, end: h.end };
  }
  return findInText(text, anchor.quote)[0] ?? null;
}

/**
 * The page (1-based) an anchor sits on in this version of the file, or null when it's lost.
 * A marked area keeps its page while the page exists. A text anchor: its own page when
 * the quote is still there, else the nearest page that has it (the later one on a tie:
 * pages added before push it on).
 */
export function pageOf(pages: readonly string[], anchor: Anchor): number | null {
  const page = anchor.page ?? 1;
  if (anchor.rect) return page >= 1 && page <= pages.length ? page : null;
  if (page >= 1 && page <= pages.length && findInText(pages[page - 1]!, anchor.quote).length > 0) return page;
  let best: number | null = null;
  for (let p = 1; p <= pages.length; p++) {
    if (findInText(pages[p - 1]!, anchor.quote).length === 0) continue;
    if (best === null || Math.abs(p - page) <= Math.abs(best - page)) best = p;
  }
  return best;
}

/**
 * Re-attach page-anchored threads to a new version of the file, given each
 * page's text (images: one page, `[""]`). Returns a patch for each thread whose
 * page or lost flag changed. A lost thread keeps its old anchor.
 */
export function reanchorPages(pages: readonly string[], threads: readonly Thread[]): ThreadPatch[] {
  const patches: ThreadPatch[] = [];
  for (const thread of threads) {
    const anchor = thread.anchor;
    if (!anchor || anchor.page === undefined) continue;
    const page = pageOf(pages, anchor);
    if (page === null) {
      if (!thread.lost) patches.push({ id: thread.id, lost: true });
      continue;
    }
    const patch: ThreadPatch = { id: thread.id };
    if (page !== anchor.page) {
      const moved: Anchor = { quote: anchor.quote, startLine: 0, endLine: 0, page };
      if (anchor.rect) moved.rect = anchor.rect;
      patch.anchor = moved;
    }
    if (thread.lost) patch.lost = false;
    if (patch.anchor || patch.lost !== undefined) patches.push(patch);
  }
  return patches;
}

/** The label under a thread's quote: "page 3", "page 3 · marked area", or for an image "marked area". */
export function pageLabel(anchor: Anchor, kind: FileKind | undefined): string {
  const page = kind === "image" ? "" : `page ${anchor.page}`;
  if (!anchor.rect) return page || "page 1";
  return page ? `${page} · marked area` : "marked area";
}
