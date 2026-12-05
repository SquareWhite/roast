# Working on roast (agents)

Rules for coding agents (Claude Code and its sub-agents). Several agents may work at once, each in its own worktree, while the user uses the same computer. Breaking a rule below is worse than skipping a test. The rules hold for test suites too.

What roast is and why: [PRD.md](PRD.md). The data model and the HTTP contract between the CLI, the server and the tab: [src/shared/](src/shared/).

## Orchestrator and sub-agents

- The main agent window always acts as the orchestrator. It plans, splits work into tasks, spawns sub-agents for them and reviews and merges their results.
- Sub-agents do the hands-on work (code, builds, test runs), each in its own worktree. They don't spawn further agents.
- A sub-agent changes `src/shared/` only when its task says so. The contract is shared; changing it on one side breaks the other.

## Never on the user's computer

- Tests and dev scripts never open a browser. Set `ROAST_NO_BROWSER=1`.
- Tests write only under a temp folder (`fs.mkdtemp`). Never create `.roast/` folders or review files anywhere else, and never touch the user's home folder, `~/.claude` or Claude Code settings.
- Tests pick their own free port (`ROAST_PORT=0` or a found free port), never the fixed per-file port a real review would use: the user may have a real review open.
- No system-wide input: no `osascript` keystrokes or clicks, no `cliclick`. Never activate or raise a window.
- Don't read or write the general clipboard, the keychain or `~/Downloads`.
- Leave no process running when you finish: stop every `roast` server and dev server you started.

## Privacy: every file and output

- Treat personal identity, employer/client/project names, email addresses, usernames, home paths, real hosts, device identifiers, exact workstation specifications, local settings and credentials as private by default.
- Keep private data out of source, fixtures, documentation, commit metadata/messages, screenshots, logs, generated artifacts, issue/PR text, releases and external messages. Access to local data is not permission to disclose it; disclosure requires explicit user authorization for the specific data and destination.
- Use fictional examples, reserved domains such as `example.invalid`, and throwaway machine labels. Resolve user-specific paths at runtime rather than hard-coding them. Preserve intentional public project identifiers and required third-party attribution.
- Minimize diagnostic output. Redact private values at the source; don't echo discovered values in tool output, progress reports or chat unless the user specifically requests them. Describe the category instead.
- Never commit app or desktop captures, terminal dumps, local logs, crash reports or real credentials. Keep them in ignored local locations. Check generated artwork and attachments for visible text and embedded metadata before sharing.
- Review the actual staged or outgoing content before committing or publishing; `.gitignore` and previous scans are not guarantees. If private data was already committed, report the exposure without repeating it. A current-file edit does not clean Git history; obtain explicit approval before rewriting history or force-pushing.
- Commits are authored as `SquareWhite <9286325+SquareWhite@users.noreply.github.com>` (set in this repo's git config). Never commit under another identity.

## Code copied from Plannotator

- Look in Plannotator first. Before writing a feature, search Plannotator (github.com/backnotprop/plannotator) for code that already does it, and copy and cut it down. Write from scratch only what Plannotator doesn't have or can't be pulled out cleanly, and say which in your hand-back.
- Copy only what roast needs, and cut it down: no maths, code editors, diff viewers, AI SDKs, sharing, telemetry or other agents' code. Mermaid diagrams are in (the user asked), loaded only when a doc has one.
- Every copied or adapted file starts with a header naming its Plannotator source path and its licence (MIT OR Apache-2.0). Keep `THIRD_PARTY.md` up to date.
- Add an npm dependency only when you can't do without it. Say why in your hand-back.

## Worktrees

- The orchestrator removes a sub-agent's worktree as soon as its work is merged or dropped: `git worktree remove <path>`, then `git branch -d <branch>`.
- Each worktree needs its own `npm install`.

## Before merging into main

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] CLI, server or tab changed: `npm run build:plugin` and commit `plugin/lib/` (the plugin ships that build).
- [ ] Merge with `git merge --no-ff`.
