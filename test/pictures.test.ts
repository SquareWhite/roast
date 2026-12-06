// PDF and image reviews on the server side: page anchors, pictures of marked
// areas, and GET /api/file.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createRoastServer } from "../src/server/server.ts";
import { decodePicture, isPng, MAX_PICTURE_BYTES, pictureHomeForFile, pictureHomeForState, pictureRelPath, removePicture, savePicture } from "../src/store/picture.ts";
import { checkPictureMove, createThread, ReviewError, updateThread, validateAnchor } from "../src/store/review.ts";
import { newState, statePathFor } from "../src/store/state.ts";
import { makePng, pngDataUrl, readJsonFile, request, tempDir, writeFile } from "./helpers.ts";

const RED = makePng(4, 3, () => [220, 20, 20]);
const REGION = { quote: "", startLine: 0, endLine: 0, page: 2, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.25 } };

test("isPng: a whole PNG passes; a cut, tampered or foreign one doesn't", () => {
  assert.equal(isPng(RED), true);
  assert.equal(isPng(RED.subarray(0, RED.length - 4)), false, "cut short");
  const tampered = Buffer.from(RED);
  tampered[tampered.length - 20]! ^= 0xff; // inside IDAT: its CRC no longer matches
  assert.equal(isPng(tampered), false);
  assert.equal(isPng(Buffer.from("GIF89a not a png at all, just some bytes padding it out")), false);
  assert.equal(isPng(Buffer.concat([RED, Buffer.from([0])])), false, "bytes after IEND");
});

test("decodePicture: takes a PNG data URL, refuses anything else", () => {
  assert.deepEqual(decodePicture(pngDataUrl(RED)), RED);
  const status = (v: unknown) => {
    try {
      decodePicture(v);
      return 200;
    } catch (err) {
      assert.ok(err instanceof ReviewError);
      return err.status;
    }
  };
  assert.equal(status(42), 400);
  assert.equal(status(`data:image/jpeg;base64,${RED.toString("base64")}`), 400);
  assert.equal(status("data:image/png;base64,not*base64"), 400);
  assert.equal(status(`data:image/png;base64,${Buffer.from("hello, world").toString("base64")}`), 400);
  assert.equal(status(`data:image/png;base64,${Buffer.alloc(MAX_PICTURE_BYTES + 3).toString("base64")}`), 413);
});

test("savePicture writes .roast/<basename>.pictures/<id>.png next to the file", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "report.pdf");
  assert.equal(pictureRelPath(file, "c_1a2b"), ".roast/report.pdf.pictures/c_1a2b.png");
  const rel = savePicture(file, "c_1a2b", RED);
  assert.equal(rel, ".roast/report.pdf.pictures/c_1a2b.png");
  assert.deepEqual(fs.readFileSync(path.join(dir, rel)), RED);
});

test("a review with no file of its own (roast url, roast diff) keeps pictures next to its state file: <name>.pictures/, no nested .roast", (t) => {
  const root = tempDir(t);
  for (const [kind, name] of [["url", "localhost-3000"], ["diff", "feature-login"]] as const) {
    const statePath = path.join(root, ".roast", kind, `${name}.json`);
    const home = pictureHomeForState(statePath);
    assert.deepEqual(home, { base: path.join(root, ".roast", kind), dir: `${name}.pictures` });
    const rel = savePicture(home, "c_1a2b", RED);
    assert.equal(rel, `${name}.pictures/c_1a2b.png`);
    const abs = path.join(root, ".roast", kind, `${name}.pictures`, "c_1a2b.png");
    assert.deepEqual(fs.readFileSync(abs), RED);
    removePicture(home, "../../elsewhere.png"); // not one of its pictures: left alone (and nothing thrown)
    removePicture(home, rel);
    assert.equal(fs.existsSync(abs), false);
  }
  assert.deepEqual(pictureHomeForFile(path.join(root, "report.pdf")), { base: root, dir: ".roast/report.pdf.pictures" }, "a file's review: as before");
});

