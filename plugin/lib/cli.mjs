#!/usr/bin/env node

// src/cli/main.ts
import { spawn } from "node:child_process";
import fs9 from "node:fs";
import path9 from "node:path";

// src/diff/anchor.ts
var ANCHOR_CONTEXT_LINES = 2;
var HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
function patchSideLines(filePatch, side) {
  const lines = /* @__PURE__ */ new Map();
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const raw of filePatch.split("\n")) {
    const header = HUNK_HEADER.exec(raw);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    const marker = raw[0];
    const body = raw.slice(1);
    if (marker === " ") {
      lines.set(side === "old" ? oldLine : newLine, body);
      oldLine += 1;
      newLine += 1;
    } else if (marker === "-") {
      if (side === "old") lines.set(oldLine, body);
      oldLine += 1;
    } else if (marker === "+") {
      if (side === "new") lines.set(newLine, body);
      newLine += 1;
    } else if (marker === "\\") {
    } else {
      inHunk = false;
    }
  }
  return lines;
}
function validRange(start, end) {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start;
}
function readAnchor(lines, start, end) {
  if (!validRange(start, end)) return null;
  const text = [];
  for (let n = start; n <= end; n += 1) {
    const line = lines.get(n);
    if (line === void 0) return null;
    text.push(line);
  }
  const before = [];
  for (let n = start - ANCHOR_CONTEXT_LINES; n < start; n += 1) before.push(n >= 1 ? lines.get(n) ?? null : null);
  const after = [];
  for (let n = end + 1; n <= end + ANCHOR_CONTEXT_LINES; n += 1) after.push(lines.get(n) ?? null);
  return { text: text.join("\n"), context: { before, after } };
}
function sameContext(a, b) {
  if (!b || !Array.isArray(b.before) || !Array.isArray(b.after)) return false;
  const eq = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
  return eq(a.before, b.before) && eq(a.after, b.after);
}
function findDiffFile(files, path10) {
  return files.find((f) => f.path === path10) ?? files.find((f) => f.oldPath === path10);
}
function anchorStillMatches(anchor, file) {
  if (!anchor.side) return false;
  const reading = readAnchor(patchSideLines(file.patch, anchor.side), anchor.startLine, anchor.endLine);
  return reading !== null && reading.text === anchor.quote && sameContext(reading.context, anchor.context);
}
function findMovedAnchor(anchor, file) {
  if (!anchor.side || anchor.quote === "") return null;
  const want = anchor.quote.split("\n");
  const lines = patchSideLines(file.patch, anchor.side);
  const hits = [];
  for (const start of lines.keys()) {
    const end = start + want.length - 1;
    const reading = readAnchor(lines, start, end);
    if (reading && reading.text === anchor.quote) hits.push({ startLine: start, endLine: end, reading });
  }
  if (hits.length === 1) return hits[0];
  const sameAround = hits.filter((h) => sameContext(h.reading.context, anchor.context));
  return sameAround.length === 1 ? sameAround[0] : null;
}
function reattachThread(thread, files) {
  const anchor = thread.anchor;
  if (anchor === null || anchor.path === void 0) return "kept";
  const file = findDiffFile(files, anchor.path);
  if (!file) {
    thread.lost = true;
    delete thread.changed;
    return "lost";
  }
  thread.lost = false;
  if (file.path !== anchor.path) anchor.path = file.path;
  if (anchor.startLine === 0 || !anchor.side) {
    delete thread.changed;
    return "kept";
  }
  if (anchorStillMatches(anchor, file)) {
    delete thread.changed;
    return "kept";
  }
  const moved = findMovedAnchor(anchor, file);
  if (moved) {
    const same = moved.startLine === anchor.startLine;
    anchor.startLine = moved.startLine;
    anchor.endLine = moved.endLine;
    anchor.context = moved.reading.context;
    if (!same) delete anchor.hint;
    delete thread.changed;
    return same ? "kept" : "moved";
  }
  thread.changed = true;
  return "changed";
}
function reattachThreads(threads, files) {
  const out = /* @__PURE__ */ new Map();
  for (const thread of threads) out.set(thread.id, reattachThread(thread, files));
  return out;
}

// src/diff/git.ts
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// src/diff/paths.ts
var C_ESCAPES = {
  '"': 34,
  "\\": 92,
  a: 7,
  b: 8,
  f: 12,
  n: 10,
  r: 13,
  t: 9,
  v: 11
};
function unquoteGitPath(value) {
  if (!value.startsWith('"') || !value.endsWith('"')) return value;
  const inner = value.slice(1, -1);
  const decoder = new TextDecoder();
  let out = "";
  let pendingBytes = [];
  const flush = () => {
    if (pendingBytes.length > 0) {
      out += decoder.decode(new Uint8Array(pendingBytes));
      pendingBytes = [];
    }
  };
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== "\\") {
      flush();
      out += inner[i];
      continue;
    }
    const next = inner[i + 1];
    if (next !== void 0 && next >= "0" && next <= "7") {
      let oct = "";
      let j = i + 1;
      while (j < inner.length && oct.length < 3 && inner[j] >= "0" && inner[j] <= "7") {
        oct += inner[j];
        j++;
      }
      pendingBytes.push(parseInt(oct, 8) & 255);
      i = j - 1;
    } else if (next !== void 0 && next in C_ESCAPES) {
      flush();
      out += String.fromCharCode(C_ESCAPES[next]);
      i++;
    } else {
      flush();
      out += "\\";
    }
  }
  flush();
  return out;
}
function stripUnquotedPathMetadata(token) {
  if (token.startsWith('"')) return token;
  const tabIndex = token.indexOf("	");
  return tabIndex === -1 ? token : token.slice(0, tabIndex);
}
function parsePatchPathToken(token, side) {
  const pathToken = stripUnquotedPathMetadata(token);
  if (pathToken === "/dev/null") return "/dev/null";
  const unquoted = unquoteGitPath(pathToken);
  const prefix = `${side}/`;
  return unquoted.startsWith(prefix) ? unquoted.slice(prefix.length) : null;
}
function scanHeaderToken(input) {
  const trimmed = input.trimStart();
  if (!trimmed) return null;
  if (trimmed.startsWith('"')) {
    let escaped = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const char = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === '"') return { token: trimmed.slice(0, i + 1), rest: trimmed.slice(i + 1) };
    }
    return null;
  }
  const space = trimmed.indexOf(" ");
  if (space === -1) return { token: trimmed, rest: "" };
  return { token: trimmed.slice(0, space), rest: trimmed.slice(space + 1) };
}
function parseDiffGitHeader(header) {
  const prefix = "diff --git ";
  if (!header.startsWith(prefix)) return {};
  const rest = header.slice(prefix.length);
  if (rest.trimStart().startsWith('"')) {
    const first = scanHeaderToken(rest);
    const second = first ? scanHeaderToken(first.rest) : null;
    if (first && second) {
      const oldPath = parsePatchPathToken(first.token, "a");
      const newPath = parsePatchPathToken(second.token, "b");
      return {
        oldPath: oldPath && oldPath !== "/dev/null" ? oldPath : void 0,
        newPath: newPath && newPath !== "/dev/null" ? newPath : void 0
      };
    }
  }
  const match = header.match(/^diff --git a\/(.+) b\/(.+)$/);
  if (!match) return {};
  return { oldPath: match[1], newPath: match[2] };
}
function parseDiffFilePathLines(lines) {
  let oldPath;
  let newPath;
  for (const line of lines) {
    if (line.startsWith("@@ ") || line === "GIT binary patch") break;
    if (line.startsWith("--- ")) {
      const parsed = parsePatchPathToken(line.slice(4), "a");
      if (parsed && parsed !== "/dev/null") oldPath = parsed;
    } else if (line.startsWith("+++ ")) {
      const parsed = parsePatchPathToken(line.slice(4), "b");
      if (parsed && parsed !== "/dev/null") newPath = parsed;
    }
  }
  return { oldPath, newPath };
}
function parseDiffMetadataPathToken(token) {
  if (token === "/dev/null") return token;
  return unquoteGitPath(token);
}
function parseDiffMetadataPathLines(lines) {
  let oldPath;
  let newPath;
  for (const line of lines) {
    if (line.startsWith("@@ ")) break;
    if (line.startsWith("rename from ") || line.startsWith("copy from ")) {
      const parsed = parseDiffMetadataPathToken(line.slice(line.indexOf(" from ") + " from ".length));
      if (parsed !== "/dev/null") oldPath = parsed;
    } else if (line.startsWith("rename to ") || line.startsWith("copy to ")) {
      const parsed = parseDiffMetadataPathToken(line.slice(line.indexOf(" to ") + " to ".length));
      if (parsed !== "/dev/null") newPath = parsed;
    }
  }
  return { oldPath, newPath };
}
function isContentlessBinaryPatch(patch) {
  let hasBinaryMarker = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@ ")) return false;
    if (line.startsWith("Binary files ") || line === "GIT binary patch") hasBinaryMarker = true;
  }
  return hasBinaryMarker;
}

