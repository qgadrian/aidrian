# aidrian-mod

An optional Claude Code mod for the `aidrian` plugin: a band above the prompt, an `/aidrian-mod` pane, and notifications.
It needs the `aidrian` plugin installed and enabled for the folder, and draws only in an interactive terminal session.

```
─────────────────────────────────────────────────────────────── [-]
🪐 Opus 5.5 xhigh · ctx 48% ━━━━──── · ♨️ cache 5m · 5h 26% ↻3h09m · 7d 15%
   ⧉  feature-band · ABC-12 In Progress · ◐ 2 agents
   2.3x · handoff worth it if 38+ calls left · armed 1/3 · 📥 1 P1 · 🧹 1 worktree
   PRs ✓5 ✗1 ⏳1 · #4012, #4019, #4023, #4031, #4036, +2
```

## What it shows

- The band: model and effort, context use, prompt cache time left, the 5-hour and 7-day limits (each only once Claude
  Code reports it), the branch or worktree,
  the session's tickets, from its branch and the pull requests it touched (one with its title and state, more as the
  first three keys and `+N`), and running subagents.
- From `aidrian session snapshot`: the handoff verdict the Stop hook would give, the open pull requests the session
  touched on a row of their own (the check counts, then up to five numbers colored by their checks, then `+N`; when
  they span several repositories, each number carries its repository's letter, `a#42, b#42`),
  and the harness signals to act on: P1 lessons, provisional decisions, merged worktrees to
  clean, and untriaged persona findings. Each part shows only when it holds something.
- `/aidrian-mod`: the same data in a pane, with one row per pull request and a link to it, each row showing its
  repository's letter beside the repository, one row per ticket with its title, state, and link, and one row per
  subagent.
  `/aidrian-mod hide` closes it. When the snapshot cannot be read, the pane says why.
- The agent list: each subagent's row shows its name, agent type, context use, model, and effort, in place of a
  `subagentStatusLine` script, which Claude Code deprecates in favor of mods.
- Notifications, in an interactive terminal session only: a long turn done, a turn stopped on an API error, an
  approval or a question waiting, Claude Code's other notifications, a failed Bash command, a compaction, and the rate
  limits at 85% and 90%. Desktop notifications are skipped while the terminal app is in front.

## Install

```bash
claude plugin install aidrian@aidrian-harness
claude plugin install aidrian-mod@aidrian-harness
```

A status line that runs the aidrian status line fallback shows the same data as the band: remove that `statusLine`
from `~/.claude/settings.json`. Any other status line can stay. A `subagentStatusLine` can go: the mod draws those rows.

## Settings

Each is a row of Claude Code's config menu:

- `mode`: `live` sends notifications, `shadow` only logs them.
- `notifyMinTurnSeconds`: turns shorter than this end without a notification.
- `focusCheck`, `focusApp`: skip desktop notifications while the app named `focusApp` (default `kitty`) is in front.
- `sounds`, `volume`.
- `ticketPrefixes`: pipe-separated issue key prefixes, such as `ABC|XY`, read in the branch name and in the titles
  and closing references of the session's pull requests. Each key they match is looked up in Linear for its title and
  state. A GitHub `#N`, from a `<type>/<N>-slug` branch or an issue a pull request closes, shows as it is.
- `cacheTtlSeconds`: used until the transcript shows the real cache length.
- `shareLimits` (off by default): share measured five-hour and weekly Claude
  limits with the [OpenCode cockpit](../../docs/providers/opencode.md#optional-terminal-cockpit).
  Every session that runs this mod shares what it measures, whatever its surface: a terminal session
  on its pane refresh, and one with no pane, such as a `-p` run or the desktop app, on its own
  measurement, at most once every two minutes. A session that does not run it shares nothing, which is
  the case for a host that starts Claude Code with its hooks off or without the user settings that
  enable this mod: OpenCode's `claude-agent` provider does both, so `aidrian limits refresh` takes the
  reading those sessions cannot ([The shared Claude reading](../../docs/providers/opencode.md#the-shared-claude-reading)).
  That refresh reads the account's usage directly first, free: it reads Claude Code's stored login (the
  keychain item `Claude Code-credentials`, a profile's hashed item, or `.credentials.json`) and sends its token
  to `api.anthropic.com` as `aidrian`, at most six times an hour per account from every source, never through a
  proxy: while `HTTPS_PROXY` or `HTTP_PROXY`, the variables Claude Code reads, is set and `NO_PROXY` does not
  cover `api.anthropic.com`, in the environment or in `settings.json`'s `env` over it, it reads no login and
  takes the reply instead; `ALL_PROXY` alone keeps the free read, and a `settings.json` it cannot read stops both.
  On a machine with Claude Code's managed settings (`managed-settings.json` or `managed-settings.d/` in the
  system folder, or on macOS a `com.anthropic.claudecode` managed preferences profile) nothing runs: no login
  is read or sent and no reply is spent, and
  [turning the reading off](../../docs/providers/opencode.md#turning-the-claude-reading-off) stops the asking.
  Only when that cannot answer does it spend one short reply, which this mod publishes. A relative
  `CLAUDE_CONFIG_DIR` or `CLAUDE_SECURESTORAGE_CONFIG_DIR`, or a store that is not the profile's own, stops
  both. A keychain prompt for it is answered
  **Deny**, never **Always Allow**. `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or a
  cloud-provider switch such as `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` or `CLAUDE_CODE_USE_FOUNDRY`,
  in the environment or in `settings.json`'s `env`, or an `apiKeyHelper`, stop both. Server-managed settings,
  Windows registry policy and Windows managed settings that WSL inherits are not detected: the direct read sends the
  token straight to Anthropic past a proxy set only there, and the fallback reply runs Claude Code under that policy's
  routing and login; [turning the reading off](../../docs/providers/opencode.md#turning-the-claude-reading-off)
  avoids that gap. Each wait it keeps, the 429 backoff,
  the no-plan day, the other 4xx, keychain and direct-read waits and the fallback quiet, is cleared by deleting
  `~/.cache/aidrian/anthropic-usage.*.json`. It shares its budget with any other tool reading that endpoint,
  such as cswap; [turning the reading off](../../docs/providers/opencode.md#turning-the-claude-reading-off)
  removes aidrian's share. Windows is unverified.
  The pane also shows recent Codex measurements from OpenCode. Only window names, percentages,
  reset times and measurement times go into private files under `~/.cache/aidrian`. Claude readings are
  per account: each measurement names the profile it was taken in, `CLAUDE_CONFIG_DIR` or the default one,
  and is filed in `anthropic-limits.<key>.json` under a one-way key of the account that profile's
  `.claude.json` is signed in to, so a cockpit shows only its own account's reading. Each publisher writes under
  that file's own short lock and, unless held up past that lock's ten seconds, never over a newer reading. A `CLAUDE_CONFIG_DIR`
  that is not an absolute path names no profile, and its measurements are not filed. Codex keeps one
  `openai-limits.json`. Readings expire on reset or after ten minutes. Update aidrian and this mod in every
  Claude Code profile: an older install files its measurements where nothing reads them
  ([Provider usage](../../docs/providers/opencode.md#context-meter-and-provider-usage)). Disable sharing in
  both clients and delete the files to remove saved values.

## Safety

- Every process the mod starts runs by an absolute path, never through a shell: `node` for the snapshot and `git` for
  the branch, from PATH folders outside the session's folder, and `/usr/bin/osascript` with one constant script for the
  focus check. Its PATH holds only those folders whose `git` and `gh`, which the snapshot runs by name, are absent or
  resolve outside the session's folder too; a folder whose lookup is denied, or whose real path holds `:`, is dropped.
  `focusApp` is only compared with what that script prints.
  It reads files, the transcript included, through Claude Code, with no program.
- The branch read passes `--no-optional-locks` and `-c core.fsmonitor=false` to git, so it takes no lock and starts no
  fsmonitor program. A repository's own configured filter drivers can still run, as in Claude Code's own start-up
  status read.
- The focus check asks macOS for the app in front through System Events, which needs the terminal app's Automation
  permission for System Events. Without it the check finds no app, and every desktop notification is sent.
- The mod runs the `lib/cli.mjs` of the `aidrian` plugin installed for the folder, from Claude Code's plugin cache,
  and only while it is enabled there. With the plugin enabled but no entry for the folder, or when the mod runs outside
  a plugin cache, as with `--plugin-dir`, it runs instead the `lib/cli.mjs` beside an `aidrian` command on a checked
  PATH folder: a regular file, not a link, below that plugin folder, and outside the session's folder.
- Every text it draws or notifies passes one filter that removes control, format, and bidi characters. A link is drawn
  only for a pull request URL that matches its row, or the Linear page of the ticket key it was looked up for.
- Its one MCP call is `get_issue` with `{ id }`, once per ticket key a prefix matched, at most 10 a draw. Nothing it
  reads reaches the model.
- It starts no process before Claude Code trusts the session's folder: on Claude Code 2.1.327, a session in a folder
  never trusted runs no mod hook while the trust dialog is open.

## Limits

- On a machine with managed settings, Claude Code does not pass its `classic.*` hook events to plugins a person
  installs. Approval prompts and idle reminders then send no notification.
- The blank row between the band and the prompt belongs to Claude Code. A mod cannot remove it.
- A subagent's context window is taken to be 200k tokens unless its model name includes `[1m]`.

## Development

```bash
claude plugin validate plugins/aidrian-claude-mod
claude plugin test plugins/aidrian-claude-mod
node --test --import ./scripts/test-state.mjs test/claude-mod-format.test.mjs
```

The sounds are CC0 1.0 samples from Freesound pack 44741. See `sounds/CREDITS.md`.
