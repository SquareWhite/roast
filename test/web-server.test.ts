// roast's server for rendered web pages: an HTML file's state says where the
// frame is; page anchors (anchor.dom) are checked, kept to web pages, and
// carry a picture only on a marked area; nothing that came through a frame proxy gets an answer.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { FRAME_PROXY_HEADER } from "../src/shared/api.ts";
import { createRoastServer } from "../src/server/server.ts";
import { newState, statePathFor } from "../src/store/state.ts";
import { makePng, pngDataUrl, request, tempDir, writeFile } from "./helpers.ts";

async function serve(t: TestContext, name: string, content: string, url = false): Promise<number> {
  const dir = tempDir(t);
  const file = writeFile(dir, name, content);
  const app = createRoastServer({
    absPath: file,
    displayPath: name,
    statePath: statePathFor(file),
    state: newState(file),
    uiDir: null,
    url: url ? true : undefined,
    frame: () => ({ origin: "http://127.0.0.1:41001", path: `/${name}` }),
  });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  return (app.server.address() as { port: number }).port;
}

const DOM = { quote: "lanterns lit at dusk", startLine: 0, endLine: 0, dom: { url: "/page.html", selector: "#out", context: { before: "Rendered by script:", after: "" } } };

test("an HTML file: kind html, its source, and where the frame is", async (t) => {
  const port = await serve(t, "page.html", "<p id=out>x</p>\n");
  const s = await request(port, "GET", "/api/state");
  assert.equal(s.body.kind, "html");
  assert.equal(s.body.language, "xml");
  assert.equal(s.body.text, "<p id=out>x</p>\n");
  assert.deepEqual(s.body.frame, { origin: "http://127.0.0.1:41001", path: "/page.html" });
});

test("page anchors: checked, kept as given, on HTML files and roast url only; line anchors still fine on HTML", async (t) => {
  const port = await serve(t, "page.html", "<p>x</p>\n");
  const ok = await request(port, "POST", "/api/threads", { body: { anchor: DOM, text: "When is dusk?" } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.thread.anchor, DOM);
  const area = { quote: "", startLine: 0, endLine: 0, dom: { url: "/page.html", selector: "#map" }, rect: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, hint: { v: "marks", marks: [] } };
  assert.equal((await request(port, "POST", "/api/threads", { body: { anchor: area, text: "Bigger." } })).status, 200);
  assert.equal((await request(port, "POST", "/api/threads", { body: { anchor: { quote: "<p>", startLine: 1, endLine: 1 }, text: "Source line." } })).status, 200);
  const cut = await request(port, "POST", "/api/threads", { body: { anchor: DOM, text: "", cut: true } });
  assert.equal(cut.status, 200, "a cut takes page text");
  assert.equal((await request(port, "POST", "/api/threads", { body: { anchor: area, text: "", cut: true } })).status, 400, "not a marked area");

  const bad = [
    { ...DOM, startLine: 1 },
    { ...DOM, dom: { url: "page.html", selector: "#out" } },
    { ...DOM, dom: { url: "/x\ny", selector: "#out" } },
    { ...DOM, dom: { url: "/", selector: 3 } },
    { ...DOM, dom: { url: "/", selector: "#out", context: { before: "x".repeat(201), after: "" } } },
    { ...DOM, page: 1 },
    { ...DOM, rect: { x: 0.9, y: 0, w: 0.5, h: 0.1 } },
  ];
  for (const anchor of bad) assert.equal((await request(port, "POST", "/api/threads", { body: { anchor, text: "x" } })).status, 400, JSON.stringify(anchor));
  const picture = pngDataUrl(makePng(4, 4, () => [200, 0, 0]));
  assert.equal((await request(port, "POST", "/api/threads", { body: { anchor: DOM, text: "x", picture } })).status, 400, "a picture goes with a marked area, not text");
});

test("a marked area on a page may come with a picture (the bridge's snapshot), saved like a PDF's; a moved mark brings a new one", async (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "page.html", "<div id=map>x</div>\n");
  const app = createRoastServer({ absPath: file, displayPath: "page.html", statePath: statePathFor(file), state: newState(file), uiDir: null, frame: () => ({ origin: "http://127.0.0.1:41001", path: "/page.html" }) });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  const port = (app.server.address() as { port: number }).port;
  const area = { quote: "x", startLine: 0, endLine: 0, dom: { url: "/page.html", selector: "#map" }, rect: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, hint: { v: "marks", marks: [] } };
  const made = await request(port, "POST", "/api/threads", { body: { anchor: area, text: "Bigger.", picture: pngDataUrl(makePng(4, 4, () => [200, 0, 0])) } });
  assert.equal(made.status, 200);
  const id = made.body.thread.id as string;
  assert.equal(made.body.thread.anchor.picture, `.roast/page.html.pictures/${id}.png`);
  assert.ok(fs.existsSync(path.join(dir, ".roast", "page.html.pictures", `${id}.png`)));
  const moved = { ...area, dom: { url: "/page.html", selector: "body" }, rect: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 } };
  const patched = await request(port, "PATCH", `/api/threads/${id}`, { body: { anchor: moved, picture: pngDataUrl(makePng(6, 6, () => [0, 0, 200])) } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.thread.anchor.dom.selector, "body");
  assert.equal(fs.readFileSync(path.join(dir, ".roast", "page.html.pictures", `${id}.png`)).readUInt32BE(16), 6, "the new picture");
});

