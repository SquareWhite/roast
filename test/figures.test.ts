// Figures in a markdown review (an image or a mermaid diagram, opened
// enlarged in the tab): the figure anchor's rules, the picture the server
// saves for it, and how the agent's output names it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { formatQuestion, formatRound } from "../src/output/format.ts";
import { createRoastServer } from "../src/server/server.ts";
import type { Message, ReviewState, Thread } from "../src/shared/types.ts";
import { ReviewError, updateThread, validateAnchor } from "../src/store/review.ts";
import { newState, statePathFor } from "../src/store/state.ts";
import { makePng, pngDataUrl, readJsonFile, request, tempDir, writeFile } from "./helpers.ts";

const RED = makePng(4, 3, () => [220, 20, 20]);
const RECT = { x: 0.1, y: 0.2, w: 0.3, h: 0.25 };
const IMAGE = { quote: "Kiln layout", startLine: 7, endLine: 7, figure: { kind: "image" as const, src: "diagrams/kiln.svg" }, rect: RECT };
const DIAGRAM = { quote: "", startLine: 12, endLine: 20, figure: { kind: "diagram" as const }, rect: RECT };

function status(fn: () => unknown): number {
  try {
    fn();
    return 200;
  } catch (err) {
    assert.ok(err instanceof ReviewError, String(err));
    return err.status;
  }
}

test("validateAnchor: a figure anchor has lines, a figure and a rect; picture never comes from the tab", () => {
  assert.deepEqual(validateAnchor({ ...IMAGE, picture: "../x.png", hint: { v: "marks", marks: [] } }), { ...IMAGE, hint: { v: "marks", marks: [] } });
  assert.deepEqual(validateAnchor(DIAGRAM), DIAGRAM);
  // extra keys in figure are dropped
  assert.deepEqual(validateAnchor({ ...IMAGE, figure: { kind: "image", src: "a.png", alt: "x" } }).figure, { kind: "image", src: "a.png" });
  const bad: unknown[] = [
    { ...IMAGE, figure: { kind: "video", src: "a.mp4" } },
    { ...IMAGE, figure: "image" },
    { ...IMAGE, figure: { kind: "image" } }, // an image names its src
    { ...IMAGE, figure: { kind: "image", src: "  " } },
    { ...IMAGE, figure: { kind: "image", src: "a\nb.png" } },
    { ...IMAGE, figure: { kind: "image", src: "x".repeat(2049) } },
    { ...DIAGRAM, figure: { kind: "diagram", src: "a.png" } }, // a diagram has none
    { ...IMAGE, rect: { x: 0.9, y: 0, w: 0.5, h: 0.5 } }, // past the figure's edge
    { ...IMAGE, startLine: 0, endLine: 0 }, // lines are 1-based
    { ...IMAGE, startLine: 9, endLine: 7 },
    { ...IMAGE, startLine: 0, endLine: 0, page: 1 }, // a page anchor has no figure
    { quote: "x", startLine: 3, endLine: 3, rect: RECT }, // a rect needs a page or a figure
  ];
  for (const a of bad) assert.equal(status(() => validateAnchor(a)), 400, JSON.stringify(a));
});

test("validateAnchor: a comment on the whole figure has no rect (and no picture)", () => {
  const { rect: _, ...whole } = IMAGE;
  assert.deepEqual(validateAnchor(whole), whole);
  const { rect: __, ...diagram } = DIAGRAM;
  assert.deepEqual(validateAnchor(diagram), diagram);
  assert.deepEqual(validateAnchor({ ...whole, picture: ".roast/x.png" }), whole);
});

test("POST /api/threads: a whole-figure comment needs no rect; a picture still needs one", async (t) => {
  const md = await serve(t, "notes.md", "# Notes\n");
  const { rect: _, ...whole } = IMAGE;
  const ok = await request(md.port, "POST", "/api/threads", { body: { anchor: whole, text: "The whole chart is too busy." } });
  assert.equal(ok.status, 200);
  const th = (ok.body as { thread: Thread }).thread as Thread & { anchor: NonNullable<Thread["anchor"]> };
  assert.deepEqual(th.anchor, whole);
  assert.equal((th.anchor as { picture?: string }).picture, undefined);
  assert.equal((await request(md.port, "POST", "/api/threads", { body: { anchor: whole, text: "x", picture: pngDataUrl(RED) } })).status, 400);
  // Re-attached across rounds: a PATCH with new lines keeps it whole.
  const moved = await request(md.port, "PATCH", `/api/threads/${th.id}`, { body: { anchor: { ...whole, startLine: 9, endLine: 9 } } });
  assert.equal(moved.status, 200);
  assert.deepEqual((moved.body as { thread: Thread }).thread.anchor, { ...whole, startLine: 9, endLine: 9 });
});

