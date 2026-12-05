// Syntax highlighting for code files: highlight.js core with only the
// languages fileKinds.ts names, split into one list of coloured pieces per
// source line (CodeView.tsx draws one element per line).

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

const LANGUAGES = {
  bash, c, cpp, csharp, css, dart, elixir, go, ini, java, javascript, json, kotlin, lua,
  php, python, r, ruby, rust, scala, scss, sql, swift, typescript, xml, yaml,
};
for (const [name, lang] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, lang);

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
