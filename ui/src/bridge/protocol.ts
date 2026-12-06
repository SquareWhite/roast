// What the tab and the bridge (the script the frame server adds to every
// page it frames) say to each other over postMessage. Written for roast.
//
// Every message is `{ roast: 1, type, ... }`. The tab takes a message only
// from its frame's window and the frame server's origin; the bridge only
// from its parent window and roast's origins (`window.__roastBridge.parents`,
// set by the frame server). Boxes are in the frame's viewport pixels.

import type { DomAnchor, Rect } from "../../../src/shared/types.ts";
import type { PageTool, Stroke } from "../components/marks/types.ts";

export const BRIDGE_TAG = 1;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A thread as the bridge draws it. Only those whose `dom.url` is the page shown count. */
export interface BridgeThread {
  id: string;
  state: "open" | "resolved";
  kind?: "comment" | "cut";
  quote: string;
  dom: DomAnchor;
  /** A marked area: on the element, as fractions of its box. */
  rect?: Rect;
  /** A marked area's marks, in widths of the element, from its top-left corner. */
  marks?: Stroke[];
  /** A marked area on an element that scrolls: its scroll offset when marked (CSS pixels). */
  scroll?: { x: number; y: number };
  /** A marked area whose marks you may drag to move them: a comment still all drafts (as on PDF pages). */
  movable?: boolean;
}

/** A comment's anchor as the bridge made it: what `Anchor` gets, less the lines. */
export interface PageAnchor {
  quote: string;
  dom: DomAnchor;
  rect?: Rect;
  marks?: Stroke[];
  scroll?: { x: number; y: number };
}

export type ToBridge =
  /** The threads (all of them: the bridge keeps the ones on its page), the focused one. */
  | { type: "threads"; threads: BridgeThread[]; focusId: string | null }
  /**
   * The tool: "text" selects text; the others draw a marked area.
   * `interact`: the page behaves as on its own (no selections reported, no
   * drawing, no thread clicks; a key the page used stays the page's).
   * `hidden`: threads' highlights and marks aren't drawn (nor clickable).
   */
  | { type: "tool"; tool: PageTool; color: string; interact?: boolean; hidden?: boolean }
  /** Back (-1) or forward (1) in the frame's own history. */
  | { type: "go"; step: -1 | 1 }
  /** The comment box for the selection opened: keep it marked when the selection goes. */
  | { type: "hold-selection" }
  /** The comment on the selection or the marked area was sent or dropped. */
  | { type: "clear-pending" }
  /** Take back the last mark of the area being drawn. */
  | { type: "undo" }
  /** Scroll the thread into view. */
  | { type: "reveal"; id: string }
  /**
   * The frame was loaded again (live reload, the next `roast`, a reload of the
   * tab): put the page's scroll back where it was, and keep it there while the
   * page settles, until you scroll, click or press a key in it.
   */
  | { type: "scroll-to"; x: number; y: number };

export type FromBridge =
  /** A page loaded (or the bridge started): where it is, and its scroll now. */
  | { type: "ready"; url: string; title: string; scroll?: { x: number; y: number } }
  /** The page stopped scrolling here (the tab keeps it, to put it back after a reload). */
  | { type: "scroll"; url: string; x: number; y: number }
  /** The page's address changed without a load (history.pushState, back, a route hash). */
  | { type: "nav"; url: string }
  /** You selected text: its anchor, and the box of its last line (the popover goes under it). */
  | { type: "selection"; anchor: PageAnchor; box: Box }
  | { type: "selection-clear" }
  /** You drew a mark: the area so far, and its box. `seq` numbers it, for its picture. */
  | { type: "area"; anchor: PageAnchor; box: Box; seq: number }
  /** A picture of the area `seq` (a PNG data URL), when the page could take one. */
  | { type: "picture"; seq: number; picture: string }
  | { type: "area-clear" }
  /**
   * Which of this page's threads it found and which not. `moved`: found
   * somewhere else (by the quote), with the element's new selector.
   * `settled`: the page has stopped changing, so `missing` really are gone.
   */
  | { type: "attached"; url: string; found: string[]; missing: string[]; moved: { id: string; selector: string; context?: { before: string; after: string } }[]; settled: boolean }
  /** Where each found thread is on screen now (and the pending selection or area). */
  | { type: "rects"; rects: Record<string, Box[]>; pending: Box | null }
  /** A click on a thread's highlight or marked area. */
  | { type: "open"; id: string; x: number; y: number }
  /** You dragged a mark of a thread's marked area: its new anchor; then again with its picture, when the page could take one. */
  | { type: "moved"; id: string; anchor: PageAnchor; picture?: string }
  /** Whether the frame's own history has a page before and after this one (where the browser can tell: the Navigation API). */
  | { type: "history"; back: boolean; forward: boolean }
  /** A key pressed in the page that may pick a tool, or ⌘↵ / Ctrl+Enter for Submit (the tab decides). */
  | { type: "key"; key: string; code: string; metaKey?: boolean; ctrlKey?: boolean };

export const isFromBridge = (d: unknown): d is FromBridge & { roast: 1 } =>
  typeof d === "object" && d !== null && (d as { roast?: unknown }).roast === BRIDGE_TAG && typeof (d as { type?: unknown }).type === "string";
