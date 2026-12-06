// Whether the Threads component is pinned as a side panel (wide screens), or
// drops down from the header's Threads button. Remembered per viewer in
// localStorage (per port, as the tab's other settings); every storage call
// is wrapped, so a private window or full storage just forgets it. Pinned
// by default. Written for roast.

import { useCallback, useState } from "react";

export const PIN_KEY = "roast-threads-pinned";

/** The minimal storage this needs (tests pass a Map-backed one). */
export interface PinStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function store(): PinStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The saved choice; pinned when nothing is saved or storage won't answer. */
export function loadPinned(s: PinStore | null = store()): boolean {
  try {
    return s?.getItem(PIN_KEY) !== "0";
  } catch {
    return true;
  }
}

export function savePinned(pinned: boolean, s: PinStore | null = store()): void {
  try {
    s?.setItem(PIN_KEY, pinned ? "1" : "0");
  } catch {
    // no storage: the choice lasts until the tab reloads
  }
}

/** The pinned state, saved as it changes. */
export function usePinned(): [boolean, (pinned: boolean) => void] {
  const [pinned, setPinned] = useState(() => loadPinned());
  const set = useCallback((next: boolean) => {
    setPinned(next);
    savePinned(next);
  }, []);
  return [pinned, set];
}
