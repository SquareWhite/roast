// Adapted from Plannotator: packages/ui/utils/parser.ts
// (parseMarkdownToBlocks / parseBlocks, computeListIndices, codeDocumentBlocks).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// roast changes: no maths, directives, footnotes, alerts or exports;
// every block carries its exact source span (`startLine`/`endLine`) and the
// first source line of its `content` (`contentStartLine`), so an offset in
// `content` maps to a source line by counting newlines before it.

export type BlockType =
  | "heading"
  | "paragraph"
  | "list-item"
  | "blockquote"
  | "code"
  | "hr"
  | "table"
  | "html"
  | "frontmatter";

export interface Block {
  /** `block-N`, positional. */
  id: string;
  type: BlockType;
  /** The block's own markdown: markers stripped, one content line per source line. */
  content: string;
  /** Heading level, or list nesting level. */
  level?: number;
  ordered?: boolean;
  orderedStart?: number;
  checked?: boolean;
  language?: string;
  /** 1-based source lines the block spans. */
  startLine: number;
  endLine: number;
  /** Source line of `content`'s first line. */
  contentStartLine: number;
}

// Raw HTML blocks, after CommonMark §4.6 and Plannotator's
// packages/core/markdown-structure.ts (`htmlBlockEndAt`), cut down.

/** Type 1: runs to the line holding the close tag, blank lines included. */
const RAW_TEXT_OPEN = /^<(script|style|pre|textarea)(?=[\s>]|$)/i;
/** Type 6: these tags open a block that runs to the next blank line. */
const BLOCK_TAG_OPEN =
  /^<\/?(address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|picture|search|section|summary|table|tbody|td|template|tfoot|th|thead|title|tr|track|ul|video)(?=[\s>]|\/>|$)/i;
/**
 * Type 7: a line holding only one complete open or close tag (`<img …>`,
 * `<span>`). Spelt as HTML spells it: `<Button>` is an MDX component, text.
 */
