// A code or plain-text file as a doc model: ONE code block over the raw text
// (`codeDocumentBlocks`, Plannotator's design), so selections, highlights and
// re-attaching work exactly as for a markdown fence. The block starts at model
// offset 0, so model offsets are offsets in the file's text.

import type { Anchor } from "../../../src/shared/types.ts";
import { anchorFor } from "./anchor.ts";
import { buildDocModel, type DocModel } from "./docModel.ts";
import { codeDocumentBlocks } from "./markdown.ts";

export function buildCodeModel(source: string, language?: string): DocModel {
  const text = source.replace(/\r\n?/g, "\n");
  return buildDocModel(text, codeDocumentBlocks(text, language));
}

/** One source line: its text and its [start, end) offsets in the model text, without the newline. */
export interface CodeLine {
  text: string;
  start: number;
  end: number;
}

/** The file's lines (line n is index n - 1). A final newline adds no line. */
export function codeLines(model: DocModel): CodeLine[] {
  const parts = model.text.split("\n");
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  const lines: CodeLine[] = [];
  let at = 0;
  for (const text of parts) {
    lines.push({ text, start: at, end: at + text.length });
    at += text.length + 1;
  }
  return lines;
}

/**
 * The anchor for whole lines `from`..`to` (1-based, either order), as picked
 * in the line-number gutter: the quote is those lines' text. Blank lines at
 * either end drop out, like whitespace at the ends of a selection. Null when
 * every line is blank.
 */
export function anchorForLines(model: DocModel, lines: readonly CodeLine[], from: number, to: number): Anchor | null {
  const n = lines.length;
  if (n === 0) return null;
  const a = Math.max(1, Math.min(from, to, n));
  const b = Math.min(n, Math.max(from, to, 1));
  return anchorFor(model, lines[a - 1]!.start, lines[b - 1]!.end);
}
