# Code review in roast

Nov 24, 2026 · SquareWhite · Status: accepted (open questions took the recommended answers)

PRD item 4: comments on diffs and pull requests. The loop stays as it is (comment, @agent, Submit, the agent replies, edits and resolves, round after round). What changes: roast shows a set of changes instead of one file, and a comment points at lines on one side of one file's diff.

## What you see

- A **Files** panel floating top left: the changed files as a tree (folders first, as Plannotator's), each file's open threads, a tick for a viewed file, and "N of M viewed" at its foot. Click a file to jump to it. It folds to a button; on a phone it opens from the dock. On a wide screen the diff starts right of it.
- Every file's diff below the next, full width, like "Files changed" on GitHub, in the tree's order. Each file has a sticky header: a chevron that folds it, its path with the file name bold, a new/deleted/renamed badge, `+12 −3`, its open threads, a Comment button for the whole file, and a **Viewed** tick that folds it.
- **Split** (old left, new right, a rule between them, hatched filler where a side has no line) or **Unified** (interleaved), from the dock, remembered per viewer. A phone always shows Unified.
- **Long lines** stay on one line by default and scroll sideways: in Split each side on its own (rows stay level), in Unified the file as one; the line numbers and the thread cards don't move. **Wrap lines** in the dock wraps them instead, remembered per viewer. A phone wraps until you choose. Hunk headers run across both sides. A removed line and the added line that replaced it get **word-level highlights** (a small token diff, `lib/wordDiff.ts`) over the syntax colours; a line rewritten past recognition gets none.
- Click or drag in the gutter to comment on lines, as in a code file. A drag on removed lines comments on the old side; on added or unchanged lines, the new side. Selecting text works too (in Split, a selection keeps to the side it starts on).
- Threads show as **cards under their last line** (in Split, under their side), and a file's whole-file threads at its top: the messages, Reply and Resolve. A resolved one folds to a line. The threads panel lists them too, grouped by file. A thread whose code the agent changed moves to a "Code changed" section, with the lines you commented on quoted; it has no card, so picking it opens the popover by the code as it is now.
- The dock: previous / next file with "2 / 4", Split | Unified, Wrap lines, next open thread (N), and a comment on the whole change. A file step or a click in the tree brings that file's header to the top, also in a diff shorter than the screen.
- **Viewed** is per viewer (localStorage), kept under the file's path and a hash of its patch: when the agent changes the file, the tick goes.
- A header line naming what you review: `feature/login: changes since main`.

## The CLI

```text
roast diff [<base> | --uncommitted | --staged | <pr-url>] [--timeout <seconds>]
```

| Form | Compares | Git |
| --- | --- | --- |
| `roast diff` | Everything a pull request would show if you pushed now: committed, staged, unstaged and untracked | `merge-base <default> HEAD`, then `diff <that>` to the working tree, plus `ls-files --others --exclude-standard` |
| `roast diff <base>` | The same, against another branch or commit | as above with `<base>` |
| `roast diff --uncommitted` | Only what isn't committed yet, untracked files included | `diff HEAD` plus untracked |
| `roast diff --staged` | Only the index | `diff --staged` |
| `roast diff <pr-url>` | A GitHub pull request whose branch you have checked out: like `roast diff <its base>` | `gh pr view <url> --json baseRefName,headRefName` |

The default branch comes from `origin/HEAD`, then `origin/main`, `main`, `origin/master`, `master`, as in Plannotator. Without a branch to compare against, `roast diff` falls back to `--uncommitted`. Every git call runs with `--no-pager --no-ext-diff -c color.ui=never -c color.diff=never` and `--end-of-options` before a ref, so the user's git config can't colour or redirect the output.

`roast diff` refuses an empty diff (`nothing to review: no changes since main`) and a PR whose branch isn't checked out (`check it out first: gh pr checkout 123`). `roast reply` stays as it is.

## What the agent receives

The same plain text as for files. The first line names the branch and the comparison; thread headers name the file, the lines and the side.

```text
Review of feature/login (changes since main): round 2 submitted, 4 open threads

[c_0a1b] whole review
  you: Split the logging refactor out of this change.

[c_1a2b] src/app.ts:12-14 (new): "if (!user) return null;"
  agent: Now throws AuthError instead.
  you: Good. Add a test for it.

[c_3c4d] src/db.ts (whole file)
  you: Why is this file in the diff at all?

[c_5e6f] src/retry.ts:40 (old): "retry(3, backoff)"
  you: We still need the retry somewhere.

Next: reply to each thread with `roast reply <id> "..."`, add `--resolve` when you did what it asked, edit the code, then run `roast diff main` again.
```

`(new)` lines count in the file as it is now, so the agent can open them straight away. `(old)` lines count in the base and point at code the diff removed. A thread whose code changed reads `[c_1a2b] changed, was src/app.ts:12-14 (new): "…"`; one whose file left the diff reads `[c_1a2b] lost, was src/app.ts:12-14 (new): "…"`. The `Next:` line repeats the exact `roast diff` form, so the next round compares the same thing.

## When the agent edits

A comment on code usually asks for a change to exactly those lines, so after a round most anchors no longer match. The next `roast diff` builds the diff again and re-attaches each thread, in the server, before it serves the tab.

**Live reload:** while `roast diff` waits, roast watches the working tree (one recursive watcher on macOS and Windows, events under `node_modules`, `.roast` and most of `.git` dropped; a poll every 2 s elsewhere). When `git status` and the changed files' signatures say something moved, it builds the same comparison again; a different diff goes to the open tab in place, its threads re-attached as below, and you stay on the same file and line.

The re-attach:

1. **Still there:** same file (following a rename), same side, same line numbers, and the lines and two lines of context on each side read the same. The thread stays.
2. **Moved:** the exact lines appear once elsewhere on the same side of the same file, or more than once but only one place has matching context. The thread moves there.
3. **Changed:** the file is still in the diff but the lines are gone. The thread keeps its old anchor and goes to "Code changed". You see what you commented on and judge the new code yourself.
4. **Lost:** the file left the diff (the agent reverted it). Listed as lost, as today.

Plannotator only does steps 1 and 3: it marks a comment outdated and never moves it, because it posts comments to GitHub on exact lines. roast moves a thread when the match leaves no doubt, as it does for markdown quotes.

Old-side threads rarely move: the agent's edits don't change the base. They break only when the base moves (a rebase, a new `main`).

## Where review history lives

The `.roast/<basename>.json` scheme keys on one file. A diff has no file, so roast keys it on the repository, the branch and the comparison:

```text
<repo root>/.roast/diff/feature~login@main.json
<repo root>/.roast/diff/feature~login@uncommitted.json
<repo root>/.roast/diff/feature~login@staged.json
<repo root>/.roast/diff/detached-1a2b3c4@main.json
```

`/` in a branch name becomes `~`; a detached HEAD uses its short commit. A pull request uses its base: `feature~login@main.json`. The port comes from this path, as it comes from the file path today, so the tab reconnects across rounds. `roast reply` looks in the repository's `.roast/diff/` as well as the folders it searches today. Each worktree has its own root, so parallel agents don't share a review.

## What we copy and what we write

From Plannotator (`MIT OR Apache-2.0`, headers and `THIRD_PARTY.md` as usual):

| Plannotator source | LOC | roast takes |
| --- | --- | --- |
| `packages/core/diff-files.ts` | 267 | `parseDiffToFiles`, `countPatchChanges`, `diffHunkLines`: a patch into files and hunks. No dependencies. Copy nearly whole |
| `packages/core/diff-paths.ts` | 312 | `parseDiffGitHeader`, `unquoteGitPath` and the path parsers (about 170). Drop the oversized and image stubs |
| `packages/ui/utils/codeAnnotationAnchor.ts` | 274 | `patchSideLines`, `captureAnchor`, `anchorStillMatches`: steps 1 and 3 above. roast adds step 2 |
| `packages/shared/review-core.ts` | 2,950 | About 350: `getDefaultBranch`, the `since-base`, `uncommitted` and `staged` cases of `runGitDiff`, `getWorkingTreeDiffFromBase`, the untracked-file diffs (`git diff --no-index`), `removeTrackedDeletions`, `GIT_COLOR_FREE_ARGS`. Drop jj, GitButler, Perforce, worktrees, file identities and size limits |
| `packages/shared/pr-types.ts`, `pr-github.ts` | 911, 1,291 | The GitHub branch of `parsePRUrl` (about 15) and the `gh pr view --json` call from `fetchGhPR` (about 20) |

Left behind: the review app (`packages/review-editor/App.tsx`, 6,884 lines), `DiffViewer.tsx` (1,371), `AllFilesCodeView.tsx` (4,678), `FileTree.tsx` (856, on a patched `@pierre/trees`), the annotation toolbar, worker pool, themes, drafts (`review-draft.ts`), AI, call flow, the forge providers and the feedback export (`utils/exportFeedback.ts`, 580: markdown sections per file; roast keeps its own thread format and borrows only the `(old)`/`(new)` wording).

roast writes: `roast diff` and the target parsing; the git module above as one file; the re-attach step 2; the state path and `roast reply` lookup; `DiffView.tsx` (hunk rows on top of `CodeView`'s gutter drag and `highlight.js`) and the file list; the server's diff endpoints; the new headers in `format.ts`; a "Diffs" section in `SKILL.md`.

**Dependency.** No new one. Plannotator draws diffs with `@pierre/diffs` (Apache-2.0, React components `FileDiff` and `CodeView` with `diffStyle: 'split' | 'unified'`, line selection, `lineAnnotations` with `side: 'additions' | 'deletions'`). Plannotator's patch to it is 15 lines and only lets a partial diff render without a file loader; roast wouldn't need it. But the package is 11.8 MB unpacked, brings Shiki (a second highlighter next to `highlight.js`), four `@pierre/*` packages and a worker pool, and the repo rules keep diff viewers out. A unified view on top of `CodeView` costs a few hundred lines and reuses gutter comments as they are. For highlighting across hunks, the tab fetches both sides of a file in full and highlights them whole.

## Contract changes in `src/shared/`

```ts
// types.ts
export type DiffSide = "old" | "new";

/** What `roast diff` compares. Saved with the review so the next round compares the same thing. */
export type DiffTarget =
  | { kind: "base"; ref: string } // merge-base(ref, HEAD) to the working tree, untracked included
  | { kind: "uncommitted" } // HEAD to the working tree, untracked included
  | { kind: "staged" } // HEAD to the index
  | { kind: "pr"; url: string; ref: string }; // a checked-out GitHub PR: "base" with the PR's base branch

export interface Anchor {
  // …existing fields. For a diff: `quote` holds the exact anchored lines joined by "\n"
  // ("" for a whole-file comment); startLine/endLine count on `side` (0 for a whole-file comment).
  /** Diffs: the repo-relative path (the old path for a deleted file). */
  path?: string;
  /** Diffs, line comments: the side the lines count on. */
  side?: DiffSide;
  /** Diffs, line comments: up to two lines before and after on the same side, null outside the hunk. */
  context?: { before: (string | null)[]; after: (string | null)[] };
}

export interface ReviewState {
  // …existing fields. For a diff, `file` is the state's name (`feature~login@main`).
  /** Diffs only: what to compare, and on which branch (a short commit when detached). */
  diff?: { target: DiffTarget; branch: string };
}
```

```ts
// fileKinds.ts
export type FileKind = "markdown" | "code" | "pdf" | "image" | "diff"; // fileTypeFor never returns "diff"

// api.ts
export interface DiffFile {
  path: string;
  oldPath?: string;
  status: "added" | "deleted" | "renamed" | "modified";
  additions: number;
  deletions: number;
  /** This file's part of the unified diff, from its `diff --git` line. "" when binary. */
  patch: string;
  binary: boolean;
  /** For highlighting, as in fileKinds.ts. */
  language?: string;
}

export interface StateResponse {
  // …existing fields. kind "diff": `text` is "".
  diff?: { label: string; files: DiffFile[] };
}

/** GET /api/diff/sides?path=<path>: both sides in full, for highlighting. null for a side that doesn't exist. 404 when binary or over 1 MB. */
export interface DiffSidesResponse {
  old: string | null;
  new: string | null;
}
```

The server re-attaches diff threads when `roast diff` starts. The tab never sends `anchor` or `lost` for a diff. `STATE_VERSION` stays 1: every new field is optional, and file reviews don't change.

## Not in this step

- Expanding context past a hunk, and comments on lines outside the diff.
- Suggested code (Plannotator's `suggestedCode` and `originalCode`): PRD item 6.
- Posting comments to GitHub, reviewing a PR without checking it out, GitLab and Bitbucket.
- One commit at a time, jj and other version control.
- Images and other binary files: listed with their status, not drawn.
- A whitespace toggle, rendered markdown diffs. (Split view and Viewed ticks came with the full-screen view, phase B.)

## Open questions

- **Default comparison:** `roast diff` with no argument shows everything since the default branch (Plannotator's default). The other choice: only uncommitted changes, which is what the agent just did but hides its earlier commits.
  Recommended: everything since the default branch, falling back to uncommitted when there's no branch to compare against.
- **Diff view:** write a small unified view on `CodeView`, or take `@pierre/diffs` (split view and polish for free, plus Shiki and 12 MB)?
  Recommended: write our own unified view; look at `@pierre/diffs` again if split view becomes a must.
- **Pull requests:** only checked-out PRs, and replies stay local, or also post your comments to GitHub when the review finishes?
  Recommended: checked-out only and local only for now; posting to GitHub is a separate step with its own Submit rules.
- **Changed threads:** when the agent rewrites the lines you commented on, should roast show the new lines next to your old quote, or just the quote?
  Recommended: just the quote, with a link that scrolls to the same spot in the new diff.
