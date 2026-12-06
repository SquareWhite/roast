// 👍: a quick reaction on a passage. Like a cut, it's made the moment you
// press it (a draft comment whose message is 👍), then the tab offers an
// optional note, which goes after the 👍 on that same message. No new kind of
// thread: the agent reads `you: 👍` (or `you: 👍 <note>`) under the quote.
// Adapted from Plannotator's packages/ui/utils/quickLabels.ts (THUMBS_UP_LABEL,
// the one-click 👍 "Looks good" label) and the 👍 button in
// packages/ui/components/AnnotationToolbar.tsx, cut down: no label sets,
// colours or settings.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import type { Anchor } from "../../../src/shared/types.ts";

export const THUMBS_UP = "👍";

/** True when a 👍 can take this anchor: text with words in it (not a whole file, a marked area or a figure). Either side of a diff. */
export function canThumbsUp(anchor: Anchor | null): boolean {
  if (!anchor || anchor.rect !== undefined || anchor.figure !== undefined) return false;
  if (anchor.path !== undefined && anchor.startLine < 1) return false;
  return anchor.quote.trim() !== "";
}

/** The 👍 message's text with its optional note: `👍`, or `👍 note`. */
export function thumbsUpText(note: string): string {
  const t = note.trim();
  return t ? `${THUMBS_UP} ${t}` : THUMBS_UP;
}
