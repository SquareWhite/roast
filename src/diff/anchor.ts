// Anchors for diff threads: what a line comment records, and how a thread is
// re-attached when `roast diff` builds the diff again.
//
// Adapted from Plannotator, packages/ui/utils/codeAnnotationAnchor.ts
// (https://github.com/backnotprop/plannotator), MIT OR Apache-2.0:
// `patchSideLines`, `readAnchor`/`captureAnchor` and `anchorStillMatches`
// (steps 1 and 3 below). roast adds step 2 (a thread moves when the match
// leaves no doubt) and step 4 (the file left the diff).

import type { Anchor, DiffSide, Thread } from "../shared/types.ts";

/** Lines of surrounding context recorded on each side of the anchor. */
export const ANCHOR_CONTEXT_LINES = 2;

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The diff a thread anchors to: just enough of each file to read its lines. */
export interface AnchorFile {
  path: string;
  oldPath?: string;
  patch: string;
  binary?: boolean;
}

/** Every line of one side of a single file's patch, keyed by line number. */
export function patchSideLines(filePatch: string, side: DiffSide): Map<number, string> {
  const lines = new Map<number, string>();
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const raw of filePatch.split("\n")) {
    const header = HUNK_HEADER.exec(raw);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    const marker = raw[0];
    const body = raw.slice(1);
    if (marker === " ") {
      lines.set(side === "old" ? oldLine : newLine, body);
      oldLine += 1;
      newLine += 1;
    } else if (marker === "-") {
      if (side === "old") lines.set(oldLine, body);
      oldLine += 1;
    } else if (marker === "+") {
      if (side === "new") lines.set(newLine, body);
      newLine += 1;
    } else if (marker === "\\") {
      // "\ No newline at end of file": not a line.
    } else {
      // Next file header or trailing blank: the hunk ended.
      inHunk = false;
    }
  }
  return lines;
}

export interface AnchorReading {
  text: string;
  context: { before: (string | null)[]; after: (string | null)[] };
}

function validRange(start: number, end: number): boolean {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start;
}

/** The text of lines `start..end` on one side and the lines around them, or null when any of them isn't in the patch's hunks. */
export function readAnchor(lines: Map<number, string>, start: number, end: number): AnchorReading | null {
  if (!validRange(start, end)) return null;
  const text: string[] = [];
  for (let n = start; n <= end; n += 1) {
    const line = lines.get(n);
    if (line === undefined) return null;
    text.push(line);
  }
  const before: (string | null)[] = [];
  for (let n = start - ANCHOR_CONTEXT_LINES; n < start; n += 1) before.push(n >= 1 ? (lines.get(n) ?? null) : null);
  const after: (string | null)[] = [];
  for (let n = end + 1; n <= end + ANCHOR_CONTEXT_LINES; n += 1) after.push(lines.get(n) ?? null);
  return { text: text.join("\n"), context: { before, after } };
}

function sameContext(a: AnchorReading["context"], b: Anchor["context"]): boolean {
  if (!b || !Array.isArray(b.before) || !Array.isArray(b.after)) return false;
  const eq = (x: (string | null)[], y: (string | null)[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  return eq(a.before, b.before) && eq(a.after, b.after);
}

/** The diff file a path names: the file itself, or (following a rename) the one renamed from it. */
export function findDiffFile<F extends AnchorFile>(files: readonly F[], path: string): F | undefined {
  return files.find((f) => f.path === path) ?? files.find((f) => f.oldPath === path);
}

/** Step 1: same side, same line numbers, and the lines and their context read the same. */
export function anchorStillMatches(anchor: Anchor, file: AnchorFile): boolean {
  if (!anchor.side) return false;
  const reading = readAnchor(patchSideLines(file.patch, anchor.side), anchor.startLine, anchor.endLine);
  return reading !== null && reading.text === anchor.quote && sameContext(reading.context, anchor.context);
}

/**
 * Step 2: where the anchored lines are now on the same side, when that leaves
 * no doubt. The exact lines appear once in the patch's hunks, or more than
 * once but only one place has the same context. Null otherwise.
 */
export function findMovedAnchor(anchor: Anchor, file: AnchorFile): { startLine: number; endLine: number; reading: AnchorReading } | null {
  if (!anchor.side || anchor.quote === "") return null;
  const want = anchor.quote.split("\n");
  const lines = patchSideLines(file.patch, anchor.side);
  const hits: { startLine: number; endLine: number; reading: AnchorReading }[] = [];
  for (const start of lines.keys()) {
    const end = start + want.length - 1;
    const reading = readAnchor(lines, start, end);
    if (reading && reading.text === anchor.quote) hits.push({ startLine: start, endLine: end, reading });
  }
  if (hits.length === 1) return hits[0]!;
  const sameAround = hits.filter((h) => sameContext(h.reading.context, anchor.context));
  return sameAround.length === 1 ? sameAround[0]! : null;
}

export type ReattachOutcome = "kept" | "moved" | "changed" | "lost";

/**
 * Re-attaches one diff thread to the diff as it is now, in place. Whole-review
 * threads (anchor null) and threads that aren't on a diff path stay as they are.
 *
 * 1. Still there: same file (following a rename), same side and lines, same text and context.
 * 2. Moved: see `findMovedAnchor`. The anchor moves; its tab hint is dropped.
 * 3. Changed: the file is still in the diff but the lines are gone. The anchor stays.
 * 4. Lost: the file left the diff.
 */
export function reattachThread(thread: Thread, files: readonly AnchorFile[]): ReattachOutcome {
  const anchor = thread.anchor;
  if (anchor === null || anchor.path === undefined) return "kept";
  const file = findDiffFile(files, anchor.path);
  if (!file) {
    thread.lost = true;
    delete thread.changed;
    return "lost";
  }
  thread.lost = false;
  if (file.path !== anchor.path) anchor.path = file.path;
  if (anchor.startLine === 0 || !anchor.side) {
    delete thread.changed; // a whole-file comment stays with its file
    return "kept";
  }
  if (anchorStillMatches(anchor, file)) {
    delete thread.changed;
    return "kept";
  }
  const moved = findMovedAnchor(anchor, file);
  if (moved) {
    const same = moved.startLine === anchor.startLine;
    anchor.startLine = moved.startLine;
    anchor.endLine = moved.endLine;
    anchor.context = moved.reading.context;
    if (!same) delete anchor.hint;
    delete thread.changed;
    return same ? "kept" : "moved";
  }
  thread.changed = true;
  return "changed";
}

/** Re-attaches every thread; returns how each one went, by thread id. */
export function reattachThreads(threads: Thread[], files: readonly AnchorFile[]): Map<string, ReattachOutcome> {
  const out = new Map<string, ReattachOutcome>();
  for (const thread of threads) out.set(thread.id, reattachThread(thread, files));
  return out;
}
