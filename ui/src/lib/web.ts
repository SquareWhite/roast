// Rendered web pages (HTML files and `roast url` apps), the tab's side of
// them: threads as the bridge draws them, what to record when the bridge
// re-attaches threads to a page, and how the threads list names a place on a
// page. Pure, so tests can check it. Written for roast.

import type { FileKind } from "../../../src/shared/fileKinds.ts";
import type { Anchor, Thread } from "../../../src/shared/types.ts";
import type { Stroke } from "../components/marks/types.ts";
import type { BridgeThread, FromBridge, PageAnchor } from "../bridge/protocol.ts";
import type { Span } from "./anchor.ts";
import { isTempId } from "./queue.ts";

/** What roast keeps in a marked area's `hint`: its marks, so they can be drawn again (as on PDF pages). */
export interface MarksHint {
  v: "marks";
  marks: Stroke[];
  /** Web pages: the element's own scroll offset when marked (it scrolls: the marks go with its content). */
  scroll?: { x: number; y: number };
}

export function isMarksHint(x: unknown): x is MarksHint {
  return typeof x === "object" && x !== null && (x as MarksHint).v === "marks" && Array.isArray((x as MarksHint).marks);
}

/** A thread's anchor, from what the bridge made of a selection or a marked area. */
export function anchorFromPage(p: PageAnchor): Anchor {
  const anchor: Anchor = { quote: p.quote, startLine: 0, endLine: 0, dom: p.dom };
  if (p.rect) {
    anchor.rect = p.rect;
    anchor.hint = { v: "marks", marks: p.marks ?? [], ...(p.scroll ? { scroll: p.scroll } : {}) } satisfies MarksHint;
  }
  return anchor;
}

const onPage = (t: Thread): t is Thread & { anchor: Anchor & { dom: NonNullable<Anchor["dom"]> } } => !!t.anchor?.dom;

/** The threads the bridge draws: every one made on a page (it keeps those on the page it shows). */
export function bridgeThreads(threads: readonly Thread[]): BridgeThread[] {
  return threads.filter(onPage).map((t) => {
    const a = t.anchor;
    const out: BridgeThread = { id: t.id, state: t.state, quote: a.quote, dom: a.dom };
    if (t.kind) out.kind = t.kind;
    if (a.rect) {
      out.rect = a.rect;
      out.marks = isMarksHint(a.hint) ? a.hint.marks : [];
      if (isMarksHint(a.hint) && a.hint.scroll) out.scroll = a.hint.scroll;
      // Your comment, not sent yet: its marks can still be dragged (as on PDF pages and images).
      if (t.messages.every((m) => m.status === "draft")) out.movable = true;
    }
    return out;
  });
}

export interface PagePatch {
  id: string;
  anchor?: Anchor;
  lost?: boolean;
}

/**
 * What to record after the bridge looked for a page's threads: found ones
 * aren't lost (and one found on another element gets its new selector);
 * missing ones are lost, but only once the page has settled. Threads still
 * on their way to the server (temporary ids) and threads on other pages are
 * left alone. Only changes come back.
 */
export function pagePatches(threads: readonly Thread[], report: Extract<FromBridge, { type: "attached" }>): PagePatch[] {
  const byId = new Map(threads.filter(onPage).map((t) => [t.id, t]));
  const out: PagePatch[] = [];
  const movedTo = new Map(report.moved.map((m) => [m.id, m]));
  for (const id of report.found) {
    const t = byId.get(id);
    if (!t || isTempId(id) || t.anchor.dom.url !== report.url) continue;
    const patch: PagePatch = { id };
    const m = movedTo.get(id);
    if (m && m.selector !== t.anchor.dom.selector) {
      const dom = { ...t.anchor.dom, selector: m.selector, ...(m.context ? { context: m.context } : {}) };
      patch.anchor = { ...t.anchor, dom };
    }
    if (t.lost) patch.lost = false;
    if (patch.anchor || patch.lost !== undefined) out.push(patch);
  }
  if (report.settled) {
    for (const id of report.missing) {
      const t = byId.get(id);
      if (!t || isTempId(id) || t.lost || t.anchor.dom.url !== report.url) continue;
      out.push({ id, lost: true });
    }
  }
  return out;
}

/**
 * Where page threads sit in the threads list: by page, then as made. Lost
 * ones get null (the Lost section). Other anchors are left to the caller.
 */
export function pageSpans(threads: readonly Thread[]): Map<string, Span | null> {
  const urls = [...new Set(threads.filter(onPage).map((t) => t.anchor.dom.url))].sort();
  const m = new Map<string, Span | null>();
  threads.forEach((t, i) => {
    if (!onPage(t)) return;
    const start = 1e9 + urls.indexOf(t.anchor.dom.url) * 1e6 + i;
    m.set(t.id, t.lost ? null : { start, end: start + 1 });
  });
  return m;
}

/** The last part of a selector, short enough for a card: `p:nth-of-type(2)`, `button.save`. */
export function shortSelector(selector: string): string {
  const last = selector.split(">").pop()?.trim() ?? "";
  return last.length > 40 ? `${last.slice(0, 39)}…` : last;
}

/**
 * How a card names a place on a page: `rendered · p:nth-of-type(2)` on the
 * reviewed HTML file itself, `/about.html · h2` on another page of it,
 * `/settings · button.save` on an app; `marked area` for an area.
 */
export function pageWhere(anchor: Anchor, kind: FileKind | undefined, filePath?: string): string {
  const dom = anchor.dom!;
  const bare = dom.url.replace(/[?#].*$/s, "");
  const page = kind === "html" && filePath !== undefined && bare === filePath ? "rendered" : dom.url;
  const what = anchor.rect ? "marked area" : shortSelector(dom.selector);
  return what ? `${page} · ${what}` : page;
}
