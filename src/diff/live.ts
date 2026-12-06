// Live reload for `roast diff`: notice when the working tree (or the index,
// or HEAD) changes while roast waits, so the tab can show the diff as it is
// now. Written for roast; the idea of gating a watcher's events on a cheap
// signature of the tree, so a build writing ignored files never redraws
// anything, is Plannotator's (packages/server/review-repo-watch.ts,
// `createRepoChangeGate`), the code is roast's.
//
// macOS and Windows: one native recursive `fs.watch` on the repository
// (cheap: FSEvents, ReadDirectoryChangesW), events under node_modules, .roast
// and most of .git dropped, then debounced. Elsewhere (Linux's recursive
// watch puts an inotify watch on every folder) and as a safety net: a poll.
// Either way `onChange` runs only when `git status` and the changed files'
// stat signatures say something moved.

import fs from "node:fs";
import path from "node:path";
import { fileSignature } from "../server/watch.ts";
import { runGit } from "./git.ts";

export interface TreeWatchOptions {
  /** Quiet time after the last event before the tree is checked. */
  debounceMs?: number;
  /** How often to check without events: on platforms without a cheap recursive watch, and as a safety net. */
  pollMs?: number;
  /** Tests: use the poll only. */
  noEvents?: boolean;
  /** Tests: stands in for `treeSignature`. */
  signature?: () => Promise<string | null>;
}

export const TREE_DEBOUNCE_MS = 400;
/** Poll period with events (a safety net) and without (the only way to notice). */
export const TREE_POLL_MS = { events: 10_000, poll: 2_000 } as const;

/** Paths (relative to the repository, `/`-separated) whose changes never matter to a diff. */
export function ignoredInTree(rel: string): boolean {
  const parts = rel.split(/[\\/]/);
  if (parts.includes("node_modules") || parts[0] === ".roast" || parts.includes(".roast")) return true;
  if (parts[0] !== ".git") return false;
  // In .git, only what moves HEAD, a branch or the index.
  const inGit = parts.slice(1).join("/");
  return !(inGit === "HEAD" || inGit === "index" || inGit.startsWith("refs/") || inGit === "packed-refs");
}

/**
 * What the working tree looks like, cheaply: HEAD, `git status` (staged,
 * changed and untracked files), and the stat signature of each file it
 * lists (an edit to a file that was already changed doesn't change the
 * status). Null when git can't say.
 */
export async function treeSignature(root: string): Promise<string | null> {
  try {
    const [head, status] = await Promise.all([
      runGit(root, ["rev-parse", "--verify", "-q", "HEAD"]),
      runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
    ]);
    if (status.code !== 0) return null;
    const files = status.stdout
      .split("\0")
      .filter((entry) => entry.length > 3)
      .map((entry) => entry.slice(3));
    const stats = files.map((f) => `${f}=${fileSignature(path.join(root, f))}`);
    return [head.stdout.trim(), status.stdout, ...stats].join("\n");
  } catch {
    return null;
  }
}

export interface TreeWatch {
  close(): void;
}

/**
 * Calls `onChange` (one at a time, never while one runs) after the tree
 * really changed, and once at the start: the caller compares what it builds
 * with what it has.
 */
export function watchTree(root: string, onChange: () => Promise<void> | void, opts: TreeWatchOptions = {}): TreeWatch {
  const sign = opts.signature ?? (() => treeSignature(root));
  const debounceMs = opts.debounceMs ?? TREE_DEBOUNCE_MS;
  let closed = false;
  let last: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let again = false;
  let watcher: fs.FSWatcher | null = null;

  /** Checks the signature; runs `onChange` when it moved. */
  const check = async (): Promise<void> => {
    if (closed) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        const now = await sign();
        if (closed) return;
        if (now === null || now === last) continue;
        // The first look runs it too: the tree may have moved since the caller built its diff.
        last = now;
        await onChange();
      } while (again && !closed);
    } catch {
      // a failed check waits for the next event or poll
    } finally {
      running = false;
    }
  };

  const schedule = () => {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void check();
    }, debounceMs);
    timer.unref?.();
  };

  const events = !opts.noEvents && (process.platform === "darwin" || process.platform === "win32");
  if (events) {
    try {
      watcher = fs.watch(root, { recursive: true, persistent: false }, (_event, filename) => {
        if (filename != null && ignoredInTree(filename.toString())) return;
        schedule();
      });
      watcher.on("error", () => {
        watcher?.close();
        watcher = null; // the poll goes on
      });
    } catch {
      watcher = null;
    }
  }
  const pollMs = opts.pollMs ?? (watcher ? TREE_POLL_MS.events : TREE_POLL_MS.poll);
  const poll = setInterval(() => void check(), pollMs);
  poll.unref?.();
  void check(); // the starting signature

  return {
    close: () => {
      closed = true;
      if (timer) clearTimeout(timer);
      clearInterval(poll);
      try {
        watcher?.close();
      } catch {
        // closed already
      }
      watcher = null;
    },
  };
}
