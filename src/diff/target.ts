// What `roast diff` compares: parsing its arguments, naming the comparison
// for people and agents, and where its review state lives.
//
// `parsePRUrl` is adapted from Plannotator, packages/shared/pr-types.ts
// (https://github.com/backnotprop/plannotator), MIT OR Apache-2.0: the GitHub
// branch only. The rest is roast's own.

import path from "node:path";
import { shellArg } from "../output/format.ts";
import type { DiffTarget, ReviewState } from "../shared/types.ts";
import { STATE_DIR } from "../store/state.ts";

/** What the user asked for, before git resolves it. */
export type DiffSpec =
  | { kind: "default" }
  | { kind: "base"; ref: string }
  | { kind: "uncommitted" }
  | { kind: "staged" }
  | { kind: "pr"; url: string; number: number };

export class DiffArgError extends Error {}

/**
 * The GitHub branch of Plannotator's `parsePRUrl`
 * (packages/shared/pr-types.ts, MIT OR Apache-2.0):
 * `https://{host}/{owner}/{repo}/pull/{number}[/...]`, GitHub Enterprise included.
 */
export function parsePRUrl(url: string): { host: string; owner: string; repo: string; number: number } | null {
  const m = url.match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/);
  if (!m) return null;
  return { host: m[1]!, owner: m[2]!, repo: m[3]!, number: parseInt(m[4]!, 10) };
}

/** `roast diff [<base> | --uncommitted | --staged | <pr-url>]`: positionals and flags into a spec. */
export function parseDiffSpec(positionals: string[], flags: Set<string>): DiffSpec {
  const picked = positionals.length + (flags.has("uncommitted") ? 1 : 0) + (flags.has("staged") ? 1 : 0);
  if (picked > 1) throw new DiffArgError("give one thing to compare: a base branch or commit, --uncommitted, --staged or a pull request URL");
  if (flags.has("uncommitted")) return { kind: "uncommitted" };
  if (flags.has("staged")) return { kind: "staged" };
  const arg = positionals[0];
  if (arg === undefined) return { kind: "default" };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(arg)) {
    const pr = parsePRUrl(arg);
    if (!pr) throw new DiffArgError(`roast diff takes GitHub pull request URLs (https://github.com/<owner>/<repo>/pull/<number>), got ${arg}`);
    return { kind: "pr", url: arg, number: pr.number };
  }
  if (arg.trim() === "") throw new DiffArgError("the base can't be empty");
  return { kind: "base", ref: arg };
}

/** "changes since main", "uncommitted changes", "staged changes", "pull request #12: changes since main". */
export function describeTarget(target: DiffTarget): string {
  switch (target.kind) {
    case "base":
      return `changes since ${target.ref}`;
    case "uncommitted":
      return "uncommitted changes";
    case "staged":
      return "staged changes";
    case "pr": {
      const n = parsePRUrl(target.url)?.number;
      return n === undefined ? `changes since ${target.ref}` : `pull request #${n}: changes since ${target.ref}`;
    }
  }
}

/** The command that compares the same thing again. */
export function diffCommand(target: DiffTarget): string {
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

/** What the agent reads: `feature/login (changes since main)`. */
export function diffReviewName(diff: NonNullable<ReviewState["diff"]>): string {
  return `${diff.branch} (${describeTarget(diff.target)})`;
}

/** What the tab shows: `feature/login: changes since main`. */
export function diffLabel(diff: NonNullable<ReviewState["diff"]>): string {
  return `${diff.branch}: ${describeTarget(diff.target)}`;
}

/** The message for an empty diff. */
export function emptyDiffMessage(target: DiffTarget): string {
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

/** A branch or ref as part of a file name: `/` becomes `~`, anything unusual is %-escaped. */
export function escapeName(name: string): string {
  return name.replace(/\//g, "~").replace(/[^A-Za-z0-9._\-~+=,@]/g, (c) =>
    [...Buffer.from(c, "utf8")].map((b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`).join(""),
  );
}

/**
 * The review's name: `<branch>@<comparison>`, e.g. `feature~login@main`,
 * `feature~login@uncommitted`, `detached-1a2b3c4@main`. A pull request uses its base.
 */
export function diffStateName(branch: string, detached: boolean, target: DiffTarget): string {
  const who = detached ? `detached-${branch}` : branch;
  const what = target.kind === "base" || target.kind === "pr" ? target.ref : target.kind;
  return `${escapeName(who)}@${escapeName(what)}`;
}

export const DIFF_STATE_DIR = "diff";

/** `<repo root>/.roast/diff/`. */
export function diffStateDir(root: string): string {
  return path.join(root, STATE_DIR, DIFF_STATE_DIR);
}

/** `<repo root>/.roast/diff/<name>.json`. */
export function diffStatePath(root: string, name: string): string {
  return path.join(diffStateDir(root), `${name}.json`);
}
