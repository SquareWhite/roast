// Figures in a markdown review: images and mermaid diagrams, which open
// enlarged in the tab to mark an area on them (components/FigureLightbox.tsx).
// Written for roast. Pure: runs under node:test.
//
// A figure thread's anchor names its figure (`figure.kind`, an image's `src`
// as written in the doc) and the figure's source lines; a marked area adds
// its `rect`, a comment on the whole figure has none. Which figure a thread
// sits on: among the figures of its kind (images: with its src), the one
// nearest its lines. The same rule finds a thread's figure in the rendered doc
// and re-attaches it when the file changes.

import type { Anchor, Thread } from "../../../src/shared/types.ts";
import type { ThreadPatch } from "./anchor.ts";

export type FigureKind = "image" | "diagram";

/** A figure in the doc: what it is and its source lines (1-based). */
export interface FigureSpot {
  kind: FigureKind;
  /** Images: the src as written in the doc. */
  src?: string;
  startLine: number;
  endLine: number;
}

/** True when the anchor is on a figure: an area marked on it, or (no `rect`) the whole figure. */
export function isFigureAnchor(a: Anchor | null | undefined): a is Anchor & { figure: NonNullable<Anchor["figure"]> } {
  return !!a && typeof a.figure === "object" && a.figure !== null && (a.figure.kind === "image" || a.figure.kind === "diagram");
}

/** True when the anchor is on a whole figure: no area marked, no picture. */
export function isWholeFigureAnchor(a: Anchor | null | undefined): a is Anchor & { figure: NonNullable<Anchor["figure"]> } {
  return isFigureAnchor(a) && !a.rect;
}

/** A comment on a whole figure: its lines and what it is (an image's alt text as the quote), no rect. */
export function wholeFigureAnchor(f: FigureSpot & { alt?: string }): Anchor {
  return {
    quote: f.alt ?? "",
    startLine: f.startLine,
    endLine: f.endLine,
    figure: f.kind === "image" ? { kind: "image", src: f.src ?? "" } : { kind: "diagram" },
  };
}

/** How far a figure's lines are from a line: 0 inside them. */
function distance(f: FigureSpot, line: number): number {
  return line < f.startLine ? f.startLine - line : line > f.endLine ? line - f.endLine : 0;
}

/**
 * The index of the figure a figure anchor sits on: among those of its kind
 * (images: with its src), the nearest to its start line; the later one on a
 * tie (lines added above push a figure down). -1 when there's none.
 */
export function nearestFigure(figures: readonly FigureSpot[], anchor: Anchor): number {
  if (!isFigureAnchor(anchor)) return -1;
  const { kind, src } = anchor.figure;
  let best = -1;
  let bestDistance = Infinity;
  figures.forEach((f, i) => {
    if (f.kind !== kind || (kind === "image" && f.src !== src)) return;
    const d = distance(f, anchor.startLine);
    if (d <= bestDistance) {
      best = i;
      bestDistance = d;
    }
  });
  return best;
}

/** Each placed figure thread's figure: thread id → index in `figures`. Lost threads and threads with no figure stay out. */
export function threadsOnFigures(figures: readonly FigureSpot[], threads: readonly Thread[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of threads) {
    if (t.lost || !isFigureAnchor(t.anchor)) continue;
    const i = nearestFigure(figures, t.anchor);
    if (i >= 0) m.set(t.id, i);
  }
  return m;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;

/** `text` cut into lines, with fenced code and front matter blanked out (lines kept), and the mermaid fences found on the way. */
function scan(text: string): { prose: string[]; diagrams: FigureSpot[] } {
  const lines = text.split(/\r?\n/);
  const prose = [...lines];
  const diagrams: FigureSpot[] = [];
  let i = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, k) => k > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) {
      for (let k = 0; k <= end; k++) prose[k] = "";
      i = end + 1;
    }
  }
  for (; i < lines.length; i++) {
    const open = FENCE_OPEN.exec(lines[i]!);
    if (!open) continue;
    const marker = open[1]!;
    const close = new RegExp(`^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`);
    let end = i + 1;
    while (end < lines.length && !close.test(lines[end]!)) end++;
    const last = Math.min(end, lines.length - 1);
    if (open[2]!.toLowerCase() === "mermaid") diagrams.push({ kind: "diagram", startLine: i + 1, endLine: last + 1 });
    for (let k = i; k <= last; k++) prose[k] = "";
    i = last;
  }
  return { prose, diagrams };
}

const IMAGE_INLINE = /!\[((?:[^\[\]\\]|\\.|\[[^\]]*\])*)\]\(\s*(<[^>\n]*>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const IMAGE_REF = /!\[((?:[^\[\]\\]|\\.)*)\](?:\[([^\]]*)\])?/g;
const IMG_TAG = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi;
const DEFINITION = /^ {0,3}\[([^\]]+)\]:\s*(<[^>\n]*>|\S+)/;

const label = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const unbracket = (s: string) => (s.startsWith("<") && s.endsWith(">") ? s.slice(1, -1) : s);

/**
 * The figures in a markdown file, in source order: images (`![alt](src)`,
 * reference images, `<img src>`) and mermaid code blocks. Images inside code
 * (fenced or inline) don't count.
 */