// src/diff/git.ts
var GIT_COLOR_FREE_ARGS = Object.freeze([
  "--no-pager",
  "-c",
  "color.ui=never",
  "-c",
  "color.diff=never",
  "-c",
  "color.status=never",
  "-c",
  "core.quotePath=false",
  "-c",
  "diff.relative=false",
  "-c",
  "diff.noprefix=false"
]);
var DIFF_ARGS = Object.freeze([
  "--no-ext-diff",
  "--no-textconv",
  "--find-renames",
  "--submodule=short",
  "--src-prefix=a/",
  "--dst-prefix=b/"
]);
var MAX_OUTPUT = 512 * 1024 * 1024;
var UNTRACKED_CONCURRENCY = 4;
var GitError = class extends Error {
};
function runGit(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...GIT_COLOR_FREE_ARGS, ...args],
      { cwd, maxBuffer: MAX_OUTPUT, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } },
      (err, stdout, stderr) => {
        if (err && typeof err.code === "string") {
          const code = err.code;
          reject(new GitError(code === "ENOENT" ? "roast diff needs git on PATH" : `git ${args[0]} failed: ${err.message}`));
          return;
        }
        resolve({ code: err ? err.code ?? 1 : 0, stdout, stderr });
      }
    );
  });
}
async function gitOk(cwd, args) {
  const result = await runGit(cwd, args);
  if (result.code !== 0) {
    const stderr = result.stderr.trim();
    throw new GitError(stderr ? `git ${args[0]} failed: ${stderr}` : `git ${args[0]} failed with exit code ${result.code}`);
  }
  return result.stdout;
}
function runGitBytes(cwd, args, cap) {
  return new Promise((resolve) => {
    execFile(
      "git",
      [...GIT_COLOR_FREE_ARGS, ...args],
      { cwd, maxBuffer: cap, encoding: "buffer", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } },
      (err, stdout) => {
        if (err) {
          resolve(err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? null : void 0);
          return;
        }
        resolve(stdout);
      }
    );
  });
}
async function repoRoot(cwd) {
  const result = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  const top = result.code === 0 ? result.stdout.trim() : "";
  return top ? fs.realpathSync(top) : null;
}
async function currentBranch(root) {
  const sym = await runGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (sym.code === 0 && sym.stdout.trim()) return { branch: sym.stdout.trim(), detached: false };
  const short = (await gitOk(root, ["rev-parse", "--short", "HEAD"])).trim();
  return { branch: short, detached: true };
}
async function hasHead(root) {
  return (await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
}
async function resolveCommit(root, ref) {
  const result = await runGit(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  return result.code === 0 ? result.stdout.trim() || null : null;
}
async function refExists(root, ref) {
  return (await runGit(root, ["show-ref", "--verify", "--quiet", ref])).code === 0;
}
async function defaultBranch(root) {
  const remoteHead = await runGit(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (remoteHead.code === 0) {
    const ref = remoteHead.stdout.trim();
    if (ref && await refExists(root, ref)) return ref.replace(/^refs\/remotes\//, "");
  }
  if (await refExists(root, "refs/remotes/origin/main")) return "origin/main";
  if (await refExists(root, "refs/heads/main")) return "main";
  if (await refExists(root, "refs/remotes/origin/master")) return "origin/master";
  if (await refExists(root, "refs/heads/master")) return "master";
  return null;
}
async function mergeBase(root, ref) {
  const result = await runGit(root, ["merge-base", "--end-of-options", ref, "HEAD"]);
  return result.code === 0 ? result.stdout.trim() || null : null;
}
async function emptyTree(root) {
  const result = await runGit(root, ["hash-object", "-t", "tree", "/dev/null"]);
  return result.code === 0 && result.stdout.trim() ? result.stdout.trim() : "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
}
function removeTrackedDeletions(patch, untrackedPaths) {
  if (!patch || untrackedPaths.size === 0) return patch;
  const lines = patch.split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith("diff --git ")) {
      out.push(lines[i]);
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < lines.length && !lines[i].startsWith("diff --git ")) i++;
    const block = lines.slice(start, i);
    const isDeletion = block.some((l) => l.startsWith("deleted file mode") || l === "+++ /dev/null");
    let delPath = null;
    if (isDeletion) {
      const minus = block.find((l) => l.startsWith("--- "));
      if (minus) {
        const p = parsePatchPathToken(minus.slice(4), "a");
        if (p && p !== "/dev/null") delPath = p;
      }
    }
    if (!(isDeletion && delPath && untrackedPaths.has(delPath))) out.push(...block);
  }
  return out.join("\n");
}
async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await mapper(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}
async function untrackedDiffs(root) {
  const ls = await runGit(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (ls.code !== 0) return { diff: "", paths: [] };
  const files = ls.stdout.split("\0").filter((f) => f.length > 0);
  if (files.length === 0) return { diff: "", paths: [] };
  const diffs = await mapWithConcurrency(files, UNTRACKED_CONCURRENCY, async (file) => {
    const result = await runGit(root, ["diff", ...DIFF_ARGS, "--no-index", "--", "/dev/null", file]);
    return result.code === 0 || result.code === 1 ? result.stdout : "";
  });
  return { diff: diffs.join(""), paths: files };
}
async function workingTreeDiff(root, base) {
  const tracked = await gitOk(root, ["diff", ...DIFF_ARGS, "--end-of-options", base]);
  const untracked = await untrackedDiffs(root);
  return joinPatches(removeTrackedDeletions(tracked, new Set(untracked.paths)), untracked.diff);
}
async function stagedDiff(root, base) {
  return gitOk(root, ["diff", ...DIFF_ARGS, "--cached", "--end-of-options", base]);
}
function joinPatches(a, b) {
  if (!a || !b || a.endsWith("\n")) return a + b;
  return `${a}
${b}`;
}
async function readSide(root, source, file, cap) {
  if (source.kind === "worktree") return readWorkingTreeFile(root, file, cap);
  const spec = source.kind === "index" ? `:0:${file}` : `${source.rev}:${file}`;
  const size = await runGit(root, ["cat-file", "-s", "--end-of-options", spec]);
  if (size.code !== 0) return void 0;
  if (Number(size.stdout.trim()) > cap) return null;
  const bytes = await runGitBytes(root, ["cat-file", "blob", "--end-of-options", spec], cap + 1);
  if (bytes === void 0) return void 0;
  if (bytes === null) return null;
  return bytes.toString("utf8");
}
function readWorkingTreeFile(root, file, cap) {
  const abs = path.resolve(root, file);
  if (abs !== root && !abs.startsWith(root + path.sep)) return void 0;
  let parent;
  try {
    parent = fs.realpathSync(path.dirname(abs));
  } catch {
    return void 0;
  }
  if (parent !== root && !parent.startsWith(root + path.sep)) return void 0;
  const target = path.join(parent, path.basename(abs));
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return void 0;
  }
  if (stat.isSymbolicLink()) return fs.readlinkSync(target);
  if (!stat.isFile()) return void 0;
  if (stat.size > cap) return null;
  try {
    return fs.readFileSync(target, "utf8");
  } catch {
    return void 0;
  }
}

// src/diff/session.ts
import { execFile as execFile2 } from "node:child_process";

// src/shared/fileKinds.ts
var CODE = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  fish: "bash",
  sql: "sql",
  css: "css",
  scss: "scss",
  html: "xml",
  xml: "xml",
  svg: "xml",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  lua: "lua",
  r: "r",
  scala: "scala",
  dart: "dart",
  ex: "elixir",
  exs: "elixir",
  txt: "text",
  log: "text",
  csv: "text"
};
var IMAGE = /* @__PURE__ */ new Set(["png", "jpg", "jpeg", "gif", "webp"]);
function fileTypeFor(path10) {
  const name = path10.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (ext === "md" || ext === "markdown") return { kind: "markdown" };
  if (ext === "pdf") return { kind: "pdf" };
  if (IMAGE.has(ext)) return { kind: "image" };
  if (ext in CODE) return { kind: "code", language: CODE[ext] };
  return null;
}
function isTextKind(kind) {
  return kind === "markdown" || kind === "code";
}

// src/diff/files.ts
function splitDiffChunks(rawPatch) {
  const matches = [...rawPatch.matchAll(/^diff --git /gm)];
  return matches.map((match, index) => {
    const start = match.index ?? 0;
    const end = matches[index + 1]?.index ?? rawPatch.length;
    return rawPatch.slice(start, end);
  });
}
function deriveStatus(lines, oldPath, newPath) {
  for (const line of lines) {
    if (line.startsWith("@@") || line.startsWith("--- ") || line.startsWith("+++ ")) break;
    if (line.startsWith("new file mode")) return "added";
    if (line.startsWith("deleted file mode")) return "deleted";
    if (line.startsWith("rename from ") || line.startsWith("copy from ")) return "renamed";
  }
  return oldPath !== newPath ? "renamed" : "modified";
}
function countPatchLines(lines) {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of lines) {
    if (line.startsWith("diff ")) inHunk = false;
    else if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk) continue;
    else if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}
function parseDiffToFiles(rawPatch) {
  const files = [];
  for (const chunk of splitDiffChunks(rawPatch)) {
    const lines = chunk.split("\n");
    const fromFileLines = parseDiffFilePathLines(lines);
    const fromMetadata = parseDiffMetadataPathLines(lines);
    const fromHeader = parseDiffGitHeader(lines[0] ?? "");
    const oldPath = fromFileLines.oldPath ?? fromFileLines.newPath ?? fromMetadata.oldPath ?? fromHeader.oldPath;
    const newPath = fromFileLines.newPath ?? fromFileLines.oldPath ?? fromMetadata.newPath ?? fromHeader.newPath;
    if (!oldPath || !newPath) continue;
    const { additions, deletions } = countPatchLines(lines);
    files.push({
      path: newPath,
      oldPath: oldPath !== newPath ? oldPath : void 0,
      patch: chunk,
      additions,
      deletions,
      status: deriveStatus(lines, oldPath, newPath)
    });
  }
  return files;
}

// src/diff/target.ts
import path3 from "node:path";

