// Which key sends a comment or reply. Pure, so tests can check it.
//
// Adapted from Plannotator's packages/ui/utils/commentSubmitKey.ts, cut down:
// roast has no setting, Enter always sends.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// - Enter sends; Cmd/Ctrl+Enter too.
// - Shift+Enter (and Alt+Enter) is left to the box: a new line.
// - An Enter that belongs to an input method (Japanese, Chinese, Korean IME)
//   never sends: `isComposing`, or the legacy `keyCode` 229 Safari reports
//   for the Enter that commits a composition.

export interface SubmitKeyEvent {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  /** React's synthetic events carry the DOM event here. */
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

/** The key belongs to an input method's composition. */
export function isImeCompositionKey(event: SubmitKeyEvent): boolean {
  return event.isComposing === true || event.nativeEvent?.isComposing === true || event.keyCode === 229 || event.nativeEvent?.keyCode === 229;
}

/** Whether this keydown sends what's in the box. */
export function isSubmitKey(event: SubmitKeyEvent): boolean {
  if (event.key !== "Enter" || isImeCompositionKey(event)) return false;
  if (event.metaKey || event.ctrlKey) return true;
  return !event.shiftKey && !event.altKey;
}
