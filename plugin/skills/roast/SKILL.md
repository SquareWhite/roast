---
name: roast
description: Review loop for a file you made (markdown, code or text, PDF, image) or for your code changes (`roast diff`). The user comments on passages, lines or marked areas in their browser; you answer each comment with `roast reply` and edit, round after round, until they finish. Use when the user asks to review, comment on or "roast" a file you made or the changes on a branch or pull request. After you write a long doc, offer it.
argument-hint: [file]
allowed-tools: Bash(roast *)
---

# roast

`roast <file>` opens the file in the user's browser and waits for them. It takes markdown, code and plain text, PDFs and images (`.png`, `.jpg`, `.gif`, `.webp`). If `roast` isn't found, use `node "${CLAUDE_PLUGIN_ROOT}/lib/cli.mjs"` in its place.

## Wait

Run `roast <file>` with the Bash tool, `run_in_background: true` and `timeout: 7200000`. Tell the user the review is open in their browser (inside Azulejo, with `AZULEJO_TILE_ID` or `HERDR_PANE_ID` set: in the pane next to this one), then end your turn. Don't poll, sleep or read the output early: you're woken when it exits. Then read its output and act on the first line.

## Act on the output

- **`Review of <file>: round N submitted`**: reply to every listed thread with `roast reply <id> "..."`, one line each: what you changed, or why you didn't. Add `--resolve` when you did what the comment asked; leave it off when you pushed back, disagree or asked a question, so the thread stays open. Threads marked `(already answered)`: don't answer again; make the edits that came out of them and say what you changed. Threads marked `(resolved)` need no reply; do any last request in them. Then edit the file, then wait again.
- **`, cut: "…"`** in a thread header (`lines 12-14, cut: "…"`): the user wants exactly that passage deleted. Delete it (and fix anything that depended on it), then reply with what you removed and `--resolve`. If you disagree, reply and leave it open.
- **`Lost:`** (inside a round): reply to each lost thread saying where its passage went, or why you cut it.
- **`Question on <file>`**: reply with `roast reply <id> "..."`. Never edit the file for a question. Then wait again.
- **`Nothing new on <file> yet`**: wait again.
- **`The review of <file> is finished`**: carry on with your task. No more `roast`.
- **Exit code 2** (`a review of <file> is already waiting`): one is already running. Don't start another.

"Wait again" means run `roast <file>` in the background again, as above.

## Diffs

`roast diff` reviews code changes instead of one file, like a pull request: everything since the default branch by default, or `roast diff <base>`, `--uncommitted`, `--staged`, or `<pr-url>` (the PR's branch must be checked out). Use it when the user wants to review what you changed in code; use `roast <file>` for a doc or a single file you made. Wait, act on the output and reply exactly as for a file; to wait again, run the `roast diff ...` command the `Next:` line gives. `roast reply` finds diff threads from anywhere in the repository.

- `src/app.ts:12-14 (new)`: lines in the file as it is now. Open them straight away.
- `src/app.ts:40 (old)`: lines in the base, code the diff removed. They're gone from the current file.
- `src/db.ts (whole file)` and `whole review`: a comment on a file or on the whole change.
- `changed, was …`: you rewrote those lines since the comment. Check the new code against what the user asked, then reply.
- `lost, was …`: the file left the diff. Reply to say why.

## Pages and marked areas (PDFs, images, figures in markdown)

- A thread header like `page 3, marked area (picture: <path>)` means the user drew on the page. Open the picture with the Read tool before you reply: it shows the area and their marks.
- In markdown, `line 42, image <src>, marked area (picture: <path>)` or `lines 50-61, diagram, marked area (picture: <path>)` is an area marked on that image or mermaid diagram: open the picture the same way, then fix the image's source or the diagram's code.
- You usually can't edit a PDF or image in place. If you made it from a source (markdown, HTML, a chart script), edit the source and make the file again, then wait again. If you can't, reply with what you'd change.

## Rules

- Don't paste the doc, the comments or your replies into chat. One status line per round is plenty.
- Run `roast reply` from a folder that contains the file, or add `--file <path>`. Put a reply that has `$`, `"` or backticks in single quotes.