// src/output/format.ts
function shellArg(arg) {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}
function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}
function flatQuote(quote) {
  return quote.replace(/\s+/g, " ").trim();
}
function lineLabel(anchor) {
  return anchor.startLine === anchor.endLine ? `line ${anchor.startLine}` : `lines ${anchor.startLine}-${anchor.endLine}`;
}
function whereFor(displayPath) {
  const kind = fileTypeFor(displayPath)?.kind ?? "markdown";
  const slash = Math.max(displayPath.lastIndexOf("/"), displayPath.lastIndexOf("\\"));
  return { kind, dir: slash === -1 ? "" : displayPath.slice(0, slash + 1) };
}
var TEXT_WHERE = { kind: "markdown", dir: "" };
var quoteSep = (cut) => cut ? ", cut: " : ": ";
function pageLabel(anchor, where, cut = false) {
  const page = where.kind === "image" ? null : `page ${anchor.page}`;
  if (!anchor.rect) return `${page ?? `page ${anchor.page}`}${quoteSep(cut)}"${flatQuote(anchor.quote)}"`;
  const picture = anchor.picture ? ` (picture: ${where.dir}${anchor.picture})` : "";
  return `${page ? `${page}, ` : ""}marked area${picture}`;
}
function figureLabel(anchor, where) {
  const figure = anchor.figure;
  const what = figure.kind === "image" ? `image ${figure.src ?? ""}`.trimEnd() : "diagram";
  const picture = anchor.picture ? ` (picture: ${where.dir}${anchor.picture})` : "";
  return `${lineLabel(anchor)}, ${what}, marked area${picture}`;
}
function diffPlace(anchor, cut = false) {
  const file = anchor.path ?? "";
  if (anchor.startLine === 0 || !anchor.side) return `${file} (whole file)`;
  const lines = anchor.startLine === anchor.endLine ? `${anchor.startLine}` : `${anchor.startLine}-${anchor.endLine}`;
  return `${file}:${lines} (${anchor.side})${quoteSep(cut)}"${flatQuote(anchor.quote)}"`;
}
function threadHeader(thread, notes = [], where = TEXT_WHERE) {
  const cut = thread.kind === "cut";
  let head;
  if (where.kind === "diff") {
    const was = thread.lost ? "lost, was " : thread.changed ? "changed, was " : "";
    head = thread.anchor === null ? `[${thread.id}] whole review` : `[${thread.id}] ${was}${diffPlace(thread.anchor, cut)}`;
  } else if (thread.anchor === null) head = `[${thread.id}] whole file`;
  else if (thread.anchor.figure) {
    head = `[${thread.id}] ${thread.lost ? "lost, was " : ""}${figureLabel(thread.anchor, where)}`;
  } else if (thread.anchor.page !== void 0) {
    head = `[${thread.id}] ${thread.lost ? "lost, was " : ""}${pageLabel(thread.anchor, where, cut)}`;
  } else {
    const where2 = thread.lost ? `lost, was ${lineLabel(thread.anchor)}` : lineLabel(thread.anchor);
    head = `[${thread.id}] ${where2}${quoteSep(cut)}"${flatQuote(thread.anchor.quote)}"`;
  }
  return notes.length ? `${head} (${notes.join(", ")})` : head;
}
function messageLines(message) {
  const prefix = `  ${message.author}: `;
  const pad = " ".repeat(prefix.length);
  const lines = message.text.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  return lines.map((line, i) => i === 0 ? prefix + line : line === "" ? "" : pad + line).join("\n");
}
function threadBlock(thread, notes = [], where = TEXT_WHERE) {
  const sent = thread.messages.filter((m) => m.status === "sent" && m.text.trim() !== "");
  return [threadHeader(thread, notes, where), ...sent.map(messageLines)].join("\n");
}
function inDiffOrder(threads) {
  const pathOf = (t) => t.anchor === null ? "" : t.anchor.path ?? "";
  return threads.map((thread, index) => ({ thread, index })).sort((a, b) => {
    const [x, y] = [a.thread.anchor, b.thread.anchor];
    if (x === null !== (y === null)) return x === null ? -1 : 1;
    const pa = pathOf(a.thread);
    const pb = pathOf(b.thread);
    if (pa !== pb) return pa < pb ? -1 : 1;
    return (x?.startLine ?? 0) - (y?.startLine ?? 0) || a.index - b.index;
  }).map((x) => x.thread);
}
function inFileOrder(threads, where = TEXT_WHERE) {
  if (where.kind === "diff") return inDiffOrder(threads);
  const key = (t) => t.anchor === null ? [0, 0, 0] : [t.anchor.page ?? 0, t.anchor.startLine, t.anchor.rect?.y ?? 0];
  return threads.map((thread, index) => ({ thread, index, key: key(thread) })).sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2] || a.index - b.index).map((x) => x.thread);
}
function onlyAnsweredQuestions(thread, round) {
  const msgs = thread.messages;
  return msgs.every((m, i) => {
    if (m.author !== "you" || m.round !== round) return true;
    return m.mentionsAgent && msgs.slice(i + 1).some((later) => later.author === "agent");
  });
}
function fileSubject(displayPath) {
  return { name: displayPath, again: `roast ${shellArg(displayPath)}`, where: whereFor(displayPath) };
}
function diffSubject(name, again) {
  return { name, again, where: { kind: "diff", dir: "" } };
}
var subjectOf = (s) => typeof s === "string" ? fileSubject(s) : s;
function formatRound(state, closedRound, reviewed) {
  const subject = subjectOf(reviewed);
  const where = subject.where;
  const listed = inFileOrder(
    state.threads.filter((t) => t.messages.some((m) => m.author === "you" && m.status === "sent" && m.round === closedRound)),
    where
  );
  const allOpen = listed.every((t) => t.state === "open");
  const count = plural(listed.length, allOpen ? "open thread" : "thread");
  const out = [`Review of ${subject.name}: round ${closedRound} submitted, ${count}`];
  for (const thread of listed) {
    const notes = [];
    if (thread.state === "resolved") notes.push("resolved");
    if (onlyAnsweredQuestions(thread, closedRound)) notes.push("already answered");
    out.push("", threadBlock(thread, notes, where));
  }
  const listedIds = new Set(listed.map((t) => t.id));
  const lost = inFileOrder(state.threads.filter((t) => t.lost && t.state === "open" && !listedIds.has(t.id)), where);
  if (lost.length) {
    out.push(
      "",
      where.kind === "diff" ? lost.length === 1 ? "Lost: 1 open thread's file left the diff. Reply to say why, or ask." : `Lost: ${lost.length} open threads' files left the diff. Reply to each to say why, or ask.` : lost.length === 1 ? "Lost: 1 open thread's passage is gone from the file. Reply to say where it went, or ask." : `Lost: ${lost.length} open threads' passages are gone from the file. Reply to each to say where it went, or ask.`
    );
    for (const thread of lost) out.push(threadHeader(thread, [], where));
  }
  const again = `\`${subject.again}\``;
  const edit = where.kind === "diff" ? "edit the code" : "edit the file";
  out.push(
    "",
    where.kind === "pdf" || where.kind === "image" ? `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked. If you made this file from a source, edit the source and regenerate the file. Then run ${again} again.` : `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, ${edit}, then run ${again} again.`
  );
  return out.join("\n");
}
function formatQuestion(thread, reviewed) {
  const subject = subjectOf(reviewed);
  return [
    `Question on ${subject.name}: answer now, don't edit the ${subject.where.kind === "diff" ? "code" : "file"}`,
    "",
    threadBlock(thread, [], subject.where),
    "",
    `Next: reply with \`roast reply ${thread.id} "..."\`, then run \`${subject.again}\` to keep waiting.`
  ].join("\n");
}
function formatTimeout(reviewed) {
  const subject = subjectOf(reviewed);
  return `Nothing new on ${subject.name} yet: run \`${subject.again}\` again to keep waiting.`;
}
function formatFinished(reviewed) {
  return `The review of ${subjectOf(reviewed).name} is finished: every thread is resolved. Carry on with your task.`;
}

// src/store/state.ts
import { randomBytes } from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";

// src/shared/types.ts
var STATE_VERSION = 1;
function mentionsAgent(text) {
  return /(^|[^\w@])@agent\b/i.test(text);
}

