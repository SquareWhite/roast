import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMarkdownToBlocks } from "../ui/src/lib/markdown.ts";
import { buildDocModel, lineInBlock } from "../ui/src/lib/docModel.ts";
import { anchorFor } from "../ui/src/lib/anchor.ts";
import { parseInline, walkImages, type Inline } from "../ui/src/lib/inline.ts";
import { htmlBlockInfo } from "../ui/src/lib/htmlBlock.ts";
import { imageSource } from "../ui/src/lib/imageSource.ts";
import { ALLOWED_ATTR, ALLOWED_TAGS } from "../ui/src/lib/sanitize.ts";
import { mermaidConfig } from "../ui/src/lib/mermaid.ts";

const spans = (md: string) => parseMarkdownToBlocks(md).map((b) => [b.type, b.startLine, b.endLine]);

test("a <style> block runs to its close tag, blank lines and all", () => {
  const md = ["Intro.", "", "<style>", "@media print {", "", "  body { color: red; }", "}", "</style>", "", "After."].join("\n");
  assert.deepEqual(spans(md), [
    ["paragraph", 1, 1],
    ["html", 3, 8],
    ["paragraph", 10, 10],
  ]);
});

test("an unclosed <style> or comment stops at the next blank line", () => {
  assert.deepEqual(spans("<style>\nbody {}\n\nStill here."), [
    ["html", 1, 2],
    ["paragraph", 4, 4],
  ]);
  assert.deepEqual(spans("<!-- note\n\nmore"), [
    ["html", 1, 1],
    ["paragraph", 3, 3],
  ]);
});

test("a multi-line comment is one block", () => {
  assert.deepEqual(spans("<!--\nhidden\n\nstill hidden\n-->\n\nShown."), [
    ["html", 1, 5],
    ["paragraph", 7, 7],
  ]);
});

test("a lone <img> line is an HTML block; block tags run to a blank line", () => {
  const md = ['<img src="diagrams/a.svg" alt="A" width="100%">', "", '<div align="center">', "  <b>Hi</b>", "</div>", "", "<details>", "<summary>More</summary>", "", "Body."].join("\n");
  assert.deepEqual(spans(md), [
    ["html", 1, 1],
    ["html", 3, 5],
    ["html", 7, 8],
    ["paragraph", 10, 10],
  ]);
});

test("a lone tag can't interrupt a paragraph or a list item, and JSX stays text", () => {
  assert.deepEqual(spans("Some text\n<span>more</span>"), [["paragraph", 1, 2]]);
  assert.deepEqual(spans("Some text\n<img src='a.png'>"), [["paragraph", 1, 2]]);
  assert.deepEqual(spans("- item\n  <img src='a.png'>"), [["list-item", 1, 2]]);
  assert.deepEqual(spans("<Button>\n\n<Kbd />"), [
    ["paragraph", 1, 1],
    ["paragraph", 3, 3],
  ]);
  // Block tags may interrupt a paragraph, as in CommonMark.
  assert.deepEqual(spans("Text\n<div>x</div>"), [
    ["paragraph", 1, 1],
    ["html", 2, 2],
  ]);
});

test("a mermaid fence is a code block with its lines", () => {
  const blocks = parseMarkdownToBlocks("Before.\n\n```mermaid\nflowchart LR\n  A --> B\n```\n");
  const fence = blocks[1]!;
  assert.deepEqual([fence.type, fence.language, fence.startLine, fence.endLine, fence.content], ["code", "mermaid", 3, 6, "flowchart LR\n  A --> B"]);
});

const images = (nodes: Inline[]) => {
  const out: Extract<Inline, { t: "image" }>[] = [];
  walkImages(nodes, (i) => out.push(i));
  return out;
};

test("![alt](src) is an image that draws no text", () => {
  const s = 'See ![The *lock* gate](pics/gate.png "Gate") here.';
  const nodes = parseInline(s);
  const [img] = images(nodes);
  assert.deepEqual(
    { src: img!.src, alt: img!.alt, title: img!.title, at: s.slice(img!.from, img!.to) },
    { src: "pics/gate.png", alt: "The lock gate", title: "Gate", at: '![The *lock* gate](pics/gate.png "Gate")' },
  );
  const model = buildDocModel(s);
  assert.equal(model.text, "See  here.");
});

test("inline HTML: elements draw their content, <br> and <img> draw none, code and comments go", () => {
  const s = "Press <kbd>Ctrl</kbd>, H<sub>2</sub>O<br>next <img src=\"x.png\" width=\"40\"> <script>alert(1)</script><!-- note --><b>bold</b>";
  const nodes = parseInline(s);
  const kinds = nodes.map((n) => (n.t === "tag" ? `tag:${n.tag}` : n.t));
  assert.deepEqual(kinds, ["text", "tag:kbd", "text", "tag:sub", "text", "br", "text", "image", "text", "tag:b"]);
  const [img] = images(nodes);
  assert.equal(img!.width, "40");
  assert.equal(buildDocModel(s).text, "Press Ctrl, H2Onext  bold");
});

test("inline HTML that isn't markup stays text", () => {
  assert.equal(buildDocModel("Use <Button> or a <kbd> tag.").text, "Use <Button> or a <kbd> tag.");
  assert.equal(buildDocModel("x <iframe> y").text, "x <iframe> y");
  assert.equal(buildDocModel("`<b>code</b>` and <b>`x`</b>").text, "<b>code</b> and x");
});

