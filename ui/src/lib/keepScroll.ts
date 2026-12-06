// Keeps the reader's place in a view that scrolls in the stage (text, code,
// a diff, PDF pages) across a new version of the file (live reload or the
// next `roast`) and a reload of the tab. Written for roast, on
// scrollAnchor.ts (adapted from Plannotator).
//
// The place is noted when the stage stops scrolling, and kept per file in
// sessionStorage (viewStore.ts). When the content changes, or the view
// first draws, the stage is scrolled back to it; then for a moment it is
// held there while things that load late (images, diagrams, PDF pages)
// change the layout, until you scroll, click or press a key.

import { useEffect, useLayoutEffect, useRef } from "react";
import { stageContent, stageScroller } from "./stage.ts";
import { captureAnchor, isScrollAnchor, restoreAnchor, type ScrollAnchor, type ScrollTarget } from "./scrollAnchor.ts";
import { readView, saveView } from "./viewStore.ts";

/** How long the place is held after it was put back, while the layout settles. */
const HOLD_MS = 1200;
/** Longest wait for the view to draw something to put the place on (a PDF loading). */
const WAIT_MS = 6000;
/** Quiet time after a scroll before the place is noted. */
const NOTE_MS = 120;

export interface KeepScroll {
  /** Under what the place is kept: one per kind of view, so a PDF's page isn't read as a line. null: nothing kept. */
  what: string | null;
  /** The file shown (viewStore's key). */
  file: string | null;
  /** Changes when the content does: the view goes back to the place after each change. */
  contentKey: string;
  target: ScrollTarget;
}

export function useKeepScroll({ what, file, contentKey, target }: KeepScroll): void {
  const targetRef = useRef(target);
  targetRef.current = target;
  const anchorRef = useRef<ScrollAnchor | null>(null);
  /** Whose anchor `anchorRef` holds: the file and the view. */
  const ownerRef = useRef<string | null>(null);
  /** Set while the place is being put back: scrolls don't note a new place then. */
  const holdRef = useRef<((note: boolean) => void) | null>(null);
  const owner = what && file ? `${file}\0${what}` : null;

  // Note the place when the stage stops scrolling.
  useEffect(() => {
    const s = stageScroller();
    if (!s || !owner || !what) return;
    let timer = 0;
    const note = () => {
      timer = 0;
      if (holdRef.current || ownerRef.current !== owner) return;
      const a = captureAnchor(s, targetRef.current);
      if (!a) return;
      anchorRef.current = a;
      saveView(what, a, file);
    };
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(note, NOTE_MS);
    };
    s.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      s.removeEventListener("scroll", onScroll);
    };
  }, [owner, what, file]);

  // A new version of the content (or the first draw, or another file): back to the place, and hold it a moment.
  useLayoutEffect(() => {
    holdRef.current?.(false); // not noted: the content under it has changed already
    const stage = stageScroller();
    if (!stage || !owner || !what) return;
    const s: HTMLElement = stage;
    if (ownerRef.current !== owner) {
      ownerRef.current = owner;
      const kept = readView(what, file);
      anchorRef.current = isScrollAnchor(kept) ? kept : null;
    }
    const a = anchorRef.current;
    if (!a) return;

    const started = performance.now();
    /** When the place was first put back (0: not yet, nothing drawn to put it on). */
    let placed = 0;
    /** The scroll as we left it. */
    let ours: number | null = null;
    let frame = 0;
    const put = () => {
      frame = 0;
      // Something else scrolled since (the browser's own scroll anchoring, the app): it wins.
      if (ours !== null && Math.abs(s.scrollTop - ours) > 2) return finish(true);
      if (restoreAnchor(s, targetRef.current, a)) {
        placed ||= performance.now();
        ours = s.scrollTop;
      }
      const now = performance.now();
      if ((placed && now - placed > HOLD_MS) || (!placed && now - started > WAIT_MS)) finish(true);
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(put);
    };
    const content = stageContent() ?? s;
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    ro?.observe(content);
    const mo = new MutationObserver(later);
    mo.observe(content, { childList: true, subtree: true });
    const timer = window.setInterval(later, 250);
    // You took over: leave the scroll to you.
    const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const onInput = () => finish(true);
    for (const type of events) window.addEventListener(type, onInput, { capture: true, passive: true });
    function finish(note: boolean) {
      if (holdRef.current !== finish) return;
      holdRef.current = null;
      cancelAnimationFrame(frame);
      ro?.disconnect();
      mo.disconnect();
      window.clearInterval(timer);
      for (const type of events) window.removeEventListener(type, onInput, { capture: true });
      // The place as it is now becomes the one kept.
      const now = note && s.isConnected && ownerRef.current === owner ? captureAnchor(s, targetRef.current) : null;
      if (now && what) {
        anchorRef.current = now;
        saveView(what, now, file);
      }
    }
    holdRef.current = finish;
    put();
  }, [contentKey, owner, what, file]);

  useEffect(() => () => holdRef.current?.(false), []);
}
