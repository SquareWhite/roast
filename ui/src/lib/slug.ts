// Adapted from Plannotator: packages/ui/utils/slugify.ts (slugifyHeading,
// buildHeadingSlugMap) and packages/ui/utils/anchors.ts (decodeAnchorHash).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// roast changes: GitHub's own rules (github-slugger) instead of Plannotator's
// collapsed hyphens, so `#ci--cd` style links written for GitHub land; the
// slug comes from the heading's rendered text (the model's leaves), so code
// spans, emphasis and link labels drop their markers for free.

import type { Block } from "./markdown.ts";
import { walkBody, type Body } from "./docModel.ts";

/** GitHub's heading slug: lowercase, punctuation and symbols dropped, each space a `-`. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
}

/**
 * The id of each heading block (null for other blocks and for headings with
 * no letters or digits). Duplicates get `-1`, `-2`, ... like GitHub, skipping
 * a suffix another heading already took (`a`, `a-1`, `a` gives `a-2`).
 */
export function headingIds(blocks: readonly Block[], bodies: readonly Body[]): (string | null)[] {
  const taken = new Map<string, number>();
  return blocks.map((block, i) => {
    if (block.type !== "heading") return null;
    let text = "";
    walkBody(bodies[i]!, (piece) => (text += piece));
    const base = slugify(text);
    if (!base) return null;
    let slug = base;
    while (taken.has(slug)) {
      const n = taken.get(base)! + 1;
      taken.set(base, n);
      slug = `${base}-${n}`;
    }
    taken.set(slug, 0);
    return slug;
  });
}

/** The heading id a `#fragment` points at, decoded; null when it's empty. */
export function decodeFragment(href: string): string | null {
  const raw = href.replace(/^#/, "").trim();
  if (!raw) return null;
  try {
    return decodeURIComponent(raw).trim() || null;
  } catch {
    return raw;
  }
}

/**
 * Which of `ids` a fragment names: the exact id, else one that matches with
 * case and runs of `-` ignored (a hand-written `#CI-CD` for "CI / CD"). Null: none.
 */
export function resolveFragment(fragment: string, ids: readonly (string | null)[]): string | null {
  if (ids.includes(fragment)) return fragment;
  const loose = (s: string) => s.toLowerCase().replace(/-+/g, "-").replace(/^-|-$/g, "");
  const want = loose(fragment);
  if (!want) return null;
  return ids.find((id) => id !== null && loose(id) === want) ?? null;
}