// src/store/state.ts
var STATE_DIR = ".roast";
function statePathFor(absFile) {
  return path2.join(path2.dirname(absFile), STATE_DIR, `${path2.basename(absFile)}.json`);
}
function reviewedFileFor(statePath) {
  const base = path2.basename(statePath).replace(/\.json$/, "");
  return path2.join(path2.dirname(path2.dirname(statePath)), base);
}
function newState(absFile) {
  return { version: STATE_VERSION, file: path2.basename(absFile), round: 1, finished: false, threads: [] };
}
var StateFileError = class extends Error {
};
function readState(statePath) {
  let raw;
  try {
    raw = fs2.readFileSync(statePath, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new StateFileError(`can't read ${statePath}: ${err.message}`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new StateFileError(`${statePath} isn't valid JSON`);
  }
  if (!isReviewState(data)) throw new StateFileError(`${statePath} isn't a roast review file this version understands`);
  return data;
}
function loadState(absFile) {
  return readState(statePathFor(absFile)) ?? newState(absFile);
}
function saveState(statePath, state) {
  const dir = path2.dirname(statePath);
  fs2.mkdirSync(dir, { recursive: true });
  const tmp = path2.join(dir, `.${path2.basename(statePath)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    fs2.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
    fs2.renameSync(tmp, statePath);
  } catch (err) {
    try {
      fs2.rmSync(tmp, { force: true });
    } catch {
    }
    throw err;
  }
}
function newThreadId(state) {
  const taken = new Set(state.threads.map((t) => t.id));
  for (let i = 0; i < 1e4; i++) {
    const id = `c_${randomBytes(2).toString("hex")}`;
    if (!taken.has(id)) return id;
  }
  throw new Error("ran out of thread ids");
}
function newMessageId(state) {
  const taken = new Set(state?.threads.flatMap((t) => t.messages.map((m) => m.id)) ?? []);
  for (; ; ) {
    const id = `m_${randomBytes(4).toString("hex")}`;
    if (!taken.has(id)) return id;
  }
}
function isReviewState(data) {
  if (typeof data !== "object" || data === null) return false;
  const s = data;
  return s.version === STATE_VERSION && typeof s.file === "string" && typeof s.round === "number" && typeof s.finished === "boolean" && Array.isArray(s.threads) && s.threads.every(
    (t) => typeof t === "object" && t !== null && typeof t.id === "string" && Array.isArray(t.messages)
  );
}

// src/diff/target.ts
var DiffArgError = class extends Error {
};
function parsePRUrl(url) {
  const m = url.match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/);
  if (!m) return null;
  return { host: m[1], owner: m[2], repo: m[3], number: parseInt(m[4], 10) };
}
function parseDiffSpec(positionals, flags) {
  const picked = positionals.length + (flags.has("uncommitted") ? 1 : 0) + (flags.has("staged") ? 1 : 0);
  if (picked > 1) throw new DiffArgError("give one thing to compare: a base branch or commit, --uncommitted, --staged or a pull request URL");
  if (flags.has("uncommitted")) return { kind: "uncommitted" };
  if (flags.has("staged")) return { kind: "staged" };
  const arg = positionals[0];
  if (arg === void 0) return { kind: "default" };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(arg)) {
    const pr = parsePRUrl(arg);
    if (!pr) throw new DiffArgError(`roast diff takes GitHub pull request URLs (https://github.com/<owner>/<repo>/pull/<number>), got ${arg}`);
    return { kind: "pr", url: arg, number: pr.number };
  }
  if (arg.trim() === "") throw new DiffArgError("the base can't be empty");
  return { kind: "base", ref: arg };
}
function describeTarget(target) {
  switch (target.kind) {
    case "base":
      return `changes since ${target.ref}`;
    case "uncommitted":
      return "uncommitted changes";
    case "staged":
      return "staged changes";
    case "pr": {
      const n = parsePRUrl(target.url)?.number;
      return n === void 0 ? `changes since ${target.ref}` : `pull request #${n}: changes since ${target.ref}`;
    }
  }
}
function diffCommand(target) {
  switch (target.kind) {
    case "base":
      return `roast diff ${shellArg(target.ref)}`;
    case "uncommitted":
      return "roast diff --uncommitted";
    case "staged":
      return "roast diff --staged";
    case "pr":
      return `roast diff ${shellArg(target.url)}`;
  }
}
function diffReviewName(diff) {
  return `${diff.branch} (${describeTarget(diff.target)})`;
}
function diffLabel(diff) {
  return `${diff.branch}: ${describeTarget(diff.target)}`;
}
function emptyDiffMessage(target) {
  switch (target.kind) {
    case "base":
    case "pr":
      return `nothing to review: no changes since ${target.ref}`;
    case "uncommitted":
      return "nothing to review: no uncommitted changes";
    case "staged":
      return "nothing to review: nothing is staged";
  }
}
function escapeName(name) {
  return name.replace(/\//g, "~").replace(
    /[^A-Za-z0-9._\-~+=,@]/g,
    (c) => [...Buffer.from(c, "utf8")].map((b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`).join("")
  );
}
function diffStateName(branch, detached, target) {
  const who = detached ? `detached-${branch}` : branch;
  const what = target.kind === "base" || target.kind === "pr" ? target.ref : target.kind;
  return `${escapeName(who)}@${escapeName(what)}`;
}
var DIFF_STATE_DIR = "diff";
function diffStateDir(root) {
  return path3.join(root, STATE_DIR, DIFF_STATE_DIR);
}
function diffStatePath(root, name) {
  return path3.join(diffStateDir(root), `${name}.json`);
}

// src/diff/session.ts
var MAX_SIDE_BYTES = 1024 * 1024;
function languageFor(file) {
  const type = fileTypeFor(file);
  if (type?.kind === "markdown") return "markdown";
  return type?.kind === "code" ? type.language : void 0;
}
function runGh(args, cwd) {
  return new Promise((resolve) => {
    execFile2("gh", args, { cwd, maxBuffer: 16 * 1024 * 1024, encoding: "utf8", env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } }, (err, stdout, stderr) => {
      const missing = err?.code === "ENOENT";
      const code = err ? typeof err.code === "number" ? err.code : 1 : 0;
      resolve({ code, stdout, stderr, missing });
    });
  });
}
async function prBranches(root, url) {
  const result = await runGh(["pr", "view", url, "--json", "baseRefName,headRefName"], root);
  if (result.missing) throw new DiffArgError("roast diff <pr-url> needs the GitHub CLI (gh): https://cli.github.com");
  if (result.code !== 0) throw new DiffArgError(`gh couldn't read ${url}: ${result.stderr.trim() || `exit code ${result.code}`}`);
  let data;
  try {
    data = JSON.parse(result.stdout);
  } catch {
    throw new DiffArgError(`gh pr view gave something that isn't JSON for ${url}`);
  }
  if (typeof data.baseRefName !== "string" || typeof data.headRefName !== "string" || !data.baseRefName || !data.headRefName) {
    throw new DiffArgError(`gh pr view didn't name the branches of ${url}`);
  }
  return { base: data.baseRefName, head: data.headRefName };
}
async function sinceBase(root, ref, shownAs = ref) {
  if (!await resolveCommit(root, ref)) throw new DiffArgError(`can't find ${shownAs}: give a branch or commit to compare against`);
  if (!await hasHead(root)) throw new DiffArgError(`this branch has no commits yet: use roast diff --uncommitted`);
  const base = await mergeBase(root, ref);
  if (!base) throw new DiffArgError(`${shownAs} and HEAD share no history`);
  return { kind: "rev", rev: base };
}
async function headOrEmpty(root) {
  return { kind: "rev", rev: await hasHead(root) ? "HEAD" : await emptyTree(root) };
}
async function resolveDiff(root, spec) {
  const { branch, detached } = await currentBranch(root).catch(() => ({ branch: "HEAD", detached: true }));
  const worktree = { kind: "worktree" };
  switch (spec.kind) {
    case "default": {
      const ref = await hasHead(root) ? await defaultBranch(root) : null;
      const base = ref ? await mergeBase(root, ref) : null;
      if (ref && base) return { root, branch, detached, target: { kind: "base", ref }, oldSide: { kind: "rev", rev: base }, newSide: worktree };
      return {
        root,
        branch,
        detached,
        target: { kind: "uncommitted" },
        oldSide: await headOrEmpty(root),
        newSide: worktree,
        fellBack: ref ? `${ref} and HEAD share no history` : "no default branch to compare against (tried origin/HEAD, origin/main, main, origin/master, master)"
      };
    }
    case "base":
      return { root, branch, detached, target: { kind: "base", ref: spec.ref }, oldSide: await sinceBase(root, spec.ref), newSide: worktree };
    case "uncommitted":
      return { root, branch, detached, target: { kind: "uncommitted" }, oldSide: await headOrEmpty(root), newSide: worktree };
    case "staged":
      return { root, branch, detached, target: { kind: "staged" }, oldSide: await headOrEmpty(root), newSide: { kind: "index" } };
    case "pr": {
      const pr = await prBranches(root, spec.url);
      if (detached || branch !== pr.head) throw new DiffArgError(`check it out first: gh pr checkout ${spec.number}`);
      const remote = `origin/${pr.base}`;
      const ref = await resolveCommit(root, remote) ? remote : pr.base;
      return {
        root,
        branch,
        detached,
        target: { kind: "pr", url: spec.url, ref: pr.base },
        oldSide: await sinceBase(root, ref, pr.base),
        newSide: worktree
      };
    }
  }
}
async function buildDiff(resolved) {
  const oldRev = resolved.oldSide.kind === "rev" ? resolved.oldSide.rev : "HEAD";
  let patch;
  try {
    patch = resolved.newSide.kind === "index" ? await stagedDiff(resolved.root, oldRev) : await workingTreeDiff(resolved.root, oldRev);
  } catch (err) {
    if (err instanceof GitError) throw new DiffArgError(err.message);
    throw err;
  }
  const files = parseDiffToFiles(patch).map((f) => {
    const binary = isContentlessBinaryPatch(f.patch);
    const file = {
      path: f.path,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      patch: binary ? "" : f.patch,
      binary
    };
    if (f.oldPath !== void 0) file.oldPath = f.oldPath;
    const language = languageFor(f.path);
    if (language !== void 0) file.language = language;
    return file;
  });
  return { ...resolved, files };
}
async function readSides(snapshot, file) {
  const entry = snapshot.files.find((f) => f.path === file);
  if (!entry) return { error: "not-in-diff" };
  if (entry.binary) return { error: "binary" };
  const oldPath = entry.oldPath ?? entry.path;
  const old = entry.status === "added" ? void 0 : await readSide(snapshot.root, snapshot.oldSide, oldPath, MAX_SIDE_BYTES);
  const now = entry.status === "deleted" ? void 0 : await readSide(snapshot.root, snapshot.newSide, entry.path, MAX_SIDE_BYTES);
  if (old === null || now === null) return { error: "too-big" };
  return { old: old ?? null, new: now ?? null };
}

// src/server/client.ts
import http from "node:http";
function requestJson(port, method, path10, body, timeoutMs = 5e3) {
  return new Promise((resolve, reject) => {
    const payload = body === void 0 ? void 0 : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: path10,
        timeout: timeoutMs,
        headers: payload === void 0 ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => {
          let parsed = void 0;
          try {
            parsed = text ? JSON.parse(text) : void 0;
          } catch {
            parsed = text;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error("request timed out")));
    req.on("error", reject);
    req.end(payload);
  });
}

// src/server/port.ts
import { createHash } from "node:crypto";
import http2 from "node:http";
var PORT_BASE = 4e4;
var PORT_RANGE = 1e4;
var PORT_TRIES = 8;
var PROBE_HEADER = "x-roast-probe";
function derivePort(absPath) {
  const hash = createHash("sha256").update(absPath).digest();
  return PORT_BASE + hash.readUInt32BE(0) % PORT_RANGE;
}
function candidatePorts(absPath, envPort = process.env.ROAST_PORT) {
  const fixed = parseEnvPort(envPort);
  if (fixed !== void 0) return [fixed];
  const base = derivePort(absPath);
  return Array.from({ length: PORT_TRIES }, (_, i) => base + i).filter((p) => p <= 65535);
}
function parseEnvPort(value) {
  if (value === void 0 || value.trim() === "") return void 0;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`ROAST_PORT must be a port number, got "${value}"`);
  return n;
}
function probeHealth(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const req = http2.get(
      { host: "127.0.0.1", port, path: "/api/health", headers: { [PROBE_HEADER]: "1" }, timeout: timeoutMs },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
          if (body.length > 64 * 1024) req.destroy();
        });
        res.on("end", () => {
          try {
            const data = JSON.parse(body);
            if (res.statusCode === 200 && typeof data.path === "string" && typeof data.session === "string") {
              resolve(data);
            } else resolve(null);
          } catch {
            resolve(null);
          }
        });
        res.on("error", () => resolve(null));
      }
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
  });
}
async function findRunningServer(absPath, envPort = process.env.ROAST_PORT) {
  const fixed = parseEnvPort(envPort);
  if (fixed === 0) return null;
  for (const port of candidatePorts(absPath, envPort)) {
    const health = await probeHealth(port);
    if (health?.path === absPath) return port;
  }
  return null;
}
function tryListen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off("listening", onListening);
      if (err.code === "EADDRINUSE" || err.code === "EACCES") resolve(false);
      else reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve(true);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ port, host: "127.0.0.1", exclusive: true });
  });
}
async function listenForFile(server, absPath, envPort = process.env.ROAST_PORT) {
  const ports = candidatePorts(absPath, envPort);
  for (const port of ports) {
    if (await tryListen(server, port)) {
      const address = server.address();
      return { kind: "listening", port: typeof address === "object" && address ? address.port : port };
    }
    const health = await probeHealth(port);
    if (health?.path === absPath) return { kind: "busy", port };
  }
  throw new Error(`no free port: tried ${ports.join(", ")}. Set ROAST_PORT to pick one.`);
}

// src/server/server.ts
import { randomBytes as randomBytes2 } from "node:crypto";
import fs6 from "node:fs";
import http3 from "node:http";

// src/shared/api.ts
function isClearable(t) {
  return t.state === "resolved" && !t.messages.some((m) => m.status === "draft");
}
function canSubmit(state) {
  const hasDrafts = state.threads.some((t) => t.messages.some((m) => m.status === "draft"));
  if (hasDrafts) return true;
  return state.threads.every((t) => t.state === "resolved");
}

