import { test } from "node:test";
import assert from "node:assert/strict";
import type { StateResponse } from "../src/shared/api.ts";
import type { Anchor, Thread } from "../src/shared/types.ts";
import { buildDocModel } from "../ui/src/lib/docModel.ts";
import { reanchor } from "../ui/src/lib/anchor.ts";
import { figureTitle, figureWhere, findFigures, isWholeFigureAnchor, nearestFigure, offsetAtLine, reanchorFigures, threadsOnFigures, wholeFigureAnchor } from "../ui/src/lib/figures.ts";
import { retargetQueued } from "../ui/src/lib/queue.ts";
import { reattach } from "../ui/src/lib/reattach.ts";

const DOC = [
  "# Kiln notes", // 1
  "",
  "![Kiln layout](diagrams/kiln.svg)", // 3
  "",
  "```mermaid", // 5
  "graph TD",
  "  A --> B",
  "```", // 8
  "",
  "Inline `![not a figure](x.png)` and a ref ![Vents][vents].", // 10
  "",
  "```md", // 12
  "![in code](y.png)",
  "```", // 14
  "",
  '<img alt="Shelf" src="shelf.png" width="200">', // 16
  "",
  "![Kiln layout](<diagrams/kiln.svg> \"again\")", // 18
  "",
  "[vents]: img/vents.png", // 20
].join("\n");

const RECT = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
const fig = (kind: "image" | "diagram", startLine: number, endLine = startLine, src?: string): Anchor => ({
  quote: "",
  startLine,
  endLine,
  figure: kind === "image" ? { kind, src: src! } : { kind },
  rect: RECT,
  hint: { v: "marks", marks: [] },
});
function thread(id: string, anchor: Anchor | null, lost = false): Thread {
  return { id, anchor, state: "open", lost, messages: [] };
}

test("findFigures: images (inline, reference, <img>) and mermaid blocks, not code", () => {
  assert.deepEqual(findFigures(DOC), [
    { kind: "image", src: "diagrams/kiln.svg", startLine: 3, endLine: 3 },
    { kind: "diagram", startLine: 5, endLine: 8 },
    { kind: "image", src: "img/vents.png", startLine: 10, endLine: 10 },
    { kind: "image", src: "shelf.png", startLine: 16, endLine: 16 },
    { kind: "image", src: "diagrams/kiln.svg", startLine: 18, endLine: 18 },
  ]);
  assert.deepEqual(findFigures("---\ntitle: ![x](a.png)\n---\n\n~~~~ Mermaid\ngraph LR\n~~~~\n"), [{ kind: "diagram", startLine: 5, endLine: 7 }]);
  assert.deepEqual(findFigures("```mermaid\ngraph LR"), [{ kind: "diagram", startLine: 1, endLine: 2 }], "an unclosed fence runs to the end");
  assert.deepEqual(findFigures("\\![x](a.png)\n"), [], "an escaped image is text");
});

test("nearestFigure: same kind (and src for images), nearest lines, the later on a tie", () => {
  const figures = findFigures(DOC);
  assert.equal(nearestFigure(figures, fig("image", 4, 4, "diagrams/kiln.svg")), 0);
  assert.equal(nearestFigure(figures, fig("image", 15, 15, "diagrams/kiln.svg")), 4);
  assert.equal(nearestFigure(figures, fig("image", 3, 3, "shelf.png")), 3);
  assert.equal(nearestFigure(figures, fig("diagram", 30, 33)), 1);
  assert.equal(nearestFigure(figures, fig("image", 3, 3, "gone.png")), -1);
  assert.equal(nearestFigure(figures, { quote: "x", startLine: 3, endLine: 3 }), -1, "not a figure anchor");
  const two = [
    { kind: "diagram" as const, startLine: 2, endLine: 4 },
    { kind: "diagram" as const, startLine: 8, endLine: 10 },
  ];
  assert.equal(nearestFigure(two, fig("diagram", 6, 6)), 1);
  assert.equal(nearestFigure(two, fig("diagram", 3, 3)), 0, "inside a figure's lines");
});

test("threadsOnFigures: placed figure threads only", () => {
  const figures = findFigures(DOC);
  const m = threadsOnFigures(figures, [
    thread("c_0001", fig("diagram", 5, 8)),
    thread("c_0002", fig("image", 16, 16, "shelf.png"), true),
    thread("c_0003", { quote: "Kiln", startLine: 1, endLine: 1 }),
    thread("c_0004", null),
    thread("c_0005", fig("image", 19, 19, "diagrams/kiln.svg")),
  ]);
  assert.deepEqual([...m], [
    ["c_0001", 1],
    ["c_0005", 4],
  ]);
});

