// How wide a markdown doc's Contents panel is, and the room it takes on the
// stage's left. About 300 px by default (never past 30% of the stage); you
// drag its right edge between 220 and 480 px, and the width you set is
// remembered per viewer in localStorage (per port, as the tab's other
// settings). Every storage call is wrapped, so a private window or full
// storage just forgets it. Pure apart from storage, so tests can check it.
// Written for roast.

/** Narrowest and widest a drag (or the arrow keys) may make it. */
export const CONTENTS_MIN = 220;
export const CONTENTS_MAX = 480;
/** The width before you set one, when the stage has room for it. */
export const CONTENTS_DEFAULT = 300;
/** The default never takes more than this share of the stage. */
export const CONTENTS_SHARE = 0.3;
/** The panel's left edge, from the stage's (the HUD's top-left slot). */
export const CONTENTS_INSET = 16;
/** Between the open panel and the reading column. */
export const CONTENTS_GAP = 16;
/** What the folded Contents button keeps clear on the left (16 px in, ~110 px wide, room after). */
export const CONTENTS_FOLDED_ROOM = 152;

export const CONTENTS_WIDTH_KEY = "roast-contents-width";

const clamp = (n: number) => Math.round(Math.min(CONTENTS_MAX, Math.max(CONTENTS_MIN, n)));

/** The panel's width: the one you set, else the default for a stage `stage` px wide (0: not measured yet). */
export function contentsWidth(saved: number | null, stage: number): number {
  if (saved !== null) return clamp(saved);
  return clamp(stage > 0 ? Math.min(CONTENTS_DEFAULT, Math.floor(stage * CONTENTS_SHARE)) : CONTENTS_DEFAULT);
}

/** What the open panel takes on the stage's left: its inset, its width and the gap after. */
export function contentsRoom(width: number): number {
  return CONTENTS_INSET + width + CONTENTS_GAP;
}

/** The minimal storage this needs (tests pass a Map-backed one). */
export interface WidthStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function store(): WidthStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The width you set, or null (none, or storage won't answer). */
export function loadContentsWidth(s: WidthStore | null = store()): number | null {
  try {
    const raw = s?.getItem(CONTENTS_WIDTH_KEY);
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) ? clamp(n) : null;
  } catch {
    return null;
  }
}

/** Saves the width you set; null forgets it (back to the default). */
export function saveContentsWidth(width: number | null, s: WidthStore | null = store()): void {
  try {
    if (width === null) s?.removeItem(CONTENTS_WIDTH_KEY);
    else s?.setItem(CONTENTS_WIDTH_KEY, String(clamp(width)));
  } catch {
    // no storage: the width lasts until the tab reloads
  }
}
