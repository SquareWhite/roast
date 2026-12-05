// Diff anchors, re-attach, target parsing and naming, and the diff output. Pure.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { patchSideLines, reattachThread, type AnchorFile } from "../src/diff/anchor.ts";
import { diffHunkLines, parseDiffToFiles } from "../src/diff/files.ts";
import { unquoteGitPath } from "../src/diff/paths.ts";
import {
  describeTarget,
  diffCommand,
  diffReviewName,
  diffStateName,
  diffStatePath,
  emptyDiffMessage,
  parseDiffSpec,
  parsePRUrl,
} from "../src/diff/target.ts";
import { diffSubject, formatFinished, formatQuestion, formatRound, formatTimeout } from "../src/output/format.ts";
import { createThread, ReviewError, validateDiffAnchor } from "../src/store/review.ts";
import type { Anchor, Message, ReviewState, Thread } from "../src/shared/types.ts";

/** A one-file patch for `src/app.ts`, built from hunk bodies. */
function patchFor(file: string, ...hunks: string[]): string {
  return [`diff --git a/${file} b/${file}`, "index 1111111..2222222 100644", `--- a/${file}`, `+++ b/${file}`, ...hunks].join("\n") + "\n";
}

const ROUND1 = patchFor(
  "src/app.ts",
  "@@ -10,6 +10,7 @@ function login() {",
  " const a = 1;",
  " const b = 2;",
  "-retry(3, backoff);",
  "+if (!user) return null;",
  "+log(user);",
  " const c = 3;",
  " const d = 4;",
  " }",
);

test("parse: files, statuses, counts and numbered hunk lines", () => {
  const raw =
    ROUND1 +
    "diff --git a/old.ts b/new.ts\nsimilarity index 90%\nrename from old.ts\nrename to new.ts\n" +
    "diff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\nindex 3333333..0000000\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n" +
    'diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"\nnew file mode 100644\nindex 0000000..4444444\n--- /dev/null\n+++ "b/caf\\303\\251.ts"\n@@ -0,0 +1 @@\n+hi\n';
  const files = parseDiffToFiles(raw);
  assert.deepEqual(
    files.map((f) => [f.path, f.oldPath, f.status, f.additions, f.deletions]),
    [
      ["src/app.ts", undefined, "modified", 2, 1],
      ["new.ts", "old.ts", "renamed", 0, 0],
      ["gone.ts", undefined, "deleted", 0, 1],
      ["café.ts", undefined, "added", 1, 0],
    ],
  );
  assert.equal(unquoteGitPath('"caf\\303\\251.ts"'), "café.ts");
  const hunks = diffHunkLines(files[0]!.patch)!;
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0]!.header, "function login() {");
  assert.deepEqual(hunks[0]!.lines[2], { kind: "del", oldLine: 12, text: "retry(3, backoff);" });
  assert.deepEqual(hunks[0]!.lines[3], { kind: "add", newLine: 12, text: "if (!user) return null;" });
  assert.equal(diffHunkLines("@@ -1,2 +1,2 @@\n-x\n"), null); // short hunk
});

test("patchSideLines numbers each side", () => {
  const nu = patchSideLines(ROUND1, "new");
  const old = patchSideLines(ROUND1, "old");
  assert.equal(nu.get(12), "if (!user) return null;");
  assert.equal(nu.get(14), "const c = 3;");
  assert.equal(old.get(12), "retry(3, backoff);");
  assert.equal(old.get(13), "const c = 3;");
});

const FILES: AnchorFile[] = [{ path: "src/app.ts", patch: ROUND1 }];

