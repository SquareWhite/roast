import assert from "node:assert/strict";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { createRoastServer, type RoastServer } from "../src/server/server.ts";
import { PLACEHOLDER_HTML, resolveUiDir } from "../src/server/static.ts";
import { newState, statePathFor } from "../src/store/state.ts";
import type { ReviewState } from "../src/shared/types.ts";
import { readJsonFile, request, tempDir, writeFile } from "./helpers.ts";

interface Setup {
  app: RoastServer;
  port: number;
  file: string;
  statePath: string;
  dir: string;
}

async function setup(t: TestContext, opts: { state?: (file: string) => ReviewState; uiDir?: string | null } = {}): Promise<Setup> {
  const dir = tempDir(t);
  const file = writeFile(dir, "spec.md", "# Spec\n\nline three\n");
  const statePath = statePathFor(file);
  const app = createRoastServer({
    absPath: file,
    displayPath: "spec.md",
    statePath,
    state: opts.state ? opts.state(file) : newState(file),
    uiDir: opts.uiDir ?? null,
  });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  const port = (app.server.address() as { port: number }).port;
  return { app, port, file, statePath, dir };
}

test("health and state", async (t) => {
  const { port, file, app } = await setup(t);
  const h = await request(port, "GET", "/api/health");
  assert.equal(h.status, 200);
  assert.deepEqual(h.body, { session: app.session, rev: 1, path: file });
  const s = await request(port, "GET", "/api/state");
  assert.equal(s.status, 200);
  assert.equal(s.body.displayPath, "spec.md");
  assert.equal(s.body.markdown, "# Spec\n\nline three\n");
  assert.equal(s.body.state.round, 1);
  assert.equal(s.body.session, app.session);
});

test("refuses a wrong Host and a foreign Origin", async (t) => {
  const { port } = await setup(t);
  assert.equal((await request(port, "GET", "/api/health", { headers: { host: "evil.example.invalid" } })).status, 403);
  assert.equal((await request(port, "GET", "/api/health", { headers: { host: `localhost:${port}` } })).status, 200);
  assert.equal((await request(port, "GET", "/", { headers: { host: `127.0.0.1:${port + 1}` } })).status, 403);
  const foreign = await request(port, "POST", "/api/threads", {
    body: { anchor: null, text: "x" },
    headers: { origin: "http://evil.example.invalid" },
  });
  assert.equal(foreign.status, 403);
  const same = await request(port, "POST", "/api/threads", {
    body: { anchor: null, text: "x" },
    headers: { origin: `http://localhost:${port}` },
  });
  assert.equal(same.status, 200);
  // a GET with a foreign Origin is allowed (reading is harmless; the Host check guards against rebinding)
  assert.equal((await request(port, "GET", "/api/health", { headers: { origin: "http://evil.example.invalid" } })).status, 200);
});

