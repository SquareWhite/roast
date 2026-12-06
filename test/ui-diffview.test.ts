// The diff view's pieces (phase B): word-level highlights in a changed pair
// (ui/src/lib/wordDiff.ts), split rows and their filler (diffModel.ts), where
// inline thread cards go, the file tree's order (diffTree.ts), and the Viewed
// ticks, layout and Wrap lines kept per viewer (diffPrefs.ts), the room after
// the last file and the wheel's sideways part (diffScroll.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Anchor, Thread } from "../src/shared/types.ts";
import { diffRows, diffSpans, inlineThreads, pairRows, showsInline, splitRows, wholeFileAnchor, type DiffRow, type SplitRow } from "../ui/src/lib/diffModel.ts";
import { hashText, loadLayout, loadViewed, loadWrap, saveLayout, saveViewed, saveWrap, viewedKey, VIEWED_KEY, VIEWED_MAX, WRAP_KEY, type PrefStore } from "../ui/src/lib/diffPrefs.ts";
import { tailRoom, wheelDx } from "../ui/src/lib/diffScroll.ts";
import { fileTree, inTreeOrder, treeRows } from "../ui/src/lib/diffTree.ts";
import { markPieces, tokens, wordDiff } from "../ui/src/lib/wordDiff.ts";

// --- word-level diff

const marked = (line: string, ranges: [number, number][]) => ranges.map(([a, b]) => line.slice(a, b));

test("tokens: words, runs of white space, single other characters", () => {
  assert.deepEqual(tokens("  const [a, b2] = f_x();"), ["  ", "const", " ", "[", "a", ",", " ", "b2", "]", " ", "=", " ", "f_x", "(", ")", ";"]);
  assert.deepEqual(tokens("é café"), ["é", " ", "café"]);
});

test("a changed pair marks only the words that changed", () => {
  const a = "  const [digest, setDigest] = useState(true);";
  const b = "  const [digest, setDigest] = useState(user.digest);";
  const d = wordDiff(a, b)!;
  assert.deepEqual(marked(a, d.old), ["true"]);
  assert.deepEqual(marked(b, d.new), ["user.digest"], "neighbouring tokens merge into one mark");
});

test("changed words with only white space between them make one mark", () => {
  const a = '    return fetch("/api/settings", { method: "POST" });';
  const b = '    const res = await fetch("/api/settings", { method: "POST" });';
  const d = wordDiff(a, b)!;
  assert.deepEqual(marked(a, d.old), ["return"]);
  assert.deepEqual(marked(b, d.new), ["const res = await"]);
});

test("an addition on one side only marks nothing on the other", () => {
  const a = "      <button onClick={save}>Save</button>";
  const b = "      <button onClick={save} disabled={!dirty}>Save</button>";
  const d = wordDiff(a, b)!;
  assert.deepEqual(d.old, []);
  assert.deepEqual(marked(b, d.new), ["disabled={!dirty}"]);
});

test("no word marks for the same line, a rewritten line, or white space alone", () => {
  assert.equal(wordDiff("a = 1;", "a = 1;"), null);
  assert.equal(wordDiff("return total(costs);", "throw new Error(`no ${path}`);"), null, "too different");
  assert.equal(wordDiff("a  = 1;", "a = 1;"), null, "white space only");
  assert.equal(wordDiff("x".repeat(10), ""), null);
});

test("too many tokens: no word diff", () => {
  const a = Array.from({ length: 300 }, (_, i) => `a${i}`).join(" ");
  const b = Array.from({ length: 300 }, (_, i) => `b${i}`).join(" ");
  assert.equal(wordDiff(a, b), null);
});

