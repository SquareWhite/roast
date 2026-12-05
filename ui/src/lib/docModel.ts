// The rendered document as plain text, with a source line for every character.
//
// `text` is what the tab draws inside the `[data-block]` elements, block after
// block, with nothing between them. Selections, highlights and re-anchoring all
// work in offsets into `text`; `lines[k]` is the source line of `text[k]`.
//
// Two exceptions. Figures (images, diagrams) draw no text and add none.
// A raw HTML block is atomic (`kind: "html"`): the tab draws it sanitised, so
// its text here is an approximation (htmlBlock.ts), and the tab never maps a
// point inside it to anything but the block's start or end (dom.ts). Its first
// character sits on the block's first line and its last on the last line, so
// any selection that touches it covers the block's lines.

import { computeListIndices, parseMarkdownToBlocks, type Block } from "./markdown.ts";
import { htmlBlockInfo, type HtmlBlockInfo } from "./htmlBlock.ts";
import { parseInline, walkLeaves, type Inline } from "./inline.ts";

export type Align = "left" | "center" | "right" | null;

export type Body =
  | { kind: "inline"; inlines: Inline[] }
  | { kind: "paras"; paras: Inline[][] }
  | { kind: "pre"; text: string }
  | ({ kind: "html" } & HtmlBlockInfo)
  | { kind: "table"; head: Inline[][]; rows: Inline[][][]; align: Align[] }
  | { kind: "none" };

export interface DocModel {
  blocks: Block[];
  bodies: Body[];
  listIndex: (number | null)[];
  text: string;
  /** Offset of each block's first character in `text`. */
  starts: number[];
  lengths: number[];
  /** Source line of each character of `text`. */
  lines: number[];
  /** Offsets where a new block, paragraph or cell starts: read as a space between words. */
  breaks: Set<number>;
  /** `text` without whitespace, and the offset in `text` of each of its characters. */
  compact: string;
  cmap: number[];
}

const SEPARATOR_ROW = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** Cells of one table row: [start, end) offsets within `line`, trimmed. */
function splitCells(line: string): [number, number][] {
  const bars: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "|") bars.push(i);
  }
  const cuts = [-1, ...bars, line.length];
  const cells: [number, number][] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    let a = cuts[k]! + 1;
    let b = cuts[k + 1]!;
    const edge = (k === 0 && line.slice(0, b).trim() === "") || (k === cuts.length - 2 && line.slice(a).trim() === "");
    if (edge) continue;
    while (a < b && /\s/.test(line[a]!)) a++;
    while (b > a && /\s/.test(line[b - 1]!)) b--;
    cells.push([a, b]);
  }
  return cells;
}

function tableBody(content: string): Body {
  const rowLines = content.split("\n");
  const offsets: number[] = [];
  let at = 0;
  for (const l of rowLines) {
    offsets.push(at);
    at += l.length + 1;
  }
  const parseRow = (r: number) => splitCells(rowLines[r]!).map(([a, b]) => parseInline(rowLines[r]!.slice(a, b), offsets[r]! + a));
  const hasHead = rowLines.length > 1 && SEPARATOR_ROW.test(rowLines[1]!.trim());
  const align: Align[] = hasHead
    ? splitCells(rowLines[1]!).map(([a, b]) => {
        const c = rowLines[1]!.slice(a, b);
        if (c.startsWith(":") && c.endsWith(":")) return "center";
        if (c.endsWith(":")) return "right";
        if (c.startsWith(":")) return "left";
        return null;
      })
    : [];
  const rows: Inline[][][] = [];
  for (let r = hasHead ? 2 : 0; r < rowLines.length; r++) rows.push(parseRow(r));
  return { kind: "table", head: hasHead ? parseRow(0) : [], rows, align };
}

function quoteBody(content: string): Body {
  const paras: Inline[][] = [];
  const re = /\n[ \t]*\n/g;
  let from = 0;
  for (;;) {
    const m = re.exec(content);
    const end = m ? m.index : content.length;
    const chunk = content.slice(from, end);
    if (chunk.trim() !== "") paras.push(parseInline(chunk, from));
    if (!m) break;
    from = m.index + m[0].length;
  }
  return { kind: "paras", paras };
}

