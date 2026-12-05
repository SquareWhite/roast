import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMarkdownToBlocks } from "../ui/src/lib/markdown.ts";
import { buildDocModel, displayText } from "../ui/src/lib/docModel.ts";
import { anchorFor, findQuote, lineLabel } from "../ui/src/lib/anchor.ts";

const DOC = [
  "---", //1
  "title: Sample", //2
  "---", //3
  "# Kiln scheduler", //4
  "", //5
  "The scheduler books **roast slots** for", //6
  "each kiln, one batch at a time.", //7
  "", //8
  "- first item", //9
  "  continues here", //10
  "1. numbered", //11
  "", //12
  "> quoted line one", //13
  "> quoted line two", //14
  "", //15
  "```ts", //16
  "const a = 1;", //17
  "const b = 2;", //18
  "```", //19
  "", //20
  "| Name | Value |", //21
  "| --- | ---: |", //22
  "| p95 | 200 ms |", //23
].join("\n");

test("blocks carry their source lines", () => {
  const blocks = parseMarkdownToBlocks(DOC);
  const spans = blocks.map((b) => [b.type, b.startLine, b.endLine]);
  assert.deepEqual(spans, [
    ["frontmatter", 1, 3],
    ["heading", 4, 4],
    ["paragraph", 6, 7],
    ["list-item", 9, 10],
    ["list-item", 11, 11],
    ["blockquote", 13, 14],
    ["code", 16, 19],
    ["table", 21, 23],
  ]);
  assert.equal(blocks[3]!.content, "first item\ncontinues here");
  assert.equal(blocks[4]!.ordered, true);
  assert.equal(blocks[6]!.language, "ts");
  assert.equal(blocks[6]!.contentStartLine, 17);
});

test("an unclosed fence runs to the end of the file", () => {
  const blocks = parseMarkdownToBlocks("para\n\n```\ncode\nmore");
  assert.deepEqual(blocks.map((b) => [b.type, b.startLine, b.endLine]), [
    ["paragraph", 1, 1],
    ["code", 3, 5],
  ]);
});

test("the model text is the rendered text, with a line per character", () => {
  const m = buildDocModel(DOC);
  // Inline markers are gone from the rendered text.
  assert.ok(m.text.includes("The scheduler books roast slots for\neach kiln"));
  assert.ok(!m.text.includes("**"));
  const at = m.text.indexOf("each kiln");
  assert.equal(m.lines[at], 7);
  assert.equal(m.lines[m.text.indexOf("roast slots")], 6);
  assert.equal(m.lines[m.text.indexOf("continues")], 10);
  assert.equal(m.lines[m.text.indexOf("const b")], 18);
  assert.equal(m.lines[m.text.indexOf("200 ms")], 23);
  assert.equal(m.lines[m.text.indexOf("Value")], 21);
});

test("a quote is narrowed to its own lines, not its block's", () => {
  const m = buildDocModel(DOC);
  const one = findQuote(m, "each kiln")[0]!;
  const a = anchorFor(m, one.start, one.end)!;
  assert.equal(a.startLine, 7);
  assert.equal(a.endLine, 7);
  assert.equal(lineLabel(a), "line 7");

  const two = findQuote(m, "roast slots for each kiln")[0]!;
  const b = anchorFor(m, two.start, two.end)!;
  assert.deepEqual([b.startLine, b.endLine], [6, 7]);
  assert.equal(b.quote, "roast slots for each kiln");
  assert.equal(lineLabel(b), "lines 6–7");

  const code = findQuote(m, "const b = 2;")[0]!;
  assert.deepEqual([anchorFor(m, code.start, code.end)!.startLine], [18]);
});

test("a selection across blocks reads with a space at the edge and spans both blocks' lines", () => {
  const m = buildDocModel(DOC);
  const s = m.text.indexOf("Kiln scheduler");
  const e = m.text.indexOf("The scheduler") + "The scheduler".length;
  const a = anchorFor(m, s, e)!;
  assert.equal(a.quote, "Kiln scheduler The scheduler");
  assert.deepEqual([a.startLine, a.endLine], [4, 6]);
  assert.equal(displayText(m, m.text.indexOf("p95"), m.text.indexOf("ms") + 2), "p95 200 ms");
});

test("a blank selection makes no anchor", () => {
  const m = buildDocModel("a\n\nb");
  assert.equal(anchorFor(m, 1, 1), null);
});

test("inline code, links and escapes render their text only", () => {
  const m = buildDocModel("Run `roast spec.md` then see [the guide](https://example.invalid/guide) \\*now\\*.");
  assert.equal(m.text, "Run roast spec.md then see the guide *now*.");
  const quote = findQuote(m, "the guide")[0]!;
  assert.equal(m.lines[quote.start], 1);
});
