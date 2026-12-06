// What a view's dock can ask of the Threads component (App provides it): open
// the whole-file comment box, show the threads, step to the next or previous
// open thread (as N / Shift+N do). Written for roast; see docs/ui-layout.md.

import { createContext, useContext } from "react";

export interface ThreadsUi {
  /** Shows the Threads component (the menu, the sheet, or the pinned panel if it's hidden). */
  open: () => void;
  /** Shows it with the comment box for the whole file (review, app) open. */
  writeWhole: () => void;
  /** Goes to the next (1) or previous (-1) open thread, as N and Shift+N. */
  step: (dir: 1 | -1) => void;
  /** Threads N can go to (open ones, drafts included), to grey out a dock's arrows. */
  openCount: number;
}

const noop = () => {};

export const ThreadsUiContext = createContext<ThreadsUi>({ open: noop, writeWhole: noop, step: noop, openCount: 0 });

export function useThreadsUi(): ThreadsUi {
  return useContext(ThreadsUiContext);
}