// src/store/review.ts
var ReviewError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
function findThread(state, threadId) {
  const thread = state.threads.find((t) => t.id === threadId);
  if (!thread) throw new ReviewError(404, `no thread ${threadId}`);
  return thread;
}
function findMessage(state, messageId) {
  for (const thread of state.threads) {
    const message = thread.messages.find((m) => m.id === messageId);
    if (message) return { thread, message };
  }
  throw new ReviewError(404, `no message ${messageId}`);
}
function cleanText(text) {
  if (typeof text !== "string" || text.trim() === "") throw new ReviewError(400, "text must be a non-empty string");
  return text;
}
var EDGE = 1e-6;
function validateRect(rect) {
  if (typeof rect !== "object" || rect === null) throw new ReviewError(400, "anchor.rect must be an object");
  const r = rect;
  const frac = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
  if (!frac(r.x) || !frac(r.y) || !frac(r.w) || !frac(r.h) || r.w === 0 || r.h === 0 || r.x + r.w > 1 + EDGE || r.y + r.h > 1 + EDGE) {
    throw new ReviewError(400, "anchor.rect needs x, y, w, h as fractions of the page, inside it, with w and h above 0");
  }
  return { x: r.x, y: r.y, w: r.w, h: r.h };
}
var MAX_FIGURE_SRC = 2048;
function validateFigure(figure) {
  if (typeof figure !== "object" || figure === null) throw new ReviewError(400, "anchor.figure must be an object");
  const f = figure;
  if (f.kind === "image") {
    if (typeof f.src !== "string" || f.src.trim() === "" || f.src.length > MAX_FIGURE_SRC || /[\0\r\n]/.test(f.src)) {
      throw new ReviewError(400, "an image figure needs its src, as written in the doc, on one line");
    }
    return { kind: "image", src: f.src };
  }
  if (f.kind === "diagram") {
    if (f.src !== void 0) throw new ReviewError(400, "a diagram figure has no src: its lines name it");
    return { kind: "diagram" };
  }
  throw new ReviewError(400, 'anchor.figure.kind must be "image" or "diagram"');
}
function validateAnchor(anchor) {
  if (typeof anchor !== "object" || anchor === null) throw new ReviewError(400, "anchor must be an object");
  const a = anchor;
  if (typeof a.quote !== "string") throw new ReviewError(400, "anchor needs a quote");
  let out;
  if (a.page !== void 0) {
    if (typeof a.page !== "number" || !Number.isInteger(a.page) || a.page < 1) throw new ReviewError(400, "anchor.page must be a 1-based page number");
    if (a.startLine !== 0 || a.endLine !== 0) throw new ReviewError(400, "a page anchor has startLine and endLine 0");
    if (a.figure !== void 0) throw new ReviewError(400, "a page anchor has no figure");
    out = { quote: a.quote, startLine: 0, endLine: 0, page: a.page };
    if (a.rect !== void 0) out.rect = validateRect(a.rect);
  } else {
    const isLine = (n) => typeof n === "number" && Number.isInteger(n) && n >= 1;
    if (!isLine(a.startLine) || !isLine(a.endLine) || a.endLine < a.startLine) {
      throw new ReviewError(400, "anchor needs a quote and 1-based startLine <= endLine");
    }
    out = { quote: a.quote, startLine: a.startLine, endLine: a.endLine };
    if (a.figure !== void 0) {
      out.figure = validateFigure(a.figure);
      if (a.rect === void 0) throw new ReviewError(400, "a figure anchor marks an area: it needs anchor.rect");
      out.rect = validateRect(a.rect);
    } else if (a.rect !== void 0) throw new ReviewError(400, "anchor.rect needs a page or a figure");
  }
  if ("hint" in a) out.hint = a.hint;
  return out;
}
function validateDiffAnchor(anchor, files) {
  if (typeof anchor !== "object" || anchor === null) throw new ReviewError(400, "anchor must be an object");
  const a = anchor;
  if (typeof a.path !== "string" || a.path === "") throw new ReviewError(400, "a diff anchor needs the file's path");
  if (a.page !== void 0 || a.rect !== void 0) throw new ReviewError(400, "a diff anchor has no page or rect");
  const file = files.find((f) => f.path === a.path);
  if (!file) throw new ReviewError(400, `${a.path} isn't in this diff`);
  let out;
  if (a.startLine === 0 && a.endLine === 0 && a.side === void 0) {
    out = { quote: "", startLine: 0, endLine: 0, path: file.path };
  } else {
    if (a.side !== "old" && a.side !== "new") throw new ReviewError(400, 'a line comment on a diff needs side "old" or "new"');
    const isLine = (n) => typeof n === "number" && Number.isInteger(n) && n >= 1;
    if (!isLine(a.startLine) || !isLine(a.endLine) || a.endLine < a.startLine) {
      throw new ReviewError(400, "a line comment on a diff needs 1-based startLine <= endLine");
    }
    if (file.binary) throw new ReviewError(400, `${file.path} is binary: comment on the whole file`);
    const reading = readAnchor(patchSideLines(file.patch, a.side), a.startLine, a.endLine);
    if (!reading) throw new ReviewError(400, `lines ${a.startLine}-${a.endLine} (${a.side}) of ${file.path} aren't all in the diff`);
    out = { quote: reading.text, startLine: a.startLine, endLine: a.endLine, path: file.path, side: a.side, context: reading.context };
  }
  if ("hint" in a) out.hint = a.hint;
  return out;
}
function yourMessage(state, text) {
  const tagged = mentionsAgent(text);
  const message = {
    id: newMessageId(state),
    author: "you",
    text,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    status: tagged ? "sent" : "draft",
    mentionsAgent: tagged
  };
  if (tagged) message.round = state.round;
  return message;
}
function checkCutAnchor(anchor) {
  if (anchor === null) throw new ReviewError(400, "a cut needs a passage: it can't take the whole file");
  if (anchor.rect !== void 0 || anchor.figure !== void 0) throw new ReviewError(400, "a cut takes text, not a marked area or a figure");
  if (anchor.quote.trim() === "") throw new ReviewError(400, "a cut needs the passage to remove (a non-empty quote)");
  if (anchor.path !== void 0 && anchor.side !== "new") throw new ReviewError(400, "a cut on a diff takes new-side lines");
}
function cutNote(text) {
  if (typeof text !== "string") throw new ReviewError(400, "text must be a string");
  return text.trim() === "" ? "" : text;
}
var isCutNote = (thread, message) => thread.kind === "cut" && thread.messages[0] === message;
function createThread(state, anchor, text, check = validateAnchor, cut = false) {
  if (typeof cut !== "boolean") throw new ReviewError(400, "cut must be a boolean");
  const body = cut ? cutNote(text) : cleanText(text);
  const checked = anchor === null ? null : check(anchor);
  if (cut) checkCutAnchor(checked);
  const thread = {
    id: newThreadId(state),
    ...cut ? { kind: "cut" } : {},
    anchor: checked,
    state: "open",
    lost: false,
    messages: []
  };
  const message = yourMessage(state, body);
  thread.messages.push(message);
  state.threads.push(thread);
  return { thread, question: message.mentionsAgent };
}
function setThreadState(thread, next, by) {
  thread.state = next;
  if (next === "resolved") thread.resolvedBy = by;
  else delete thread.resolvedBy;
}
function replyToThread(state, threadId, text) {
  const body = cleanText(text);
  const thread = findThread(state, threadId);
  const message = yourMessage(state, body);
  thread.messages.push(message);
  setThreadState(thread, "open", "you");
  return { thread, question: message.mentionsAgent };
}
function updateThread(state, threadId, patch) {
  if (typeof patch !== "object" || patch === null) throw new ReviewError(400, "body must be an object");
  const p = patch;
  const thread = findThread(state, threadId);
  if (p.state !== void 0 && p.state !== "open" && p.state !== "resolved") {
    throw new ReviewError(400, 'state must be "open" or "resolved"');
  }
  if (p.lost !== void 0 && typeof p.lost !== "boolean") throw new ReviewError(400, "lost must be a boolean");
  const anchor = p.anchor === void 0 ? void 0 : validateAnchor(p.anchor);
  if (p.state !== void 0) setThreadState(thread, p.state, "you");
  if (anchor !== void 0) {
    if (thread.anchor === null) throw new ReviewError(400, "a whole-file thread has no anchor to move");
    if (thread.anchor.picture !== void 0) anchor.picture = thread.anchor.picture;
    thread.anchor = anchor;
  }
  if (p.lost !== void 0) thread.lost = p.lost;
  return thread;
}
function checkPictureMove(state, threadId, anchor) {
  const thread = findThread(state, threadId);
  if (!thread.anchor?.rect || thread.messages.some((m) => m.status !== "draft")) {
    throw new ReviewError(409, "only a draft region comment's marks can move");
  }
  if (typeof anchor !== "object" || anchor === null || anchor.rect === void 0) {
    throw new ReviewError(400, "a picture goes with a region comment (anchor.rect)");
  }
}
function draftOrRefuse(state, messageId) {
  const found = findMessage(state, messageId);
  if (found.message.status !== "draft") throw new ReviewError(409, "only drafts can be changed");
  return found;
}
function editDraft(state, messageId, text) {
  const { thread, message } = draftOrRefuse(state, messageId);
  const body = isCutNote(thread, message) ? cutNote(text) : cleanText(text);
  message.text = body;
  if (mentionsAgent(body)) {
    message.mentionsAgent = true;
    message.status = "sent";
    message.round = state.round;
    return { thread, question: true };
  }
  return { thread, question: false };
}
function deleteDraft(state, messageId) {
  const { thread, message } = draftOrRefuse(state, messageId);
  thread.messages = thread.messages.filter((m) => m !== message);
  if (thread.messages.length === 0) {
    state.threads = state.threads.filter((t) => t !== thread);
    return null;
  }
  return thread;
}
function clearResolved(state, threadIds = void 0) {
  if (threadIds !== void 0 && (!Array.isArray(threadIds) || !threadIds.every((id) => typeof id === "string"))) {
    throw new ReviewError(400, "threadIds must be an array of thread ids");
  }
  const only = threadIds === void 0 ? null : new Set(threadIds);
  const removed = state.threads.filter((t) => isClearable(t) && (only === null || only.has(t.id)));
  if (removed.length > 0) state.threads = state.threads.filter((t) => !removed.includes(t));
  return removed;
}
function submit(state) {
  if (!canSubmit(state)) throw new ReviewError(409, "nothing to submit: no drafts, and some threads are still open");
  const drafts = state.threads.flatMap((t) => t.messages.filter((m) => m.status === "draft"));
  if (drafts.length === 0) {
    state.finished = true;
    return { outcome: "finished" };
  }
  const closedRound = state.round;
  for (const m of drafts) {
    m.status = "sent";
    m.round = closedRound;
  }
  state.round = closedRound + 1;
  return { outcome: "submitted", closedRound };
}
function addAgentReply(state, threadId, text, resolve = false) {
  if (typeof threadId !== "string") throw new ReviewError(400, "threadId must be a string");
  if (typeof resolve !== "boolean") throw new ReviewError(400, "resolve must be a boolean");
  const body = cleanText(text);
  const thread = findThread(state, threadId);
  thread.messages.push({
    id: newMessageId(state),
    author: "agent",
    text: body,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    status: "sent",
    mentionsAgent: false,
    round: state.round
  });
  if (resolve) setThreadState(thread, "resolved", "agent");
  return thread;
}

// src/store/picture.ts
import fs3 from "node:fs";
import path4 from "node:path";
import zlib from "node:zlib";
var MAX_PICTURE_BYTES = 2 * 1024 * 1024;
var PREFIX = "data:image/png;base64,";
var SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function isPng(buf) {
  if (buf.length < SIGNATURE.length + 12 * 2 + 13 || !buf.subarray(0, 8).equals(SIGNATURE)) return false;
  let at = 8;
  let first = true;
  while (at + 12 <= buf.length) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    if (end > buf.length) return false;
    if (first) {
      if (type !== "IHDR" || length !== 13) return false;
      if (buf.readUInt32BE(at + 8) === 0 || buf.readUInt32BE(at + 12) === 0) return false;
      first = false;
    }
    const crc = buf.readUInt32BE(end - 4);
    if (zlib.crc32(buf.subarray(at + 4, end - 4)) !== crc) return false;
    if (type === "IEND") return end === buf.length;
    at = end;
  }
  return false;
}
function decodePicture(value) {
  if (typeof value !== "string" || !value.startsWith(PREFIX)) {
    throw new ReviewError(400, "picture must be a data:image/png;base64 URL");
  }
  const b64 = value.slice(PREFIX.length);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) throw new ReviewError(400, "picture isn't valid base64");
  if (b64.length / 4 * 3 > MAX_PICTURE_BYTES + 2) throw new ReviewError(413, "picture is larger than 2 MB");
  const buf = Buffer.from(b64, "base64");
  if (buf.length > MAX_PICTURE_BYTES) throw new ReviewError(413, "picture is larger than 2 MB");
  if (!isPng(buf)) throw new ReviewError(400, "picture isn't a PNG");
  return buf;
}
function pictureRelPath(absFile, threadId) {
  return `${STATE_DIR}/${path4.basename(absFile)}.pictures/${threadId}.png`;
}
function savePicture(absFile, threadId, png) {
  const rel = pictureRelPath(absFile, threadId);
  const abs = path4.join(path4.dirname(absFile), ...rel.split("/"));
  fs3.mkdirSync(path4.dirname(abs), { recursive: true });
  fs3.writeFileSync(abs, png);
  return rel;
}
function removePicture(absFile, rel) {
  if (!rel) return;
  const dir = path4.join(path4.dirname(absFile), STATE_DIR, `${path4.basename(absFile)}.pictures`);
  const abs = path4.resolve(path4.dirname(absFile), rel);
  if (path4.dirname(abs) !== dir) return;
  try {
    fs3.rmSync(abs, { force: true });
  } catch {
  }
}

