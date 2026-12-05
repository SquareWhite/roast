---
name: roast
description: Review loop for a markdown file you wrote. The user comments on passages in their browser; you answer each comment with `roast reply` and edit the file, round after round, until they finish. Use when the user asks to review, comment on or "roast" a markdown doc you wrote. After you write a long doc, offer it.
argument-hint: [file.md]
allowed-tools: Bash(roast *)
---

# roast

`roast <file.md>` opens the file in the user's browser and waits for them. If `roast` isn't found, use `node "${CLAUDE_PLUGIN_ROOT}/lib/cli.mjs"` in its place.

## Wait

Run `roast <file.md>` with the Bash tool, `run_in_background: true` and `timeout: 7200000`. Tell the user the review is open in their browser, then end your turn. Don't poll, sleep or read the output early: you're woken when it exits. Then read its output and act on the first line.

## Act on the output

- **`Review of <file>: round N submitted`**: reply to every listed thread with `roast reply <id> "..."`, one line each: what you changed, or why you didn't. Add `--resolve` when you did what the comment asked; leave it off when you pushed back, disagree or asked a question, so the thread stays open. Threads marked `(already answered)`: don't answer again; make the edits that came out of them and say what you changed. Threads marked `(resolved)` need no reply; do any last request in them. Then edit the file, then wait again.
- **`Lost:`** (inside a round): reply to each lost thread saying where its passage went, or why you cut it.
- **`Question on <file>`**: reply with `roast reply <id> "..."`. Never edit the file for a question. Then wait again.
- **`Nothing new on <file> yet`**: wait again.
- **`The review of <file> is finished`**: carry on with your task. No more `roast`.
- **Exit code 2** (`a review of <file> is already waiting`): one is already running. Don't start another.

"Wait again" means run `roast <file.md>` in the background again, as above.

## Rules

- Don't paste the doc, the comments or your replies into chat. One status line per round is plenty.
- Run `roast reply` from a folder that contains the file, or add `--file <path>`. Put a reply that has `$`, `"` or backticks in single quotes.
