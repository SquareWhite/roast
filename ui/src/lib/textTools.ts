// The text views' tools (markdown, code): select text to comment, mark an
// area on a figure, cut. Their keys: T, R, X; Escape back to Select. Pure, so
// tests can check it. The modifier and typing rules are the marks toolbar's
// (components/marks/keys.ts, after Plannotator's packages/ui/shortcuts/core.ts).

import { isTypingTarget, type ToolKeyEvent } from "../components/marks/keys.ts";
import { isImeCompositionKey } from "./submitKey.ts";

export type TextTool = "select" | "area" | "cut";

export const TEXT_TOOL_KEYS: Record<TextTool, string> = { select: "T", area: "R", cut: "X" };

/**
 * The tool a keydown picks, or null to leave it alone. `area`: the view has
 * the area tool (a rendered doc with figures). `busy`: a comment box or a
 * popover is open, so Escape is theirs.
 */
export function textToolForKey(e: ToolKeyEvent, ctx: { area: boolean; busy: boolean }): TextTool | null {
  if (isTypingTarget(e.target) || isImeCompositionKey(e)) return null;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  if (e.key === "Escape") return ctx.busy ? null : "select";
  const letter = /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : e.key.length === 1 && /\p{L}/u.test(e.key) ? (/^Key([A-Z])$/.exec(e.code ?? "")?.[1] ?? "") : "";
  if (letter === "T") return "select";
  if (letter === "X") return "cut";
  if (letter === "R" && ctx.area) return "area";
  return null;
}