export function findFigures(text: string): FigureSpot[] {
  const { prose, diagrams } = scan(text);
  const defs = new Map<string, string>();
  for (const l of prose) {
    const d = DEFINITION.exec(l);
    if (d && !defs.has(label(d[1]!))) defs.set(label(d[1]!), unbracket(d[2]!));
  }
  // Inline code spans blanked, same length, so offsets and lines hold.
  const body = prose.join("\n").replace(/(`+)[^`\n]*?\1/g, (m) => " ".repeat(m.length));
  const lineStarts = [0];
  for (let k = 0; k < body.length; k++) if (body[k] === "\n") lineStarts.push(k + 1);
  const lineAt = (offset: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const found: (FigureSpot & { at: number })[] = [];
  const taken: [number, number][] = [];
  const add = (src: string, at: number, end: number) => {
    taken.push([at, end]);
    found.push({ kind: "image", src, startLine: lineAt(at), endLine: lineAt(Math.max(at, end - 1)), at });
  };
  for (const m of body.matchAll(IMAGE_INLINE)) {
    if (body[m.index - 1] === "\\") continue;
    add(unbracket(m[2]!), m.index, m.index + m[0].length);
  }
  for (const m of body.matchAll(IMAGE_REF)) {
    if (body[m.index - 1] === "\\" || taken.some(([a, b]) => m.index >= a && m.index < b)) continue;
    if (body[m.index + m[0].length] === "(" || body[m.index + m[0].length] === ":") continue;
    const src = defs.get(label(m[2] ? m[2] : m[1]!));
    if (src !== undefined) add(src, m.index, m.index + m[0].length);
  }
  for (const m of body.matchAll(IMG_TAG)) add(m[1] ?? m[2] ?? m[3] ?? "", m.index, m.index + m[0].length);
  const images = found.filter((f) => f.src !== "").sort((a, b) => a.at - b.at).map(({ at: _, ...f }) => f);
  return [...images, ...diagrams].sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
}

/**
 * Re-attach figure threads to a new version of a markdown file: each goes to
 * its figure's nearest copy (`nearestFigure`) and takes its lines; none left
 * → lost, keeping the old anchor. The marked area and its marks stay as they
 * are. Returns a patch for each thread whose lines or lost flag changed.
 */
export function reanchorFigures(text: string, threads: readonly Thread[]): ThreadPatch[] {
  const figures = findFigures(text);
  const patches: ThreadPatch[] = [];
  for (const t of threads) {
    const a = t.anchor;
    if (!isFigureAnchor(a)) continue;
    const i = nearestFigure(figures, a);
    if (i < 0) {
      if (!t.lost) patches.push({ id: t.id, lost: true });
      continue;
    }
    const f = figures[i]!;
    const patch: ThreadPatch = { id: t.id };
    if (f.startLine !== a.startLine || f.endLine !== a.endLine) {
      const { picture: _, ...rest } = a;
      patch.anchor = { ...rest, startLine: f.startLine, endLine: f.endLine };
    }
    if (t.lost) patch.lost = false;
    if (patch.anchor || patch.lost !== undefined) patches.push(patch);
  }
  return patches;
}

/** The first offset in a model's text on `line` or later (its `lines` array: each character's source line). For ordering threads. */
export function offsetAtLine(lines: readonly number[], line: number): number {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]! < line) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The label under a figure thread's quote: "line 7 · image kiln.svg · marked area"; on the whole figure, "line 7 · image kiln.svg · whole image". */
export function figureWhere(anchor: Anchor): string {
  const lines = anchor.endLine > anchor.startLine ? `lines ${anchor.startLine}–${anchor.endLine}` : `line ${anchor.startLine}`;
  const what = anchor.figure?.kind === "image" ? `image ${anchor.figure.src ?? ""}`.trimEnd() : "diagram";
  return `${lines} · ${what} · ${anchor.rect ? "marked area" : `whole ${anchor.figure?.kind === "image" ? "image" : "diagram"}`}`;
}

// ---- the open figure, kept across a reload of the tab (App.tsx, in viewStore.ts) ----

/** What's kept of the figure open in the enlarged view: what it is and its lines, nothing of the page. */
export function figureSpot(f: FigureSpot): FigureSpot {
  return f.kind === "image" ? { kind: "image", src: f.src ?? "", startLine: f.startLine, endLine: f.endLine } : { kind: "diagram", startLine: f.startLine, endLine: f.endLine };
}

/** True when a value read back from storage is a figure spot. */
export function isFigureSpot(v: unknown): v is FigureSpot {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  const lines = Number.isInteger(s.startLine) && Number.isInteger(s.endLine) && (s.startLine as number) >= 1 && (s.endLine as number) >= (s.startLine as number);
  return lines && (s.kind === "diagram" || (s.kind === "image" && typeof s.src === "string" && s.src !== ""));
}

/**
 * The figure to open again after a reload: the one with the same kind, src
 * and lines; once every figure has drawn (`settled`), else the nearest of its
 * kind (`nearestFigure`, as a thread finds its figure). -1: none (yet).
 */
export function keptFigure(figures: readonly FigureSpot[], kept: FigureSpot, settled: boolean): number {
  const exact = figures.findIndex((f) => f.kind === kept.kind && (f.kind === "diagram" || f.src === kept.src) && f.startLine === kept.startLine && f.endLine === kept.endLine);
  if (exact >= 0 || !settled) return exact;
  return nearestFigure(figures, wholeFigureAnchor(kept));
}

/** A figure's title in the enlarged view: "kiln.svg" or "Diagram". */
export function figureTitle(f: FigureSpot): string {
  if (f.kind === "diagram") return "Diagram";
  const src = f.src ?? "";
  if (/^data:/i.test(src)) return "Image";
  return src.split(/[?#]/)[0]!.split("/").filter(Boolean).pop() || src || "Image";
}
