// Moving a drawn mark: which mark a press grabs, the move in the undo history,
// and a move on a comment still in the outbox.

import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_MARKS, moveStroke, recordStroke, undoStroke } from "../ui/src/components/marks/history.ts";
import { strokeAt, strokeDistance } from "../ui/src/components/marks/hit.ts";
import type { Stroke, Tool } from "../ui/src/components/marks/types.ts";
import { enqueue, type Op } from "../ui/src/lib/queue.ts";

const stroke = (id: string, tool: Tool, pts: [number, number][]): Stroke => ({ id, tool, color: "#ef4444", size: 0.005, points: pts.map(([x, y]) => ({ x, y })) });
const box = stroke("b", "box", [[0.1, 0.1], [0.3, 0.2]]);
const arrow = stroke("a", "arrow", [[0.5, 0.5], [0.7, 0.5]]);
const circle = stroke("c", "circle", [[0.5, 0.1], [0.7, 0.1]]); // centre 0.6, 0.1, radius 0.1
const pen = stroke("p", "pen", [[0.1, 0.6], [0.2, 0.65], [0.3, 0.6]]);

test("a press grabs a mark on its line, within the tolerance, not inside it", () => {
  const tol = 0.01;
  assert.equal(strokeAt([box], { x: 0.2, y: 0.1 }, tol)?.id, "b", "top edge");
  assert.equal(strokeAt([box], { x: 0.304, y: 0.15 }, tol)?.id, "b", "just off the right edge");
  assert.equal(strokeAt([box], { x: 0.2, y: 0.15 }, tol), null, "inside the box: free to draw");
  assert.equal(strokeAt([arrow], { x: 0.6, y: 0.508 }, tol)?.id, "a");
  assert.equal(strokeAt([arrow], { x: 0.6, y: 0.55 }, tol), null);
  assert.ok(strokeDistance(circle, { x: 0.6, y: 0.2 }) < 1e-9, "on the circle");
  assert.equal(strokeAt([circle], { x: 0.6, y: 0.1 }, tol), null, "the centre");
  assert.equal(strokeAt([pen], { x: 0.25, y: 0.625 }, tol)?.id, "p", "between two pen points");
  assert.equal(strokeAt([box, stroke("b2", "box", [[0.1, 0.1], [0.3, 0.2]])], { x: 0.2, y: 0.1 }, tol)?.id, "b2", "the topmost wins");
});

test("a move shifts every point of one mark, and undo takes it back before the stroke", () => {
  let s = recordStroke(recordStroke(EMPTY_MARKS, box), arrow);
  s = moveStroke(s, "a", 0.1, -0.2);
  assert.deepEqual(s.strokes[1]!.points, arrow.points.map((p) => ({ x: p.x + 0.1, y: p.y - 0.2 })));
  assert.deepEqual(s.strokes[0], box, "the other mark stays");
  s = undoStroke(s);
  assert.deepEqual(s.strokes, [box, arrow], "undo: the move");
  s = undoStroke(s);
  assert.deepEqual(s.strokes, [box], "undo: the arrow");
  s = undoStroke(s);
  assert.deepEqual(s.strokes, []);
  assert.deepEqual(moveStroke(s, "nope", 1, 1), s);
});

test("moving the marks of a comment still in the outbox rewrites that comment", () => {
  const anchor = { quote: "", startLine: 0, endLine: 0, page: 1, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 } };
  const moved = { ...anchor, rect: { x: 0.3, y: 0.3, w: 0.2, h: 0.1 } };
  const create: Op = { kind: "create", opId: "tmp_o1", threadId: "tmp_c1", messageId: "tmp_m1", anchor, text: "Here?", at: "2026-01-01T00:00:00Z", picture: "data:image/png;base64,AAAA" };
  const ops = enqueue([create], { kind: "update", opId: "tmp_o2", threadId: "tmp_c1", body: { anchor: moved, picture: "data:image/png;base64,BBBB" } });
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0], { ...create, anchor: moved, picture: "data:image/png;base64,BBBB" });
  // a sent thread's move is its own op
  const later = enqueue([], { kind: "update", opId: "tmp_o3", threadId: "c_0001", body: { anchor: moved, picture: "data:image/png;base64,BBBB" } });
  assert.equal(later.length, 1);
});
