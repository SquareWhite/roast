# roast

A review loop for agent-made files. Your agent runs `roast spec.md`, the file opens in your browser, you comment on passages, and the agent replies under each comment and edits the file, round after round, until you're done.

Work in progress. See [PRD.md](PRD.md).

## Install (Claude Code)

You need Node.js 22 or later. In Claude Code:

```text
/plugin marketplace add SquareWhite/roast
/plugin install roast@roast
```

Then run `/reload-plugins` or start a new session. The plugin puts `roast` on the agent's PATH and teaches it the review loop; there's nothing else to install.

## Use

Ask the agent to write a doc, then say "roast it" (or "let me review spec.md"). You can also run `/roast:roast spec.md`.

- The doc opens in your browser (in [Azulejo](#azulejo), in a pane next to the agent). Select a passage to comment on it, or comment on the whole file. Comments stay drafts until you click **Submit**.
- Tag **@agent** in a comment to ask a quick question: the answer shows up under it within a minute, and the file stays as it is.
- On **Submit**, the agent replies under every comment and edits the file. The same tab picks up the new version, with each thread still on its passage.
- Resolve the threads you're happy with. Submit with every thread resolved and the agent carries on with its task.

The agent waits in the background, so it uses nothing while you read. Each `roast` run asks for Bash permission; add `Bash(roast *)` to your allow rules to skip the prompt.

### Azulejo

When `roast` runs inside an Azulejo terminal tile (`AZULEJO_TILE_ID` and `AZULEJO_SOCKET` set), it opens the review in a browser tile right of the agent's tile with `azj browser open`, and closes that tile when the review finishes. It only closes a tile that still shows the review, so a tile you browsed elsewhere stays. `roast` looks for `azj` at `ROAST_AZJ` (a path) if set, then on `PATH`, then inside `Azulejo.app` in `/Applications` or `~/Applications`. If `azj` is missing or fails, `roast` falls back to your browser.

Set `ROAST_AZULEJO=0` to use your browser inside Azulejo anyway. `ROAST_NO_BROWSER=1` opens nothing at all.

## Build the plugin

`plugin/lib/` holds the bundled CLI and tab, committed so the plugin installs straight from this repo. After changing `src/` or `ui/`, run `npm run build:plugin` and commit `plugin/lib/` with your change.

## Credits

roast builds on [Plannotator](https://github.com/backnotprop/plannotator) by backnotprop (MIT OR Apache-2.0). See [THIRD_PARTY.md](THIRD_PARTY.md).
