// One `roast diff` run: resolve what to compare, build the diff, and read
// both sides of a file for the tab.
//
// `prBranches` is adapted from Plannotator, packages/shared/pr-github.ts
// (https://github.com/backnotprop/plannotator), MIT OR Apache-2.0: the
// `gh pr view --json` call from `fetchGhPR`. The rest is roast's own.

import { execFile } from "node:child_process";
import type { DiffFile } from "../shared/api.ts";
import { fileTypeFor } from "../shared/fileKinds.ts";
import type { DiffTarget } from "../shared/types.ts";
import { parseDiffToFiles } from "./files.ts";
import {
  currentBranch,
  defaultBranch,
  emptyTree,
  GitError,
  hasHead,
  mergeBase,
  readSide,
  resolveCommit,
  stagedDiff,
  workingTreeDiff,
  type SideSource,
} from "./git.ts";
import { isContentlessBinaryPatch } from "./paths.ts";
import { DiffArgError, type DiffSpec } from "./target.ts";

/** Largest side `GET /api/diff/sides` serves. */
export const MAX_SIDE_BYTES = 1024 * 1024;

export interface ResolvedDiff {
  root: string;
  target: DiffTarget;
  branch: string;
  detached: boolean;
  /** Where the old side of every file is read from. */
  oldSide: SideSource;
  /** Where the new side is read from. */
  newSide: SideSource;
  /** Set when `roast diff` with no argument found no branch to compare against. */
  fellBack?: string;
}

export interface DiffSnapshot extends ResolvedDiff {
  files: DiffFile[];
}

/** The language for highlighting a path, as in `fileKinds.ts`. */
export function languageFor(file: string): string | undefined {
  const type = fileTypeFor(file);
  if (type?.kind === "markdown") return "markdown";
  return type?.kind === "code" || type?.kind === "html" ? type.language : undefined;
}

/** Runs `gh` with arguments; resolves its output. The GitHub CLI's own auth and host config apply. */
function runGh(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string; missing: boolean }> {
  return new Promise((resolve) => {
    execFile("gh", args, { cwd, maxBuffer: 16 * 1024 * 1024, encoding: "utf8", env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } }, (err, stdout, stderr) => {
      const missing = (err as NodeJS.ErrnoException | null)?.code === "ENOENT";
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
      resolve({ code, stdout, stderr, missing });
    });
  });
}

/**
 * The `gh pr view --json` call from Plannotator's `fetchGhPR`
 * (packages/shared/pr-github.ts, MIT OR Apache-2.0), cut down to the two
 * branch names roast needs.
 */
async function prBranches(root: string, url: string): Promise<{ base: string; head: string }> {
  const result = await runGh(["pr", "view", url, "--json", "baseRefName,headRefName"], root);
  if (result.missing) throw new DiffArgError("roast diff <pr-url> needs the GitHub CLI (gh): https://cli.github.com");
  if (result.code !== 0) throw new DiffArgError(`gh couldn't read ${url}: ${result.stderr.trim() || `exit code ${result.code}`}`);
  let data: { baseRefName?: unknown; headRefName?: unknown };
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

/** The old side for a comparison against `ref`: merge-base(ref, HEAD). */
async function sinceBase(root: string, ref: string, shownAs = ref): Promise<SideSource> {
  if (!(await resolveCommit(root, ref))) throw new DiffArgError(`can't find ${shownAs}: give a branch or commit to compare against`);
  if (!(await hasHead(root))) throw new DiffArgError(`this branch has no commits yet: use roast diff --uncommitted`);
  const base = await mergeBase(root, ref);
  if (!base) throw new DiffArgError(`${shownAs} and HEAD share no history`);
  return { kind: "rev", rev: base };
}

/** HEAD, or the empty tree before the first commit. */
async function headOrEmpty(root: string): Promise<SideSource> {
  return { kind: "rev", rev: (await hasHead(root)) ? "HEAD" : await emptyTree(root) };
}

/** Turns what the user asked for into a concrete comparison. Throws DiffArgError with a message for the user. */
export async function resolveDiff(root: string, spec: DiffSpec): Promise<ResolvedDiff> {
  const { branch, detached } = await currentBranch(root).catch(() => ({ branch: "HEAD", detached: true }));
  const worktree: SideSource = { kind: "worktree" };
  switch (spec.kind) {
    case "default": {
      const ref = (await hasHead(root)) ? await defaultBranch(root) : null;
      const base = ref ? await mergeBase(root, ref) : null;
      if (ref && base) return { root, branch, detached, target: { kind: "base", ref }, oldSide: { kind: "rev", rev: base }, newSide: worktree };
      return {
        root,
        branch,
        detached,
        target: { kind: "uncommitted" },
        oldSide: await headOrEmpty(root),
        newSide: worktree,
        fellBack: ref ? `${ref} and HEAD share no history` : "no default branch to compare against (tried origin/HEAD, origin/main, main, origin/master, master)",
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
      // Prefer the remote-tracking base, as the default-branch lookup does.
      const remote = `origin/${pr.base}`;
      const ref = (await resolveCommit(root, remote)) ? remote : pr.base;
      return {
        root,
        branch,
        detached,
        target: { kind: "pr", url: spec.url, ref: pr.base },
        oldSide: await sinceBase(root, ref, pr.base),
        newSide: worktree,
      };
    }
  }
}

/** Builds the diff for a resolved comparison. */
export async function buildDiff(resolved: ResolvedDiff): Promise<DiffSnapshot> {
  const oldRev = resolved.oldSide.kind === "rev" ? resolved.oldSide.rev : "HEAD";
  let patch: string;
  try {
    patch = resolved.newSide.kind === "index" ? await stagedDiff(resolved.root, oldRev) : await workingTreeDiff(resolved.root, oldRev);
  } catch (err) {
    if (err instanceof GitError) throw new DiffArgError(err.message);
    throw err;
  }
  const files: DiffFile[] = parseDiffToFiles(patch).map((f) => {
    const binary = isContentlessBinaryPatch(f.patch);
    const file: DiffFile = {
      path: f.path,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      patch: binary ? "" : f.patch,
      binary,
    };
    if (f.oldPath !== undefined) file.oldPath = f.oldPath;
    const language = languageFor(f.path);
    if (language !== undefined) file.language = language;
    return file;
  });
  return { ...resolved, files };
}

export type SidesResult = { old: string | null; new: string | null } | { error: "not-in-diff" | "binary" | "too-big" };

/** Both sides of one file in the diff, in full. Only paths in the diff are read. */
export async function readSides(snapshot: DiffSnapshot, file: string): Promise<SidesResult> {
  const entry = snapshot.files.find((f) => f.path === file);
  if (!entry) return { error: "not-in-diff" };
  if (entry.binary) return { error: "binary" };
  const oldPath = entry.oldPath ?? entry.path;
  const old = entry.status === "added" ? undefined : await readSide(snapshot.root, snapshot.oldSide, oldPath, MAX_SIDE_BYTES);
  const now = entry.status === "deleted" ? undefined : await readSide(snapshot.root, snapshot.newSide, entry.path, MAX_SIDE_BYTES);
  if (old === null || now === null) return { error: "too-big" };
  return { old: old ?? null, new: now ?? null };
}
