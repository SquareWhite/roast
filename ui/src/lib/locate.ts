// Where a thread sits on screen, as a view tells the tab: App puts the popover
// by a passage there, pulses it and scrolls to it. Written for roast.

/** A thread's boxes in viewport pixels; `exact` false when it's only its page (text not laid out yet). */
export interface Located {
  rects: DOMRect[];
  exact: boolean;
}

/** A view's thread locator: null when the thread isn't on show. */
export type Locate = (id: string) => Located | null;