test("validateDiffAnchor: the server reads quote and context from the diff", () => {
  const a = validateDiffAnchor({ path: "src/app.ts", side: "new", startLine: 12, endLine: 13, quote: "whatever", hint: { x: 1 } }, FILES);
  assert.deepEqual(a, {
    quote: "if (!user) return null;\nlog(user);",
    startLine: 12,
    endLine: 13,
    path: "src/app.ts",
    side: "new",
    context: { before: ["const a = 1;", "const b = 2;"], after: ["const c = 3;", "const d = 4;"] },
    hint: { x: 1 },
  });
  const whole = validateDiffAnchor({ path: "src/app.ts", quote: "", startLine: 0, endLine: 0 }, FILES);
  assert.deepEqual(whole, { quote: "", startLine: 0, endLine: 0, path: "src/app.ts" });
  const refuse = (anchor: unknown, re: RegExp) =>
    assert.throws(() => validateDiffAnchor(anchor, FILES), (e: unknown) => e instanceof ReviewError && e.status === 400 && re.test(e.message));
  refuse({ path: "other.ts", side: "new", startLine: 12, endLine: 12, quote: "" }, /isn't in this diff/);
  refuse({ path: "src/app.ts", side: "new", startLine: 1, endLine: 1, quote: "" }, /aren't all in the diff/);
  refuse({ path: "src/app.ts", side: "sideways", startLine: 12, endLine: 12, quote: "" }, /side/);
  refuse({ path: "src/app.ts", side: "old", startLine: 13, endLine: 12, quote: "" }, /startLine <= endLine/);
  refuse({ quote: "x", startLine: 1, endLine: 1 }, /path/);
  assert.throws(() =>
    validateDiffAnchor({ path: "img.png", side: "new", startLine: 1, endLine: 1, quote: "" }, [{ path: "img.png", patch: "", binary: true }]),
  );
});

function lineThread(anchor: Anchor): Thread {
  return { id: "c_1a2b", anchor, state: "open", lost: false, messages: [] };
}

test("re-attach 1: still there, same lines and context", () => {
  const anchor = validateDiffAnchor({ path: "src/app.ts", side: "new", startLine: 12, endLine: 12, quote: "" }, FILES);
  const t = lineThread(anchor);
  assert.equal(reattachThread(t, FILES), "kept");
  assert.equal(t.anchor!.startLine, 12);
  assert.equal(t.changed, undefined);
  assert.equal(t.lost, false);
});

test("re-attach 2: moved when the lines show up once elsewhere, or once with the same context", () => {
  const anchor = validateDiffAnchor({ path: "src/app.ts", side: "new", startLine: 12, endLine: 13, quote: "" }, FILES);
  anchor.hint = { tab: "data" };
  const t = lineThread(anchor);
  // The agent added five lines above.
  const shifted = patchFor(
    "src/app.ts",
    "@@ -10,6 +10,12 @@ function login() {",
    "+// 1",
    "+// 2",
    "+// 3",
    "+// 4",
    "+// 5",
    " const a = 1;",
    " const b = 2;",
    "-retry(3, backoff);",
    "+if (!user) return null;",
    "+log(user);",
    " const c = 3;",
    " const d = 4;",
    " }",
  );
  assert.equal(reattachThread(t, [{ path: "src/app.ts", patch: shifted }]), "moved");
  assert.equal(t.anchor!.startLine, 17);
  assert.equal(t.anchor!.endLine, 18);
  assert.equal(t.anchor!.hint, undefined);
  assert.equal(t.changed, undefined);

  // Twice in the file: only one copy has the same lines around it.
  const twice = patchFor(
    "src/app.ts",
    "@@ -1,3 +1,6 @@",
    " x",
    "+if (!user) return null;",
    "+log(user);",
    " y",
    "@@ -40,6 +43,7 @@",
    " const a = 1;",
    " const b = 2;",
    "-retry(3, backoff);",
    "+if (!user) return null;",
    "+log(user);",
    " const c = 3;",
    " const d = 4;",
    " }",
  );
  const t2 = lineThread(validateDiffAnchor({ path: "src/app.ts", side: "new", startLine: 12, endLine: 13, quote: "" }, FILES));
  assert.equal(reattachThread(t2, [{ path: "src/app.ts", patch: twice }]), "moved");
  assert.equal(t2.anchor!.startLine, 45);
});

test("re-attach 2 follows a rename; 3: changed keeps the old anchor; 4: lost when the file left the diff", () => {
  const anchor = validateDiffAnchor({ path: "src/app.ts", side: "new", startLine: 12, endLine: 12, quote: "" }, FILES);
  const t = lineThread(anchor);
  const renamed = ROUND1.replace("diff --git a/src/app.ts b/src/app.ts", "diff --git a/src/app.ts b/src/auth.ts")
    .replace("index 1111111..2222222 100644", "similarity index 90%\nrename from src/app.ts\nrename to src/auth.ts\nindex 1111111..2222222 100644")
    .replace("+++ b/src/app.ts", "+++ b/src/auth.ts");
  const [file] = parseDiffToFiles(renamed);
  assert.equal(file!.oldPath, "src/app.ts");
  assert.equal(reattachThread(t, [file!]), "kept");
  assert.equal(t.anchor!.path, "src/auth.ts");

  const rewritten = patchFor("src/auth.ts", "@@ -10,3 +10,3 @@", " const a = 1;", "-retry(3, backoff);", "+throw new AuthError();", " const c = 3;");
  assert.equal(reattachThread(t, [{ path: "src/auth.ts", patch: rewritten }]), "changed");
  assert.equal(t.changed, true);
  assert.equal(t.anchor!.startLine, 12);
  assert.equal(t.anchor!.quote, "if (!user) return null;");

  // Twice with the same context: no way to tell, so changed.
  const ambiguous = patchFor("src/auth.ts", "@@ -1,2 +1,4 @@", "+if (!user) return null;", " z", "+if (!user) return null;", " z");
  assert.equal(reattachThread(t, [{ path: "src/auth.ts", patch: ambiguous }]), "changed");

  assert.equal(reattachThread(t, [{ path: "other.ts", patch: rewritten }]), "lost");
  assert.equal(t.lost, true);
  assert.equal(t.changed, undefined);

  // Back in the diff with the lines: found again.
  assert.equal(reattachThread(t, [{ path: "src/auth.ts", patch: renamed.replace(/^similarity[\s\S]*?rename to src\/auth\.ts\n/m, "") }]), "kept");
  assert.equal(t.lost, false);

  // Whole-file and whole-review threads stay with their file / the review.
  const whole: Thread = { id: "c_2", anchor: { quote: "", startLine: 0, endLine: 0, path: "src/auth.ts" }, state: "open", lost: false, messages: [] };
  assert.equal(reattachThread(whole, [{ path: "src/auth.ts", patch: rewritten }]), "kept");
  const review: Thread = { id: "c_3", anchor: null, state: "open", lost: false, messages: [] };
  assert.equal(reattachThread(review, []), "kept");
});

test("targets: parsing, labels, commands and state names", () => {
  assert.deepEqual(parseDiffSpec([], new Set()), { kind: "default" });
  assert.deepEqual(parseDiffSpec(["main"], new Set()), { kind: "base", ref: "main" });
  assert.deepEqual(parseDiffSpec([], new Set(["uncommitted"])), { kind: "uncommitted" });
  assert.deepEqual(parseDiffSpec([], new Set(["staged"])), { kind: "staged" });
  assert.deepEqual(parseDiffSpec(["https://github.com/acme/app/pull/123/files"], new Set()), {
    kind: "pr",
    url: "https://github.com/acme/app/pull/123/files",
    number: 123,
  });
  assert.throws(() => parseDiffSpec(["main"], new Set(["staged"])), /give one thing/);
  assert.throws(() => parseDiffSpec([], new Set(["staged", "uncommitted"])), /give one thing/);
  assert.throws(() => parseDiffSpec(["https://gitlab.example.invalid/a/b/-/merge_requests/4"], new Set()), /GitHub pull request URLs/);
  assert.deepEqual(parsePRUrl("https://ghe.example.invalid/o/r/pull/7"), { host: "ghe.example.invalid", owner: "o", repo: "r", number: 7 });
  assert.equal(parsePRUrl("https://github.com/o/r/pulls/7"), null);

  const pr = { kind: "pr" as const, url: "https://github.com/acme/app/pull/123", ref: "main" };
  assert.equal(describeTarget({ kind: "base", ref: "main" }), "changes since main");
  assert.equal(describeTarget({ kind: "uncommitted" }), "uncommitted changes");
  assert.equal(describeTarget({ kind: "staged" }), "staged changes");
  assert.equal(describeTarget(pr), "pull request #123: changes since main");
  assert.equal(diffCommand({ kind: "base", ref: "main" }), "roast diff main");
  assert.equal(diffCommand({ kind: "base", ref: "HEAD~3" }), "roast diff 'HEAD~3'");
  assert.equal(diffCommand({ kind: "uncommitted" }), "roast diff --uncommitted");
  assert.equal(diffCommand({ kind: "staged" }), "roast diff --staged");
  assert.equal(diffCommand(pr), "roast diff https://github.com/acme/app/pull/123");
  assert.equal(diffReviewName({ branch: "feature/login", target: { kind: "base", ref: "main" } }), "feature/login (changes since main)");
  assert.equal(emptyDiffMessage({ kind: "base", ref: "main" }), "nothing to review: no changes since main");

  assert.equal(diffStateName("feature/login", false, { kind: "base", ref: "main" }), "feature~login@main");
  assert.equal(diffStateName("feature/login", false, { kind: "uncommitted" }), "feature~login@uncommitted");
  assert.equal(diffStateName("feature/login", false, { kind: "staged" }), "feature~login@staged");
  assert.equal(diffStateName("1a2b3c4", true, { kind: "base", ref: "main" }), "detached-1a2b3c4@main");
  assert.equal(diffStateName("feature/login", false, pr), "feature~login@main");
  assert.equal(diffStateName("x", false, { kind: "base", ref: "origin/main" }), "x@origin~main");
  assert.equal(diffStateName("ünï", false, { kind: "base", ref: "a:b" }), "%C3%BCn%C3%AF@a%3Ab");
  assert.equal(diffStatePath("/repo", "feature~login@main"), path.join("/repo", ".roast", "diff", "feature~login@main.json"));
});

// --- output goldens ---

let n = 0;
function msg(author: "you" | "agent", text: string, round: number): Message {
  return { id: `m_${(n++).toString(16).padStart(8, "0")}`, author, text, createdAt: "2026-01-01T00:00:00.000Z", status: "sent", mentionsAgent: false, round };
}
function th(id: string, anchor: Anchor | null, messages: Message[], extra: Partial<Thread> = {}): Thread {
  return { id, anchor, state: "open", lost: false, messages, ...extra };
}

const SUBJECT = diffSubject("feature/login (changes since main)", "roast diff main");

test("diff round output: the design's example", () => {
  const state: ReviewState = {
    version: 1,
    file: "feature~login@main",
    diff: { target: { kind: "base", ref: "main" }, branch: "feature/login" },
    round: 3,
    finished: false,
    threads: [
      th("c_5e6f", { quote: "retry(3, backoff)", startLine: 40, endLine: 40, path: "src/retry.ts", side: "old" }, [
        msg("you", "We still need the retry somewhere.", 2),
      ]),
      th("c_1a2b", { quote: "if (!user) return null;", startLine: 12, endLine: 14, path: "src/app.ts", side: "new" }, [
        msg("agent", "Now throws AuthError instead.", 1),
        msg("you", "Good. Add a test for it.", 2),
      ]),
      th("c_3c4d", { quote: "", startLine: 0, endLine: 0, path: "src/db.ts" }, [msg("you", "Why is this file in the diff at all?", 2)]),
      th("c_0a1b", null, [msg("you", "Split the logging refactor out of this change.", 2)]),
    ],
  };
  assert.equal(
    formatRound(state, 2, SUBJECT),
    `Review of feature/login (changes since main): round 2 submitted, 4 open threads

[c_0a1b] whole review
  you: Split the logging refactor out of this change.

[c_1a2b] src/app.ts:12-14 (new): "if (!user) return null;"
  agent: Now throws AuthError instead.
  you: Good. Add a test for it.

[c_3c4d] src/db.ts (whole file)
  you: Why is this file in the diff at all?

[c_5e6f] src/retry.ts:40 (old): "retry(3, backoff)"
  you: We still need the retry somewhere.

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the code, then run \`roast diff main\` again.`,
  );
});

test("diff round output: changed, lost, resolved; question, timeout, finished", () => {
  const anchor: Anchor = { quote: "if (!user)\n  return null;", startLine: 12, endLine: 13, path: "src/app.ts", side: "new" };
  const state: ReviewState = {
    version: 1,
    file: "feature~login@main",
    round: 3,
    finished: false,
    threads: [
      th("c_1a2b", anchor, [msg("agent", "Rewrote it.", 1), msg("you", "Better, but name the error.", 2)], { changed: true }),
      th("c_9999", { ...anchor, path: "src/gone.ts" }, [msg("you", "Keep this file.", 2)], { lost: true, state: "resolved", resolvedBy: "you" }),
      th("c_7777", { ...anchor, path: "src/reverted.ts" }, [msg("you", "Old note.", 1)], { lost: true }),
    ],
  };
  assert.equal(
    formatRound(state, 2, SUBJECT),
    `Review of feature/login (changes since main): round 2 submitted, 2 threads

[c_1a2b] changed, was src/app.ts:12-13 (new): "if (!user) return null;"
  agent: Rewrote it.
  you: Better, but name the error.

[c_9999] lost, was src/gone.ts:12-13 (new): "if (!user) return null;" (resolved)
  you: Keep this file.

Lost: 1 open thread's file left the diff. Reply to say why, or ask.
[c_7777] lost, was src/reverted.ts:12-13 (new): "if (!user) return null;"

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the code, then run \`roast diff main\` again.`,
  );
  assert.equal(
    formatQuestion(th("c_0a1b", null, [msg("you", "@agent why this approach?", 3)]), SUBJECT),
    `Question on feature/login (changes since main): answer now, don't edit the code

[c_0a1b] whole review
  you: @agent why this approach?

Next: reply with \`roast reply c_0a1b "..."\`, then run \`roast diff main\` to keep waiting.`,
  );
  assert.equal(formatTimeout(SUBJECT), "Nothing new on feature/login (changes since main) yet: run `roast diff main` again to keep waiting.");
  assert.equal(
    formatFinished(SUBJECT),
    "The review of feature/login (changes since main) is finished: every thread is resolved. Carry on with your task.",
  );
});

test("createThread takes the diff validator", () => {
  const state: ReviewState = { version: 1, file: "x@main", round: 1, finished: false, threads: [] };
  const { thread } = createThread(state, { path: "src/app.ts", side: "old", startLine: 12, endLine: 12, quote: "" }, "Why drop the retry?", (a) =>
    validateDiffAnchor(a, FILES),
  );
  assert.equal(thread.anchor!.quote, "retry(3, backoff);");
  assert.deepEqual(thread.anchor!.context, { before: ["const a = 1;", "const b = 2;"], after: ["const c = 3;", "const d = 4;"] });
});