const LONE_TAG = /^<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s+[a-zA-Z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>\s*$/;

const isHtmlSpelling = (name: string) => name === name.toLowerCase() || name === name.toUpperCase();

/** Index of the first line at or after `from` that matches `re`, or -1. */
function lineMatching(lines: string[], from: number, re: RegExp): number {
  for (let j = from; j < lines.length; j++) if (re.test(lines[j]!)) return j;
  return -1;
}

/**
 * The last line of the raw HTML block line `i` opens, or -1 when it opens
 * none. `inParagraph`: a lone tag (type 7) can't interrupt a paragraph.
 * A type 1 or comment opener that never closes runs only to the next blank
 * line, so a stray `<style>` can't swallow the rest of the doc.
 */
export function htmlBlockEnd(lines: string[], i: number, inParagraph: boolean): number {
  const trimmed = lines[i]!.trim();
  if (!trimmed.startsWith("<")) return -1;
  const raw = trimmed.match(RAW_TEXT_OPEN);
  const closer = raw ? new RegExp(`</${raw[1]}\\s*>`, "i") : trimmed.startsWith("<!--") ? /-->/ : null;
  const close = closer ? lineMatching(lines, i, closer) : -1;
  if (close !== -1) return close;
  const block = closer !== null || BLOCK_TAG_OPEN.test(trimmed);
  const lone = !block && !inParagraph && LONE_TAG.exec(trimmed);
  if (!block && !(lone && isHtmlSpelling(lone[1]!))) return -1;
  // Type 6 and 7, and a type 1 or comment that never closes: to the next blank line.
  let end = i;
  while (end + 1 < lines.length && lines[end + 1]!.trim() !== "") end++;
  return end;
}

/** A leading `---` … `---` pair: its inner lines and the index of the closing line. */
function frontmatterEnd(lines: string[]): number {
  if (lines[0]?.trim() !== "---") return -1;
  for (let j = 1; j < lines.length; j++) {
    const t = lines[j]!.trim();
    if (t === "---" || t === "...") return j;
  }
  return -1;
}

function fenceCloseIndex(lines: string[], i: number): number {
  const trimmed = lines[i]!.trim();
  const fenceChar = trimmed[0]!;
  const fenceLen = trimmed.match(fenceChar === "~" ? /^~+/ : /^`+/)?.[0].length ?? 3;
  const closing = new RegExp("^\\s*\\" + fenceChar + "{" + fenceLen + ",}\\s*$");
  let j = i + 1;
  while (j < lines.length && !closing.test(lines[j]!)) j++;
  return j;
}

export function parseMarkdownToBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let currentId = 0;
  const nextId = () => `block-${currentId++}`;

  let buffer: string[] = [];
  let bufferStartLine = 1;
  let bufferEndLine = 1;
  let lastLineWasBlank = false;

  const flush = () => {
    if (buffer.length === 0) return;
    blocks.push({
      id: nextId(),
      type: "paragraph",
      content: buffer.join("\n"),
      startLine: bufferStartLine,
      endLine: bufferEndLine,
      contentStartLine: bufferStartLine,
    });
    buffer = [];
  };

  let start = 0;
  const fmEnd = frontmatterEnd(lines);
  if (fmEnd > 0) {
    blocks.push({
      id: nextId(),
      type: "frontmatter",
      content: lines.slice(1, fmEnd).join("\n"),
      startLine: 1,
      endLine: fmEnd + 1,
      contentStartLine: 2,
    });
    start = fmEnd + 1;
  }

  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    const lineNum = i + 1;
    const prevLineWasBlank = lastLineWasBlank;
    lastLineWasBlank = false;

    // Headings: one to six `#` then a space or the end of the line.
    const headingMatch = trimmed.match(/^(#{1,6})(?:\s|$)/);
    if (headingMatch) {
      flush();
      blocks.push({
        id: nextId(),
        type: "heading",
        content: trimmed.replace(/^#+\s*/, "").replace(/\s+#+\s*$/, ""),
        level: headingMatch[1]!.length,
        startLine: lineNum,
        endLine: lineNum,
        contentStartLine: lineNum,
      });
      continue;
    }

    // Horizontal rule.
    if (/^(-\s*){3,}$|^(\*\s*){3,}$|^(_\s*){3,}$/.test(trimmed)) {
      flush();
      blocks.push({ id: nextId(), type: "hr", content: "", startLine: lineNum, endLine: lineNum, contentStartLine: lineNum });
      continue;
    }

    // List items: each item is its own block, for easier annotation.
    const listMatch = trimmed.match(/^([*+-]|(\d+)[.)])\s/);
    if (listMatch) {
      flush();
      const leadingWhitespace = line.match(/^(\s*)/)?.[1] ?? "";
      const listLevel = Math.floor(leadingWhitespace.replace(/\t/g, "  ").length / 2);
      const ordered = listMatch[2] !== undefined;
      let content = trimmed.slice(listMatch[0].length);
      let checked: boolean | undefined;
      const checkboxMatch = content.match(/^\[([ xX])\]\s*/);
      if (checkboxMatch) {
        checked = checkboxMatch[1]!.toLowerCase() === "x";
        content = content.slice(checkboxMatch[0].length);
      }
      blocks.push({
        id: nextId(),
        type: "list-item",
        content,
        level: listLevel,
        checked,
        ordered: ordered || undefined,
        orderedStart: ordered ? parseInt(listMatch[2]!, 10) : undefined,
        startLine: lineNum,
        endLine: lineNum,
        contentStartLine: lineNum,
      });
      continue;
    }

    // Blockquotes: a run of consecutive `>` lines is one quote block.
    if (trimmed.startsWith(">")) {
      flush();
      let runEnd = i;
      while (runEnd + 1 < lines.length && lines[runEnd + 1]!.trim().startsWith(">")) runEnd++;
      const inner = lines.slice(i, runEnd + 1).map((raw) => raw.replace(/^\s*>[ \t]?/, "").trimEnd());
      let first = 0;
      while (first < inner.length - 1 && inner[first] === "") first++;
      let last = inner.length - 1;
      while (last > first && inner[last] === "") last--;
      blocks.push({
        id: nextId(),
        type: "blockquote",
        content: inner.slice(first, last + 1).join("\n"),
        startLine: lineNum + first,
        endLine: lineNum + last,
        contentStartLine: lineNum + first,
      });
      i = runEnd;
      continue;
    }

    // Fenced code (``` or ~~~). An unclosed fence runs to the end of the file.
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      flush();
      const fence = trimmed.match(/^(`+|~+)/)![0];
      const language = trimmed.slice(fence.length).trim().split(/\s+/)[0] || undefined;
      const close = fenceCloseIndex(lines, i);
      blocks.push({
        id: nextId(),
        type: "code",
        content: lines.slice(i + 1, close).join("\n"),
        language,
        startLine: lineNum,
        endLine: Math.min(close, lines.length - 1) + 1,
        contentStartLine: lineNum + 1,
      });
      i = close;
      continue;
    }

    // Tables: consecutive lines starting with `|`.
    if (trimmed.startsWith("|")) {
      flush();
      let end = i;
      while (end + 1 < lines.length && lines[end + 1]!.trim().startsWith("|")) end++;
      blocks.push({
        id: nextId(),
        type: "table",
        content: lines.slice(i, end + 1).join("\n"),
        startLine: lineNum,
        endLine: end + 1,
        contentStartLine: lineNum,
      });
      i = end;
      continue;
    }

    // List continuation: an indented line after a list item joins it (below).
    const prev = blocks[blocks.length - 1];
    const continuesItem =
      buffer.length === 0 && prev?.type === "list-item" && (prevLineWasBlank ? /^\s{2,}/ : /^\s+/).test(line);

    // Raw HTML blocks: rendered sanitised (Doc.tsx), atomic in the model (docModel.ts).
    const htmlEnd = htmlBlockEnd(lines, i, buffer.length > 0 || continuesItem);
    if (htmlEnd !== -1) {
      flush();
      const end = htmlEnd;
      blocks.push({
        id: nextId(),
        type: "html",
        content: lines.slice(i, end + 1).join("\n"),
        startLine: lineNum,
        endLine: end + 1,
        contentStartLine: lineNum,
      });
      i = end;
      continue;
    }

    if (trimmed === "") {
      flush();
      lastLineWasBlank = true;
      continue;
    }

    // List continuation: an indented line after a list item joins it.
    // Tight (no blank line): joined with \n. Loose (after a blank line, 2+ spaces): \n\n.
    if (continuesItem) {
      prev!.content += (prevLineWasBlank ? "\n\n" : "\n") + trimmed;
      prev!.endLine = lineNum;
      continue;
    }

    if (buffer.length === 0) bufferStartLine = lineNum;
    bufferEndLine = lineNum;
    buffer.push(line);
  }

  flush();
  return blocks;
}

/**
 * The numeral each list item shows (null for a bullet). A run of ordered items
 * at one level counts up from the first item's own number.
 */
export function computeListIndices(blocks: Block[]): (number | null)[] {
  const counters: number[] = [];
  const lastOrderedAtLevel: boolean[] = [];
  let prevWasList = false;
  return blocks.map((block) => {
    if (block.type !== "list-item") {
      counters.length = 0;
      lastOrderedAtLevel.length = 0;
      prevWasList = false;
      return null;
    }
    if (!prevWasList) {
      counters.length = 0;
      lastOrderedAtLevel.length = 0;
    }
    prevWasList = true;
    const lvl = block.level ?? 0;
    counters.length = lvl + 1;
    lastOrderedAtLevel.length = lvl + 1;
    if (!block.ordered) {
      lastOrderedAtLevel[lvl] = false;
      return null;
    }
    counters[lvl] = lastOrderedAtLevel[lvl] ? (counters[lvl] ?? 0) + 1 : (block.orderedStart ?? 1);
    lastOrderedAtLevel[lvl] = true;
    return counters[lvl]!;
  });
}

/**
 * Largest code file highlighted in its language. A whole file is one
 * highlight pass on the main thread, and a big log or JSON dump would stall
 * the page, so past this it shows as plain monospace text, still commentable.
 */
export const CODE_DOCUMENT_HIGHLIGHT_LIMIT = 128 * 1024;

/**
 * Blocks for a whole code or plain-text file: ONE code block over the raw
 * text, in `language` ("text" or past the limit: none), so the anchoring and
 * re-attach pipeline treats it like any fence. The file's first line is line 1.
 */
export function codeDocumentBlocks(text: string, language: string | undefined): Block[] {
  // A trailing newline ends the last line, it does not start another.
  const lineCount = text === "" ? 1 : text.replace(/\n$/, "").split("\n").length;
  return [
    {
      id: "block-0",
      type: "code",
      content: text,
      language: language && language !== "text" && text.length <= CODE_DOCUMENT_HIGHLIGHT_LIMIT ? language : undefined,
      startLine: 1,
      endLine: lineCount,
      contentStartLine: 1,
    },
  ];
}
