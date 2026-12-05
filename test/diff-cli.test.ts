// `roast diff` end to end: spawns the CLI in temp git repos with ROAST_PORT=0
// and ROAST_NO_BROWSER=1, drives it over HTTP like the tab would. `gh` is a
// stub on PATH.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, gitRepo, readJsonFile, request, runCli, runCliToEnd, tempDir, writeFile } from "./helpers.ts";

const ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

const BASE = `import x from "y";

function login(user) {
  check(user);
  return session(user);
}

function logout() {
  clear();
}
`;

const FEATURE = BASE.replace("  check(user);", "  if (!user) return null;").replace("  clear();", "  clear(); audit();");

function featureRepo(t: { after(fn: () => void): void }): string {
  const dir = gitRepo(t, { "src/app.ts": BASE, "README.md": "# app\n" });
  git(dir, "switch", "-q", "-c", "feature/login");
  writeFile(dir, "src/app.ts", FEATURE);
  git(dir, "commit", "-q", "-am", "login checks");
  writeFile(dir, "notes.md", "# Notes\n\nscratch\n");
  return dir;
}

async function post(port: number, anchor: unknown, text: string): Promise<string> {
  const res = await request(port, "POST", "/api/threads", { body: { anchor, text } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.thread.id;
}

test("roast diff: comment, Submit, reply, the agent edits, rerun re-attaches (changed, moved, lost)", async (t) => {
  const dir = featureRepo(t);
  const statePath = path.join(dir, ".roast", "diff", "feature~login@main.json");

  // Round 1.
  const run = runCli(t, ["diff"], { cwd: dir, env: ENV });
  const port = await run.port;
  const state = await request(port, "GET", "/api/state");
  assert.equal(state.status, 200);
  assert.equal(state.body.kind, "diff");
  assert.equal(state.body.text, "");
  assert.equal(state.body.diff.label, "feature/login: changes since main");
  assert.deepEqual(
    state.body.diff.files.map((f: any) => [f.path, f.status, f.additions, f.deletions, f.language, f.binary]),
    [
      ["src/app.ts", "modified", 2, 2, "typescript", false],
      ["notes.md", "added", 3, 0, "markdown", false],
    ],
  );
  assert.deepEqual(state.body.state.diff, { target: { kind: "base", ref: "main" }, branch: "feature/login" });
  assert.equal(state.body.state.file, "feature~login@main");

  const sides = await request(port, "GET", "/api/diff/sides?path=src%2Fapp.ts");
  assert.deepEqual(sides.body, { old: BASE, new: FEATURE });
  assert.equal((await request(port, "GET", "/api/diff/sides?path=README.md")).status, 404);
  assert.equal((await request(port, "GET", "/api/diff/sides?path=..%2F..%2Fetc%2Fpasswd")).status, 404);
  assert.equal((await request(port, "GET", "/api/file")).status, 404);

  const a = await post(port, { path: "src/app.ts", side: "new", startLine: 4, endLine: 4, quote: "  if (!user) return null;" }, "Throw instead.");
  const b = await post(port, { path: "src/app.ts", side: "new", startLine: 9, endLine: 9, quote: "  clear(); audit();" }, "Fine.");
  const c = await post(port, { path: "notes.md", quote: "", startLine: 0, endLine: 0 }, "Do we need these notes?");
  const d = await post(port, { path: "src/app.ts", side: "old", startLine: 4, endLine: 4, quote: "  check(user);" }, "Keep the check.");
  const w = await post(port, null, "Split this up.");

  // Bad anchors and pictures are refused.
  const outside = await request(port, "POST", "/api/threads", {
    body: { anchor: { path: "README.md", side: "new", startLine: 1, endLine: 1, quote: "" }, text: "x" },
  });
  assert.equal(outside.status, 400);
  const notInHunk = await request(port, "POST", "/api/threads", {
    body: { anchor: { path: "src/app.ts", side: "new", startLine: 40, endLine: 40, quote: "" }, text: "x" },
  });
  assert.equal(notInHunk.status, 400);
  const picture = await request(port, "POST", "/api/threads", {
    body: { anchor: { path: "src/app.ts", quote: "", startLine: 0, endLine: 0 }, text: "x", picture: "data:image/png;base64,AAAA" },
  });
  assert.equal(picture.status, 400);

  // The server owns re-attach on diffs.
  assert.equal((await request(port, "PATCH", `/api/threads/${a}`, { body: { anchor: { quote: "x", startLine: 1, endLine: 1 } } })).status, 400);
  assert.equal((await request(port, "PATCH", `/api/threads/${a}`, { body: { lost: true } })).status, 400);
  assert.equal((await request(port, "PATCH", `/api/threads/${a}`, { body: { changed: true } })).status, 400);

  assert.equal((await request(port, "POST", "/api/submit")).body.outcome, "submitted");
  const out1 = await run.done;
  assert.equal(out1.code, 0, out1.stderr);
  assert.equal(
    out1.stdout,
    `Review of feature/login (changes since main): round 1 submitted, 5 open threads

[${w}] whole review
  you: Split this up.

[${c}] notes.md (whole file)
  you: Do we need these notes?

[${a}] src/app.ts:4 (new): "if (!user) return null;"
  you: Throw instead.

[${d}] src/app.ts:4 (old): "check(user);"
  you: Keep the check.

[${b}] src/app.ts:9 (new): "clear(); audit();"
  you: Fine.

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the code, then run \`roast diff main\` again.
`,
  );
  assert.match(out1.stderr, /waiting for your review of feature\/login \(changes since main\) at http:\/\/127\.0\.0\.1:\d+\//);
  assert.equal(readJsonFile(statePath).round, 2);
  assert.equal(fs.readFileSync(path.join(dir, ".roast", "diff", ".gitignore"), "utf8").includes("*"), true);
  // The review state stays out of git, and so out of the next diff.
  assert.equal(git(dir, "status", "--porcelain", "--untracked-files=all").includes(".roast"), false);

  // The agent replies from a subfolder, with no server up.
  const replied = await runCliToEnd(t, ["reply", a, "Now throws AuthError."], { cwd: path.join(dir, "src"), env: ENV });
  assert.equal(replied.code, 0, replied.stderr);
  assert.equal(replied.stdout, `Replied to ${a} on feature/login (changes since main).\n`);

  // The agent edits: rewrites A's line, adds lines at the top (B moves), drops the notes (C's file leaves the diff).
  writeFile(dir, "src/app.ts", "// auth\n// v2\n" + FEATURE.replace("  if (!user) return null;", "  if (!user) throw new AuthError();"));
  fs.rmSync(path.join(dir, "notes.md"));

  // Round 2, with the explicit form the Next line gave.
  const run2 = runCli(t, ["diff", "main"], { cwd: dir, env: ENV });
  const port2 = await run2.port;
  const s2 = (await request(port2, "GET", "/api/state")).body;
  const byId = (id: string) => s2.state.threads.find((x: any) => x.id === id);
  assert.equal(byId(a).changed, true);
  assert.equal(byId(a).anchor.startLine, 4);
  assert.equal(byId(a).anchor.quote, "  if (!user) return null;");
  assert.equal(byId(b).changed, undefined);
  assert.equal(byId(b).anchor.startLine, 11);
  assert.equal(byId(c).lost, true);
  assert.equal(byId(d).changed, undefined);
  assert.equal(byId(d).anchor.startLine, 4);
  assert.equal(byId(w).lost, false);
  assert.deepEqual(s2.diff.files.map((f: any) => f.path), ["src/app.ts"]);

  // A reply while the server is up goes through it.
  const viaServer = await runCliToEnd(t, ["reply", b, "Left as is.", "--resolve"], { cwd: dir, env: { ...ENV, ROAST_PORT: String(port2) } });
  assert.equal(viaServer.code, 0, viaServer.stderr);
  const s3 = (await request(port2, "GET", "/api/state")).body;
  assert.equal(s3.state.threads.find((x: any) => x.id === b).state, "resolved");

  assert.equal((await request(port2, "POST", `/api/threads/${a}/messages`, { body: { text: "Name the error." } })).status, 200);
  assert.equal((await request(port2, "POST", "/api/submit")).body.outcome, "submitted");
  const out2 = await run2.done;
  assert.equal(out2.code, 0, out2.stderr);
  assert.equal(
    out2.stdout,
    `Review of feature/login (changes since main): round 2 submitted, 1 open thread

[${a}] changed, was src/app.ts:4 (new): "if (!user) return null;"
  you: Throw instead.
  agent: Now throws AuthError.
  you: Name the error.

Lost: 1 open thread's file left the diff. Reply to say why, or ask.
[${c}] lost, was notes.md (whole file)

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the code, then run \`roast diff main\` again.
`,
  );
});

test("roast diff --uncommitted: timeout line, a second run exits 2, the default falls back without a base", async (t) => {
  const dir = gitRepo(t, { "a.ts": "a\n" });
  git(dir, "branch", "-m", "main", "trunk");
  writeFile(dir, "a.ts", "b\n");

  const fallback = await runCliToEnd(t, ["diff", "--timeout", "0.5"], { cwd: dir, env: ENV });
  assert.equal(fallback.code, 0, fallback.stderr);
  assert.match(fallback.stderr, /no default branch to compare against .*; reviewing uncommitted changes/);
  assert.equal(fallback.stdout, "Nothing new on trunk (uncommitted changes) yet: run `roast diff --uncommitted` again to keep waiting.\n");
  assert.ok(fs.existsSync(path.join(dir, ".roast", "diff", "trunk@uncommitted.json")));

  const first = runCli(t, ["diff", "--uncommitted"], { cwd: dir, env: ENV });
  const port = await first.port;
  const second = await runCliToEnd(t, ["diff", "--uncommitted"], { cwd: dir, env: { ...ENV, ROAST_PORT: String(port) } });
  assert.equal(second.code, 2);
  assert.match(second.stderr, /a review of trunk \(uncommitted changes\) is already waiting/);
  first.child.kill("SIGTERM");
  const ended = await first.done;
  assert.equal(ended.stdout, "Nothing new on trunk (uncommitted changes) yet: run `roast diff --uncommitted` again to keep waiting.\n");
});

test("roast diff refuses: outside a repo, an empty diff, an unknown base, two comparisons", async (t) => {
  const plain = tempDir(t);
  const outside = await runCliToEnd(t, ["diff"], { cwd: plain, env: ENV });
  assert.equal(outside.code, 1);
  assert.equal(outside.stderr, "roast: roast diff works inside a git repository\n");

  const dir = gitRepo(t);
  git(dir, "switch", "-q", "-c", "feature/login");
  const empty = await runCliToEnd(t, ["diff"], { cwd: dir, env: ENV });
  assert.equal(empty.code, 1);
  assert.equal(empty.stderr, "roast: nothing to review: no changes since main\n");
  assert.equal((await runCliToEnd(t, ["diff", "--staged"], { cwd: dir, env: ENV })).stderr, "roast: nothing to review: nothing is staged\n");
  assert.equal(fs.existsSync(path.join(dir, ".roast")), false);

  const unknown = await runCliToEnd(t, ["diff", "nope"], { cwd: dir, env: ENV });
  assert.match(unknown.stderr, /can't find nope/);
  const both = await runCliToEnd(t, ["diff", "main", "--staged"], { cwd: dir, env: ENV });
  assert.match(both.stderr, /give one thing to compare/);
});

/** A `gh` stub on PATH that answers `gh pr view` with the given branches. */
function ghStub(t: { after(fn: () => void): void }, base: string, head: string): Record<string, string> {
  const bin = tempDir(t);
  const script = `#!/bin/sh
if [ "$1" = "pr" ] && [ "$2" = "view" ] && [ "$4" = "--json" ] && [ "$5" = "baseRefName,headRefName" ]; then
  printf '%s\\n' '{"baseRefName":"${base}","headRefName":"${head}"}'
  exit 0
fi
echo "unexpected gh call: $*" >&2
exit 1
`;
  fs.writeFileSync(path.join(bin, "gh"), script, { mode: 0o755 });
  return { ...ENV, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
}

test("roast diff <pr-url>: a checked-out PR compares against its base; otherwise check it out first", async (t) => {
  const dir = featureRepo(t);
  const url = "https://github.com/acme/app/pull/12";

  const ok = await runCliToEnd(t, ["diff", url, "--timeout", "0.5"], { cwd: dir, env: ghStub(t, "main", "feature/login") });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout, `Nothing new on feature/login (pull request #12: changes since main) yet: run \`roast diff ${url}\` again to keep waiting.\n`);
  const saved = readJsonFile(path.join(dir, ".roast", "diff", "feature~login@main.json"));
  assert.deepEqual(saved.diff, { target: { kind: "pr", url, ref: "main" }, branch: "feature/login" });

  const other = await runCliToEnd(t, ["diff", url], { cwd: dir, env: ghStub(t, "main", "someone/else") });
  assert.equal(other.code, 1);
  assert.equal(other.stderr, "roast: check it out first: gh pr checkout 12\n");

  // No gh on PATH: only git.
  const onlyGit = tempDir(t);
  const gitBin = (process.env.PATH ?? "").split(path.delimiter).map((p) => path.join(p, "git")).find((p) => fs.existsSync(p))!;
  fs.symlinkSync(gitBin, path.join(onlyGit, "git"));
  const noGh = await runCliToEnd(t, ["diff", url], { cwd: dir, env: { ...ENV, PATH: onlyGit } });
  assert.equal(noGh.code, 1);
  assert.match(noGh.stderr, /needs the GitHub CLI \(gh\)/);
});