export function bodyFor(block: Block): Body {
  switch (block.type) {
    case "heading":
    case "paragraph":
    case "list-item":
      return { kind: "inline", inlines: parseInline(block.content) };
    case "blockquote":
      return quoteBody(block.content);
    case "table":
      return tableBody(block.content);
    case "html":
      return { kind: "html", ...htmlBlockInfo(block.content) };
    case "code":
    case "frontmatter":
      return { kind: "pre", text: block.content };
    case "hr":
      return { kind: "none" };
  }
}

/** Calls `leaf(text, srcOffset, startsPart)` for each piece of text a body draws, in order. */
export function walkBody(body: Body, leaf: (text: string, src: number, startsPart: boolean) => void): void {
  const run = (nodes: Inline[]) => {
    let first = true;
    walkLeaves(nodes, (text, src) => {
      leaf(text, src, first);
      first = false;
    });
  };
  switch (body.kind) {
    case "inline":
      return run(body.inlines);
    case "paras":
      return body.paras.forEach(run);
    case "pre":
    case "html":
      return body.text ? leaf(body.text, 0, true) : undefined;
    case "table":
      for (const cell of body.head) run(cell);
      for (const row of body.rows) for (const cell of row) run(cell);
      return;
    case "none":
      return;
  }
}

/** The model of a markdown file, or of `blocks` already cut from a file (a code file: `codeDocumentBlocks`). */
export function buildDocModel(markdown: string, blocks: Block[] = parseMarkdownToBlocks(markdown)): DocModel {
  const bodies = blocks.map(bodyFor);
  const starts: number[] = [];
  const lengths: number[] = [];
  const lines: number[] = [];
  const breaks = new Set<number>();
  let text = "";

  blocks.forEach((block, i) => {
    // Source line of each offset in the block's content.
    const lineAt: number[] = [];
    let line = block.contentStartLine;
    for (const ch of block.content) {
      lineAt.push(line);
      if (ch === "\n") line++;
    }
    lineAt.push(line);

    starts.push(text.length);
    if (text.length > 0) breaks.add(text.length);
    let added = "";
    const body = bodies[i]!;
    if (body.kind === "html") {
      added = body.text;
      for (let k = 0; k < added.length; k++) lines.push(k === added.length - 1 && k > 0 ? block.endLine : block.startLine);
    } else {
      walkBody(body, (piece, src, startsPart) => {
        if (startsPart && added.length > 0) breaks.add(text.length + added.length);
        for (let k = 0; k < piece.length; k++) lines.push(lineAt[Math.min(src + k, lineAt.length - 1)]!);
        added += piece;
      });
    }
    text += added;
    lengths.push(added.length);
  });

  let compact = "";
  const cmap: number[] = [];
  for (let k = 0; k < text.length; k++) {
    if (!/\s/.test(text[k]!)) {
      compact += text[k];
      cmap.push(k);
    }
  }

  return { blocks, bodies, listIndex: computeListIndices(blocks), text, starts, lengths, lines, breaks, compact, cmap };
}

/** The text between two offsets as a reader sees it: a space at block and cell edges, whitespace collapsed. */
export function displayText(model: DocModel, start: number, end: number): string {
  let out = "";
  for (let k = start; k < end; k++) {
    if (k > start && model.breaks.has(k)) out += " ";
    out += model.text[k];
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Source line of offset `offset` in `block.content`. */
export function lineInBlock(block: Block, offset: number): number {
  let line = block.contentStartLine;
  for (let k = 0; k < offset && k < block.content.length; k++) if (block.content[k] === "\n") line++;
  return line;
}

/** Index of the block holding offset `offset` (the last block starting at or before it). */
export function blockAt(model: DocModel, offset: number): number {
  let lo = 0;
  let hi = model.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (model.starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
