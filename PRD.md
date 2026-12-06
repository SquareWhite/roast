# roast — a review loop for agent-made files (PRD)

Nov 24, 2026 · SquareWhite

## Problem

Agents now write whole documents (specs, plans, reports), but reviewing them still happens in the terminal chat. To give feedback you switch between the file and the agent, copy passages, and describe locations in prose ("the third bullet under Risks"). The agent then guesses which passage you meant, and the discussion about one passage is scattered across chat turns.

Existing tools such as Plannotator solve part of this: you mark up a rendered file and the feedback goes back to the agent. What's missing is a back-and-forth: the agent can't answer a comment in place, you can't ask it a quick question without ending the round, and comments from earlier rounds don't carry over once the file changes.

## Goal and success

v0 proves one thing: reviewing an agent-made markdown file feels like a review thread in a shared doc, with comments on the passage, replies in place, and nothing lost between rounds. More formats come only after this loop feels right.

v0 succeeds when:

- A full review of a markdown file (several rounds, through to the final Submit) needs no copy-pasting and no describing locations in chat.
- The agent addresses every comment, and each reply sits under the comment it answers.
- No comment disappears between rounds: each one is still attached to its passage, resolved, or clearly listed as lost.
- Submitting a round and asking the agent a question each take one action from you.
- It works with Claude Code without manual setup beyond installing it.

## User and scenario

The user works with a coding agent such as Claude Code on a Mac and asks it for documents as well as code: specs, plans, research write-ups, READMEs. They want to review those the way they would review a colleague's doc.

**One review, start to finish**