test("marks laid over syntax pieces cut them at the edges and wrap the marked parts", () => {
  const pieces = [
    { text: "  ", classes: [] },
    { text: "const", classes: ["hljs-keyword"] },
    { text: " x = ", classes: [] },
    { text: "true", classes: ["hljs-literal"] },
    { text: ";", classes: [] },
  ];
  const out = markPieces(pieces, [[12, 16]]);
  assert.equal(out.map((p) => p.text).join(""), "  const x = true;", "the text reads the same");
  assert.deepEqual(out.filter((p) => p.classes[0] === "diff-word"), [{ text: "true", classes: ["diff-word", "hljs-literal"] }]);
  const across = markPieces(pieces, [[4, 10]]);
  assert.deepEqual(
    across.filter((p) => p.classes[0] === "diff-word").map((p) => [p.text, p.classes]),
    [
      ["nst", ["diff-word", "hljs-keyword"]],
      [" x ", ["diff-word"]],
    ],
  );
  assert.equal(across.map((p) => p.text).join(""), "  const x = true;");
  assert.deepEqual(markPieces(pieces, []), pieces);
});

// --- split rows

const PATCH = [
  "diff --git a/src/f.ts b/src/f.ts",
  "--- a/src/f.ts",
  "+++ b/src/f.ts",
  "@@ -1,7 +1,8 @@",
  " one",
  "-two",
  "-three",
  "+TWO",
  "+THREE",
  "+FOUR",
  "+FIVE",
  " six",
  "-seven",
  "-eight",
  "+EIGHT",
  " nine",
  "@@ -20,1 +22,2 @@ tail",
  "+new",
  " twenty",
  "",
].join("\n");

/** A split row as "left | right": each side's text, "~" for filler, the hunk label for a hunk. */
function show(rows: DiffRow[], split: SplitRow[]): string[] {
  const side = (i: number | null) => (i === null ? "~" : (rows[i] as { text: string }).text);
  return split.map((s) => (s.kind === "hunk" ? (rows[s.row] as { label: string }).label : `${side(s.left)} | ${side(s.right)}`));
}

test("split rows: context on both sides, pairs side by side, filler where a side runs out", () => {
  const rows = diffRows(PATCH)!;
  assert.deepEqual(show(rows, splitRows(rows)), [
    "@@ -1,7 +1,8 @@",
    "one | one",
    "two | TWO",
    "three | THREE",
    "~ | FOUR",
    "~ | FIVE",
    "six | six",
    "seven | EIGHT",
    "eight | ~",
    "nine | nine",
    "@@ -20,1 +22,2 @@ tail",
    "~ | new",
    "twenty | twenty",
  ]);
});

test("split rows keep every row once on its side, in order", () => {
  const rows = diffRows(PATCH)!;
  const split = splitRows(rows);
  const left = split.flatMap((s) => (s.kind === "line" && s.left !== null ? [s.left] : []));
  const right = split.flatMap((s) => (s.kind === "line" && s.right !== null ? [s.right] : []));
  const lines = rows.flatMap((r, i) => (r.kind === "hunk" ? [] : [{ r, i }]));
  assert.deepEqual(left, lines.filter(({ r }) => r.kind !== "add").map(({ i }) => i));
  assert.deepEqual(right, lines.filter(({ r }) => r.kind !== "del").map(({ i }) => i));
  for (const s of split) if (s.kind === "line" && s.left !== null && s.right !== null && s.left !== s.right) assert.equal(rows[s.left]!.kind, "del");
});

test("pairs: the k-th removed line with the k-th added one, both ways", () => {
  const rows = diffRows(PATCH)!;
  const text = (i: number) => (rows[i] as { text: string }).text;
  const pairs = [...pairRows(rows)].filter(([a]) => rows[a]!.kind === "del").map(([a, b]) => `${text(a)}→${text(b)}`);
  assert.deepEqual(pairs, ["two→TWO", "three→THREE", "seven→EIGHT"]);
  const p = pairRows(rows);
  for (const [a, b] of p) assert.equal(p.get(b), a);
});

// --- inline cards

function thread(id: string, anchor: Anchor | null, extra: Partial<Thread> = {}): Thread {
  return { id, anchor, state: "open", lost: false, messages: [{ id: `m_${id}`, author: "you", text: "x", createdAt: "2026-01-01T00:00:00Z", status: "draft", mentionsAgent: false }], ...extra };
}
const line = (path: string, side: "old" | "new", a: number, b = a): Anchor => ({ quote: "q", startLine: a, endLine: b, path, side });

