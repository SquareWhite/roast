// End to end: spawns `node src/cli/main.ts` in a temp folder with ROAST_PORT=0
// and ROAST_NO_BROWSER=1, drives it over HTTP like the tab would.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { STATE_VERSION, type ReviewState } from "../src/shared/types.ts";
import { saveState, statePathFor } from "../src/store/state.ts";
import { readJsonFile, request, runCli, runCliToEnd, tempDir, writeFile } from "./helpers.ts";

const SPEC = "# Spec\n\nrevenue grew 40% year on year\n\n## Rollout\n";

test("bad arguments: missing file, not markdown, no args", async (t) => {
  const dir = tempDir(t);
  writeFile(dir, "notes.docx", "x");
  const missing = await runCliToEnd(t, ["nope.md"], { cwd: dir });
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /^roast: nope\.md doesn't exist\n$/);
  const txt = await runCliToEnd(t, ["notes.docx"], { cwd: dir });
  assert.equal(txt.code, 1);
  assert.match(txt.stderr, /can.t review notes\.docx/);
  const none = await runCliToEnd(t, [], { cwd: dir });
  assert.notEqual(none.code, 0);
  assert.match(none.stderr, /Usage/);
});

test("Submit: drafts go out, the round closes, stdout carries only the round output", async (t) => {
  const dir = tempDir(t);
  writeFile(dir, "docs/spec.md", SPEC);
  const run = runCli(t, ["docs/spec.md"], { cwd: dir });
  const port = await run.port;
  const created = await request(port, "POST", "/api/threads", {
    body: { anchor: { quote: "revenue grew 40% year on year", startLine: 3, endLine: 3 }, text: "Check this number." },
  });
  const id = created.body.thread.id;
  assert.equal((await request(port, "POST", "/api/submit")).body.outcome, "submitted");
  const out = await run.done;
  assert.equal(out.code, 0);
  assert.equal(
    out.stdout,
    `Review of docs/spec.md: round 1 submitted, 1 open thread

[${id}] line 3: "revenue grew 40% year on year"
  you: Check this number.

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast docs/spec.md\` again.
`,
  );
  assert.match(out.stderr, /waiting for your review of docs\/spec\.md at http:\/\/127\.0\.0\.1:\d+\//);
  const saved = readJsonFile(statePathFor(path.join(dir, "docs/spec.md")));
  assert.equal(saved.round, 2);
});

test("@agent ends the wait with the question output", async (t) => {
  const dir = tempDir(t);
  writeFile(dir, "spec.md", SPEC);
  const run = runCli(t, ["spec.md"], { cwd: dir });
  const port = await run.port;
  const created = await request(port, "POST", "/api/threads", {
    body: { anchor: { quote: "## Rollout", startLine: 5, endLine: 5 }, text: "@agent why roll out at all?" },
  });
  assert.equal(created.status, 200);
  const id = created.body.thread.id;
  const out = await run.done;
  assert.equal(out.code, 0);
  assert.equal(
    out.stdout,
    `Question on spec.md: answer now, don't edit the file

[${id}] line 5: "## Rollout"
  you: @agent why roll out at all?

Next: reply with \`roast reply ${id} "..."\`, then run \`roast spec.md\` to keep waiting.
`,
  );
});

test("--timeout 1 ends with the timeout line", async (t) => {
  const dir = tempDir(t);
  writeFile(dir, "spec.md", SPEC);
  const out = await runCliToEnd(t, ["spec.md", "--timeout", "1"], { cwd: dir });
  assert.equal(out.code, 0);
  assert.equal(out.stdout, "Nothing new on spec.md yet: run `roast spec.md` again to keep waiting.\n");
});

test("ROAST_TIMEOUT works too, and SIGTERM prints the timeout line", async (t) => {
  const dir = tempDir(t);
  writeFile(dir, "spec.md", SPEC);
  const viaEnv = await runCliToEnd(t, ["spec.md"], { cwd: dir, env: { ROAST_TIMEOUT: "0.5" } });
  assert.equal(viaEnv.code, 0);
  assert.match(viaEnv.stdout, /^Nothing new on spec\.md yet/);

  const run = runCli(t, ["spec.md"], { cwd: dir });
  await run.port;
  run.child.kill("SIGTERM");
  const out = await run.done;
  assert.equal(out.code, 0);
  assert.equal(out.stdout, "Nothing new on spec.md yet: run `roast spec.md` again to keep waiting.\n");
});

test("finished: Submit with every thread resolved; the next roast reopens", async (t) => {
  const dir = tempDir(t);
  const file = writeFile(dir, "spec.md", SPEC);
  const run = runCli(t, ["spec.md"], { cwd: dir });
  const port = await run.port;
  assert.equal((await request(port, "POST", "/api/submit")).body.outcome, "finished");
  const out = await run.done;
  assert.equal(out.code, 0);
  assert.equal(out.stdout, "The review of spec.md is finished: every thread is resolved. Carry on with your task.\n");
  assert.equal(readJsonFile(statePathFor(file)).finished, true);

  const again = runCli(t, ["spec.md"], { cwd: dir });
  const port2 = await again.port;
  const state = await request(port2, "GET", "/api/state");
  assert.equal(state.body.state.finished, false);
  assert.equal(readJsonFile(statePathFor(file)).finished, false);
  again.child.kill("SIGTERM");
  await again.done;
});

test("a second roast for the same file exits 2", async (t) => {
  const dir = tempDir(t);
  writeFile(dir, "spec.md", SPEC);
  const first = runCli(t, ["spec.md"], { cwd: dir });
  const port = await first.port;
  const second = await runCliToEnd(t, ["spec.md"], { cwd: dir, env: { ROAST_PORT: String(port) } });
  assert.equal(second.code, 2);
  assert.equal(second.stdout, "");
  assert.match(second.stderr, /already waiting/);
  first.child.kill("SIGTERM");
  assert.equal((await first.done).code, 0);
});

function seedState(dir: string, name: string, threadId: string): string {
  const file = writeFile(dir, name, SPEC);
  const state: ReviewState = {
    version: STATE_VERSION,
    file: path.basename(file),
    round: 2,
    finished: false,
    threads: [
      {
        id: threadId,
        anchor: { quote: "revenue grew 40% year on year", startLine: 3, endLine: 3 },
        state: "open",
        lost: false,
        messages: [
          { id: "m_00000001", author: "you", text: "Check this.", createdAt: "2026-01-01T00:00:00.000Z", status: "sent", mentionsAgent: false, round: 1 },
        ],
      },
    ],
  };
  saveState(statePathFor(file), state);
  return file;
}

test("roast reply with no server writes the state file", async (t) => {
  const dir = tempDir(t);
  const file = seedState(dir, "sub/spec.md", "c_7f3a");
  const out = await runCliToEnd(t, ["reply", "c_7f3a", "Changed to 31%."], { cwd: dir });
  assert.equal(out.code, 0, out.stderr);
  assert.equal(out.stdout, "Replied to c_7f3a on sub/spec.md.\n");
  const m = readJsonFile(statePathFor(file)).threads[0].messages.at(-1);
  assert.deepEqual([m.author, m.text, m.status, m.round], ["agent", "Changed to 31%.", "sent", 2]);
  assert.match(m.id, /^m_[0-9a-f]{8}$/);
});

test("roast reply --file picks the review; unknown ids list the open ones", async (t) => {
  const dir = tempDir(t);
  const file = seedState(dir, "spec.md", "c_aaaa");
  seedState(dir, "other.md", "c_bbbb");
  const ok = await runCliToEnd(t, ["reply", "c_aaaa", "Done.", "--file", "spec.md"], { cwd: dir });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(readJsonFile(statePathFor(file)).threads[0].messages.length, 2);

  const unknown = await runCliToEnd(t, ["reply", "c_zzzz", "Hi"], { cwd: dir });
  assert.equal(unknown.code, 1);
  assert.equal(unknown.stdout, "");
  assert.equal(unknown.stderr, "roast: no thread c_zzzz under this folder. Open threads: c_bbbb, c_aaaa\n");

  const wrongFile = await runCliToEnd(t, ["reply", "c_bbbb", "Hi", "--file", "spec.md"], { cwd: dir });
  assert.equal(wrongFile.code, 1);
  assert.match(wrongFile.stderr, /Open threads: c_aaaa\n$/);
});

test("roast reply with the server up posts to it", async (t) => {
  const dir = tempDir(t);
  const file = seedState(dir, "spec.md", "c_7f3a");
  const run = runCli(t, ["spec.md"], { cwd: dir });
  const port = await run.port;
  const before = (await request(port, "GET", "/api/health")).body.rev;
  const out = await runCliToEnd(t, ["reply", "c_7f3a", "On it."], { cwd: dir, env: { ROAST_PORT: String(port) } });
  assert.equal(out.code, 0, out.stderr);
  assert.equal(out.stdout, "Replied to c_7f3a on spec.md.\n");
  const after = await request(port, "GET", "/api/state");
  assert.equal(after.body.rev, before + 1, "the running server took the reply");
  assert.equal(after.body.state.threads[0].messages.at(-1).text, "On it.");
  assert.equal(readJsonFile(statePathFor(file)).threads[0].messages.length, 2);
  run.child.kill("SIGTERM");
  await run.done;
});

test("roast reply --resolve with no server: replies and resolves in the state file", async (t) => {
  const dir = tempDir(t);
  const file = seedState(dir, "spec.md", "c_7f3a");
  const out = await runCliToEnd(t, ["reply", "c_7f3a", "--resolve", "Changed to 31%."], { cwd: dir });
  assert.equal(out.code, 0, out.stderr);
  assert.equal(out.stdout, "Replied to c_7f3a on spec.md and resolved it.\n");
  const saved = readJsonFile(statePathFor(file)).threads[0];
  assert.deepEqual([saved.state, saved.resolvedBy], ["resolved", "agent"]);
  assert.equal(saved.messages.at(-1).text, "Changed to 31%.");

  // without --resolve the state stays as it is
  const plain = await runCliToEnd(t, ["reply", "c_7f3a", "One more thing."], { cwd: dir });
  assert.equal(plain.stdout, "Replied to c_7f3a on spec.md.\n");
  const after = readJsonFile(statePathFor(file)).threads[0];
  assert.deepEqual([after.state, after.resolvedBy, after.messages.length], ["resolved", "agent", 3]);

  const bad = await runCliToEnd(t, ["reply", "c_7f3a", "x", "--resolve=yes"], { cwd: dir });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /--resolve takes no value/);
});

