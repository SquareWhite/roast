// `roast url` from the command line: only local http addresses; the review
// state at `.roast/url/<host>-<port>.json`, kept out of git; `roast reply`
// finds its threads.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { readState, saveState } from "../src/store/state.ts";
import { createThread } from "../src/store/review.ts";
import { runCliToEnd, tempDir } from "./helpers.ts";

test("roast url refuses anything but an http address on this machine", async (t) => {
  const dir = tempDir(t);
  for (const [arg, says] of [
    ["http://example.invalid:3000", /only opens apps on this machine \(localhost, 127\.0\.0\.1 or \[::1\]\), not example\.invalid/],
    ["http://192.0.2.10:8080", /only opens apps on this machine/],
    ["https://localhost:3000", /http:\/\/ addresses/],
    ["file:///etc/hosts", /http:\/\/ addresses/],
  ] as const) {
    const r = await runCliToEnd(t, ["url", arg], { cwd: dir });
    assert.equal(r.code, 1, arg);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, says, arg);
  }
  const none = await runCliToEnd(t, ["url"], { cwd: dir });
  assert.equal(none.code, 1);
  assert.match(none.stderr, /usage: roast url/);
  assert.equal(fs.existsSync(path.join(dir, ".roast")), false, "nothing written");
});

test("roast url: state per app under .roast/url/, a timeout says how to wait again, roast reply finds its threads", async (t) => {
  const dir = tempDir(t);
  // Nothing listens on port 9 here: the review still opens (the page would say the app is down).
  const r = await runCliToEnd(t, ["url", "localhost:9/settings", "--timeout", "1"], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, "Nothing new on localhost:9 yet: run `roast url http://localhost:9/settings` again to keep waiting.\n");
  assert.match(r.stderr, /nothing answers at localhost:9 yet/);
  assert.match(r.stderr, /waiting for your review of localhost:9 at http:\/\/localhost:\d+\//);
  const statePath = path.join(dir, ".roast", "url", "localhost-9.json");
  const state = readState(statePath)!;
  assert.deepEqual(state.url, { origin: "http://localhost:9", path: "/settings" });
  assert.equal(state.file, "localhost-9");
  assert.equal(fs.readFileSync(path.join(dir, ".roast", "url", ".gitignore"), "utf8"), "# roast url review state: keep it out of git\n*\n");

  const { thread } = createThread(state, { quote: "Save", startLine: 0, endLine: 0, dom: { url: "/settings", selector: "form > button" } }, "Say Save changes.");
  saveState(statePath, state);
  const reply = await runCliToEnd(t, ["reply", thread.id, "Renamed it.", "--resolve"], { cwd: dir });
  assert.equal(reply.code, 0, reply.stderr);
  assert.equal(reply.stdout, `Replied to ${thread.id} on localhost:9 and resolved it.\n`);
  assert.equal(readState(statePath)!.threads[0]!.state, "resolved");
});