// src/server/asset.ts
import fs4 from "node:fs";
import path5 from "node:path";
var MAX_ASSET_BYTES = 20 * 1024 * 1024;
var TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml"
};
var ASSET_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:";
var inside = (dir, p) => p === dir || p.startsWith(dir.endsWith(path5.sep) ? dir : dir + path5.sep);
function repoRootOf(dir) {
  for (let d = dir; ; ) {
    if (fs4.existsSync(path5.join(d, ".git"))) return d;
    const up = path5.dirname(d);
    if (up === d) return null;
    d = up;
  }
}
var realOrNull = (p) => {
  try {
    return fs4.realpathSync(p);
  } catch {
    return null;
  }
};
function resolveAsset(docPath, src) {
  const bare = src.trim().replace(/[?#].*$/s, "");
  if (!bare || bare.includes("\0")) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(bare) && !/^[a-z]:[\\/]/i.test(bare)) return null;
  if (bare.startsWith("//") || bare.startsWith("\\\\")) return null;
  const docDir = realOrNull(path5.dirname(docPath));
  if (!docDir) return null;
  const roots = [docDir];
  const repo = repoRootOf(docDir);
  if (repo && repo !== docDir) roots.push(repo);
  const candidates = [bare];
  if (bare.includes("%")) {
    try {
      const decoded = decodeURIComponent(bare);
      if (decoded !== bare && !decoded.includes("\0")) candidates.push(decoded);
    } catch {
    }
  }
  for (const candidate of candidates) {
    const resolved = path5.resolve(docDir, candidate);
    const type = TYPES[path5.extname(resolved).toLowerCase()];
    if (!type) continue;
    const real = realOrNull(resolved);
    if (!real) continue;
    const realType = TYPES[path5.extname(real).toLowerCase()];
    if (!realType || !roots.some((root) => inside(root, real))) continue;
    let stat;
    try {
      stat = fs4.statSync(real);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_ASSET_BYTES) continue;
    return { file: real, contentType: realType, size: stat.size };
  }
  return null;
}

// src/server/static.ts
import fs5 from "node:fs";
import path6 from "node:path";
import { fileURLToPath } from "node:url";
var CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".pdf": "application/pdf"
};
function contentTypeFor(file) {
  return CONTENT_TYPES[path6.extname(file).toLowerCase()] ?? "application/octet-stream";
}
function resolveUiDir(env = process.env, moduleUrl = import.meta.url) {
  if (env.ROAST_UI_DIR) return path6.resolve(env.ROAST_UI_DIR);
  const here = path6.dirname(fileURLToPath(moduleUrl));
  for (const candidate of [path6.join(here, "ui"), path6.join(here, "..", "..", "dist", "ui")]) {
    if (fs5.existsSync(path6.join(candidate, "index.html"))) return candidate;
  }
  return null;
}
var PLACEHOLDER_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>roast</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 36rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5">
<h1>roast</h1>
<p>The review tab isn't built yet. Run <code>npm run build:ui</code> in the roast folder, then reload this page.</p>
</body>
</html>
`;
function serveStatic(uiDir, pathname, req, res) {
  const head = req.method === "HEAD";
  const send = (status, type, body) => {
    res.writeHead(status, {
      "content-type": type,
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff"
    });
    res.end(head ? void 0 : body);
  };
  const indexPath = uiDir ? path6.join(uiDir, "index.html") : null;
  if (pathname === "/" || pathname === "/index.html") {
    if (indexPath && fs5.existsSync(indexPath)) send(200, CONTENT_TYPES[".html"], fs5.readFileSync(indexPath));
    else send(200, CONTENT_TYPES[".html"], PLACEHOLDER_HTML);
    return;
  }
  if (!uiDir) {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    send(400, "text/plain; charset=utf-8", "bad path\n");
    return;
  }
  const root = path6.resolve(uiDir);
  const file = path6.resolve(root, "." + decoded);
  if (decoded.includes("\0") || !file.startsWith(root + path6.sep)) {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  let stat;
  try {
    stat = fs5.statSync(file);
  } catch {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  if (!stat.isFile()) {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  send(200, contentTypeFor(file), fs5.readFileSync(file));
}

// src/server/server.ts
var MAX_BODY = 1024 * 1024;
var MAX_THREAD_BODY = 3 * 1024 * 1024;
var HttpError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(text);
}
function readJson(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, "body too large"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > limit) return;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw.trim() === "") return resolve(void 0);
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, "body isn't valid JSON"));
      }
    });
    req.on("error", reject);
  });
}
function field(body, key) {
  return typeof body === "object" && body !== null ? body[key] : void 0;
}
function createRoastServer(opts) {
  const session = randomBytes2(8).toString("hex");
  const state = opts.state;
  let rev = 1;
  let accepting = true;
  let resolveWake;
  const wake = new Promise((resolve) => {
    resolveWake = resolve;
  });
  const port = () => {
    const address = server.address();
    return typeof address === "object" && address ? address.port : 0;
  };
  const changed = () => {
    saveState(opts.statePath, state);
    rev += 1;
  };
  const endWait = (reason) => {
    accepting = false;
    resolveWake(reason);
  };
  const mutate = (fn) => {
    if (!accepting) throw new HttpError(503, "roast is ending this wait; try again when it restarts");
    const before = JSON.stringify(state);
    try {
      const result = fn();
      changed();
      return result;
    } catch (err) {
      const restored = JSON.parse(before);
      Object.assign(state, restored);
      throw err;
    }
  };
  const threadResponse = (thread) => ({ rev, thread });
  const hostAllowed = (host) => host === `127.0.0.1:${port()}` || host === `localhost:${port()}`;
  const originAllowed = (origin) => origin === void 0 || origin === `http://127.0.0.1:${port()}` || origin === `http://localhost:${port()}`;
  const diff = opts.diff;
  const handleApi = async (req, res, url) => {
    const pathname = url.pathname;
    const method = req.method ?? "GET";
    const parts = pathname.split("/").filter(Boolean).slice(1);
    const route = (m, ...segments) => method === m && parts.length === segments.length && segments.every((s, i) => s === "*" || s === parts[i]);
    if (route("GET", "health")) {
      if (req.headers[PROBE_HEADER] === void 0) opts.onTabHealth?.();
      const body = { session, rev, path: opts.absPath };
      return sendJson(res, 200, body);
    }
    if (route("GET", "state") && diff) {
      const body = {
        session,
        rev,
        displayPath: opts.displayPath,
        kind: "diff",
        text: "",
        state,
        diff: { label: diff.label, files: diff.files }
      };
      return sendJson(res, 200, body);
    }
    if (route("GET", "diff", "sides")) {
      if (!diff) throw new HttpError(404, "not a diff review");
      const file = url.searchParams.get("path");
      if (!file) throw new HttpError(400, "give the file with ?path=");
      const sides = await diff.readSides(file);
      if ("error" in sides) {
        if (sides.error === "not-in-diff") throw new HttpError(404, `${file} isn't in this diff`);
        throw new HttpError(404, sides.error === "binary" ? `${file} is binary` : `${file} is larger than 1 MB`);
      }
      const body = { old: sides.old, new: sides.new };
      return sendJson(res, 200, body);
    }
    if (route("GET", "state")) {
      const type = fileTypeFor(opts.absPath) ?? { kind: "markdown" };
      let text = "";
      if (isTextKind(type.kind)) {
        try {
          text = fs6.readFileSync(opts.absPath, "utf8");
        } catch {
          throw new HttpError(500, "can't read the reviewed file");
        }
      }
      const body = { session, rev, displayPath: opts.displayPath, kind: type.kind, language: type.language, text, state };
      return sendJson(res, 200, body);
    }
    if (route("GET", "file")) {
      if (diff) throw new HttpError(404, "a diff review has no single file; see GET /api/state and /api/diff/sides");
      let bytes;
      try {
        bytes = fs6.readFileSync(opts.absPath);
      } catch {
        throw new HttpError(500, "can't read the reviewed file");
      }
      res.writeHead(200, {
        "content-type": contentTypeFor(opts.absPath),
        "content-length": bytes.length,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      });
      res.end(bytes);
      return;
    }
    if (route("GET", "asset")) {
      const kind = (fileTypeFor(opts.absPath) ?? { kind: "markdown" }).kind;
      const src = url.searchParams.get("src");
      const asset = !diff && kind === "markdown" && src ? resolveAsset(opts.absPath, src) : null;
      if (!asset) throw new HttpError(404, "no such image");
      let bytes;
      try {
        bytes = fs6.readFileSync(asset.file);
      } catch {
        throw new HttpError(404, "no such image");
      }
      if (bytes.length > MAX_ASSET_BYTES) throw new HttpError(404, "no such image");
      res.writeHead(200, {
        "content-type": asset.contentType,
        "content-length": bytes.length,
        "cache-control": "no-cache",
        "content-security-policy": ASSET_CSP,
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff"
      });
      res.end(bytes);
      return;
    }
    if (route("POST", "threads")) {
      const body = await readJson(req, MAX_THREAD_BODY);
      const rawPicture = field(body, "picture");
      let picture = null;
      const anchor = field(body, "anchor");
      const kind = diff ? "diff" : (fileTypeFor(opts.absPath) ?? { kind: "markdown" }).kind;
      if (field(anchor, "figure") !== void 0 && kind !== "markdown") throw new HttpError(400, "figures are for markdown reviews");
      if (rawPicture !== void 0) {
        if (kind === "diff" || isTextKind(kind) && (kind !== "markdown" || field(anchor, "figure") === void 0)) {
          throw new HttpError(400, "pictures are for PDF and image reviews, and figures in markdown");
        }
        if (field(anchor, "rect") === void 0) throw new HttpError(400, "a picture goes with a region comment (anchor.rect)");
        picture = decodePicture(rawPicture);
      }
      const { thread, question } = mutate(() => {
        const check = diff ? (a) => validateDiffAnchor(a, diff.files) : void 0;
        const made = createThread(state, field(body, "anchor") ?? null, field(body, "text"), check, field(body, "cut") ?? false);
        if (picture && made.thread.anchor) made.thread.anchor.picture = savePicture(opts.absPath, made.thread.id, picture);
        return made;
      });
      sendJson(res, 200, threadResponse(thread));
      if (question) endWait({ kind: "question", threadId: thread.id });
      return;
    }
    if (route("POST", "threads", "clear-resolved")) {
      const body = await readJson(req);
      const removed = mutate(() => clearResolved(state, field(body, "threadIds")));
      for (const t of removed) removePicture(opts.absPath, t.anchor?.picture);
      const out = { rev, removed: removed.map((t) => t.id) };
      return sendJson(res, 200, out);
    }
    if (route("POST", "threads", "*", "messages")) {
      const body = await readJson(req);
      const { thread, question } = mutate(() => replyToThread(state, parts[1], field(body, "text")));
      sendJson(res, 200, threadResponse(thread));
      if (question) endWait({ kind: "question", threadId: thread.id });
      return;
    }
    if (route("PATCH", "threads", "*")) {
      const body = await readJson(req, MAX_THREAD_BODY);
      if (diff && ["anchor", "lost", "changed", "picture"].some((key) => field(body, key) !== void 0)) {
        throw new HttpError(400, "roast re-attaches diff threads itself: send only state");
      }
      const rawPicture = field(body, "picture");
      const picture = rawPicture === void 0 ? null : decodePicture(rawPicture);
      const thread = mutate(() => {
        if (picture) checkPictureMove(state, parts[1], field(body, "anchor"));
        const t = updateThread(state, parts[1], body);
        if (picture && t.anchor) t.anchor.picture = savePicture(opts.absPath, t.id, picture);
        return t;
      });
      return sendJson(res, 200, threadResponse(thread));
    }
    if (route("PATCH", "messages", "*")) {
      const body = await readJson(req);
      const { thread, question } = mutate(() => editDraft(state, parts[1], field(body, "text")));
      sendJson(res, 200, threadResponse(thread));
      if (question) endWait({ kind: "question", threadId: thread.id });
      return;
    }
    if (route("DELETE", "messages", "*")) {
      const owner = state.threads.find((t) => t.messages.some((m) => m.id === parts[1]));
      const picture = owner?.anchor?.picture;
      const thread = mutate(() => deleteDraft(state, parts[1]));
      if (owner && thread === null) removePicture(opts.absPath, picture);
      return sendJson(res, 200, threadResponse(thread));
    }
    if (route("POST", "submit")) {
      const result = mutate(() => submit(state));
      const body = { rev, outcome: result.outcome };
      sendJson(res, 200, body);
      endWait(result.outcome === "finished" ? { kind: "finished" } : { kind: "submitted", closedRound: result.closedRound });
      return;
    }
    if (route("POST", "agent-replies")) {
      const body = await readJson(req);
      const thread = mutate(() => addAgentReply(state, field(body, "threadId"), field(body, "text"), field(body, "resolve") ?? false));
      return sendJson(res, 200, threadResponse(thread));
    }
    throw new HttpError(404, `no such endpoint: ${method} ${pathname}`);
  };
  const server = http3.createServer((req, res) => {
    const handle = async () => {
      if (!hostAllowed(req.headers.host)) throw new HttpError(403, "wrong host");
      const method = req.method ?? "GET";
      if (method !== "GET" && method !== "HEAD" && !originAllowed(req.headers.origin)) {
        throw new HttpError(403, "cross-origin request refused");
      }
      let url;
      try {
        url = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        throw new HttpError(400, "bad URL");
      }
      const pathname = url.pathname;
      if (pathname === "/api" || pathname.startsWith("/api/")) return handleApi(req, res, url);
      if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method not allowed");
      serveStatic(opts.uiDir, pathname, req, res);
    };
    handle().catch((err) => {
      const status = err instanceof HttpError || err instanceof ReviewError ? err.status : 500;
      const message = status === 500 ? "internal error" : err.message;
      if (status === 500) process.stderr.write(`roast: ${err?.message ?? String(err)}
`);
      if (res.headersSent) res.end();
      else sendJson(res, status, { error: message });
    });
  });
  return {
    server,
    session,
    getRev: () => rev,
    getState: () => state,
    wake,
    stopChanges: () => {
      accepting = false;
    },
    close: () => new Promise((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
      server.closeAllConnections();
    })
  };
}