test("threads: create draft, reply, patch, edit, delete; rev bumps and the file is saved", async (t) => {
  const { port, statePath } = await setup(t);
  const created = await request(port, "POST", "/api/threads", {
    body: { anchor: { quote: "line three", startLine: 3, endLine: 3, hint: { o: 1 } }, text: "Too vague." },
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.rev, 2);
  const th = created.body.thread;
  assert.match(th.id, /^c_[0-9a-f]{4}$/);
  assert.equal(th.messages[0].status, "draft");
  assert.equal(readJsonFile(statePath).threads[0].id, th.id);

  const replied = await request(port, "POST", `/api/threads/${th.id}/messages`, { body: { text: "And short." } });
  assert.equal(replied.status, 200);
  assert.equal(replied.body.thread.messages.length, 2);

  const patched = await request(port, "PATCH", `/api/threads/${th.id}`, {
    body: { state: "resolved", lost: true, anchor: { quote: "line 3", startLine: 4, endLine: 4 } },
  });
  assert.equal(patched.body.thread.state, "resolved");
  assert.equal(patched.body.thread.lost, true);
  assert.equal(patched.body.thread.anchor.startLine, 4);

  const mid = th.messages[0].id;
  const edited = await request(port, "PATCH", `/api/messages/${mid}`, { body: { text: "Too vague!" } });
  assert.equal(edited.body.thread.messages[0].text, "Too vague!");

  const del1 = await request(port, "DELETE", `/api/messages/${mid}`);
  assert.equal(del1.body.thread.messages.length, 1);
  const del2 = await request(port, "DELETE", `/api/messages/${del1.body.thread.messages[0].id}`);
  assert.deepEqual(del2.body, { rev: 7, thread: null });
  assert.equal(readJsonFile(statePath).threads.length, 0);

  const health = await request(port, "GET", "/api/health");
  assert.equal(health.body.rev, 7);
});

test("errors: bad JSON 400, unknown thread 404, unknown route 404, bad anchor 400", async (t) => {
  const { port } = await setup(t);
  assert.equal((await request(port, "POST", "/api/threads", { body: "{oops" })).status, 400);
  assert.equal((await request(port, "POST", "/api/threads", { body: { anchor: { quote: "x" }, text: "x" } })).status, 400);
  assert.equal((await request(port, "POST", "/api/threads/c_0000/messages", { body: { text: "x" } })).status, 404);
  assert.equal((await request(port, "PATCH", "/api/threads/c_0000", { body: { state: "resolved" } })).status, 404);
  assert.equal((await request(port, "GET", "/api/nope")).status, 404);
  const r = await request(port, "POST", "/api/agent-replies", { body: { threadId: "c_0000", text: "x" } });
  assert.equal(r.status, 404);
  assert.equal(typeof r.body.error, "string");
});

test("submit: drafts go out and the round closes; later changes get 503", async (t) => {
  const { port, app, statePath } = await setup(t);
  const open = await request(port, "POST", "/api/threads", { body: { anchor: null, text: "Whole thing." } });
  const sub = await request(port, "POST", "/api/submit");
  assert.equal(sub.status, 200);
  assert.equal(sub.body.outcome, "submitted");
  assert.deepEqual(await app.wake, { kind: "submitted", closedRound: 1 });
  const saved = readJsonFile(statePath);
  assert.equal(saved.round, 2);
  assert.equal(saved.threads[0].messages[0].status, "sent");
  assert.equal(saved.threads[0].messages[0].round, 1);
  // after waking, changes are refused until the next roast
  assert.equal((await request(port, "POST", `/api/threads/${open.body.thread.id}/messages`, { body: { text: "x" } })).status, 503);
});

test("submit with open threads and no drafts is 409", async (t) => {
  const { port } = await setup(t, {
    state: (file) => ({
      ...newState(file),
      round: 2,
      threads: [
        {
          id: "c_1234",
          anchor: null,
          state: "open",
          lost: false,
          messages: [{ id: "m_00000001", author: "you", text: "x", createdAt: "2026-01-01T00:00:00Z", status: "sent", mentionsAgent: false, round: 1 }],
        },
      ],
    }),
  });
  const r = await request(port, "POST", "/api/submit");
  assert.equal(r.status, 409);
  assert.equal(typeof r.body.error, "string");
});

test("submit with nothing new and every thread resolved finishes", async (t) => {
  const { port, app, statePath } = await setup(t);
  await request(port, "POST", "/api/submit");
  assert.deepEqual(await app.wake, { kind: "finished" });
  assert.equal(readJsonFile(statePath).finished, true);
});

test("@agent in a new thread ends the wait with a question; agent replies land as sent", async (t) => {
  const { port, app } = await setup(t);
  const created = await request(port, "POST", "/api/threads", { body: { anchor: null, text: "@agent why this title?" } });
  assert.equal(created.status, 200);
  const id = created.body.thread.id;
  assert.deepEqual(await app.wake, { kind: "question", threadId: id });
  const msg = created.body.thread.messages[0];
  assert.equal(msg.status, "sent");
  assert.equal(msg.round, 1);
  assert.equal(msg.mentionsAgent, true);
});

test("@agent in a reply ends the wait too", async (t) => {
  const { port, app } = await setup(t);
  const created = await request(port, "POST", "/api/threads", { body: { anchor: null, text: "plain" } });
  const id = created.body.thread.id;
  await request(port, "POST", `/api/threads/${id}/messages`, { body: { text: "@Agent thoughts?" } });
  assert.deepEqual(await app.wake, { kind: "question", threadId: id });
});

test("agent replies: author agent, sent, current round; resolved stays resolved", async (t) => {
  const { port } = await setup(t);
  const created = await request(port, "POST", "/api/threads", { body: { anchor: null, text: "plain" } });
  const id = created.body.thread.id;
  await request(port, "PATCH", `/api/threads/${id}`, { body: { state: "resolved" } });
  const r = await request(port, "POST", "/api/agent-replies", { body: { threadId: id, text: "noted, @agent here" } });
  assert.equal(r.status, 200);
  const m = r.body.thread.messages.at(-1);
  assert.deepEqual([m.author, m.status, m.round, m.mentionsAgent], ["agent", "sent", 1, false]);
  assert.equal(r.body.thread.state, "resolved");
});

test("resolvedBy over HTTP: tab PATCH sets and clears it, agent-replies resolve, your reply clears it", async (t) => {
  const { port, statePath } = await setup(t);
  const id = (await request(port, "POST", "/api/threads", { body: { anchor: null, text: "plain" } })).body.thread.id;

  const resolved = await request(port, "PATCH", `/api/threads/${id}`, { body: { state: "resolved" } });
  assert.deepEqual([resolved.body.thread.state, resolved.body.thread.resolvedBy], ["resolved", "you"]);
  assert.equal(readJsonFile(statePath).threads[0].resolvedBy, "you");
  const reopened = await request(port, "PATCH", `/api/threads/${id}`, { body: { state: "open" } });
  assert.equal(reopened.body.thread.state, "open");
  assert.equal("resolvedBy" in reopened.body.thread, false);

  const plain = await request(port, "POST", "/api/agent-replies", { body: { threadId: id, text: "Thinking." } });
  assert.equal(plain.body.thread.state, "open", "no resolve: state untouched");
  const byAgent = await request(port, "POST", "/api/agent-replies", { body: { threadId: id, text: "Fixed.", resolve: true } });
  assert.equal(byAgent.status, 200);
  assert.deepEqual([byAgent.body.thread.state, byAgent.body.thread.resolvedBy], ["resolved", "agent"]);
  assert.equal(readJsonFile(statePath).threads[0].resolvedBy, "agent");

  const yours = await request(port, "POST", `/api/threads/${id}/messages`, { body: { text: "Not quite." } });
  assert.equal(yours.body.thread.state, "open");
  assert.equal("resolvedBy" in yours.body.thread, false);
  assert.equal("resolvedBy" in readJsonFile(statePath).threads[0], false);

  const bad = await request(port, "POST", "/api/agent-replies", { body: { threadId: id, text: "x", resolve: "yes" } });
  assert.equal(bad.status, 400);
});

test("static: placeholder when the tab isn't built", async (t) => {
  const { port } = await setup(t);
  const r = await request(port, "GET", "/");
  assert.equal(r.status, 200);
  assert.equal(r.body, PLACEHOLDER_HTML);
  assert.match(r.body, /npm run build:ui/);
});

test("static: serves the built tab with content types and no traversal", async (t) => {
  const ui = path.join(tempDir(t), "ui");
  writeFile(ui, "index.html", "<!doctype html><p>tab</p>");
  writeFile(ui, "assets/app-abc.js", "console.log(1)");
  writeFile(ui, "assets/app.css", "p{}");
  writeFile(ui, "../secret.txt", "secret");
  const { port } = await setup(t, { uiDir: ui });

  const index = await request(port, "GET", "/");
  assert.equal(index.body, "<!doctype html><p>tab</p>");
  const js = await request(port, "GET", "/assets/app-abc.js");
  assert.equal(js.status, 200);
  assert.equal(js.headers["content-type"], "text/javascript; charset=utf-8");
  const css = await request(port, "GET", "/assets/app.css");
  assert.equal(css.headers["content-type"], "text/css; charset=utf-8");
  assert.equal((await request(port, "GET", "/assets/missing.js")).status, 404);
  assert.equal((await request(port, "GET", "/assets")).status, 404);
  for (const evil of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt", "/..%2fsecret.txt"]) {
    const r = await request(port, "GET", evil);
    assert.equal(r.status, 404, evil);
    assert.notEqual(r.body, "secret");
  }
  assert.equal((await request(port, "POST", "/")).status, 405);
});

test("resolveUiDir: ROAST_UI_DIR, then ./ui next to dist/cli.js, then ../../dist/ui from src", (t) => {
  const root = tempDir(t);
  writeFile(root, "dist/ui/index.html", "x");
  const fromBundle = pathToFileURL(path.join(root, "dist", "cli.js")).href;
  const fromSource = pathToFileURL(path.join(root, "src", "server", "static.ts")).href;
  assert.equal(resolveUiDir({}, fromBundle), path.join(root, "dist", "ui"));
  assert.equal(resolveUiDir({}, fromSource), path.join(root, "dist", "ui"));
  assert.equal(resolveUiDir({ ROAST_UI_DIR: path.join(root, "elsewhere") }, fromSource), path.join(root, "elsewhere"));
  assert.equal(resolveUiDir({}, pathToFileURL(path.join(root, "nowhere", "x.js")).href), null);
});
