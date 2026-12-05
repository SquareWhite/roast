// Adapted from Plannotator: packages/ui/components/ImageAnnotator/strokeHistory.ts
// (record and undo), cut down: no redo, no clear. roast adds moving a mark,
// which undo takes back too.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import type { Stroke } from "./types.ts";

/** The marks drawn for the comment you're writing, the one being drawn, and what undo goes back to. */
export interface MarksState {
  strokes: Stroke[];
  currentStroke: Stroke | null;
  /** Earlier `strokes`, newest last. */
  past: Stroke[][];
}

export const EMPTY_MARKS: MarksState = { strokes: [], currentStroke: null, past: [] };

/** Commit a completed stroke. */
export function recordStroke(state: MarksState, stroke: Stroke): MarksState {
  return { strokes: [...state.strokes, stroke], currentStroke: null, past: [...state.past, state.strokes] };
}

/** A copy of `stroke` shifted by `dx`, `dy` (page widths). */
export function shiftStroke(stroke: Stroke, dx: number, dy: number): Stroke {
  return { ...stroke, points: stroke.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) };
}

/** Commit moving the stroke `id` by `dx`, `dy`. */
export function moveStroke(state: MarksState, id: string, dx: number, dy: number): MarksState {
  if (!state.strokes.some((s) => s.id === id)) return state;
  return { strokes: state.strokes.map((s) => (s.id === id ? shiftStroke(s, dx, dy) : s)), currentStroke: null, past: [...state.past, state.strokes] };
}

/** Take back the latest stroke or move. */
export function undoStroke(state: MarksState): MarksState {
  const before = state.past[state.past.length - 1];
  if (before) return { strokes: before, currentStroke: null, past: state.past.slice(0, -1) };
  if (state.strokes.length === 0) return state;
  return { strokes: state.strokes.slice(0, -1), currentStroke: null, past: [] };
}
