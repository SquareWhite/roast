// The tab's diff model (ui/src/lib/diffModel.ts): a patch into rows, line
// numbers per side, gutter picks into anchors, threads by file.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Anchor, Thread } from "../src/shared/types.ts";
import { patchSideLines, readAnchor } from "../src/diff/anchor.ts";
import {
  diffAnchor,
  diffRows,
  diffSpans,
  diffWhere,
  groupByFile,
  highlightSide,
  openByPath,
  pickLines,
  rowPieces,
  rowsOn,
  smallestThread,
  threadsByRow,
  totals,
  wholeFileAnchor,
  type LineRow,
} from "../ui/src/lib/diffModel.ts";

// src/app.ts, base -> now: line 4 rewritten, a line added after 9, line 12 removed.
const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1111111..2222222 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -2,5 +2,5 @@ import x from \"y\";",
  " ",
  " function login(user) {",
  "-  check(user);",
  "+  if (!user) return null;",
  "   return session(user);",
  " }",
  "@@ -9,5 +9,5 @@ function logout() {",
  "   clear();",
  "+  audit();",
  " }",
  " ",
  "-// old note",
  " export { login };",
  "",
].join("\n");

const ADDED = [
  "diff --git a/notes.md b/notes.md",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/notes.md",
  "@@ -0,0 +1,2 @@",
  "+# Notes",
  "+scratch",
  "",
].join("\n");

const kinds = (rows: ReturnType<typeof diffRows>) =>
  rows!.map((r) => (r.kind === "hunk" ? r.label : `${r.kind} ${r.oldLine ?? "-"} ${r.newLine ?? "-"} ${r.text}`));

test("a patch becomes hunk rows and lines numbered on each side", () => {
  assert.deepEqual(kinds(diffRows(PATCH)), [
    '@@ -2,5 +2,5 @@ import x from "y";',
    "context 2 2 ",
    "context 3 3 function login(user) {",
    "del 4 -   check(user);",
    "add - 4   if (!user) return null;",
    "context 5 5   return session(user);",
    "context 6 6 }",
    "@@ -9,5 +9,5 @@ function logout() {",
    "context 9 9   clear();",
    "add - 10   audit();",
    "context 10 11 }",
    "context 11 12 ",
    "del 12 - // old note",
    "context 13 13 export { login };",
  ]);
});

test("an added file has an empty old side; binary and unreadable patches", () => {
  assert.deepEqual(kinds(diffRows(ADDED)), ["@@ -0,0 +1,2 @@", "add - 1 # Notes", "add - 2 scratch"]);
  assert.deepEqual(diffRows(""), [], "binary: no rows");
  assert.equal(diffRows("diff --git a/x b/x\n@@ -1,3 +1,1 @@\n-a\n"), null, "lines don't add up to the header");
});

test("the row a pick starts on sets the side; only that side's lines in that hunk count", () => {
  const rows = diffRows(PATCH)!;
  // Rows: 0 hunk, 1-6 first hunk, 7 hunk, 8-13 second hunk.
  assert.deepEqual(pickLines(rows, 4, 4), { side: "new", startLine: 4, endLine: 4 }, "an added line: new side");
  assert.deepEqual(pickLines(rows, 3, 3), { side: "old", startLine: 4, endLine: 4 }, "a removed line: old side");
  assert.deepEqual(pickLines(rows, 2, 5), { side: "new", startLine: 3, endLine: 5 }, "context..context skips the removed line");
  assert.deepEqual(pickLines(rows, 3, 5), { side: "old", startLine: 4, endLine: 5 }, "from a removed line: old numbers, added lines skipped");
  assert.deepEqual(pickLines(rows, 5, 2), { side: "new", startLine: 3, endLine: 5 }, "either direction");
  assert.deepEqual(pickLines(rows, 5, 10), { side: "new", startLine: 5, endLine: 6 }, "stops at the end of its hunk");
  assert.equal(pickLines(rows, 0, 3), null, "a hunk header picks nothing");
  assert.equal(pickLines(rows, 3, 4)?.side, "old");
});

test("rowsOn finds the rows showing a side's lines", () => {
  const rows = diffRows(PATCH)!;
  assert.deepEqual(rowsOn(rows, "new", 4, 5), [4, 5]);
  assert.deepEqual(rowsOn(rows, "old", 4, 5), [3, 5]);
  assert.deepEqual(rowsOn(rows, "new", 10, 12), [9, 10, 11]);
});

test("a gutter range becomes the anchor the server checks, quote and all", () => {
  const rows = diffRows(PATCH)!;
  const anchor = diffAnchor("src/app.ts", rows, 2, 5)!;
  assert.deepEqual(anchor, {
    quote: "function login(user) {\n  if (!user) return null;\n  return session(user);",
    startLine: 3,
    endLine: 5,
    path: "src/app.ts",
    side: "new",
  });
  // The server reads the same lines from the patch (validateDiffAnchor).
  assert.equal(readAnchor(patchSideLines(PATCH, "new"), 3, 5)?.text, anchor.quote);
  const old = diffAnchor("src/app.ts", rows, 12, 12)!;
  assert.deepEqual([old.side, old.startLine, old.endLine, old.quote], ["old", 12, 12, "// old note"]);
  assert.equal(readAnchor(patchSideLines(PATCH, "old"), 12, 12)?.text, old.quote);
  assert.deepEqual(wholeFileAnchor("notes.md"), { quote: "", startLine: 0, endLine: 0, path: "notes.md" });
});

