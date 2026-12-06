// Live reload, the server side: the file watcher (watch.ts), the reviewed
// file's content gate (live.ts), the working tree's watch (diff/live.ts) and
// the server's version.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ignoredInTree, watchTree } from "../src/diff/live.ts";
import { contentHash, watchReviewedFile } from "../src/server/live.ts";
import { createRoastServer } from "../src/server/server.ts";
import { fileSignature, watchFiles, type FolderWatcher } from "../src/server/watch.ts";
import type { DiffFile } from "../src/shared/api.ts";
import { newState, statePathFor } from "../src/store/state.ts";
import { request, tempDir, writeFile } from "./helpers.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A stand-in for fs.watch: folders and their listeners, fired by hand. */
function fakeWatch() {
  const listeners = new Map<string, () => void>();
  const closed: string[] = [];
  const errors = new Map<string, (err: unknown) => void>();
  return {
    listeners,
    closed,
    fire: (dir: string) => listeners.get(dir)?.(),
    fail: (dir: string) => errors.get(dir)?.(new Error("gone")),
    watchFolder: (dir: string, listener: () => void): FolderWatcher => {
      listeners.set(dir, listener);
      return {
        close: () => {
          closed.push(dir);
          listeners.delete(dir);
        },
        on: (_e: "error", fn: (err: unknown) => void) => errors.set(dir, fn),
      };
    },
  };
}

test("watchFiles: one call per burst, after it goes quiet, with the files that changed", async () => {
  const fake = fakeWatch();
  const sigs = new Map([["/d/a.md", "1"], ["/d/b.css", "1"], ["/e/c.js", "1"]]);
  const calls: string[][] = [];
  const w = watchFiles(["/d/a.md", "/d/b.css"], { onChange: (f) => calls.push(f.sort()), debounceMs: 30, pollMs: 0, watchFolder: fake.watchFolder, signature: (f) => sigs.get(f)! });
  w.add("/e/c.js");
  w.add("/d/a.md"); // already watched: nothing more
  assert.deepEqual(w.stats(), { folders: 2, files: 3 });

  // An event with nothing changed (a temp file of an atomic save came and went): no call.
  fake.fire("/d");
  await sleep(60);
  assert.deepEqual(calls, []);

  // A burst: three events, two files changed, one call.
  sigs.set("/d/a.md", "2");
  fake.fire("/d");
  await sleep(10);
  sigs.set("/d/b.css", "2");
  fake.fire("/d");
  fake.fire("/d");
  assert.deepEqual(calls, [], "still within the quiet time");
  await sleep(60);
  assert.deepEqual(calls, [["/d/a.md", "/d/b.css"]]);

  // Another folder's file.
  sigs.set("/e/c.js", "2");
  fake.fire("/e");
  await sleep(60);
  assert.deepEqual(calls, [["/d/a.md", "/d/b.css"], ["/e/c.js"]]);

  w.close();
  assert.deepEqual(fake.closed.sort(), ["/d", "/e"]);
  assert.deepEqual(w.stats(), { folders: 0, files: 3 });
  sigs.set("/d/a.md", "3");
  fake.fire("/d");
  await sleep(60);
  assert.equal(calls.length, 2, "nothing after close");
  w.close(); // twice is fine
});

test("watchFiles: the poll catches what the events missed, and watches a failed folder again", async () => {
  const fake = fakeWatch();
  const sigs = new Map([["/d/a.md", "1"]]);
  const calls: string[][] = [];
  const w = watchFiles(["/d/a.md"], { onChange: (f) => calls.push(f), debounceMs: 5, pollMs: 25, watchFolder: fake.watchFolder, signature: (f) => sigs.get(f)! });
  sigs.set("/d/a.md", "2"); // no event
  await sleep(80);
  assert.deepEqual(calls, [["/d/a.md"]]);
  fake.fail("/d");
  assert.equal(w.stats().folders, 0, "a failed watcher is dropped");
  await sleep(60);
  assert.equal(w.stats().folders, 1, "and the poll watches the folder again");
  w.close();
});

test("watchFiles on disk: an edit and an atomic save (write a temp file, rename it over) are both seen", async (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "doc.md", "one\n");
  const calls: string[][] = [];
  const w = watchFiles([file], { onChange: (f) => calls.push(f), debounceMs: 40, pollMs: 200 });
  t.after(() => w.close());
  await sleep(50);
  fs.writeFileSync(file, "two\n");
  await waitUntil(() => calls.length === 1);
  const tmp = path.join(dir, ".doc.md.tmp");
  fs.writeFileSync(tmp, "three\n");
  fs.renameSync(tmp, file);
  await waitUntil(() => calls.length === 2);
  assert.deepEqual(calls, [[file], [file]]);
  assert.equal(fs.readFileSync(file, "utf8"), "three\n");
  assert.notEqual(fileSignature(file), "missing");
  assert.equal(fileSignature(path.join(dir, "nope.md")), "missing");
});

