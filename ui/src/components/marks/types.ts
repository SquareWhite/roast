// Adapted from Plannotator: packages/ui/components/ImageAnnotator/types.ts
// (tools, points, strokes, colours), cut down; roast adds the box tool.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
//
// roast keeps a mark's points and size in "page widths" (a point's x and y
// divided by the page's width on screen), so a mark scales with the page and
// can be saved in a thread's anchor hint.

export type Tool = "box" | "arrow" | "circle" | "pen";

/** "text": select text on a PDF page. The others draw a mark. */
export type PageTool = "text" | Tool;

export interface Point {
  x: number;
  y: number;
  pressure?: number;
}

export interface Stroke {
  id: string;
  tool: Tool;
  points: Point[];
  color: string;
  size: number;
}

export const COLORS = [
  "#ef4444", // red
  "#eab308", // yellow
  "#3b82f6", // blue
] as const;

export const COLOR_NAMES: Record<string, string> = {
  "#ef4444": "Red",
  "#eab308": "Yellow",
  "#3b82f6": "Blue",
};

/** A mark's line width, in CSS pixels on screen when drawn. */
export const STROKE_PX = 3;
