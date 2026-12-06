// ⌘ = / ⌘ − / ⌘ 0 (Ctrl off a Mac) zoom what's reviewed, not the browser's
// page: a PDF's pages, an image, a text view's type. The key test is pure, so
// tests can check it; the matching of "−" by its key or its physical key
// (Minus, or "_" with Shift) follows Plannotator's
// packages/ui/shortcuts/core.ts (matchesKeyToken's "-" token). Copyright (c)
// backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0. The
// rest is written for roast.
//
// One listener on the window (capture) asks the view on top what to do: a
// view that zooms registers a handler (`onContentZoom`) while it's shown; the
// figure dialog's canvas, opened over a doc, registers after it and so wins.
// With no handler (a web page or an HTML file rendered: the page is the app)
// the keys are left to the browser, which zooms the page as it always does.
// Key repeat keeps zooming; an input method's composition never does.

import { isImeCompositionKey } from "./submitKey.ts";
import { MAC_KEYS } from "./submitShortcut.ts";

export type ZoomAction = "in" | "out" | "reset";

export interface ZoomKeyEvent {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

/** What a keydown asks of the zoom: ⌘ (Ctrl off a Mac) with =, +, −, _ or 0. Alt never; Shift may be held ("+" is Shift+= on many layouts). */
export function zoomKey(e: ZoomKeyEvent, mac: boolean): ZoomAction | null {
  if (isImeCompositionKey({ key: e.key, isComposing: e.isComposing, keyCode: e.keyCode })) return null;
  if (e.altKey) return null;
  if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return null;
  const k = e.key;
  if (k === "=" || k === "+" || e.code === "NumpadAdd") return "in";
  if (k === "-" || k === "_" || k === "−" || e.code === "NumpadSubtract") return "out";
  if (k === "0" || e.code === "Numpad0") return "reset";
  // A layout whose key gives another character (or none): its physical key.
  if (k.length !== 1 || /\p{L}/u.test(k)) {
    if (e.code === "Equal") return "in";
    if (e.code === "Minus") return "out";
    if (e.code === "Digit0") return "reset";
  }
  return null;
}

/** The shortcuts as tooltips show them: "⌘−", "⌘=", "⌘0" (Ctrl+… off a Mac). */
export function zoomKeysLabel(action: ZoomAction, mac = MAC_KEYS): string {
  const mod = mac ? "⌘" : "Ctrl+";
  return mod + (action === "in" ? "=" : action === "out" ? "−" : "0");
}

// ---- text views: the type's scale ----

/** What ⌘ = and ⌘ − step through in a text view (markdown, code, plain text, a diff). */
export const TEXT_ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;
export const TEXT_ZOOM_DEFAULT = 1;

/** The next step up (1) or down (-1) from `zoom`, held at the ends; a zoom between steps goes to the nearer one that way. */
export function textZoomStep(zoom: number, dir: 1 | -1): number {
  const steps = TEXT_ZOOM_STEPS;
  const eps = 0.005;
  if (dir > 0) return steps.find((s) => s > zoom + eps) ?? steps[steps.length - 1]!;
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i]! < zoom - eps) return steps[i]!;
  return steps[0]!;
}

/** A kept value read back: one of the steps, else the default. */
export function parseTextZoom(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return TEXT_ZOOM_STEPS.find((s) => Math.abs(s - n) < 1e-6) ?? TEXT_ZOOM_DEFAULT;
}

/** Under what this browser keeps the text views' zoom (localStorage): one level for every text view. */
export const TEXT_ZOOM_KEY = "roast-text-zoom";

export function loadTextZoom(): number {
  try {
    return parseTextZoom(localStorage.getItem(TEXT_ZOOM_KEY));
  } catch {
    return TEXT_ZOOM_DEFAULT;
  }
}

export function saveTextZoom(zoom: number): void {
  try {
    if (Math.abs(zoom - TEXT_ZOOM_DEFAULT) < 1e-6) localStorage.removeItem(TEXT_ZOOM_KEY);
    else localStorage.setItem(TEXT_ZOOM_KEY, String(zoom));
  } catch {
    // No storage (a private window): the zoom holds for this tab only.
  }
}

// ---- the views' handlers ----

export type ZoomHandler = (action: ZoomAction) => void;

const handlers: ZoomHandler[] = [];
let listening = false;

/**
 * What the window's listener does with a keydown: a zoom key goes to the
 * view on top, and is kept from the browser (which would zoom the page).
 * With no view that zooms, it's left alone. True when it zoomed.
 */
export function handleZoomKey(e: ZoomKeyEvent & { defaultPrevented?: boolean; preventDefault(): void }, mac = MAC_KEYS): boolean {
  const top = handlers[handlers.length - 1];
  if (!top || e.defaultPrevented) return false;
  const action = zoomKey(e, mac);
  if (!action) return false;
  e.preventDefault();
  top(action);
  return true;
}

function onKey(e: KeyboardEvent): void {
  handleZoomKey(e);
}

/** While a view is shown, ⌘ = / − / 0 go to `handler` (the last one registered wins). Returns the unregister. */
export function onContentZoom(handler: ZoomHandler): () => void {
  handlers.push(handler);
  if (!listening && typeof window !== "undefined") {
    window.addEventListener("keydown", onKey, true);
    listening = true;
  }
  return () => {
    const i = handlers.lastIndexOf(handler);
    if (i >= 0) handlers.splice(i, 1);
  };
}

/** Whether a view takes the zoom keys now (tests, and the bridge's question). */
export function hasContentZoom(): boolean {
  return handlers.length > 0;
}