test("a re-attach moves a figure thread's lines and keeps its picture", () => {
  const s = newState("/tmp/example.invalid/notes.md");
  s.threads.push({ id: "c_1a2b", anchor: { ...IMAGE, picture: ".roast/notes.md.pictures/c_1a2b.png" }, state: "open", lost: false, messages: [] });
  const t = updateThread(s, "c_1a2b", { anchor: { ...IMAGE, startLine: 9, endLine: 9 } });
  assert.deepEqual(t.anchor, { ...IMAGE, startLine: 9, endLine: 9, picture: ".roast/notes.md.pictures/c_1a2b.png" });
});

async function serve(t: TestContext, name: string, content: string) {
  const dir = tempDir(t);
  const file = writeFile(dir, name, content);
  const statePath = statePathFor(file);
  const app = createRoastServer({ absPath: file, displayPath: name, statePath, state: newState(file), uiDir: null });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  return { dir, file, statePath, port: (app.server.address() as { port: number }).port };
}

test("POST /api/threads: a figure's marked area in markdown saves its picture like a PDF's", async (t) => {
  const { dir, port, statePath } = await serve(t, "notes.md", "# Notes\n\n![Kiln layout](diagrams/kiln.svg)\n");
  const res = await request(port, "POST", "/api/threads", { body: { anchor: IMAGE, text: "Label the vents.", picture: pngDataUrl(RED) } });
  assert.equal(res.status, 200);
  const th = res.body.thread;
  assert.equal(th.anchor.picture, `.roast/notes.md.pictures/${th.id}.png`);
  assert.deepEqual(th.anchor.figure, IMAGE.figure);
  assert.deepEqual(fs.readFileSync(path.join(dir, th.anchor.picture)), RED);
  assert.equal(readJsonFile(statePath).threads[0].anchor.picture, th.anchor.picture);

  // without a picture (the tab couldn't draw one) it's still a thread
  const bare = await request(port, "POST", "/api/threads", { body: { anchor: DIAGRAM, text: "Flip the arrows." } });
  assert.equal(bare.status, 200);
  assert.equal(bare.body.thread.anchor.picture, undefined);

  // moved marks on a draft: a new picture, same file
  const BLUE = makePng(5, 2, () => [20, 20, 220]);
  const moved = await request(port, "PATCH", `/api/threads/${th.id}`, { body: { anchor: { ...IMAGE, rect: { ...RECT, x: 0.5 } }, picture: pngDataUrl(BLUE) } });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.thread.anchor.rect.x, 0.5);
  assert.deepEqual(fs.readFileSync(path.join(dir, th.anchor.picture)), BLUE);

  // deleting its only draft takes the picture with it
  await request(port, "DELETE", `/api/messages/${th.messages[0].id}`);
  assert.equal(fs.existsSync(path.join(dir, th.anchor.picture)), false);
});

test("POST /api/threads: pictures in markdown only with a figure; figures only in markdown", async (t) => {
  const md = await serve(t, "notes.md", "# Notes\n");
  const post = (port: number, body: unknown) => request(port, "POST", "/api/threads", { body });
  assert.equal((await post(md.port, { anchor: { quote: "Notes", startLine: 1, endLine: 1 }, text: "x", picture: pngDataUrl(RED) })).status, 400);
  assert.equal((await post(md.port, { anchor: { ...IMAGE, figure: { kind: "chart" } }, text: "x", picture: pngDataUrl(RED) })).status, 400);
  assert.equal((await post(md.port, { anchor: IMAGE, text: "x", picture: "data:image/png;base64,aGVsbG8=" })).status, 400);
  assert.equal(fs.existsSync(md.statePath), false, "nothing was saved");

  const code = await serve(t, "kiln.ts", "export const kiln = 1;\n");
  assert.equal((await post(code.port, { anchor: IMAGE, text: "x", picture: pngDataUrl(RED) })).status, 400);
  assert.equal((await post(code.port, { anchor: IMAGE, text: "x" })).status, 400);
});

