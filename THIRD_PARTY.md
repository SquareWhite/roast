# Third-party code

roast copies and adapts parts of [Plannotator](https://github.com/backnotprop/plannotator), dual-licensed under MIT OR Apache-2.0. Each copied or adapted file names its Plannotator source in a header.

| roast file | Plannotator source |
| --- | --- |
| `ui/src/lib/markdown.ts` | `packages/ui/utils/parser.ts` (block parser, list numbering, `codeDocumentBlocks`: a code file as one code block), cut down |
| `ui/src/lib/anchor.ts` | `packages/ui/hooks/useAnnotationHighlighter.ts` (quote search, nearest copy, restore report) and `packages/editor/restoredAnchors.ts`, reworked onto a plain-text model |
| `ui/src/components/CodeView.tsx` | `packages/ui/components/CodeSnippetPreview.tsx` (row per line, unselectable number cell, marked rows), rewritten for highlight.js and gutter comments |
| `ui/src/lib/highlight.ts` (fence labels) | `packages/ui/utils/codeHighlight.ts` (fence label aliases; unlabelled or unknown fences stay plain, no auto-detect), rewritten for highlight.js |
| `ui/src/components/marks/types.ts` | `packages/ui/components/ImageAnnotator/types.ts` (tools, strokes, colours), cut down; adds the box tool |
| `ui/src/components/marks/render.ts` | `packages/ui/components/ImageAnnotator/utils.ts` (pen through perfect-freehand, arrow, circle); adds the box and mark bounds |
| `ui/src/components/marks/history.ts` | `packages/ui/components/ImageAnnotator/strokeHistory.ts` (record, undo), cut down; adds moving a mark (undo takes it back) |
| `ui/src/lib/popover.ts` | `packages/ui/components/CommentPopover.tsx` (`computeCommentPopoverPosition`: below the anchor, flipped above, kept in bounds) and `packages/ui/hooks/useIsMobile.ts` (a matchMedia hook), cut down |
| `ui/src/lib/submitKey.ts` | `packages/ui/utils/commentSubmitKey.ts` (which key sends, IME composition), cut down: Enter always sends |
| `ui/src/components/ThreadsDrawer.tsx` | `packages/ui/components/AnnotationPanel.tsx` (the mobile panel: backdrop, panel fixed to the right edge, close button), cut down |
| `ui/src/components/marks/Toolbar.tsx` | `packages/ui/components/ImageAnnotator/Toolbar.tsx` (tool buttons, swatches, undo, icons), cut down; adds box and text tools |
| `ui/src/components/PagedView.tsx` (stroke input, picture compositing) | `packages/ui/components/ImageAnnotator/Canvas.tsx` and `index.tsx`, adapted onto PDF pages and images |
| `ui/src/components/DiffBits.tsx` | `packages/ui/utils/fileStatusLetter.ts` and `ChangeTypeLetter`/`DiffCounts` in `packages/ui/components/DiffFileTree.tsx` (status letters, +/− counts), `TruncatedPath` in `packages/review-editor/components/FileRowBits.tsx`, `HeaderTotals.tsx` and `BinaryFileNotice.tsx`, cut down and restyled |
| `ui/src/lib/gutterDrag.ts` | The gutter pick first written in `ui/src/components/CodeView.tsx` (from `packages/ui/components/CodeSnippetPreview.tsx`), pulled out so the diff view shares it |
| `src/diff/files.ts` | `packages/core/diff-files.ts` (`parseDiffToFiles`, `countPatchChanges`, `diffHunkLines`), cut down; hunks keep their function-context header |
| `src/diff/paths.ts` | `packages/core/diff-paths.ts` (`unquoteGitPath`, `parseDiffGitHeader`, the path-line parsers, `isContentlessBinaryPatch`), cut down |
| `src/diff/anchor.ts` | `packages/ui/utils/codeAnnotationAnchor.ts` (`patchSideLines`, `readAnchor`, `anchorStillMatches`); roast adds moving a thread when the match is unique |
| `src/diff/git.ts` | `packages/shared/review-core.ts` (`GIT_COLOR_FREE_ARGS`, `getDefaultBranch`, the `since-base`, `uncommitted` and `staged` cases of `runGitDiff`, `getWorkingTreeDiffFromBase`, untracked-file diffs, `removeTrackedDeletions`, `getEmptyTreeSha`), cut down to plain git |
| `src/diff/target.ts` (`parsePRUrl`) | `packages/shared/pr-types.ts` (the GitHub branch of `parsePRUrl`) |
| `src/diff/session.ts` (`prBranches`) | `packages/shared/pr-github.ts` (the `gh pr view --json` call from `fetchGhPR`), cut down to the two branch names |

## Bundled libraries

The tab bundles these into `dist/ui/assets/` (and so `plugin/lib/ui/`). `ui/public/THIRD_PARTY_LICENSES.txt` ships next to the build with their licence texts.

| Library | Licence | Used for |
| --- | --- | --- |
| [pdf.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`), Copyright Mozilla Foundation | Apache-2.0 | Rendering PDF pages and their text layer, loaded only for PDF reviews. The text layer styles in `ui/src/styles.css` are adapted from its `web/pdf_viewer.css`. |
| [highlight.js](https://github.com/highlightjs/highlight.js), Copyright (c) 2006 Ivan Sagalaev | BSD-3-Clause | Syntax highlighting in code files and markdown fences (licence text below) |
| [perfect-freehand](https://github.com/steveruizok/perfect-freehand), Copyright (c) 2021 Stephen Ruiz Ltd | MIT | Pen marks on PDF pages and images |

## highlight.js

The tab bundles [highlight.js](https://github.com/highlightjs/highlight.js) (core and the languages `ui/src/lib/highlight.ts` registers) for syntax highlighting in code files and markdown fences. Its licence:

```text
BSD 3-Clause License

Copyright (c) 2006, Ivan Sagalaev.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

* Neither the name of the copyright holder nor the names of its
  contributors may be used to endorse or promote products derived from
  this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