test("validateAnchor: page anchors need a page, lines 0 and a rect inside the page; picture never comes from the tab", () => {
  assert.deepEqual(validateAnchor({ quote: "Total", startLine: 0, endLine: 0, page: 3 }), { quote: "Total", startLine: 0, endLine: 0, page: 3 });
  assert.deepEqual(validateAnchor({ ...REGION, picture: "../../etc/x.png", hint: { v: "marks" } }), { ...REGION, hint: { v: "marks" } });
  const bad = [
    { quote: "x", startLine: 0, endLine: 0 }, // no page: lines must be 1-based
    { quote: "x", startLine: 0, endLine: 0, page: 0 },
    { quote: "x", startLine: 0, endLine: 0, page: 1.5 },
    { quote: "x", startLine: 3, endLine: 3, page: 1 },
    { ...REGION, rect: { x: 0.8, y: 0, w: 0.3, h: 0.1 } }, // past the right edge
    { ...REGION, rect: { x: 0, y: 0, w: 0, h: 0.1 } },
    { ...REGION, rect: { x: -0.1, y: 0, w: 0.2, h: 0.1 } },
    { ...REGION, rect: "everywhere" },
    { quote: "x", startLine: 2, endLine: 2, rect: REGION.rect }, // a rect needs a page
  ];
  for (const a of bad) assert.throws(() => validateAnchor(a), ReviewError, JSON.stringify(a));
});

test("a re-anchor keeps the thread's picture", () => {
  const s = newState("/tmp/example.invalid/report.pdf");
  const { thread } = createThread(s, REGION, "Too dark");
  thread.anchor!.picture = ".roast/report.pdf.pictures/x.png";
  updateThread(s, thread.id, { anchor: { ...REGION, page: 3 } });
  assert.equal(thread.anchor!.page, 3);
  assert.equal(thread.anchor!.picture, ".roast/report.pdf.pictures/x.png");
});

async function serve(t: TestContext, name: string, content: string | Buffer) {
  const dir = tempDir(t);
  const file = writeFile(dir, name, "");
  fs.writeFileSync(file, content);
  const statePath = statePathFor(file);
  const app = createRoastServer({ absPath: file, displayPath: name, statePath, state: newState(file), uiDir: null });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  return { dir, file, statePath, port: (app.server.address() as { port: number }).port };
}

test("GET /api/file: the reviewed file's bytes and type; the Host check holds", async (t) => {
  const pdf = Buffer.from("%PDF-1.4\n% a fictional stand-in\n");
  const { port } = await serve(t, "report.pdf", pdf);
  const res = await request(port, "GET", "/api/file");
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "application/pdf");
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.body, pdf.toString());
  assert.equal((await request(port, "GET", "/api/file", { headers: { host: "evil.example.invalid" } })).status, 403);
  const state = await request(port, "GET", "/api/state");
  assert.equal(state.body.kind, "pdf");
  assert.equal(state.body.text, "");

  const img = await serve(t, "chart.png", RED);
  const got = await request(img.port, "GET", "/api/file");
  assert.equal(got.headers["content-type"], "image/png");
  assert.equal(Number(got.headers["content-length"]), RED.length);
});

test("POST /api/threads with a picture saves it and points anchor.picture at it", async (t) => {
  const { dir, port, statePath } = await serve(t, "report.pdf", "%PDF-1.4\n");
  const res = await request(port, "POST", "/api/threads", { body: { anchor: REGION, text: "Is this to scale?", picture: pngDataUrl(RED) } });
  assert.equal(res.status, 200);
  const th = res.body.thread;
  assert.equal(th.anchor.picture, `.roast/report.pdf.pictures/${th.id}.png`);
  assert.deepEqual(th.anchor.rect, REGION.rect);
  assert.deepEqual(fs.readFileSync(path.join(dir, th.anchor.picture)), RED);
  assert.equal(readJsonFile(statePath).threads[0].anchor.picture, th.anchor.picture);

  // a text comment on a page needs no picture
  const text = await request(port, "POST", "/api/threads", { body: { anchor: { quote: "Total", startLine: 0, endLine: 0, page: 1 }, text: "Round it." } });
  assert.equal(text.status, 200);
  assert.equal(text.body.thread.anchor.picture, undefined);

  // deleting the region's only draft deletes the thread and its picture
  const del = await request(port, "DELETE", `/api/messages/${th.messages[0].id}`);
  assert.equal(del.status, 200);
  assert.equal(del.body.thread, null);
  assert.equal(fs.existsSync(path.join(dir, th.anchor.picture)), false);
});