test("inline cards go under a thread's last row on its side; whole-file ones at the top; changed and lost ones don't", () => {
  const rows = diffRows(PATCH)!;
  const at = (side: "old" | "new", n: number) => rows.findIndex((r) => r.kind !== "hunk" && (side === "old" ? r.kind !== "add" && r.oldLine === n : r.kind !== "del" && r.newLine === n));
  const ts = [
    thread("c_new", line("src/f.ts", "new", 2, 4)),
    thread("c_old", line("src/f.ts", "old", 2, 3)),
    thread("c_file", wholeFileAnchor("src/f.ts")),
    thread("c_chg", line("src/f.ts", "new", 1), { changed: true }),
    thread("c_lost", line("src/f.ts", "new", 1), { lost: true }),
    thread("c_other", line("x.ts", "new", 1)),
  ];
  const got = inlineThreads(rows, "src/f.ts", ts);
  assert.deepEqual([...got.after].map(([i, list]) => [i, list.map((t) => t.id)]), [
    [at("new", 4), ["c_new"]],
    [at("old", 3), ["c_old"]],
  ]);
  assert.deepEqual(got.file.map((t) => t.id), ["c_file"]);
  assert.equal(showsInline(ts[3]), false);
  assert.equal(showsInline(ts[4]), false);
  assert.equal(showsInline(thread("c_all", null)), false, "the whole review isn't in a file");
});

// --- the file tree

test("the tree: folders first, single-folder chains merged, a lone root unwrapped; its order drives the page and the threads", () => {
  const files = [{ path: "README.md" }, { path: "src/settings/SettingsForm.tsx" }, { path: "src/api.ts" }, { path: "src/ui/Toast.tsx" }, { path: "src/ui/Button.tsx" }];
  const rows = treeRows(fileTree(files)).map((n) => `${"  ".repeat(n.depth)}${n.name}${n.type === "folder" ? "/" : ""}`);
  assert.deepEqual(rows, ["src/", "  settings/", "    SettingsForm.tsx", "  ui/", "    Button.tsx", "    Toast.tsx", "  api.ts", "README.md"]);
  assert.deepEqual(inTreeOrder(files).map((f) => f.path), ["src/settings/SettingsForm.tsx", "src/ui/Button.tsx", "src/ui/Toast.tsx", "src/api.ts", "README.md"]);
  assert.deepEqual(treeRows(fileTree([{ path: "a/b/c/x.ts" }, { path: "a/b/c/y.ts" }])).map((n) => n.name), ["x.ts", "y.ts"], "one folder of files: unwrapped");
  assert.deepEqual(treeRows(fileTree([{ path: "a/b/x.ts" }, { path: "a/c.ts" }])).map((n) => n.name), ["a", "b", "x.ts", "c.ts"], "a root folder holding a folder stays");
  assert.deepEqual(treeRows(fileTree([{ path: "a/b/x.ts" }, { path: "c.ts" }])).map((n) => n.name), ["a/b", "x.ts", "c.ts"], "a folder holding one folder merges into it");
  // The Threads list sorts by file in the same order.
  const threads = [thread("c_readme", line("README.md", "new", 1)), thread("c_api", line("src/api.ts", "new", 1))];
  const spans = diffSpans(threads, files);
  assert.ok(spans.get("c_api")!.start < spans.get("c_readme")!.start);
});

// --- kept per viewer

function memoryStore(): PrefStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

test("a Viewed key is the path and a hash of the patch: a changed patch un-ticks", () => {
  const patch = "@@ -1 +1 @@\n-a\n+b\n";
  assert.equal(viewedKey("src/a.ts", patch), viewedKey("src/a.ts", patch), "stable");
  assert.notEqual(viewedKey("src/a.ts", patch), viewedKey("src/a.ts", patch.replace("+b", "+c")), "same length, other text");
  assert.notEqual(viewedKey("src/a.ts", patch), viewedKey("src/b.ts", patch), "another path");
  assert.notEqual(hashText("ab"), hashText("ba"));
  assert.match(hashText(""), /^[0-9a-z]+\.0$/);
});

