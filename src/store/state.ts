// Loading, creating and saving the review state next to the reviewed file,
// at `<dir>/.roast/<basename>.json`.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { STATE_VERSION, type ReviewState } from "../shared/types.ts";

export const STATE_DIR = ".roast";

/** Absolute path of the state file for a reviewed file. */
export function statePathFor(absFile: string): string {
  return path.join(path.dirname(absFile), STATE_DIR, `${path.basename(absFile)}.json`);
}

/** Absolute path of the reviewed file for a state file. */
export function reviewedFileFor(statePath: string): string {
  const base = path.basename(statePath).replace(/\.json$/, "");
  return path.join(path.dirname(path.dirname(statePath)), base);
}

export function newState(absFile: string): ReviewState {
  return { version: STATE_VERSION, file: path.basename(absFile), round: 1, finished: false, threads: [] };
}

export class StateFileError extends Error {}

/** Reads a state file. Returns null when it doesn't exist; throws StateFileError when it can't be used. */
export function readState(statePath: string): ReviewState | null {
  let raw: string;
  try {
    raw = fs.readFileSync(statePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new StateFileError(`can't read ${statePath}: ${(err as Error).message}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new StateFileError(`${statePath} isn't valid JSON`);
  }
  if (!isReviewState(data)) throw new StateFileError(`${statePath} isn't a roast review file this version understands`);
  return data;
}

/** Loads the state for a reviewed file, or a fresh one when there's none yet. */
export function loadState(absFile: string): ReviewState {
  return readState(statePathFor(absFile)) ?? newState(absFile);
}

/** Writes the state atomically: a temp file in the same folder, then a rename. Creates the folder. */
export function saveState(statePath: string, state: ReviewState): void {
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(statePath)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, statePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // nothing more to do
    }
    throw err;
  }
}

/** A new thread id, `c_` + 4 hex chars, unique within the state. */
export function newThreadId(state: ReviewState): string {
  const taken = new Set(state.threads.map((t) => t.id));
  for (let i = 0; i < 10_000; i++) {
    const id = `c_${randomBytes(2).toString("hex")}`;
    if (!taken.has(id)) return id;
  }
  throw new Error("ran out of thread ids");
}

/** A new message id, `m_` + 8 hex chars. Unique within the state. */
export function newMessageId(state?: ReviewState): string {
  const taken = new Set(state?.threads.flatMap((t) => t.messages.map((m) => m.id)) ?? []);
  for (;;) {
    const id = `m_${randomBytes(4).toString("hex")}`;
    if (!taken.has(id)) return id;
  }
}

function isReviewState(data: unknown): data is ReviewState {
  if (typeof data !== "object" || data === null) return false;
  const s = data as Record<string, unknown>;
  return (
    s.version === STATE_VERSION &&
    typeof s.file === "string" &&
    typeof s.round === "number" &&
    typeof s.finished === "boolean" &&
    Array.isArray(s.threads) &&
    s.threads.every(
      (t) =>
        typeof t === "object" &&
        t !== null &&
        typeof (t as Record<string, unknown>).id === "string" &&
        Array.isArray((t as Record<string, unknown>).messages),
    )
  );
}
