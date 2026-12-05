// What the tab keeps in localStorage, per reviewed file.
//
// The port usually names the review, but not always: a set ROAST_PORT, or a
// file's derived port that was busy, can put another file's review on the
// same port, and localStorage is shared by every tab on that port. So the
// outbox and the cached state are kept per file (the absolute path
// `/api/health` reports), and the tab remembers which file it showed last.
// A queue for one file waits in storage until that file's `roast` is back.

import type { StateResponse } from "../../../src/shared/api.ts";
import { loadQueue, saveQueue, type KeyValueStore, type Op } from "./queue.ts";

export interface TabStore {
  /** The file the tab showed last, or null before any `roast` answered. */
  current(): string | null;
  setCurrent(path: string): void;
  loadQueue(path: string | null): Op[];
  /**
   * The queue as stored right now, or null when there's no readable storage
   * (then the tab's own copy is all there is). Every tab on a review shares
   * the stored queue, so read it before changing it.
   */
  peekQueue(path: string | null): Op[] | null;
  saveQueue(path: string | null, ops: readonly Op[]): void;
  loadState(path: string | null): StateResponse | null;
  saveState(path: string | null, s: StateResponse): void;
}

export function tabStore(store: KeyValueStore | null, host: string): TabStore {
  const base = `roast:${host}`;
  const key = (path: string, what: "queue" | "state") => `${base}:${what}:${path}`;
  const get = (k: string): string | null => {
    try {
      return store?.getItem(k) ?? null;
    } catch {
      return null;
    }
  };
  const set = (k: string, v: string): void => {
    try {
      store?.setItem(k, v);
    } catch {
      // Storage full or blocked: the tab still works, it just won't remember after a reload.
    }
  };

  return {
    current: () => get(`${base}:current`),
    setCurrent: (path) => set(`${base}:current`, path),
    loadQueue: (path) => (path === null ? [] : loadQueue(store, key(path, "queue"))),
    peekQueue: (path) => {
      if (path === null || store === null) return null;
      try {
        store.getItem(key(path, "queue"));
      } catch {
        return null;
      }
      return loadQueue(store, key(path, "queue"));
    },
    saveQueue: (path, ops) => {
      if (path !== null) saveQueue(store, key(path, "queue"), ops);
    },
    loadState: (path) => {
      if (path === null) return null;
      try {
        const raw = get(key(path, "state"));
        return raw ? (JSON.parse(raw) as StateResponse) : null;
      } catch {
        return null;
      }
    },
    saveState: (path, s) => {
      if (path !== null) set(key(path, "state"), JSON.stringify(s));
    },
  };
}