test("Viewed ticks are saved, un-ticked, capped; bad or missing storage forgets quietly", () => {
  const s = memoryStore();
  assert.deepEqual(loadViewed(s), []);
  saveViewed("a", true, s);
  saveViewed("b", true, s);
  saveViewed("a", true, s);
  assert.deepEqual(loadViewed(s), ["b", "a"], "a tick again moves it to the newest");
  saveViewed("b", false, s);
  assert.deepEqual(loadViewed(s), ["a"]);
  for (let i = 0; i < VIEWED_MAX + 5; i++) saveViewed(`k${i}`, true, s);
  const kept = loadViewed(s);
  assert.equal(kept.length, VIEWED_MAX);
  assert.equal(kept.at(-1), `k${VIEWED_MAX + 4}`, "the newest stay");
  s.data.set(VIEWED_KEY, "{not json");
  assert.deepEqual(loadViewed(s), []);
  const broken: PrefStore = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("full");
    },
  };
  assert.deepEqual(loadViewed(broken), []);
  assert.deepEqual(saveViewed("x", true, broken), ["x"]);
  assert.deepEqual(loadViewed(null), []);
});

test("Split or Unified is remembered; Split by default", () => {
  const s = memoryStore();
  assert.equal(loadLayout(s), "split");
  saveLayout("unified", s);
  assert.equal(loadLayout(s), "unified");
  saveLayout("split", s);
  assert.equal(loadLayout(s), "split");
  assert.equal(loadLayout(null), "split");
});

test("Wrap lines is remembered once chosen; unset until then; bad storage forgets quietly", () => {
  const s = memoryStore();
  assert.equal(loadWrap(s), null, "not chosen: the view picks (a phone wraps)");
  saveWrap(true, s);
  assert.equal(loadWrap(s), true);
  assert.equal(s.getItem(WRAP_KEY), "on");
  saveWrap(false, s);
  assert.equal(loadWrap(s), false);
  s.setItem(WRAP_KEY, "maybe");
  assert.equal(loadWrap(s), null);
  const broken: PrefStore = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("full");
    },
  };
  assert.equal(loadWrap(broken), null);
  assert.doesNotThrow(() => saveWrap(true, broken));
  assert.equal(loadWrap(null), null);
});

test("the room after the last file: enough for its top to reach the stage's top, none when it's tall", () => {
  // A 900 px stage; the last file is 200 px with 112 px of padding under it: 588 px more.
  assert.equal(tailRoom(900, 200 + 112), 588);
  // Exactly the stage's height under its top: nothing to add.
  assert.equal(tailRoom(900, 900), 0);
  // A long last file: no tail at all.
  assert.equal(tailRoom(900, 4000), 0);
  // Fractions round up, so the header can reach the top and not stop a pixel short.
  assert.equal(tailRoom(900.4, 300), 601);
  // A folded last file is just its header.
  assert.equal(tailRoom(700, 41 + 112), 547);
  // No stage yet, or nothing measured: nothing.
  assert.equal(tailRoom(0, 100), 0);
  assert.equal(tailRoom(900, Number.NaN), 0);
  assert.equal(tailRoom(900, -50), 900, "a negative measure counts as none under the top");
});

test("the wheel's sideways part: a sideways swipe, or Shift with a plain wheel; never a mostly-vertical move", () => {
  const w = (deltaX: number, deltaY: number, shiftKey = false, deltaMode = 0) => wheelDx({ deltaX, deltaY, shiftKey, deltaMode });
  assert.equal(w(40, 3), 40, "a trackpad swipe to the right");
  assert.equal(w(-25, 10), -25);
  assert.equal(w(5, 40), 0, "mostly vertical: the stage scrolls");
  assert.equal(w(0, 0), 0);
  assert.equal(w(0, 30, true), 30, "Shift + wheel (Windows, Linux)");
  assert.equal(w(30, 0, true), 30, "Shift + wheel (macOS turns it sideways itself)");
  assert.equal(w(3, 0, false, 1), 48, "lines");
  assert.equal(w(0, -1, true, 2), -400, "pages");
});
