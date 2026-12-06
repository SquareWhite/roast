# Code, PDF and images in roast

Nov 24, 2026 · SquareWhite · Status: building

The markdown loop works, so roast now takes three more kinds of file: code and plain text, PDFs, and images. The loop stays the same (comment, @agent, Submit, the agent replies and resolves); what changes is how the file looks in the tab and how a comment points at a spot in it.

## What you see

| File | Shown as | How you comment |
| --- | --- | --- |
| Code (`.ts`, `.py`, `.go`, …) | Source with line numbers and syntax highlighting | Select text, or click and drag in the line numbers to comment on whole lines |
| Plain text (`.txt`, `.log`, `.csv`) | Same as code, without highlighting | Same as code |
| PDF | The real pages | Select text on a page, or draw a box around any area |
| Image (`.png`, `.jpg`, `.gif`, `.webp`) | The image | Draw a box around any area |

A box works for things text selection can't reach: a chart, a table drawn as an image, a logo, a gap in a layout.

## What the agent receives

The same plain text as for markdown. Only the thread header changes with the kind of file:

```text
[c_1a2b] lines 12-14: "if (!user) return null;"
[c_3c4d] page 3: "revenue grew 40% year on year"
[c_5e6f] page 2, marked area (picture: .roast/report.pdf.pictures/c_5e6f.png)
[c_7a8b] marked area (picture: .roast/mockup.png.pictures/c_7a8b.png)
```

For a box, roast saves a picture of the marked area next to the review history, and the agent opens it to see what you meant.

## When the agent edits

- **Live reload:** while `roast` waits, roast watches the file. An edit (an editor's atomic save too) shows in the open tab in place, no reload, and threads re-attach as they do for a new round. The tab keeps your place: a text view by the block or line at the top of the screen (found again by what it says, so text added above doesn't move you), a PDF by its page and zoom, an image by its zoom and pan. The same goes for the next `roast` and for a reload of the tab (kept per file, per browser tab). A comment you're typing stays open; its passage is found again in the new text.
- **Code and text:** the agent edits the file, and comments re-attach by their exact quote, just like markdown.
- **PDF and images:** the agent usually can't edit these in place. It replies to each thread, and if it made the file from a source (a markdown report it turned into a PDF, a chart it rendered), it edits the source and makes the file again. Text comments re-attach by their quote, first on the same page, then on any page. Boxes keep their spot and are listed as lost only when their page is gone.

## Not in this step

- Arrows and freehand marks: boxes only for now.
- Diffs and pull requests.
- HTML shown as the real page, and Office files.

## Open questions

- **Line comments in code:** is selecting text enough, or do you want the line-number gutter too? (Both are being built.)
- **Boxes in PDFs:** a toggle ("Mark an area") or a modifier key while dragging?
- **Regenerated PDFs:** if the agent rebuilds a PDF and the layout shifts, should boxes try to follow the text inside them, or stay put?