1. You ask the agent for a spec. It writes `spec.md` and runs `roast spec.md`.
2. The spec opens in your browser, rendered (inside Azulejo, in a browser pane next to the agent's terminal, which closes when the review finishes). You highlight three passages and comment on each, and add one note about the whole doc. These wait as drafts.
3. On a fourth passage you write "@agent where does the 200 ms target come from?". Within a minute the agent's answer appears under your comment. The file doesn't change.
4. You click Submit. The agent gets the four untagged comments, each with the passage it refers to. It answers each one ("Changed to 31%, matching the appendix", "Kept this section: the API team needs it, see line 40") and edits the file.
5. The agent runs `roast spec.md` again. The same tab updates with the edited spec, each thread showing the agent's reply under your comment. The agent resolved the three it fixed and left open the one it pushed back on. You reopen one of the three, reply to both open threads, and click Submit.
6. After one more round every thread is resolved. You click Submit, the agent is told the review is finished, and it carries on with the task. The tab says "Review finished" for a moment and closes itself; when the browser won't let a page close a tab it didn't open, it says you can close it.

## The review loop

The review follows Plannotator's flow: you mark up the file, then submit everything in one go. On top of that, any comment that tags @agent gets an answer straight away.

The agent drives the review with one command. `roast spec.md` waits for you and wakes up for one of four reasons:

- **Submit:** the agent gets everything new since the last Submit, replies to each thread, edits the file, then runs `roast` again.
- **@agent:** the agent gets that one thread, replies, then runs `roast` again. It can't edit the file.
- **Submit with every thread resolved:** the agent gets one line saying the review is finished.
- **Timeout:** nothing happened within the command's time limit. The agent runs `roast` again.

Claude Code runs `roast` as a background command, so one wait can last up to two hours instead of the ten-minute limit of a normal command, and the agent uses nothing while it waits. `roast` ends itself just before the limit, so a longer review is just another timeout and another `roast`.

The browser tab stays open for the whole review, with no background process. `roast` serves the tab only while it waits, on the same local port every time. While the agent is busy (replying or editing), the tab shows that the agent is working and keeps your drafts. Anything you submit in the meantime is held until the next `roast` starts. Then the tab reconnects and picks up the agent's replies and the new version of the file.

**One comment box, two speeds.** There's no separate chat. A comment or reply that tags @agent goes out at once, along with your drafts in that thread since the agent last spoke, so a bare "@agent" after a long draft sends both. One without a tag stays a draft until you press Submit (or tag @agent later in the same thread). Only Submit lets the agent change the file. Submit is greyed out when there's nothing new and some threads are still open, so you can't send the agent an empty round. Once every thread is resolved, it's live again and finishes the review.

## Requirements for v0

v0 covers markdown files only. All thirteen requirements are must-haves.

| # | Requirement | For |
| --- | --- | --- |
| R1 | The agent starts a review with one command; the rendered markdown file opens in your browser, and the same tab stays open for the whole review | Agent |
| R2 | You can comment on any passage you select, or on the file as a whole | You |
| R3 | A comment or reply without @agent stays a draft until you press Submit | You |
| R4 | A comment or reply that tags @agent reaches the agent at once, and its answer appears in the thread without a Submit; the agent can't edit the file in answer to it | You, agent |
| R5 | You see every thread, with the agent's replies under your comments | You |
| R6 | You can reply to, resolve and reopen any thread; replying to a resolved thread reopens it | You |
| R7 | One click on Submit sends the round; the agent gets only what is new since the last Submit, each with the passage it refers to, and only then may edit the file | You, agent |
| R8 | Submitting with every thread resolved finishes the review, and the agent is told so; there's no separate Approve button. Submit is greyed out when nothing is new and threads are still open | You |
| R9 | The agent can reply to any thread from the command line, and resolve it in the same command when it has addressed the comment; it leaves open what it pushed back on or asked about | Agent |
| R10 | Comments carry over to the edited file in the next round; a comment whose passage is gone is listed as lost, with its original text, never dropped | You |
| R11 | A long review never breaks the agent: if nothing happens within its command time limit, the command ends cleanly and the agent can wait again | Agent |
| R12 | Claude Code knows the loop after install: run `roast` in the background, answer @agent threads at once, on Submit reply to every thread, edit, and resolve what it fixed, review again until every thread is resolved | Agent |
| R13 | Nothing leaves your machine, and nothing runs in the background: `roast` serves the tab only while it waits; review history is kept next to the file | You |

## What the agent receives

The agent gets plain text it can act on directly: each comment with an id, the passage and its line numbers, plus what to do next. The first line says why `roast` woke up.

**After Submit**, from round 2 of the scenario above:

```text
Review of spec.md: round 2 submitted, 2 open threads

[c_7f3a] lines 42-43: "revenue grew 40% year on year"
  agent: Changed to 31%, matching the appendix.
  you: Good. Also cite the appendix here.

[c_9b21] lines 88-90: "## Rollout"
  you: Rollout needs a fallback if the beta slips.

Next: reply to each thread with `roast reply <id> "..."`, add `--resolve` when you did what it asked, edit the file, then run `roast spec.md` again.
```

A cut (you selected a passage and clicked Cut: remove exactly this) says so in its header, `[c_2e4f] lines 12-14, cut: "…"`, and prints your note only when you wrote one.

A 👍 (you selected a passage and clicked 👍: this is good, keep it) is a comment whose message is 👍, with your note after it when you wrote one: `you: 👍` or `you: 👍 Love this example.`

The Submit output also lists @agent threads with activity since the last Submit, marked as already answered, so the agent can turn what came out of them into edits without answering them again.

**After an @agent comment:**

```text
Question on spec.md: answer now, don't edit the file

[c_4d10] line 17: "p95 latency under 200 ms"
  you: @agent where does the 200 ms target come from?

Next: reply with `roast reply c_4d10 "..."`, then run `roast spec.md` to keep waiting.
```

**After a timeout**, the output is one line telling the agent to run `roast spec.md` again. **After the final Submit** (every thread resolved), it's one line saying the review is finished.

## Later

Everything below is out of scope for v0. Items 1, 2 and 4 are built: code and text files, PDFs and images, with box, arrow, circle and pen marks (see [docs/file-types.md](docs/file-types.md)), HTML files shown as the real page with their scripts running, and running local apps with `roast url` (see [docs/web-pages.md](docs/web-pages.md)), and code review with `roast diff` (see [docs/code-review.md](docs/code-review.md)). The order is the order of adding it, and each step starts only once the loop works well on the previous one.

1. **PDF and images.** Comments on a region (a box, an arrow, a freehand mark) as well as on text, with a picture of the marked area sent to the agent.
2. **HTML and plain-text files.** HTML shown as the real page, not converted.
3. **Office files** (Word, PowerPoint, Excel), shown with their real layout. How to handle large spreadsheets is still open.
4. **Code review.** Comments on diffs and pull requests. Built as `roast diff`; posting comments to GitHub is still to come.
5. **Live edits.** Changed passages are highlighted after each Submit, and comments re-attach even when their passage was reworded.
6. **Refinements.** An approval gate the agent must wait on, the agent asking you questions in a new thread, suggested replacement text, JSON output for scripts, and support for agents beyond Claude Code.

## Approach

v0 is a fresh repo that copies Plannotator's core, not a fork. Plannotator is a large monorepo: plan review, code review, an Inbox, plugins for a dozen agents, cloud services. Its markdown annotate mode is a small slice of it, tangled into a few very large files, so trimming a fork would cost more than copying the parts we need.

roast copies:

- the markdown block parser, which tracks source line numbers and builds line labels such as `lines 42-43`;
- text selection and anchoring, including re-attaching a comment by its exact quote after the file changes and flagging the ones it can't find;
- slimmed-down versions of the viewer, the comment popover and the comment panel (which already indents replies).

roast writes the rest: the CLI and local server, threads that persist across rounds, `roast reply`, the reply box, resolve and reopen, @agent, the Submit rules, the lost list and history next to the file.

It runs on Node, with React and Vite for the tab, and keeps dependencies to a handful. Diagrams, maths, code editors, diff viewers, AI SDKs, sharing, telemetry and the other agents' plugins stay behind.

Plannotator is dual-licensed Apache 2.0 or MIT ([source](https://github.com/backnotprop/plannotator)), so copying from it is allowed. Copied files keep their licence notice, and the README credits Plannotator.

## Open questions

- **Commit the history?** Review history lives in a `.roast/` folder next to the file. Should roast suggest committing it (the review travels with the doc) or adding it to `.gitignore`?
