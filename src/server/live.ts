// Live reload for a file review: while `roast <file>` waits, the agent (or
// anyone) may edit the file. This watches it, and for an HTML file the local
// files its frame served (style sheets, scripts, images), and tells the
// server when the tab should show something new. Written for roast, on the
// watcher adapted from Plannotator (watch.ts).

import { createHash } from "node:crypto";
import fs from "node:fs";
import { watchFiles, type FileWatchOptions } from "./watch.ts";

/** The file's bytes, hashed; null when it can't be read (gone for a moment mid-save). */
export function contentHash(file: string): string | null {
  try {
    return createHash("sha1").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

export interface LiveFile {
  /** The frame served this file: watch it too. */
  served(file: string): void;
  close(): void;
}

/**
 * Watches `file` and calls `changed` when its bytes really changed (a save
 * that wrote the same bytes, or a touch, doesn't count), or when a served
 * file's signature moved.
 */
export function watchReviewedFile(file: string, changed: () => void, opts: Omit<FileWatchOptions, "onChange"> = {}): LiveFile {
  let hash = contentHash(file);
  /** The frame names files by their real path. */
  let real = file;
  try {
    real = fs.realpathSync(file);
  } catch {
    // keep the path as given
  }
  const watch = watchFiles([file], {
    ...opts,
    onChange: (files) => {
      let moved = files.some((f) => f !== file);
      if (files.includes(file)) {
        const now = contentHash(file);
        if (now !== null && now !== hash) {
          hash = now;
          moved = true;
        }
      }
      if (moved) changed();
    },
  });
  return {
    served: (f) => {
      if (f !== file && f !== real) watch.add(f);
    },
    close: () => watch.close(),
  };
}