// src/cli/azulejo.ts
import { execFile as execFile3 } from "node:child_process";
import fs7 from "node:fs";
import os from "node:os";
import path7 from "node:path";
var AZJ_TIMEOUT_MS = 5e3;
function inAzulejo(env = process.env) {
  return env.ROAST_AZULEJO !== "0" && Boolean(env.AZULEJO_TILE_ID || env.HERDR_PANE_ID);
}
function bundleCandidates(env = process.env) {
  const override = env.ROAST_AZJ_CANDIDATES;
  if (override !== void 0) return override.split(path7.delimiter).filter(Boolean);
  const inApp = path7.join("Azulejo.app", "Contents", "MacOS", "azj");
  return [path7.join("/Applications", inApp), path7.join(os.homedir(), "Applications", inApp)];
}
function isExecutableFile(file) {
  try {
    if (!fs7.statSync(file).isFile()) return false;
    fs7.accessSync(file, fs7.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function findAzj(env = process.env, bundles = bundleCandidates(env)) {
  const candidates = [];
  if (env.ROAST_AZJ) candidates.push(env.ROAST_AZJ);
  for (const dir of (env.PATH ?? "").split(path7.delimiter)) if (dir) candidates.push(path7.join(dir, "azj"));
  candidates.push(...bundles);
  return candidates.find(isExecutableFile) ?? null;
}
var cachedAzj;
function azjPath() {
  cachedAzj ??= { path: findAzj() };
  return cachedAzj.path;
}
function azj(args) {
  return new Promise((resolve) => {
    const bin = azjPath();
    if (!bin) return resolve({ ok: false, stdout: "", why: "not found" });
    try {
      execFile3(bin, args, { timeout: AZJ_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        if (!err) return resolve({ ok: true, stdout: String(stdout) });
        const e = err;
        const why = e.code === "ENOENT" ? "not found" : e.killed ? "timed out" : typeof e.code === "number" ? `exit ${e.code}` : "failed";
        resolve({ ok: false, stdout: String(stdout ?? ""), why });
      });
    } catch {
      resolve({ ok: false, stdout: "", why: "failed" });
    }
  });
}
async function openTile(url) {
  const res = await azj(["browser", "open", "--url", url]);
  if (!res.ok) return { why: res.why ?? "failed" };
  const m = /^tile\s+(\S+)\s*$/m.exec(res.stdout);
  return m ? { tile: m[1] } : { why: "unexpected output" };
}
async function tileShowsReview(id, port) {
  const res = await azj(["tile", "get", "--tile", id, "--json"]);
  if (!res.ok) return false;
  let data;
  try {
    data = JSON.parse(res.stdout);
  } catch {
    return false;
  }
  const kinds = [];
  const urls = [];
  collect(data, kinds, urls, 0);
  return kinds.includes("browser") && urls.some((u) => isReviewUrl(u, port));
}
function collect(value, kinds, urls, depth) {
  if (depth > 6 || typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const v of value) collect(v, kinds, urls, depth + 1);
    return;
  }
  for (const [key, v] of Object.entries(value)) {
    if (typeof v === "string") {
      if (key === "kind") kinds.push(v);
      else if (/^(url|current_?url|href)$/i.test(key)) urls.push(v);
    } else collect(v, kinds, urls, depth + 1);
  }
}
var LOOPBACK = /* @__PURE__ */ new Set(["127.0.0.1", "localhost", "[::1]"]);
function isReviewUrl(raw, port) {
  const text = raw.trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
    const host = u.hostname.replace(/\.$/, "");
    return u.protocol === "http:" && LOOPBACK.has(host) && (u.port || "80") === String(port);
  } catch {
    return false;
  }
}
async function closeTileIfReview(id, port) {
  try {
    if (await tileShowsReview(id, port)) await azj(["tile", "close", "--tile", id]);
  } catch {
  }
}
function tileFileFor(statePath) {
  return path7.join(path7.dirname(statePath), `.${path7.basename(statePath, ".json")}.azulejo.json`);
}
function readTile(statePath) {
  try {
    const data = JSON.parse(fs7.readFileSync(tileFileFor(statePath), "utf8"));
    return typeof data.tile === "string" && data.tile !== "" ? data.tile : null;
  } catch {
    return null;
  }
}
function writeTile(statePath, tile) {
  try {
    fs7.mkdirSync(path7.dirname(statePath), { recursive: true });
    fs7.writeFileSync(tileFileFor(statePath), JSON.stringify({ tile }) + "\n", "utf8");
  } catch {
  }
}
function forgetTile(statePath) {
  try {
    fs7.rmSync(tileFileFor(statePath), { force: true });
  } catch {
  }
}

// src/store/find.ts
import fs8 from "node:fs";
import path8 from "node:path";
var MAX_SEARCH_DEPTH = 6;
function findStateFiles(root, maxDepth = MAX_SEARCH_DEPTH) {
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fs8.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path8.join(dir, entry.name);
      if (entry.name === STATE_DIR) {
        found.push(...stateFilesIn(full));
        continue;
      }
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      if (depth < maxDepth) walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return found.sort();
}
function stateFilesIn(dir) {
  try {
    return fs8.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".json") && !e.name.startsWith(".")).map((e) => path8.join(dir, e.name));
  } catch {
    return [];
  }
}
function readStates(statePaths) {
  const out = [];
  for (const statePath of statePaths) {
    try {
      const state = readState(statePath);
      if (state) out.push({ statePath, state });
    } catch (err) {
      if (!(err instanceof StateFileError)) throw err;
    }
  }
  return out;
}

