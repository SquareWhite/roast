// Which files roast can review, and how the tab shows each kind.

/** "diff" is a `roast diff` review of a set of changes; `fileTypeFor` never returns it. */
export type FileKind = "markdown" | "code" | "pdf" | "image" | "diff";

export interface FileType {
  kind: FileKind;
  /** Code only: a language name for syntax highlighting ("typescript", "python", …). "text" means plain text. */
  language?: string;
}

const CODE: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin",
  swift: "swift", c: "c", h: "c", cc: "cpp", cpp: "cpp", hpp: "cpp", cs: "csharp",
  php: "php", sh: "bash", bash: "bash", zsh: "bash", fish: "bash",
  sql: "sql", css: "css", scss: "scss", html: "xml", xml: "xml", svg: "xml",
  json: "json", jsonc: "json", yaml: "yaml", yml: "yaml", toml: "ini", ini: "ini",
  lua: "lua", r: "r", scala: "scala", dart: "dart", ex: "elixir", exs: "elixir",
  txt: "text", log: "text", csv: "text",
};

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

/** The file type for a path, by extension; null when roast can't review it. */
export function fileTypeFor(path: string): FileType | null {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (ext === "md" || ext === "markdown") return { kind: "markdown" };
  if (ext === "pdf") return { kind: "pdf" };
  if (IMAGE.has(ext)) return { kind: "image" };
  if (ext in CODE) return { kind: "code", language: CODE[ext] };
  return null;
}

/** Text kinds are read as UTF-8 and anchored by source lines; the others are binary and anchored by page. */
export function isTextKind(kind: FileKind): boolean {
  return kind === "markdown" || kind === "code";
}
