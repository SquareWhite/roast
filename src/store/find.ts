// Finding review state files under a folder, for `roast reply`.

import fs from "node:fs";
import path from "node:path";
import type { ReviewState } from "../shared/types.ts";
import { STATE_DIR, readState, StateFileError } from "./state.ts";

export const MAX_SEARCH_DEPTH = 6;

/** Every `.roast/*.json` under `root`, skipping node_modules, .git and other dot-folders. Depth counts folders below root. */
export function findStateFiles(root: string, maxDepth = MAX_SEARCH_DEPTH): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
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

/** The state files directly in one folder. */
export function stateFilesIn(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".json") && !e.name.startsWith("."))
      .map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

export interface LoadedState {
  statePath: string;
  state: ReviewState;
}

/** Reads the given state files, skipping ones that can't be used. */
export function readStates(statePaths: string[]): LoadedState[] {
  const out: LoadedState[] = [];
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
