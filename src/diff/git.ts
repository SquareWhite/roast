// The git calls behind `roast diff`: the default branch, the three
// comparisons (since a base, uncommitted, staged), untracked files, and both
// sides of a file in full.
//
// Adapted from Plannotator, packages/shared/review-core.ts
// (https://github.com/backnotprop/plannotator), MIT OR Apache-2.0:
// `GIT_COLOR_FREE_ARGS`, `getDefaultBranch`, the `since-base`, `uncommitted`
// and `staged` cases of `runGitDiff`, `getWorkingTreeDiffFromBase`, the
// untracked-file diffs (`git diff --no-index`), `removeTrackedDeletions` and
// `getEmptyTreeSha`. Dropped: jj, GitButler, Perforce, worktrees, file
// identities, size-bounded diffs and the async runtime abstraction.

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parsePatchPathToken } from "./paths.ts";

/**
 * Every git call runs with these first, so the user's config can't page,
 * colour, quote or narrow the output roast parses.
 */
export const GIT_COLOR_FREE_ARGS: readonly string[] = Object.freeze([
  "--no-pager",
  "-c", "color.ui=never",
  "-c", "color.diff=never",
  "-c", "color.status=never",
  "-c", "core.quotePath=false",
  "-c", "diff.relative=false",
  "-c", "diff.noprefix=false",
]);

/** Flags on every `git diff`: no external diff tool, no textconv, renames found, submodules as one line. */
const DIFF_ARGS: readonly string[] = Object.freeze([
  "--no-ext-diff",
  "--no-textconv",
  "--find-renames",
  "--submodule=short",
  "--src-prefix=a/",
  "--dst-prefix=b/",
]);

const MAX_OUTPUT = 512 * 1024 * 1024;
const UNTRACKED_CONCURRENCY = 4;

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class GitError extends Error {}

/** Runs git in `cwd`. Never throws for a non-zero exit; throws GitError when git can't run at all. */
export function runGit(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...GIT_COLOR_FREE_ARGS, ...args],
      { cwd, maxBuffer: MAX_OUTPUT, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } },
      (err, stdout, stderr) => {
        if (err && typeof (err as NodeJS.ErrnoException).code === "string") {
          const code = (err as NodeJS.ErrnoException).code;
          reject(new GitError(code === "ENOENT" ? "roast diff needs git on PATH" : `git ${args[0]} failed: ${err.message}`));
          return;
        }
        resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr });
      },
    );
  });
}

/** Runs git and returns stdout; throws GitError on a non-zero exit. */
async function gitOk(cwd: string, args: string[]): Promise<string> {
  const result = await runGit(cwd, args);
  if (result.code !== 0) {
    const stderr = result.stderr.trim();
    throw new GitError(stderr ? `git ${args[0]} failed: ${stderr}` : `git ${args[0]} failed with exit code ${result.code}`);
  }
  return result.stdout;
}

