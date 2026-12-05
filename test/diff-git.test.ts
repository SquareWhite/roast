// `roast diff`'s git side, in-process, against temp repos made in each test.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { defaultBranch, repoRoot } from "../src/diff/git.ts";
import { buildDiff, readSides, resolveDiff, MAX_SIDE_BYTES } from "../src/diff/session.ts";
import { DiffArgError } from "../src/diff/target.ts";
import { git, gitRepo, isolateGit, tempDir, writeFile } from "./helpers.ts";

isolateGit();

const byPath = (files: { path: string }[]) => files.map((f) => f.path).sort();

test("default branch: origin/HEAD, then origin/main, main, origin/master, master, else none", async (t) => {
  const dir = gitRepo(t);
  assert.equal(await defaultBranch(dir), "main");

  git(dir, "branch", "-m", "main", "master");
  assert.equal(await defaultBranch(dir), "master");

  git(dir, "update-ref", "refs/remotes/origin/master", "HEAD");
  assert.equal(await defaultBranch(dir), "origin/master");

  git(dir, "branch", "main");
  assert.equal(await defaultBranch(dir), "main");

  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  assert.equal(await defaultBranch(dir), "origin/main");

  git(dir, "update-ref", "refs/remotes/origin/trunk", "HEAD");
  git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  assert.equal(await defaultBranch(dir), "origin/trunk");

  // origin/HEAD pointing at a ref that was never fetched is skipped.
  git(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone");
  assert.equal(await defaultBranch(dir), "origin/main");

  const bare = gitRepo(t);
  git(bare, "branch", "-m", "main", "trunk");
  assert.equal(await defaultBranch(bare), null);
});

test("since base: committed, staged, unstaged and untracked, from the merge-base", async (t) => {
  const dir = gitRepo(t, { "a.ts": "one\ntwo\nthree\n", "b.ts": "keep\n", "gone.ts": "bye\n" });
  git(dir, "switch", "-q", "-c", "feature/login");
  writeFile(dir, "a.ts", "one\nTWO\nthree\n");
  git(dir, "commit", "-q", "-am", "committed");
  // main moves on after the branch point: its commits stay out of the diff.
  git(dir, "switch", "-q", "main");
  writeFile(dir, "main-only.ts", "x\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "main moves");
  git(dir, "switch", "-q", "feature/login");
  writeFile(dir, "staged.ts", "staged\n");
  git(dir, "add", "staged.ts");
  writeFile(dir, "b.ts", "keep\nunstaged\n");
  fs.rmSync(path.join(dir, "gone.ts"));
  writeFile(dir, "new/untracked.py", "print(1)\n");

  const resolved = await resolveDiff(dir, { kind: "default" });
  assert.deepEqual(resolved.target, { kind: "base", ref: "main" });
  assert.equal(resolved.branch, "feature/login");
  assert.equal(resolved.detached, false);
  const snap = await buildDiff(resolved);
  assert.deepEqual(byPath(snap.files), ["a.ts", "b.ts", "gone.ts", "new/untracked.py", "staged.ts"]);
  const status = Object.fromEntries(snap.files.map((f) => [f.path, f.status]));
  assert.deepEqual(status, { "a.ts": "modified", "b.ts": "modified", "gone.ts": "deleted", "new/untracked.py": "added", "staged.ts": "added" });
  const a = snap.files.find((f) => f.path === "a.ts")!;
  assert.equal(a.additions, 1);
  assert.equal(a.deletions, 1);
  assert.equal(a.language, "typescript");
  assert.equal(snap.files.find((f) => f.path === "new/untracked.py")!.language, "python");
  assert.match(a.patch, /^diff --git a\/a\.ts b\/a\.ts\n/);
  assert.match(a.patch, /^-two$/m);
  assert.match(a.patch, /^\+TWO$/m);

  // An explicit base compares the same thing.
  const explicit = await buildDiff(await resolveDiff(dir, { kind: "base", ref: "main" }));
  assert.deepEqual(byPath(explicit.files), byPath(snap.files));
});

test("uncommitted: HEAD to the working tree with untracked files; staged: the index only", async (t) => {
  const dir = gitRepo(t, { "a.ts": "one\n", "b.ts": "two\n" });
  git(dir, "switch", "-q", "-c", "work");
  writeFile(dir, "a.ts", "one!\n");
  git(dir, "commit", "-q", "-am", "committed");
  writeFile(dir, "b.ts", "two!\n");
  git(dir, "add", "b.ts");
  writeFile(dir, "b.ts", "two!!\n"); // staged, then changed again
  writeFile(dir, "c.ts", "untracked\n");

  const unc = await buildDiff(await resolveDiff(dir, { kind: "uncommitted" }));
  assert.deepEqual(byPath(unc.files), ["b.ts", "c.ts"]);
  assert.match(unc.files.find((f) => f.path === "b.ts")!.patch, /^\+two!!$/m);

  const staged = await buildDiff(await resolveDiff(dir, { kind: "staged" }));
  assert.deepEqual(byPath(staged.files), ["b.ts"]);
  assert.match(staged.files[0]!.patch, /^\+two!$/m);
  assert.deepEqual(await readSides(staged, "b.ts"), { old: "two\n", new: "two!\n" });
  assert.deepEqual(await readSides(unc, "b.ts"), { old: "two\n", new: "two!!\n" });
});

test("renames show as renamed with the old path; .gitignored files stay out", async (t) => {
  const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n") + "\n";
  const dir = gitRepo(t, { "old/name.ts": body, ".gitignore": "*.log\n" });
  git(dir, "switch", "-q", "-c", "mv");
  git(dir, "mv", "old/name.ts", "new-name.ts");
  writeFile(dir, "new-name.ts", body.replace("line 3", "line three"));
  writeFile(dir, "debug.log", "noise\n");
  const snap = await buildDiff(await resolveDiff(dir, { kind: "base", ref: "main" }));
  assert.equal(snap.files.length, 1);
  const f = snap.files[0]!;
  assert.equal(f.path, "new-name.ts");
  assert.equal(f.oldPath, "old/name.ts");
  assert.equal(f.status, "renamed");
  assert.equal(f.additions, 1);
  const sides = await readSides(snap, "new-name.ts");
  assert.ok(!("error" in sides));
  assert.equal(sides.old, body);
});

test("no commits yet: the default falls back to uncommitted against the empty tree", async (t) => {
  const dir = tempDir(t);
  git(dir, "init", "-q", "-b", "main");
  writeFile(dir, "first.ts", "hello\n");
  const resolved = await resolveDiff(dir, { kind: "default" });
  assert.deepEqual(resolved.target, { kind: "uncommitted" });
  assert.match(resolved.fellBack!, /no default branch/);
  const snap = await buildDiff(resolved);
  assert.deepEqual(byPath(snap.files), ["first.ts"]);
  git(dir, "add", "first.ts");
  const staged = await buildDiff(await resolveDiff(dir, { kind: "staged" }));
  assert.deepEqual(byPath(staged.files), ["first.ts"]);
  assert.deepEqual(await readSides(staged, "first.ts"), { old: null, new: "hello\n" });
});

test("no default branch with commits: falls back to uncommitted", async (t) => {
  const dir = gitRepo(t, { "a.ts": "a\n" });
  git(dir, "branch", "-m", "main", "trunk");
  writeFile(dir, "a.ts", "b\n");
  const resolved = await resolveDiff(dir, { kind: "default" });
  assert.deepEqual(resolved.target, { kind: "uncommitted" });
  assert.equal(resolved.branch, "trunk");
});

test("a base that isn't a commit is refused; refs can't be read as options", async (t) => {
  const dir = gitRepo(t);
  await assert.rejects(resolveDiff(dir, { kind: "base", ref: "nope" }), (err: Error) => err instanceof DiffArgError && /can't find nope/.test(err.message));
  await assert.rejects(resolveDiff(dir, { kind: "base", ref: "--output=x" }), DiffArgError);
  assert.equal(fs.existsSync(path.join(dir, "x")), false);
});

test("detached HEAD: the branch is the short commit", async (t) => {
  const dir = gitRepo(t);
  const sha = git(dir, "rev-parse", "--short", "HEAD").trim();
  git(dir, "switch", "-q", "--detach", "HEAD");
  const resolved = await resolveDiff(dir, { kind: "uncommitted" });
  assert.equal(resolved.branch, sha);
  assert.equal(resolved.detached, true);
});

test("sides: added, deleted, binary, too big, not in the diff, symlinks", async (t) => {
  const dir = gitRepo(t, { "keep.ts": "k\n", "del.ts": "d\n", "img.png": "\x89PNG\x00\x01" });
  git(dir, "switch", "-q", "-c", "s");
  fs.rmSync(path.join(dir, "del.ts"));
  fs.writeFileSync(path.join(dir, "img.png"), Buffer.from([0x89, 0x50, 0x00, 0x02, 0x03]));
  writeFile(dir, "big.txt", "x".repeat(MAX_SIDE_BYTES + 1));
  writeFile(dir, "add.ts", "new\n");
  const outside = tempDir(t);
  writeFile(outside, "secret.txt", "private\n");
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "link.txt"));
  const snap = await buildDiff(await resolveDiff(dir, { kind: "uncommitted" }));
  const img = snap.files.find((f) => f.path === "img.png")!;
  assert.equal(img.binary, true);
  assert.equal(img.patch, "");
  assert.deepEqual(await readSides(snap, "add.ts"), { old: null, new: "new\n" });
  assert.deepEqual(await readSides(snap, "del.ts"), { old: "d\n", new: null });
  assert.deepEqual(await readSides(snap, "img.png"), { error: "binary" });
  assert.deepEqual(await readSides(snap, "big.txt"), { error: "too-big" });
  assert.deepEqual(await readSides(snap, "keep.ts"), { error: "not-in-diff" });
  assert.deepEqual(await readSides(snap, "../outside.txt"), { error: "not-in-diff" });
  // A symlink reads as its target path, as git shows it, never the file it points at.
  const link = await readSides(snap, "link.txt");
  assert.ok(!("error" in link));
  assert.equal(link.new, path.join(outside, "secret.txt"));
});

test("repoRoot finds the top from a subfolder, null outside a repo", async (t) => {
  const dir = gitRepo(t, { "src/x.ts": "x\n" });
  assert.equal(await repoRoot(path.join(dir, "src")), dir);
  assert.equal(await repoRoot(tempDir(t)), null);
});