test("reanchorFigures: a figure thread follows its figure; a gone figure is lost, and found again", () => {
  const moved = ["# Kiln notes", "", "A new paragraph", "pushes things down.", "", DOC.split("\n").slice(2).join("\n")].join("\n");
  const image = thread("c_0001", { ...fig("image", 3, 3, "diagrams/kiln.svg"), quote: "Kiln layout", picture: ".roast/notes.md.pictures/c_0001.png" });
  const diagram = thread("c_0002", fig("diagram", 5, 8));
  const still = thread("c_0003", fig("image", 16, 16, "shelf.png"));
  assert.deepEqual(reanchorFigures(DOC, [image, diagram, still]), [], "nothing moved");
  assert.deepEqual(reanchorFigures(moved, [image, diagram, still]), [
    { id: "c_0001", anchor: { ...fig("image", 6, 6, "diagrams/kiln.svg"), quote: "Kiln layout" } }, // picture stays on the server
    { id: "c_0002", anchor: fig("diagram", 8, 11) },
    { id: "c_0003", anchor: fig("image", 19, 19, "shelf.png") },
  ]);
  const gone = DOC.replace('<img alt="Shelf" src="shelf.png" width="200">', "");
  assert.deepEqual(reanchorFigures(gone, [still]), [{ id: "c_0003", lost: true }]);
  assert.deepEqual(reanchorFigures(gone, [{ ...still, lost: true }]), [], "already lost");
  assert.deepEqual(reanchorFigures(DOC, [{ ...still, lost: true }]), [{ id: "c_0003", lost: false }], "back again");
});

test("quote re-anchoring and queued retargets leave figure threads alone", () => {
  const model = buildDocModel(DOC);
  const t = thread("c_0001", { ...fig("image", 3, 3, "diagrams/kiln.svg"), quote: "Kiln" });
  assert.deepEqual(reanchor(model, [t]), []);
  const op = { kind: "create" as const, opId: "o_1", threadId: "c_t1", messageId: "m_t1", anchor: t.anchor, text: "x", at: "2026-01-01T00:00:00Z" };
  assert.deepEqual(retargetQueued(model, [op]), [op]);
});

test("reattach: markdown figure threads re-attach by figure, text threads by quote", async () => {
  const text = ["# Kiln notes", "", "Intro line.", "", DOC.split("\n").slice(2).join("\n")].join("\n");
  const s = {
    session: "s",
    rev: 1,
    displayPath: "notes.md",
    kind: "markdown",
    text,
    state: { version: 1, file: "notes.md", round: 1, finished: false, threads: [thread("c_0001", fig("diagram", 5, 8))] },
  } as StateResponse;
  assert.deepEqual(await reattach(s, () => buildDocModel(text)), [{ id: "c_0001", anchor: fig("diagram", 7, 10) }]);
});

test("offsetAtLine, labels and titles", () => {
  assert.equal(offsetAtLine([1, 1, 2, 4, 4], 3), 3);
  assert.equal(offsetAtLine([1, 1, 2], 9), 3);
  assert.equal(figureWhere(fig("image", 7, 7, "diagrams/kiln.svg")), "line 7 · image diagrams/kiln.svg · marked area");
  assert.equal(figureWhere(fig("diagram", 12, 20)), "lines 12–20 · diagram · marked area");
  assert.equal(figureTitle({ kind: "image", src: "./a/b/kiln.svg?raw", startLine: 1, endLine: 1 }), "kiln.svg");
  assert.equal(figureTitle({ kind: "diagram", startLine: 1, endLine: 2 }), "Diagram");
});

test("a comment on the whole figure: no rect, its lines and figure; labelled, found and re-attached like one with an area", () => {
  const whole = wholeFigureAnchor({ kind: "image", src: "diagrams/kiln.svg", startLine: 3, endLine: 3, alt: "Kiln layout" });
  assert.deepEqual(whole, { quote: "Kiln layout", startLine: 3, endLine: 3, figure: { kind: "image", src: "diagrams/kiln.svg" } });
  assert.deepEqual(wholeFigureAnchor({ kind: "diagram", startLine: 5, endLine: 8 }), { quote: "", startLine: 5, endLine: 8, figure: { kind: "diagram" } });
  assert.equal(isWholeFigureAnchor(whole), true);
  assert.equal(isWholeFigureAnchor({ ...whole, rect: { x: 0, y: 0, w: 1, h: 1 } }), false);
  assert.equal(isWholeFigureAnchor({ quote: "x", startLine: 1, endLine: 1 }), false);
  assert.equal(figureWhere(whole), "line 3 · image diagrams/kiln.svg · whole image");
  assert.equal(figureWhere(wholeFigureAnchor({ kind: "diagram", startLine: 50, endLine: 61 })), "lines 50–61 · diagram · whole diagram");
  // On its figure, as a marked area's thread is (the figure's outline and badge in the doc).
  const figures = findFigures(DOC);
  assert.equal(figures[nearestFigure(figures, whole)]?.startLine, 3);
  assert.equal(threadsOnFigures(figures, [thread("c_0001", whole)]).get("c_0001"), nearestFigure(figures, whole));
  // Lines pushed down: it follows its figure, and still has no rect.
  const patches = reanchorFigures(["Intro", "", DOC].join("\n"), [thread("c_0001", whole)]);
  assert.deepEqual(patches, [{ id: "c_0001", anchor: { ...whole, startLine: 5, endLine: 5 } }]);
});