test("roast reply --resolve with the server up posts resolve: true", async (t) => {
  const dir = tempDir(t);
  const file = seedState(dir, "spec.md", "c_7f3a");
  const run = runCli(t, ["spec.md"], { cwd: dir });
  const port = await run.port;
  const out = await runCliToEnd(t, ["reply", "c_7f3a", "Fixed.", "--resolve"], { cwd: dir, env: { ROAST_PORT: String(port) } });
  assert.equal(out.code, 0, out.stderr);
  assert.equal(out.stdout, "Replied to c_7f3a on spec.md and resolved it.\n");
  const live = (await request(port, "GET", "/api/state")).body.state.threads[0];
  assert.deepEqual([live.state, live.resolvedBy, live.messages.at(-1).text], ["resolved", "agent", "Fixed."]);
  assert.equal(readJsonFile(statePathFor(file)).threads[0].resolvedBy, "agent");
  run.child.kill("SIGTERM");
  await run.done;
});

test("--help documents reply --resolve", async (t) => {
  const dir = tempDir(t);
  const out = await runCliToEnd(t, ["--help"], { cwd: dir });
  assert.equal(out.code, 0);
  assert.match(out.stdout, /roast reply <thread-id> "<text>" \[--resolve\] \[--file <path>\]/);
});
