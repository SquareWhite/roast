// Syntax highlighting for code files and markdown fences: highlight.js core
// with only the languages fileKinds.ts names, split into one list of coloured
// pieces per source line (CodeView.tsx draws one element per line, Doc.tsx
// joins a fence's lines with newlines).
//
// Fence labels follow Plannotator: packages/ui/utils/codeHighlight.ts
// (FENCE_LANGUAGE_ALIASES, fenceGrammar; a fence without a label, or with one
// roast doesn't know, stays plain and is never auto-detected).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import dart from "highlight.js/lib/languages/dart";
import elixir from "highlight.js/lib/languages/elixir";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import lua from "highlight.js/lib/languages/lua";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scala from "highlight.js/lib/languages/scala";
import scss from "highlight.js/lib/languages/scss";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { CODE_DOCUMENT_HIGHLIGHT_LIMIT, type Block } from "./markdown.ts";

const LANGUAGES = {
  bash, c, cpp, csharp, css, dart, elixir, go, ini, java, javascript, json, kotlin, lua,
  php, python, r, ruby, rust, scala, scss, sql, swift, typescript, xml, yaml,
};
for (const [name, lang] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, lang);

/**
 * A markdown doc's Source view only (components/text/TextStage.tsx): its own
 * name and no aliases, so a ```md fence and a diff of a .md file stay plain.
 */
export const MARKDOWN_SOURCE = "roast-markdown-source";
hljs.registerLanguage(MARKDOWN_SOURCE, (h) => ({ ...markdown(h), aliases: [] }));

/** A run of text and the highlight.js classes around it, outermost first. */
export interface Piece {
  text: string;
  classes: string[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'", "#39": "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_, e: string) => ENTITIES[e]!);

/**
 * Splits highlight.js HTML (only `<span class="…">`, `</span>` and escaped
 * text) into lines of pieces. A span that crosses a line break (a block
 * comment, a multi-line string) continues on the next line.
 */
export function splitHighlighted(html: string): Piece[][] {
  const lines: Piece[][] = [[]];
  const stack: string[] = [];
  for (const m of html.matchAll(/<span class="([^"]*)">|<\/span>|([^<]+)/g)) {
    if (m[1] !== undefined) stack.push(m[1]);
    else if (m[2] === undefined) stack.pop();
    else {
      decode(m[2]).split("\n").forEach((part, i) => {
        if (i > 0) lines.push([]);
        if (part) lines[lines.length - 1]!.push({ text: part, classes: [...stack] });
      });
    }
  }
  return lines;
}

/** True when roast registers a grammar for the language (not "text"). */
export function canHighlight(language: string | undefined): boolean {
  return !!language && language !== "text" && !!hljs.getLanguage(language);
}

/**
 * The lines as coloured pieces, or null to draw them plain: "text", a
 * language roast doesn't register, or output that doesn't match the source
 * character for character (the tab's offsets rely on that).
 */
export function highlightLines(lines: readonly string[], language: string): Piece[][] | null {
  if (!hljs.getLanguage(language) || language === "text") return null;
  let out: Piece[][];
  try {
    out = splitHighlighted(hljs.highlight(lines.join("\n"), { language, ignoreIllegals: true }).value);
  } catch {
    return null;
  }
  if (out.length < lines.length) return null;
  for (let i = 0; i < lines.length; i++) {
    if (out[i]!.map((p) => p.text).join("") !== lines[i]) return null;
  }
  return out.slice(0, lines.length);
}

/**
 * Every fence label roast highlights, to the registered language it names:
 * a few labels highlight.js doesn't know, then each language's own name and
 * highlight.js aliases (ts, js, py, sh, yml, html, toml, …).
 */
const FENCE_ALIASES: Record<string, string> = {
  shell: "bash",
  console: "bash",
  terminal: "bash",
  postgres: "sql",
  postgresql: "sql",
  mysql: "sql",
  sqlite: "sql",
  env: "ini",
  dotenv: "ini",
};
for (const name of Object.keys(LANGUAGES)) {
  FENCE_ALIASES[name] = name;
  for (const alias of hljs.getLanguage(name)?.aliases ?? []) FENCE_ALIASES[alias.toLowerCase()] ??= name;
}

/**
 * The language a fence's info string names (```ts, ```{.python}), or null to
 * draw it plain: no label, "text", or a language roast doesn't register.
 */
export function fenceLanguage(info: string | undefined): string | null {
  const tag = (info ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\{?\.?/, "")
    .replace(/\}$/, "")
    .replace(/^language-/, "");
  return Object.hasOwn(FENCE_ALIASES, tag) ? FENCE_ALIASES[tag]! : null;
}

/**
 * Coloured lines for each fenced code block (null: plain, or not a fence).
 * All fences share one budget, the code-file limit: past it the rest show
 * plain, so a doc full of big dumps doesn't stall the page.
 */
export function highlightFences(blocks: readonly Block[], budget = CODE_DOCUMENT_HIGHLIGHT_LIMIT): (Piece[][] | null)[] {
  let left = budget;
  return blocks.map((block) => {
    if (block.type !== "code") return null;
    const language = fenceLanguage(block.language);
    if (!language || block.content.length > left) return null;
    left -= block.content.length;
    return highlightLines(block.content.split("\n"), language);
  });
}
