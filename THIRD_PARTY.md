# Third-party code

roast copies and adapts parts of [Plannotator](https://github.com/backnotprop/plannotator), dual-licensed under MIT OR Apache-2.0. Each copied or adapted file names its Plannotator source in a header.

| roast file | Plannotator source |
| --- | --- |
| `ui/src/lib/markdown.ts` | `packages/ui/utils/parser.ts` (block parser, list numbering, `codeDocumentBlocks`: a code file as one code block), cut down |
| `ui/src/lib/slug.ts` | `packages/ui/utils/slugify.ts` (heading slugs, de-duplicated with `-1`, `-2`) and `packages/ui/utils/anchors.ts` (`decodeAnchorHash`); slugs follow GitHub's rules exactly |
| `ui/src/lib/anchor.ts` | `packages/ui/hooks/useAnnotationHighlighter.ts` (quote search, nearest copy, restore report) and `packages/editor/restoredAnchors.ts`, reworked onto a plain-text model |
| `ui/src/components/CodeView.tsx` | `packages/ui/components/CodeSnippetPreview.tsx` (row per line, unselectable number cell, marked rows), rewritten for highlight.js and gutter comments |
| `ui/src/lib/highlight.ts` (fence labels) | `packages/ui/utils/codeHighlight.ts` (fence label aliases; unlabelled or unknown fences stay plain, no auto-detect), rewritten for highlight.js |
| `ui/src/components/marks/types.ts` | `packages/ui/components/ImageAnnotator/types.ts` (tools, strokes, colours), cut down; adds the box tool |
| `ui/src/components/marks/render.ts` | `packages/ui/components/ImageAnnotator/utils.ts` (pen through perfect-freehand, arrow, circle); adds the box and mark bounds |
| `ui/src/components/marks/history.ts` | `packages/ui/components/ImageAnnotator/strokeHistory.ts` (record, undo), cut down; adds moving a mark (undo takes it back) |
| `ui/src/lib/popover.ts` | `packages/ui/components/CommentPopover.tsx` (`computeCommentPopoverPosition`: below the anchor, flipped above, kept in bounds) and `packages/ui/hooks/useIsMobile.ts` (a matchMedia hook), cut down |
| `ui/src/lib/submitKey.ts` | `packages/ui/utils/commentSubmitKey.ts` (which key sends, IME composition), cut down: Enter always sends |
| `ui/src/lib/submitShortcut.ts` | `packages/editor/App.tsx` ("Global keyboard shortcuts": one window listener for Mod+Enter that submits, leaving a confirm dialog alone); saving a comment box's text first, the repeat rule and the framed page's key are roast's |
| `ui/src/lib/contentZoom.ts` (the minus key) | `packages/ui/shortcuts/core.ts` (`matchesKeyToken`'s "-": the key, "_", or the Minus key); the zoom keys, the handlers and the text views' steps are roast's |
| `ui/src/lib/dockFit.ts` (shape) | `packages/ui/components/compactHeaderLayout.ts` (`resolveCompactHeaderGeometry`: a measured width resolved to a few named layouts, wide to narrow); the steps, the try-and-remember search and the placement are roast's |
| `ui/src/components/threads/ThreadsSheet.tsx` | `packages/ui/components/AnnotationPanel.tsx` (the mobile panel: backdrop, panel fixed to the right edge, close button), cut down |
| `ui/src/components/threads/ThreadCard.tsx` (replies) | `packages/ui/components/AnnotationPanel.tsx` (replies indented under the first message) |
| `ui/src/components/threads/Threads.tsx` (grouping) | `packages/ui/components/AnnotationPanel.tsx` (a heading per document, its cards under it); the tabs, drafts strip and resolved row are roast's |
| `ui/src/components/hud/ZoomDock.tsx` (controls) | `packages/ui/components/ImageLightbox.tsx` (the scale as a percentage beside Fit / Actual size) |
| `ui/src/components/marks/Toolbar.tsx` | `packages/ui/components/ImageAnnotator/Toolbar.tsx` (tool buttons, swatches, undo), cut down; adds the area, text and pan tools and Hide marks; drawn in roast's HUD tool dock (PDFs and images) |
| `ui/src/lib/toolKeys.ts` | `packages/ui/shortcuts/core.ts` (modifier rule, a letter on its physical key) and `packages/ui/components/ImageAnnotator/index.tsx` (keys kept out of inputs), cut down; the one key map every dock shares (the letters, each view's tools, Escape, Cmd/Ctrl+Z) is roast's |
| `ui/src/components/pdf/PdfView.tsx`, `PdfPage.tsx` (stroke input, marks canvas) | `packages/ui/components/ImageAnnotator/Canvas.tsx` and `index.tsx`, by way of roast's old page view, cut down to PDF pages; the zoom, page step, thumbnails and margin pins are roast's |
| `ui/src/lib/pdfView.ts` (wheel zoom) | `packages/ui/components/imageZoom.ts` (`wheelZoomFactor`, its sensitivity and cap, `wheelTravel`, `clampNumber`); the presets, current page and pin stacking are roast's |
| `ui/src/components/DiffBits.tsx` | `DiffCounts` in `packages/ui/components/DiffFileTree.tsx` (+/− counts), `packages/review-editor/components/HeaderTotals.tsx` and `BinaryFileNotice.tsx`, cut down and restyled |
| `ui/src/lib/diffTree.ts` | `packages/ui/utils/diffFileTree.ts` (`buildDiffFileTree`: folders first, single-folder chains merged, a lone root folder unwrapped; `getVisualFileOrder`), cut down |
| `ui/src/lib/wordDiff.ts` (`markPieces`) | `slicePieces` in `packages/ui/utils/codeDiffSegments.ts` (a line's colour runs cut at the diff's edges); the word diff itself is roast's (Plannotator uses the `diff` package) |
| `ui/src/lib/diffPrefs.ts` (`hashText`) | `packages/review-editor/utils/hashString.ts` (djb2 xor content hash), with the length added |
| `ui/src/components/FigureLightbox.tsx` | `packages/ui/components/ImageAnnotator/index.tsx` (annotate a picture in a full-screen layer, Escape to leave), on shadcn/ui's Dialog (Radix); the canvas is the image view's |
| `ui/src/lib/zoom.ts` | `packages/ui/components/imageZoom.ts` (a view as translate plus scale, Fit never above 1, zoom about a point, pan, the clamp that never loses the image, the wheel's travel and zoom factor); adds margins Fit keeps clear, 5%–800% limits, +/− levels |
| `ui/src/components/image/ImageView.tsx` (gestures) | `packages/ui/components/ImageZoomStage.tsx` (wheel latched to zoom or pan per gesture, Ctrl/⌘ + wheel and Safari's gesture events zoom about the pointer, two-finger pinch about the midpoint, the finger left behind keeps panning, eased jumps off under reduced motion); the marks are the PDF view's (above) |
| `ui/src/components/marks/area.ts` | `packages/ui/components/ImageAnnotator/Canvas.tsx` and `index.tsx` (the picture: the image, then its marks scaled to its own pixels); shared by the PDF and image views |
| `ui/src/components/ui/button.tsx` | `packages/ui/components/ui/button.tsx` (13px type, the variant set), on shadcn/ui's Button |
| `ui/src/components/ui/textarea.tsx` | `packages/ui/components/ui/textarea.tsx` (grows with its text), on shadcn/ui's Textarea |
| `ui/src/components/ui/tooltip.tsx` (timing) | `packages/ui/components/Tooltip.tsx` (150 ms to open, 400 ms skip), on shadcn/ui's Tooltip (Radix) |
| `ui/src/components/ui/popover.tsx` (surface, motion) | `packages/ui/components/Popover.tsx` (fade and scale from the anchor, 150 ms ease-out) |
| `ui/src/lib/gutterDrag.ts` | The gutter pick first written in `ui/src/components/CodeView.tsx` (from `packages/ui/components/CodeSnippetPreview.tsx`), pulled out so the diff view shares it |
| `src/diff/files.ts` | `packages/core/diff-files.ts` (`parseDiffToFiles`, `countPatchChanges`, `diffHunkLines`), cut down; hunks keep their function-context header |
| `src/diff/paths.ts` | `packages/core/diff-paths.ts` (`unquoteGitPath`, `parseDiffGitHeader`, the path-line parsers, `isContentlessBinaryPatch`), cut down |
| `src/diff/anchor.ts` | `packages/ui/utils/codeAnnotationAnchor.ts` (`patchSideLines`, `readAnchor`, `anchorStillMatches`); roast adds moving a thread when the match is unique |
| `src/diff/git.ts` | `packages/shared/review-core.ts` (`GIT_COLOR_FREE_ARGS`, `getDefaultBranch`, the `since-base`, `uncommitted` and `staged` cases of `runGitDiff`, `getWorkingTreeDiffFromBase`, untracked-file diffs, `removeTrackedDeletions`, `getEmptyTreeSha`), cut down to plain git |
| `src/diff/target.ts` (`parsePRUrl`) | `packages/shared/pr-types.ts` (the GitHub branch of `parsePRUrl`) |
| `src/diff/session.ts` (`prBranches`) | `packages/shared/pr-github.ts` (the `gh pr view --json` call from `fetchGhPR`), cut down to the two branch names |
| `ui/src/lib/markdown.ts` (`htmlBlockEnd`) | `packages/core/markdown-structure.ts` (`htmlBlockEndAt`: where a raw HTML block ends), cut down to CommonMark's types 1, 2, 6 and 7 |
| `ui/src/lib/inlineHtml.ts` | `packages/ui/utils/inlineHtmlTags.ts` (`matchInlineHtml`: inline tags drawn, unwrapped or dropped; same-name nesting) and `DROPPED_HTML_BLOCK_TAGS`/`isHtmlTagSpelling` from `packages/core/markdown-structure.ts`; adds `<br>`, `<img>`, `<a href>` and more inline tags |
| `ui/src/lib/htmlBlock.ts` (dropped tags) | `packages/core/markdown-structure.ts` (`DROPPED_HTML_BLOCK_TAGS`) |
| `ui/src/lib/sanitize.ts` | `packages/ui/utils/sanitizeHtml.ts` (the DOMPurify allowlist, a private instance), cut down: no markdown pass, no author colours, no media |
| `ui/src/lib/mermaid.ts` | `packages/ui/utils/mermaid.ts` (lazy runtime, `MERMAID_CONFIG`: strict security, the label pass, `secure` keys) and `packages/ui/utils/diagram-render.ts` (render, leftover clean-up, the svg re-sanitised into a detached fragment), cut down: Mermaid's `base` theme with roast's Atom One colours |
| `ui/src/lib/closeTab.ts` | `packages/ui/hooks/useAutoClose.ts` (`tryClose`: `window.close()`, then check `window.closed` to tell a refused close), cut down: no countdown setting, no native-window bridge |
| `ui/src/components/FinishedScreen.tsx` | `packages/ui/components/CompletionOverlay.tsx` (the full-page done screen: check badge, title, close-tab line), cut down and restyled |
| `ui/src/lib/cut.ts`, `ui/src/components/NewThread.tsx`, the `roast-cut` highlights in `ui/src/styles.css` | Plannotator's deletions: `AnnotationType.DELETION` in `packages/ui/types.ts`, the Delete button beside Comment in `packages/ui/components/AnnotationToolbar.tsx`, and the red strikethrough of `.annotation-highlight.deletion` in `packages/ui/theme.css`; roast adds an optional note |
| `ui/src/lib/thumbs.ts`, the 👍 button in `ui/src/components/NewThread.tsx` | The one-click 👍 "Looks good" label: `THUMBS_UP_LABEL` in `packages/ui/utils/quickLabels.ts` and its button in `packages/ui/components/AnnotationToolbar.tsx`, cut down: no label sets, colours or settings; roast makes it a draft comment and adds an optional note, as for a cut |
| `src/server/asset.ts` (response headers) | `packages/shared/local-image.ts` (`LOCAL_IMAGE_CSP`, nosniff, same-origin resource policy); the path rules are roast's |
| `src/server/htmlInject.ts` | `packages/shared/live-proxy-core.ts` (`createHtmlInjector`: one script tag after `<head>`, comment-aware, streaming), unchanged |
| `src/server/frame.ts` | `packages/shared/live-proxy-node.ts` (the node:http proxy: streaming injection, WebSocket handshake replayed over a raw socket) and `packages/shared/live-proxy-core.ts` (Host check, WebSocket Origin gate, `rewriteLoopbackLocation`, `isDocumentIntentRequest`, `applyHtmlFramingHeaders`, `isLoopbackHostname`), cut down: no tokens or port registry; the file mode and the down page are roast's |
| `ui/src/bridge/main.ts` | `packages/ui/components/html-viewer/bridge-script.ts` (parent and origin checks, a post per parent origin, the shadow-rooted overlay on `<html>`, `pushState`/`replaceState`/`popstate` as page changes, the restore ladder: anchored element, whole page, else unanchored; in Interact, a key goes to the tab only when the page didn't use it, as `offerUnusedEscape`/`offerStepKey` do), rewritten in TypeScript and cut down |
| `ui/src/components/WebDock.tsx` (tools, swatches, undo) | `packages/ui/components/ImageAnnotator/Toolbar.tsx`, through `ui/src/components/marks/Toolbar.tsx`; the back/forward/reload and path part, Interact and Hide marks are roast's |
| `ui/src/bridge/selector.ts` | `packages/ui/components/html-viewer/bridge-script.ts` (`semanticSelectorFor`, `buildAnchorSelector`, `isLikelyGeneratedClass`, `ANCHOR_IDENTITY_ATTRS`), no structural anchors |
| `ui/src/bridge/text.ts` | `packages/ui/hooks/useAnnotationHighlighter.ts` (whitespace-blind quote search); picking a copy by its surrounding text is roast's |
| `src/server/watch.ts` | `packages/shared/file-browser-watch-core.ts` (`getFileSignature`, `createExactFileWatchListener`: watch the parent folder so an atomic save counts, react when the stat signature moves; the debounce of `scheduleBroadcast`), cut down to plain `fs.watch` on folders; the slow poll is roast's |
| `src/diff/live.ts` | The idea of `createRepoChangeGate` in `packages/server/review-repo-watch.ts` (a watcher's events count only when a cheap signature of the tree moved); no code copied |
| `ui/src/lib/scrollAnchor.ts` | `packages/ui/utils/scrollAnchor.ts` (the reader's place as the first block at the top of the scroll box and its offset; restoring scrolls it back), with items named by their text, group and line instead of block ids |
| `ui/src/lib/contents.ts` | `packages/ui/utils/headingScrollSpy.ts` (`currentBinding`: the last heading above the activation line by binary search, the last heading at the document's end, the 80 px line and snap tolerance) and `packages/ui/utils/annotationHelpers.ts` (`buildTocHierarchy`, `getAnnotationCountBySection`), cut down: a section runs to the next listed heading; counts are open threads |
| `ui/src/components/hud/ResizeHandle.tsx` | `packages/ui/hooks/useResizablePanel.ts` (the drag on window listeners, one width per frame, committed on release, double-click to reset) and `packages/ui/components/ResizeHandle.tsx` (a thin track on hover, a wider grab zone), cut down: no snap-shut, imperative apply, tooltip or collapse button; the arrow keys and separator role are roast's |
| `ui/src/components/text/Contents.tsx` | `packages/ui/components/TableOfContents.tsx` (a flat list, depth by indent, a count beside each heading, a click scrolls to it), in roast's HUD FloatingPanel |
| `ui/src/styles.css` (the Atom One Light and Atom One Dark palettes) | `packages/ui/themes/one-light.css` and `one-dark-pro.css` (the colours as shadcn/ui tokens; One Light's muted text darkened to AA); roast derives its own surfaces, borders and states from them and darkens or lightens the colours that read under AA. The light tool dock's look (the popover surface with a hairline, a muted hover, a border-coloured rule, the primary for the pressed tool, a foreground ring round the picked swatch) follows `packages/ui/components/ImageAnnotator/Toolbar.tsx` |
| `ui/src/components/ThemeButton.tsx` (the sun and moon) | `packages/ui/components/ModeToggle.tsx` (a sun for light, a moon for dark), as lucide icons on a dock button that cycles System, Light and Dark instead of a menu; the choice's storage and the no-flash script are roast's |

## Bundled libraries

The tab bundles these into `dist/ui/assets/` (and so `plugin/lib/ui/`). `ui/public/THIRD_PARTY_LICENSES.txt` ships next to the build with their licence texts.

| Library | Licence | Used for |
| --- | --- | --- |
| [pdf.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`), Copyright Mozilla Foundation | Apache-2.0 | Rendering PDF pages and their text layer, loaded only for PDF reviews. The text layer styles in `ui/src/styles.css` are adapted from its `web/pdf_viewer.css`. |
| [highlight.js](https://github.com/highlightjs/highlight.js), Copyright (c) 2006 Ivan Sagalaev | BSD-3-Clause | Syntax highlighting in code files and markdown fences (licence text below). The syntax colours in `ui/src/styles.css` follow its `atom-one-light.css` and `atom-one-dark.css` styles (by Daniel Gamage): which class gets which colour |
| [shadcn/ui](https://github.com/shadcn-ui/ui), Copyright (c) 2023 shadcn | MIT | The component sources in `ui/src/components/ui/` (Button, Badge, Tooltip, Sheet, Alert Dialog, Collapsible, Toggle Group, Separator, Textarea, Kbd, Skeleton) and `cn()` in `ui/src/lib/utils.ts`, copied in and adapted, as shadcn/ui intends |
| [Radix Primitives](https://github.com/radix-ui/primitives) (`radix-ui`), Copyright (c) 2022 WorkOS | MIT | The behaviour under those components: focus, dismissal, keyboard, ARIA. Brings Floating UI (MIT), react-remove-scroll and aria-hidden (MIT), tslib (0BSD) |
| [class-variance-authority](https://github.com/joe-bell/cva), Copyright 2022 Joe Bell | Apache-2.0 | Component variants |
| [clsx](https://github.com/lukeed/clsx), Copyright (c) Luke Edwards | MIT | Class names (`cn()`) |
| [tailwind-merge](https://github.com/dcastil/tailwind-merge), Copyright (c) 2021 Dany Castillo | MIT | Class names (`cn()`): a later Tailwind class wins |
| [tw-animate-css](https://github.com/Wombosvideo/tw-animate-css), Copyright (c) 2025 Wombosvideo | MIT | Enter and exit animations (CSS only) |
| [perfect-freehand](https://github.com/steveruizok/perfect-freehand), Copyright (c) 2021 Stephen Ruiz Ltd | MIT | Pen marks on PDF pages, images and web pages (also in `roast-bridge.js`) |
| [DOMPurify](https://github.com/cure53/DOMPurify), Copyright Cure53 and other contributors | MPL-2.0 OR Apache-2.0 (used under Apache-2.0) | Sanitising raw HTML blocks and drawn diagrams in markdown docs |
| [Mermaid](https://github.com/mermaid-js/mermaid), Copyright (c) 2014 - 2022 Knut Sveidqvist | MIT | Drawing ```` ```mermaid ```` fences, loaded only when a doc has one (its own chunks in `assets/`). Brings d3 (ISC), d3-sankey (BSD-3-Clause), dagre-d3-es, cytoscape and its layouts, khroma, katex, marked, roughjs, stylis, dayjs, es-toolkit, ts-dedent, @braintree/sanitize-url, @iconify/utils, @upsetjs/venn.js, @mermaid-js/parser (MIT), chevrotain (Apache-2.0) and elkjs (EPL-2.0, source at https://github.com/kieler/elkjs) |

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

## Atom One Light and Atom One Dark

roast's two themes take their colours from Atom's [One Light](https://github.com/atom/one-light-syntax) and [One Dark](https://github.com/atom/one-dark-syntax) syntax and UI themes, Copyright (c) 2016 GitHub Inc., MIT licence, by way of Plannotator's theme files and highlight.js's Atom One styles (above). No Atom code is copied: `ui/src/styles.css` names the colours and says which ones roast darkens or lightens to reach WCAG AA.
