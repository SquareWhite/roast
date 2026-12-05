import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { ASSET_CSP, MAX_ASSET_BYTES, repoRootOf, resolveAsset } from "../src/server/asset.ts";
import { createRoastServer } from "../src/server/server.ts";
import { newState, statePathFor } from "../src/store/state.ts";
import { makePng, request, tempDir, writeFile } from "./helpers.ts";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>`;

/** <tmp>/repo (a git repo) with docs/plan.md, docs/pics/a.png, shot.png at the root, and an outside folder. */
function layout(t: TestContext) {
  const tmp = tempDir(t);
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const doc = writeFile(path.join(repo, "docs"), "plan.md", "# Plan\n");
  fs.mkdirSync(path.join(repo, "docs", "pics"), { recursive: true });
  fs.writeFileSync(path.join(repo, "docs", "pics", "a.png"), makePng(4, 4, () => [200, 10, 10]));
  fs.writeFileSync(path.join(repo, "docs", "pics", "my chart.svg"), SVG);
  fs.writeFileSync(path.join(repo, "shot.png"), makePng(4, 4, () => [10, 200, 10]));
  fs.writeFileSync(path.join(repo, "docs", "notes.txt"), "not an image");
  const outside = path.join(tmp, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.png"), makePng(4, 4, () => [0, 0, 0]));
  return { tmp, repo, doc, outside };
}

test("resolves images in the doc's folder and its repo", (t) => {
  const { repo, doc } = layout(t);
  assert.equal(repoRootOf(path.join(repo, "docs")), repo);
  assert.equal(resolveAsset(doc, "pics/a.png")?.file, path.join(repo, "docs", "pics", "a.png"));
  assert.equal(resolveAsset(doc, "./pics/a.png")?.contentType, "image/png");
  assert.equal(resolveAsset(doc, "../shot.png")?.file, path.join(repo, "shot.png"));
  assert.equal(resolveAsset(doc, "pics/my chart.svg")?.contentType, "image/svg+xml");
  assert.equal(resolveAsset(doc, "pics/my%20chart.svg")?.contentType, "image/svg+xml", "percent-encoded");
  assert.equal(resolveAsset(doc, "pics/a.png?raw=true#x")?.contentType, "image/png", "query and fragment dropped");
  assert.equal(resolveAsset(doc, path.join(repo, "shot.png"))?.contentType, "image/png", "absolute, inside the repo");
});

test("refuses traversal, other types, remote URLs and missing files", (t) => {
  const { doc, outside } = layout(t);
  assert.equal(resolveAsset(doc, "../../outside/secret.png"), null);
  assert.equal(resolveAsset(doc, path.join(outside, "secret.png")), null);
  assert.equal(resolveAsset(doc, "notes.txt"), null);
  assert.equal(resolveAsset(doc, "plan.md"), null);
  assert.equal(resolveAsset(doc, "pics"), null);
  assert.equal(resolveAsset(doc, "pics/missing.png"), null);
  assert.equal(resolveAsset(doc, "https://example.invalid/a.png"), null);
  assert.equal(resolveAsset(doc, "//example.invalid/a.png"), null);
  assert.equal(resolveAsset(doc, "file:///etc/a.png"), null);
  assert.equal(resolveAsset(doc, "data:image/png;base64,AAAA"), null);
  assert.equal(resolveAsset(doc, "pics/a.png\0.png"), null);
  assert.equal(resolveAsset(doc, ""), null);
});

test("without a repo, only the doc's own folder", (t) => {
  const tmp = tempDir(t);
  const doc = writeFile(path.join(tmp, "notes"), "n.md", "x");
  fs.writeFileSync(path.join(tmp, "up.png"), makePng(2, 2, () => [1, 2, 3]));
  fs.writeFileSync(path.join(tmp, "notes", "here.png"), makePng(2, 2, () => [1, 2, 3]));
  if (repoRootOf(tmp) !== null) return t.skip("the temp folder sits inside a git repo");
  assert.ok(resolveAsset(doc, "here.png"));
  assert.equal(resolveAsset(doc, "../up.png"), null);
});

test("follows no symlink out of the allowed folders", (t) => {
  const { repo, doc, outside } = layout(t);
  const pics = path.join(repo, "docs", "pics");
  fs.symlinkSync(path.join(outside, "secret.png"), path.join(pics, "escape.png"));
  fs.symlinkSync(outside, path.join(pics, "out"));
  fs.symlinkSync(path.join(repo, "docs", "notes.txt"), path.join(pics, "text.png"));
  fs.symlinkSync(path.join(pics, "a.png"), path.join(pics, "alias.png"));
  assert.equal(resolveAsset(doc, "pics/escape.png"), null, "file link out");
  assert.equal(resolveAsset(doc, "pics/out/secret.png"), null, "folder link out");
  assert.equal(resolveAsset(doc, "pics/text.png"), null, "link to a non-image");
  assert.equal(resolveAsset(doc, "pics/alias.png")?.file, path.join(pics, "a.png"), "a link that stays inside is fine");
});

test("refuses files over 20 MB", (t) => {
  const { repo, doc } = layout(t);
  const big = path.join(repo, "docs", "big.png");
  fs.writeFileSync(big, "");
  fs.truncateSync(big, MAX_ASSET_BYTES + 1);
  assert.equal(resolveAsset(doc, "big.png"), null);
  fs.truncateSync(big, MAX_ASSET_BYTES);
  assert.ok(resolveAsset(doc, "big.png"));
});

async function serve(t: TestContext, absPath: string) {
  const app = createRoastServer({ absPath, displayPath: path.basename(absPath), statePath: statePathFor(absPath), state: newState(absPath), uiDir: null });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  return (app.server.address() as { port: number }).port;
}

test("GET /api/asset serves images with a script-blocking policy", async (t) => {
  const { doc } = layout(t);
  const port = await serve(t, doc);
  const png = await request(port, "GET", `/api/asset?src=${encodeURIComponent("pics/a.png")}`);
  assert.equal(png.status, 200);
  assert.equal(png.headers["content-type"], "image/png");
  assert.equal(png.headers["x-content-type-options"], "nosniff");
  const svg = await request(port, "GET", `/api/asset?src=${encodeURIComponent("pics/my chart.svg")}`);
  assert.equal(svg.status, 200);
  assert.equal(svg.headers["content-type"], "image/svg+xml");
  assert.equal(svg.headers["content-security-policy"], ASSET_CSP);
  assert.match(String(svg.headers["content-security-policy"]), /sandbox/);
  assert.equal(svg.body, SVG);
  for (const bad of ["../../outside/secret.png", "notes.txt", "https://example.invalid/a.png"]) {
    assert.equal((await request(port, "GET", `/api/asset?src=${encodeURIComponent(bad)}`)).status, 404, bad);
  }
  assert.equal((await request(port, "GET", "/api/asset")).status, 404, "no src");
  assert.equal((await request(port, "GET", "/api/asset?src=pics/a.png", { headers: { host: "evil.example.invalid" } })).status, 403);
});

test("GET /api/asset is for markdown reviews only", async (t) => {
  const { repo } = layout(t);
  const code = writeFile(path.join(repo, "docs"), "tool.ts", "export {};\n");
  const port = await serve(t, code);
  assert.equal((await request(port, "GET", "/api/asset?src=pics/a.png")).status, 404);
});
