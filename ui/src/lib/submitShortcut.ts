// ⌘↵ (Ctrl+Enter off a Mac) submits the review from anywhere in the tab.
// Pure, so tests can check it. The idea (one window keydown listener for
// Mod+Enter that leaves a confirm dialog alone) is adapted from Plannotator's
// packages/editor/App.tsx ("Global keyboard shortcuts"); roast also takes it
// in a comment box (the box's text is saved first) and from the framed page.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// - Only ⌘ on a Mac and Ctrl elsewhere count (not both, not with Shift or Alt).
// - Never inside an input method's composition (lib/submitKey.ts), never on
//   key repeat: holding the keys down submits once.
// - A comment box with text first saves it as Enter would (CommentBox), then
//   the review goes: `submitShortcut` asks the review whether Submit would do
//   something now, with the box's text already queued.

import { isImeCompositionKey, type SubmitKeyEvent } from "./submitKey.ts";

export interface ShortcutEvent extends SubmitKeyEvent {
  repeat?: boolean;
}

/** Whether a platform string (navigator.platform or the user agent) is Apple's: ⌘ there, Ctrl elsewhere. */
export const isApple = (platform: string) => /Mac|iPhone|iPad|iPod/i.test(platform);

/** The tab runs on a Mac (⌘), or not (Ctrl). */
export const MAC_KEYS = typeof navigator !== "undefined" && isApple(navigator.platform || navigator.userAgent || "");

/** The shortcut as the Submit tooltip shows it. */
export function submitKeysLabel(mac: boolean): string {
  return mac ? "⌘↵" : "Ctrl↵";
}

/** For `aria-keyshortcuts`. */
export function submitKeysAria(mac: boolean): string {
  return mac ? "Meta+Enter" : "Control+Enter";
}

/** True when this keydown is the Submit shortcut: ⌘↵ on a Mac, Ctrl+Enter elsewhere; not composing, not a repeat. */
export function isSubmitShortcut(e: ShortcutEvent, mac: boolean): boolean {
  if (e.key !== "Enter" || e.repeat || isImeCompositionKey(e)) return false;
  if (e.shiftKey || e.altKey) return false;
  return mac ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey;
}

/** The keys of the Submit shortcut, held down: a repeat does nothing, but it's still the shortcut's (a box keeps its new line out). */
export function isSubmitChord(e: ShortcutEvent, mac: boolean): boolean {
  return isSubmitShortcut({ ...e, repeat: false }, mac);
}

/**
 * What the shortcut did: "submitted" when Submit would do something now
 * (`trySubmit` sends it and says so), else "refused" (the button shows why).
 * Null when the key isn't the shortcut.
 */
export function submitShortcut(e: ShortcutEvent, mac: boolean, trySubmit: () => boolean): "submitted" | "refused" | null {
  if (!isSubmitShortcut(e, mac)) return null;
  return trySubmit() ? "submitted" : "refused";
}
