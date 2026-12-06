# roast

A review loop for agent-made files, code changes and running apps. Your agent runs `roast spec.md` (or `roast diff`, or `roast url http://localhost:3000`), the file opens in your browser, you comment on passages, and the agent replies under each comment and edits the file, round after round, until you're done.

Work in progress. See [PRD.md](PRD.md).

## Install (Claude Code)

You need Node.js 22 or later. In Claude Code:

```text
/plugin marketplace add SquareWhite/roast
/plugin install roast@roast
```

Then run `/reload-plugins` or start a new session. The plugin puts `roast` on the agent's PATH and teaches it the review loop; there's nothing else to install.

Plugins live in Claude Code's config folder. If you run Claude Code with more than one (`CLAUDE_CONFIG_DIR`), install roast in each.

To update, reinstall: `/plugin uninstall roast@roast`, then `/plugin install roast@roast`.

## Use

Ask the agent to write a doc, then say "roast it" (or "let me review spec.md"). You can also run `/roast:roast spec.md`.

- The doc opens in your browser (in [Azulejo](#azulejo), in a pane next to the agent). Select a passage to comment on it, or comment on the whole file. Comments stay drafts until you click **Submit** (or press ⌘↵, Ctrl+Enter off a Mac).
- Want a passage gone? Select it and click **Cut**: it shows struck through, and the agent deletes exactly that. A note on why is optional.
- Like a passage? Select it and click **👍**: the agent gets a thumbs up on it, and you can add a note.
- Tag **@agent** in a comment to ask a quick question: the answer shows up under it within a minute, and the file stays as it is.
- On **Submit**, the agent replies under every comment and edits the file. The same tab picks up the new version, with each thread still on its passage.
- **Live reload:** while roast waits, any edit to the file (the agent's, say after you asked for a change in chat, or your own) shows in the open tab within a second, with no reload. You stay on the same passage, and a comment you're typing stays open. Your place in each file is kept over a reload of the tab too.
- Resolve the threads you're happy with. Submit with every thread resolved and the agent carries on with its task.
- Too many old threads? **Clear resolved** in the threads list deletes the resolved ones for good. Open threads and drafts stay.

### What roast opens

| File | How you comment |
| --- | --- |
| Markdown | Select a passage |
| Code and plain text | Select text, or click and drag over line numbers |
| HTML | The page as it renders, scripts and all: select text or mark an area. A **Source** toggle shows the code |
| PDF | Select text, or hold Alt (⌥) and drag to mark an area |
| Image | Draw a box, arrow, circle or pen line |

For a marked area on a PDF or an image, roast saves a picture of it, and the agent opens the picture before it replies. On a web page the agent gets the element and the text inside the area, and a picture when the page could take one (best effort). See [docs/web-pages.md](docs/web-pages.md).

### Running apps

`roast url http://localhost:3000` reviews an app on your machine as you click through it: comment on any page, the agent edits the code, and threads re-attach page by page. Only local http addresses. See [docs/web-pages.md](docs/web-pages.md).

### Code review

`roast diff` reviews a set of changes, like "Files changed" on a pull request:

```text
roast diff                 # everything since the default branch
roast diff <base>          # since another branch or commit
roast diff --uncommitted   # only what isn't committed yet
roast diff --staged        # only the index
roast diff <pr-url>        # a GitHub pull request you have checked out
```

Comment on a line or a range in the gutter, on the old or the new side, or on a whole file. After the agent edits the code, each thread stays put, moves with its lines, or shows under **Code changed** with the code you commented on. Review history lives in `.roast/diff/` at the repository root.

The agent waits in the background, so it uses nothing while you read. Each `roast` run asks for Bash permission; add `Bash(roast *)` to your allow rules to skip the prompt.

### Azulejo

When `roast` runs inside Azulejo (`AZULEJO_TILE_ID` or `HERDR_PANE_ID` set), it opens the review in a browser tile right of the agent's tile with `azj browser open`, and closes that tile when the review finishes. It only closes a tile that still shows the review, so a tile you browsed elsewhere stays. `roast` looks for `azj` at `ROAST_AZJ` (a path) if set, then on `PATH`, then inside `Azulejo.app` in `/Applications` or `~/Applications`. If `azj` is missing or fails (say in plain herdr without Azulejo, or with Azulejo not running), `roast` falls back to your browser.

Set `ROAST_AZULEJO=0` to use your browser inside Azulejo anyway. `ROAST_NO_BROWSER=1` opens nothing at all.

## Build the plugin

`plugin/lib/` holds the bundled CLI and tab, committed so the plugin installs straight from this repo. After changing `src/` or `ui/`, run `npm run build:plugin` and commit `plugin/lib/` with your change.

## Credits

roast builds on [Plannotator](https://github.com/backnotprop/plannotator) by backnotprop (MIT OR Apache-2.0). See [THIRD_PARTY.md](THIRD_PARTY.md).
