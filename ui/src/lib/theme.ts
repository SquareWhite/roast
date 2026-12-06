// Light or dark: the dock's theme button cycles System → Light → Dark. The
// choice is remembered per viewer in localStorage (every call in try/catch,
// as lib/threadsPin.ts: a private window just forgets it) and shows as
// `data-theme="light" | "dark"` on <html>; System sets none, and styles.css
// follows prefers-color-scheme. index.html's inline script applies a saved
// choice before the first paint, so a dark tab never flashes light. Parts
// that draw their own colours (a mermaid diagram) ask `useDarkTheme()`.
// Written for roast.

import { useCallback, useSyncExternalStore } from "react";

export type ThemeChoice = "system" | "light" | "dark";

/** The storage key. index.html's inline script reads the same one: keep them in step. */
export const THEME_KEY = "roast-theme";

/** The button's order. */
export const THEME_ORDER: readonly ThemeChoice[] = ["system", "light", "dark"];

/** What the button says (its label and tooltip). */
export const THEME_LABEL: Record<ThemeChoice, string> = { system: "System", light: "Light", dark: "Dark" };

/** The minimal storage this needs (tests pass a Map-backed one). */
export interface ThemeStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function store(): ThemeStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const isChoice = (v: unknown): v is ThemeChoice => v === "system" || v === "light" || v === "dark";

/** The choice after `c` on the button: System → Light → Dark → System. */
export function nextTheme(c: ThemeChoice): ThemeChoice {
  return THEME_ORDER[(THEME_ORDER.indexOf(c) + 1) % THEME_ORDER.length]!;
}

/** The saved choice; System when nothing (or nonsense) is saved, or storage won't answer. */
export function loadTheme(s: ThemeStore | null = store()): ThemeChoice {
  try {
    const v = s?.getItem(THEME_KEY);
    return isChoice(v) ? v : "system";
  } catch {
    return "system";
  }
}

/** Saves a choice: System is the default, so it clears the key. */
export function saveTheme(c: ThemeChoice, s: ThemeStore | null = store()): void {
  try {
    if (c === "system") s?.removeItem(THEME_KEY);
    else s?.setItem(THEME_KEY, c);
  } catch {
    // no storage: the choice lasts until the tab reloads
  }
}

/** Shows a choice on <html>: `data-theme` for Light or Dark, none for System. */
export function applyTheme(c: ThemeChoice, root: { dataset: DOMStringMap } = document.documentElement): void {
  if (c === "system") delete root.dataset.theme;
  else root.dataset.theme = c;
}

/** Dark on screen: chosen, or the system's under System. */
export function isDark(c: ThemeChoice, systemDark: boolean): boolean {
  return c === "dark" || (c === "system" && systemDark);
}

// ---- the live choice, for React ----

let current: ThemeChoice | null = null;
const listeners = new Set<() => void>();

function choiceNow(): ThemeChoice {
  current ??= loadTheme();
  return current;
}

/** Picks a theme: shown at once, saved, and every `useTheme` / `useDarkTheme` hears it. */
export function setTheme(c: ThemeChoice): void {
  current = c;
  applyTheme(c);
  saveTheme(c);
  for (const fn of listeners) fn();
}

const subscribeChoice = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

const darkQuery = () => (typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null);
const subscribeSystem = (fn: () => void) => {
  const q = darkQuery();
  q?.addEventListener("change", fn);
  return () => q?.removeEventListener("change", fn);
};

/** The choice, and the button's step to the next one. */
export function useTheme(): { choice: ThemeChoice; cycle: () => void } {
  const choice = useSyncExternalStore(subscribeChoice, choiceNow);
  const cycle = useCallback(() => setTheme(nextTheme(choiceNow())), []);
  return { choice, cycle };
}

/** True while the tab shows its dark theme (the choice, or the system's under System); follows both. */
export function useDarkTheme(): boolean {
  const choice = useSyncExternalStore(subscribeChoice, choiceNow);
  const systemDark = useSyncExternalStore(subscribeSystem, () => darkQuery()?.matches ?? false);
  return isDark(choice, systemDark);
}