/** Bytes of a git object or file, read with a cap. `null` when it's over the cap. */
function runGitBytes(cwd: string, args: string[], cap: number): Promise<Buffer | null | undefined> {
  return new Promise((resolve) => {
    execFile(
      "git",
      [...GIT_COLOR_FREE_ARGS, ...args],
      { cwd, maxBuffer: cap, encoding: "buffer", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } },
      (err, stdout) => {
        if (err) {
          resolve((err as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? null : undefined);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

/** The repository's top folder, or null when `cwd` isn't in a git work tree. */
export async function repoRoot(cwd: string): Promise<string | null> {
  const result = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  const top = result.code === 0 ? result.stdout.trim() : "";
  return top ? fs.realpathSync(top) : null;
}

/** The branch checked out, or the short commit when HEAD is detached. */
export async function currentBranch(root: string): Promise<{ branch: string; detached: boolean }> {
  const sym = await runGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (sym.code === 0 && sym.stdout.trim()) return { branch: sym.stdout.trim(), detached: false };
  const short = (await gitOk(root, ["rev-parse", "--short", "HEAD"])).trim();
  return { branch: short, detached: true };
}

export async function hasHead(root: string): Promise<boolean> {
  return (await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
}

/** The commit a ref names, or null when it doesn't name one. */
export async function resolveCommit(root: string, ref: string): Promise<string | null> {
  const result = await runGit(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  return result.code === 0 ? result.stdout.trim() || null : null;
}

async function refExists(root: string, ref: string): Promise<boolean> {
  return (await runGit(root, ["show-ref", "--verify", "--quiet", ref])).code === 0;
}

/**
 * The branch to compare against by default: what `origin/HEAD` points at,
 * then `origin/main`, `main`, `origin/master`, `master`. Null when none exists.
 */
export async function defaultBranch(root: string): Promise<string | null> {
  const remoteHead = await runGit(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (remoteHead.code === 0) {
    const ref = remoteHead.stdout.trim();
    // origin/HEAD can point at a ref that was never fetched.
    if (ref && (await refExists(root, ref))) return ref.replace(/^refs\/remotes\//, "");
  }
  if (await refExists(root, "refs/remotes/origin/main")) return "origin/main";
  if (await refExists(root, "refs/heads/main")) return "main";
  if (await refExists(root, "refs/remotes/origin/master")) return "origin/master";
  if (await refExists(root, "refs/heads/master")) return "master";
  return null;
}

/** merge-base(ref, HEAD), or null when they share no history. */
export async function mergeBase(root: string, ref: string): Promise<string | null> {
  const result = await runGit(root, ["merge-base", "--end-of-options", ref, "HEAD"]);
  return result.code === 0 ? result.stdout.trim() || null : null;
}

/** The empty tree's id, in the repository's hash. */
export async function emptyTree(root: string): Promise<string> {
  const result = await runGit(root, ["hash-object", "-t", "tree", "/dev/null"]);
  return result.code === 0 && result.stdout.trim() ? result.stdout.trim() : "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
}

/**
 * Drops a tracked deletion when the same path is back as an untracked file
 * (e.g. after `git rm --cached`): the untracked diff shows it as added, and a
 * second entry for the same path would confuse a path-keyed review.
 */
export function removeTrackedDeletions(patch: string, untrackedPaths: Set<string>): string {
  if (!patch || untrackedPaths.size === 0) return patch;
  const lines = patch.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i]!.startsWith("diff --git ")) {
      out.push(lines[i]!);
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < lines.length && !lines[i]!.startsWith("diff --git ")) i++;
    const block = lines.slice(start, i);
    const isDeletion = block.some((l) => l.startsWith("deleted file mode") || l === "+++ /dev/null");
    let delPath: string | null = null;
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

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, mapper: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await mapper(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Untracked, not ignored files as additions (`git diff --no-index /dev/null <file>`), and their paths. */
export async function untrackedDiffs(root: string): Promise<{ diff: string; paths: string[] }> {
  const ls = await runGit(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (ls.code !== 0) return { diff: "", paths: [] };
  const files = ls.stdout.split("\0").filter((f) => f.length > 0);
  if (files.length === 0) return { diff: "", paths: [] };
  const diffs = await mapWithConcurrency(files, UNTRACKED_CONCURRENCY, async (file) => {
    const result = await runGit(root, ["diff", ...DIFF_ARGS, "--no-index", "--", "/dev/null", file]);
    // `git diff --no-index` exits 1 for a normal difference; above that it couldn't read the file.
    return result.code === 0 || result.code === 1 ? result.stdout : "";
  });
  return { diff: diffs.join(""), paths: files };
}

/** `base` (a commit or tree) to the working tree, untracked files included. */
export async function workingTreeDiff(root: string, base: string): Promise<string> {
  const tracked = await gitOk(root, ["diff", ...DIFF_ARGS, "--end-of-options", base]);
  const untracked = await untrackedDiffs(root);
  return joinPatches(removeTrackedDeletions(tracked, new Set(untracked.paths)), untracked.diff);
}

/** `base` (HEAD, or the empty tree before the first commit) to the index. */
export async function stagedDiff(root: string, base: string): Promise<string> {
  return gitOk(root, ["diff", ...DIFF_ARGS, "--cached", "--end-of-options", base]);
}

function joinPatches(a: string, b: string): string {
  if (!a || !b || a.endsWith("\n")) return a + b;
  return `${a}\n${b}`;
}

/** Where one side of a file is read from: a commit or tree, the index, or the working tree. */
export type SideSource = { kind: "rev"; rev: string } | { kind: "index" } | { kind: "worktree" };

/**
 * One side of a file, as text. `undefined` when it doesn't exist there,
 * `null` when it's bigger than `cap` bytes. Never reads outside the
 * repository: a symlink reads as its target path, as git shows it.
 */
export async function readSide(root: string, source: SideSource, file: string, cap: number): Promise<string | null | undefined> {
  if (source.kind === "worktree") return readWorkingTreeFile(root, file, cap);
  const spec = source.kind === "index" ? `:0:${file}` : `${source.rev}:${file}`;
  const size = await runGit(root, ["cat-file", "-s", "--end-of-options", spec]);
  if (size.code !== 0) return undefined;
  if (Number(size.stdout.trim()) > cap) return null;
  const bytes = await runGitBytes(root, ["cat-file", "blob", "--end-of-options", spec], cap + 1);
  if (bytes === undefined) return undefined;
  if (bytes === null) return null;
  return bytes.toString("utf8");
}

function readWorkingTreeFile(root: string, file: string, cap: number): string | null | undefined {
  const abs = path.resolve(root, file);
  if (abs !== root && !abs.startsWith(root + path.sep)) return undefined;
  let parent: string;
  try {
    parent = fs.realpathSync(path.dirname(abs));
  } catch {
    return undefined;
  }
  if (parent !== root && !parent.startsWith(root + path.sep)) return undefined;
  const target = path.join(parent, path.basename(abs));
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return undefined;
  }
  if (stat.isSymbolicLink()) return fs.readlinkSync(target);
  if (!stat.isFile()) return undefined;
  if (stat.size > cap) return null;
  try {
    return fs.readFileSync(target, "utf8");
  } catch {
    return undefined;
  }
}
