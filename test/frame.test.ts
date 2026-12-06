// The frame server's file mode: an HTML file's folder (or repository) on a
// port of its own, the bridge in every page, nothing outside the root, no
// roast API, and only for a Host that names it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { FRAME_BRIDGE_PATH } from "../src/shared/api.ts";
import { repoRootOf } from "../src/server/asset.ts";
import { BRIDGE_TAG, createFrameServer, frameRootFor, injectBridge, listenFrame, resolveFramePath, type FrameServer } from "../src/server/frame.ts";
import { request, tempDir, writeFile } from "./helpers.ts";

const PARENTS = ["http://127.0.0.1:41000", "http://localhost:41000"];

async function serve(t: TestContext, root: string): Promise<{ frame: FrameServer; port: number }> {
  const frame = createFrameServer({ parents: () => PARENTS, bridgeJs: () => "/* bridge */", root });
  const port = await listenFrame(frame, path.join(root, "page.html"), "0");
  t.after(() => frame.close());
  return { frame, port };
}

test("serves the page with the bridge in its head, framed only by roast's tab", async (t) => {
  const dir = tempDir(t);
  writeFile(dir, "page.html", "<!doctype html><html><head><title>T</title></head><body><p>Hi</p></body></html>");
  writeFile(dir, "app.js", "console.log(1)");
  const { port } = await serve(t, dir);
  const page = await request(port, "GET", "/page.html");
  assert.equal(page.status, 200);
  assert.match(String(page.headers["content-type"]), /^text\/html/);
  assert.equal(page.body, `<!doctype html><html><head>${BRIDGE_TAG}<title>T</title></head><body><p>Hi</p></body></html>`);
  assert.equal(page.headers["content-security-policy"], `frame-ancestors ${PARENTS.join(" ")}`);
  const js = await request(port, "GET", "/app.js");
  assert.equal(js.status, 200);
  assert.equal(js.body, "console.log(1)");
  assert.match(String(js.headers["content-type"]), /^text\/javascript/);
  assert.equal(js.headers["content-security-policy"], undefined, "only pages carry the frame policy");
});

test("the bridge: under /__roast__/, with roast's origins; nothing else lives there", async (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, "__roast__"));
  writeFile(dir, "__roast__/x.js", "nope");
  const { port } = await serve(t, dir);
  const bridge = await request(port, "GET", FRAME_BRIDGE_PATH);
  assert.equal(bridge.status, 200);
  assert.match(String(bridge.headers["content-type"]), /^text\/javascript/);
  assert.equal(bridge.body, `window.__roastBridge = ${JSON.stringify({ parents: PARENTS })};\n/* bridge */`);
  assert.equal((await request(port, "GET", "/__roast__/x.js")).status, 404, "a file under the reserved path is never served");
});

test("nothing outside the root: .., encoded .., backslashes, a symlink out, dot-folders", async (t) => {
  const outside = tempDir(t);
  writeFile(outside, "secret.txt", "secret");
  const dir = tempDir(t);
  writeFile(dir, "page.html", "<p>x</p>");
  writeFile(dir, ".env", "TOKEN=x");
  writeFile(dir, ".git/config", "[core]");
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "link.txt"));
  const { port } = await serve(t, dir);
  const rel = path.relative(dir, path.join(outside, "secret.txt")).split(path.sep).join("/");
  for (const p of [`/../${rel}`, `/${rel.replace(/\.\./g, "%2e%2e")}`, `/..%2f${rel}`, "/..%5csecret.txt", "/link.txt", "/.env", "/.git/config", "/%2eenv", "/page.html%00.txt"]) {
    const res = await request(port, "GET", p);
    assert.equal(res.status, 404, p);
    assert.doesNotMatch(String(res.body), /secret|TOKEN|core/, p);
  }
});

test("a folder serves its index.html; no file is 404", async (t) => {
  const dir = tempDir(t);
  writeFile(dir, "docs/index.html", "<html><head></head><body>index</body></html>");
  const { port } = await serve(t, dir);
  const res = await request(port, "GET", "/docs/");
  assert.equal(res.status, 200);
  assert.match(res.body, /index/);
  assert.equal((await request(port, "GET", "/nope.html")).status, 404);
});

test("only a Host that names it; GET and HEAD only; no roast API", async (t) => {
  const dir = tempDir(t);
  writeFile(dir, "page.html", "<p>x</p>");
  const { port } = await serve(t, dir);
  assert.equal((await request(port, "GET", "/page.html", { headers: { host: "evil.example.invalid" } })).status, 403);
  assert.equal((await request(port, "GET", "/page.html", { headers: { host: `evil.example.invalid:${port}` } })).status, 403, "DNS rebinding");
  assert.equal((await request(port, "GET", "/page.html", { headers: { host: `127.0.0.1:${port + 1}` } })).status, 403);
  assert.equal((await request(port, "GET", "/page.html", { headers: { host: `localhost:${port}` } })).status, 200);
  assert.equal((await request(port, "POST", "/page.html", { body: "x" })).status, 405);
  assert.equal((await request(port, "GET", "/api/state")).status, 404);
  assert.equal((await request(port, "GET", "/api/health")).status, 404);
});

test("frameRootFor: the repository's root when the file is in one, else its folder", (t) => {
  const plain = tempDir(t);
  const page = writeFile(plain, "site/page one.html", "<p>x</p>");
  assert.deepEqual(frameRootFor(page, repoRootOf), { root: path.join(plain, "site"), path: "/page%20one.html" });
  const repo = tempDir(t);
  fs.mkdirSync(path.join(repo, ".git"));
  const deep = writeFile(repo, "docs/site/page.html", "<p>x</p>");
  assert.deepEqual(frameRootFor(deep, repoRootOf), { root: repo, path: "/docs/site/page.html" });
  assert.equal(resolveFramePath(repo, "/docs/site/page.html"), deep);
});

test("injectBridge: after <head …>, else before </head>, else at the end; not inside a comment", () => {
  const inj = (s: string) => injectBridge(Buffer.from(s)).toString();
  assert.equal(inj(`<html><head lang="en"><title>x</title></head></html>`), `<html><head lang="en">${BRIDGE_TAG}<title>x</title></head></html>`);
  assert.equal(inj(`<!-- <head> --><html><head><title>x</title>`), `<!-- <head> --><html><head>${BRIDGE_TAG}<title>x</title>`);
  assert.equal(inj(`<header>x</header><p>no head</p>`), `<header>x</header><p>no head</p>${BRIDGE_TAG}`);
  assert.equal(inj(`<title>x</title></head><body>`), `<title>x</title>${BRIDGE_TAG}</head><body>`);
});
