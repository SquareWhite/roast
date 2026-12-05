// Closing the tab after the review finishes.
//
// The tab shows "Review finished" for a moment, then calls window.close().
// Browsers only let a page close a tab that a script opened (Chrome also one
// with a single history entry), so a tab the user or `open <url>` opened
// usually stays. If the window is still open a moment later, the tab says so
// and shows a "you can close this tab" screen instead. Pure, so tests can
// drive it with fake timers.
//
// Adapted from Plannotator's packages/ui/hooks/useAutoClose.ts (tryClose:
// window.close(), then check window.closed to tell a refused close), cut down:
// no countdown setting, no native-window bridge.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

/** How long the "Review finished" confirmation shows before the tab tries to close. */
export const CONFIRM_MS = 800;
/** How long after window.close() the tab decides the browser refused. */
export const CLOSE_CHECK_MS = 400;

/** `closing`: the confirmation, about to close. `stayed`: the browser kept the tab open. */
export type FinishPhase = "closing" | "stayed";

export interface CloseDeps {
  close: () => void;
  /** window.closed. */
  closed: () => boolean;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}

/**
 * Runs the close sequence: `closing` now, window.close() after CONFIRM_MS,
 * then `stayed` if the window is still open CLOSE_CHECK_MS later. Returns a
 * cancel function (the review came back before it ran out).
 */
export function closeAfterFinish(deps: CloseDeps, onPhase: (p: FinishPhase) => void): () => void {
  let timer: unknown = null;
  let cancelled = false;
  onPhase("closing");
  timer = deps.setTimeout(() => {
    timer = null;
    if (cancelled) return;
    try {
      deps.close();
    } catch {
      // treat as refused
    }
    timer = deps.setTimeout(() => {
      timer = null;
      if (!cancelled && !deps.closed()) onPhase("stayed");
    }, CLOSE_CHECK_MS);
  }, CONFIRM_MS);
  return () => {
    cancelled = true;
    if (timer !== null) deps.clearTimeout(timer);
    timer = null;
  };
}