test("roast url: a marked area's picture goes next to the review's state file, .roast/url/<host>-<port>.pictures/", async (t) => {
  const root = tempDir(t);
  const urlDir = path.join(root, ".roast", "url");
  fs.mkdirSync(urlDir, { recursive: true });
  const statePath = path.join(urlDir, "localhost-3000.json");
  const app = createRoastServer({ absPath: statePath, displayPath: "localhost:3000", statePath, state: newState("localhost:3000"), uiDir: null, url: true, frame: () => ({ origin: "http://127.0.0.1:41001", path: "/" }) });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  const port = (app.server.address() as { port: number }).port;
  const area = { quote: "x", startLine: 0, endLine: 0, dom: { url: "/", selector: "#map" }, rect: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, hint: { v: "marks", marks: [] } };
  const made = await request(port, "POST", "/api/threads", { body: { anchor: area, text: "Bigger.", picture: pngDataUrl(makePng(4, 4, () => [200, 0, 0])) } });
  assert.equal(made.status, 200);
  const id = made.body.thread.id as string;
  assert.equal(made.body.thread.anchor.picture, `localhost-3000.pictures/${id}.png`, "relative to the review's folder");
  assert.ok(fs.existsSync(path.join(urlDir, "localhost-3000.pictures", `${id}.png`)));
  assert.equal(fs.existsSync(path.join(urlDir, ".roast")), false, "no .roast inside .roast/url");
  // Its only draft goes: so does the picture.
  const messageId = made.body.thread.messages[0].id as string;
  assert.equal((await request(port, "DELETE", `/api/messages/${messageId}`)).status, 200);
  assert.equal(fs.existsSync(path.join(urlDir, "localhost-3000.pictures", `${id}.png`)), false);
});

test("page anchors elsewhere: refused on markdown; a roast url review takes nothing but page anchors", async (t) => {
  const md = await serve(t, "spec.md", "# x\n");
  assert.equal((await request(md, "POST", "/api/threads", { body: { anchor: DOM, text: "x" } })).status, 400);
  const app = await serve(t, "localhost-3000.json", "{}", true);
  const s = await request(app, "GET", "/api/state");
  assert.equal(s.body.kind, "url");
  assert.equal(s.body.text, "");
  assert.equal((await request(app, "GET", "/api/file")).status, 404);
  assert.equal((await request(app, "POST", "/api/threads", { body: { anchor: { quote: "x", startLine: 1, endLine: 1 }, text: "x" } })).status, 400);
  assert.equal((await request(app, "POST", "/api/threads", { body: { anchor: DOM, text: "x" } })).status, 200);
  assert.equal((await request(app, "POST", "/api/threads", { body: { anchor: null, text: "Whole app." } })).status, 200);
  // The tab re-attaches: lost, and a new element.
  const id = (await request(app, "POST", "/api/threads", { body: { anchor: DOM, text: "y" } })).body.thread.id;
  const moved = { ...DOM, dom: { ...DOM.dom, selector: "main > p" } };
  const patched = await request(app, "PATCH", `/api/threads/${id}`, { body: { anchor: moved, lost: false } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.thread.anchor.dom.selector, "main > p");
  assert.equal((await request(app, "PATCH", `/api/threads/${id}`, { body: { anchor: { quote: "x", startLine: 1, endLine: 1 } } })).status, 400);
});

test("a request that came through a frame proxy gets nothing", async (t) => {
  const port = await serve(t, "page.html", "<p>x</p>\n");
  assert.equal((await request(port, "GET", "/api/state", { headers: { [FRAME_PROXY_HEADER]: "1" } })).status, 403);
  assert.equal((await request(port, "GET", "/api/state")).status, 200);
});