async function waitUntil(fn: () => boolean, ms = 4000): Promise<void> {
  const until = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > until) throw new Error("timed out");
    await sleep(20);
  }
}

test("watchReviewedFile: the same bytes written again don't count; a served file's change does", async (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "page.html", "<p>one</p>\n");
  const css = writeFile(dir, "page.css", "p { color: red }\n");
  let changes = 0;
  const live = watchReviewedFile(file, () => changes++, { debounceMs: 30, pollMs: 100 });
  t.after(() => live.close());
  live.served(fs.realpathSync(file)); // the frame names the page itself: not watched twice
  live.served(css);
  await sleep(50);
  fs.writeFileSync(file, "<p>one</p>\n"); // same bytes, new mtime
  await sleep(300);
  assert.equal(changes, 0);
  fs.writeFileSync(file, "<p>two</p>\n");
  await waitUntil(() => changes === 1);
  fs.writeFileSync(css, "p { color: blue }\n");
  await waitUntil(() => changes === 2);
  assert.equal(contentHash(path.join(dir, "missing.html")), null);
});

test("ignoredInTree: node_modules, .roast and git's objects never matter; HEAD, the index and refs do", () => {
  for (const p of ["node_modules/x/index.js", "web/node_modules/a.js", ".roast/diff/x.json", "docs/.roast/a.json", ".git/objects/ab/cdef", ".git/logs/HEAD", ".git/index.lock"]) {
    assert.equal(ignoredInTree(p), true, p);
  }
  for (const p of ["src/a.ts", "README.md", ".git/HEAD", ".git/index", ".git/refs/heads/main", ".git/packed-refs", ".github/workflows/ci.yml"]) {
    assert.equal(ignoredInTree(p), false, p);
  }
});

test("watchTree: runs once at the start, then only when the signature moves, never two at a time", async () => {
  let sig = "a";
  let runs = 0;
  let inside = 0;
  let most = 0;
  const w = watchTree(
    "/nowhere",
    async () => {
      runs++;
      inside++;
      most = Math.max(most, inside);
      await sleep(40);
      inside--;
    },
    { noEvents: true, pollMs: 10, signature: async () => sig },
  );
  await sleep(120);
  assert.equal(runs, 1, "the first look");
  sig = "b";
  await sleep(120);
  assert.equal(runs, 2);
  await sleep(100);
  assert.equal(runs, 2, "no change, no run");
  assert.equal(most, 1);
  w.close();
  sig = "c";
  await sleep(60);
  assert.equal(runs, 2, "nothing after close");
});

test("the server's version: a content change bumps version and rev; nothing once the wait ended", async (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "spec.md", "# Spec\n");
  const app = createRoastServer({ absPath: file, displayPath: "spec.md", statePath: statePathFor(file), state: newState(file), uiDir: null });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  t.after(() => app.close());
  const port = (app.server.address() as { port: number }).port;
  let s = await request(port, "GET", "/api/state");
  assert.equal(s.body.version, "1");
  fs.writeFileSync(file, "# Spec, edited\n");
  app.contentChanged();
  s = await request(port, "GET", "/api/state");
  assert.deepEqual([s.body.version, s.body.rev, s.body.text], ["2", 2, "# Spec, edited\n"]);
  assert.equal((await request(port, "GET", "/api/health")).body.rev, 2);
  app.stopChanges();
  app.contentChanged();
  assert.equal((await request(port, "GET", "/api/state")).body.version, "2");
});

test("updateDiff: the tab gets the new files; threads re-attach; the state file is saved", async (t) => {
  const dir = tempDir(t);
  const statePath = path.join(dir, ".roast", "diff", "main~uncommitted.json");
  const one: DiffFile = { path: "a.ts", status: "modified", additions: 1, deletions: 1, patch: "diff --git a/a.ts b/a.ts\n", binary: false };
  const app = createRoastServer({
    absPath: statePath,
    displayPath: "main: uncommitted changes",
    statePath,
    state: newState("main~uncommitted"),
    uiDir: null,
    diff: { label: "main: uncommitted changes", files: [one], readSides: async () => ({ old: "x", new: "y" }) },
  });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  t.after(() => app.close());
  const port = (app.server.address() as { port: number }).port;
  const two: DiffFile = { ...one, path: "b.ts" };
  let reattached = 0;
  app.updateDiff({ label: "main: uncommitted changes", files: [one, two], readSides: async () => ({ old: null, new: "z" }) }, () => reattached++);
  const s = await request(port, "GET", "/api/state");
  assert.deepEqual(s.body.diff.files.map((f: DiffFile) => f.path), ["a.ts", "b.ts"]);
  assert.equal(s.body.version, "2");
  assert.equal(reattached, 1);
  assert.ok(fs.existsSync(statePath), "saved");
  assert.deepEqual((await request(port, "GET", "/api/diff/sides?path=b.ts")).body, { old: null, new: "z" });
});
