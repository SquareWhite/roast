// One set of tool keys for every view's dock (the approved mockup's scheme):
// T select text, V pan, R area, A arrow, O circle, P pen, X cut, I interact,
// H hide marks, Escape back to the view's first tool, ⌘/Ctrl+Z undo a mark
// under way. Each view lists the tools it has; a key for a tool it lacks is
// left alone. Pure, so tests can check it.
//
// The modifier rule (no ⌘, Ctrl or Alt; Shift spoils a letter), the letter on
// its physical key for a non-Latin layout, and keeping keys out of text boxes
// (the key's first target, `composedPath()[0]`) are adapted from Plannotator's
// packages/ui/shortcuts/core.ts (matchesShortcutBinding, matchesKeyToken) and
// packages/ui/components/ImageAnnotator/index.tsx (keyboardTargetIsInput).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// The letters, the tool set per view and the actions are roast's.

import { isImeCompositionKey } from "./submitKey.ts";

/** Every tool a dock can have. `box` is the area tool (a rectangle). */
export type ToolId = "text" | "pan" | "box" | "arrow" | "circle" | "pen" | "cut";

/** Each tool's key, as the tooltips show it. */
export const TOOL_KEYS: Record<ToolId, string> = { text: "T", pan: "V", box: "R", arrow: "A", circle: "O", pen: "P", cut: "X" };

/** Each tool's name: its tooltip and its button's label, the same in every view. */
export const TOOL_LABELS: Record<ToolId, string> = { text: "Select text", pan: "Pan", box: "Area", arrow: "Arrow", circle: "Circle", pen: "Pen", cut: "Cut" };

/** Each view's tools, in its dock's order. */
export const PDF_TOOLS = ["text", "box", "arrow", "circle", "pen"] as const;
export const IMAGE_TOOLS = ["pan", "box", "arrow", "circle", "pen"] as const;
export const WEB_TOOLS = ["text", "box", "arrow", "pen"] as const;
/** A markdown doc, rendered or its Source: a selection's own buttons offer Cut, and a click on a figure opens it to mark an area. */
export const DOC_TOOLS = ["text"] as const;
/** Code and an HTML file's source. */
export const CODE_TOOLS = ["text", "cut"] as const;

export type PdfTool = (typeof PDF_TOOLS)[number];
export type ImageTool = (typeof IMAGE_TOOLS)[number];
export type WebTool = (typeof WEB_TOOLS)[number];
export type TextTool = (typeof CODE_TOOLS)[number];

/** Interact (a web page works as on its own); again goes back to the last tool. */
export const INTERACT_KEY = "I";
/** Hide (and show) every thread's highlight and marks. */
export const HIDE_KEY = "H";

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

export interface ToolKeyContext<T extends ToolId = ToolId> {
  /** The tools the view has now, in its dock's order. */
  tools: readonly T[];
  /** The tool Escape goes back to (the dock's first, usually). */
  initial: T;
  /** A mark or a comment is under way: Escape is theirs, not the tool's. */
  busy: boolean;
  /** The view has Hide marks (H). */
  hide?: boolean;
  /** The view has Interact (I): false out of it, true in it (Escape is then the page's). Unset: no Interact. */
  interact?: boolean;
  /** A mark is under way that ⌘/Ctrl+Z takes back. */
  canUndo?: boolean;
}

export type ToolKeyAction<T extends ToolId = ToolId> = { tool: T } | { interact: true } | { hide: true } | { undo: true };

/**
 * What a keydown does in a view's dock, or null to leave the key alone.
 * A tool's letter picks it (when the view has it); I toggles Interact, H
 * hides the marks; Escape goes back to `initial` when nothing is under way
 * (and not in Interact); ⌘/Ctrl+Z undoes a mark under way. Never while
 * typing, with another modifier held, or inside an input method's composition.
 */
export function toolKey<T extends ToolId>(e: ToolKeyEvent, ctx: ToolKeyContext<T>): ToolKeyAction<T> | null {
  if (isTypingTarget(e.target) || isImeCompositionKey(e)) return null;
  if (e.metaKey || e.ctrlKey) {
    if (e.altKey || e.shiftKey || letterOf(e) !== "Z") return null;
    return ctx.canUndo ? { undo: true } : null;
  }
  if (e.altKey || e.shiftKey) return null;
  if (e.key === "Escape") return ctx.busy || ctx.interact === true ? null : { tool: ctx.initial };
  const k = letterOf(e);
  if (!k) return null;
  if (k === INTERACT_KEY && ctx.interact !== undefined) return { interact: true };
  if (k === HIDE_KEY && ctx.hide) return { hide: true };
  const tool = ctx.tools.find((t) => TOOL_KEYS[t] === k);
  return tool ? { tool } : null;
}

/** The key's letter, upper case; a non-Latin letter counts as the Latin one on its key (Cyrillic и on KeyB). */
export function letterOf(e: { key: string; code?: string }): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase();
  if (e.key.length === 1 && /\p{L}/u.test(e.key)) return /^Key([A-Z])$/.exec(e.code ?? "")?.[1] ?? "";
  return "";
}
