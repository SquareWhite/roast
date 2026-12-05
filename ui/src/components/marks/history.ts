// Adapted from Plannotator: packages/ui/components/ImageAnnotator/strokeHistory.ts
// (record and undo), cut down: no redo, no clear.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import type { Stroke } from "./types.ts";

/** The marks drawn for the comment you're writing, and the one being drawn. */
export interface MarksState {
  strokes: Stroke[];
  currentStroke: Stroke | null;
}

export const EMPTY_MARKS: MarksState = { strokes: [], currentStroke: null };

/** Commit a completed stroke. */
export function recordStroke(state: MarksState, stroke: Stroke): MarksState {
  return { strokes: [...state.strokes, stroke], currentStroke: null };
}

/** Drop the latest stroke. */
export function undoStroke(state: MarksState): MarksState {
  if (state.strokes.length === 0) return state;
  return { strokes: state.strokes.slice(0, -1), currentStroke: null };
}
