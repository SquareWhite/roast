import { test } from "node:test";
import assert from "node:assert/strict";
import type { Anchor, Thread } from "../src/shared/types.ts";
import { anchorFor, findQuote, reanchor } from "../ui/src/lib/anchor.ts";
import { anchorForLines, buildCodeModel, codeLines } from "../ui/src/lib/codeModel.ts";
import { buildFileModel } from "../ui/src/lib/fileModel.ts";
import { highlightLines, splitHighlighted } from "../ui/src/lib/highlight.ts";
import { CODE_DOCUMENT_HIGHLIGHT_LIMIT } from "../ui/src/lib/markdown.ts";

const SRC = [
  "import { load } from './store';", // 1
  "", // 2
  "/* Finds a user.", // 3
  "   Returns null when unknown. */", // 4
  "export function find(id: string) {", // 5
  "  const user = load(id);", // 6
  "  if (!user) return null;", // 7
  "  return user;", // 8
  "}", // 9
  "", // 10
].join("\n");

function thread(id: string, anchor: Anchor | null, lost = false): Thread {
  return {
    id,
    anchor,
    state: "open",
    lost,
    messages: [{ id: "m_00000001", author: "you", text: "x", createdAt: "2026-01-01T00:00:00Z", status: "draft", mentionsAgent: false }],
  };
}

const anchorOn = (src: string, quote: string) => {
  const m = buildCodeModel(src, "typescript");
  const span = findQuote(m, quote)[0]!;
  return anchorFor(m, span.start, span.end)!;
};

test("a code file is one block over the raw text, every character on its source line", () => {
  const m = buildCodeModel(SRC, "typescript");
  assert.equal(m.blocks.length, 1);
  assert.equal(m.text, SRC);
  assert.equal(m.blocks[0]!.endLine, 9, "a final newline adds no line");
  assert.equal(m.lines[SRC.indexOf("if (!user)")], 7);
  assert.equal(m.lines[SRC.indexOf("Returns")], 4);
  const lines = codeLines(m);
  assert.equal(lines.length, 9);
  assert.deepEqual(lines[6], { text: "  if (!user) return null;", start: SRC.indexOf("  if (!user)"), end: SRC.indexOf("  if (!user)") + 25 });
});

test("a # comment stays code, not a markdown heading", () => {
  const py = "# Settings\nlimit = 3\n";
  const m = buildFileModel({ kind: "code", language: "python", text: py });
  assert.equal(m.blocks[0]!.type, "code");
  assert.equal(m.blocks[0]!.language, "python");
  assert.equal(buildFileModel({ kind: "markdown", text: py }).blocks[0]!.type, "heading");
});

test("CRLF line endings count as one line break", () => {
  const m = buildCodeModel("a = 1\r\nb = 2\r\n", "python");
  assert.equal(m.text, "a = 1\nb = 2\n");
  assert.equal(m.lines[m.text.indexOf("b")], 2);
  assert.equal(codeLines(m).length, 2);
});

test("a selection across lines anchors to exactly those source lines", () => {
  const m = buildCodeModel(SRC, "typescript");
  const start = SRC.indexOf("user = load");
  const end = SRC.indexOf("return null;") + "return null;".length;
  const a = anchorFor(m, start, end)!;
  assert.equal(a.quote, "user = load(id); if (!user) return null;");
  assert.deepEqual([a.startLine, a.endLine], [6, 7]);
  assert.deepEqual(a.hint, { v: 1, start, end });
});

test("gutter lines anchor to those lines, in either drag direction", () => {
  const m = buildCodeModel(SRC, "typescript");
  const lines = codeLines(m);
  const down = anchorForLines(m, lines, 7, 9)!;
  assert.equal(down.quote, "if (!user) return null; return user; }");
  assert.deepEqual([down.startLine, down.endLine], [7, 9]);
  assert.deepEqual(anchorForLines(m, lines, 9, 7), down);
  const one = anchorForLines(m, lines, 7, 7)!;
  assert.equal(one.quote, "if (!user) return null;");
  assert.deepEqual([one.startLine, one.endLine], [7, 7]);
});

test("blank lines at the ends of a gutter pick drop out; all blank is nothing", () => {
  const m = buildCodeModel(SRC, "typescript");
  const lines = codeLines(m);
  const a = anchorForLines(m, lines, 2, 3)!;
  assert.deepEqual([a.startLine, a.endLine], [3, 3]);
  assert.equal(anchorForLines(m, lines, 2, 2), null);
  assert.deepEqual(anchorForLines(m, lines, 0, 99)?.startLine, 1, "clamped to the file");
});

