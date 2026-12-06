// The stage: the box that shows the reviewed file, the whole viewport, edge
// to edge (components/hud/Stage.tsx). The page itself never scrolls: a kind
// that scrolls (markdown, code, a diff, PDF pages) scrolls inside the stage,
// and a kind that fills it (a web page) doesn't scroll at all.
//
// Popovers by a passage (ui/popover.tsx's AnchoredPopover) sit in the stage's
// content box, so they move with it as it scrolls. These helpers turn the
// viewport pixels a DOM rect gives into that box's pixels, and scroll it.
// With no stage (a test page, the finished screen) they fall back to the
// window, as the page scrolled before. Written for roast.

/** A box in viewport pixels. */
export interface ViewBox {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

let scroller: HTMLElement | null = null;
let content: HTMLElement | null = null;

/** Stage.tsx registers its scrolling box and the content box inside it (null on unmount). */
export function registerStage(scrollEl: HTMLElement | null, contentEl: HTMLElement | null): void {
  scroller = scrollEl;
  content = contentEl;
}

/** The box that scrolls the file, or null when there's no stage. */
export function stageScroller(): HTMLElement | null {
  return scroller?.isConnected ? scroller : null;
}

/** The box a popover by a passage is placed in (its positioned parent), or null when there's no stage. */
export function stageContent(): HTMLElement | null {
  return content?.isConnected ? content : null;
}

/**
 * What to add to viewport pixels to get content-box pixels. Without a stage:
 * the window's scroll (page pixels, as before).
 */
export function stageOffset(): { x: number; y: number } {
  const c = stageContent();
  if (!c) return { x: window.scrollX, y: window.scrollY };
  const r = c.getBoundingClientRect();
  return { x: -r.left, y: -r.top };
}

/** A point in viewport pixels, in the content box's pixels. */
export function toStage(clientX: number, clientY: number): { left: number; top: number } {
  const o = stageOffset();
  return { left: clientX + o.x, top: clientY + o.y };
}

/** The part of the viewport the stage shows (the window's, without one). */
export function stageBox(): ViewBox {
  const s = stageScroller();
  if (!s) return { top: 0, left: 0, right: document.documentElement.clientWidth, bottom: window.innerHeight };
  const r = s.getBoundingClientRect();
  return { top: r.top, left: r.left, right: r.left + s.clientWidth, bottom: r.top + s.clientHeight };
}

/**
 * How far up from the stage's bottom the tool dock's top is (CSS pixels): the
 * room a comment box or a scrolled-to passage keeps clear at the bottom. The
 * dock grows when it wraps (a phone), so this measures it. 76 without a dock.
 */
export function dockRoom(): number {
  const frame = scroller?.parentElement;
  const dock = frame?.querySelector('[data-hud-slot="bottom-center"] [data-tool-dock]');
  if (!frame || !dock) return 76;
  const d = dock.getBoundingClientRect();
  if (d.height === 0) return 76;
  return Math.max(0, Math.round(frame.getBoundingClientRect().bottom - d.top));
}

/** Scrolls the stage (the window, without one) by `dy` pixels. */
export function scrollStageBy(dy: number, smooth: boolean): void {
  const behavior: ScrollBehavior = smooth ? "smooth" : "auto";
  const s = stageScroller();
  if (s) s.scrollBy({ top: dy, behavior });
  else window.scrollBy({ top: dy, behavior });
}

/** Scrolls the stage so that viewport-y `y` comes to `at` (a share of its height from its top). */
export function scrollStageTo(y: number, at: number, smooth: boolean): void {
  const box = stageBox();
  scrollStageBy(y - box.top - (box.bottom - box.top) * at, smooth);
}

// A fill view that moves its content itself (the image view's pan and zoom)
// says so here, so App places a popover by a passage again: the stage didn't
// scroll, so nothing else tells it. At most once a frame.
const moveListeners = new Set<() => void>();
let moveFrame = 0;

/** The view moved its content without scrolling the stage. */
export function stageMoved(): void {
  if (moveFrame || moveListeners.size === 0) return;
  moveFrame = requestAnimationFrame(() => {
    moveFrame = 0;
    for (const fn of moveListeners) fn();
  });
}

/** Calls `fn` after a view moved its content (stageMoved); returns the unsubscribe. */
export function onStageMoved(fn: () => void): () => void {
  moveListeners.add(fn);
  return () => {
    moveListeners.delete(fn);
  };
}
