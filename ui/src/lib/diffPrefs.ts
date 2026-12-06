// What a viewer keeps of a `roast diff` review in their own browser: Split
// or Unified, Wrap lines on or off, and which files they ticked as Viewed.
// localStorage (per port, as the tab's other settings); every storage call is
// wrapped, so a private window or full storage just forgets. Written for roast.
//
// A Viewed tick is kept under the file's path and a hash of its patch, so it
// un-ticks by itself when the file changes. `hashText` is Plannotator's
// `hashString` (packages/review-editor/utils/hashString.ts, a djb2 xor
// variant; not cryptographic), with the text's length added.
// Licence of that part: MIT OR Apache-2.0.

import { useCallback, useState } from "react";

export const LAYOUT_KEY = "roast-diff-layout";
export const VIEWED_KEY = "roast-diff-viewed";
export const WRAP_KEY = "roast-diff-wrap";
/** Ticks kept at most (the oldest go first). */
export const VIEWED_MAX = 500;

export type DiffLayout = "split" | "unified";

/** The minimal storage this needs (tests pass a Map-backed one). */
export interface PrefStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function store(): PrefStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** A short hash of a text: djb2 (xor), base 36, and the length. */
export function hashText(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${hash.toString(36)}.${text.length.toString(36)}`;
}

/** What a Viewed tick is kept under: the path and its patch's hash. */
export function viewedKey(path: string, patch: string): string {
  return `${path}\0${hashText(patch)}`;
}

export function loadLayout(s: PrefStore | null = store()): DiffLayout {
  try {
    return s?.getItem(LAYOUT_KEY) === "unified" ? "unified" : "split";
  } catch {
    return "split";
  }
}

export function saveLayout(layout: DiffLayout, s: PrefStore | null = store()): void {
  try {
    s?.setItem(LAYOUT_KEY, layout);
  } catch {
    // no storage: the choice lasts until the tab reloads
  }
}

/** Wrap lines: true or false once the viewer chose, null until then (the view picks: a phone wraps, a wide screen doesn't). */
export function loadWrap(s: PrefStore | null = store()): boolean | null {
  try {
    const got = s?.getItem(WRAP_KEY);
    return got === "on" ? true : got === "off" ? false : null;
  } catch {
    return null;
  }
}

export function saveWrap(wrap: boolean, s: PrefStore | null = store()): void {
  try {
    s?.setItem(WRAP_KEY, wrap ? "on" : "off");
  } catch {
    // no storage: the choice lasts until the tab reloads
  }
}

export function loadViewed(s: PrefStore | null = store()): string[] {
  try {
    const got: unknown = JSON.parse(s?.getItem(VIEWED_KEY) ?? "[]");
    return Array.isArray(got) ? got.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

/** Ticks `key` (newest last) or un-ticks it, keeps the newest VIEWED_MAX, saves, and returns the list. */
export function saveViewed(key: string, viewed: boolean, s: PrefStore | null = store()): string[] {
  const list = loadViewed(s).filter((k) => k !== key);
  if (viewed) list.push(key);
  const kept = list.slice(-VIEWED_MAX);
  try {
    s?.setItem(VIEWED_KEY, JSON.stringify(kept));
  } catch {
    // no storage: the tick lasts until the tab reloads
  }
  return kept;
}

/** Split or Unified, saved as it changes. */
export function useLayout(): [DiffLayout, (layout: DiffLayout) => void] {
  const [layout, setLayout] = useState(() => loadLayout());
  const set = useCallback((next: DiffLayout) => {
    setLayout(next);
    saveLayout(next);
  }, []);
  return [layout, set];
}

/** Wrap lines (null: not chosen yet), saved as it changes. */
export function useWrap(): [boolean | null, (wrap: boolean) => void] {
  const [wrap, setWrap] = useState(() => loadWrap());
  const set = useCallback((next: boolean) => {
    setWrap(next);
    saveWrap(next);
  }, []);
  return [wrap, set];
}

/** The ticked keys, and a setter that saves. Without storage the ticks live in memory until a reload. */
export function useViewed(): [Set<string>, (key: string, viewed: boolean) => void] {
  const [viewed, setViewed] = useState(() => new Set(loadViewed()));
  const set = useCallback((key: string, on: boolean) => {
    saveViewed(key, on);
    setViewed((now) => {
      const next = new Set(now);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  return [viewed, set];
}