test("POST /api/threads refuses a bad picture, one without a region, and one on a text review", async (t) => {
  const { port, statePath } = await serve(t, "report.pdf", "%PDF-1.4\n");
  const post = (body: unknown) => request(port, "POST", "/api/threads", { body });
  assert.equal((await post({ anchor: REGION, text: "x", picture: "data:image/png;base64,aGVsbG8=" })).status, 400);
  assert.equal((await post({ anchor: { quote: "Total", startLine: 0, endLine: 0, page: 1 }, text: "x", picture: pngDataUrl(RED) })).status, 400);
  assert.equal((await post({ anchor: null, text: "x", picture: pngDataUrl(RED) })).status, 400);
  const big = pngDataUrl(Buffer.alloc(MAX_PICTURE_BYTES + 1024));
  assert.equal((await post({ anchor: REGION, text: "x", picture: big })).status, 413);
  assert.equal(fs.existsSync(statePath), false, "nothing was saved");

  const md = await serve(t, "spec.md", "# Spec\n");
  const refused = await request(md.port, "POST", "/api/threads", {
    body: { anchor: { quote: "Spec", startLine: 1, endLine: 1 }, text: "x", picture: pngDataUrl(RED) },
  });
  assert.equal(refused.status, 400);
});

const BLUE = makePng(5, 2, () => [20, 20, 220]);
const MOVED = { ...REGION, rect: { x: 0.4, y: 0.5, w: 0.3, h: 0.25 } };

test("PATCH /api/threads/:id with a picture: a draft region comment's moved marks replace its rect and picture", async (t) => {
  const { dir, port, statePath } = await serve(t, "report.pdf", "%PDF-1.4\n");
  const th = (await request(port, "POST", "/api/threads", { body: { anchor: REGION, text: "Is this to scale?", picture: pngDataUrl(RED) } })).body.thread;
  const res = await request(port, "PATCH", `/api/threads/${th.id}`, { body: { anchor: MOVED, picture: pngDataUrl(BLUE) } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.thread.anchor.rect, MOVED.rect);
  assert.equal(res.body.thread.anchor.picture, th.anchor.picture);
  assert.deepEqual(fs.readFileSync(path.join(dir, th.anchor.picture)), BLUE);
  assert.deepEqual(readJsonFile(statePath).threads[0].anchor.rect, MOVED.rect);

  // a bad picture, or one without a rect, changes nothing
  assert.equal((await request(port, "PATCH", `/api/threads/${th.id}`, { body: { anchor: MOVED, picture: "data:image/png;base64,aGVsbG8=" } })).status, 400);
  const { rect: _, ...noRect } = MOVED;
  assert.equal((await request(port, "PATCH", `/api/threads/${th.id}`, { body: { anchor: noRect, picture: pngDataUrl(RED) } })).status, 400);
  assert.deepEqual(fs.readFileSync(path.join(dir, th.anchor.picture)), BLUE);
  assert.deepEqual(readJsonFile(statePath).threads[0].anchor.rect, MOVED.rect);
  // a text comment on a page has no marks to move
  const text = (await request(port, "POST", "/api/threads", { body: { anchor: { quote: "Total", startLine: 0, endLine: 0, page: 1 }, text: "Round it." } })).body.thread;
  assert.equal((await request(port, "PATCH", `/api/threads/${text.id}`, { body: { anchor: MOVED, picture: pngDataUrl(RED) } })).status, 409);
});

test("checkPictureMove: what the agent has seen stays put", () => {
  const state = newState("/tmp/example.invalid/report.pdf");
  const asked = createThread(state, REGION, "@agent is this to scale?").thread;
  assert.throws(() => checkPictureMove(state, asked.id, MOVED), (e: unknown) => e instanceof ReviewError && e.status === 409);
  const draft = createThread(state, REGION, "Is this to scale?").thread;
  assert.doesNotThrow(() => checkPictureMove(state, draft.id, MOVED));
});
