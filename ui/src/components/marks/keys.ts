// The marks toolbar's single-key shortcuts: which key picks which tool, and
// when a key is left alone. Pure, so tests can check it.
//
// The modifier rule (no ⌘, Ctrl or Alt; Shift spoils a letter), the letter on
// its physical key for a non-Latin layout, and keeping keys out of text boxes
// (the key's first target, `composedPath()[0]`) are adapted from Plannotator's
// packages/ui/shortcuts/core.ts (matchesShortcutBinding, matchesKeyToken) and
// packages/ui/components/ImageAnnotator/index.tsx (keyboardTargetIsInput).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// roast picks letters (Plannotator's annotator uses 1-3) and adds Escape back
// to text selection.

import { isImeCompositionKey } from "../../lib/submitKey.ts";
import type { PageTool } from "./types.ts";

/** Each tool's key, as the tooltips show it. */
export const TOOL_KEYS: Record<PageTool, string> = { text: "V", box: "B", arrow: "A", circle: "C", pen: "P" };

const BY_KEY = new Map<string, PageTool>(Object.entries(TOOL_KEYS).map(([tool, key]) => [key, tool as PageTool]));

/** What a key lands on: an element, duck-typed so tests need no DOM. */
export interface KeyTarget {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
}

/** Inputs you don't type into. */
const NOT_TYPED = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);

/** Whether a key on this element is typing: a text box, a text input, a select or contenteditable. */
export function isTypingTarget(t: KeyTarget | null | undefined): boolean {
  if (!t) return false;
  if (t.isContentEditable) return true;
  const tag = (t.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  return tag === "INPUT" && !NOT_TYPED.has((t.type ?? "text").toLowerCase());
}

export interface ToolKeyEvent {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  /** The element the key went to first. */
  target?: KeyTarget | null;
}

export interface ToolKeyContext {
  /** A PDF: it has the text tool. */
  withText: boolean;
  /** A mark or a comment is under way: Escape drops that, not the tool. */
  busy: boolean;
}

/**
 * The tool a keydown picks, or null to leave the key alone.
 * V text (PDFs only), B box, A arrow, C circle, P pen; Escape goes back to
 * text when nothing is under way. Never while typing, with a modifier held,
 * or inside an input method's composition.
 */
export function toolForKey(e: ToolKeyEvent, ctx: ToolKeyContext): PageTool | null {
  if (isTypingTarget(e.target) || isImeCompositionKey(e)) return null;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  if (e.key === "Escape") return ctx.withText && !ctx.busy ? "text" : null;
  const tool = BY_KEY.get(letterOf(e));
  return tool && (tool !== "text" || ctx.withText) ? tool : null;
}

/** The key's letter, upper case; a non-Latin letter counts as the Latin one on its key (Cyrillic и on KeyB). */
function letterOf(e: ToolKeyEvent): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase();
  if (e.key.length === 1 && /\p{L}/u.test(e.key)) return /^Key([A-Z])$/.exec(e.code ?? "")?.[1] ?? "";
  return "";
}
