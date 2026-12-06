// Watching files on disk, for live reload: a set of files, each watched
// through its folder, so an editor's atomic save (write a temp file, rename
// it over the old one) still counts, and a change is a change of the file's
// signature, not just an event.
//
// Adapted from Plannotator: packages/shared/file-browser-watch-core.ts
// (`getFileSignature`, `createExactFileWatchListener`: watch the parent
// folder, react when the file's stat signature moves; `scheduleBroadcast`:
// one debounced call per burst of events), cut down to plain `fs.watch` on
// folders: no recursive watching, no chokidar, no SSE registry. The slow
// poll that catches what the OS's events missed is roast's.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import fs from "node:fs";
import path from "node:path";

/** What changes when a file's content may have: device, inode, size, mtime, ctime. "missing" when it's gone. */
export function fileSignature(file: string): string {
  try {
    const s = fs.statSync(file, { bigint: true });
    return s.isDirectory() ? "directory" : `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch {
    return "missing";
  }
}

/** One folder's watcher, as `fs.watch` gives it. */
export interface FolderWatcher {
  close(): void;
  on(event: "error", fn: (err: unknown) => void): unknown;
}

export interface FileWatchOptions {
  /** Called once per burst of changes, with the files whose signature moved. */
  onChange: (files: string[]) => void;
  /** Quiet time before `onChange`. */
  debounceMs?: number;
  /** A slow check of every file, for changes the OS's events missed (a network drive, a folder that came back). 0: none. */
  pollMs?: number;
  /** Tests: stands in for `fs.watch(dir, { persistent: false }, listener)`. */
  watchFolder?: (dir: string, listener: () => void) => FolderWatcher;
  /** Tests: stands in for `fileSignature`. */
  signature?: (file: string) => string;
}

export interface FileWatch {
  /** Watch another file (nothing when it's watched already). */
  add(file: string): void;
  /** Stops every watcher and timer. Safe to call twice. */
  close(): void;
  /** Tests: the folders watched now, and the files. */
  stats(): { folders: number; files: number };
}

export const WATCH_DEBOUNCE_MS = 180;
export const WATCH_POLL_MS = 2000;

const defaultWatch = (dir: string, listener: () => void): FolderWatcher => fs.watch(dir, { persistent: false }, listener);

export function watchFiles(files: Iterable<string>, opts: FileWatchOptions): FileWatch {
  const debounceMs = opts.debounceMs ?? WATCH_DEBOUNCE_MS;
  const pollMs = opts.pollMs ?? WATCH_POLL_MS;
  const sign = opts.signature ?? fileSignature;
  const watchFolder = opts.watchFolder ?? defaultWatch;
  const signatures = new Map<string, string>();
  /** Folder -> its watcher (null while it can't be watched: gone, or the watcher failed) and the files in it. */
  const folders = new Map<string, { watcher: FolderWatcher | null; files: Set<string> }>();
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const flush = () => {
    timer = null;
    if (closed || pending.size === 0) return;
    const changed = [...pending];
    pending.clear();
    try {
      opts.onChange(changed);
    } catch {
      // A change handler must never take the server down.
    }
  };

  /** Checks these files' signatures; the ones that moved wait for the debounced call. */
  const check = (list: Iterable<string>) => {
    if (closed) return;
    let moved = false;
    for (const file of list) {
      const now = sign(file);
      if (signatures.get(file) === now) continue;
      signatures.set(file, now);
      pending.add(file);
      moved = true;
    }
    if (!moved) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
    timer.unref?.();
  };

  const startWatcher = (dir: string) => {
    const entry = folders.get(dir);
    if (!entry || entry.watcher || closed) return;
    try {
      // Any event in the folder checks its files: some platforms name the temp file of an atomic save, or nothing.
      const watcher = watchFolder(dir, () => check(entry.files));
      watcher.on("error", () => {
        try {
          watcher.close();
        } catch {
          // closed already
        }
        if (entry.watcher === watcher) entry.watcher = null; // the poll watches again once the folder is back
        check(entry.files);
      });
      entry.watcher = watcher;
    } catch {
      entry.watcher = null; // the folder isn't there (yet): the poll keeps looking
    }
  };

  const add = (file: string) => {
    if (closed || signatures.has(file)) return;
    signatures.set(file, sign(file));
    const dir = path.dirname(file);
    let entry = folders.get(dir);
    if (!entry) {
      entry = { watcher: null, files: new Set() };
      folders.set(dir, entry);
    }
    entry.files.add(file);
    startWatcher(dir);
  };

  for (const file of files) add(file);

  const poll =
    pollMs > 0
      ? setInterval(() => {
          for (const [dir, entry] of folders) {
            if (!entry.watcher) startWatcher(dir);
            check(entry.files);
          }
        }, pollMs)
      : null;
  poll?.unref?.();

  return {
    add,
    close: () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      for (const entry of folders.values()) {
        try {
          entry.watcher?.close();
        } catch {
          // closed already
        }
        entry.watcher = null;
      }
      folders.clear();
      pending.clear();
    },
    stats: () => ({ folders: [...folders.values()].filter((f) => f.watcher).length, files: signatures.size }),
  };
}