// src/cli/main.ts
var DEFAULT_TIMEOUT_SECONDS = 6600;
var BROWSER_WAIT_MS = 2500;
var FLUSH_MS = 300;
var REPLY_USAGE = `roast reply <thread-id> "<text>" [--resolve] [--file <path>]`;
var DIFF_USAGE = "roast diff [<base> | --uncommitted | --staged | <pr-url>] [--timeout <seconds>]";
var USAGE = `Usage:
  roast <file.md> [--timeout <seconds>]
      Open the file for review in the browser and wait for the user.
  ${DIFF_USAGE}
      Review a set of changes: everything since the default branch (or <base>),
      only what isn't committed, only what's staged, or a checked-out pull request.
  ${REPLY_USAGE}
      Reply to a thread. --resolve also resolves it: use it when you did what
      the comment asked; leave it off when you pushed back or asked a question.
`;
var CliError = class extends Error {
  code;
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
};
function parseArgs(argv, valueOptions, flagOptions = []) {
  const positionals = [];
  const options = /* @__PURE__ */ new Map();
  const flags = /* @__PURE__ */ new Set();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (flagOptions.includes(name)) {
        if (eq !== -1) throw new CliError(`--${name} takes no value`);
        flags.add(name);
        continue;
      }
      if (!valueOptions.includes(name)) throw new CliError(`unknown option --${name}`);
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === void 0) throw new CliError(`--${name} needs a value`);
      options.set(name, value);
    } else positionals.push(arg);
  }
  return { positionals, options, flags };
}
function displayPathFor(arg, cwd = process.cwd()) {
  if (!path9.isAbsolute(arg)) return arg;
  const rel = path9.relative(cwd, arg);
  return rel && !rel.startsWith("..") && !path9.isAbsolute(rel) ? rel : arg;
}
function parseTimeout(value, source) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new CliError(`${source} must be a positive number of seconds, got "${value}"`);
  return Math.min(n * 1e3, 2 ** 31 - 1);
}
function openBrowser(url) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => process.stderr.write(`roast: couldn't open a browser; open ${url} yourself
`));
    child.unref();
  } catch {
    process.stderr.write(`roast: couldn't open a browser; open ${url} yourself
`);
  }
}
async function openReview(url, port, statePath, stillWanted) {
  if (inAzulejo()) {
    const stored = readTile(statePath);
    if (stored && await tileShowsReview(stored, port)) return;
    if (!stillWanted()) return;
    const opened = await openTile(url);
    if ("tile" in opened) {
      writeTile(statePath, opened.tile);
      return;
    }
    if (stored) forgetTile(statePath);
    process.stderr.write(`roast: couldn't open an Azulejo tile (azj ${opened.why}); using the system browser
`);
    if (!stillWanted()) return;
  }
  openBrowser(url);
}
async function closeReviewTile(port, statePath) {
  try {
    const stored = readTile(statePath);
    if (!stored) return;
    if (inAzulejo()) await closeTileIfReview(stored, port);
  } catch {
  }
  forgetTile(statePath);
}
function browserWaitMs() {
  const n = Number(process.env.ROAST_BROWSER_WAIT_MS);
  return process.env.ROAST_BROWSER_WAIT_MS && Number.isFinite(n) && n >= 0 ? n : BROWSER_WAIT_MS;
}
var delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function review(argv) {
  const { positionals, options } = parseArgs(argv, ["timeout"]);
  if (positionals.length !== 1) throw new CliError(positionals.length ? "give one file to review" : USAGE.trimEnd());
  const arg = positionals[0];
  const absPath = path9.resolve(arg);
  const displayPath = displayPathFor(arg);
  if (!fileTypeFor(absPath)) throw new CliError(`roast can't review ${displayPath}: it takes markdown, code and text files, PDFs and images`);
  let stat;
  try {
    stat = fs9.statSync(absPath);
  } catch {
    throw new CliError(`${displayPath} doesn't exist`);
  }
  if (!stat.isFile()) throw new CliError(`${displayPath} isn't a file`);
  const timeoutMs = timeoutFrom(options);
  const statePath = statePathFor(absPath);
  let state;
  try {
    state = loadState(absPath);
  } catch (err) {
    if (err instanceof StateFileError) throw new CliError(err.message);
    throw err;
  }
  state.finished = false;
  state.file = path9.basename(absPath);
  return waitForReview({ key: absPath, displayPath, statePath, state, subject: fileSubject(displayPath), timeoutMs });
}
function timeoutFrom(options) {
  return options.has("timeout") ? parseTimeout(options.get("timeout"), "--timeout") : process.env.ROAST_TIMEOUT ? parseTimeout(process.env.ROAST_TIMEOUT, "ROAST_TIMEOUT") : DEFAULT_TIMEOUT_SECONDS * 1e3;
}
async function reviewDiff(argv) {
  const { positionals, options, flags } = parseArgs(argv, ["timeout"], ["uncommitted", "staged"]);
  try {
    const spec = parseDiffSpec(positionals, flags);
    const timeoutMs = timeoutFrom(options);
    const root = await repoRoot(process.cwd());
    if (!root) throw new CliError("roast diff works inside a git repository");
    const resolved = await resolveDiff(root, spec);
    if (resolved.fellBack) process.stderr.write(`roast: ${resolved.fellBack}; reviewing uncommitted changes
`);
    const snapshot = await buildDiff(resolved);
    if (snapshot.files.length === 0) throw new CliError(emptyDiffMessage(resolved.target));
    const name = diffStateName(resolved.branch, resolved.detached, resolved.target);
    const statePath = diffStatePath(root, name);
    let state;
    try {
      state = readState(statePath) ?? newState(name);
    } catch (err) {
      if (err instanceof StateFileError) throw new CliError(err.message);
      throw err;
    }
    state.finished = false;
    state.file = name;
    state.diff = { target: resolved.target, branch: resolved.branch };
    reattachThreads(state.threads, snapshot.files);
    keepOutOfGit(diffStateDir(root));
    const diff = { label: diffLabel(state.diff), files: snapshot.files, readSides: (file) => readSides(snapshot, file) };
    const subject = diffSubject(diffReviewName(state.diff), diffCommand(resolved.target));
    return await waitForReview({ key: statePath, displayPath: diff.label, statePath, state, subject, timeoutMs, diff });
  } catch (err) {
    if (err instanceof DiffArgError || err instanceof GitError) throw new CliError(err.message);
    throw err;
  }
}
function keepOutOfGit(dir) {
  const file = path9.join(dir, ".gitignore");
  if (fs9.existsSync(file)) return;
  fs9.mkdirSync(dir, { recursive: true });
  fs9.writeFileSync(file, "# roast diff review state: keep it out of git\n*\n", "utf8");
}
async function waitForReview(run) {
  const { key, displayPath, statePath, state, subject, timeoutMs } = run;
  let signalled = false;
  let onSignal = () => {
    signalled = true;
  };
  const signalHandler = () => onSignal();
  process.once("SIGINT", signalHandler);
  process.once("SIGTERM", signalHandler);
  let tabSeen = false;
  let waiting = true;
  let browserTimer;
  let opening;
  const app = createRoastServer({
    absPath: key,
    displayPath,
    statePath,
    state,
    uiDir: resolveUiDir(),
    onTabHealth: () => {
      tabSeen = true;
      if (browserTimer) clearTimeout(browserTimer);
    },
    diff: run.diff
  });
  let listened;
  try {
    listened = await listenForFile(app.server, key);
  } catch (err) {
    throw new CliError(err.message);
  }
  if (listened.kind === "busy") {
    throw new CliError(`a review of ${subject.name} is already waiting at http://127.0.0.1:${listened.port}/`, 2);
  }
  saveState(statePath, state);
  const url = `http://127.0.0.1:${listened.port}/`;
  process.stderr.write(`roast: waiting for your review of ${subject.name} at ${url}
`);
  const browserOn = process.env.ROAST_NO_BROWSER !== "1";
  if (browserOn) {
    browserTimer = setTimeout(() => {
      if (!tabSeen) opening = openReview(url, listened.port, statePath, () => !tabSeen && waiting);
    }, browserWaitMs());
  }
  const outcome = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
    onSignal = () => resolve({ kind: "timeout" });
    if (signalled) onSignal();
    void app.wake.then((reason) => {
      clearTimeout(timer);
      resolve(reason);
    });
  });
  waiting = false;
  if (browserTimer) clearTimeout(browserTimer);
  app.stopChanges();
  if (outcome.kind !== "timeout") await delay(FLUSH_MS);
  await app.close();
  saveState(statePath, app.getState());
  await opening?.catch(() => {
  });
  if (outcome.kind === "finished") {
    if (browserOn) await closeReviewTile(listened.port, statePath);
    else forgetTile(statePath);
  }
  const final = app.getState();
  switch (outcome.kind) {
    case "question":
      return formatQuestion(findThread(final, outcome.threadId), subject);
    case "submitted":
      return formatRound(final, outcome.closedRound, subject);
    case "finished":
      return formatFinished(subject);
    case "timeout":
      return formatTimeout(subject);
  }
}
function reviewOf(loaded) {
  if (loaded.state.diff) return { key: loaded.statePath, shown: diffReviewName(loaded.state.diff) };
  const absPath = reviewedFileFor(loaded.statePath);
  return { key: absPath, shown: displayPathFor(absPath) };
}
async function diffStateFiles(cwd) {
  let root;
  try {
    root = await repoRoot(cwd);
  } catch {
    return [];
  }
  return root ? stateFilesIn(diffStateDir(root)) : [];
}
async function findByThreadId(threadId, file) {
  let loaded;
  if (file !== void 0) {
    const absPath = path9.resolve(file);
    const statePath = statePathFor(absPath);
    let state;
    try {
      state = readState(statePath);
    } catch (err) {
      if (err instanceof StateFileError) throw new CliError(err.message);
      throw err;
    }
    if (!state) throw new CliError(`no review found for ${displayPathFor(file)}; run \`roast ${file}\` first`);
    loaded = [{ statePath, state }];
  } else {
    const paths = [.../* @__PURE__ */ new Set([...findStateFiles(process.cwd()), ...await diffStateFiles(process.cwd())])];
    loaded = readStates(paths);
  }
  const matches = loaded.filter((l) => l.state.threads.some((t) => t.id === threadId));
  if (matches.length === 1) return { ...matches[0], ...reviewOf(matches[0]) };
  if (matches.length > 1) {
    const files = matches.map((m) => reviewOf(m).shown).join(", ");
    throw new CliError(`thread ${threadId} is in more than one review (${files}); pick one with --file`);
  }
  const open = loaded.flatMap((l) => l.state.threads.filter((t) => t.state === "open").map((t) => t.id));
  const where = file !== void 0 ? `in the review of ${displayPathFor(file)}` : "under this folder";
  throw new CliError(
    open.length ? `no thread ${threadId} ${where}. Open threads: ${open.join(", ")}` : `no thread ${threadId}, and no open threads ${where}`
  );
}
async function reply(argv) {
  const { positionals, options, flags } = parseArgs(argv, ["file"], ["resolve"]);
  const [threadId, ...words] = positionals;
  const text = words.join(" ");
  if (!threadId || text.trim() === "") throw new CliError(`usage: ${REPLY_USAGE}`);
  const resolve = flags.has("resolve");
  const found = await findByThreadId(threadId, options.get("file"));
  const done = `Replied to ${threadId} on ${found.shown}${resolve ? " and resolved it" : ""}.`;
  let port;
  try {
    port = await findRunningServer(found.key);
  } catch (err) {
    throw new CliError(err.message);
  }
  if (port !== null) {
    try {
      const body = resolve ? { threadId, text, resolve } : { threadId, text };
      const res = await requestJson(port, "POST", "/api/agent-replies", body);
      if (res.status === 200) return done;
      if (res.status !== 503) {
        const error = res.body?.error ?? `HTTP ${res.status}`;
        throw new CliError(`the roast server refused the reply: ${error}`);
      }
    } catch (err) {
      if (err instanceof CliError) throw err;
    }
  }
  const state = readState(found.statePath) ?? found.state;
  try {
    addAgentReply(state, threadId, text, resolve);
  } catch (err) {
    throw new CliError(err.message);
  }
  saveState(found.statePath, state);
  return done;
}
async function main(argv) {
  try {
    if (argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
      process.stdout.write(USAGE);
      return 0;
    }
    const output = argv[0] === "reply" ? await reply(argv.slice(1)) : argv[0] === "diff" ? await reviewDiff(argv.slice(1)) : await review(argv);
    await new Promise((resolve) => process.stdout.write(output + "\n", () => resolve()));
    return 0;
  } catch (err) {
    if (err instanceof CliError) {
      process.stderr.write(err.message.includes("\n") ? `${err.message}
` : `roast: ${err.message}
`);
      return err.code;
    }
    process.stderr.write(`roast: ${err?.stack ?? String(err)}
`);
    return 1;
  }
}
process.exit(await main(process.argv.slice(2)));
export {
  displayPathFor
};
