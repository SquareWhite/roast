// Cuts: a thread that asks the agent to remove its passage. The tab strikes
// the passage through. Plannotator calls these deletions
// (packages/ui/types.ts AnnotationType.DELETION; its strikethrough style is in
// packages/ui/theme.css `.annotation-highlight.deletion`). Written for roast.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import type { Anchor, Thread } from "../../../src/shared/types.ts";

/** True when a cut can take this anchor: text with words in it (not a whole file, a marked area or a figure; on a diff, new-side lines). */
export function canCut(anchor: Anchor | null): boolean {
  if (!anchor || anchor.rect !== undefined || anchor.figure !== undefined) return false;
  if (anchor.path !== undefined && (anchor.side !== "new" || anchor.startLine < 1)) return false;
  return anchor.quote.trim() !== "";
}

export const isCut = (t: Pick<Thread, "kind">): boolean => t.kind === "cut";

/**
 * The highlight layers (CSS Custom Highlight API names), lowest first: later
 * ones paint over earlier ones. Comments are amber, cuts struck through in red;
 * resolved ones faint, the focused one strong; then the comment you're
 * writing. A cut has no pending layer: it's made the moment you press Cut.
 */
export const LAYERS = [
  "roast-resolved",
  "roast-cut-resolved",
  "roast-thread",
  "roast-cut",
  "roast-focus",
  "roast-cut-focus",
  "roast-pending",
] as const;
export type LayerName = (typeof LAYERS)[number];

/** The layer a thread's passage paints in. */
export function layerOf(t: Pick<Thread, "id" | "kind" | "state">, focusId: string | null): LayerName {
  const cut = isCut(t);
  if (t.id === focusId) return cut ? "roast-cut-focus" : "roast-focus";
  if (t.state === "open") return cut ? "roast-cut" : "roast-thread";
  return cut ? "roast-cut-resolved" : "roast-resolved";
}

/** Every layer, empty: painting this clears the page. */
export function emptyLayers<R>(): Record<LayerName, R[]> {
  return Object.fromEntries(LAYERS.map((n) => [n, []])) as unknown as Record<LayerName, R[]>;
}

/**
 * Sorts each thread's range (`rangeOf`; null: not drawn) into its layer, and
 * the passage you're commenting on into the pending one.
 */
export function buildLayers<R, T extends Pick<Thread, "id" | "kind" | "state"> = Thread>(threads: readonly T[], rangeOf: (t: T) => R | null, focusId: string | null, pending?: R | null): Record<LayerName, R[]> {
  const layers = emptyLayers<R>();
  for (const t of threads) {
    const r = rangeOf(t);
    if (r !== null) layers[layerOf(t, focusId)].push(r);
  }
  if (pending != null) layers["roast-pending"].push(pending);
  return layers;
}