test("characters after an image keep their source lines", () => {
  const md = "Line one ![a](a.png)\nline two";
  const model = buildDocModel(md);
  const at = model.text.indexOf("two");
  assert.equal(model.lines[at], 2);
  const block = model.blocks[0]!;
  const [img] = images(model.bodies[0]!.kind === "inline" ? model.bodies[0].inlines : []);
  assert.equal(lineInBlock(block, img!.from), 1);
});

test("an HTML block is atomic: its text spans its first to last line", () => {
  const md = ["Before.", "", '<div align="center">', "  <p>Meet at the <b>lock</b> gate &amp; wait.</p>", "</div>", "", "After."].join("\n");
  const model = buildDocModel(md);
  assert.equal(model.blocks[1]!.type, "html");
  const start = model.starts[1]!;
  const len = model.lengths[1]!;
  assert.equal(model.text.slice(start, start + len), "Meet at the lock gate & wait.");
  const whole = anchorFor(model, start, start + len)!;
  assert.deepEqual([whole.startLine, whole.endLine], [3, 5]);
  // A selection from the paragraph above into the block covers the block's lines.
  const across = anchorFor(model, 0, model.text.length)!;
  assert.deepEqual([across.startLine, across.endLine], [1, 7]);
});

test("htmlBlockInfo: visible text, a chip for hidden blocks, images with their offsets", () => {
  assert.deepEqual(htmlBlockInfo("<style>\nbody { color: red }\n</style>"), { text: "style block, hidden", chip: "style block, hidden", images: [] });
  assert.deepEqual(htmlBlockInfo('<script src="x.js"></script>'), { text: "script block, hidden", chip: "script block, hidden", images: [] });
  assert.deepEqual(htmlBlockInfo("<!-- only a comment -->"), { text: "", chip: null, images: [] });
  const src = '<p align="center">\n  <img src="a.png" alt="A">\n  <!-- <img src="hidden.png"> -->\n  <img alt="no src">\n  <img src=\'b&amp;c.svg\'>\n</p>';
  const info = htmlBlockInfo(src);
  assert.deepEqual(info.images.map((i) => [i.src, src.slice(i.from, i.to)]), [
    ["a.png", '<img src="a.png" alt="A">'],
    ["b&c.svg", "<img src='b&amp;c.svg'>"],
  ]);
  assert.equal(info.text, "");
  assert.equal(info.chip, null);
  assert.equal(htmlBlockInfo("<details><summary>More</summary>Body <b>bold</b>text</details>").text, "More Body boldtext");
});

test("imageSource: local paths go through the server, remote waits, other schemes never load", () => {
  assert.deepEqual(imageSource("pics/a b.png"), { kind: "local", url: "/api/asset?src=pics%2Fa%20b.png" });
  assert.deepEqual(imageSource("../shot.png"), { kind: "local", url: "/api/asset?src=..%2Fshot.png" });
  assert.deepEqual(imageSource("https://example.invalid/a.png"), { kind: "remote", url: "https://example.invalid/a.png", host: "example.invalid" });
  assert.equal(imageSource("//example.invalid/a.png").kind, "remote");
  assert.equal(imageSource("data:image/png;base64,AAAA").kind, "data");
  assert.equal(imageSource("data:text/html;base64,AAAA").kind, "blocked");
  assert.equal(imageSource("javascript:alert(1)").kind, "blocked");
  assert.equal(imageSource("file:///etc/a.png").kind, "blocked");
  assert.equal(imageSource("").kind, "blocked");
});

test("the sanitiser's allowlist has no styles, scripts, frames, handlers or ids", () => {
  for (const tag of ["style", "script", "link", "meta", "iframe", "object", "embed", "form", "input", "svg", "video", "source"]) {
    assert.ok(!ALLOWED_TAGS.includes(tag), tag);
  }
  for (const attr of ["style", "class", "id", "srcset", "onerror", "onclick", "target"]) assert.ok(!ALLOWED_ATTR.includes(attr), attr);
  assert.ok(!ALLOWED_ATTR.some((a) => a.startsWith("on")));
});

test("mermaid runs strict, its theme follows the mode, and a diagram can't write CSS", () => {
  const light = mermaidConfig(false);
  const dark = mermaidConfig(true);
  assert.equal(light.securityLevel, "strict");
  assert.equal(light.startOnLoad, false);
  // Mermaid's base theme in roast's colours: Atom One Light and Atom One Dark.
  assert.deepEqual([light.theme, dark.theme], ["base", "base"]);
  assert.equal(light.themeVariables?.darkMode, false);
  assert.equal(dark.themeVariables?.darkMode, true);
  assert.deepEqual([light.themeVariables?.primaryBorderColor, dark.themeVariables?.primaryBorderColor], ["#4078f2", "#61afef"]);
  assert.deepEqual([light.themeVariables?.textColor, dark.themeVariables?.textColor], ["#383a42", "#abb2bf"]);
  for (const key of ["securityLevel", "themeCSS", "dompurifyConfig", "fontFamily"]) assert.ok(light.secure?.includes(key), key);
});