test("re-attach on code: lines added above move the comment, its quote kept", () => {
  const a = anchorOn(SRC, "if (!user) return null;");
  assert.deepEqual([a.startLine, a.endLine], [7, 7]);
  const v2 = SRC.replace("export function", "// Looks a user up.\n// Cached.\nexport function");
  const [patch] = reanchor(buildCodeModel(v2, "typescript"), [thread("c_0001", a)]);
  assert.equal(patch!.anchor!.quote, "if (!user) return null;");
  assert.deepEqual([patch!.anchor!.startLine, patch!.anchor!.endLine], [9, 9]);
  assert.equal(reanchor(buildCodeModel(SRC, "typescript"), [thread("c_0001", a)]).length, 0, "unchanged file: no patch");
});

test("re-attach on code: a gutter pick over several lines follows them", () => {
  const m = buildCodeModel(SRC, "typescript");
  const a = anchorForLines(m, codeLines(m), 6, 8)!;
  const v2 = "'use strict';\n" + SRC;
  const [patch] = reanchor(buildCodeModel(v2, "typescript"), [thread("c_0001", a)]);
  assert.deepEqual([patch!.anchor!.startLine, patch!.anchor!.endLine], [7, 9]);
});

test("re-attach on code: the nearest copy to the old line wins; a deleted line is lost", () => {
  const src = ["a();", "retry();", "b();", "c();", "d();", "retry();", "e();"].join("\n");
  const m = buildCodeModel(src, "javascript");
  const second = findQuote(m, "retry();")[1]!;
  const a = anchorFor(m, second.start, second.end)!;
  assert.equal(a.startLine, 6);
  // Two lines above it go: the hint misses, the copy now on line 4 is nearer than line 2.
  const v2 = ["a();", "retry();", "d();", "retry();", "e();"].join("\n");
  const [moved] = reanchor(buildCodeModel(v2, "javascript"), [thread("c_0001", a)]);
  assert.equal(moved!.anchor!.startLine, 4);
  const v3 = src.replaceAll("retry();", "again();");
  assert.deepEqual(reanchor(buildCodeModel(v3, "javascript"), [thread("c_0001", a)]), [{ id: "c_0001", lost: true }]);
});

test("highlight.js output splits into lines; a block comment carries its class onto the next line", () => {
  const lines = splitHighlighted('<span class="hljs-comment">/* a\nb */</span> <span class="hljs-keyword">if</span> (x &lt; 1 &amp;&amp; s == &quot;&#x27;&quot;)');
  assert.deepEqual(lines, [
    [{ text: "/* a", classes: ["hljs-comment"] }],
    [
      { text: "b */", classes: ["hljs-comment"] },
      { text: " ", classes: [] },
      { text: "if", classes: ["hljs-keyword"] },
      { text: ` (x < 1 && s == "'")`, classes: [] },
    ],
  ]);
});

test("highlighted lines hold exactly the source text", () => {
  const m = buildCodeModel(SRC, "typescript");
  const texts = codeLines(m).map((l) => l.text);
  const out = highlightLines(texts, "typescript")!;
  assert.equal(out.length, texts.length);
  out.forEach((pieces, i) => assert.equal(pieces.map((p) => p.text).join(""), texts[i]));
  assert.ok(out[2]!.every((p) => p.classes.includes("hljs-comment")), "line 3 is comment");
  assert.ok(out[3]!.every((p) => p.classes.includes("hljs-comment")), "line 4 is still comment");
  assert.ok(out[4]!.some((p) => p.text === "export" && p.classes.includes("hljs-keyword")));
});

test("every language fileKinds.ts names is registered", () => {
  for (const lang of ["typescript", "javascript", "python", "ruby", "go", "rust", "java", "kotlin", "swift", "c", "cpp", "csharp", "php", "bash", "sql", "css", "scss", "xml", "json", "yaml", "ini", "lua", "r", "scala", "dart", "elixir"]) {
    assert.ok(highlightLines(["x = 1"], lang), lang);
  }
});

test("plain text and big files aren't highlighted", () => {
  assert.equal(highlightLines(["just words"], "text"), null);
  assert.equal(highlightLines(["just words"], "cobol"), null);
  assert.equal(buildCodeModel("x\n", "text").blocks[0]!.language, undefined);
  const big = "x = 1\n".repeat(CODE_DOCUMENT_HIGHLIGHT_LIMIT / 6 + 1);
  assert.equal(buildCodeModel(big, "python").blocks[0]!.language, undefined);
  assert.equal(buildCodeModel("x = 1\n", "python").blocks[0]!.language, "python");
});