let n = 0;
function msg(author: "you" | "agent", text: string, round: number | undefined): Message {
  const m: Message = {
    id: `m_${(n++).toString(16).padStart(8, "0")}`,
    author,
    text,
    createdAt: "2026-01-01T00:00:00.000Z",
    status: round === undefined ? "draft" : "sent",
    mentionsAgent: author === "you" && /@agent/.test(text),
  };
  if (round !== undefined) m.round = round;
  return m;
}
const thread = (id: string, anchor: Thread["anchor"], messages: Message[], extra: Partial<Thread> = {}): Thread => ({ id, anchor, state: "open", lost: false, messages, ...extra });
const mdState = (threads: Thread[]): ReviewState => ({ version: 1, file: "system-overview.md", round: 2, finished: false, threads });
const MD_NEXT = (file: string) =>
  `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast ${file}\` again.`;

test("round output: figure threads say their lines, the figure and the picture; lost ones say what they were", () => {
  const s = mdState([
    thread("c_2c2c", { ...DIAGRAM, startLine: 50, endLine: 61, picture: ".roast/system-overview.md.pictures/c_2c2c.png" }, [msg("you", "Which way does data flow?", 1)]),
    thread("c_1a2b", { ...IMAGE, startLine: 42, endLine: 42, figure: { kind: "image", src: "diagrams/architecture.svg" }, picture: ".roast/system-overview.md.pictures/c_1a2b.png" }, [
      msg("you", "This box is mislabelled.", 1),
    ]),
    thread("c_0e0e", { quote: "Overview", startLine: 3, endLine: 3 }, [msg("you", "Shorter.", 1)]),
    thread("c_9d9d", { ...IMAGE, startLine: 80, endLine: 80, figure: { kind: "image", src: "old.png" } }, [msg("you", "x", 0)], { lost: true }),
  ]);
  assert.equal(
    formatRound(s, 1, "docs/system-overview.md"),
    `Review of docs/system-overview.md: round 1 submitted, 3 open threads

[c_0e0e] line 3: "Overview"
  you: Shorter.

[c_1a2b] line 42, image diagrams/architecture.svg, marked area (picture: docs/.roast/system-overview.md.pictures/c_1a2b.png)
  you: This box is mislabelled.

[c_2c2c] lines 50-61, diagram, marked area (picture: docs/.roast/system-overview.md.pictures/c_2c2c.png)
  you: Which way does data flow?

Lost: 1 open thread's passage is gone from the file. Reply to say where it went, or ask.
[c_9d9d] lost, was line 80, image old.png, marked area

${MD_NEXT("docs/system-overview.md")}`,
  );
});

test("round output: a comment on the whole figure says so, with no picture", () => {
  const { rect: _, ...image } = IMAGE;
  const { rect: __, ...diagram } = DIAGRAM;
  const s = mdState([
    thread("c_1a2b", { ...image, startLine: 42, endLine: 42, figure: { kind: "image", src: "./chart.png" } }, [msg("you", "Too busy overall.", 1)]),
    thread("c_2c2c", { ...diagram, startLine: 50, endLine: 61 }, [msg("you", "Split this in two.", 1)]),
    thread("c_9d9d", { ...image, startLine: 80, endLine: 80, figure: { kind: "image", src: "old.png" } }, [msg("you", "x", 0)], { lost: true }),
  ]);
  assert.equal(
    formatRound(s, 1, "docs/system-overview.md"),
    `Review of docs/system-overview.md: round 1 submitted, 2 open threads

[c_1a2b] line 42, image ./chart.png (whole image)
  you: Too busy overall.

[c_2c2c] lines 50-61, diagram (whole diagram)
  you: Split this in two.

Lost: 1 open thread's passage is gone from the file. Reply to say where it went, or ask.
[c_9d9d] lost, was line 80, image old.png (whole image)

${MD_NEXT("docs/system-overview.md")}`,
  );
});

test("question output: a figure thread's header", () => {
  const t = thread("c_1a2b", { ...DIAGRAM, picture: ".roast/system-overview.md.pictures/c_1a2b.png" }, [msg("you", "@agent is this the old flow?", 1)]);
  assert.equal(
    formatQuestion(t, "system-overview.md"),
    `Question on system-overview.md: answer now, don't edit the file

[c_1a2b] lines 12-20, diagram, marked area (picture: .roast/system-overview.md.pictures/c_1a2b.png)
  you: @agent is this the old flow?

Next: reply with \`roast reply c_1a2b "..."\`, then run \`roast system-overview.md\` to keep waiting.`,
  );
});