function thread(id: string, anchor: Anchor | null, extra: Partial<Thread> = {}): Thread {
  return {
    id,
    anchor,
    state: "open",
    lost: false,
    messages: [{ id: `m_${id}`, author: "you", text: "x", createdAt: "2026-01-01T00:00:00Z", status: "draft", mentionsAgent: false }],
    ...extra,
  };
}

const line = (path: string, side: "old" | "new", a: number, b = a): Anchor => ({ quote: "q", startLine: a, endLine: b, path, side });

test("threads sort by file in the diff's order, whole-file first, then line; lost and changed ones apart", () => {
  const files = [{ path: "src/app.ts" }, { path: "notes.md" }];
  const threads = [
    thread("c_note", line("notes.md", "new", 1)),
    thread("c_late", line("src/app.ts", "new", 11)),
    thread("c_file", wholeFileAnchor("src/app.ts")),
    thread("c_old", line("src/app.ts", "old", 4)),
    thread("c_gone", line("gone.ts", "new", 1), { lost: true }),
    thread("c_chg", line("src/app.ts", "new", 4), { changed: true }),
    thread("c_all", null),
  ];
  const spans = diffSpans(threads, files);
  assert.equal(spans.has("c_all"), false, "whole review: no span");
  assert.equal(spans.get("c_gone"), null);
  assert.equal(spans.get("c_chg"), null);
  const placed = threads.filter((t) => spans.get(t.id)).sort((a, b) => spans.get(a.id)!.start - spans.get(b.id)!.start);
  assert.deepEqual(placed.map((t) => t.id), ["c_file", "c_old", "c_late", "c_note"]);
  assert.deepEqual(
    groupByFile(placed).map((g) => [g.path, g.threads.map((t) => t.id)]),
    [
      ["src/app.ts", ["c_file", "c_old", "c_late"]],
      ["notes.md", ["c_note"]],
    ],
  );
  assert.deepEqual([...openByPath(threads)], [["notes.md", 1], ["src/app.ts", 4]]);
});

test("threads on rows: open and resolved ones, the smallest wins a click", () => {
  const rows = diffRows(PATCH)!;
  const wide = thread("c_wide", line("src/app.ts", "new", 3, 5));
  const one = thread("c_one", line("src/app.ts", "new", 4));
  const done = thread("c_done", line("src/app.ts", "old", 4), { state: "resolved" });
  const other = thread("c_other", line("notes.md", "new", 1));
  const m = threadsByRow(rows, "src/app.ts", [wide, one, done, other]);
  assert.deepEqual([...m.keys()].sort((a, b) => a - b), [2, 3, 4, 5]);
  assert.equal(smallestThread(m.get(4))?.id, "c_one");
  assert.deepEqual(threadsByRow(rows, "src/app.ts", [done]).get(3)?.map((t) => t.id), ["c_done"], "resolved: drawn faint");
});

test("card labels: lines and side, with the path when away from its file's heading", () => {
  assert.equal(diffWhere(line("src/app.ts", "new", 4, 6), false), "lines 4–6 (new)");
  assert.equal(diffWhere(line("src/app.ts", "old", 12), true), "src/app.ts, line 12 (old)");
  assert.equal(diffWhere(wholeFileAnchor("notes.md"), true), "notes.md");
  assert.equal(diffWhere(wholeFileAnchor("notes.md"), false), "");
});

test("each side is highlighted whole; a row takes its side's line when the text matches", () => {
  const BASE = 'function login(user) {\n  check(user); /* a\n  b */\n}\n';
  const sides = { old: highlightSide(BASE, "typescript"), new: highlightSide(null, "typescript") };
  assert.ok(sides.old);
  assert.equal(sides.new, null);
  const row = (oldLine: number, text: string): LineRow => ({ kind: "del", hunk: 0, oldLine, newLine: null, text });
  const pieces = rowPieces(row(3, "  b */"), sides)!;
  assert.ok(pieces.every((p) => p.classes.includes("hljs-comment")), "a comment opened on the line before still colours");
  assert.equal(rowPieces(row(3, "something else"), sides), null, "text that doesn't match stays plain");
  assert.equal(highlightSide(BASE, "markdown"), null, "no grammar: plain");
  assert.equal(highlightSide(BASE, undefined), null);
});

test("totals add up every file", () => {
  assert.deepEqual(totals([{ additions: 2, deletions: 1 }, { additions: 3, deletions: 0 }]), { additions: 5, deletions: 1 });
});
