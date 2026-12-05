// A unified diff into per-file records, and one file's patch into numbered
// hunk lines. Dependency-free, so the tab can import it too.
//
// Adapted from Plannotator, packages/core/diff-files.ts
// (https://github.com/backnotprop/plannotator), MIT OR Apache-2.0.
// Cut down: no colour stripping (roast runs git with colour off), no blob ids,
// no `isLineRangeInPatch`.

import { parseDiffFilePathLines, parseDiffGitHeader, parseDiffMetadataPathLines } from "./paths.ts";

export type DiffFileStatus = "added" | "deleted" | "renamed" | "modified";

/** One file of a unified diff. */
export interface ParsedDiffFile {
  path: string;
  oldPath?: string;
  patch: string;
  additions: number;
  deletions: number;
  status: DiffFileStatus;
}

function splitDiffChunks(rawPatch: string): string[] {
  const matches = [...rawPatch.matchAll(/^diff --git /gm)];
  return matches.map((match, index) => {
    const start = match.index ?? 0;
    const end = matches[index + 1]?.index ?? rawPatch.length;
    return rawPatch.slice(start, end);
  });
}

/**
 * Change type from the chunk's git metadata lines. Scans only the extended
 * header (everything before the first hunk/--- line) so file content that
 * happens to contain "rename from" etc. can't misclassify.
 */
function deriveStatus(lines: string[], oldPath: string, newPath: string): DiffFileStatus {
  for (const line of lines) {
    if (line.startsWith("@@") || line.startsWith("--- ") || line.startsWith("+++ ")) break;
    if (line.startsWith("new file mode")) return "added";
    if (line.startsWith("deleted file mode")) return "deleted";
    if (line.startsWith("rename from ") || line.startsWith("copy from ")) return "renamed";
  }
  return oldPath !== newPath ? "renamed" : "modified";
}

/**
 * A patch's added and removed lines, counted only inside its hunks: before a
 * file's first `@@` the `---`/`+++` lines are its headers, and inside a hunk
 * a line such as `----` is content, as git's numstat counts it.
 */
export function countPatchChanges(patch: string): { additions: number; deletions: number } {
  return countPatchLines(patch.split("\n"));
}

function countPatchLines(lines: readonly string[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of lines) {
    if (line.startsWith("diff ")) inHunk = false;
    else if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk) continue;
    else if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}

export function parseDiffToFiles(rawPatch: string): ParsedDiffFile[] {
  const files: ParsedDiffFile[] = [];
  for (const chunk of splitDiffChunks(rawPatch)) {
    const lines = chunk.split("\n");
    const fromFileLines = parseDiffFilePathLines(lines);
    const fromMetadata = parseDiffMetadataPathLines(lines);
    const fromHeader = parseDiffGitHeader(lines[0] ?? "");
    const oldPath = fromFileLines.oldPath ?? fromFileLines.newPath ?? fromMetadata.oldPath ?? fromHeader.oldPath;
    const newPath = fromFileLines.newPath ?? fromFileLines.oldPath ?? fromMetadata.newPath ?? fromHeader.newPath;
    if (!oldPath || !newPath) continue;

    const { additions, deletions } = countPatchLines(lines);
    files.push({
      path: newPath,
      oldPath: oldPath !== newPath ? oldPath : undefined,
      patch: chunk,
      additions,
      deletions,
      status: deriveStatus(lines, oldPath, newPath),
    });
  }
  return files;
}

/** One line of a hunk, numbered on each side it exists on. `text` drops the ` `/`+`/`-` prefix. */
export type DiffHunkLine =
  | { kind: "context"; oldLine: number; newLine: number; text: string }
  | { kind: "add"; newLine: number; text: string }
  | { kind: "del"; oldLine: number; text: string };

/**
 * One `@@` hunk. Each side is the half-open line range `[start, end)` it
 * covers; an empty side (`-3,0`) has `start === end`, placed after the line
 * its header names.
 */
export interface DiffHunk {
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
  /** The function context git prints after the second `@@`, "" when none. */
  header: string;
  lines: DiffHunkLine[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/**
 * The hunks of one file's patch, in order, with every line numbered. The file
 * header before the first hunk is skipped, and so is `\ No newline at end of
 * file`. Returns null for anything it can't account for: a hunk whose lines
 * don't add up to its header, hunks that overlap, an `@@` row it can't read,
 * or content outside a hunk.
 */
export function diffHunkLines(patch: string): DiffHunk[] | null {
  const rows = patch.split("\n");
  const hunks: DiffHunk[] = [];
  for (let i = 0; i < rows.length; ) {
    const header = HUNK_HEADER.exec(rows[i]!);
    if (!header) {
      if (!isFileHeaderRow(rows[i]!, hunks.length > 0)) return null;
      i += 1;
      continue;
    }
    const read = readHunk(header, rows, i + 1);
    const previous = hunks.at(-1);
    if (!read || (previous && (read.hunk.oldStart < previous.oldEnd || read.hunk.newStart < previous.newEnd))) return null;
    hunks.push(read.hunk);
    i = read.next;
  }
  return hunks;
}

/** Before the first hunk: the file header. After it: only the blank row that ends the patch. */
function isFileHeaderRow(row: string, pastFirstHunk: boolean): boolean {
  if (pastFirstHunk) return row === "";
  if (row.startsWith("--- ") || row.startsWith("+++ ")) return true;
  return !/^(?:@@|[ +-])/.test(row);
}

/** First line number a hunk side covers: an empty side's header names the line before it. */
function sideStart(start: number, count: number): number {
  return count === 0 ? start + 1 : start;
}

function readHunk(header: RegExpExecArray, rows: readonly string[], from: number): { hunk: DiffHunk; next: number } | null {
  let oldLeft = Number(header[2] ?? "1");
  let newLeft = Number(header[4] ?? "1");
  let oldLine = sideStart(Number(header[1]), oldLeft);
  let newLine = sideStart(Number(header[3]), newLeft);
  const hunk: DiffHunk = {
    oldStart: oldLine,
    oldEnd: oldLine + oldLeft,
    newStart: newLine,
    newEnd: newLine + newLeft,
    header: header[5] ?? "",
    lines: [],
  };
  let i = from;
  for (; oldLeft > 0 || newLeft > 0; i += 1) {
    const row = rows[i];
    if (row === undefined) return null;
    const text = row.slice(1);
    if (row.startsWith("\\")) continue;
    // Git's diff.suppressBlankEmpty omits the space on an empty context row.
    const contextRow = row.startsWith(" ") || (row === "" && i < rows.length - 1);
    if (contextRow && oldLeft > 0 && newLeft > 0) {
      hunk.lines.push({ kind: "context", oldLine: oldLine++, newLine: newLine++, text });
      oldLeft -= 1;
      newLeft -= 1;
    } else if (row.startsWith("-") && oldLeft > 0) {
      hunk.lines.push({ kind: "del", oldLine: oldLine++, text });
      oldLeft -= 1;
    } else if (row.startsWith("+") && newLeft > 0) {
      hunk.lines.push({ kind: "add", newLine: newLine++, text });
      newLeft -= 1;
    } else {
      return null;
    }
  }
  while (rows[i]?.startsWith("\\")) i += 1;
  return { hunk, next: i };
}
