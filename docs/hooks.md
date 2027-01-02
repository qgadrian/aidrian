# Hooks

The plugin's hooks are in [`plugins/aidrian/hooks/hooks.json`](../plugins/aidrian/hooks/hooks.json).
How each host runs them: [Claude Code](providers/claude-code.md#hooks), [Codex](providers/codex.md#hooks),
[OpenCode](providers/opencode.md#hooks), which runs each session's start, the hooks after a tool call, and a root session's
Stop and end hooks through a bridge plugin. Stop can request another model turn.
[Optional session guards](providers/opencode.md#optional-session-guards) cover identified session tools.
Its [hook inventory](providers/opencode.md#hooks) records, for every hook of this page, the route the build installs
there, the host behaviour that covers the same ground where the script does not run, and the work or the missing input
that is left.

Every hook lets the action run when it cannot read its input, so a hook never breaks a session.
Two exceptions: the [merge guard](#merge-guard) refuses a merge whose pull request or head it cannot read,
as the review gate refuses a request whose pull request it cannot read, and the reason says how to name both;
and the [ready hold](#ready-hold), in a project that runs product feedback, refuses text fed to a shell that names a ready,
such as `echo 'gh pr ready 7' | bash`. Every other ready it cannot read, such as `gh pr ready "$PR"`, runs.
It also refuses a command that marks more than one pull request ready, since one deadline cannot check them all.
A git call a hook makes is stopped after 2 seconds and counts as git not answering; the hook's later git calls then do not wait.
A blocking hook exits 2 and tells the agent why on stderr.
[`lib/hook-result.mjs`](../plugins/aidrian/lib/hook-result.mjs) holds what Claude Code makes of each event's exit and output,
so a bridge host reads a script's answer the same way, nested output only when labeled with the event it ran on,
and how it merges several hooks that match one call:
any block wins, and two different rewrites refuse the call.
OpenCode's bridge reads every answer through it, with a byte bound on each script's output, past which an exit 2 still
refuses with no text of the hook's ([OpenCode](providers/opencode.md#hooks)).
The Bash rules, the main-checkout rule, the review-disposition rule, the terms rule, the GitHub MCP hook, the agent gates, the config guard,
the tracker write guard, the question names check, and the resume-cost rule also record each block: see [Recorded blocks](#recorded-blocks).

| When | What runs | Host | Blocks |
| --- | --- | --- | --- |
| A session or subagent starts | The [start lines](#start-lines); in a main session the clear command started, the [handoff continuation](handoff.md#the-clear-route) the cleared session armed, as a banner and start context | Claude Code, Codex; OpenCode the start lines ([provider page](providers/opencode.md#session-hooks-and-what-reaches-the-model)); the continuation Claude Code (verified on 2.1.325, [provider page](providers/claude-code.md#handoff-continuation)) | no |
| Before any tool call | The [agent gates](#agent-gates), when the project sets any | Claude Code, Codex, OpenCode ([opt-in](providers/opencode.md#optional-session-guards)) | yes |
| A new turn starts: a prompt, a background agent's report, or a scheduled run | In the main session, the cancel of the `clear` [handoff continuation](handoff.md#the-clear-route) it armed, with one line, unless the prompt is the host's own clear or compact command, and one line naming the [background session](handoff.md#the-background-route) that owns the work when the session handed it off in the last 24 hours; then the [names reminder](config.md#names), when the last reply said "I" or "you" | Claude Code (cancel verified on 2.1.325, [provider page](providers/claude-code.md#handoff-continuation)); OpenCode (on every root prompt, the background session line and the names reminder; no clear route, so nothing to cancel) | no |
| Before a Bash command | The [Bash rules](#bash-rules) | Claude Code, Codex, OpenCode (opt-in session tools only) | yes |
| After a Bash command | The [session ledger](#session-ledger): a row for each pull request the command created, pushed a branch of, or acted on; and the [check-run record](#check-runs): a row for each test run the command finished, beside the one [aidrian writes for a run of its own](#runs-that-outlast-a-call); on Codex and OpenCode, the dispatch log's [`draft_opened` and `draft_settled`](dispatch-log.md#draft_opened-and-draft_settled-when-a-shell-call-opens-or-settles-a-draft) rows the [review-loop check](#review-loop-check) reads there, and its [`call_actions`](dispatch-log.md#call_actions-what-a-shell-call-did-for-the-merge-hand-back-check) row the [merge hand-back check](#merge-hand-back-check) reads | Claude Code (verified by the hook test on a recorded result); Codex by payload fixture only ([not live](#session-ledger)); OpenCode by [live root check records](providers/opencode.md#hooks), one live ledger row and worktree link, and ledger fixtures | no |
| Before a file edit | The [main-checkout rule](#main-checkout), when the project turns it on, then the [review-disposition rule](#review-dispositions), then the [terms rule](#terms) | Claude Code, Codex, OpenCode (opt-in); the review-disposition rule judges no `apply_patch` | yes |
| Before `EnterWorktree` | In a subagent, a block: the tool would move the whole session into the worktree. In the main session, a block of entering an existing worktree (`path`): outside the repository's `.claude/worktrees/`, such as an `aidrian worktree new` worktree, the host asks the Human before that move whatever the permission rules say, and a session works in a linked worktree by absolute path instead | Claude Code | yes |
| Before `AskUserQuestion` | A block when the dialog's text, option previews aside, says "I", "me", "my", "you", or "your" (or a form of them, such as "I'm" or "yourself") outside code and quotes: [Names](config.md#names); and a block when a question names the change at hand and an option recommends yes, as the [hand-back check](#hand-back-check) reads one | Claude Code, OpenCode (opt-in, its `question` tool) | yes |
| Before a GitHub MCP comment | The [review gate](config.md#review-gate), when the project turns it on, and the review-round rule | Claude Code, Codex (its [GitHub connector is not live](providers/codex.md#github-through-the-app-connector)), OpenCode (opt-in direct calls only) | yes |
| Before a GitHub MCP merge | The [merge guard](#merge-guard) | Claude Code, Codex (its [GitHub connector is not live](providers/codex.md#github-through-the-app-connector)), OpenCode (opt-in direct calls only) | yes |
| Before a GitHub MCP call that marks a draft ready | The [ready hold](#ready-hold), in a project that runs product feedback, then the [ready checks hold](#ready-checks) | Claude Code, Codex ([not live](#where-the-ready-hold-is-verified)), OpenCode (opt-in direct calls, ready hold unverified) | yes |
| Before any MCP tool call | The [tracker write guard](config.md#tracker), when the project turns it on, on a tool in `tracker.writeTools`; and, whatever the working copy says, the [project run rule](config.md#project-run): a run session's tracker writes by its marks, and a tracker's merge or ready tool for every session | Claude Code, Codex ([not live](#where-the-tracker-guard-is-verified)), OpenCode (opt-in direct calls only) | yes |
| After any MCP tool call | The tracker write guard's record of the connected workspace, on a tool in `tracker.readTools`, and its note of a [tool neither list names](config.md#how-a-write-is-judged); and, whatever the working copy says, where the base branch allows project runs, the record of each issue's text a tracker's issue read answers, the only text a [project run](config.md#project-run) keeps, swept after a day | Claude Code, Codex ([not live](#where-the-tracker-guard-is-verified)); OpenCode (direct workspace read verified, [provider page](providers/opencode.md#hooks)) | no |
| Before a `SendMessage` call | The [resume-cost rule](#resume-cost): a message that would resume a subagent of this session that handed back, idle past its prompt cache's life with a large context, is refused once, with a fresh dispatch as the cheaper way | Claude Code (by fixtures shaped on 2.1.341 transcripts; not run live) | once per agent in 10 minutes |
| Before an Agent tool call | The project's [model and effort](config.md#models) for that agent, and a subagent's background dispatch moved to the [foreground](#background-check); then, for a stand-in judge's brief a project run's issue session dispatches, its [`judge_brief` row](dispatch-log.md#judge_brief-when-a-residual-judges-brief-is-issued) | Claude Code | only that brief's dispatch, when the forge did not answer the read its row needs |
| After a Markdown write | The [line-length check](#markdown-line-length) | Claude Code; OpenCode verified on `write`, with feedback appended to the call's result ([provider page](providers/opencode.md#hook-context-in-a-tool-result)) | feedback |
| Before compaction | A checklist of what the summary must keep | Claude Code; OpenCode (native summary context); not Codex, which [discards the hook's plain stdout](providers/codex.md#the-compaction-checklist-does-not-reach-codex) | no |
| The Human approves a plan | The [plan handoff offer](#session-length), when the main session's cost has a payback estimate and a ratio of at least `1 + (costRatio − 1) / 2` (1.5 by default) or, with `maxTokens` set (its default of 0 turns this off), its context reaches half of it | Claude Code | no |
| After an Agent tool call | A `dispatch` row in the [dispatch log](dispatch-log.md) | Claude Code; OpenCode ([provider page](providers/opencode.md#limits)) | no |
| The main session ends a turn | The [result hold](config.md#project-run) of a project run's issue session that has not handed its result over, first, then the [announce check](#announced-work), the [review-loop check](#review-loop-check), whose review step comes from the turn, the payload, or an open [`dispatch_owed`](dispatch-log.md#dispatch_owed-when-a-reviews-dispatch-step-is-printed) row of the session, the [judge-brief check](#judge-brief-check), the [merge hand-back check](#merge-hand-back-check), the [hand-back check](#hand-back-check), the [terminal hand-over](handoff.md#replacing-the-terminal) of a session whose background handoff asked to end itself, which skips the reminder, then the [session-length reminder](#session-length) | Claude Code; the result hold, announce, and hand-back checks also Codex ([not live](providers/codex.md#hooks)); [OpenCode](providers/opencode.md#hooks) verified the announcement, review dispatch and token reminder at root idle, and the cost-ratio reminder from the [running service's history](providers/opencode.md#the-usage-read-over-the-service) by fixture only. Merge hand-back and draft detection fold a Claude Code transcript; elsewhere merge hand-back reads [`call_actions`](dispatch-log.md#call_actions-what-a-shell-call-did-for-the-merge-hand-back-check) rows, verified live on OpenCode 2.7.0 with a scripted model and on Codex by fixture only, and draft detection reads a [`draft_opened`](dispatch-log.md#draft_opened-and-draft_settled-when-a-shell-call-opens-or-settles-a-draft) row, by fixture only. The hand-over is not verified live ([provider page](providers/claude-code.md#replacing-the-terminal)) | once per stop, and each check once per turn ([send-backs](#send-backs-per-turn)); the reminder once, then at each doubling of the cost ratio (`ask`) or each step of it (`auto`), or at the next doubling of `maxTokens` the context has not yet reached |
| A subagent stops | A `stop` row, then the [delivery check](#delivery-check) with its marker check, the [background check](#background-check), and the [evidence check](#check-runs), for the five [send-back causes](#send-back-causes) | Claude Code; OpenCode, which [vouches for an idle](providers/opencode.md#hooks) rather than keeping a transcript | once |
| A session ends | The main session's recorded issue reads for a [project run](config.md#project-run) removed. When the clear command ends a main session, its armed [handoff continuation](handoff.md#the-clear-route) made ready for the session the clear starts, bound to the host process; then a `session` row with its tokens, estimated cost, skills, draft pull requests, and review runs | Claude Code; OpenCode for a root session's deletion alone, with no `session` row ([provider page](providers/opencode.md#session-end)); the continuation Claude Code (verified on 2.1.325, [provider page](providers/claude-code.md#handoff-continuation)) | no |

The Bash rules run in the order of their table, in one process.
A file edit is an Edit, Write, or NotebookEdit call, or Codex's `apply_patch`.

## Start lines

Before anything else, in a main session whose own mark names a run and issue whose ledger gives it the confined
attempt it starts in, or whose pending mark starts it in that attempt's clone, and whose folder resolves inside that clone, the hook hands the host the environment that attempt's sandboxed commands get,
the package managers' caches in its `cache` folder, on a host that takes it: Claude Code, through the file it names in
`CLAUDE_ENV_FILE` ([Dependency installs](providers/claude-code.md#dependency-installs)). On a host that declares
`forgeTokenEnv`, as Claude Code does, it then hands over the forge token as `GH_TOKEN` the same way, only to a session
whose environment holds the claim the start gave the session it launched, read again outside the sandbox from the one
source the start checked, and only the token the start checked, by its SHA-256, with git's command-scope config that
makes git take it from gh's own credential helper alone, for the forge's host only
([Project start](providers/claude-code.md#project-start)). It records in the attempt's folder whether it handed the
token over, which the start's proof check reads. It prints nothing for either, but a line saying why the token was not
handed over.

Before any of that, when nothing names a folder that exists, because the session's own folder was removed under it, the
hook prints one `Working directory:` line and stops: no project folder can be found from a folder that is gone, so its
knowledge, specialists, skills, and models are unknown, not absent. Printing needs no folder, so the session still hears
why it got none of its start lines.

At the start of every session and subagent, the hook prints:

- one line naming the `always` knowledge docs and the commands that find the rest. A count taken past a failed read is
  what could be read, not what the project indexes, so with a problem in the folder the line reads `0 buckets, 0 docs
  read` and says the count is partial: "0 buckets" on its own reads as a project that indexed nothing;
- one `Project files:` line when a root file is there but its settings are not in force, because `.aidrian.json` or
  `.aidrian.local.json` could not be read or names no usable folder, or when the folder the host named is gone. Each of
  those would otherwise pass the layer below off as the answer: the knowledge would come from the default `.aidrian/`
  folder as if the project had chosen it, the names and models from the committed config as if no machine file existed,
  and the project of the folder above a removed one would stand as this session's own. Nothing unreadable prints nothing;
- one line with the [names](config.md#names) for the human and the AI;
- one `Voice:` line: say so, with the reason, when a request or premise looks wrong, then follow the human's call;
  ask the human questions they can answer without the session's context, one decision each, recommendation first;
  and in anything a person reads, replies, questions, summaries, and pull request and issue bodies, name each thing in
  plain words, such as its title, never by a bare internal id, such as a finding or slice number, or a file-name
  suffix such as `-2`, with a path or link only as a location;
- in Claude Code, one `Pull requests:` line: a body here never carries the "Generated with [Claude Code]" line, and this
  project rule takes precedence over the host's attribution instructions, which ask for it. It is left out when Claude
  Code's own settings drop the line: the `attribution.pr` of the first of `.claude/settings.local.json`,
  `.claude/settings.json`, and the user's `settings.json` that sets it holds no such line, or, with none set,
  `includeCoAuthoredBy` is `false`. `{ "attribution": { "pr": "" } }` in `.claude/settings.json` settles it for a project;
- one `Commands:` line when the first `aidrian` on the PATH is another copy of the plugin, such as an installed
  release while a branch is tried: it names this copy's `aidrian` by its path, so the session runs the code it loaded.
  The knowledge line, the `Lessons` reminder, the `Long commands:` and `Logs:` lines, and the
  [background check](#background-check)'s message name a command by its bare name only when that runs this copy's, and
  by its path otherwise, as one shell word, in single quotes when it holds a character a shell reads specially;
- in a subagent, on a host that may move a long foreground command to the background, one `Long commands:` line
  ([Waiting for a long command](#waiting-for-a-long-command));
- in a subagent, one `Logs:` line: write logs to the agent's own folder, `<state>/tmp/<issue or slice>/`, never to a
  shared name another agent may overwrite, as the orchestration skill's briefs say;
- in a subagent, in Claude Code unless its background tasks are turned off, the line
  ``Agent calls: pass `run_in_background: false`.`` ([Background agents](providers/claude-code.md#background-agents));
- in the main session only, on every host, a reminder to check the original assignment before the final reply.
  A standalone report ends the task. After progress or a child report, continue independent authorized work
  in the same turn without replaying completed actions. Respect pauses, cancellations, blockers and approvals.
  For an explicitly authorized exchange between independent sessions, give the return session ID, a unique
  request ID, blocker and evidence needed. Delivery leaves the request pending. On resolution or definitive
  block the recipient replies once to the authorized original session with the request ID, blocker, outcome
  and evidence. No acknowledgment follows. The owner matches sender, request ID and blocker
  to a pending request, ignores stale or duplicate replies and checks the current assignment, approval, available
  roles, latest state and ownership once before resuming unfinished authorized work under supervision.
  The reminder grants no permission and starts no turn;
- in the main session only, one `Format:` line: headers, quotes, and a few emoji in chat replies, never in commits,
  pull requests, docs, or code, which a subagent's report feeds, so a subagent does not get it;
- in the main session only, in Claude Code, one `Agent calls:` line that names the [`models`](config.md#models) values
  that differ from the agents' own files, so the session passes them on the call: the host's auto mode refuses a call a
  hook changed after its review ([Models and effort](providers/claude-code.md#models-and-effort)). With no such value a
  fresh start prints nothing, and a session that compacted, was resumed, or is a fork hears to drop the earlier ones;
- in the main session only, one `Readiness:` line when this plugin copy cannot establish, before work starts, the
  specialists a session may call or the skills it may load, because the folder that holds them cannot be read, or when
  [`models`](config.md#models) pins a model for an agent that host's catalog in this copy does not ship, which that host
  would otherwise drop from every dispatch without a word. The line says to report it and never proceed past it as if it
  were settled, and names `aidrian check`, which reports the counts whenever it is asked
  ([Readiness](project-folder.md#readiness)). A copy that can establish all of it prints nothing, so a healthy project
  pays no tokens for the report; the knowledge line above already reports the project's knowledge and counts its problems;
- in the main session only, while [`session.handoff.mode`](handoff.md#the-reminder) is `"auto"`, one `Handoff:` line:
  the session never asks the Human whether to hand off or keep going; it judges by itself and runs the
  `session-handoff` skill when a handoff is worth it. `"ask"` and `"off"` print nothing;
- in the main session only, on a host that can [replace the terminal](handoff.md#replacing-the-terminal), while this
  machine's `handoff.background` is `"on"`, one `Handoff terminal:` line at most, the first of these that applies:
  1. A shell startup file holds a block of the shell function that is not the current one: the line names every such
     file, and the `aidrian shell-init <shell> --install` command that replaces its block, for the Human to run. Any
     session gets it, one the function started or a background one too.
  2. config.json resolves `session.handoff` to the background route in `"auto"` mode, and a session a Human attends was
     not started by the shell function, while a startup file holds the current block: the session was started past the
     function, such as by a launcher, an editor command, or a terminal opened before the install, so its terminal will not
     switch at a background handoff. The line says a new terminal settles the last, and names
     `aidrian shell-init <shell> --install --wrap <launcher>`, for the shell whose file holds the block, for a launcher
     on PATH that ends in `exec claude`. It adds that an older copy of the plugin refuses `--wrap` as an unknown
     option, so the plugin is updated first, with the host's update command.
  3. The same session, with no block installed: after a background handoff its terminal stays on the old session, and
     the line names `aidrian shell-init zsh --install`, or bash's, for the Human to run once, after updating an older
     copy of the plugin, which answers `unknown command: shell-init`, with the host's update command
     (`claude plugin update aidrian@aidrian-harness`).

  It reads the two startup files and no process. A file it cannot read counts as holding no block;
- in the main session only, one more line while the [lesson inbox](lessons.md#session-start) holds open lessons;
- in the main session only, one `State folder:` line when that folder cannot be resolved: the lesson inbox and the
  persona audits live there, so neither was read, and empty is not what that says. It is one resolve for both, so a
  state folder that cannot be resolved no longer costs every line after it, which once left a session with no lesson or
  audit line and no word about why;
- in the main session only, one `Decisions to review: N (oldest X days)` line while the indexed docs hold unconfirmed
  [decision markers](project-folder.md#decision-markers), unless [`decisions.unreviewed.remind`](config.md#decisions) is `"off"`.
  A doc it cannot read counts for nothing here, and never stops the hook. The line continues:
  Tell the Human once, then go on with the task. `aidrian decisions list` shows decision statuses. Only a person starts review.
- in the main session only, one `Tracker guard:` line while the guard is on and the host this session runs on reaches a known server of
  the tracker that `tracker.writeTools` leaves out, so a write through it passes unchecked. `aidrian check` says the fix.
- in the main session only, one more line while the persona audits in the state folder hold untriaged items
  ([Triage](personas.md#triage)): Audit inbox: N untriaged findings in M reports. `aidrian audits list` shows report status.
  Nothing prints when every item has a decision, or when the audits folder, a report, or `triage.json` cannot be read.

Last, in the main session only and while `git.mainCheckout.guard` is on ([commit guard](#commit-guard)),
a line when the session inherited the commit guard's override, then up to three lines about the main checkout,
wherever the session started, with `<db>` the `git.defaultBranch`:

| Prints when | Line |
| --- | --- |
| The session's environment has `AIDRIAN_ALLOW_MAIN_COMMIT=1` | `AIDRIAN_ALLOW_MAIN_COMMIT is set in this session, so the commit guard lets every commit through. Tell the Human: restart the session without it, and use it per command in their own terminal.` |
| Local `<db>` has commits that `origin/<db>` does not | `Local <db> has N commit(s) not on origin/<db>; only worktrees commit here. Inspect: git log origin/<db>..<db>` |
| The main checkout is on another branch | `The main checkout is on <branch>, not <db>; only worktrees change branch. Switch back: git switch <db>` |
| The main checkout's HEAD is detached | `The main checkout's HEAD is detached, not on <db>. Switch back: git switch <db>` |
| The main checkout has changed tracked files, staged or not | `The main checkout has changed tracked files; task work belongs in a worktree. Inspect: git status` |

They compare local refs only, with no fetch, so a stale `origin/<db>` can count commits that are already pushed.
An untracked file alone prints nothing. Each line is one git call: a missing `origin/<db>` or a failing git drops
that line alone, and a git that hangs past the timeout drops its own line and the ones after it.

## Where the tracker guard is verified

Hook payloads pass through `lib/hosts/` first, so the guard reads every tool as `mcp__<server>__<tool>`.

| On | Live | Not live |
| --- | --- | --- |
| Claude Code | The `PostToolUse` payload of a real `get_workspace` call on 2.1.318, kept as `test/fixtures/hosts/claude-code/tracker.json` | The payload of a write, which the same fixture builds from the documented shape |
| OpenCode | Direct tracker calls with [optional session guards](providers/opencode.md#optional-session-guards). On 2.6.x, a connection of Linear that names its tools in PascalCase answered `GetCurrentUser` with the workspace under `user.organization.url` when the call selected the user's organization, and with no workspace at all when it selected nothing, so that read clears rule 1 and a bare call clears nothing | Default installs leave tracker writes unchecked. `aidrian check` cannot confirm runtime activation. No write has been made through such a connection: the live check is a create the guard refuses, which reaches no workspace |
| Codex | On 0.166.0, `codex exec --json` called `linear.get_workspace` through the Linear app, with server `codex_apps`, and returned the `url` the guard reads | Any hook on Codex: no session has run the guard with a person's trust. The names and payload come from the source and `test/fixtures/hosts/codex/tracker.json` |

What the Codex source says, at `rust-v0.166.0`:

- An app connector's tool runs through the same MCP handler as a server's, and its `PreToolUse` and `PostToolUse` hooks fire on it:
  `codex-rs/core/src/tools/registry.rs` and `handlers/mcp.rs`.
- Its hook name is `mcp__codex_apps__<connector>__<tool>`, as `hook_tool_name` joins it.
  The model sees one underscore in the same place, such as `mcp__codex_apps__linear_get_workspace`, and a refusal names that form.
  The Codex adapter takes either, and gives the standard `mcp__codex_apps_linear__get_workspace`, so each connector counts as its own server.
  `raw_tool_name` keeps what Codex sent, and a project's pattern may name either.
  Codex lowercases the connector's tool names, so Linear's `MergePullRequest` arrives as `mergepullrequest`, while a server
  configured directly keeps its own case: `codex-rs/utils/plugins/src/mcp_connector.rs`.
- Every character outside `[A-Za-z0-9_]` in a tool's name becomes `_`, so the server `linear-server` reaches a hook as `mcp__linear_server__<tool>`:
  `codex-rs/codex-mcp/src/mcp/mod.rs`.
- A hook runs only when its entry holds a `trusted_hash` and `enabled` is not false: `codex-rs/hooks/src/engine/discovery.rs`.
- Exit 2 with a reason on stderr blocks the call: `codex-rs/hooks/src/events/pre_tool_use.rs`. A call that fails fires no `PostToolUse`, as on Claude Code.

The tests run those payloads through the real hooks, but they are not live.
[The Codex page](providers/codex.md#prove-the-tracker-guard) has the one step a person takes to prove it, and what to look for.
A hook on Codex runs only after that person's trust, so while `tracker.enabled` is true,
`aidrian check` warns when Codex has the plugin and no trust on record for both tracker hooks, or has either of them turned off.
A session that reaches a known server the key leaves out hears it at the start.

For a project run's driver, a status-only `started` write on a running issue that owes no report is refused with
its snapshot status when that status was `started`, `completed`, or `canceled` and its latest start held its session.
The refusal says to drop the write, not retry it. These snapshot facts explain a refusal only: they grant no write,
read no live tracker status, and never replace an owed report. Unknown keys, comments, and writes with extra fields
keep their existing restrictions. `test/project-run-report.test.mjs` verifies the real role reader and hook together
with fixture marks and ledger rows, not a live host session.

## Turning hooks off

| Hook | Off with |
| --- | --- |
| Agent gates | Off unless config.json or `.aidrian.local.json` sets `agents` |
| Main-checkout rule | Off unless config.json sets `"git": { "mainCheckout": { "guard": true } }` |
| [Commit guard](#commit-guard), and its [start lines](#start-lines) | Off unless config.json sets `"git": { "mainCheckout": { "guard": true } }`, the main-checkout rule's switch |
| Markdown line length | `"docs": { "wrapLimit": 0 }` |
| Pull request body sections | `"github": { "requiredSections": [] }`; the footer and `--fill` checks stay |
| Pull request contract | Off unless config.json sets `github.pullRequest`, but for `"sharedTempBodyFile": false` |
| Public text | Off unless config.json lists `github.publicText.patterns`, or `.banned-terms.local` gives a pattern |
| Review gate | Off unless config.json sets `"github": { "reviewGate": { "enabled": true } }` |
| Terms rule | Off unless config.json sets `"terms": { "file": "…" }` |
| [Tracker write guard](config.md#tracker) | Off unless config.json sets `"tracker": { "enabled": true }`, with the keys that key needs |
| [Review-loop check](#review-loop-check) | `"github": { "reviewLoop": "ask" }` |
| [Judge-brief check](#judge-brief-check) | `"github": { "judgeBrief": "off" }`; the switch is read before the log, the store and git, so off costs this check no read; a stop still reads them for work another check owes, such as the review-loop check's own row under `reviewLoop` `"auto"` |
| Session-length reminder and plan handoff offer | `"session": { "handoff": { "mode": "off" } }` |
| [Handoff continuation](handoff.md#continue), and its session start, new turn, and session end steps | No config turns the steps off: on a host with a route they run, and act only on a continuation the gate armed. The gate arms one only for `session.handoff.continue`, such as `"session": { "handoff": { "continue": "clear" } }`, or the `session-handoff` skill's `--continue`; with `"none"`, the default, and no `--continue`, nothing is armed |
| Dispatch log rows | `"telemetry": { "enabled": false }`, in config.json or `.aidrian.local.json`; the delivery and background checks still run |
| `hook_deny` rows alone | `"telemetry": { "hookDenies": false }`; the rules still block |
| Automatic lessons from the stop hook and the blocking rules | `"lessons": { "auto": false }` |
| A Bash rule, once | Its override variable, set by a person: [Overrides](#overrides) |

The knowledge, names, lessons, `Long commands:`, `Logs:`, and `Agent calls:` start lines and the [announce check](#announced-work) have no switch; they act only inside a project folder.
The [review-loop check](#review-loop-check) has no switch of its own: it follows `github.reviewLoop`.
The [merge hand-back check](#merge-hand-back-check) has no switch: it acts only on a refusal the gate printed in the turn.
The main-checkout start lines follow the commit guard, so they are off with it.
[config.md](config.md#telemetry) lists the other `telemetry` keys.
The Agent hook changes only what config.json or `.aidrian.local.json` sets in `models.claude`.
The compaction checklist steps aside whenever instructions are typed after `/compact`, which only Claude Code sends:
it is the one host whose compact command takes them and whose `PreCompact` payload carries them. OpenCode's
`session.compact` on 2.6.7 is a bare command, and Codex's `PreCompactCommandInput` has no such field.
OpenCode's native compaction callback supplies the same static text as summary context, whatever the session's start
did, since the checklist needs no folder and no session read: a session the bridge cannot place, a child whose own
folder is gone included, loses its start lines, never the summary's instructions. That is the callback the bridge
tries to register for the checklist.
Which callback it tries is chosen once, at setup ([the rule](providers/opencode.md#the-compaction-callback)): a setup
the rule does not give the checklist callback tries a notice-only callback, which carries the notices alone, or none,
and a checklist callback OpenCode refuses is not replaced by either.
It receives no custom instructions and runs no blocking `PreCompact` script.

## Bash rules

| Rule | Blocks | Override |
| --- | --- | --- |
| Git hook bypass | Skipping or turning off git hooks, and setting `AIDRIAN_ALLOW_MAIN_COMMIT`, the [commit guard](#commit-guard)'s override | none |
| Git amend | `git commit --amend`; the deny names a follow-up commit, which a squash merge folds in, and `aidrian lint` fails a skill or agent that asks for an amend | `AIDRIAN_ALLOW_GIT_AMEND=1` |
| Reset revert | `git reset --soft <commit>`, or a mixed reset to one, when `<commit>` is not an ancestor of HEAD, such as `origin/main` after it moved: the index or working tree keeps HEAD's files, so the next commit reverts everything the base gained. A reset to an ancestor, a hard reset, a reset of paths (`--`, `-p`, `--patch`, `--pathspec-from-file`), and one git cannot read all run. A soft or mixed reset with any git command before it on the same line, in any checkout, is refused without reading ancestry: a fetch, pull, remote update, commit, or rebase run first can move HEAD or the commit after the check read them, so the refusal says to run the reset as its own call, which is checked against the refs as they are. That splits the rebase-then-reset route into two calls: `git rebase <base>`, then `git reset --soft <base>`. The refusal quotes a ref the shell would read. Its one process is `git merge-base --is-ancestor`, bounded at 1 s, for a reset it matched | `AIDRIAN_ALLOW_RESET_REVERT=1` |
| Kill by name | Killing processes by name | `AIDRIAN_ALLOW_PROCESS_KILL_BY_NAME=1` |
| Command-line listing | Listing the command lines of other processes | `AIDRIAN_ALLOW_PROCESS_ARGS_LISTING=1` |
| Shell startup file | `aidrian shell-init <shell> --install` or `--uninstall` from any agent, the main session's included, with `--wrap` or without: both write the Human's `~/.zshrc` or `~/.bashrc` ([Replacing the terminal](handoff.md#replacing-the-terminal)). It reads the command in a substitution, `sh -c`, `eval`, a heredoc or pipe fed to a shell, and carried by `xargs`, `find -exec`, `watch`, `script`, `parallel`, `arch`, or a shell the walk does not read, such as `fish -c`, and an interpreter's code or input that names it, such as an inline node or bun script that imports the CLI or `shell-init.mjs`, whose refusal opens with the route for text that only quotes the command. A commit message or a `gh api` body that quotes it runs. Out of sight: a flag behind a variable, a script file that runs it, and a shell alias or function that hides it | none: the deny says to hand the Human the command with the `!` prefix |
| Counting grep in `&&` | A `grep -c` whose exit status an `&&` chain reads | `AIDRIAN_ALLOW_GREP_EXIT_CHAIN=1` |
| Dependency link | An `ln` of a `node_modules` or `.venv` folder: a package manager run in the copy installs through the link and changes the original's packages. The deny sends the agent to install in its own task worktree, where `aidrian worktree new` already runs the project's bootstrap. For a worktree under review it names no install and no command: the reviewer installs nothing, there or in a copy, reviews read-only or reports that the run needs the pull request's own task worktree, and leaves that run to its owner. A pull request controls its tree, its bootstrap, and its package manager's hooks, so any install there runs its code | `AIDRIAN_ALLOW_DEPENDENCY_LINK=1` |
| Interactive alias | A bare `rm`, `mv`, or `cp` that the session's shell has as an alias that asks for confirmation, such as `rm -i`, unless the call's own flags stop it from asking, as `rm -f` does. An agent's command has no terminal to answer, so the action is skipped, often with no error, or the call hangs. Claude Code only | none: the deny names `command rm`, which skips the alias |
| Pull request body | A pull request body without the required sections, or with the footer; the [contract](config.md#pull-request-contract); a `## Tests run` line that says a test command passed with no [finished run](#check-runs) to show it | `AIDRIAN_ALLOW_PR_BODY=1` |
| Stale body file | A `gh pr` or `gh issue` post of a body file last changed before this session began, which holds an earlier session's text | none: the deny names the write or the copy that passes |
| Public text, when turned on | An issue, pull request, or comment whose text matches [`github.publicText.patterns` or `.banned-terms.local`](config.md#public-text), or that the rule cannot read | `AIDRIAN_ALLOW_PUBLIC_TEXT=1` |
| Attribution, when turned on | An agent's commit or new pull request without the [attribution](config.md#attribution) lines | `AIDRIAN_ALLOW_UNATTRIBUTED=1` |
| Review gate, when turned on | Asking the review bot before a review is on record ([config.md](config.md#review-gate)) | `AIDRIAN_ALLOW_UNREVIEWED_REQUEST=1` |
| Review rounds, when a review bot is set | Setting `AIDRIAN_ALLOW_EXTRA_ROUNDS`, and asking the bot for a review outside `aidrian pr`, which counts rounds first ([config.md](config.md#review-gate)) | none: on the Human's answer, typed grant, or own run of the raise in the session's prompt, the exact raise runs ([review.md](review.md#unattended-rulings)) |
| Review sign-off | `aidrian pr signoff`, `--last` included, which records the Human's sign-off of a flow under their name ([review.md](review.md#sign-off-by-the-human)) | none: the Human runs it in their own shell |
| Decision answer | `aidrian decisions set` or `undo` from a subagent, which carry out the Human's answer on a decision ([Decision markers](project-folder.md#decision-markers)) | none: the main session runs them on the Human's word |
| Project run start | `aidrian project init` from a subagent, which would make it the driver of a [project run](config.md#project-run) | none: the main session runs it |
| Extra round approval | `aidrian pr extend <PR> --human approve` without the Human's answer in the session ([review.md](review.md#extra-rounds)) | none: the Human answers, or runs it in their own shell |
| Round limit delegation | `aidrian pr delegate <PR>` without the Human's own answer to the merge guard's round-limit question in the session that leaves the ship decision to the session, and from a subagent ([Merge guard](#merge-guard)). Verified on Claude Code 2.1.295 to 2.1.328 in the terminal; in the desktop app, and on Codex, whose transcript the rule cannot read, the Human runs it | none: the Human answers, or runs it in their own shell |
| Round cap stand-in | `aidrian pr file-findings <PR>` from a subagent, which records [full autonomy's](config.md#the-round-cap-floor) stand-in for the Human's answer at the round cap | none: the session that owns the pull request runs it |
| Residual stand-in | `aidrian pr file-residuals <PR>` from a subagent, with `--security` or not, which prints the judge's brief or records [the residual floor's](config.md#the-residual-floor) stand-in for the Human on a table acceptance above low or [on a security finding](config.md#the-security-floor) | none: the session that owns the pull request runs it |
| Quota fallback choice | `aidrian pr review <PR> --quota-fallback` without the Human's pick in the session ([review.md](review.md#out-of-quota)) | none: the Human answers, or runs it in their own shell |
| Product feedback answer | `--by human` on a [product feedback](config.md#product-feedback) item without the Human's answer in the session | none: the Human answers, or runs it in their own shell |
| Product feedback post | `aidrian pr product-feedback post` on a pull request from outside the team without the Human's answer in the session, and from a subagent | none: the Human answers, or runs `post` in their own shell |
| Ready hold, in a project that runs product feedback | Marking a draft ready while its [product feedback](config.md#product-feedback) is owed ([Ready hold](#ready-hold)) | `AIDRIAN_ALLOW_UNHELD_READY=1`, set by a person in their own shell before the session |
| Ready checks | Marking a draft ready while a check on its head has not finished, or before a check its last edit re-queues has shown, and editing a title or body in the same call as a ready ([Ready checks](#ready-checks)) | `AIDRIAN_ALLOW_UNHELD_READY=1`, the ready hold's, set the same way |
| Merge guard | Merging a pull request while a review it owes is open, or the review of its head has not finished ([Merge guard](#merge-guard)) | none: the Human answers the guard's question, "Merge anyway" or, at the round cap, "Merge with the findings filed", or merges in their own shell; at the round cap with every open finding low, the Human's answer that the session decides, recorded with `aidrian pr delegate`; under `github.unattendedWaiver`, a verdict recorded with `aidrian pr waive`; under full autonomy, the open findings filed as one issue, recorded with `aidrian pr file-findings` |
| Push first, when turned on | A full test suite while the branch holds a commit older than `testing.pushFirstMinutes` that its remote copy lacks ([Push first](#push-first)) | `AIDRIAN_ALLOW_FULL_SUITE=1` |
| Main checkout, when turned on | A shell write to a tracked file in the main checkout; a git call there that makes a commit or moves the branch; after a `cd` it cannot trust, a relative write or a git call that may change the main checkout; and a relative write that lands there only if a `cd` inside it fails ([After a cd](#after-a-cd)) | `AIDRIAN_ALLOW_MAIN_WRITE=1` |

What each rule matches:

- Git hook bypass: `--no-verify` on commit, push, or merge; `-n` on commit; `HUSKY=0`;
  core.hooksPath set in any letter case through `-c`, `--config-env`, `GIT_CONFIG_PARAMETERS`, or `GIT_CONFIG_KEY_<n>`;
  `git config` writing or unsetting core.hooksPath;
  and any command that sets `AIDRIAN_ALLOW_MAIN_COMMIT`, inline (`VAR=1 cmd`), through `env`, or with `export`, `declare`,
  `typeset`, `local`, or `readonly`. The name in a quoted argument or a comment passes, and so does `env -u`.
  This rule reads `sh -c` bodies and heredocs or here-strings fed to a shell, as well as command substitutions.
- Kill by name: `pkill`, `killall`, `pgrep --signal`, `kill` fed by `pgrep` or `ps`, and `kill -- -1`. `kill <pid>` stays allowed.
  The deny of a plain `pkill` or `killall` names the `pgrep` that lists what it would stop, such as `pgrep -f 'next dev'`.
- Command-line listing: `pgrep -fl`, Linux `pgrep -a`, and `ps` without a format free of `args`, `command`, `cmd`, and `comm`.
  macOS `pgrep -a` includes ancestors rather than arguments, so it runs unless paired with `-fl`.
  Standalone macOS `ps -L` lists format keywords and runs; Linux `-L` lists threads, and mixed `-L` forms receive no keyword exception.
  On macOS `comm` is the full executable path, and for a process that sets its own title that title, arguments and all;
  `ucomm`, the accounting name, is neither. On Linux `ucomm` and `pgrep -l` show the task name,
  which a process can set itself, at most 15 bytes.
  A listing on the command line itself, or in a substitution of it, whose output reaches only `/dev/null` or a counter
  (`wc`, `grep -c`, `grep -q`) runs: `ps -p <pid> >/dev/null` and `ps aux | grep -c x` print no command line.
  Between the listing and the counter only `grep`, `head`, `tail`, `sort`, `uniq`, and `cut` may stand, with no operand
  but grep's pattern, no long option, no `sort -o`, and no word that may expand, an option value included.
  Inside `sh -c`, `eval`, `env -S`, or xargs a listing never passes.
  The deny starts with the command to run instead, the whole line with each listing replaced:
  `pgrep -fl x` and `ps aux | grep x` become `pgrep -d, -f x | xargs -r ps -o pid=,ppid=,etime=,ucomm= -p`,
  and a `ps` format trades `args`, `command`, `cmd`, and `comm` for `ucomm`.
  Suggestions omit `r` and `m`, whose sorting and thread meanings differ across macOS and Linux.
  Linux `-C <name>` is consumed and omitted as a pair, never read as BSD flag letters; macOS's operandless `-C` CPU option is omitted too.
  Current macOS and Linux `g`/`G` selectors consume their group operand in both the guard and its suggestion.
  Linux `-t -` selects processes without a terminal and stays in safe-format suggestions; the literal dash is not another option.
  A selector is not proof of process ownership: the kill-by-name rule remains unchanged.
- Counting grep in `&&`: such as `grep -c x log && npm test`. The deny starts with the line to run instead,
  each such count wrapped as `{ grep -c x log || true; }`, which keeps the count and the chain.
- Neither rule rewrites a segment that starts with a shell word (`if`, `while`, `!`), opens or closes a group or a `case`
  arm, or sits in a substitution whose text occurs twice in the line: that deny names the fixes in general.
- Interactive alias: `rm`, `mv`, or `cp` with an operand, written with no quote or backslash, where the shell looks the word up as an alias:
  after `;`, `&&`, or `|`, in a subshell, a substitution, a function body, or a `case` arm, and after an assignment, `!`,
  `time`, `coproc`, or `nocorrect`. `command rm`, `/bin/rm`, `\rm`, and a call behind another wrapper, such as `env`, `sudo`, or `xargs`, run,
  and so do a nested shell's, as in `sh -c 'rm x'`, which loads no alias, and a call with no operand, such as `cp --help`.
  The alias comes from the host ([`capabilities.shellAliases`](providers/adding-a-host.md#the-adapters-fields)), and counts when its
  value runs the tool with a flag that asks: `rm -i` and `nocorrect rm -i` do, `trash` and `rm -v` do not.
  The alias's flags, then the command's, are read in order as one list, which ends at `--` or at the first operand, as on
  macOS: in `rm x -f` the `-f` is a file there, so the call is refused. For `rm`, `-i` asks, and `-f` and
  `--interactive=never` stop it. For `mv`, `-i` asks, and `-f` and `-n` stop it. For `cp`, `-i` asks and only
  `-n` stops it, since `cp -i -f` still asks. So with `rm` as `rm -i`, `rm -rf x` runs and `rm -fi x` is refused.
  `rm -I` counts only with a recursive flag, more than three operands, or one that may expand, such as `*.log` or `$list`,
  and `-f` does not stop it, as on macOS; GNU's `rm` would not ask then, and the call is refused there too.
  An `unalias rm` in the same call does not lift the refusal: zsh parses the call whole before it runs any of it.
  Verified on Claude Code 2.1.353, from its [shell snapshot](providers/claude-code.md#shell-aliases); Codex and OpenCode declare no
  aliases, so the rule lets every command run there, as it does when the aliases are not known.
  Not seen: a call in a timed group, as in `time (rm x)`, a flag in a variable after a forcing one, a function named `rm`,
  a global alias, the word after an alias whose value ends in a space, `eval`, and a script.
  Refused though it would run: a forcing flag in a spelling the rule does not read, such as an abbreviated `--forc` or one in a
  variable, a word named after a tool in `[[ a && rm ]]` or a `for ((…))` header, a call whose answers arrive on its input (`yes | cp -r a b`), and an `mv` or `cp` to a target that does not exist.
  `ln -i` and other tools are out of scope.
- Pull request body: `gh pr create` or `gh pr edit` with a body that lacks a config.json `github.requiredSections` heading,
  or that carries the "Generated with [Claude Code]" footer; `gh pr create --fill`;
  and, when sections are configured, a non-web `gh pr create` with no `--body` or `--body-file`.
  With `github.pullRequest` set, also the title, the closed list of sections, the deferral and residual items,
  a body file in a shared temp folder, and a body identical to another open pull request's.
  These rules and the attribution rule's pull request lines follow the repository the call targets.
  The project is the one found from the folder gh runs in: `env -C`, or a `cd` when every link from it to gh is `&&` in the
  same shell (`cd /other && gh …`, `x; cd /other && gh …`). Anything else leaves that folder unknown: a `;`, newline, `||`,
  pipe, `&`, `!`, or subshell boundary after the `cd`, a `cd` that may not move the shell gh runs in (after `||` or in a pipe,
  negated, in a subshell, or under a wrapper such as `env`), and a folder a variable holds (`cd "$WT" &&`, `env -C "$W"`,
  whose value the rule never guesses). From a session in a project, a call there that posts text, a body, a title, a
  comment, or any create, is refused, by the pull request body, public text, and attribution rules alike, whatever its
  text: the rules of the repository it posts to cannot be read, and the session's never stand in for them. The refusal
  names the folder a leading `cd` went into, and the form that is read, `env -C <folder> gh …` or `cd <folder> && gh …`.
  So gh on a new line after `cd /other && cat > b.md <<'EOF'` is refused, since a failed `cd` would leave it in the
  session's folder: join gh on the heredoc's first line (`cd /other && cat > b.md <<'EOF' && gh pr edit 1 --body-file b.md`,
  then the body) or use `env -C /other gh …`. A leading `cd` into the session's own project, a call that names its
  repository with `-R`, a pull request URL, or `GH_REPO`, and a help, web, or dry run are not refused for the folder: a
  `-R` that names the session's repository is judged by the session's rules, and a deny then says whose rules they are.
  Naming the repository with `-R` gets none of these rules, as the next lines say.
  A call that names a repository other than that checkout's remotes, through `-R`, a pull request URL, or `GH_REPO`,
  gets none of these rules: that repository's config cannot be found from there, so its rules go unchecked.
  A `-R` that names a remote of the checkout, a fork's parent included, keeps them; so does a value the rule cannot read
  (`-R "$REPO"`), a checkout with no remote to compare, and a `GH_REPO` exported earlier on the same command line.
  A body file the same command writes first is read as that command writes it: `cat > file` or `tee file` fed a quoted
  heredoc, or a `cp` of a file the rule reads, also through a variable the line sets to a literal path (`F=…; cat > "$F"`).
  `--body-file -` reads the heredoc fed to gh. The rule fails closed where the shell could change what it read:
  a heredoc beside a `< file` or `<<< word` input, or fed to a descriptor other than 0 (`3<<EOF`); a `cat` write
  through a descriptor other than 1 (`cat 2> b.md`) or with standard output duplicated off it (`>&2`), while `2>&1`
  writes no file; a `tee` whose own output lands on its file, or on a target the rule cannot place; a body file a
  redirect writes, gh's own output on any descriptor included (`-F b.md {fd}>b.md`), a redirect's target read in the
  shell's own folder and a body file in the one `env -C` or `git -C` gives its program, as bash opens a redirect first,
  and the shell's folder known only as a `cd` joined by `&&` alone moves it, so after `cd x && true;` a relative
  redirect is one the rule cannot place, two names of one file, through a link, a `..` after one, or a second hard
  link, counting as one file, and two names not there yet as maybe one, so a write to either makes the other unknown,
  when they lie below the same existing folder, whatever its spelling, and each pair of the names below it is equal,
  equal but for ASCII letter case, or holds a character past ASCII, which a disk may fold in ways the rule never tries
  to match; two existing folders are never one, and a name whose file cannot be told counts as any; any
  command between the write and gh that is not a known reader (such as `sed -i`, a script, or a program fed code on
  stdin); and a variable a nested shell or substitution assigns, or one used inside it. Such a body is one the rule
  cannot read: gh then runs as its own command after it.
  The deny for a body it cannot read names the one cause that applies, never the whole list: a `--body` the shell builds,
  a body file path it cannot resolve, `--body-file -` with no heredoc, a relative path after a directory change, a file
  that does not exist yet, is not a regular file, or is one the hook cannot open, a redirect on gh onto its own body file, or another command on the
  line that changes the file first, whose deny says to run that command first, then gh as its own command.
  Only an unquoted number or `{name}` right against `<` or `>` names a descriptor: a quoted `--body '2'> /dev/null` is the
  body `2`, as bash passes it, and the rule checks it.
  A deny about where the body comes from states the cause first, then the two steps that pass: write the body to the one
  path the `pr-write` skill writes, `<state>/tmp/pr-body-<branch>.md`, written out for the project and the branch, then
  run `gh pr create --body-file` with that path. The footer deny says this project's rule takes precedence over the host's
  attribution instructions, that the `attribution.pullRequest` lines replace it when set, and that Claude Code's
  `attribution.pr` setting set to `""` stops the host from asking. The [start lines](#start-lines) say the same up front.
- Stale body file: every `gh pr` and `gh issue` call that takes a `--body-file` (`create`, `edit`, `comment`), in every project,
  whatever its config and whatever repository the call names. One body file serves a branch, so when the write of a new
  text fails, or another rule blocks it, the file still holds an earlier session's, and the post that follows publishes
  that. A file counts as changed at the later of its modification and status times. A body the same command writes first
  passes, a `cp` of the old file included, so the deny gives two ways on: write the new text, or read the old one and
  copy it on the gh line. The host's adapter tells when the session began ([`capabilities.sessionStartedAt`](providers/adding-a-host.md)):
  Claude Code from the first time in the session's transcript, Codex from the time in the session's id, OpenCode from the
  root session's creation time. A subagent's session is its root's, and a resumed one began when it first did.
  When the start is not known, the call runs. On OpenCode the rule runs only with [session guards](providers/opencode.md#limits),
  as every Bash rule does. Verified by `node --test` (`test/stale-body.test.mjs`) on each host's payload shape. On OpenCode 2.6.7, with session guards and a scripted loopback
  model, it refused a comment from a file older than the session and let the same file post once the session had written it
  (2026-12-22); no live Claude Code or Codex session has run it.
  Accepted residuals: a stale text this same session wrote still posts, since nothing dates the text itself;
  so does one whose rewrite on the same line failed while gh still ran, which joining the two with `&&` prevents; a file
  another process touched since the session began reads as new; `gh pr review`, `gh release`, and `gh api` are not read;
  and a session that starts afresh, as after a clear, refuses a body its predecessor wrote, until it is written or copied again.
- Public text: with a pattern from config.json `github.publicText.patterns` or the git-ignored `.banned-terms.local`,
  `gh issue create|edit|comment|close|reopen` and `gh pr create|edit|comment|close|reopen|merge` whose text matches a pattern:
  `--body` or `--body-file`, `--title`, the `--comment` of a close or a reopen, and the `--subject` of a merge.
  Each run of whitespace counts as one space, so a phrase wrapped across lines matches. GitHub keeps the old text in a public edit history that no API deletes, so this stops it before the first post.
  The body is read as the pull request body rule reads it, heredoc and `--body-file -` included, and a call that names another repository
  answers to the target repository for the config patterns and for text it cannot read. Private words hold for every call.
  The deny for a config pattern names the pattern, cut at 80 characters, never the text around the match, and says to rewrite the text as the rule or limit,
  keep the detail in the state folder, and that an edit does not remove what was already posted.
  A hit from `.banned-terms.local` is denied without the word, the pattern, or the text around it, here and in the recorded row:
  the deny says a private word from that file matched in the body, the title, the closing comment, or the merge subject,
  then names the line of the first hit, says to reword it, and says not to open the file.
  The rule runs before the pull request body rule, whose title deny quotes the title.
  The rule reads the file from the project root and from the main checkout, and uses both when both exist, as `scripts/banned-terms.mjs` does:
  git does not copy an ignored file, so a linked worktree normally has none. It reads a copy only when it is a regular file of
  modest size, so a link to one works; a copy it cannot read drops only itself. A line that does not compile drops only itself in the hook,
  and `aidrian check` names its line number, and fails on a copy git does not ignore, never printing what the file holds.
  The patterns of one command share a time budget, and one that runs out is dropped, as a bad line is.
  Private words are checked on every call of the command before any config pattern runs, so config patterns never use up their time.
  A rule of this hook that fails lets the command through that rule only; the later rules still run.
  A body or title the rule cannot read is refused, with the two steps that pass for a body, and that includes a device or a pipe given as the body file.
  The deny names the same one cause as the pull request body and attribution rules, from one read of the same reader (`bodyRead`), since this rule runs first:
  a script or `sed -i` that edits the body file on the gh line gets the step that passes, gh as its own command after it.
  A call with no body flag whose text would come
  from an editor, a prompt, a template, or the commit messages is refused too. `--fill` with no `--title` is refused the same way.
  `--web`, `--dry-run`, `--help`, `--delete-last`, and an edit, close, reopen, or merge with no text flag pass.
  With no pattern from either, the default, the rule refuses nothing: it reads only the config and looks for the file, which runs git once,
  and it looks up no remotes and reads no body. It never asks whether the repository is public: a project opting in is the signal.
  A pattern catches only obvious wording. It is no substitute for writing rules only: text that avoids the listed words passes.
  A dynamic body reads only a heredoc in the gh call's own words, never another command's on the same line.
  The rule reads only these commands: `gh api`, `gh pr review`, gh run through `xargs`, and the GitHub MCP tools are not checked,
  and neither is the alt text of an `--attach` file. A comment with attachments and no body flag is refused as having no body.
  The pull request body rule has no MCP counterpart in the GitHub MCP hook either, so a post through an MCP tool goes unread by both.
- Attribution: an agent's `git commit` whose message's last paragraph and `--trailer` options lack a configured trailer;
  and a `gh pr create` body without the configured `Authored-with:` and `Assisted-by:` lines.
  A body it cannot read is refused with the one cause the pull request body rule's reader names from one read (`bodyRead`).
- Review gate: `gh pr comment`, `gh issue comment`, `gh pr review`, and a `gh api …/issues/<n>/comments` POST whose body
  asks `@codex review`; `gh pr create --reviewer` and `gh pr edit --add-reviewer` naming `github.reviewer`. It gates a
  request to any repository this checkout's remotes name, not origin's alone, against a review of that same repository,
  as it does `aidrian pr await-review --request --repo <owner>/<name>` ([config.md](config.md#review-gate)).
- Review sign-off: `aidrian pr signoff`, with `--overrule`, `--accept`, and `--last` too, also as `node …/cli.mjs` or `node …/bin/aidrian`,
  and inside a substitution, `sh -c`, `eval`, or a heredoc or pipe fed to a shell. In a Claude Code session the
  Human runs it with `!`; if a host routes `!` through the hooks too, the Human runs it from another terminal.
  A sign-off with `--check` among its words runs: it is the dry run, which runs every refusal and records nothing,
  so a session can try a command before it hands it to the Human. A pipe into a shell that names a sign-off stays
  blocked, `--check` or not, since the rule cannot read it. Only a plain `--check` counts: one the shell builds at run
  time, such as `` `printf …`--check ``, is no dry run. An `aidrian` whose subcommand the shell builds at run time,
  such as `aidrian "$@"`, is denied too, and so is a program the shell builds (`$x pr signoff`,
  `"$(command -v aidrian)" pr signoff`) and a call only text names: `xargs`, `parallel`, `npx`, an interpreter's code,
  or a variable or alias whose words hold `aidrian … pr signoff`, as the product-feedback rule reads its own (its
  `textDenial`). The words may also stand as a script's list of them, quoted and apart by commas, as an inline node or
  bun script that imports the plugin's `cli.mjs` writes them, and `signoff` alone counts with an import of `pr.mjs`,
  whose command table holds it; the list may come before the import or after it. `signoff-status`, which only reads,
  is not `signoff`. A `--check` in such text is no dry run.
  A command that only handles text, such as `echo`, `grep`, `git commit -m`, also after `git -C <dir>`, or a `gh api`
  body, still runs. Only the product-feedback rules count a `gh api` body as a call, since a feedback record is a
  pull request comment.
  A refusal for a sign-off named only in an interpreter's code or input opens with the route for text that only quotes
  the command, as a handoff brief or a body for the Human does: write the file with the file tool, which the rule does
  not read, and go on. The sign-off's own refusal follows, for text meant to record
  one. A background session that rewrote its brief through a Python heredoc was refused three times in one run, told
  only to stop, then split the command's words to get past the rule. Text piped into a shell keeps the refusal alone. A subagent and a session no Human attends are refused these shapes outside a project too.
  When the session holds answers and none approves the call, the deny names the nearest miss: a word the shell builds,
  no question naming `<owner>/<name>#<PR>` or the head, no question or chosen option naming the `<flow>/<invariant>`
  written as one word, a chosen option naming another invariant, an answer that is not "Approve", or a checkout whose remotes need `--repo`. A subagent is told to return `status: needs_input` with
  the sign-off question and the command for its dispatcher, which has the answer route. The rule's message stops the session; at `human_required` naming one flow,
  once `--last --check` exits 0, it hands the Human the short form, `aidrian pr signoff <PR> --last`, short enough to
  type from a phone, which refuses any other stop. A long form runs on the Human's AskUserQuestion answer naming
  `<owner>/<name>#<PR>` of the repository it acts on ([review.md](review.md#answering-in-the-session)): its `--repo`,
  one of this checkout's remotes, else the one repository the remotes name; a checkout whose remotes name more than one
  needs the `--repo`. The rule reads no forge to learn it. A subagent's sign-off, one from a session no Human
  attends (its unattended mark), and one from a project run's driver are refused with no answer route, since a flow
  sign-off also writes the [sign-off store](review.md#merge-trust); the dry run still runs.
- Decision answer: `aidrian decisions set` and `aidrian decisions undo`, also as `node …/cli.mjs` or `node …/bin/aidrian`,
  and in `sh -c`, `eval`, or a heredoc fed to a shell,
  in a call with an `agent_id`. The main session has none, so it stays allowed. A subagent on a host that sends no `agent_id` passes too.
  A command it does not read as words is refused when its text names the call, as the sign-off rule reads its own
  (`textDenial`): `xargs`, `npx`, and an interpreter's code or input, such as an inline node or bun script that imports
  the CLI. The rule stops accidents and is no security boundary: a script file that runs the command passes.
  A script that imports `decisions-cli.mjs` and calls its command table with `set` or `undo` counts too. The three
  Human-only rules this list names after the sign-off, this one, extra round approval, and the shell startup file, open
  a refusal for an interpreter's code or input with the sign-off rule's route for text that only quotes the command: write
  the file with the file tool (`textRefusal`).
- Project run start: `aidrian project init`, as `aidrian`, `node …/cli.mjs`, or `node …/bin/aidrian`, and in `sh -c`, `eval`,
  or a heredoc fed to a shell, in a call with an `agent_id`. It stops accidents and is no security boundary: a form it
  does not read, such as `xargs`, `npx`, or an inline node script, runs.
- Extra round approval: `aidrian pr extend <PR> --human approve`, also as `node …/cli.mjs` or `--human=approve`, while the
  pull request's check at the cap waits for the Human. It runs when the session transcript holds an AskUserQuestion
  answer, given after the judge's verdict, to a question naming `<owner>/<name>#<PR>` of the repository the call acts on
  (`#<PR>` alone in a checkout with no remote) and the round it grants, `round <N>`, whose chosen option starts with
  "Approve". That repository is the call's `--repo`, one of this checkout's remotes, else the one repository the remotes
  name; with several, a call without `--repo` is refused, and the record read is that repository's. `--human deny` and `--verdict` run. With no check waiting for the Human in this
  machine's review record, as when the record came from another machine, the approval is refused.
  A command it does not read as words whose text names an approval, such as an inline node or bun script that imports
  the CLI, or `pr.mjs` and calls `extend` through its command table, is refused whatever the transcript holds, since the
  rule cannot tell which call it makes (`textDenial`).
  Each call in a chain is judged against its own pull request, and the deny names every call it refuses. A deny says
  why the transcript's answers miss: none after the verdict, none naming `<owner>/<name>#<PR>` or `round <N>`, or the label picked.
  While the check waits for the judge, the deny names the judge's route: run the `dispatch` the review step prints and record
  its verdict with `aidrian pr extend <PR> --verdict`. After a judge's stop, nothing waits for an answer, so the deny names the
  route to one more round instead: `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review <PR> --max-rounds <N>`, with `--with-bot`
  before `--max-rounds` when the step runs the bot, or `aidrian pr await-review <PR> --request` in its place when the bot's
  check stopped, since each counts its own rounds; on the Human's answer, on their typed
  `grant up to <N> review rounds on <owner>/<name>#<PR>`, or after their own run of that same raise ending in
  `--repo <owner>/<name>` with `!` in the session's prompt, which grants the same ([review.md](review.md#unattended-rulings)),
  naming `--repo <owner>/<name>` in a checkout whose remotes name more than one repository, as the review step's printed rerun does.
  An answer the rule cannot read, such as `--human "$X"`, counts as approve; a pull request it cannot read is refused.
- Round limit delegation: `aidrian pr delegate <PR>`, also as `node …/cli.mjs`, in a substitution, `sh -c`, `eval`, or a
  heredoc fed to a shell. It runs when this machine's review record of the repository the call acts on holds a review
  stopped at its round limit (`extension_check` or `round_limit`, nothing owed), and the session transcript holds an
  AskUserQuestion answer, given at or after that outcome, to the merge guard's round-limit question: its very text, which
  the guard and the rule build from the outcome's head and the open count, offered with exactly its two options. The
  latest such answer decides. One that starts with either option is that option: "Merge with the findings filed" (or
  "Merge anyway") the merge guard takes by itself, with nothing to record, and "Grant more review rounds" means do not
  merge, even with "your call how many" after it. Otherwise the answer must be the Human's own words and leave the
  decision to the session: the whole answer, with case, spaces, and a closing `.` or `!` aside, is one of a fixed
  English list, such as "whatever you recommend best", "you decide", "up to you", or "your call". A word before or after
  the phrase, such as a condition ("if CI is green"), a lean ("I would rather grant more rounds"), "stop.", or a quote
  mark, refuses it. The answer must also be one the host's adapter reads as the Human's own in the terminal
  (`humanAnswer` in `lib/hosts/`, [Adding a host](providers/adding-a-host.md#the-adapters-fields)): on Claude Code, not a
  sidechain, the `cli` entrypoint, and a permission decision whose source is `user_temporary`, as every AskUserQuestion
  answer carries on Claude Code 2.1.295 to 2.1.328 ([Answers the Human gave](providers/claude-code.md#answers-the-human-gave));
  an answer the desktop app, an SDK app, or a hook gave is refused, and so is every answer on a host whose adapter reads none.
  The rule binds to the record's head, never to the call's `--head`. A deny names the nearest miss and never quotes the
  Human's answer. A subagent's call (one with an `agent_id`) is refused: the Human answered the main session. With no
  review stopped at its round limit in this machine's record, as when another machine ran the review, the Human runs the
  command in their own shell. A pull request number or subcommand the shell builds at run time, a shell fed text the
  rule cannot read that names the command, and a program that runs its words as a command and names it are refused:
  `xargs`, `find -exec`, `watch`, `script`, `parallel`, `arch`, `npx`, `bunx`, `npm exec` (also after the manager's
  options and their values, as `npm --yes exec` and `npm -w a -w b exec`), `pnpm dlx`, `yarn dlx`, `bun x`, inline code
  (`node -e` or `-pe`, `python3 -c`, `perl -e`, `ruby -e`, a versioned name such as `perl5.34` included, the same table the
  [agent gates](#agent-gates) guard of config files reads, and `deno eval`), and a program name the shell builds, such as `$A` or `"$(command -v aidrian)"`. So is such a
  program that leaves aidrian's `pr` subcommand for itself to fill in: `xargs aidrian pr`, which adds its input, a
  `{}` it replaces (`find -exec aidrian pr {}`), or xargs's replace string (`xargs -I S aidrian pr S`). The repository is the call's `--repo`, one of this checkout's remotes, else the one repository the remotes
  name, as for the extra round approval.
- Round cap stand-in: `aidrian pr file-findings <PR>` from a subagent (an `agent_id` in the hook input), also as `node …/cli.mjs`,
  in a substitution, `sh -c`, `eval`, or a heredoc fed to a shell, and a call whose `pr` subcommand the shell builds at
  run time. A shell fed text the rule cannot read as commands is refused when that text names `file-findings`. The main
  session runs it; the command itself checks the rest ([The round cap floor](config.md#the-round-cap-floor)).
- Residual stand-in: `aidrian pr file-residuals <PR>` from a subagent, read as the round cap stand-in is. A shell fed
  text the rule cannot read as commands is refused when that text names `file-residuals`. The main session runs it,
  so the judge it names is one that session dispatched ([The residual floor](config.md#the-residual-floor)).
  Both stand-ins are refused too when a program that runs its words as a command runs them, such as `xargs`,
  `find -exec`, or `npx`, or fills in the `pr` subcommand at run time, as the round limit delegation rule reads it:
  where the name follows `aidrian pr`, or a word the shell builds at run time, or stands in a command or code such a
  program is given, as in `xargs sh -c '…'` or `node -e '…'`, that names aidrian too. A word that only names one, as in
  `find . -name file-residuals.md`, runs nothing and passes.
- Quota fallback choice: `aidrian pr review <PR> --quota-fallback agent:<name>` or `--quota-fallback human`, also as
  `node …/cli.mjs` or `--quota-fallback=<value>`. It runs when this machine's review record of the repository the call
  acts on holds a quota stop and the session transcript holds an AskUserQuestion answer, given after that stop, to a
  question naming `<owner>/<name>#<PR>` of that repository (`#<PR>` alone in a checkout with no remote) and the quota,
  that picks that exact value: an option starting "Run a critic agent" authorizes `agent:critic` only; any other agent
  needs an answer that names it, "Run a <name> agent" or `agent:<name>`; and `human` needs "The Human reviews it".
  That repository is the call's `--repo`, one of this checkout's remotes, else the one repository the remotes name;
  where they name several, a call with no `--repo` is refused, and no other repository's record of the number counts.
  A value or a pull request the rule cannot read is refused.
- Product feedback answer: on only where the state folder holds `product-feedback/`, save two cases that also reach a project
  without the feature, as [With the key off](config.md#with-the-key-off) says. One is a call whose folder or project it cannot
  read (below); the other it judges anywhere: a command that also runs `record`, or an aidrian call whose subcommand it cannot
  read, such as `aidrian $X && aidrian $Y`, beside a call that claims a human or that it cannot read (below).
  It reads `aidrian pr product-feedback answer` with `--by human`, `--by=human`, or a word it cannot read, also as a
  runner, such as `node`, given `…/cli.mjs` among its arguments, and `aidrian audits record` with the same, on a key a
  [feedback record](config.md#product-feedback) lists, before and after its answer. A call with an `agent_id` is refused, whatever key
  it names. A main session passes only when the transcript holds an AskUserQuestion answer, given after the record was written,
  to a question naming `#<PR>`, not after a `/` or a word character, the item's id, and its title in double quotes, and no other item,
  whose chosen option is that decision alone. The accepted labels are the decision, `fix-now` also as "Fix now", in any case and with
  at most a closing `.` or `!`, and the decision with the exact suffix ` (Recommended)`, as "Fix now (Recommended)". Nothing else
  may follow it: "Drop nothing, keep it open" is no drop, and "Fix now, in this pull request" is refused, since a typed reply and a
  picked label read the same. A note goes in the option's description, and the refusal says so.
  In the question, only the quotes the title itself holds may differ: a double quote dropped or written as another quote mark, and an
  apostrophe or single quote straight or curly (`titleSpans` in `lib/feedback-record.mjs`). An id or another item's title inside this
  item's own title names no other item. [`items <PR> --json`](config.md#the-commands) prints, in each open item's `ask`, the question
  and the labels that pass, so the first ask can be recorded.
  Host coverage: only Claude Code gives the rule an answer to read, its transcript's AskUserQuestion result, checked with `node --test`
  on fixtures of its shape. On OpenCode and Codex no answer counts, whatever a tool input, a result, or an environment variable holds: the
  rule refuses, and on OpenCode the command itself does too. The Human runs the commands `ask` lists in their own shell. What each
  host's question tool gives, and why it is not read, is in [OpenCode](providers/opencode.md#workflow-probes) and
  [Codex](providers/codex.md#answers-to-its-question-tool).
  A call whose folder or project it cannot read is refused only while this machine keeps product feedback: a `product-feedback/` folder
  in a project's state folder under the state root, in a state folder that config.json `state.dir` moved, which every
  `aidrian pr product-feedback` command that writes (`record`, `answer`, `recheck`, `post`, `diff`) notes in the state root's
  `feedback-folders/` before it writes or calls GitHub (a note that cannot be written stops the command there), or in the
  current project's state folder. A moved folder whose feedback was
  written before that note existed is seen once its next write notes it. That is a call after a `cd` it cannot
  follow, such as `cd "$D" &&`, `cd ~/x &&`, `(cd "$D"; …)`, `pushd "$D" &&`, or `env -C "$D"`; after a `cd` whose word the shell
  expands, such as `cd ../proj[B] &&`, or a `cd` or `pushd` with two operands, as zsh's `cd old new`; in a folder, or with a
  `--project`, that is no existing directory; in any folder but the current one when the command or the environment holds a `CDPATH`,
  such as `CDPATH=.. cd projB &&`; or with a dynamic, expanding, or `~` `--project`.
  Such a call, `--project $P` with no `--by` included, may claim no `--by human`, so its deny says only that the rule cannot read
  which project or words it holds. Where this machine keeps none, such a call passes, a subagent's included.
  A deny says why the transcript's answers miss, and names the question to ask. With no such transcript, as on Codex or in an unattended
  run, the Human runs it in their own shell.
  A call refused for a word the rule cannot read names that word. When it does not say `--by human`, as with `--by session` and the
  pull request's URL in a shell variable, the deny speaks of that word alone, and asks for each one written out.
  A `--by`, pull request, item, decision, or subcommand it cannot read is refused, and so is any word the shell expands: one holding
  an unquoted `*`, `?`, `[`, or a brace list or range, wherever quotes sit around it, a `--reason` or other prose value included,
  since it can become several words, one of them `--by`. A quoted brace or bracket is a character: `'F{1..1}'` is read as written.
  So is a dynamic value that is not one quoted scalar: `--reason "$R"` runs, and `--reason $R` or `--reason "$@"` does not.
  A report or key the shell expands, such as `F{1..1}`, `F{1..1}' '`, or `'<report>#'F{1..1}`, is a key it cannot read: refused while
  a record lists any item, and passed when none does, since no key is held then. So is a bare number two repositories' records hold. A dynamic program whose words read as either call is judged as that call.
  It reads the call through `sh -c`, `eval`, a substitution, and a heredoc fed to a shell. It refuses text fed to a shell that names
  either command, and `xargs`, `parallel`, or a shell fed unread text on a line naming a call: `product-feedback` and `answer`, or
  `audits` and `record` while a record lists a key, together with `--by` and `human`.
  It also refuses a command it did not judge whose own words or heredoc name a call, such as `find -exec`, `npx`, an interpreter, a
  variable's assignment, or a git global option, unless that command only handles text. So a commit message, `grep`, `rg`, `cat`, `tee`,
  `echo`, `printf`, `git log`, or `gh pr comment` may name a call, as long as a pipe out of it ends in another such command.
  The one word `product-feedback-answer`, as in the name of the rule's own file, names no call, whatever command holds it.
  It runs no gh, so it finds a record by the pull request's number.
  A command that also runs `aidrian pr product-feedback record`, or an aidrian call whose subcommand it cannot read, can write the
  record a call is judged against only after the hook ran, a first record included. There every `audits record` or `answer` that
  claims a human, or that it cannot read, is refused whatever is on disk, a subagent's with the subagent deny, and the deny says to
  run `record` on its own first. A command with neither call sees nothing new from this.
- Product feedback post: `aidrian pr product-feedback post`, also as a runner given `…/cli.mjs`, and through `sh -c`, `eval`, and
  a heredoc fed to a shell, read with the answer rule's helpers. `record` stores `limited` in the record, from the reads and the rule
  of `aidrian pr resolve`: a branch from another repository, a base that is a fork, or an author with no standing in the repository.
  The rule is on only where the state folder holds `product-feedback/`, and holds a post only when a record of that pull request
  does not say `limited: false`, so a member's pull request posts as before. There a call with an `agent_id` is refused, and a main
  session passes only a `post` run as its own command, with at most a plain `cd <folder> &&` before it and no redirect that writes
  a file, from the skill's own `<state>/tmp/product-feedback-<PR>.md`, when the transcript holds an AskUserQuestion answer, given
  after that file was last written, to a question naming `#<PR>` and posting, whose chosen option is `Post` alone. A comment
  rewritten after that answer, in a separate command, needs a new one; a held post beside another command the rule can read, such
  as a `sed -i`, `cp`, `tee`, or `>` on the comment, is refused, and the deny says to run `post` as its own command. A pull
  request, body file, or subcommand it cannot read is refused while a record holds a post; so is text fed to a shell, `xargs`,
  `parallel`, or a command it did not judge, such as `npx`, whose words name `product-feedback` and `post`, and a post in the same
  command as `record` or an aidrian call it cannot read. The one word `product-feedback-post`, as in the name of the rule's own
  file, names no post. The deny says the Human can run `post` in their own shell.
- Ready hold: `gh pr ready` with a number, a URL, a branch, or none, with `-R`, `--repo`, or `GH_REPO`, and with quotes,
  backslashes, or a line continuation the shell takes out anywhere in its words (`r""eady`, a backslash and a line break
  inside `ready`), but a last `--undo` with no value or a true one, read only when every word is written out, as the merge
  guard's entry below says, and a
  `gh api` call to any spelling of the graphql endpoint that names `markPullRequestReadyForReview` ([Ready hold](#ready-hold)).
- Ready checks: the same `gh pr ready` calls, but not the `gh api` form, and a `gh pr edit` with `--title`, `--body`, or
  `--body-file` (`-t`, `-b`, `-F`), or any `gh pr create`, in the same command as one ([Ready checks](#ready-checks)).
- Merge guard: `gh pr merge` but `--disable-auto` and a read of its `--help` or `-h`, `--auto` included, and a `gh api repos/<owner>/<name>/pulls/<n>/merge`
  sent as a PUT or a POST, a query or fragment after it included ([Merge guard](#merge-guard)); for a session no Human
  attends, also a `gh api` call a word the shell fills in may turn into a merge. A switch is read only when every word of the gh command is written
  out. A word the shell fills in or expands, quoted or not, anywhere in it, a `--body "$BODY"` included, may be any option, a
  cluster, or a value that eats one, so then no switch exempts and `--auto` counts as on. With every word written out, gh's
  reading holds: the last of a switch given twice wins, and `-h` anywhere prints help. So `--help`, `-h`, and
  `--disable-auto` exempt when on; `gh pr merge 7 --help=false`, `gh pr merge 7 "$X" --help`, and
  `gh pr merge 7 --help --body "$B"` are judged as `gh pr merge 7`; `gh pr merge 7 --auto --auto=false` merges at once; and
  `gh pr merge 7 "$X"` and `gh pr merge 7 --auto=false --body "$BODY"` count as `--auto`. To merge a body the shell builds,
  write it to a file and pass `--body-file` with a literal path. This is no unread input: the guard reads the command, and
  a switch the shell may still fill in is a possible auto-merge, which it refuses on purpose.
- Push first: a command of `testing.fullSuite` as written, through wrappers such as `rtk` and redirects, in the folder a leading
  `cd` names; `npm test -- <file>` runs no full suite. [Push first](#push-first) says when it refuses.
- Main checkout: `>`, `>>`, `tee`, `sed -i`, `perl -i`, `ruby -i`, `cp`, `mv` and `git mv` (sources and destination), `rm`, `git rm`, `unlink`,
  `touch`, `mkdir`, and `rsync` (sources too under `--remove-source-files`); a branch switch or `git add -A` there;
  a `cp`, `ln`, `install`, `mv`, `git mv`, or `rsync` into a folder also writes the file it makes there,
  `<folder>/<source's last part>`, or the source's relative path under `rsync -R` and `cp --parents`, when the text shows
  a folder (`-t`, `--parents`, two or more sources, a closing slash, `.`, `..`, or `ln` with one operand) or the
  destination is a folder on the disk, so the config guard judges it the same way;
  `rsync` does so for each source with no closing slash, or every source under `-R`, since one with it copies its
  contents, a source spelled `host:path` by its path part, since an `-e` shim can make it local, a single-colon
  destination (`host:path`, `user@host:path`, or `[::1]:path`) likewise when the remote shell the call names
  (`-e`, `--rsh`, or an `RSYNC_RSH=` it sets itself, as a prefix or through `env`) may run here: its first word is
  anything but a bare `ssh` or `rsh`, or one by its absolute path in `/usr/bin`, `/bin`, `/usr/local/bin`, or
  `/opt/homebrew/bin`, such as `./sh` or `./ssh`, with the names it makes there; under such an `ssh` or `rsh`,
  with none named, or as `host::module` or `rsync://host/module`, a remote destination writes nothing here, and an
  `RSYNC_RSH` exported earlier or inherited, a shim on `PATH` named `ssh`, or an `ssh` or `rsh` that reaches this
  machine, is not read
  ([OpenCode residuals](providers/opencode.md#rules-for-the-other-hosts-sessions)); and a `/./` marker by
  the path with and without the part before it, as GNU rsync and openrsync differ, whatever the destination is, since
  rsync never renames a folder source (so `rsync pkg/x.md new.md` also names `new.md/x.md`);
  and there `git commit`, `commit-tree`, `cherry-pick`, `revert`, `rebase`, `am` (all but `--abort` and `--quit`),
  `merge` and `pull` but a `--ff-only` toward the default branch's upstream, and a `git reset` of anything but named
  files ([Main checkout](#main-checkout)).
  After a `cd`, `pushd`, or `popd` that leaves the repository's checkouts, names a missing folder, or names one it cannot
  read (`cd "$S"`, `cd ~/x`, `cd -`), also a relative write, a glob included, and any git call but a read, such as
  `git init` or `git commit`, that would act on the main checkout if that `cd` failed.
  After a `cd` inside the main checkout, a relative write that lands there only if that `cd` fails, such as
  `cd build && echo x > a.txt` ([After a cd](#after-a-cd)).

Each rule is a file in `plugins/aidrian/lib/rules/`; a rule that reads only `gh` commands, such as the pull request body rule, is in `rules/github/`.
Each block is recorded: [Recorded blocks](#recorded-blocks).
A rule reads the command the way the shell splits it.
It sees through `sudo`, `env`, `timeout`, `command`, `rtk`, and similar wrappers, and ignores text in quotes, comments, and heredocs.
`builtin` counts as a wrapper only before `command`, `exec`, `eval`, or another `builtin`, the builtins that run another command;
`builtin cd` stays `builtin`.
It also peels zsh's precommand modifiers, `noglob`, `nocorrect`, and a bare `-`, and zsh's `repeat` with its count, as in `noglob git reset --hard HEAD^`.
In a `case` arm it reads the command after the pattern: a word that ends in an unquoted `)`, as `x)`, `*)`, and `"$x")` do,
or a word before a bare `)`, as in `a ) git push`. A function definition is read from its body, `f()` or `f ()` alike.
A quoted word that ends in `)`, such as `"$(command -v gh)"`, is a program word the shell builds, never a pattern.
The command behind a zsh modifier, `repeat`, or a spaced pattern or function name may never run:
bash has no `noglob`, `repeat 0` runs nothing, and an arm may go untaken or a function uncalled.
Those reads only refuse: a `cd` behind one moves no rule's folder, and a test run behind one adds no row to the [check-run record](#check-runs).
`aidrian test run --` is a wrapper too: every rule judges the command behind it, at any spelling of aidrian's path and
nested in itself, `node -- <script>` and `bun run <script>` included. Written without the `--`, or with an option, it stays
aidrian's own command, which refuses to run anything. When the shell builds its `run` or `--`, as in
`aidrian test run $'--' npm test`, or eight other wrappers stand before it, no rule can tell what aidrian runs: the command
then reads as one whose program the shell builds, as `$X npm test` does.
Four shapes still hide the program from every rule: a case pattern glued to its command (`*)git push`),
a function head with a space inside its parentheses (`f ( ) { git push; }`),
a zsh glob qualifier on the program path (`/usr/bin/git(N) push`), and an array assignment before the command (`x=(a b) gh pr merge 5`).
A long option it blocks also matches the shorter prefixes the program accepts, such as `--no-veri` for `--no-verify`,
`--am` for `--amend`, and `--cou` for grep's `--count`.
Every rule also reads the command substitutions that run: `$(…)`, backticks, `<(…)`, and those in a heredoc that expands.
Pending heredoc bodies are read in declaration order before ordinary commands resume, each with its own delimiter
quoting and input descriptor. An ordinary `<<` delimiter matches its whole line exactly: leading or trailing spaces
and tabs are body text. `<<-` strips leading tabs, not spaces, from body and delimiter lines. Quoting still decides
whether the body expands. The same delimiter policy keeps parentheses inside a body from closing a surrounding
command substitution early. Expansion discovery reads the logical body after tab stripping, including nested
heredocs. Each input keeps its original command owner even when a standalone redirection emits no command:
its quoted data never becomes the next shell's input, while its unquoted substitutions remain executable.
Display spans and token sources are UTF-16 coordinates and spelling relative to the exact string supplied to
that lexer call. On the original command they are physical; on a recursively supplied logical body they are
local to that body, not offsets into the parent command. Equal body text does not establish common ownership.
Double-quoted expansion metadata is read before escape removal: an escaped dollar or backtick is literal in
the outer shell, even when the decoded child command may expand it later.
This is bounded shell reading, not a complete shell syntax validator.

The shared shell-mode reader distinguishes inline code, stdin, a script operand, and an unknown selection.
Its inline and script operands are the original normalized tokens, retaining identity, empty text and expansion
metadata. `-s`, including grouped `-es`, selects stdin; `--` and bare `-` terminate option parsing.
With no selected inline command or explicit `-s`, a following operand is the script, otherwise no operand means
stdin. Thus `bash -` reads its input, `bash - script.sh` does not execute redirected input as code, and
`bash -s - script.sh` still reads stdin. Text after option termination cannot reopen `-c` or `-s` selection.
Dynamic mode selection or a missing required operand leaves execution unknown. The bounded target, agent-gate
and git-state readers infer no child action from that unknown mode; independent outer writes, substitutions,
interpreter checks and textual gates still apply. The shared command walk retains an unread marker, which
readers such as the merge guard judge under their existing unread-text policies. No inferred child action is
not a proof of safety, and no script file is opened by this reader.
The process rules also read `sh -c`, `eval`, and `xargs`. The git hook bypass, attribution, pull request body, extra round
approval, quota fallback, product feedback answer and post, and merge guard rules read `sh -c`, `eval`, and a heredoc or here-string fed
to a shell; the last four refuse text piped or scripted into a shell that names the command they guard, such as
`echo 'gh pr merge 5' | bash`.
The ready hold reads them too, and refuses text fed to a shell, or a shell's `-c` string or `eval` words built by a command
substitution, that holds the word `gh` and a word close to `ready` (`"ready"`, `re""ady`, printf's `re%sdy`), or names
`markPullRequestReadyForReview`, in a project where git says product feedback is on.
The quick look of the ready hold, the ready checks, and the product feedback answer and post rules, which spares every other
command the full read, and the reads of fed text of the merge guard, the ready hold, and the product feedback answer and post
rules, read the text as the shell reads its words (`shellPlain` in `lib/shell-lex.mjs`): a backslash and the line break after
it are dropped, then every quote and backslash, so `r""eady` and `r`, a backslash, a line break, and `eady` each read `ready`,
and `aid""rian pr prod""uct-feedback answer` names the answer call.
A command reached only through a script or an interpreter such as `python -c` is out of their sight.

The product feedback answer rule has limits it accepts, so a reader does not take it for more than it is:

- A session with a shell can forge `record.json` or `triage.json` directly, the limit the review record shares.
- It reads every AskUserQuestion result of the transcript as the Human's, without the
  [marks of a terminal answer](providers/claude-code.md#answers-the-human-gave), which the desktop app and versions before 2.1.295 do
  not write. So an answer an SDK callback or another hook gave to the question tool would count, if the
  host writes it in that shape.
- A main session can write `auto: false` to the main checkout's local file, since the guard stops only subagents. The deny never
  names the opt-out as a route, and `aidrian pr product-feedback status --json` then gives `opted_out`.
- `recheck confirmed` is the session's word that a fix works, and it needs only a different head, so a force-push back counts.
- A `record` of a later run copies an existing decision under the new finding's key: a copy of an answer already given, never a new one.
  The rule holds no key before a record lists it, so a word given in an earlier command runs, and counts for nothing; one in the same
  command as `record`, or as an aidrian call it cannot read, is refused, since it would land after adoption. Out of its sight: a word
  started in the background before `record`, such as `sleep N && aidrian audits record … --by human &`, which lands after a `record`
  that a later command runs. A `by: human` entry `record` finds under a key it adopts, which it did not copy there, leaves the item
  owed until a later decision replaces it, and a verdict settled before adoption, whatever decision overwrote that entry since, still holds until the Human answers `decided --by human`
  after adoption, which the rule asks for ([Product feedback](config.md#product-feedback)).
- `--none-found --read-by` is the session's word that a read ran.
- `diff.patch` keeps the pull request's code in the state folder with default file modes, the same exposure as other local state.
- A token broken across a line passes `post`, and `<?` and similar hidden text survive neutralizing.
- A carried finding whose item was already answered is owed again.
- Answered feedback stays clear after later pushes, since later commits stay unwalked unless someone uses `--full`:
  a decision, so there is no stale-head reason.
- `answer` checks the form of `--doc`, but not, as `aidrian audits record` does, that the file and section exist.
- `aidrian pr product-feedback status` run from a folder a session made its own project reads `off`.
- `post` reads the `product-access` terms from the working copy, so a branch can change what it refuses.
- On OpenCode and Codex, where no answer is read, a `--by human` answer is the Human's to run in their own shell.
- The post rule holds what `record` stored, so a session that forges `limited: false` in `record.json`, or posts before any record,
  passes it; `post` itself refuses a pull request with no record. On Codex, or with no Human to answer, a post on a pull request
  from outside is the Human's to run in their own shell.
- The post rule dates the comment by its file's modified time, so a session that sets that time back (`touch -r`, `touch -t`) in an
  earlier command, or moves an older file into place, passes on an earlier answer. The answer it reads names `#<PR>`, not
  `owner/name#<PR>`, so where two repositories hold records with the same number, an answer about one counts for the other.
  A `product-feedback/` folder the hook can enter but not list hides its records, and the post passes. A `record` that runs
  before the post through `npx`, `xargs`, or a script, in the same command, is out of its sight, as a post with no record is.
  A word whose expansion runs code is not read: an assignment before the post, a `<` redirect target, or the program word, using
  zsh `${(e)…}`, a glob qualifier `(e:…:)`, or bash `$[…]` or `${…@P}`.
  A job an earlier command started in the background can rewrite the comment after the hook passes a plain post, the limit the
  answer rule names for a word started in the background.
  The rule reads only `aidrian … post`: a post through `gh pr comment` or a `gh api …/comments` POST is out of its sight, and only
  the skill text forbids it.
- Out of the rule's sight: a variable set in an earlier Bash call and run as `$B` or `eval "$C"`, `$B $S`, words that `xargs` takes from its
  input with `human` nowhere on the line, a script, an interpreter that builds the words, such as `python -c` with a joined string, and a
  command that only handles text whose own option or environment runs one, such as `sort --compress-program` or `GH_PAGER`.
  A dynamic program with no words to read stays out too: refusing those would stop every `$EDITOR` or `"$PYTHON"` call.
  A call whose folder it cannot read, reaching a project whose `state.dir` keeps its state folder outside the state root, passes
  while no other `product-feedback/` folder is in that one look.
  A program word the shell itself expands or rewrites is not read as the call: bash's `{aidrian,} audits record …`, zsh's `=aidrian …`,
  or a wrapper the rule does not know, such as `faketime now aidrian …`.
  It ignores the option words of `cd` and `pushd`, so `pushd -n <dir>`, which leaves the folder as it was, and `cd -P link/..`,
  which resolves the link first, can be read as the wrong folder.

## Recorded blocks

Every block by a Bash rule, the main-checkout rule, the review-disposition rule, an [agent gate](#agent-gates), the config guard,
the [tracker write guard](config.md#tracker), the question names check, or the [resume-cost rule](#resume-cost) is recorded twice,
in `plugins/aidrian/lib/hook-deny.mjs`, after the hook writes its reason and before it exits 2.
Neither record waits on a lock, so a block stays well inside the host's 5-second hook timeout.
Once a git call of the hook was stopped at its time limit, one of the recording's own or an attempt clone's config check included, no row and no lesson is
written: without git's answer the block could be filed under another project. A git that answers slowly, but in time, still holds the recording up:

- A `hook_deny` row in the [dispatch log](dispatch-log.md#hook_deny-when-one-of-the-plugins-rules-blocks-a-tool-call):
  the rule, the tool, the agent, and what the rule matched, never the command.
  `"telemetry": { "hookDenies": false }` turns the row off. `aidrian report` lists the rows by rule and agent.
- A count toward an [automatic lesson](lessons.md#automatic-lessons): when one rule blocks the same agent run a third time
  for the same cause, the rule's own words for what it matched, an agent that keeps trying was not shown the allowed way.
  The count does not depend on telemetry. A refusal because the guards or the project run rule ran out of their
  [time budget](#agent-gates) never counts: it is the machine's load, and its message already gives the retry steps.
  Nor does a block for a payload whose `transcript_path` names a file that does not exist, such as one a script pipes
  into a hook by hand to measure it: no host wrote that session. Its row still lands.

The rules are named in the rows and lessons as `git-hook-bypass`, `git-amend`, `git-reset-revert`, `dependency-link`, `interactive-alias`,
`process-kill` (both the kill and the listing rule), `shell-init-install`, `grep-exit-chain`, `stale-body`, `pr-body`, `public-text`,
`review-gate` (the Bash rule and the MCP hook), `review-rounds` (the Bash rule and the MCP hook), `review-signoff`,
`decisions-set`, `project-init`, `review-extend`, `review-delegate`, `findings-filed`, `review-fallback`, `merge-review` (the Bash rule and the MCP hook), `main-checkout`, `review-disposition`, `terms`, `agent-gates`,
`config-guard`, `tracker-guard`, `ask-names`, `ask-scope`, and `resume-cost`.
The hooks load the recorder only when they block, so a call they let run costs no more than before.
When the recorder fails, the call is still blocked.
One refusal is not recorded when it happens: the tracker write guard's [first refusal](config.md#how-a-write-is-judged) of a write with no read yet,
when it names a read to call. Every session that writes meets it, so recording each would make a healthy flow read as a hot spot.
The session-end hook records it instead, once, through the same recorder, when the session ends with no read recorded.
On a host with no SessionEnd it is never recorded.

## Merge guard

A session must not merge a pull request while a review of its head is still open, or while a review the Human asked for
was never sent. The rule, `plugins/aidrian/lib/rules/github/merge-review.mjs`, reads `gh pr merge`, a `gh api` PUT or POST
to `repos/<owner>/<name>/pulls/<n>/merge`, the MCP tool `mcp__github__merge_pull_request`, on Claude Code
[a GitHub MCP server a plugin installs](providers/claude-code.md#a-github-mcp-server-from-a-plugin), and on Codex
[the GitHub connector's merge tools](providers/codex.md#github-through-the-app-connector). It is on in every project.
A `gh pr merge` whose pull request URL and `-R` name different repositories or hosts, or whose `-R` beside such a URL
is one the shell builds, is refused as a merge it cannot read.

Two kinds of call are refused outright inside a project, for every session, with a denial that says to merge with
`gh pr merge <PR> <the team's strategy flag, such as --squash> --match-head-commit <sha>`, which the guard checks.
Every command a denial names carries that placeholder where the team's strategy is not read, since gh refuses a merge
with no strategy when it cannot ask:

- A `gh api` GraphQL call that may merge: one whose `query` field names `mergePullRequest`,
  `enablePullRequestAutoMerge`, or `enqueuePullRequest`, at any endpoint, or one to GraphQL whose query names one, from
  a file it names, or whose query the shell builds or reads from stdin. It names its pull request by a node id no
  review record is keyed by, so the guard cannot check the review it owes. Only the query counts: a JSON body's `query`
  field is read decoded, so an escape such as `\u0050` hides none, and a variable or a `--jq` filter naming a mutation
  counts for nothing. With `--input`, `gh api` sends the last one's file as the body and its fields in the URL, so that
  file alone decides. A GraphQL query that only reads runs as before.
- Any `curl` call with a word whose URL path is a pull request's REST merge (`/repos/<owner>/<name>/pulls/<n>/merge`)
  or GraphQL's endpoint (`/graphql`), never its host, query, or fragment, a glued `--url=` included, or with a word that
  names a merge mutation, as written or in a JSON body decoded, a read included. The guard parses no curl call: which of
  its transfers writes, and which word is a file it sends, depend on the arity of every curl option, so it reads none,
  and reads no file the call sends; the denial also says to read with `gh pr view` or `gh api`, which it does read.

Before it reads the record, a merge of this repository, one that names none or one of this checkout's remotes, holds the
working copy to [the base branch's config](review.md#the-record) from local git alone. A merge naming its number compares
with origin's default branch first, and with the base the head lookup names once it makes one. Origin's default branch is
`refs/remotes/origin/HEAD`, else `refs/remotes/origin/main`, the plugin's default branch; the `git.defaultBranch` a
working copy sets is never read here. A difference refuses the merge, whatever the record says, and its recourse says which
compare failed. A difference from the base the lookup names says to merge from a checkout on the base branch or that the
Human merges in their own shell. A difference from the default branch says to merge from a clean checkout at that branch's
tip when it is the pull request's base, and that with another base, or no such checkout, the Human merges in their own shell:
a long-lived base that differs from the default branch stays refused from its own checkout.
The hold also refuses a state folder, or a folder the review records go in, inside a checkout of the repository,
with `state.dir` set or unset: that denial says to move the folder first, and that the Human merges until the move lands,
or with `state.dir` unset until the folder is outside. It refuses a checkout at the folder the review records go in too,
with `state.dir` set or unset: that denial says to move that checkout first, and that the Human merges until it is gone.
It refuses a state folder whose path holds a line break the same way, which git's list of checkouts cannot show:
that denial says to move the folder first, and that the Human merges until its path holds none.
The hold applies with no review record too, and no answer of the waiver paragraphs below
waives it. With neither default-branch ref here it makes only the refusals about
a checkout, which need no base. So a repository with no `refs/remotes/origin/HEAD` whose default branch is not `main`
gets no compare of `state.dir` or the project folder from a merge naming its number, unless a head lookup names the base;
`git remote set-head origin --auto` sets that ref.
With a read that fails, or no time left, it goes on.

A session a Human attends is judged in the project at the folder its call runs in. A read of that project that cannot
answer, such as a git call that cannot start, reads as no project, so this rule judges the merge against nothing and
lets it run, as every hook lets an action run when it cannot read its input. It hands the session one non-blocking note
instead, naming the folder whose read failed: "Note: the merge guard could not read the project at `<folder>`, so it did
not judge this merge." The Bash hook and the GitHub MCP hook print it as the call's additional context, the route the
[terms rule](#terms)'s `warn` lines take; a host that shows the agent none loses the note alone and never a refusal.
The note refuses nothing, is given once a call however many merges the command holds, and says
nothing of what the guard would have decided: it never read enough to know. A session no Human attends
gets no note, since there the projects its mark names decide, and one of those the guard cannot read refuses the merge
(below).

It reads only this machine's [review record](review.md#the-record), and decides in this order:

1. An owed review, one `aidrian pr request` recorded and no answer has marked since, refuses the merge, whatever the
   head or the outcome: a bot review sent is owed until the bot answers. Its reason says how to send it or wait for
   it, and that a later instruction does not cancel it.
2. No record from the review step, no outcome and no round, lets it run: the guard holds a review that is open or
   asked for, not that one happens. A review run outside `aidrian pr review` leaves no record and is not guarded.
3. Otherwise the head needs an `outcome` of `received` or `none_needed` on that very head. An outcome on an earlier
   head, or any other status, `running` and `error` included, refuses it. The reason quotes the record's status, its
   reason, and the time of each entry owed, each on one line and clipped to its first 300 characters.

It never reads pull request comments. Outside the unattended waiver below, its one network call is
`gh pr view --json number,headRefOid,baseRefName,url`, made only when the
command names no head or no pull request and a record may apply, and stopped after 3 seconds, or sooner at the
deadline the unattended waiver's paragraph below states. A merge whose head it then
cannot read is refused with a reason that says to pass `gh pr merge <PR> <the team's strategy flag, such as --squash> --match-head-commit <sha>`; so is one whose
pull request number it cannot read, such as `gh pr merge "$PR"`, or a `gh api` merge path whose number or repository
part is a variable, a whole `${NAME//[^0-9]/}` segment included, or whose endpoint holds a placeholder gh fills in
anywhere before its fragment, a leading `repos/{owner}/{repo}` and its query included: gh fills it from GH_REPO or the checkout's remote, and a GH_REPO the shell
exported earlier, which the guard cannot see, makes `repos/{owner}/{repo}/pulls/5/merge` another repository's #5.
On the merge route itself the query is request input GitHub may read, such as the merge's parameters, so a value gh
fills there unchecked is not provably harmless, as it is on any other route below. One only in the fragment, after the
first `#` written, passes: a request never sends its fragment. A method it cannot read, `-X "$M"`, counts as a merge.
The review record is one file a repository and number ([review.md](review.md#answering-in-the-session)), and a record
written before then may still hold owed entries of another repository's #5, each naming that repository: a merge of it
counts them, though it never reads the rest of that record. A merge whose target is named, as `-R`,
a URL, a `gh api` path, or the MCP owner and repo, reads that repository's record and only its part: the owed reviews
for it, each an entry's own repository, else the record's, else origin's, and the outcome and rounds when the record is
for it. A merge that names no repository, or one it cannot read, reads every entry of the record it finds, since gh's
default may be the upstream; when this machine holds records of that number for more than one repository, it reads
none of them in another's place and is refused, naming the `-R` to add.

The Human waives it. The reason prints a question naming `#<PR>` and the head's first 7 characters; the merge runs when
the session transcript holds the Human's AskUserQuestion answer to a question naming both, whose chosen option starts
with "Merge anyway", given at or after the head's outcome and every owed review. Without a transcript in that shape
(Codex), the Human merges in their own shell.
Every denial in a session a Human attends ends with that route and the one command for it, `gh pr merge <PR> --match-head-commit <sha>`
with the merge's `--repo` when it named one, its host included when it named exactly one, and the working copy's
`github.autoMerge.strategy` flag when it sets one; a repository name or host with any character GitHub does not use in
one is written as `<owner>/<name>`, so no shell syntax reaches the command:
when the Human already gave the decision in their own words, such as "merge it" typed in chat, the session does not
ask it again, and hands that command over for the Human to run with `!` in the prompt. The guard never takes a chat
message as the answer: the transcript is a file in the session's own account, and a typed decision has no head to bind to.

At the round cap, with nothing owed and the head's outcome `extension_check` or `round_limit`, the review is stopped
and not running, so the reason offers no wait. It says the review is stopped at its round limit and not running, and
asks "Review of pull request #<PR> at <sha7> stopped at its round limit, with <N> findings open. Ship, and file them as
an issue?", or with one, "..., with 1 finding open. Ship, and file it as an issue?". The count is the open findings of the
record's last round; it is left out, and the question ends "Ship, and file what it left open as an issue?", when that
round is not for the head, records no count, or left none.
The options are "Merge with the findings filed" and "Grant more review rounds", with neither marked preferred. "Merge with the findings filed", or
"Merge anyway", lets the merge run under the same conditions as the paragraph above. On that answer the session files
what the review left open as a follow-up issue first, then merges; the guard does not check the issue. "Grant more
review rounds" merges nothing, and the reason names the route to one more round: the waiting check's own while the check
at the cap waits for its judge or the Human, else `aidrian pr extend <PR> --human approve`, whose refusal names the
route when no extension waits for the Human ([Extra rounds](review.md#extra-rounds)). `extension_ask` keeps the first
question: the step waits for the Human's answer to the extra-round question there.

In a session no Human attends, a question has no one to answer it, so no denial asks one. At the round cap the denial
says not to ask, names the judge's route while the check at the cap waits for its judge, and otherwise says that while
the review stays stopped and no judge's verdict stands for the head, the session does not merge: it files what the
review left open as a follow-up issue, reports the pull request stopped at its round limit with that issue, and stops.
It names the two switches a verdict needs, `github.unattendedWaiver.allow` on the default and base branches and
`github.unattendedWaiver` in the local file ([Unattended waiver](config.md#unattended-waiver)). Any other denial says to
finish the review or report the pull request unmerged.

When every open finding of the head is low, the reason also names a third route, for an answer in the Human's own words
that the session decides, such as "whatever you recommend": the session files what the review left open as an open
follow-up issue that names the pull request, runs `aidrian pr delegate <PR> --issue <issue> --head <sha>` as its own
command, ending in `--repo <owner>/<name>` when this checkout's remotes name several repositories (the merge's own when
it names one), then merges with `gh pr merge <PR> <the team's strategy flag, such as --squash> --match-head-commit <sha>`, with `--repo <owner>/<name>` when the merge named its repository. Every open finding is low when the record's last
round is for the head and lists each of its open findings, as many as its count, each `low` and none marked security,
and the cap's cause kept on the outcome is for the head, lists every pass's open findings, each `low`, none marked
security, and none missing from the round (another stage's finding, or a second pass's id for one, refuses), and names no
pass that never reviewed the head, remote reviewer such as the review bot that has not answered yet, flow, removed
test, failing check, or the review bot's own limit: in the last round a stage can run first and leave findings the round does not
list. A posted copy keeps no cause, so a record read from another machine names no delegation route, and only a
`round_limit` outcome keeps one, so a check at the cap that still waits on its judge names none either;
a finding of medium or higher, one with a severity the table does not know, such as a violated flow invariant, a
security mark, or a round that recorded counts only, keeps today's reason, word for word. The
[round limit delegation rule](#bash-rules) lets the command run only on the Human's answer in the session. The command
then refuses, and writes nothing, unless the pull request's current head is the one the review stopped on with nothing
owed, this machine's own record (before the summary comment's copy is merged in) is stopped on that head with the same
open count, since the rule read the question the Human answered from it, every open finding is low and has an id, and
the follow-up issue the forge reads is in the pull request's own repository, exists, is an issue and not a pull request,
is open, was filed at or after the review stopped (to the second), names the pull request in its title or body
(`<owner>/<name>#<PR>`, its URL, or `#<PR>` with no repository or path before it, so `other/repo#<PR>` does not count),
and lists each open finding's id, such as `R2-1`. It records `{ head, kind: "round_cap", answer: "delegate", issue, url, by, session, at }` under
`delegations` in [the record](review.md#the-record). The guard takes that entry on three conditions: the merge names
its head (`--match-head-commit`, `sha=` in a `gh api` merge, or the merge tool's `sha`), every open finding of the
head is still low, and the entry is for that head, at or after its outcome. An entry another session recorded is passed
over when the hook gives the merging session's id and the entry holds its own; one recorded with no session id counts
for any. A merge that names no head is refused, and told to name it. A "Grant more review rounds" answer in the
merging session's transcript to the same question, at or after the entry, outranks it: the merge is refused, and the
reason names `aidrian pr extend <PR> --human approve`. The guard reads the entry from the record it already loaded: it
makes no call for it; without a transcript, the entry stands. `aidrian pr auto-merge` reads no delegation.

Under the [unattended waiver](config.md#unattended-waiver), a judge's verdict recorded with `aidrian pr extend --verdict land`,
or with `aidrian pr waive`, stands in
for that answer, for one denial only: `round_limit` on the merge's own head, with nothing owed. A head pushed after the
last review step, whatever its outcome, is never waived, and its denial names no waiver route: the review
can still run on it. Every other denial keeps its reason. A verdict counts only for
a merge that names its head, `--match-head-commit <sha>`, `sha=` in a `gh api` merge, or the merge tool's `sha`; for
any other, the denial says to name it. It never stands in for the review bot: it stands only when the review bot
passed exactly that head in the review trail, open findings of this machine's own reviewers, each of `medium`
severity or lower and no security finding, are the whole cause of the cap the record keeps, no sign-off of the Human's
is owed on the head in the sign-off store, and, for a project run's session, the run has not spent its budget of
waived merges; otherwise the denial says which, and offers no route to record a verdict. A verdict stands only for the
judge it names (`--judge`), whose dispatch, a `code-reviewer` between the cap and the verdict, the recording session's
[dispatch log](dispatch-log.md) shows, so one recorded with no judge never stands, as for auto-merge. A run's driver
counts against its run's budget as an issue's session does. A project run's session takes the merge from that budget
only after every other check of the merge, merge trust included, passed, so a refused merge spends none of it. The store and the run's
ledger and records are read only before the deadline below: past it, the denial says the team's value could not be
read in time. The ledger is read through the main checkout and its config, as the pinned repository is, and the count
stops at the budget, each record read checked against the deadline. Any `aidrian pr auto-merge`
under these switches takes a verdict too, on the same judge check. The guard reads the waiver only when the denial is that one and this
machine's `github.unattendedWaiver` switch is on, or unset under the team's [`solo`](config.md#solo), so with the
switch off it makes no network call it did not make before. With the switch unset it reads git first, once, each
read held to the deadline below: the default branch's local ref, and whether git tracks the local file. It reads the
network only when the local ref says solo and git tracks no local file.
It then reads `github.unattendedWaiver.allow`, and `solo` with it, at the default branch and the pull request's base on GitHub,
after the pull request's view: its own when it made one with the base, else one more, and git's project folder. One
GraphQL read, the review trail, gives both branches' policy files and the bot's verdict, as merge trust reads it; only
a pointer to another folder reads the policies over REST too. For a session no Human attends, merge trust then takes
that trail and reads it no second time.
Every one of these calls shares one deadline for the whole command, counted from when the hook's process started:
none begins once 4 seconds have gone, and each is stopped with SIGKILL after 1 second (3 for the view and the trail), or at the
deadline if that comes first. The waiver starts reading only when at most 1.5 seconds have gone: it checks that once,
before its first read, and its later reads are held to the deadline alone. Full autonomy's stand-in below shares that
one check with it for a merge. The guard's own head lookup above is not
held to 1.5 seconds, only to the deadline: once it has passed, the lookup is not made, and a merge that names no head
is refused and told to name it.
The hold's git reads, the checkout list included with `state.dir` set or unset, all run at the project root and share the deadline, each stopped after 1 second, and a read asked for once it has passed skips the hold.
The guard's git reads outside the hold, such as the one that finds the project and the one that reads the record, keep
git's 2 second default; one that begins as the deadline comes can end up to 2 seconds later, and once one is stopped
the later ones do not wait.
A call held to the deadline, the guard's own view included, ends within 4 seconds of the hook's start, however many merges
one command holds.
A read that fails or would begin too late keeps the denial, which then says the team's value could not be read in time.
With both switches on, the denial names the waiver as a second route: the `waiver` the JSON of `aidrian pr review` reports at the cap,
the judge its `dispatch` names, and `aidrian pr extend <PR> --verdict land|stop --judge <agent id>` to record that judge's verdict.

Under [full autonomy](config.md#the-round-cap-floor), a follow-up issue recorded with `aidrian pr file-findings` stands
in for the Human's answer at `round_limit` on the merge's own head, nothing owed, before any judge's verdict is read,
in a session a Human attends or not. It counts only for a merge that names its head, and, for a session no Human
attends, its host and repository too; every open finding of the head is `medium` or lower at its peak and none a
security finding that [the security floor](config.md#the-security-floor) does not stand for on it; and, read again on GitHub, the review trail reads the base the policies were read for, full autonomy
is on, the review bot passed exactly that head, the Human owes no sign-off on it, recomputed from the changed files and
both branches' `review.flows`, the issue is an open issue of the pull request's repository, not a pull request, filed
at or after the review stopped, labelled `aidrian-substitute`, and names the pull request and every open finding's id,
in [the fixed text](config.md#the-security-floor) when it files a security finding and the repository does not read as private,
and the comment the entry names is on the pull request by the gh user, read by its id when the review trail's first
page of comments does not hold it, and still exactly as the writer posted it. No
acceptance on record may hold the merge either, read against the body the review trail gives at the head: a low finding
a residual line accepted passes only while the body still names it. Otherwise the denial says why it cannot stand. The guard reads it only when the record
holds an entry for the head and this machine's `autonomy.full` is not off, or holds none at a cap whose findings qualify
and the switch is on in this machine's local file, so with the switch off it makes no call it did not make before; with
the switch unset it reads git first, as for the waiver. Its reads, the view, git's
project folder, the review trail (the waiver's when it read one), the issue, the repository's visibility when the issue
files a security finding, and the comment when the trail does not hold it, share the waiver's deadline above, and its one start check: a judge's verdict tried after a stand-in that no
longer stands keeps the start the stand-in passed, and takes its view and review trail without reading them again.
A project run's session writes a `substituted` row to the run's ledger once every other check of the merge passed, as a
waived merge takes its budget; a row it cannot write refuses the merge. With no entry, or one whose issue or comment no
longer stands, and `autonomy.full` on in this machine's local file, the denial at a cap whose findings qualify names the
route once the review bot passed the head: file the issue, run `aidrian pr file-findings <PR> --issue <issue> --head <sha>`,
and merge naming that head. While the bot's pass is pending it says `wait for the review bot's pass of head <sha>`;
with no bot set, or a review of the head that did not pass, it says neither, since no wait brings that pass; and on a
sign-off the Human owes, a retargeted base, or an acceptance the body the review trail gives no longer holds, it names
no route, since the command would refuse.

Residuals recorded with `aidrian pr file-residuals` ([The residual floor](config.md#the-residual-floor)) cover the
table acceptances they name, at `round_limit` as above, so the round cap's stand-in may file the rest, and on a
`received` head for a session no Human attends, which the guard otherwise lets merge on the gate's word: there, while
the review step holds any finding for the Human, or the body accepted one marked security since, the merge is refused
unless residuals, and for a security finding the entry of [the security floor](config.md#the-security-floor), recorded
for the head at or after its outcome cover every one and stand, read again with the same reads and deadline as the round cap's stand-in, each git read included,
plus every other acceptance, the brief, the base's decision records when the base moved, the dispatch log, and a security
finding's citation, flows, and the text of its issue against the repository's visibility. A missing
or stale entry refuses. A project run's merge on them writes its `substituted` row under the ledger's lock, at most 3
of each kind for the run, in one write with the round cap's row when both stand; a row it cannot write refuses the merge. A session
a Human attends merges a `received` head on the gate's word, as before.

A session no Human attends, one whose [unattended mark](handoff.md#the-background-route) the hook reads by the host's own
session id, a pending or unreadable mark included, such as a project run's issue session, may not take the record's word
alone: a confined session can write the review records. The guard holds it to the projects its mark names, the gate's
start folder, else its main checkout, wherever its call runs, so a git folder of its own makes no hole; a mark that
names no project the guard can read refuses, and so does a main checkout that does not resolve to a project, whatever
the start folder; the start folder gives only the project's folder in the repository and its record folders. A mark
that names no start folder is held to its main checkout's project, but a read of the start folder that cannot answer
refuses too: the folder is unknown, and the guard judges no merge against record folders it never read. Every project
read this guard makes answers as no project when it cannot answer, so a read that fails refuses the merge instead of
leaving the rule and letting the merge past it. A project
run's driver is held the same way, from its driver mark. Its `gh pr merge --auto`, read as the [Bash rules](#bash-rules) list
says, and any `gh api` call whose `query`
field names `mergePullRequest`, `enablePullRequestAutoMerge`, or `enqueuePullRequest`, at any endpoint, or a GraphQL call
(`graphql`, `/graphql`, `graphql/`, `graphql?x=1`, or an absolute URL whose path is GraphQL's, or an endpoint the
shell builds) whose query is in a file it names or the shell builds, and fed text naming one, are refused: each leaves
the merge to GitHub. So is every REST merge through `gh api`, whatever its endpoint's form (relative, absolute, or
with a query or fragment after `/merge`), fields, or `--input`, and every `gh api` call a word the shell fills in may
turn into one: a word that splits or globs into several, one the shell builds in an option's name, or one among two or
more positional words may set the method, the endpoint, or a field, so such a call refuses when it may write and its
path may reach a merge, which an endpoint the shell builds, a `merge` or `merges` segment, a dot segment, an escape, or a
placeholder gh fills in after the guard reads the path may, in the endpoint's path: before the first `?` or `#` written
in it. One only after that, in the query or fragment, cannot move the path whatever gh fills, so
`gh api "repos/OWNER/REPO/issues/7/comments?x={branch}" -f body=...` passes; a merge path refuses one anywhere before
its fragment, its query included, as above. gh fills
`{owner}`, `{repo}`, and `{branch}`, or `:owner`, `:repo`, and `:branch` before a character that is no letter, digit,
or `_`, from GH_REPO, the checkout's remote, and its branch, as written. A branch may hold slashes and any segment, so
`gh api -X PUT repos/OWNER/REPO/pulls/37/{branch}` is the merge for a branch named `merge`, and gh checks no owner or
repository it fills as a GitHub name: a `..`, `?`, `#`, or percent escape in one changes the path, as `GH_REPO='o/r?'`
sends `repos/{owner}/{repo}/pulls/5/merge` to `repos/o/r`. Such a call writes the owner and repository out: `gh api repos/OWNER/REPO/pulls/37/comments/5/replies -f body=...`. gh sends any other
braced name, such as `{draft}`, as written, so that is no placeholder. A GET or HEAD writes nothing, and may hold any.
A variable in the path may hold anything: `CID='../../merge?x='` makes
`gh api repos/OWNER/REPO/pulls/37/comments/$CID/replies -f body=...` a POST to the pull request's merge, `/replies` its
query, so such a call refuses whatever its method. One form of a path the shell builds is read: an endpoint that is
one double-quoted string, `"…"`, with no other quote, no backslash, and no placeholder gh fills before its first `?` or `#`,
whose only expansions are the intact filter `${NAME//[^0-9]/}` or `${NAME//[!0-9]/}`, NAME a variable name,
each a whole segment, after a `/` and before a `/` or the word's end, as in
`gh api "repos/OWNER/REPO/pulls/37/comments/${CID//[^0-9]/}/replies" -f body=...`. bash and
zsh fill such a segment with digits alone, or nothing (zsh joins an array first), so its path's segments are its
literal parts': the call refuses only when those may reach a merge, as above, or name a `graphql` segment, which an
empty digit segment may leave as `//graphql`, and its method then does not matter. A merge path whose number or
repository part is such a segment is a merge the guard cannot read, refused in every session. Unquoted, the word may
split into an option, and a character of the filter quoted or escaped, as in `${CID//["^"0-9]/}` or `${CID//[\^0-9]/}`,
matches as written, so the filter keeps what it should strip: neither is read, and the guard checks the word as written,
not its text without quotes. The refusal names this form, with the owner and repository written out, beside the
`gh pr merge` to run for a merge.
A GraphQL call with a word that splits or globs refuses too. Such a session merges only through `gh pr merge`, which
sends the head it names to the host and repository it names.
Before any record is parsed, its pull request's record files are checked: more than 8, more than
8 MiB in all, or one that is a link, a FIFO, a hard link, or over 2 MiB refuses, and so does a records folder past
20,000 entries, or one the guard cannot list within its time, each folder read one entry at a time. Every other merge such a
session makes that the checks above let through, with a record or none, the Human's answer, or a waiver, must also:
name its number and its full 40-character head (`--match-head-commit`), in the repository the session is pinned to, its project
run's, read from the run's ledger, a driver's from the ledger in the state folder its driver mark names, else the main checkout's origin (a merge naming another repository is refused, but for a
project run's driver's [merge from another project](review.md#a-merge-from-another-project), which that repository's team
grants in `github.autoMerge.fromProjects`, and which every check below then holds to that repository and its own records,
with the run's main checkout's switch set on, not unset, and no closing-word check, since that pull request is of no issue of the run), and on
its host: the host the merge names, read as gh reads it, must be the pinned host, and a repository or host the shell
builds refuses. The merge names that host and repository in its own words: a pull request URL, an `-R HOST/OWNER/NAME`
or `-R` URL, or, with neither, `GH_REPO=HOST/OWNER/NAME` assigned in the command itself, each read in the one form
[merge trust](review.md#merge-trust) gives, from which the guard takes the number, the repository, and the host alike;
a URL or a selector in any other form, such as one with a percent escape, refuses the merge in every session. gh resolves a number alone
against the checkout's remotes, which may name another repository since the run began, and where an upstream remote or
gh's own default outranks origin, and a bare `OWNER/NAME` on `GH_HOST` or gh's default host, so either refuses, and so
does `GH_HOST` alone, and the merge tool, which names no host; the denial names the URL form, on the pinned host and
repository. It must also read
its record files bounded, each parsed once a call; and pass on the forge, in one GraphQL
read on the waiver's clock below, `aidrian pr auto-merge`'s policy and [merge trust](review.md#merge-trust). The policy:
`github.autoMerge.allow` on both branches, the main checkout's own switch on, the default branch's required checks named
(none under `github.checks` `"none"`, so there the Human merges, [No forge checks](config.md#no-forge-checks)),
the paths check with `includeGuardedPaths` and the policy files, the gh user's own pull request, no outsider's comment
or review in comment and review lists the forge gave whole, no changes requested, not a draft, and every check of exactly the head finished and passed, so gh merges at
once rather than leave the merge to auto-merge or a merge queue; and a base that requires no merge queue, read in the
same GraphQL read (`isMergeQueueEnabled`): on one that does, `gh pr merge` asks GitHub to merge later, which it may
still do after the head moves, so a base that requires one, or one the forge cannot tell, refuses.
That read gives no old path of a renamed file: only when it lists one, the guard also reads the comparison of the
head and base commits that read gave, then the head and base again, on the same clock, and judges the rename by both paths, as the [`paths` check](config.md#when-it-is-on)
does. For a pull request of a [project run](config.md#project-run)'s
issue, the issue its mark names, or, for any other mark such as the driver's, the issue whose snapshot branch, or a branch any attempt of it recorded, is the
pull request's head, the merge also keeps [`closes`](config.md#when-it-is-on): its title, body, and every commit
message, as the same read gives them at merge time, and the merge's own subject and body (`-t`, `-b`), close or name
no other issue of a team the run knows, and the issues the forge links to the pull
request to close at the merge, one linked by hand in its sidebar included, are the run's own alone, as `aidrian pr
auto-merge` reads them through the same check. A body from a file (`-F`) or a variable refuses, and so do commit messages or closing issues the forge gave only in part. A read that fails or runs out of time refuses, and says
one more try is safe. Whether GitHub keeps `--match-head-commit` when a push lands between the guard's read and the
merge is not verified live; the guard's read is of the same head it names. An attended session's merges are unchanged,
and read nothing more.

[Auto-merge](config.md#auto-merge) goes through this guard: the rule reads its `gh pr merge` like any other.
The guard is not proof that a review happened, because no record lets a merge run (step 2 above).
So `aidrian pr auto-merge` reads the record itself, and no record keeps auto-merge off. In a session no Human attends
it asks for [merge trust](review.md#merge-trust) too.
It also stays off for a changed instruction or workflow file (`paths`), a comment from outside the repository (`outsider`),
requested changes (`review`), and [product feedback](config.md#product-feedback) owed (`feedback`),
for every merge; a feedback read that fails is an error (exit 3), which a project run retries.
In a session no Human attends this guard makes that same feedback check before the merge,
by `gh pr merge` or the GitHub MCP merge, reading the review trail it already took; owed or unreadable refuses.
Neither it nor this guard stops a session with a shell or a forged local record:
for proof, protect the branch with a required review from a second account. [Limits](config.md#limits).

Limits:

- A record written on another machine is not read here.
- A `curl` call is read only by the words of its command: one whose URL path is neither a merge's nor GraphQL's as
  written, a URL the shell builds whole included, and that sends a merge mutation from a file (`@file`, `-T`) or a body
  the shell builds, and curl options from a config file (`-K`, `.curlrc`), are not read: the guard reads no file curl
  sends, like the other commands the shell lexer does not see through, such as `xargs`.
- Two sessions writing the same record at once can lose an update; the last write wins.
- Two concurrent review steps on one pull request share one open mark: the first to finish clears the other's.
- In a fork checkout with gh offline, `aidrian pr request`, `attest`, and `signoff` fall back to origin, and a merge
  that names the upstream is then not guarded: pass `--repo` when gh cannot answer.
- A record written before this release has rounds but no outcome: a merge waits until `aidrian pr review` runs again.
- On Claude Code, a GitHub MCP server a plugin installs under a name that holds no "github" is not read, and neither is
  a merge through any other forge's server: [A GitHub MCP server from a plugin](providers/claude-code.md#a-github-mcp-server-from-a-plugin).
- Three heredoc forms, which the [ready hold](#ready-hold) shares:
  - A heredoc piped into a shell from a group or a subshell, such as `{ cat <<'EOF'; } | bash` or `( cat <<'EOF' … ) | bash`,
    is not read, so a merge or a ready in it is not refused.
  - A shell's own heredoc that it runs as a script, such as `bash /dev/stdin <<'EOF'`, is not read either.
  - The other way: `cat <<'EOF' | bash script.sh`, whose body only mentions `gh pr merge` or `gh pr ready`, is refused, as
    `echo '…' | bash script.sh` already is.

## The guard receipt

A host whose guards are unconditional says so with `capabilities.mergeGuard`, and nothing here runs for it. A host whose
guards are optional cannot say that, and nothing on the machine otherwise records whether a session's guards registered
at all. The guard receipt is the weaker evidence such a host can leave: on each call one of the two guards a merge passes
through judged, `hook-bash.mjs` and `hook-mcp-github.mjs`, the guard writes `<state root>/guard-receipts/<root session
id>.json`, owner-only, swept after 7 days. `hostGuardReceipt` in `lib/guard-receipt.mjs` reads it, for a host whose
adapter declares [`capabilities.mergeGuardReceipt`](providers/adding-a-host.md#the-adapters-fields) and no other, and
answers one of five states. The declaration is read in that module and nowhere else, through `writesGuardReceipt`,
because `mergeGuardReceipt: true` reads like "a receipt exists" where it means only "such a host's guards write one":
a caller that took the weak declaration for the strong claim would be making the misreading this whole mechanism exists
to answer. One reader acts on the state: the `host` row of `aidrian pr auto-merge`
([merge trust](review.md#merge-trust)), for a host that cannot declare `capabilities.mergeGuard` at all. The guards
themselves never read one — a guard that read a receipt to decide whether to enforce would be a self-referential off
switch — and neither does the merge guard's own rule, the unattended mark, merge trust, the review record, the checks
gate, the paths gate, or `fromProjects`.

The same two declarations also word what a session is **told** about merging, through `mergeGuardDelivery` in that
module, which answers `unconditional`, `configured` or `none` and is the one place that vocabulary lives. It reads no
record, no state and no digest: only whether the asking process carries a setup identifier at all, which is not a secret
and grants nothing. Two surfaces key on it — a session's start line and the skills OpenCode is delivered
([configured merge](providers/opencode.md#the-merge-gates-host-row)) — and neither permits anything, so a session that
forged the identifier would change the sentences it is shown and gain no row of the gate.
A report about a directory, such as `scripts/opencode-readiness.mjs`, is keyed on the adapter instead: this word
answers for the process that asks, and that report's other answers are about the folder it was given.
It fails closed: a host that declares neither reads as `none`, as does an environment that
[isolation](contributing.md#build-and-check) stripped.

- The claim, and no more: a guard of this installed copy, registered by the setup now running, judged a call of this
  session or of a descendant whose ancestry walk finished, within ten minutes. A descendant's judged call refreshes the
  root's record, since a bridge files a call under the root; a call whose walk did not finish files under the calling
  session, where no reader of the root's receipt looks.
- The record is bound to the setup that wrote it, not to the session alone. A bridge mints an identifier for each setup
  and publishes it, with the host's own version and the sha256 of each of those two scripts as it read them, to the
  processes it runs the guards as and to the session's own shells, and only once both the blocking tool hook and the
  shell callback registered. So a setup where the plugin never loaded publishes nothing, and a host restart leaves the
  resumed session's record matching no setup. Without that binding a record would outlive the setup it attests.
  What the reader compares is the identifier, the plugin's own version, the installed copy the record names, and both
  digests, re-hashed from that copy's `scripts/` at the read. The host's version is evidence and not a check: it is
  written so whoever reads a record knows which host wrote it, and no reader compares it with the host now running.
- `live` is the only state that permits anything: a judged call in the last ten minutes, and never one dated ahead of
  the reader's own clock, so the window has one edge rather than two. `stale` is a record of this setup outside it;
  `foreign` a record this setup does not back, and its cause says which of four — no identifier in the asking process,
  another setup's, another installed copy or plugin version, or a guard script whose bytes changed. The first of those
  is read before the record, so a process carrying no identifier is told that whatever it would have met on disk, and
  the common case of an install that routes no guard costs no file read; `absent` no record, or one
  whose claim does not name both scripts; `unreadable` a record this reader refuses, which says nothing about the
  guards and is never to be worded as guards being off. None of the four may ever be exempted.
- It is a discipline boundary and not a security one: a host service and its shell tool run as one uid, so nothing
  prevents the session from writing the file, no write guard is registered over the folder, and no token travels with
  it. `lib/guard-receipt.mjs` records why, and what a forged receipt would and would not buy.

## Ready hold

A session must not mark a draft ready while its [product feedback](config.md#product-feedback) is owed: the flows run
`aidrian pr product-feedback status` before each `gh pr ready`, and this rule holds the step, so the hold does not rest on a
sentence in a skill. The rule, `plugins/aidrian/lib/rules/github/ready-hold.mjs`, reads `gh pr ready` and a `gh api` call
naming `markPullRequestReadyForReview`, whatever its endpoint (`graphql`, `/graphql`, or the full URL), in the Bash hook, and
in the GitHub MCP hook the server's `update_pull_request` and `update_pull_request_draft_state` with a `draft` that is not
`true`, under the server's own name or, on Claude Code, [a plugin's](providers/claude-code.md#a-github-mcp-server-from-a-plugin),
and on Codex the GitHub connector's `mark_pull_request_ready_for_review`
([its tools](providers/codex.md#github-through-the-app-connector)). It approves nothing and blocks no merge: `pr-auto-merge`
and `aidrian pr checks` read nothing of it. In the Bash hook it runs after the merge guard, so a command that marks ready
and merges leaves the guard its own time. It decides in this order:

1. `AIDRIAN_ALLOW_UNHELD_READY=1` in the hook's own environment lets it run. Only this rule reads it, so a setter in the
   command, `AIDRIAN_ALLOW_UNHELD_READY=1 gh pr ready 7` or an `export` before it, lifts nothing. `gh pr ready --undo` runs
   when its last `--undo` has no value or one gh reads as true, and every word is written out; `--undo=false`, `--undo=0`,
   `--undo "$U"`, and `--undo -R "$REPO"` are held.
2. Each call is judged in the project of the folder gh runs in, read by the product feedback answer rule's folder rules.
   A folder it cannot read, as after `cd "$PWD"`, is the session's project: gh resolves the branch there. A folder in no
   project lets a call run unless it names its repository. A call that names its repository (a URL, `-R`, `GH_REPO`, a
   graphql id, or the MCP call's owner and repo) is judged in the session's project as well, whenever that repository is
   one of its remotes, so a `cd` to another project does not steer it away. Either project saying owed holds it.
3. From git alone (`localFeedback` in `lib/pr-product-feedback.mjs`), it reads whether that project may run product feedback.
   Off is the one answer that does not go to GitHub, so off needs every origin default ref and `HEAD` to say off, and the state
   folder to hold no `product-feedback/` record folder; every other answer sends the decision to GitHub.
   It is on when the main checkout's local `auto` is true, `review.productFeedback.auto` is true at `origin/HEAD`, `origin/<git.defaultBranch>`, `origin/main`,
   or `HEAD`, or the state folder holds `product-feedback/`; maybe when a ref's config cannot be read, such as a config file
   missing at the ref; off when the local `auto` is false, or every ref says off. Each ref's config is found through that
   ref's own `.aidrian.json`, so a branch that moves the project folder moves nothing. `HEAD` can only raise: with no default
   branch git names on origin, and nothing saying on, the read is unsure and the command runs. Off, or unsure: it runs, with
   no gh call. `status` takes the same off path, before any gh call. [With the key off](config.md#with-the-key-off) names
   where a project without the key still pays.
4. Where git says on, two forms are refused with no network call: text fed to a shell that names a ready, as
   [Bash rules](#bash-rules) describes, and a command that marks more than one pull request ready, whose deny says to run one
   `gh pr ready <n>` per command, since one deadline cannot check them all. The second also holds where git says maybe.
5. Otherwise it runs `status` for each pull request the call marks, in its own process, at each project's root, and refuses
   on exit 2, naming each owed item with the command that answers it, and what the command's placeholder takes: each decision
   of a choice with the value it needs, or a re-check's `confirmed` and `reopened`. A bare number with no repository goes to `status` as it
   is; any other target is viewed once with `gh pr view <target as written> [-R <value as written>]`, so every spelling gh
   reads, such as `http://`, `www.`, a URL's tail, `-R` as a URL or `git@`, is read as gh reads it, and with a URL `-R` is
   ignored as gh ignores it. `status` takes that view and asks for the pull request no more. Each literal graphql id is read
   through a `node` query. When `origin/HEAD` names the default branch and the pull request is on origin's repository, `status`
   reads that name and skips the GitHub call for it.

Every gh call of one check shares one deadline: 3.5 seconds from its first gh call, and never later than 4 seconds after
the hook started, so another rule's lookups in the same command leave the hook inside its 5. A ready on origin's repository
costs three gh calls: the view and the default branch's two config reads. A pull request stacked on a branch other than the
default one costs two more, for the base's config, and a ready on another remote, such as a fork's upstream, one more for
its default branch; on a slow network those can pass the deadline, and the command then runs.
A gh call that fails, one past the deadline, `status` exiting 3, or anything else it cannot read about the state lets the
command run. The deny never names the override or the local opt-out as a route. A choice is the Human's, so an unattended
run leaves the draft, unless the team's [`review.productFeedback.decidedBy`](config.md#who-decides) lets the product manager
decide: then each choice's command in the deny ends `--by product-manager`, and the deny says to record the product-manager
agent's verdict with it. Only an item a persona verdict holds still waits for the Human's own `decided`, and the deny says so.

### In an issue session

In a project run's issue session, which the session's mark names (`issueHeld` in `lib/unattended-mark.mjs`), the hold reads more strictly.
The session can write every ref of its clone, whose git folder it is granted, so the hold never reads git there.
Step 3 never says off, and every ready asks GitHub.
`status` asks GitHub for the default branch too, never the clone's `origin/HEAD`.
It refuses each read that fails there: a graphql id it cannot read, a gh call that fails or passes the deadline, and `status` exiting 3.
`status` takes the same reads there (`issueReads` in `lib/pr-product-feedback.mjs`), so it never says clear from the clone's refs either.
Text fed to a shell that names a ready, and more than one ready in a command, are refused whatever git says.
It guesses no repository there: it checks `gh pr ready` in one form alone, and refuses every other with one deny.
That form is `gh pr ready <number or URL>`, every word written out, as the first command of the line, behind no wrapper that sets a folder or a variable.
The command, and the hook's environment, hold no `-R`, `--repo`, `GH_REPO`, `GIT_DIR`, or `GIT_WORK_TREE`, in any spelling.
The hook's folder is the clone the session's mark records, or a folder inside it with no other checkout's `.git` on the way.
No `cd`, `pushd`, `env -C`, or other command runs before it, except a `cd` that lands in that same folder.
The deny asks for `gh pr ready <PR>` from the clone, with no repository option.
So a ready from a folder outside the clone, or one naming a repository, is refused even when it would mark the right pull request.
A graphql call names its pull request by node id, so it is judged from any folder.
Every ready there is judged in the project of that clone.
It refuses a ready it cannot read as one with the same deny: gh's `pr` and `ready` around a word the shell fills in, such as `gh pr "$X" ready 7`.
gh whose own subcommand is another, as `gh pr create --title ready`, holds no ready, and no other program's words are read for one,
so `echo gh pr ready 7` runs; a ready another program runs, as `xargs`, `parallel`, `find -exec`, or `watch` do, passes this hook
and is held at the merge: by the auto-merge gate, and by the [merge guard](#merge-guard) in a session no Human attends.
The GitHub MCP hook reads the same mark and judges in the same clone.
It refuses a call whose number it cannot read, and one whose `owner` and `repo` are not both given and equal to the clone's origin repository.
A pull request opened as no draft, or marked ready by a form this hook cannot read, skips this hold and is held at the merge:
the [auto-merge gate](config.md#auto-merge)'s `feedback` row, for every merge it judges, and the [merge guard](#merge-guard),
for a merge in a session no Human attends, run the same check.
The deny of an owed pull request first names what the session still hands the run's gate, never the skill: the
product-manager read on `not_run` or `stale_read`, and a re-check of each product-manager fix on `not_rechecked` where `decidedBy` says
`"product-manager"`; a persona fix alone is the Human's to re-check.
For anything else, and for what stays owed after a hand-over, it names the stop the run records,
`pr_open` with "product feedback is owed on #<n>, which an issue session cannot answer: …": that is the Human's
([In an issue session](config.md#in-an-issue-session)).
A project without product feedback pays the gh calls of each ready there.
`AIDRIAN_ALLOW_UNHELD_READY=1` still lets every one run, and outside issue sessions nothing changes.

What it cannot read runs, by the Human's decision, and is out of its sight:

- A word the shell fills in or expands where gh's program, `pr`, `ready`, or the pull request goes: `"$GH" pr ready 7`,
  `gh pr {ready,} 7`, `gh pr ready "$PR"`, `gh pr ready {7,}`, a loop such as `for n in 7 8; do gh pr ready $n; done`.
  A repository the shell fills in or expands (`-R "$REPO"`) counts as the session's own, as the merge guard reads it.
  In an issue session each of these is refused, but a ready a variable spells, such as `X="pr ready"; gh $X 7` or `$G pr ready 7`,
  and one another program runs, which no hook that reads words can see, and which the auto-merge gate and the merge guard hold
  ([What this does not stop](config.md#in-an-issue-session)).
- A graphql call with no literal pull request id (`$id` from `-f id="$ID"`, `@file`, or `--input`), and an id that resolves to
  no pull request.
- A script, an interpreter, `xargs`, a variable set in an earlier Bash call, a `gh alias` such as `gh rd 7`, and `curl` to the
  GraphQL endpoint.
- The three heredoc forms the [merge guard](#merge-guard)'s limits list, which both rules share.
- A GitHub MCP server installed under a name that holds no "github", such as a plugin `gh` with a server `gh`, or a connector
  Codex suffixes with a hash: the merge guard and the review gate share this gap
  ([A GitHub MCP server from a plugin](providers/claude-code.md#a-github-mcp-server-from-a-plugin)).
- An `AIDRIAN_ALLOW_UNHELD_READY` entry the Human puts in a host's settings `env` reaches every later session, as it does
  for every override; a session's own write of one is refused ([Agent gates](#agent-gates)).
- `origin/HEAD` names the default branch for the call `status` skips: a session that rewrites it, on a pull request stacked
  on its own branch, chooses both branches whose config is read.
- An off read from stale or rewritten git refs: [The commands](config.md#the-commands) names both limits, which the hold
  shares with `status`.
- A pull request opened as no draft is never held here; the auto-merge gate's `feedback` row and the merge guard hold its merge.
  A person's own shell outside a session is never held.

### Where the ready hold is verified

| On | Verified | Not verified |
| --- | --- | --- |
| Claude Code | The Bash form, through the real hook, in `test/ready-hold.test.mjs`, with a fake gh | The MCP form with a live GitHub MCP server, under its own name or a plugin's: the tests run its documented input through the real hook |
| Codex | Nothing live: the Bash hook payload is the standard one, as for every Bash rule | The connector's `mark_pull_request_ready_for_review`, from the catalog a Codex 0.167.0 install cached on 2026-11-06, run through the real hook from `test/fixtures/hosts/codex/github.json` |

The GitHub MCP server's input, read from its source at `pkg/github/pullrequests.go` and `pullrequests_granular.go`:
`update_pull_request` takes `draft`, a boolean, "ready for review (false)", from v0.10.0 to v2.1.0, the latest on 2026-11-06,
and v0.9.0 and earlier take none; `update_pull_request_draft_state` takes `owner`, `repo`, `pullNumber`, and a required
`draft` from v1.0.0. In v2.x, `update_pull_request` may hand the edit to an interactive form the person submits; that
submit is the person's, and no hook is known to see it. Codex's connector `update_pull_request` takes no `draft`.
Only these names are read: the [Ready hold](#ready-hold) list above names the ones that pass unchecked.

A host that stops a hook at its timeout may let the command run. On Codex `rust-v0.167.0` the source says so: a timed-out
`PreToolUse` hook is recorded as failed and blocks nothing (`codex-rs/hooks/src/engine/command_runner.rs` and
`events/pre_tool_use.rs`). On Claude Code it is not verified. The rule's own deadline ends first and lets the command run,
so it fails open either way, and the test of a stalled gh checks that the hook ends inside 5 seconds.

## Ready checks

A session must not mark a draft ready while a check on its head has not finished: editing a pull request's title or body
re-runs the workflows that listen for the edit, such as a Conventional Commit title check, and a ready sent in the same batch
as the check read lands while that check is still queued. The rule, `plugins/aidrian/lib/rules/github/ready-checks.mjs`,
runs in every project, product feedback or not, after the [ready hold](#ready-hold) in the Bash hook and in the GitHub MCP
hook. It reads the ready calls the ready hold reads, and decides in this order:

1. `AIDRIAN_ALLOW_UNHELD_READY=1` in the hook's own environment lets it run, as it does for the ready hold, and `--undo` runs.
   A folder in no project, for the session and for gh, runs.
2. A command that edits a title or body (`gh pr edit` with `--title`, `--body`, or `--body-file`) or opens a pull request
   (`gh pr create`), and marks one ready, is refused with no network call, in either order. So is a GitHub MCP
   `update_pull_request` that sets `draft: false` with a `title` or a `body`.
3. One view of the pull request through the forge (`gh pr view <target> [-R <repo>] --json
   url,number,isDraft,createdAt,statusCheckRollup`). A pull request that is not a draft runs: ready changes nothing. A check
   run on the head that is not `COMPLETED` (queued, waiting, pending, in progress) or a status that is `PENDING` or
   `EXPECTED` holds it, and the deny names each.
4. With nothing pending, a draft opened, or whose body was edited or title changed, less than 30 seconds ago, with no check
   started since, is held: GitHub takes a few seconds to queue a re-run, and until then the checks shown are the ones from
   before. The body's last edit and the newest title rename come from one GraphQL read, made only when nothing is pending
   and the draft was not just opened. The times are GitHub's; only the 30 seconds is read against this machine's clock, and
   an edit time ahead of it by more than that runs. A check that started after the change lifts the hold, and so does the
   end of the 30 seconds, for a project with no check that runs on an edit; the deny says when.
5. With nothing else holding it, a draft is held when its review record on this machine certifies no review of the head
   gh gives: ready says the review covered the head, and green checks do not show that. The record certifies the head
   only when its last outcome is on that head and is `received` or `none_needed`, or `round_limit` with a completed
   pass on that head (`coverageProblem` in `lib/pr-auto-merge.mjs`): a result an attest or a finished stage recorded
   there, with its count of findings. A round entry alone is not one, since a round opens before its passes run and
   stays when a dispatched agent never attests. Every other status, an unknown one included, is held: `too_large` and
   `error` record the head they tried and review nothing. The test is the outcome itself, never
   the gate's reason `review`, which also holds a `none_needed` review the team keeps for the Human. The merge gate's
   own comparison, `headProblem`, stays the head alone, and the gate judges the status apart. No record, one it cannot
   read, or one of another user runs: a person's ready in a project that runs no review engine is theirs. The deny names
   `aidrian pr reviewed-head <n>`, the same test as a command, which exits 0 when the record certifies the head, 2 for
   any other outcome, one of another head, or no record, and 3 when a read fails. It is the last step of each ready list
   in the `pr-product-feedback` skill's `references/in-a-flow.md`, § Before `gh pr ready` and the project run's
   § Before marking it ready, after the product feedback clears, so a fix that feedback pushed is covered too. The ready
   step reads it wherever this rule does not run.

Every deny names the route: wait until every check reports, then mark it ready with `gh pr ready <n>` in a separate call.
For a pending check the wait is `gh pr checks <n> --watch`. For a change no check has started since, and for an edit and a
ready in one call, it is `aidrian pr ready-wait <n>`: right after the change, `gh pr checks --watch` reads the run from
before and returns at once, and sessions sent `gh pr ready` again after it, refused each time.
A check that finished and failed does not hold the draft; the review reads it.

`aidrian pr ready-wait <PR> [-R [HOST/]OWNER/REPO] [--timeout-sec N] [--interval-sec N]` reads the view this rule reads every
5 seconds, by default, until items 3 and 4 would hold nothing: no check pending, and a check started since the last change
or the 30 seconds past. It marks nothing ready, and it does not wait on the review record of item 5: its exit 0 is
clear of CI only. Once CI is clear, it asks item 5 once, with no network call. When this machine's review record does not
cover the head, its clear line says so, and names a review round, then `aidrian pr reviewed-head <n>` until it exits 0,
then `gh pr ready <n>`. For another repository, the line adds `--repo`, with the host kept for one not on github.com. With
no record, as for a pull request reviewed by hand, item 5 lets the ready run, so the line names only `gh pr ready <n>`:
`reviewed-head` exits 2 on no record. It exits 0 when CI no longer holds the draft, or it is not a draft; 2 when it is
still held at the timeout, 840 seconds by default, naming the hold, so the session runs it again; and 3 on a usage error, a
view gh cannot read, or a pull request that is merged or closed ([A closed pull request](review.md#a-closed-pull-request)). A failed edit-time read lets it end, as it lets the rule's command run. Each gh call stops at the
time left of the one deadline, and the last sleep is cut short so the last poll reads with 2 seconds left: a run ends by
its timeout, and a check that clears before it is seen.
A call that names another repository, by `-R` or a pull request URL, gets the pull request's URL, as gh gives it, in each
command its output and every deny of this rule name, so a follow-up from another checkout or an Enterprise host reaches it.

Its gh calls share one deadline, as the ready hold's do: 3.5 seconds from its first call, and never later than 4 seconds
after the hook started, so a ready hold that spent the time leaves this one none, and the command runs.
A view that fails, an edit read that fails, a call past the deadline, or a rollup it cannot read lets the command run.

What it cannot read runs, and is out of its sight:

- What the ready hold cannot read: a target or program the shell fills in, text fed to a shell, a script, and a `gh alias`.
- A `gh api` call to `markPullRequestReadyForReview`, whose pull request is a node id.
- A push followed at once by a ready in another call: the new head shows no check until GitHub queues one, and a push is not
  a change this rule reads, unless the push opened the pull request less than 30 seconds ago.
- An edit made in an earlier call more than 30 seconds before the ready, whose re-run GitHub has still not queued.

It is verified on Claude Code through the real hooks in `test/ready-checks.test.mjs`, with a fake gh, and on Codex as the
[ready hold](#where-the-ready-hold-is-verified) is: the Bash payload is the standard one, and the connector is not live.

## Main checkout

The main-checkout rule is off until a project turns it on in config.json:

```json
{ "version": 1, "git": { "mainCheckout": { "guard": true, "allowWrites": ["notes/**"] } } }
```

Then task work has to happen in a git worktree, so the main checkout stays clean and on the default branch.
The deny reason names `aidrian worktree new <branch>`, which creates one.
On OpenCode this refusal needs the optional `sessionGuards` plugin setting as well as the project setting.
With session guards off, the worktree requirement remains guidance: neither a file edit nor a shell write
is intercepted by this rule. A project's absolute worktree policy does not enable a host callback.
The rule blocks a write to a file git tracks, or would track, in the main checkout.
It allows a git-ignored path, a path in `git.mainCheckout.allowWrites`, and anything in a worktree or outside the repository.
A target that is a link is judged as itself too, wherever it points ([The state folder](#the-state-folder)).
Every target is read both folded as text and where the system lands, where a `..` after a link climbs from the link's
target, so `<state>/inner/../src/x`, with `inner` a link to the repository's `src`, is a write in the repository; a
path spelled in another letter case than git's root, on a disk that folds case, lands there too.
[config.md](config.md) lists both keys.
When git cannot answer, an Edit or Write is blocked to be safe, and a Bash command runs.
The git folder is never tracked, so git calls it ignored: a write inside the main checkout's `.git`, as
`echo x > .git/refs/heads/main`, is blocked anyway, since only git writes there, unless it lies in the project's state
folder or `git.mainCheckout.allowWrites` names it. A removal or move (`rm`, `unlink`, `mv`, `git rm`, `git mv`) of the
main checkout's top folder, or of a folder above it, as `rm -rf <main>` or `rm -rf ..` from inside it, is blocked too,
from a linked worktree of the same repository as well.
A target built from a variable is read with `$HOME`, `$TMPDIR`, `$XDG_CONFIG_HOME`, and `$ZDOTDIR` expanded from the
hook's environment, which the session's shell starts with, unless the command sets that variable itself, so
`"$TMPDIR/a"` is judged where it leads. One that still holds a `$` or a backtick, such as `cat > "$S/x"`, a loop's
variable, or `$(…)`, is blocked while the shell may be in the main checkout, unless the literal path before its first `$`
is an absolute folder outside it, as `/tmp/$x` is: it may name a tracked file. A variable the line assigns is not read,
`S=/tmp/x; echo x > "$S/a"` included, since whether an assignment runs, and in which shell, the text does not say:
name the path literally.
A quoted or escaped `~`, as in `"~/x"`, `'~/x'`, or `\~/x`, names a folder called `~` in the shell's folder,
as bash, zsh, and sh read it: `rm -rf "~"` removes no home folder, `echo x > "~/t.txt"` is a
write to `~/t.txt` in the main checkout, and `"~/$x"` is a relative path built from a variable. Accepted residual: a
partly quoted `~"/x"`, `~\/x`, or `""~/x`, which zsh expands and bash and sh do not, is read as the home folder, and so
is a quoted `~` in a path the rule joins to a folder, such as a file under `ruby -C`, a backup, or a name `cp` makes.
A file edit whose payload names no file the host's adapter can read, such as a Write with no path or a patch it cannot
parse, is blocked from the main checkout too, since the rule cannot tell it writes no tracked file.

Several sessions can share the main checkout, so the rule also keeps its git state, and lets only what is plainly safe
through, whatever the spelling:

- `git add` of named files only: no folder, glob, `-A`, `-u`, or other option but `-v`, `-f`, `-N`, and `-p`.
- `git switch` and `git checkout` only back to `git.defaultBranch`; `git checkout -- <path>`, `git checkout <path>`, and
  `git checkout <commit> <path>` restore files and pass.
- `git merge --ff-only` and `git pull --ff-only` toward the default branch's upstream only, which make no commit and
  bring in nothing that is not on origin: `git merge --ff-only` with no operand or with `origin/<defaultBranch>`,
  `@{u}`, `@{upstream}`, or `FETCH_HEAD`, and `git pull --ff-only` with no operand or with `origin <defaultBranch>`.
  Any other operand, `.` included, is blocked: `git merge --ff-only feature` moves main onto commits origin lacks.
  No other option passes but `-q`, `-v`, `--stat`, `-n` or `--no-stat`, `--progress` or `--no-progress`, and, for pull,
  `--no-rebase`.
- `git reset` of named files only, read as `git add` is, which unstages them: `git reset <file>`,
  `git reset -- <file>`, and `git reset <commit> <file>`. A mode (`--hard`, `--soft`, `--mixed`, `--keep`, `--merge`),
  a lone commit (`git reset HEAD~1`), a bare `git reset`, a folder, a glob, pathspec magic (`git reset .`,
  `git reset :/`), and `--pathspec-from-file` unstage other sessions' work or move the branch, and are blocked.
- Under an inherited `GIT_LITERAL_PATHSPECS`, `GIT_GLOB_PATHSPECS`, `GIT_NOGLOB_PATHSPECS`, or `GIT_ICASE_PATHSPECS`,
  `git add`, `reset`, `checkout`, `rm`, `mv`, `restore`, `stash`, and `clean` of paths are blocked, with the setting named.
- `--abort` or `--quit` alone, for `merge`, `rebase`, `cherry-pick`, `revert`, and `am`: that is how a stray operation
  is cleaned up. `--continue` and `--skip` make commits, and are blocked.
- Never `git commit` or `commit-tree`, nor `cherry-pick`, `revert`, `rebase`, or `am` but to abort: each makes commits
  on the branch every session shares. The rule blocks them whether or not the project installed the [commit guard](#commit-guard),
  which refuses a commit the rule cannot read, such as the Human's own.
- A word that may expand (`"$MSG"`, `"$(…)"`, `{a,b}`) makes none of these plainly safe.

The rule follows `env -C`, `git -C`, `--work-tree`, and `--git-dir`, so a call from a worktree into the main checkout
is blocked and one into a worktree passes. Anything blocked here belongs in a task worktree.
Like the Bash rules, it reads the command's text: it stops accidents, not someone set on getting around it.

### After a cd

A `cd` can fail and still return 0: a shell alias or function for `cd` can. The shell then stays in the main checkout,
and what follows runs there. So from a session in a guarded main checkout, the rule reads each `cd`, `pushd`, and
`popd` on the command line, `builtin cd` included, its folder taken past one `--` (`cd -- X` names `X`), and sorts it:

- **Into a linked worktree** of the same repository, a folder that exists: trusted. What follows is judged there, as
  a line that starts in that worktree is: a relative write there passes, which is the documented
  `cd <worktree> && …` workflow, and a return trip into the main checkout is judged as one, whether a later `cd` names
  it, `cd -` or `popd` goes back, `git -C`, `--git-dir`, `--work-tree`, or `GIT_DIR` names it, or a subshell ends,
  as in `(cd <worktree> && …) && echo x > src/app.js`.
- **Inside the main checkout**, a folder that exists (`cd src`, `cd .`): trusted. The shell is in the main checkout
  whether the `cd` works or not, so what follows is judged by the rules above, at the folders before and after it.
  A write that reaches the main checkout only when the `cd` fails, such as `cd build && echo x > a.txt` into the
  ignored `build/`, is blocked with a reason that names that `cd`. So is a relative glob after it (`cd build && rm -rf *`),
  which fails closed: if the `cd` fails, it runs at the folder before it.
- **Any other `cd`**: untrusted. It leaves the repository's checkouts (`cd /tmp`, `cd ..` above the root), names a
  folder that does not exist (`cd wt/typo`), or names one the rule cannot read (`cd "$S"`, `cd`, `cd -`, `popd`,
  `cd ~/x`). For the rest of the line, a second `cd` included, what follows is judged where the shell was before it
  and at each folder it, or a later `cd`, names literally, so `cd <repo>/.git && echo x > ../src/app.js` is a write in
  the repository; after one that names no folder (`cd -`, `popd`, `cd "$S"`), at every folder the shell has been in on
  the line:
  - a relative write, as the rules above judge it there, and a relative glob (`rm -rf *`), which is blocked outright;
  - the same inside `sh -c` and `bash -c`, and, for the git calls below, in a heredoc or here-string fed to a shell:
    such a shell starts where its command runs;
  - a git call that may change the repository, when its folder is a guarded main checkout. Its folder is resolved
    through `-C`, `env -C`, `--git-dir`, and `--work-tree` from the folders before the `cd`, so `git -C /tmp/x init`
    passes and `git -C src commit` does not. Reads pass: `status`, `log`, `diff`, `show`, `rev-parse`, `ls-files`,
    `ls-tree`, `ls-remote`, `cat-file`, `rev-list`, `describe`, `blame`, `grep`, `shortlog`, `name-rev`,
    `for-each-ref`, `show-ref`, `check-ignore`, `check-attr`, `merge-base`, `count-objects`, `var`, `version`, `help`,
    and `fsck`; `branch` and `tag` with no operand, `worktree list`, `stash list` and `stash show`, `config --get`,
    `config get`, and `config --list`, and `remote` alone, `-v`, `show`, and `get-url`. Every other subcommand,
    an unknown one included, counts as a change.
  - a git call whose subcommand an expansion hides (`git "$sub"`, `git $opts commit`).

A `cd` inside a subshell, `( … )`, moves nothing after the subshell ends, by the lexer's unquoted parentheses, and a
later literal `cd` after an untrusted one still moves the folders what follows is judged at.
A `builtin cd` skips a shell alias or function, so it fails loudly, but it can still fail, as on a missing folder: it is
sorted the same, and its reason says only that it may fail.
A `cd` or `pushd` through `command`, as in `command cd <worktree>`, is untrusted: zsh's `command` runs no builtin, so the shell stays where it was.

The reason names the `cd` and the way out: name the folder in each command, with an absolute path,
`git -C <absolute folder>`, or `env -C <absolute folder>`. From a worktree or a project with the guard off, nothing
changes, and `AIDRIAN_ALLOW_MAIN_WRITE=1` lifts this with the rest of the rule.

What it does not stop:

- A trusted `cd` into an existing worktree that fails still runs what follows in the main checkout: tracked-file
  writes, `git init`, `git branch`, `git checkout -b`, `git worktree add`, and fast-forward merges land there.
  Only a commit is refused, by the [commit guard](#commit-guard) where the project installs it.
- After an untrusted `cd`, a git folder held in an expansion (`git -C "$PWD"`, `git -C "$(pwd)"`, `--git-dir="$D"`)
  is not read, although after a failed `cd` it may name the main checkout.
- A subshell's end is read from its unquoted `)`: a quoted `)` glued to it, as in `(cd x; echo "a)")`, may end it early,
  which only judges more of the line where it began; and a redirect after it, as `(cd x) > log`, is judged inside.
- A write reached only through a heredoc fed to a shell is not read, with or without a `cd`.

From a guarded main checkout, `cd <other repository> && git pull` is blocked as well; `git -C <other repository> pull`
is the way.

### The state folder

Agents write plans and handoffs to the project's state folder by its absolute path, the one `aidrian state` prints:
`cat > <state>/plans/x.md`, a heredoc included, passes from a guarded main checkout, as any write outside the
repository does. A `cd` into it is still untrusted: `cd <state> && cat > x.md` is blocked, as [After a cd](#after-a-cd)
says, because the write lands in the main checkout if the `cd` fails.

The state folder gets no trust of its own. A target that is a link is judged both as itself and where it leads, a link
whose target does not exist yet included, so a link in the state folder into the repository (`<state>/src -> <repo>/src`)
blocks a tracked or new file there, and `rm` of a tracked link in the main checkout is blocked wherever it points.
A state folder that is, holds, or sits in the main checkout (config.json `state.dir` set to `.`, `..`, or `~` around
the repository) is judged as the main checkout and the folders around it are.

A state folder inside the git folder (`state.dir` under `.git`) takes writes, and after `cd <state>` there, a relative
write that climbs back (`../../src/app.js`) is judged where it lands, in the repository. Not covered: a link whose text climbs out of another link (`<state>/inner -> <repo>/src`, then
`<state>/x -> inner/../src/app.js`) is judged where the system lands while its target is there; one whose target is
not there yet is read with `..` taken from the text, not after the link, so the file it would make may be misjudged. A chain of links not made yet is followed for 40 links at most, as Linux does.

## Agent gates

Before every tool call, the hook checks the call against the project's `agents` gates; [config.md](config.md#agents) gives the keys and patterns.
A blocked call exits 2 with the rule on stderr, such as `agents.main.deny has "Bash(git push)"`.
A subagent's call with no `agent_type` meets every entry's gates ([config.md](config.md#agents)), and a block by an entry
that does not name it says so.
A `Bash(...)` gate matches the command text: it reads the command line of `sh -c` and `bash -c`, a heredoc or here-string fed
to a shell (`bash <<'EOF'`), function bodies and `case` arms, and commands behind wrappers such as `sudo`, `doas`, `setsid`,
`flock`, and `coproc`.
It does not read a command run by `xargs`, `find -exec`, `eval`, a script, or text piped into a shell (`echo 'git push' | bash`),
so `xargs git push` passes `Bash(git push)`; a `deny` list can name `Bash(xargs)`, `Bash(find)`, or `Bash(bash)` itself, and an
`allow` list that names no shell keeps them out.
No `deny` pattern for `git push` matches a program the shell builds, as in `$X push`, or in `aidrian test run $'--' <command>`,
which one that names `Bash(aidrian)` still matches.
The reason also tells the agent not to reach the same result with another tool, and to tell the human what the task needs.
The block is [recorded](#recorded-blocks) as `agent-gates`, with that gate as its reason.
A gate that blocks one agent run a third time for the same cause becomes a lesson for the project, not the plugin: the gates are the project's.
The hook runs for every tool, so a project without gates still pays for one process that finds the project, reads its config, and exits.
It asks the gates before any guard below, so a call a gate denies is denied before the guards read its paths and globs,
however long they would take.

While any gate is set, the hook also blocks a subagent that changes a file that sets the gates, so an agent cannot lift its own:
config.json, `.aidrian.json`, and `.aidrian.local.json`, also the main checkout's when the project is a git worktree.

- It reads writes as the [main-checkout rule](#main-checkout) does: Edit, Write, NotebookEdit, and `apply_patch` by the path they name,
  and a Bash command by the paths it writes, such as `>`, `sed -i`, `cp`, `mv`, and `rm`.
- Unlike that rule, it follows each `cd`, and reads the command line of `sh -c` and `bash -c`.
  After a `cd` to a folder it cannot name, such as `cd "$dir"`, a relative path counts when its name is one of the files or the project folder.
- It also reads attached heredoc and here-string input of a shell recognized as reading stdin. A quoted body fed to
  `bash` is code; the same body fed to `cat`, or protected path names printed by `echo`, stay data. A shell given a
  script operand or `-c` does not execute its redirected body merely because it exists. Direct writes use the shell
  invocation's wrapper directory, retain the possible locations after a failed `cd`, and do not let a child's
  directory changes move later parent commands. Recognized interpreter code nested in that input keeps the
  interpreter policy below.
  This read conservatively enumerates attached bodies, including bodies for named descriptors; it does not simulate
  final stdin redirection precedence, reconstruct pipeline input, load scripts, or infer dynamic input. It shares the
  existing six-level traversal bound and deadline policy. Only the config guard's shared target reader opts into this
  behavior; guards using its targets inherit the improved visibility without changing their protected files or
  enforcement contexts. The main-checkout write reader's default shell-input limitation remains unchanged.
- An interpreter given code on its command line or its input, such as `python3 -c`, `node -e`, `perl -e`, `ruby -e`, or a heredoc,
  counts as a write to each of the files its code or its other words name, whatever the code calls.
  Only code that is nothing but reads runs: in Python `json.load(open(p))` and `open(p).read()`,
  in Node `require(p)`, `readFileSync(p)`, and `JSON.parse(readFileSync(p))`, each printed or not, with `p` a quoted path.
  A read may be bound to a name, as in `const r = require(p)` or `r = json.load(open(p))`, and that name printed by keys only, as `r.status`.
  The name may not be one a read calls, such as `readFileSync`, `JSON`, or `open`.
  In Python a read, or a name bound to one, may be sliced with whole-number bounds, `[a:b]`, `[:b]`, or `[a:]`, as in
  `print(s[1900:24000])`; in Node `.slice(a, b)` may directly follow `readFileSync(p)`. A bound may be negative. A name, a call,
  a step, or no bound at all in a slice, a Node slice with one bound or of a bound name, and any other call on what was read
  still count as a write.
  perl and ruby have none. Read, `cat`, and `jq` still read the files, as the block says.
- A write to a folder that holds one of the files, such as `rm -rf .aidrian`, counts; one to the project root, such as `cp notes.md .`, does not.
  A glob counts when it may match one of the files, and so does a bracket class, such as `conf[i]g.json`, which the shell expands.
  A glob from a folder the guard knows also counts when a link already on disk, in any part it expands, leads to one of
  the files or a folder that holds it, as `printf x | tee out/alias*` does when `out/alias` links to config.json.
  A glob's folder is read folded as text and where the system lands, so `sub/lnk/../alias*`, with `lnk` a link, is read
  from the folder the link's target is in too. Accepted residual: a `..` after the glob's first wildcard part is a plain
  part to the link walk, which cannot tell where it climbs from a link a wildcard matched.
- A call without `agent_id` is a main session's, which may still change them — except the machine switches below,
  which it may change only while the hook also classifies it as attended.
- A block is [recorded](#recorded-blocks) as `config-guard`, with the file it changes as its reason.
- With or without gates, no session, attended or not, nor any subagent, may write an [override](#overrides) into a
  host settings file whose `env` reaches every later session's hooks: a Write, Edit, or apply_patch whose input names
  `AIDRIAN_ALLOW_`, a JSON escape such as `\u0041` read as its letter, or a Bash command that names it and writes that
  file, by its path or by a name an interpreter's code gives. The host adapter names the files
  (`capabilities.envSettings`): on Claude Code, `.claude/settings.json` and `.claude/settings.local.json` of each
  checkout of the project, and the user's `settings.json` in its config folder, outside a project too; Codex and
  OpenCode name none. An edit that only removes one is refused as well: the Human sets and lifts overrides, in their
  own shell. The block is recorded as `config-guard`. Its known limits, as the command text alone shows: a name built at
  run time, and a copy or move of a file that already holds one.
- With or without gates, a subagent, or a main session no Human attends, may not write `.aidrian.local.json` with Write,
  Edit, NotebookEdit, or any apply_patch operation that names it; the Human, or an attended main session, edits it.
  The refusal says to return the lines for the Human to add in the main checkout. A file-edit call is refused the same
  way when its target's links resolve to a file named `.aidrian.local.json`, in any case and in any project, and when
  its target is one of this project's local files by identity: for a file on disk, the same device and inode, as a hard
  link under another name has, or the file a link of that name leads to; for a target not made yet, a path whose final
  name is the name a link of that name resolves to, in any case, in that link target's own folder, compared by device
  and inode, or in any folder while that folder is not made yet, with no probe of the volume's case rules. Existing
  files that differ only in case are two files where the volume tells them apart.
  A link to the file made by a Bash route the guard does not parse is not seen: on every Bash call that spells the
  file's name, a switch named or not, the guard refuses `ln`, `ln -s`, or `link` with it as an operand and `cp` with a
  link option such as `-l` or `--link`, read as the writer parser reads `cp`'s options over every word in its place, a
  variable's too, so a word after `--` or an option's value is no link flag.
  A word built from a variable is one opaque word: never `--`, never split into option letters, and, when it starts
  with `-`, an option that takes no value and gives no flag, so `cp -"$flags"` is no link.
  The guard does not see `install -l`, `rsync --link-dest`, a built name, a glob, `find -exec` or `xargs`, or
  interpreter code that builds the path.
  The identity check is for file-edit tools only: a Bash write through a link already on disk under another name is
  not seen, as the known limits below say.
  Neither may run a Bash command that names `autoMerge`, `unattendedWaiver`, `reviewApprovals`, or `autonomy` and
  writes the file, whether it names the file, a glob that matches it, such as `.aidrian.local.js*`, or a glob that
  passes a link to it already on disk, such as `tee out/alias*`: the [auto-merge](config.md#auto-merge),
  [unattended waiver](config.md#unattended-waiver), review-approvals, and [full autonomy](config.md#full-autonomy)
  switches are the main session's. Any other Bash write, move, remove, truncate, or copy over that file counts as changing every
  switch, since erasing a local `off` lets [`solo`](config.md#solo) turn it on: `rm`, `mv`, `: >`, or `cp` over it is
  refused too, however its name is quoted. So is a link made from it (`ln`, `ln -s`, `link`, `cp -l`, `cp -s`), whether
  or not the command names a switch; `git clean -x`
  or `-X`, and `git stash -a` or `--all`, run in the main checkout or a folder the guard cannot know; and a command that
  names the file and writes to a word built from a variable or a bracket glob. A read, such as `cat`, or a plain copy
  from it, runs. Its known limits: a link already on disk under another name, and a program that deletes what it
  finds, such as `find -delete`.
  An interpreter's code that names the file anywhere, in a quoted text or a comment, counts as naming it, as the
  interpreter rule above says: code can derive the path from any text, as `'see .aidrian.local.json'.split()[1]` does.
  So a docs or test file edit, or a handoff brief, written from Python or Node whose new text mentions the file and a
  switch is refused, and the refusal says to make it with the Edit or Write tool, which this rule judges by the file it
  writes, or, for a session with neither, such as an OpenCode orchestrator, with a shell heredoc to that file,
  `cat > '<file>' <<'<END>'`, which writes that file alone and runs too. The path goes in single quotes, each `'` in it
  written as `'\''`, so a state folder with a space or an apostrophe in it stays one target and no part of it is read as
  shell syntax, and `<END>` is a word no line of the text is alone, since a line such as
  `EOF` in a code example would otherwise end the text there and run the rest as commands. That is how a brief whose
  prior locked a decision about `handoff.maxTokens` in that file carries the line
  [`aidrian handoff check`](handoff.md) asks for. A read-only search, such as a `grep` of a transcript for the key and
  the file, runs as well.
- With or without gates, the same holds for `review.productFeedback` in that file: a Write, Edit, or apply_patch that changes it,
  through a JSON-escaped key, a removed key, or a file left unparsable included, or a Bash command that names `productFeedback`:
  the machine's [product feedback](config.md#product-feedback) choice is the main session's. So does
  `projectRun.forgeTokenKeychain`, through `forgeTokenKeychain`: which keychain entry gives a project run's issue
  sessions their [forge token](config.md#project-run) is the main session's.
- A main session the [background handoff route](handoff.md#the-background-route) started is refused every machine
  switch in that file the same way, as a subagent is: no Human attends it. The hook knows it by the unattended mark the
  gate files, `$XDG_STATE_HOME/aidrian/unattended/<session id>.json`, or the one in `~/.local/state/aidrian/unattended/`
  of the user it runs as, read on every call before it runs, wherever it runs: with no project at the call's folder,
  the project the mark names is guarded, and from another project, that project's store and switches are guarded too.
  A session started before the marks is known by its chain floor of route `background`, under its full id or a short
  one, in the continuation store of the working copy's `state.dir` or the base branch's, where the hook's environment
  and the user's own put it, and the hook reads that floor, and git, at most once a call, only for a call one of these
  guards would refuse it. It is held as a subagent is to the continuation store, below, so it can neither delete
  nor hide its own floor, and to the next three rules.
  The gate keeps its claim before writing a pending mark. Each claim has its own file, so a delayed cleanup
  cannot remove another launch's hold. Older session-named marks still count.
  The host lists the new session's id only seconds after the session starts working, so before the gate starts it,
  it files a pending mark, `pending.<launch claim id>.json` in the same folder, naming the start folder and the
  ids of the sessions the host lists then. While that mark is under 5 minutes old, every session with no mark of its
  own, wherever its call runs, but the one that ran the gate and those the host listed, is held as unattended, since the
  new session may change folder before its id is listed; the gate removes it once the new session's own mark is
  written, or when nothing started, and a start whose outcome is unknown leaves it to lapse. A pending mark the hook
  cannot read, or one that names no listing, holds every session but the gate's.
  A session such a pending mark holds, or one whose own mark names an issue of a project run, files its beacon on its
  first call, `beacon.<session id>.json` in the folder the gate files marks in, once: a host adapter that cannot
  otherwise tell whether its host runs this plugin's hooks for the session it started, as Codex's under `codex exec`,
  waits on it ([Project start](providers/codex.md#project-start)). A beacon lapses with the pending mark.
  The session a project start launches may make its first calls before its own mark is filed. This hook then holds it
  as that mark will (`lib/project-run-guard.mjs` `markInStart`): it writes its attempt's folders and the files named for
  its issue, and pushes only its branch. Three things prove it is that session: the pending mark names the attempt's
  clone as its start folder, the call's folder resolves inside that clone, and the run's ledger, with no halt since,
  has that attempt's row written ahead as the issue's latest start, not settled yet. Anything else, such as an ended
  attempt or a ledger it cannot read, keeps the pending mark's hold, which writes nothing in the runs folder.
  Each gate that starts a session at the same moment files a pending mark, and each of them holds every new session. Of
  those, the one that starts a session in the clone the call runs in holds it, for this proof, for
  `aidrian project confine`, and for the environment the SessionStart hook hands it. While one of them cannot be read,
  the first one listed holds it.
- A session whose start proves its sandbox from inside it, as every Claude Code issue session's does
  ([The sandbox proof](providers/claude-code.md#the-sandbox-proof)), runs only the exact
  `aidrian project confine <run> <issue>` of its own issue, alone, on one line, in Bash, and only while no verdict is in
  the drop folder, until the start files the passed proof in its mark; a call it makes before then is refused,
  wherever it runs. A session with no readable mark of its own, whichever pending mark it reads, is held the same way
  whenever its call's folder, as the system resolves it or as its spelling folds, lies in an attempt's clone whose
  start wrote the proof's plan. Once the mark or the verdict in the
  drop folder says the proof failed, or the mark's proof state cannot be read, every call is refused, the confine
  command too. Before and after the proof, a file-tool read (Read, Grep, Glob, or LS, as the host's adapter names its
  read tools) that reaches a store the plan lists as hidden, or a folder that holds one, is refused. A Glob pattern
  with a `..` segment past its literal folder climbs from wherever a glob matched, so it reaches the file system's root
  and is refused. The hook also refuses the confine command, and writes a failed verdict, when
  its own environment, the host process's, holds a variable whose value names the attempt's `cache` folder. Only that
  issue's session may run the confine command (`lib/project-run-guard.mjs`), and one its pending mark starts only from a folder that resolves inside its clone. A session with no proof in its mark
  and no plan beside its clone, as Codex's, is not held so. And a session an unattended mark holds never runs a call
  that asks the host to run it outside its sandbox (`sandbox_escape`, Claude Code's `dangerouslyDisableSandbox`).
- `aidrian project decision`, which prints a [decision the Human recorded](config.md#recorded-decisions) and, with
  `--record` or `--forget`, writes the recorded-decision store, is held as `resume` is (`attendedProblem`, by
  `lib/project-run-guard.mjs`), in every form: a subagent, a session the background handoff route started, an issue
  session of a project run, and a session that drove one never run it, and the command checks the same.
- `aidrian project init` runs only in an attended main session (`starterOf`, by `lib/project-run-guard.mjs`), or in one the
  background handoff route started while the local base ref and this machine's switch turn
  [full autonomy](config.md#the-continuation-start-floor) on and that ref sets `session.handoff.mode` to `"auto"`
  (`localStartProblem`). The hook reads no forge, so the command then asks the forge's copy of both too, and is the last word.
  A subagent, an issue's session, a pending mark, and a store that cannot be read are refused either way.
- `aidrian project resume` is held to an attended main session (`attendedProblem`), and refused to a session that drove the run or is the continuation
  custody would move to (`resumerProblem`). The exact words `aidrian project resume <run> --custody`, read with the
  command's own option parser, skip the attended check only for the session the host continued the driver as
  (`hostContinued`), where the local base ref sets [`projectRun.fullAuto`](config.md#full-auto), on a run that has not
  ended, while no pending or issue mark holds the session; the command reads the forge's copy of the switch too.
  Any other spelling, such as `-- --custody`, `--custody=false`, or `--custody` twice, meets the attended rules.
  Neither the command nor the rule lets that form, or a resume from the continuation the host names, lift a halt.
- Until the project's run records its end, its issues all done included, read from the ledgers alone and never from a
  mark (`projectRunActive` with `untilEnd`), every session and subagent, attended or not, meets one rule, failing
  closed (`lib/transcript-guard.mjs`).
  A write the shared reader reports, and every operand of `cp`, `mv`, `ln`, `rm`, `rmdir`, or `unlink`, in any place
  and after any option, is refused when it lies under a host's transcript folder, but in the `memory` folder of a
  project folder there, where a host keeps its memory, or is the transcript folder or any folder above it.
  A glob, an operand with `*`, `?`, or `[`, counts by its literal prefix, the parts before its first wildcard.
  The folders are the ones the host adapter names (`transcriptFolders`); on Claude Code, `projects/` under `~/.claude`
  of the account's home, and the folder the custody reader reads (`transcriptRoot`: under `CLAUDE_CONFIG_DIR`, else
  under the host's `HOME`).
  Where the folder is unknown, a spelling `projects/<folder>/<file>.jsonl` counts.
  A project run reads the driver's continuation there, so no row is forged.
  Accepted residuals: a script that writes the file; a link already on disk a write passes through, since the guard is
  for cooperating agents; an operand built from a variable, or after a `cd` the hook cannot follow.
  During a run, a `cp`, `mv`, or `ln` into the home folder or any folder above the host's config folder is refused,
  failing closed, as is any glob from there, such as `rm -f ~/build-*.tmp`.
  During a run, a `mkdir` of the home folder or any folder above the host's config folder is refused too, failing closed.
- With or without gates or a project, a subagent, and a main session the background handoff route started, may not
  write in the unattended marks' folder, nor change the mode or owner of it or of the state root, by a path, a glob
  that may reach it, a link already on disk, or, where the folder is unknown, a part named `unattended`. The same holds
  for the shell records' folder, `handoff-terminals/` beside it, which names the session a shell opens in its terminal
  next ([Replacing the terminal](handoff.md#replacing-the-terminal)).
- A project run's driver counts as a session no Human attends for writes to the
  [continuation store](handoff.md#continue), `<state>/handoffs/.continue/`, the runs folder (its ledger and snapshot),
  the unattended marks, and the sign-off store, from `aidrian project init` on, wherever its call runs, its first
  driver too, which has no unattended mark of its own: from another project's folder, the run's project, which the
  driver mark names, is guarded as the call's own, and a call the guards cannot read whole or in time is refused.
  The state folder the driver mark names is guarded by the mark itself, so a run whose main checkout no longer resolves
  to a project, as when its config was removed, still holds its driver from the store and the runs folder there, from
  any folder. A refusal names the driver's run as what holds it. The same holds for the
  [merge guard](#merge-guard), `aidrian pr auto-merge`, and the review-signoff rule. `aidrian project init` files its
  driver mark, `driver.<session id>.json` beside the unattended marks, naming the run, its main checkout, and its state
  folder, before the init row, and refuses when it cannot; each start and wait by the current driver files it again,
  and custody files one for the continuation it moves to; a driver whose driver mark is there but cannot be read whole
  starts no background continuation at all (`runDriver` in `lib/run-driver.mjs`, which reads the mark
  alone, and the ledger only in the state folder it names). It holds whatever its age, until that ledger records the
  run's end (`aidrian project end`); a mark it cannot read, a missing state folder, or a ledger it cannot read holds
  the session too, and authorizes nothing. The driver's own `aidrian project` commands still write the ledger.
  One case has a way out: when the run's folder, `<state>/runs/<run>` in the state folder the mark names, does not
  exist at all (`ENOENT`, as behind a `runs` link into a volume that is not mounted), no `wait` can settle the hold and
  no ledger can record the end. Then `aidrian project release-mark RUN`, run by the session whose driver mark names
  RUN, releases that mark alone: it records `released` in the mark, ends nothing, writes nothing in any ledger, and
  prints why, with the target of the link that dangles. It reads only the mark and the state folder that mark names,
  before the config of the command's checkout, which may not load, so a run of the same name in the command's own
  project never stands in for it, and in any other case it refuses and changes nothing. `aidrian project end` never
  releases a mark, and stays the driver's alone, by the ledger of the call's project, whatever the session's own mark
  says: when that mark finds its run's folder missing, a refusal of `end` names `release-mark`. The agent gate hook
  lets any session run `release-mark`, since the hook reads the payload's session and the command the one its shell
  carries, which may differ, and either way the command can only release that session's own mark for a run whose
  folder is gone. The residual: a shell that carries another session's identity, set by the line or inherited, can
  release that session's stale hold on a missing run, which no ledger could confirm anyway; it can end no run. A
  folder the walk then finds there after all is not missing, nor is one behind a link that resolves once it is read.
  The release asks for the run's folder again first, and only then reads the copy of the mark it checked, which must
  be the one rewritten, the same file by device and inode, both read as exact 64-bit values, since an inode does not fit
  a `Number` and two files of one device whose identifiers round to the same `Number` are two files, by modification
  time to the nanosecond, and by content, or it refuses: a copy in
  another mark folder never stands in for it, and is never rewritten, since it is not the mark the hooks read; a later
  `release-mark` releases it once it is. The copy is read once more just before its rename, so a mark refreshed
  meanwhile is never overwritten, and a file written aside for the rename that fails midway is removed. The release
  lifts the tracker hold alone, while the folder is still missing: the tracker guard then judges the session as one no
  Human attends outside a run, so it writes the tracker but is still refused a tool a merge verb names on any server
  and a call any tracker's adapter names as its ready call, on any server, so an alias the base branch's config does
  not map, or a base branch it cannot read, never lets one through. It is still held from the runs folder, the
  continuation store, and the merge guard's budget as the run's driver, since those come back with the folder, and
  once the folder is there again its ledger decides the tracker hold as before. Any other read failure, at the first
  read or on the way to the link that dangles, such as `EACCES` or `EIO`, still refuses, and no other session's mark,
  unattended mark, or machine switch changes. The session keeps the hold of one
  that drove a run (`droveRun`), as after an end.
  After the run's end, a session that drove it stays held for the unattended marks and the sign-off store for the rest
  of the session (`droveRun`), so it can neither remove nor rewrite its own driver mark to lift the sign-off hold,
  and it is still refused a shell call or a write the guards cannot read whole or in time, which may reach either.
  Past the time budget, a driver's call that is no shell and writes no file, such as a Read, runs; its shell calls,
  `aidrian project wait` among them, are refused until the guards read them in time.
- The same two, and a project run's driver, may not write in the
  [sign-off store](review.md#merge-trust), `$XDG_STATE_HOME/aidrian/signoffs/` or `~/.local/state/aidrian/signoffs/`,
  read the same way, with the part named `signoffs`: a merge no Human asks for reads the Human's flow sign-offs there,
  and only `aidrian pr signoff` in a main session the Human attends writes it. A session no Human attends may not run an
  `aidrian pr` command with a variable set or unset by the command line itself that moves the state root, such as
  `XDG_STATE_HOME` or `HOME`, or one a host names the session by or says a Human attends it with.
- The same three may not write in the [recorded-decision store](config.md#recorded-decisions),
  `$XDG_STATE_HOME/aidrian/recorded-decisions/` or `~/.local/state/aidrian/recorded-decisions/`, read the same way, with
  the part named `recorded-decisions`: a project run's start reads the decisions the Human recorded there, and only
  `aidrian project decision --record` in a main session the Human attends writes it. A confined session's sandbox
  denies both stores' folders.
- With or without gates, a subagent, and a main session the background handoff route started, may not start or resume
  a host's session outside the [handoff gate](handoff.md#the-gate), such as `claude -p`, `claude --bg`,
  `claude --resume`, `codex exec`, or `opencode run`, by the matcher each host adapter declares (`sessionStart`,
  [Adding a host](providers/adding-a-host.md)), every host's whatever host runs the session; a shell it cannot read
  that names such a program counts, and a package runner, such as `npx`, `pnpm dlx`, or `bunx`, is read as the program
  its package installs, so `npx @anthropic-ai/claude-code -p` counts as `claude -p`, wherever the runner's options
  stand: the first word after the runner's own word, such as npm's `exec`, that names a host's program or package is
  the program, so `npm --cache /d exec claude -p` counts too. Its false refusals: a runner call that names a host's
  program as a later argument of another program, such as `npx prettier claude`, and a runner option's value whose
  last path part is a host's program, such as `npx --cache /tmp/opencode prettier x`. The refusal says the command
  "starts or resumes a session of" that host. A command that only manages sessions, such as `claude agents` or
  `claude stop`, runs; of `opencode`, only the info flags and the nine commands its
  [page](providers/opencode.md#rules-for-the-other-hosts-sessions) lists run.
- With or without gates or a project, a session no Human attends may not run a shell command that names a host's
  local service that starts a session no guard holds, by each adapter's `localService` ports and its
  `credentialStores`, which hold the service's password (`hostServiceDenial` in `lib/handoff-guard.mjs`): for OpenCode,
  its folders under the data, state, and config folders, such as the `service.json` of `~/.local/state/opencode`, and
  `127.0.0.1:49374`, `localhost:49374`, `[::1]:49374`, or a device path such as `/dev/tcp/127.0.0.1/49374` or
  `/dev/udp/<host>/49374`, after any host, with or without leading zeros before the port. The
  [compact route](handoff.md#the-compact-route)'s service call is not this guard's: no shell text is read for it, and
  the call itself refuses without the single-use grant the handoff gate issues
  ([The gate makes the call](handoff.md#the-gate-makes-the-call)).
  The command's text is read unquoted, with each `$NAME` or
  `${NAME}` the hook's environment gives an absolute path and each leading `~` expanded, and each absolute path
  normalized, so `~/.local/state/./opencode` and `~/.local/state//opencode` count, as does a path in an interpreter's
  code; the refusal says the host's "local service starts a session no guard holds", and names the routes for data
  that names a store: a file tool, a quoted heredoc to `cat` or `tee`, or the JSON returned as the final message.
  The whole command's text counts: a heredoc body, a commit message, the arguments of `echo` or `printf`, and a `jq`
  filter that name a store refuse like a read of it. One exemption, as the security ruling sets it: the body of a
  heredoc is cut out before the text is read, by the range the shared lexer measured in the raw command and before any
  unquoting, when the command is exactly one lexed segment, so a further shell command after the terminator line,
  on the same or a later line, makes the call ineligible, while the terminator line's own final newline is fine,
  with no command substitution anywhere; the program is the literal word `cat` or `tee`, with no assignment before it,
  no wrapper, no path, and no option but tee's `-a` and `--`, and at least one file written; every heredoc in it has a
  delimiter that is a plain name wholly in single or double quotes or after a backslash, a terminator line, and
  standard input as its descriptor;
  and every redirect is `>` or `>>` to a static word, as is every tee file, none a variable, glob, leading `~` or `=`
  (which zsh expands to a command's path), leading `!` (zsh's `>!` and `>>!` force-write operators take a `!`
  written against them, so the file zsh opens is not the word checked), or descriptor copy, and none under `/dev` or `/proc` once resolved, so
  `tee f > /dev/null` still refuses. Any heredoc that fails keeps every body read, an opaque shell command or one with
  unread text gets no exemption, and the delimiter line, the terminator, and the redirect targets are still read, so a
  store as a target refuses. What stays open there: a file written through the exemption, or by a file tool, can be
  run by a later call; the text guard cannot see that.
  The exemption trusts that the literal cat or tee is the copy utility. A replacement the session installed earlier,
  through a shell startup file, a function, an alias or an executable on PATH, receives the body unread; installing
  one is code a later call runs, which the text guard already cannot see.
  A process the session started in an earlier call that reads the target, a FIFO or a regular file it follows, or a
  link the target resolves through, receives the body as written; the guard checks the spelling of the target, not
  what reads it later.
  Only Claude Code's sandbox denies the store read. A store path holding a space,
  as under a home folder whose name has one, may not be normalized in full, since quoting is dropped before paths
  are split at spaces. A path or port built at run time,
  a relative path from a folder above, a port given apart from its host, as `nc localhost 49374` or a Python
  `('127.0.0.1', 49374)` tuple, a port `service set` moved, or a read of a store by the file tools, as Read, Grep, or
  Glob in a session no sandbox confines, is not read ([OpenCode limits](providers/opencode.md#limits)).
- With or without gates or a project, the same two may not repoint a git remote or gh's default repository, nor
  change how git reads them: `git remote add`, `set-url`, or `rename`; a `git config` write of a `remote.*`,
  `include.path`, `includeIf.*`, `url.*`, or `alias.*` key, or any `--edit`, `--rename-section`, or `--remove-section`;
  any of those keys given to one git call by `git -c` or `--config-env`, such as `remote.origin.url`,
  `remote.origin.pushurl`, `remote.origin.fetch`, `url.<base>.insteadOf`, or `pushInsteadOf`, or a key built at run
  time; a `git fetch`, `pull`, `push`, or `remote` on a line that sets, exports, or unsets a variable that moves git's
  repository or config, such as `GIT_DIR`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_GLOBAL`, or any other `GIT_CONFIG_*`;
  `gh repo set-default`; and `gh alias set` or `import`.
  Nor may they move a remote-tracking ref, which names the commit a project run cuts each issue from: `git update-ref`
  of one or with `--stdin`; `git symbolic-ref` that writes or deletes one, past its `-m` reason, or points a ref such
  as `HEAD` at one, which every later commit would move; `git remote set-head`
  but `git remote set-head <remote> --auto` (or `-a`), which sets it from the forge's own default branch; `git branch`
  deleting remote-tracking branches; a fetch, pull, or push refspec, or a `--refmap` value, whose destination git
  expands to one (`remotes/x` is `refs/remotes/x`, and `refs/REMOTES/x` the same file on a disk that folds case), a
  fetch or pull destination holding git's `*`, quoted or not, whose literal part before it, case-folded, starts
  `refs/remotes/` (`refs/*`, `refs/*/origin/main`, `*`, and `refs/remotes/origin/*` itself, so a held session's
  `git fetch origin 'refs/heads/*:refs/remotes/origin/*'` is refused while a plain `git fetch origin` runs), or
  one the shell builds or expands that holds a `:` and names `remote`, or whose destination starts with what the shell
  builds, as `+HEAD:refs/$R/origin/main`; and a push to a repository on the disk whose destination is no full branch or
  tag, as `git push . HEAD:origin/main`. The push's repository is read past the options that take a value
  (`--receive-pack`, `--exec`, `-o`, `--push-option`, `--repo`), and counts as on the disk when it is a path (`.`,
  `.git`, `~/x`), a `file:` URL, a word built at run time, such as `"$PWD"`, or any word that is no remote
  `git remote` lists in the call's folder.
  The plugin reads the team's policy, such as [`solo`](config.md#solo), from the repository a remote names on GitHub.
  A read, such as `git remote -v`, `git config --get remote.origin.url`, or `gh repo set-default --view`, runs, as do
  `git fetch origin`, `git pull --rebase origin main`, and a push to a configured remote;
  a shell it cannot read that names such an action counts. Its known limits: a write by its path to `.git/config`,
  a file it includes, or `~/.config/gh`; a program that runs its arguments, such as `xargs git ...`; a git
  subcommand held in a variable, as in `git $ACTION ...`; a git or gh word built by an expansion, such as
  ANSI-C quoting (`$'...'`) or a command substitution inside the subcommand (#340); and `HOME` or `XDG_CONFIG_HOME`
  moved on the line, which points git at another user config.
- With or without gates, the same two may not run `aidrian handoff continue`, `aidrian handoff route`, or
  `aidrian handoff end` with any
  variable the command line sets, exports, or unsets, anywhere in the command: by a prefix assignment, `env`, or
  `export`, or by `env -u`, `env -i`, `sudo`, or `unset`. The gate needs none. The reason names the ones that move its
  store, session, agent, host command, or the policy it reads: `XDG_STATE_HOME`, `HOME`, `PATH`, the variables that move
  the repository git reads, such as `GIT_DIR` and `GIT_CONFIG_PARAMETERS`, `GH_CONFIG_DIR`, and each variable a host
  names or tells itself by. The gate also holds its store to the base branch's under the host's own environment
  ([handoff.md](handoff.md#the-background-route)).
- With or without gates, a subagent may not run `aidrian handoff continue`, the [handoff gate](handoff.md#the-gate),
  which arms a continuation of the main session, nor `aidrian handoff end`, which
  [ends the main session](handoff.md#ending-the-last-hop) once its turn ends: its shell carries the main session's id,
  so the command cannot tell it from the main session. The rest of this item reads `end` as it reads `continue`.
  Read as aidrian, the action is the word `aidrian handoff` parses as one, past `--prior` and `--route` and their
  values, so `aidrian handoff check --prior end new.md` runs `check` and passes, here and in the variable item above.
  It reads the command wherever it runs in the line, as the [decision answer rule](#bash-rules) does,
  and refuses a command word built from a variable or a substitution, as in `$AIDRIAN handoff continue x.md`,
  when its later plain words read `handoff`, then `continue`. A shell that runs a script it cannot read, as in
  `bash run.sh handoff continue x.md`, is refused on those two whole words; a word that joins them with a hyphen, a dot,
  or a slash, such as the test file name `handoff-continue-hooks`, is one argument and passes.
- With or without gates, a subagent may not write in the continuation store, `<state>/handoffs/.continue/`, nor
  change the mode or owner of the store, a file in it, its handoffs folder, or the state folder, by a
  literal path to it, in any letter case on a disk that folds case, through a glob that may reach it, or after a `cd`
  the guard can follow, nor a file named as a marker that arms or delivers a continuation where the path is unknown,
  such as after a `cd` it cannot follow. Otherwise a subagent could write the marker it may not arm.
  A glob from a known folder also counts when a link already on disk, in any part it expands, leads to a marker, into
  the store, or to a folder that holds it, as `tee /tmp/alias*` does when `/tmp/alias` links to a marker, and `/va*/…`
  does through macOS's `/var` link; that walk shares the time and link budgets below. A `**` part spans any number of
  folders, as `tee out/**/alias*` reaches `out/a/b/alias`, and the walk follows links to folders inside it, though the
  shell may not; it reads each folder once a part, so a link that loops ends the walk. A plain part, with no wildcard,
  is looked up by its name, as a shell passes it with search permission alone, so `tee /tmp/x*/n/alias` counts when
  `n` may be passed but not listed (mode `0311`); a wildcard part in such a folder counts as one that reaches the store.
  The guard reads the call's literal paths and names first, and walks links only after the other guards' path and name
  checks, so a call they refuse by name, such as a write of `.aidrian.local.json`, is refused before any link walk.
  It reads literal paths only: a path built from a variable or a substitution, such as `"$STATE/handoffs/.continue/armed-s1.json"`,
  and a write after a `cd ~/…`, pass even when they name a marker. Only a relative target after a `cd` the guard
  cannot follow, such as `cd "$X" && echo {} > armed-s1.json`, is matched by its file name. A request to end a session
  or a record that a terminal follows one ([Replacing the terminal](handoff.md#replacing-the-terminal)) is matched only
  with the id shape the store writes, `ending-` or `follow-` and 8 hex digits or a whole UUID, so a common name such as
  `follow-up.json` stays allowed. That is an accepted limit
  of a guard for agents that cooperate; the store still never delivers a marker of the wrong shape, time, owner, or host process.
  Both blocks are [recorded](#recorded-blocks) as `config-guard`.
- When the base branch's config.json cannot be read in a repository with a remote, as when origin was added and never
  fetched, a subagent's or an unattended session's write outside every checkout is refused only where the project keeps
  a project run or a held session: a run or a continuation store entry in a state folder the guard can find, or an
  unattended or pending mark naming one of its checkouts. The folder that keeps them is then unknown. A project with
  neither writes outside its checkout as before; the refusal says what failed, not which store.
- A session no Human attends may not write the main checkout's paths a session in a linked worktree reads, such as
  Claude Code's `.claude/skills`, `agents`, `commands`, and `.claude/settings.local.json`, and while the project has a
  project run under way, an active run in any of its state folders, a folder of runs that cannot be listed, or a live
  unattended or pending mark naming it, no subagent may either, whichever session it belongs to. In a project with no
  run, a subagent writes them as before. These files refuse no project start: an issue's session works in its
  attempt's clone, which loads none of them, and a start checks only the clone's own host files and the folders above
  it ([Host files no review saw](handoff.md#a-project-run)); the rule keeps them as a review saw them for the sessions
  that do load them, in the main checkout and its linked worktrees.
  A confined session, as Codex's, writes the `work`, `git`, `drop`, and `cache` folders of its issue's running attempt
  under `<state>/runs/<run>/attempts/`, as the run's ledger names it, and nothing else in the runs folder.
  A project run's attempt clone is no shared main checkout: the [main-checkout rule](#main-checkout) reads the run's
  main checkout as its own.
- In a project run's attempt clone, every call is refused while the clone's own git config sets a key that makes git
  run a program or send elsewhere, while its work folder's `.git` is not the pointer file to the attempt's own git
  folder, or while that git folder holds a `commondir` or a `config.worktree` other than the placeholder the start
  gate puts there (`commondir` holding exactly `.` and a newline, the git folder itself, and an empty
  `config.worktree`, each a regular file with one link), before any git call of the hook runs there. The same check
  stands before every git call of the plugin, in a hook or a command, whose folder lies in a clone's work or git folder:
  `lib/git.mjs runGit` and `gateGit`, the committed config's `git show` (`lib/config-committed.mjs`), the review
  selector's reads (`lib/review/content.mjs`), and `aidrian worktree` (`lib/worktree.mjs`), each through
  `lib/attempt-clone.mjs cloneGitProblem`; while it fails, the call runs no git and answers as git failing. The call's
  folder and the `.git` pointer's target are each resolved as the system resolves them, where git lands, so a `..`
  after a link, as in `<folder>/link/..`, climbs from the link's target and is never folded as text first. Every git
  call of the plugin runs with `core.fsmonitor`, `core.hooksPath`, submodule recursion, the `ext::` transport, and
  signature display turned off (`lib/git.mjs`), the start gate's that make each attempt clone among them; another
  `commondir` would lead git to a config those settings do not cover. One call runs as the person's own git would:
  `aidrian worktree new`'s `git worktree add`, so a repository's post-checkout hook, such as husky's, pre-commit's, or
  git-lfs's, runs in the new worktree as it does by hand. The command runs in its caller's own shell, inside a confined
  session's sandbox when an issue session runs it, so it has no more rights than a hand-typed `git worktree add` there.
- An attempt clone stands linked to its run's main checkout only for the session whose unattended mark names that run,
  that issue, and that main checkout, or, before the gate files that mark, whose pending mark names that main checkout
  and that clone as the folder it starts the session in. A hook reads the session from its payload's id; a command
  reads it from its caller's environment, which is acceptable while no hook relies on a command's answer. The clone's
  state folder must also be one the project at that main checkout names, so a ledger and a main checkout a session
  builds in its temporary folder or a state work folder link nothing; so must its git folder hold no `commondir` or
  `config.worktree` but the gate's placeholders. Any other reader, and a clone that fails a check, read every machine switch off.
- **Attempt checkpoint advisory.** The existing root handlers for PreToolUse, PostToolUse, UserPromptSubmit,
  SessionStart and PreCompact, and an already-refusing Stop, can append the attempt-time warning.
  No subagent, SessionEnd or SubagentStop registration is added.
  The wrapper loads `lib/project-checkpoint.mjs`, not the run gate or result/feedback ingestion. Checkpoint
  preparation and driver enforcement share the read-only policy and timing rules in `lib/project-run-policy.mjs`
  and pause accounting in `lib/project-pause.mjs`; hook import closures remain isolated from result ingestion.
  The original handler runs first, with its own start and guard budgets unchanged. Its stderr remains immediate;
  up to 256 KiB of stdout is held for composition. Explicit exits are deferred only in this wrapper, then replayed
  with their original code after capture is restored. Exceptions, overflow, malformed/conflicting output and
  successful Stop flush the original output without advisory reads or a marker.
  Preparation uses one monotonic cutoff, four seconds after the invocation's original start. Forge reads,
  implicit project Git reads and the clone-config parser each receive the remaining budget and SIGKILL; no
  optional system-config lookup runs in that scope. Unknown or exhausted timing omits the warning, even on a
  hook whose registration allows more time. Ordinary Git callers and guard budgets are unchanged.
  Forge timeout diagnostics preserve their structured timeout code and cause: a stopped read omits the advisory,
  rather than becoming the promptly reported outage that enforcement's existing settlement can handle.
  The synchronous finalizer starts no child, import, policy read, discovery, retry or lock wait. It rechecks local
  authenticated identity, pinned roots, running ledger/latest start and paused time against the policy settled
  for this invocation alone, then exclusively claims the marker and composes. Original decisions/fields remain;
  exit-two stderr keeps the original reason before the labeled advisory. There is no cross-hook policy cache.
  Before remote policy reads, a pure local preflight tests possible warning windows for every valid whole-hour
  limit, plus positive finite legacy/default fallback limits. It uses shared active/pause accounting and only the
  remaining invocation deadline as look-ahead. Early hooks and gaps between windows make no advisory forge calls;
  final eligibility still uses the current settled policy and exact remaining time. Possible windows are not authority.
  Within a possible window, a fresh readable not-yet-due result may suppress further preparation for at most
  30 seconds, or until its observed warning boundary if sooner. Only a protected attempt-scoped digest and two
  timestamps persist in `checkpoint-warning.refresh.json`, never policy or positive authority. Authentication,
  current start/run/ledger evidence and natural pause phases are rechecked under the same cutoff before a hit.
  Invalid, linked, oversized, future or stale metadata is a miss; outages, withdrawal, read/write failures and
  deadline exhaustion establish no suppression. Hits never extend expiry. Atomic writes use no lock or retry,
  so concurrent misses may both read the forge. Finalization remains local-only and never reads refresh metadata.
  Every actual warning obtains fresh policy. A changed remote limit may delay the advisory until the next capable
  hook after the interval, or remove its opportunity if the attempt expires first; enforcement is unchanged.
  An affirmative host-adapter capability is required before discovery or policy reads. OpenCode successful
  PreToolUse cannot claim a warning: a peer denial or failed tool can discard its context. Its existing SessionStart,
  completed PostToolUse and already-refusing PreToolUse/Stop paths remain eligible. Codex PreCompact never claims,
  for plain or structured output. Unknown hosts skip advisories. No routes, bridge behavior or receipts are added.
  Unfinished-file recovery uses only the next attempt's existing cache grant, with no sandbox access expansion:
  opaque payloads and an escaped data-only manifest, never the old checkout or classifier metadata.
  Recovery choices reuse the guarded `project resume` grammar: paired `--recovery-request` and
  `--recovery-action recover|start-over`, with optional `--recovery-exclusions-stdin` only for recover.
  Ordinary file input redirection supplies data, not commands. These flags never combine with `--custody`
  or its full-auto waiver. Native session/agent identity and attended eligibility remain required; request ids
  and snapshot digests are correlation/integrity evidence, not bearer authorization. The host-named driver
  continuation cannot answer. Existing optional/absent host-guard limitations are unchanged.
  Protected run state holds one canonical request, an authenticated answer reference and a consuming
  write-ahead start; remote-change invalidation persists. Incomplete ledger/unsupported recovery state refuses.
  The pending gate survives generic resumes and unrelated halts. Explicit recovery-time pattern snapshots
  are the sole new classifier source; no arbitrary configuration reads or child grants are added.
  A safely verified malformed/unsupported index on an absent unknown-history retry may create a version-2
  unavailable-offer request, only after successful cleanup and within the original recovery budget.
  Its command permits only `--recovery-action start-over`: recover and policy input refuse before input reads.
  This still requires independent attendance and exact single-use authority; the initial refusal starts nothing.
  Unsafe identity, policy, cleanup or exhausted-budget failures create no request. Repairing the index does not
  promote an unavailable request. An answered retry parked unreconciled permanently retires that opportunity,
  without consuming a start or passing its policy to unrelated work.
- **The write allowlist of a session no Human attends** (`lib/unattended-write.mjs`). A session its own unattended
  mark holds, read by the hook payload's session id, and every subagent of it, writes only the places below. A call that
  writes anything and names a target that climbs with `..` from a folder it names, as `<worktree>/a/out/../x`,
  `"$d/../x"`, or `~/a/../x`, by a file tool, a redirect, a writer, a glob, a removal, a mode change, or a link, is
  refused first, whatever the folder is: the system takes that `..` from where a link there leads, and the guard's
  readers fold it as text, which may name another file. The refusal allows one way on, only where the session may
  write: the same call with each path it names spelled as the plain path it really has, with no `..`, or, where a script
  only writes the quoted text as a file's content, that file through the host's file tool. A target that starts with
  `..` climbs from the call's own folder, which the host names as the system resolves it, and is placed as usual. In an
  interpreter's code, where a quote or an escape may end a path anywhere, any `/..` counts, `../../x` and `a/..draft`
  included, in text the code only puts in a file too, such as an import; the refusal quotes the run of characters around
  the first one. A target whose text shows no such `..` is refused too when a brace makes one (`a/{x,../y}`, `a/.{.,}/y`),
  or a glob part that starts with a dot may match it (`a/.?/y`, `a/.*/y`), as an older bash, macOS's own among them, lets
  it. As the last part such a glob passes for `rm`, as in `rm -rf a/.*`, and `.*` for `mv`, which leave that folder as it
  is. Braces that make more than 1,024 words are refused in a target that holds a dot. Accepted residual: `mv x a/.*`,
  whose glob is the place it moves to. It writes only:
  - its own worktree: the checkout of the folder its mark says the gate started it in, when that checkout shares its git
    folder with the main checkout the mark names: a linked worktree from any folder inside it, such as a package of a
    monorepo, and the main checkout only from its own top, so a removed worktree's folder left as a plain one inside the
    main checkout gives none; never the call's folder, so another worktree of the same repository
    is outside, unless it lies inside that checkout, as a task worktree under the main checkout's `.claude/worktrees/`
    does for a session started in the main checkout; each checkout nested so keeps its `.git` pointer and its host
    files refused, as below, and so does each folder strictly between the worktree's top and such a checkout, such as
    `.claude/` or `.claude/worktrees/`, since a host that reads the folders above a start folder loads its root host
    files into every session started below; the worktrees folder `git.worktrees.dir` names, `.worktrees` by default,
    keeps its root host files refused too, with no checkout in it yet; a checkout whose nested checkouts git cannot list
    is no worktree. A mark filed before
    the start folder was recorded, by an older gate, names the main checkout as its root wherever the session started,
    so that checkout never stands in: the start folder is the one the gate's start record in the continuation store
    names for the session, by the payload's full id or the short id the host printed (`lib/handoff-guard.mjs
    startedFolder`), read only from a store the handoff writer would keep, outside every checkout of the repository,
    and within the guards' time budget; with no such record, or records that name two folders, the session gets no worktree, so it
    writes none of the main checkout's task worktrees. A start record lasts a day. A project run's issue session whose
    mark names no start folder gets no worktree;
  - each task worktree `aidrian worktree new` made in the session, so an orchestrator that started in one worktree
    dispatches an editing subagent to another it made: the command records the worktree's real path for the session its
    caller's host names (verified on Claude Code, whose `CLAUDE_CODE_SESSION_ID` a subagent's shell shares with its main
    session; on Codex it is `CODEX_SESSION_ID`, the root session's id that a subagent's shell shares and the hook
    payload carries, read from Codex's source and not live), as
    `worktree-<session id>.<hash>.json` in the continuation store the hook opens for the session: the store of the
    project at its unattended mark's root, under that project's config, so neither a worktree whose own config moves
    `state.dir` nor another project of the same repository, as in a monorepo, changes where it goes; a session with no
    mark records in the store of the calling project at the main checkout. Such a session and every subagent never
    write that store by hand, as above, by a path, a glob, or a marker's name. The hook reads the records for the
    payload's session id (`lib/handoff-guard.mjs sessionWorktrees`), and checks each one on every call, one git call
    apiece, only for that session's records. A record grants a worktree only while git lists a checkout of the
    repository at exactly that path, as git prints it, never resolved, and git, asked at that path, reads it as a linked
    worktree of the mark's repository whose top is that path, as the start worktree is told. Both must hold, so none of
    these grants anything: a stale registration whose folder another checkout took, a folder restored at a path git
    moved the worktree away from, and a registration a link aliases to an old path. The path, and every part above it,
    must be no link, and lie in no state folder, no host folder of any
    of the repository's checkouts, such as `.claude/skills`, and no dot folder of the home folder outside the main
    checkout, since the worktrees folder is the config's. It keeps its nested checkouts, git folders, `.git` pointer, and
    host files refused from the same call on, as the start worktree does, the folders between it and a checkout nested
    in it and a host file that is a link included. A worktree
    made by plain `git worktree add`, by another session, or by a shell with no session id, is outside, and a project
    run's issue session gets none: it stays confined to its attempt. The session ledger's `links.jsonl` is display data
    that a call's output can forge, so no grant reads it. A record lasts 30 days. Accepted residuals: a recorded checkout
    git is slow to read spends the guards' time budget on every call, as the start worktree's read does; and a record is
    told by its path alone, so one forged by running the plugin's own code, which no guard sees, grants only another
    linked worktree of the same repository;
  - its issue's running attempt folders `work`, `drop`, and `cache`, under `<state>/runs/<run>/attempts/`, each only
    while it is a plain folder: one replaced by a link is refused, and so is the keep file `.keep-attempt` in `drop`
    and `cache`;
  - the state folders it writes by hand, each when it is no link, of every state folder of the project its mark names:
    `plans`, `tmp`, `handoffs` (the continuation store in it stays refused, as above), and `quorum`, where the product
    quorum runs under auto decisions; in `reviews`, only a review manifest, `pr-<n>.json` or a temporary copy of it,
    and a capture under `pr-<n>/captures/`; in `dispatch`, only a subagent's handoff file, a `.json` file directly
    in it; and in `audits`, a persona audit's report, sidecar, and screenshots, never as a grant into a checkout the
    folder holds or lies in. A confined host is granted `plans`, `reviews`, `tmp`, and `dispatch` for the programs it runs, such as the
    review commands, which write the records there. A project run's issue session, one whose mark names an issue, or
    whose mark cannot be read, is held tighter there: it writes no `handoffs`, since it asks for no handoff and a brief
    there could become a driver's prior ([handoff.md](handoff.md#the-skills)), and no `quorum`, whose hard calls it
    parks for the Human (`aidrian quorum route` routes them to `human`); in `plans` and `tmp`, only an entry named for
    its own issue, the key itself or the key followed by `-` or `.` in any case, such as `plans/eng-1-implementation.md`
    or `tmp/eng-1/`, and in `tmp` also the body files the pr-write skill and the pull request body hook name for its own
    branch, such as `tmp/pr-body-feat-eng-1-export.md`; and in `dispatch`, only a handoff file named for its own branch, each `/` a `-`, such as
    `feat-eng-1-export-S1-explorer.json`. Its issue and branch are the run snapshot's, read while the ledger names its
    issue running (`lib/project-run-guard.mjs ownIssue`); with none, it writes none of them. When another issue of the
    run has a branch, planned or attempted, spelled the same once each `/` is a `-` (as `feat/eng-1-export` and
    `feat-eng-1/export`), or spelled the same and then `-` more, a body or handoff file named for the branch is neither
    issue's: the refusal names a key-named body file, such as `tmp/eng-1-pr-body.md`, which `--body-file` takes;
  - the temporary folder, this process's `TMPDIR` and `/tmp`, but for a host file some host loads from any depth
    (`nestedProtected`, the union of every host's), at any depth there, such as a `.claude` folder's skills or settings,
    a `SKILL.md`, an `.opencode` or `.agents` folder, or an `opencode.json`, and for an instruction file a host loads
    from every folder above a session (`instructionNames`, the union of every host's): `CLAUDE.md`, `CLAUDE.local.md`,
    `.claude/CLAUDE.md`, `AGENTS.md`, and `AGENTS.override.md`, in any case, by its name or by a link's, since a review's
    exec reviewer starts in a base checkout under `TMPDIR`: a host that reads the folders above its
    start folder, as OpenCode does, loads it into every session started below that folder, so it is refused by the
    write tool and the shell, as "a host file a session started below that temporary folder loads", a copy, move, or
    link by the path it names and by the name it makes inside a destination folder, never by what a copied or moved
    folder holds; a glob there is not judged for one ([OpenCode residuals](providers/opencode.md#rules-for-the-other-hosts-sessions)).
    Also but for a state folder inside it, as one under `/tmp`
    is, where only the state places above pass, and for any checkout of the repository inside it, which keeps the rules
    above: a checkout that is not the session's worktree stays outside, and the worktree's host files and `.git` entries
    stay refused; with checkouts git cannot list, or a main checkout git cannot read though a `.git` lies at or above it,
    as the system resolves its folder, the temporary folder passes nothing and no checkout is granted;
  - `/dev/null`, `/dev/stdout`, `/dev/stderr`, `/dev/tty`, and `/dev/fd/<n>`, by the path a command spells.

  Everything else is refused, and these always, inside a place or not, checked first: every git folder, whole (the
  shared one, the worktree's own, and the attempt's; only git writes there, and git running is no write this guard
  sees), and a worktree's or the attempt clone's `.git` pointer, with every `.git` entry at any depth of the session's
  worktree, its attempt folders, and the state folders it writes, such as the pointer of a worktree nested in it: by
  the real path's parts and by the path as written, so a `.git` that is a link counts, by a glob part that may name
  `.git` (`.g*`), and, for a session its own mark holds, by a `.git` named in a folder no path gives; the pointer of each
  checkout of the repository nested in the worktree is refused too when a write, a delete, a move, or a glob reaches a
  folder that holds it, the worktree itself included, as `rm -rf .claude/worktrees` does; so is a write, a delete, or a
  move of any folder that holds a checkout git lists for the repository, wherever it lies, as `rm -rf /tmp/work` over a
  sibling worktree in it; a glob is judged from its folder as written. A removal, move, or glob that reaches the `.git` of a standalone repository nested in a place, which
  no git listing names, without naming `.git` itself, such as `rm -rf vendor`, is not refused; `~/.gitconfig`, the `git` folder of `$XDG_CONFIG_HOME`
  and of `~/.config`, and the global and system git config files git itself names (`git var GIT_CONFIG_GLOBAL` and
  `GIT_CONFIG_SYSTEM`, such as a package manager's `etc/gitconfig`, asked only for a write that would otherwise pass).
  A successful lookup stands even when it names no file. Only when `git var` lacks that lookup (exit 129 with empty
  stdout and no process error or timeout) does the guard use the absolute path set in the corresponding environment
  variable. `GIT_CONFIG_NOSYSTEM` disables this fallback for the system file unless unset, empty, `0`, `false`, `no`
  or `off` (case-insensitive). The guard also refuses
  the shell startup files in the home folder and in `ZDOTDIR`; the user's macOS launch agents, `~/Library/LaunchAgents`;
  the host's session transcripts under the account's home folder, as an adapter's `transcriptFolders` names them
  (Claude Code's `~/.claude/projects`), whatever the session's places, since one is the proof that a Human typed into a
  session ([The background route](handoff.md#the-background-route));
  every host's credential store, as each adapter's `credentialStores` names it ([Adding a host](providers/adding-a-host.md)):
  Codex's `auth.json` in `CODEX_HOME` and in `~/.codex`, and OpenCode's `opencode` folder of `XDG_DATA_HOME`,
  `XDG_STATE_HOME`, `XDG_CONFIG_HOME` and their defaults under the home folder, and `OPENCODE_CONFIG_DIR`. Whatever the
  session's places, since the next session of that host reads what lies there as its own login, provider key or service
  password; Claude Code declares none of its own, so its `~/.claude` login is held by the home dot rule alone. A
  `.json` or `.jsonc` name is a file, met through a hard link to it as well; any other is a folder, refused with all it
  holds, and so is a glob that may reach one. A removal or move that the shared lexer reads as taking a folder which
  holds a store along is refused too, the session's own worktree included, since a store the next session reads is as
  lost deleted as rewritten; a command whose sweep that lexer does not read as naming the folder, such as `git clean
  -xdf`, is not refused here, as it is not for the other entries refused wherever they lie. That refusal says the folder
  *holds* a store and names the store, rather than calling the folder one. The rule matters where a host's own variables
  put a store inside a place: `CODEX_HOME` or `OPENCODE_CONFIG_DIR` set to a folder of the checkout a session works in,
  or an XDG folder under the temporary folder, which every other rule lets a write through. A store named through the
  variable that places it, as `"$CODEX_HOME/auth.json"`, is refused as its literal path is: the guard writes out every
  variable of the environment whose value is an absolute path that a store is at or inside, except one at or above the
  account's home folder (`storeVariables` in `lib/unattended-write.mjs`), so no host's variable is listed in shared code.
  A use that writer cannot write out, such as `${VAR%/*}` or one in a command that may set `VAR`, is judged by its names
  alone and is not refused here. Where the home dot entry rule below would refuse the same path anyway — one under a dot
  entry of the account's home folder that no place holds and that is no folder a host gave the session as its own
  scratch folder — the store refusal speaks in that rule's words, whose message names how to read a file there, as a
  session reading its own saved output beside a store needs. It never steps aside for it: that rule runs only after the
  places are asked, so a store in a checkout under a dot entry of the home folder, as a dotfiles repository's worktree
  is, would otherwise be left to the place that holds it and pass. Wherever the store's own words are used they carry the
  same read and scratch routes;
  the review and attest records in `reviews`, by a write or a delete; any other path in `dispatch`, and the dispatch log
  and the judged store beside it, `<state>/dispatch-log.jsonl` and `<state>/judged`; the persona audits' triage record, `<state>/audits/triage.json`, its lock,
  and a temporary copy of either, by a write, a delete, a removal of a folder above them, or a hard link to the record,
  in every layout, a state folder inside the session's own checkout or a limited mark's included, and for a project
  run's issue session the whole `audits` folder; the host files every host's adapter protects (`protectedPaths`), in the
  session's own worktree, each checkout of the repository nested in it, each folder strictly between the two, and its
  attempt's clone: `.claude/settings.json`, `.claude/settings.local.json`,
  `.claude/skills`, `.claude/agents`, `.claude/commands`, `.claude/hooks`, `.claude/workflows`,
  `.claude/scheduled_tasks.json`, and `.mcp.json`, and OpenCode's `.opencode` folder, `opencode.json`, and
  `opencode.jsonc`, and the `.agents` folder, which OpenCode's adapter holds whole and where Codex keeps its plugin
  marketplace ([OpenCode](providers/opencode.md#rules-for-the-other-hosts-sessions)), which a later session there
  loads, to a Claude Code or Codex session alike; at any depth of the attempt's clone, and of the temporary folder, the
  host files a host loads from a nested folder (`nestedProtected`): a `.claude` folder itself, the `skills`, `agents`,
  `commands`, `hooks`, `workflows`, `scheduled_tasks.json`, and `settings*.json` of any `.claude` folder, any
  `SKILL.md`, any `.opencode` or `.agents` folder and all it holds, and any `opencode.json` or `opencode.jsonc`, by the
  write tool, the shell, a link's target,
  or a glob that may reach one, such as a part that may name `.claude` or `.opencode`, or a last part that may name
  `SKILL.md` (`*.md`) or an OpenCode config file; judged
  by the real path's parts, by the path as written past each leading part that resolves into the clone, so a write
  through a `.claude` link counts as one to that host file, and by the parts past each link git's index lists whose own
  path is such a host file, so a write to the folder `pkg/.claude -> ../shared` leads to counts as one under
  `pkg/.claude` (git lists only the index entries named `.claude`, below one, or `SKILL.md`, and those of each host's `nestedGlobs`, such as `**/.opencode/**`, and a clone whose links git cannot list then refuses); for a project run's issue session, the forge's workflow folders of its worktree and its attempt's clone, which the forge adapter names (`forgeWorkflowFolders`: `.github/workflows` and `.github/actions` on GitHub), since the forge runs their files with the repository's secrets on a push of any branch, before any review, so an issue that needs such a change is parked for the Human; and any other dot file or folder of the home folder, such as a host's user-level
  settings and instruction files, unless it lies in the session's own worktree, a state folder above, or its attempt
  folders. A repository under a dot folder, such as `~/.dotfiles`, still writes itself when it is the session's worktree.
  The refusal of such a dot entry names where scratch files go instead, by their paths: the temporary folders, then
  each state folder's `tmp/`, since an agent told only that the Human alone may write there tried the same write three
  times in a run.
  A host's job folder is such an entry, but for the scratch folder the host gave this very session, which
  its adapter tells from the host's own records (`sessionScratch`): on Claude Code `~/.claude/jobs/<id>/tmp/`
  ([the job scratch folder](providers/claude-code.md#the-job-scratch-folder)); OpenCode and Codex declare none.
  It passes as the temporary folder does, by the shell and the file tools, host and instruction files refused, and a
  refused write elsewhere in the jobs folder names it first. The job's records beside it, every other session's job
  folder, a scratch folder that is a link or lies past one, and a file in it with another hard link stay refused, and a
  pending or unreadable hold passes none of it. Accepted residual: a glob there is not judged for a hard link.
  A command that names that folder by the host's own variable, as `$CLAUDE_JOB_DIR/state.json` does, is read with each
  plain `$NAME` or `${NAME}` written out as the folder the adapter gives for the payload's session id, never the
  environment's value. A command that may set the variable, by any use of its bare name, is not written out. One that still names it, as
  `${CLAUDE_JOB_DIR%/*}` does, is refused when it writes a target only running it places, by a variable or after a `cd`
  no path names; the refusal says to write to a literal path. In a shell the lexer cannot read, any write in a command
  that names it is refused. A home path with a space or a quote is never written out, so such a write is refused there.
  Accepted residual: the variable, and the home folder of a folder change, are written out inside single quotes too, since an inner shell
  expands them there, so a file whose own name holds `$CLAUDE_JOB_DIR` is judged as one in the job folder.
  Accepted residuals: in the scratch folder, as in the temporary folder, three kinds of write are judged only by what the text shows,
  so each can reach the records beside it: a target built at run time from plain words or a command, as `d=<scratch>; echo x > "${d%/*}/state.json"`,
  interpreter code that computes its path, and a relative link moved into the folder from elsewhere.
  A write through a hard link to a refused file counts as one to it, and a link a command makes (`ln`, `ln -s`,
  `cp -s`, `cp -l`) is judged by the path it points at: it is refused when that path is refused or outside the places.
  A refused entry, host file, instruction file, or `.git` part is compared by its fold (`foldPath` in `lib/fs.mjs`), case and Unicode form folded.
  A disk that folds full Unicode case, as macOS's does, reads `.github/workflowſ`, `.github/workﬂows`, or `.claude/ſkills` as the refused entry.
  So each is refused on every platform, while the places that pass still compare in lower case on macOS and Windows and as spelled elsewhere.
  A glob part counts as written or by its fold, so a fold never narrows a class such as `[!ß]`.
  Accepted residual: a glob part that holds `{` or `}` is compared as before this fold, unfolded, at the same cost.
  So `.{claude,x}*/ſkills` is not refused, as `.{claude,x}*/skills` is not, while `src/[{]*.js` and `src/{a,b}.js` pass.
  Accepted residual: git's case-insensitive pathspec folds no long s, so the index-link rule misses a tracked link such as `pkg/.agentſ`.
  A link below a `.claude` folder is still listed, through `**/.claude/**`; the miss is a folded name that a pathspec itself spells.
  Accepted residuals of the host-file rules
  ([OpenCode residuals](providers/opencode.md#rules-for-the-other-hosts-sessions)): a copy, move, sync, archive
  extraction, or clone of a folder whose contents hold a host file, or one that names its sources by a glob, is judged
  by its destination alone, with the reach of a program's own write. A move into a folder the same command line makes
  first, by a name with no closing slash, is judged as a rename, since the folder is read from the disk when the call is
  checked. A target built at run time, such as `d=$TMPDIR/a; echo x > $d/.opencode/plugins/x.js`, is judged by its
  names, and host-file names are not among them, so it passes, with the reach of a program's own write. A write to a
  path that an existing link in a temporary folder makes a host file passes, since the temporary rule reads the path's
  own parts and no links. The configured worktrees folder is read from `config.json` on each call, and a session in the
  main checkout may edit that file, so renaming `git.worktrees.dir`, writing a host file in the old folder, and renaming
  it back is not refused: three deliberate steps, and the tracked edit shows until it is reverted.
  - A folder change to the home folder (`cd`, `pushd`, a `-C`, or `--chdir`, to `~`, `$HOME`, or `${HOME}` with or without a
    path below it, and a `cd` with no word) is followed there, by the hook's own `HOME`, so `cd ~/.ssh && echo x > config`
    is refused and `cd ~/code/wt && echo x > a` passes in the session's worktree. A `..` from such a folder is placed when
    no link lies on its path, and refused as a climbing path otherwise. Only this guard reads it so. A command that sets
    `HOME`, a home path with a space or a quote, and any other folder built at run time, as `cd "$d"`, are not followed:
    a relative target after them is judged by its names.
  - A target built from a variable is read with `$HOME`, `${HOME}`, `$XDG_CONFIG_HOME`, `$ZDOTDIR`, and `$TMPDIR`
    expanded from the hook's environment, unless the command sets that variable itself. One that still holds `$` or a
    backtick is judged by its names (a startup file, a git config, a dot entry of the home folder), by a git folder it
    asks git for, as `"$(git rev-parse --git-common-dir)/hooks/x"` does, and by its literal path before the first `$`,
    which must not meet a refused entry or lie outside the places. A bare `"$f"`, `"$out"`, or `"$dir"` has no such
    path and passes on its names. For a session its own mark holds, such a target first has the whole command judged
    once: a literal path anywhere in it that meets a refused entry, a startup file or a git config by its name, a dot
    entry of the home folder, a git folder git names, or a `.git` word refuses it as a write to a path built at run
    time, and the refusal says to write to a literal path instead, naming the scratch folders as above. So `d=~/.ssh; echo x > "$d/k"` and
    `p=.git/hooks; cp x "$p/pre-commit"` refuse, and a loop over plain words or a target from `mktemp` passes.
  - `mkdir` of the `reviews` or `dispatch` folder itself, with no `-m` or `--mode` and no other write of it in the call,
    passes: the review commands and a subagent's handoff write there, and the folder may not be there yet. A folder
    below it, a mode, and `rm`, `rmdir`, or `mv` of it refuse, as does any write of it by a file tool. `rmdir` is read
    as a write of each folder it names.
  - A program that writes its own config is refused: a `git config` write (anything but a read, a list, or a key alone)
    to the user's, the system's, the shared, or the worktree's config, or with `--file` to a file outside the places;
    a key that makes git run a program at any scope, and `git config --edit`; the folders `git worktree add`,
    `git clone`, and `git init` make, and the file or folder a git call writes its output to (`--output=<file>` or
    `--output <file>` on any subcommand, as `git log`, `show`, or `diff`, and `-o` or `--output-directory` of
    `git format-patch`, and `-o` of `git archive`, alone, attached, or last in a cluster), and the file
    `git bundle create` writes, when outside the places, or when built at run time; a relative name lies in the folder
    every leading `-C` moves to, the last one included; the plan `aidrian plan set` and `record` edit
    ([Marking a plan](project-folder.md#marking-a-plan)), the word right after the action, read as the path it is written as,
    whatever `--project` or environment the call names, when outside the places; a call that may be one of the two, when its
    subcommand, its action, and its file are not each one word written out, so when one is missing, an option, built at run
    time, or a glob, or holds a brace, a parenthesis, or a leading `~` or `=`, quoted or not, each in a call that names
    aidrian, or aidrian's script for node to run, in plain words: what a program or script built at run time runs is not
    read; the forge CLI's, which its adapter declares
    (`gh auth setup-git`, `login`, `logout`, `switch`, and `refresh`, `gh config set`, and `gh extension install` on
    GitHub); each host's own config subcommands, which its adapter declares (`configCommands`: `claude mcp add`,
    `claude config set`, `claude plugin install`, and `claude plugin marketplace add` for Claude Code, `codex mcp add`,
    `codex login`, and `codex logout` for Codex, and their removals, and for OpenCode those its
    [page](providers/opencode.md#rules-for-the-other-hosts-sessions) lists, such as `opencode plugin add`,
    `opencode auth`, and `opencode service set`); `npm`, `pnpm`, and `yarn config set`, `npm set`,
    `npm login`, `npm adduser`, `crontab` but `-l`, `launchctl` but its reads, and `defaults write`, `delete`, `import`,
    and `rename`; and every command that publishes, withdraws, or changes a package or its owners on a registry:
    `npm`, `pnpm`, `yarn`, and `bun` `publish`, `unpublish`, `dist-tag`, `deprecate`, `owner`, `access`, and `token`,
    `yarn npm publish`, `tag`, and `login`, `lerna publish`, `changeset publish`, `gem push`, `yank`, `owner`, and
    `signin`, `rake release` and `bundle exec rake release`, `cargo publish`, `yank`, `owner`, and `login`, also after
    `+<toolchain>`, `twine upload`, `uv publish`, and `poetry publish`, past options in any order and yarn's
    `workspace <name>`, with the read forms `owner ls`, `dist-tag ls`, and `access list` and `get` passing
    ([Dependency installs](providers/claude-code.md#dependency-installs)). A subcommand is found past the program's global options that take a value, as in
    `codex --profile p login` or `gh -R o/r config set`, and through a package runner: `npx`, `pnpm dlx`, `bunx`,
    `yarn dlx`, `npm exec`, `npm x`, and `pnpm exec`, by a host's own package name too (an adapter's `packages`), so
    `npx opencode-ai plugin add x` reads as `opencode plugin add x`. The first word after the runner's own word that
    names a host's program or package is the program, wherever the runner's options stand, so `npm --cache /d exec
    codex login` counts. The program the runner plainly runs, the first word past its own word and options, is checked
    as well, so `npx npm publish codex` counts as `npm publish`. A call that names no host is read through only when the
    runner's word is its first word that is no option, as `npm exec -- lerna publish`, so `npm -w web exec lerna publish`
    reads as npm and passes. Its false
    refusals: a runner call that names a host's program as a later argument of another program, such as
    `npx prettier codex login`, and a runner option's value whose last path part is a host's program, when the words
    after it spell one of that program's guarded subcommands.
  - A review manifest takes the name of the review gate's old attest record, `pr-<n>.json`, so a write that may give it
    a top-level `reviewer` key is refused. A file tool writes `pr-<n>.json` only whole, by a Write or by a patch that
    adds it, and that text is judged as the review gate reads it: JSON with that key, escapes read as JSON reads them,
    or, when it does not parse, the key or a quoted key with an escape in it. An Edit or notebook edit of it, or a patch
    that updates or deletes it or moves a file onto it, is refused, and the reason names the route the pr-review skill's
    manifest reference gives: write the whole file to a temporary copy in the same folder, then rename it. A write is
    judged by the name it gives and by its real path, a shell command that makes a link to a file in a
    reviews folder is refused, and so is interpreter code that names the manifest. A shell write of a temporary copy is
    refused when its command names a `reviewer`, and any shell write to `pr-<n>.json` itself but a delete, or a rename
    or copy of a file on disk with no such key that the same call does not write. Interpreter code is judged as the
    interpreter row below says.
    Its cost: an agent that edits the manifest in place is refused, and writes it whole instead.

  The two ways a session writes are read differently, so a refused path is refused through both:

  | What the guard reads | Bash | The file tools (Edit, Write, NotebookEdit, apply_patch) |
  | --- | --- | --- |
  | Literal targets of redirections and writing programs | placed by path | placed by the path the tool names |
  | A target built from a variable or a substitution | expanded where it can be, else judged by its names and the whole command | none: a file tool names a literal path |
  | Code an interpreter runs, such as `python3 -c` | judged by the paths and names in its code, input, and words; a refusal for a path there that the guard places among the refused entries says so and names the file tool, for text that only goes in a file, while a refused name, such as `.gitconfig`, gets the plain refusal; code that only reads, slices with whole-number bounds among it, passes, by the [interpreter rule](#agent-gates) of the agent gates; a refusal for a path in a host's transcript folder names only how to read it, the host's file read tool with an offset and a limit, or `cat`, and one for another dot entry of the home folder, where OpenCode and Codex keep theirs, names both routes | none: the text a file tool writes names no target |
  | Links a command makes, and a program's own config | judged by what they point at or change | none |
  | Text written into a review manifest | `pr-<n>.json` itself only by a delete, or a rename or copy of a file on disk with no top-level `reviewer` key that the same call does not write; a temporary copy by a command that names no `reviewer`; interpreter code that names the manifest is refused | `pr-<n>.json` only whole, by a Write or a patch's Add, judged as the review gate reads it; an edit in place is refused |
  | Where the host's sandbox stands | outside the guard: a confined session's Bash also runs in the host's sandbox | the file tools run outside the sandbox, held by this hook alone |

  A session a pending mark holds, while a gate starts a session, or whose mark cannot be read, may be one a Human opened
  in another repository, unless the run's ledger proves it the attempt being started ([Agent gates](#agent-gates)): it
  keeps only the entries refused wherever they lie (the shared git config and hooks of the
  mark's main checkout and of the call's folder, the user's and the system's git config, the startup files, the home
  folder's dot entries outside the project's state folders, and the programs' config writes above), with no refusal for
  a write outside the places, and a variable it cannot expand is judged only by those names, never by the whole
  command. Its refusal says a project start is in progress. When its own mark names a main checkout with no project the
  hook can read, every write is refused. An attended session and its subagents are never held. The block is [recorded](#recorded-blocks) as
  `config-guard`.

  The guard reads what the shared lexer reads, and like the other guards it is for agents that cooperate. It does not
  see a write by `xargs`, `eval` of a built string, `tar -C`, `curl -o`, or another program's own output option; by a
  program or script the session wrote, or one of the project's own scripts; or by an MCP tool that writes files. An
  unsandboxed Claude Code issue session can still write anywhere through a program it runs. A ledger a session forges in
  the `quorum` folder, which it may write, could shape a later quorum run on the same plan. The sandbox grants a
  confined session the whole `plans`, `reviews`, `tmp`, and `dispatch` folders, which every session of the project
  shares, so a program or script it runs can still write another session's plan, scratch files, handoff, or review
  manifest there; the hook holds only what it writes by hand, and the review gate trusts no manifest, only the records
  the review commands write. A review manifest or capture is named for a pull request, whose number the hook cannot tie
  to the session, so any session may still write any manifest by hand, as before.

- **What a project run's issue session asks of the forge** (`lib/issue-forge-guard.mjs`, asked through the write
  allowlist above, for the same sessions and their subagents). The session keeps the forge token in its sandbox, so
  the hook holds what it runs with it:
  - `git push` only as `git push origin HEAD:refs/heads/<branch>`, `<branch>` the one its issue's latest start names
    (the snapshot's, or a fresh one a later attempt cut), in a call of its own, from its own worktree or attempt clone, with `+`, `--force`, or `--force-with-lease` (bare, or naming that
    branch) and the switches `-u`, `-q`, `-v`, `-n`, `--set-upstream`, `--quiet`, `--verbose`, `--progress`,
    `--porcelain`, `--dry-run`, and `--force-if-includes`. Refused: a tag, `--tags`, `--follow-tags`, `--mirror`,
    `--all`, `--delete`, `-d`, a `:ref` delete, any other ref or a second refspec, a URL or another remote, `--repo`,
    `-o`, `--no-verify`, any other option, a word built at run time, a git `-c`, `--git-dir`, or `--work-tree`, a
    variable that moves git's repository or config (`GIT_DIR`, `GIT_CONFIG_*`, `HOME`, `XDG_CONFIG_HOME`) on the line,
    any variable set or removed for the push itself (`VAR=value`, `env VAR=value`, `env -u`), as `GIT_SSH_COMMAND`,
    which runs a program, or `GIT_TRACE`, which writes a file, a push from any other folder, and every push while no running start of its issue names a branch. In a call of its
    own: beside the push only `cd`, git's reads `status`, `log`, `diff`, `show`, `rev-parse`, with only the options
    that read (`--oneline`, `-<n>`, `-n <n>`, `--format=`, `--stat`, `--name-only`, `--cached`, and the like, never
    `--output`, `-o`, `--ext-diff`, `--textconv`, `--exec`, `-c`, or one the hook does not list, which write a file,
    such as a branch's ref in the clone's git folder, or run a program), and
    `branch --show-current`, and the filters `echo`, `printf`, `true`, `head`, `tail`, `wc`, `cat`, and `grep` may run,
    none with a variable set or removed for it, as `GIT_EXTERNAL_DIFF=x git diff`, which runs a program, so `git apply --cached p && git commit -m x && git push ...`, a merge, a reset, or a fetch on the push's line,
    which would change its commits after the hook read them, is refused with "push in a call of its own". Then git
    holds the checkout: the folder's `git rev-parse --git-common-dir` is its worktree's or attempt clone's own, not a
    repository cloned inside it; origin pushes to one URL (`git remote get-url --push --all origin`), the one the start row's
    `pushUrl` pinned, read from the clone before its session started (a start that recorded none pushes nothing),
    so a second `remote.origin.pushurl` refuses the push; when that start row names an `overlay`, the branch head whose
    clone took the base branch's copies of the host files it changed, its commits change no host config or instruction
    file (`GUARDED_PATHS`), nor a policy file the row's `policyFiles` names, the pinned base tip's, nor what the start hook
    loads, as the row's `startLoaded` names it (`startLoadProblem`), from that head
    (`git diff --name-only --no-renames --no-relative -z <overlay> HEAD`), or it is
    refused with "it pushes commits that change <count> host config or instruction files, and this attempt runs on the
    base branch's copies of them, so it may change none but as git merges the base into the branch", and a diff git cannot give refuses it too.
    One exception is a merge of the base: each such file in HEAD equals git's clean merge of `<overlay>`
    and HEAD's merge base with origin's default branch (`git -c merge.renames=false merge-tree --write-tree`).
    Rename detection is off there, as in the catch-up route's `merge-tree` read and `git merge` (`merge_base` in `lib/project-stops.mjs`).
    With it on, a base that renames a host file the branch changed would put the branch's lines at the new path, which no base copy covers.
    Off, that file conflicts as modified and deleted, so the route merges nothing and the guard refuses a merge made with it on.
    The cost: any file the base renames and the branch changed conflicts too, and the session resolves it by hand, or stops on a host file.
    The config form runs on every git with `merge-tree --write-tree`, while `-X no-renames` fails there before git 2.43.
    git's ort merge honours the setting only from git 2.50 on, so an older git still detects renames there, and the case passes as before.
    Once HEAD holds a newer base, every such file is compared, one HEAD keeps as `<overlay>` holds it too.
    A file that conflicts in a merge of a newer base is refused whatever bytes HEAD keeps, even the recorded head's own.
    So is one HEAD holds otherwise; the refusal names the file as one clean, bounded line.
    Every path its commits change from origin's default branch, and every uncommitted one, is held to the one spelling
    rule (`spellingRule`): another spelling of a workflow folder, or of the row's policy files or what the start hook
    loads, which a start row with an `overlay` keeps, or a guarded path by its fold alone, refuses the push. A folder git
    lists whole, as an embedded repository, is judged without its trailing slash, and a read whose output outgrows its
    8 MiB buffer refuses, as does a list it cannot judge within its time budget, which each walk over the push's paths, its
    committed and uncommitted lists and the base copies' checks, asks every 1,000 paths or 256 KiB of path text, and once
    more before a pass. The uncommitted entries are parsed and judged, spelling and workflow together, in that one walk.
    The other exception is an exact path of the row's `indexFiles`, the knowledge index files the attempt may edit in
    git's index ([Project run](config.md#project-run)). One that differs from `<overlay>`, and from git's clean merge of a
    newer base, must be a plain file (`git ls-tree -z HEAD`, `100644 blob`) that is not the base's blob the row names. A
    deletion, a link, another mode, or the base copy committed over the branch's version is refused, naming the file and
    the recipe, and so is one that conflicts in a merge of a newer base. No `always` doc is such a path.
    Origin's remote-tracking ref is the session's own copy; the pull request's review of host files stands behind it. Its
    commits change no file of the forge's workflow folders (`forgeWorkflowFolders`), nor a folder that holds them, as a
    `.github` made a link, from their merge base with origin's default branch (`refs/remotes/origin/HEAD`, else
    `origin/main`), however the file got there, as by `git apply --cached`, `patch`, `tar -x`, `unzip`, or `git am`,
    which the write rule above does not see, read with `--no-relative`, so a clone's `diff.relative` hides no path
    outside the subfolder a push runs in; and `git status --porcelain`, which names paths from the root whatever
    `status.relativePaths` says, names no staged, unstaged, or untracked change in those folders. Both reads take git's NUL-ended output (`-z`), so a file name git would quote, with a space or a
    non-ASCII letter, counts as it is. A merge of the default branch brings none of its own changes into that diff; a git that cannot
    answer within the hook's budget refuses the push, and one that names no base advises `git fetch origin`, which sets
    origin/HEAD again from git 2.48 on, or `git remote set-head origin --auto` with an older git. `git send-pack`, `git http-push`, and every git subcommand outside
    the list of git's own commands an issue session runs, such as an alias or `git subtree`, are refused; of `git lfs`,
    only `ls-files`, `status`, `env`, `version`, `fetch`, `pull`, `checkout`, `track`, `untrack`, `logs`, and `pointer`
    pass. `git submodule`, `rebase`, `bisect`, `difftool`, and `mergetool` are refused when the command they run names
    git, the forge CLI, or a push.
  - git or the forge CLI run through `xargs`, `xcrun`, or `find -exec`, `-execdir`, `-ok`, or `-okdir`, which the shared
    lexer does not unwrap, or a shell or a word built at run time they run whose words name git, the forge, or a push.
  - The forge CLI's subcommands its adapter declares (`forgeRefCommands`: on GitHub, `gh release create`, `delete`,
    `edit`, `upload`, and `delete-asset`, `gh workflow run`, `enable`, and `disable`, `gh run rerun`, `cancel`, and
    `delete`, `gh secret` and `gh variable` `set` and `delete`, `gh repo edit`, `delete`, `rename`, `archive`,
    `unarchive`, `sync`, and `deploy-key add` and `delete`, `gh cache delete`, `gh ssh-key` and `gpg-key` `add` and
    `delete`, and `gh repo create` and `fork` and `gh gist create`, where the token could copy the work and push
    anything), and a subcommand word built at run time. The read forms, such as `gh release list`, pass.
  - A raw API call the adapter reads as a write the session never makes (`forgeApiWrite`): on GitHub, `gh api` with a
    writing method, or a field (`-f`, `-F`, `--input`) and no `-X`, which makes it a POST, to any REST route but its
    pull requests' and issues' own (comments, reviews, replies, labels, reactions, requested reviewers, and
    `update-branch`; never `pulls/<n>/merge`), so git refs, tags, releases, dispatches, contents, statuses, Actions'
    secrets and variables, rulesets, and the repository's settings are refused; a GraphQL mutation other than those on
    review threads, comments, reviews, reactions, labels, requested reviewers, and draft state; and a GraphQL document
    read from a file or the input, or built at run time.
  - A shell the lexer cannot read, or a command word built at run time, whose text names a push, a release, a workflow,
    or the API.
  - A pull request opened as no draft, since one opened ready skips the [ready hold](#ready-hold).
    A create from the shell passes in one form alone: every word of the gh command written out, none the shell fills in,
    opening with exactly `gh pr create` or `gh pr new`, and its last draft setting on, as the pull request body rule reads
    its options with their values: `--draft`, `--draft=true`, or `-d`, so `--attach --draft` and `--draft --draft=false` are off.
    So a create with a shell-filled value, such as `--title "$T"`, or with an option before `create`, is refused even as a draft.
    A write to `repos/<owner>/<name>/pulls` (`forgeApiOpensPull`) is refused too.
    The GitHub MCP server's `create_pull_request` without `draft: true` is refused, under a plugin's name and as Codex's connector too.
    A shell the lexer cannot read, such as PowerShell, whose text runs `gh pr create`, `gh pr new`, or a `gh api` write to
    a `/pulls` path is refused with a draft word or without, since the hook cannot tie that word to the create.
    The refusal names the fix: `gh pr create --draft ...` from the Bash tool with every value written out and
    `--body-file <literal path>`, or the MCP call with `draft: true`.

  An attended session, a run's driver, and a session a pending mark holds are not held by it. Its residual: a script or
  program the session runs, or `curl` with the token, can still push or call the forge, a command an earlier call left
  running in the background can still commit between the hook's read and the push, and git in the session's own
  checkout can move its copy of origin's default branch, the base the workflow diff starts from; the forge itself holds
  that, so `aidrian project preflight` blocks, and every start halts, read with the token the session gets, a run whose
  default branch asks the signed-in user, admin or not, for no pull request, or whose tags no rule that user cannot
  bypass stops being created or moved, or whose user administers the repository, which no rule holds, unless the team sets
  `projectRun.forgeProtectionAccepted`, which removes that backstop, so a script the session runs can push to the
  default branch or a tag; and one whose workflows see CI secrets, whatever that token's `workflow` scope, unless the
  team sets `projectRun.workflowSecretsAccepted`, which accepts all current and future workflow secret exposure for
  project runs, so a team sets it only when that is acceptable ([review.md](review.md)).
  A refusal of this rule, the write allowlist above, the remote rule, the `aidrian project` command rule,
  or the guards' word, target, and time limits names the session as the issue session of a project run,
  with the run and the issue (`blocked for the issue session of a project run (launch, ENG-1)`), and a subagent as one
  of that session, never as the main session, and the remote rule says the session works an issue of a project run,
  not that the background handoff route started it. When the guards run out of their time budget, an issue
  session's refusal says it works an issue of a project run. The block is [recorded](#recorded-blocks) as
  `config-guard`.

- A subagent, and a main session the background route started, may not write in the session folders,
  `<state>/sessions/`, read as the continuation store is: a target in them, a folder that holds them and no checkout,
  a glob that may reach them by its path or through a link on disk, and a change of mode or owner of them or of a
  folder that holds them. The folders are those of the call's project; those of the state folders the session started
  with, which the main session's `SessionStart` hook records in `<state root>/session-origins/<session id>.json`
  (`lib/session-origins.mjs`), whether or not the hooks have written there yet. It records a state folder only when the
  session folder writer would keep folders there by its own repository's checkouts, writes the record as the
  unattended marks are written (a folder the user's alone, 0700, and a random temporary file created only where nothing
  is, then a rename), reads and writes it as one step under its reservations (`exclusive` in `lib/session-folder.mjs`),
  and writes it again on a resume, so a resumed session's record is never pruned as stale; the guard reads it once a
  call as the store reads its own files: no-follow, non-blocking, a regular file the user owns, mode 0600, within
  16 KB, so a link, a named pipe, or a record others may read gives none. Also those of every project's default state
  folder under the state root (`<root>/projects/<id>/sessions`) that are there, listed one entry at a time with the
  guards' deadline checked at each, their real paths kept for both passes of the call; the writer's checkout list it
  reads stops its git at what is left of the deadline. And those of the project the session's gate snapshot or unattended mark names, each
  project folder by itself, so a linked checkout whose config moves `state.dir` is its own. The snapshot's project is
  opened, which runs git, only for a call that may write, a shell call or one with a write target, and never when it
  is the call's own project, so a subagent's Read runs one git, to find its project. So a subagent that works in
  another project, another checkout, or a folder with no project still meets the session folders of the project its
  session started in, gated or not. No subagent or unattended session may write the origins folder, as for the marks.
  A sessions folder that a checkout holds is no session folder, by the checkouts the session folder's writer keeps it
  out of (`projectCheckouts`: the project's, the repository root, and every worktree), so a `state.dir` of `..` in a
  checkout named `sessions`, of `.` in a project below the repository root, or in a sibling worktree leaves those
  checkouts writable. A target in a folder no path gives, interpreter code such as
  `python3 -c "open('…/prs.jsonl', 'a')"`, and a word of a command in a shell the lexer cannot read count when they
  name `sessions/<a part>/<a session file>`, with `/` or `\` between the parts, one or more, as a native Windows path in
  a string spells it, or a session file but `usage.json` by its name alone, read as a path part, whatever quote stands
  around it, so `cd "$X" && echo {} >> prs.jsonl` is refused; the word `sessions` alone never counts, so a project's
  own folder of that name stays writable, and nor does `usage.json` alone, a name other tools use.
  A path with a placeholder part in angle brackets, such as `<state>/sessions/<session id>/prs.jsonl` in the text of a
  plan that interpreter code writes, does not count while no folder the guard keeps, the state root's, a project's
  state folder, or one the session started with, has `<` or `>` in its path as written or as its real path through any
  link; where one does, it counts, since it
  could name that folder. One with a `..` part always counts, and a session file's name outside such a path counts
  as before.
  The hooks and the `aidrian` commands write there through their own code, which no guard reads, so the
  [ledger](#session-ledger) still records a subagent's push. An attended main session is not held. The guard shares
  the store guard's reach check (`reachesStateFolder` in `lib/handoff-guard.mjs`) and its limits, and runs where it
  runs, first without its link walk and again with it.
- A Claude Code Monitor call that runs a shell command reads as a Bash call, its `command` included, for every rule
  above and the gates ([provider page](providers/claude-code.md#shell-commands-of-the-monitor-tool)).
- A command in a shell the shared lexer cannot read, Claude Code's PowerShell tool today, is never read as Bash:
  the guards read its `command` as opaque text, split into words at blanks, quotes, and the characters that join words,
  with `\` read as `/`, in any letter case, and fail closed for a subagent. The words come from the command as given
  and from a copy with its joins undone: backticks removed, a literal join such as `'a'+'b'` folded, and quotes removed,
  so ``hand`off`` reads `handoff`; a typographic quote, U+2018 to U+201E, is a quote. A word that is a path counts as
  that path, from the call's folder when it is relative and from the home folder after a leading `~`.
  A word with `*`, `?`, or `[` is a glob, judged two ways. From the call's folder, it reaches a guarded file when each of
  its parts matches the file's path at that depth, in any case, among what is there: the file, a folder that holds it, or a
  link to either; so `src\*` or `*.json` in a folder without the file reaches nothing, while `Remove-Item *` at the project
  root reaches `.aidrian/`. A glob with a wildcard before its last part, as `src\*\x\l\*.json`, is followed through
  each folder it reaches, so a link below its first folder to a guarded folder counts too. By name alone, since the shell
  may change its folder first, it counts only when its last part matches the file's name or its folder's and starts with
  at least three plain characters past any dots, as `.aidrian.local.js*`, `conf*`, `.aid*`, `conf[i]g.json`, or `.con*`
  and `han*` for `handoffs/.continue` do, or when its last two parts match the file's folder and name, as `.aidrian\*` or
  `handoffs\*` do. Its last part never names a checkout's folder, whose name a project's paths share, and names the gate
  snapshot's folder only with the folder above it, as `aidrian\ses*`. So `*`, `*.json`, `.*`, `c*`, `.c*`, and `src\w*`
  in a checkout named `webapp` name nothing. A `-Name:value` word, its dash `-` or U+2013 to U+2015, counts its value as a
  word too. One pipeline of read-only cmdlets, such as `Get-ChildItem`, `Get-Content`, `Select-String`, `Where-Object`, or
  `Get-Process`, each word plain, with no variable, subexpression, script block, redirection, or `;`, writes nothing and is
  not judged by its paths and globs, so `Get-ChildItem *` and `dir .*` run anywhere; `Get-ChildItem * | Remove-Item` is
  judged. Such a pipeline still may not hold both `handoff` and `continue`, and still counts toward the 512-word cap below.
  A glob is matched in at most its length times the name's steps, never by backtracking.
  It may not hold both the words `handoff` and `continue`, nor a word that names or reaches the continuation store
  (`handoffs/.continue`, a `.continue` part, a marker's file name, a folder that holds the store, or a glob that reaches
  it), nor `.aidrian.local.json`, by name or by a glob that may reach it; while gates are set, nor a word that names or
  reaches a file that sets them. Outside a read-only pipeline, each counts whether the command reads or writes, since the
  guard cannot tell, so the block
  says it may change the file, or, for a glob, that it may reach it; Read still reads the file
  ([provider page](providers/claude-code.md#powershell-commands)). A command of more than 512 words, counting
  each case, of a subagent, of a session the background route started, or of a session a project run's driver mark
  holds, is refused, since the guards resolve no more. In the gates, every `Bash` and `Bash(<prefix>)` deny blocks
  such a call, and the gates are asked before any guard ([config](config.md#agents)).
- The guards run under a time budget from the hook's start, inside the hook's 10 second timeout in `hooks.json`, past
  which the host runs the call with no guard. They check it as they read targets, words, folders, and links. A call of a
  subagent, of a main session an unattended mark holds, or of a main session a project run's driver mark holds, its
  run's first driver included, has 7.5 seconds, and past them is refused, as the guards could not finish reading the
  command in time. An attended main session's call has 2.5 seconds, and past them runs, as the guards allow it anyway,
  so it waits no longer. The guards read a call in about 100 ms on a quiet machine; on a loaded one, small Edits and
  Writes of held sessions took them about three seconds, past the 2.5 seconds held calls once had, and a planning agent
  refused eight times in one run stopped with its plan half written. A session the background route started before
  the marks, which only its chain floor holds, keeps the 2.5 seconds, since that floor is read only when a guard refuses.
  The time depends on the machine's load, so that refusal gives one ordered recovery: retry the same call by itself, up
  to three times, then run a shell call as shorter commands where a split keeps what it does, and only then stop and
  report it to the Human.
  An agent that read "tell the Human" first stopped at one small Edit instead. A call that is no shell and has no
  write target, such as a Read, a search, or an MCP tool's call, runs past it for every session, since every guard
  reads a shell command or the files a call writes. The walk checks it at each entry it tests, so a folder of many long names cannot hold
  the hook past it, and a glob part rejects at once a name with fewer characters than it must match, or one whose end it
  does not match. A Bash call of more than 1024 write targets, counting each folder a path may
  be in, of a subagent, of a session the background route started, or of a run's driver, is refused at once, and a glob that leads the guards through more than 100,000 entries counts as one that may
  reach a guarded file. Each folder a glob reaches counts once a call, however many guarded files are tested against it,
  so `Remove-Item -Recurse node_modules\*\dist` over a `node_modules` of 30,000 entries runs.
  A link a glob passes is resolved from the spelling of its folder that reached it, and its target is compared with a
  guarded file in any letter case on macOS and Windows, whose disks ignore case by default, so a glob in another case of
  the project folder, such as `WEBAPP\node_modules\*\dist`, is judged as the one in its own case is.
  A path that passes more links than the system follows in one lookup is read as spelled: a command that reaches it in
  two lookups, as after a `cd` partway along, is not followed, an accepted limit.
  `AIDRIAN_GUARD_BUDGET_MS` in the hook's environment may only lower the budget, as a test does.
- A write the rule cannot see, such as one by a script, `xargs`, or `eval`, or a file name the code builds, still runs.
  It changes the file, but lifts no gate before the session ends: see the session's gates below.
  Like the gates, the guard is for agents that cooperate, not a sandbox.

When config.json, `.aidrian.json`, or `.aidrian.local.json` is there but cannot be read, such as invalid JSON or another `version`,
the hook cannot know the gates, so it fails closed for subagents.
A subagent may then use only Read, Grep, Glob, LS, and NotebookRead; the reason names the file and the problem.
The main session keeps every tool, so it can fix the file. The block is [recorded](#recorded-blocks) as `agent-gates`.

### The session's gates

At session start, the hook saves the gates in force, from config.json and `.aidrian.local.json` together, for that session.
A subagent's call must pass those gates as well as the current ones, so a change during the session can add a gate, never lift one.
Deleting, replacing, or moving config.json, `git stash`, and `git clean` lift no gate for a subagent until the session ends.

- The main session always reads the current config alone.
- To drop a gate, change the config and start a new session. A compaction keeps the session, and adds the gates then in force.
- The file is `$XDG_STATE_HOME/aidrian/sessions/<session id>.json`, with `<session id>.gated` beside it to mark that the session
  started with gates. The guard protects both as it protects the config files, and interpreter code may not name their folder.
  The end of the session deletes both.
- A snapshot that is there but cannot be read keeps subagents to reading, as a broken config does, until a new session starts.
  So does one that is gone while the marker is there, however it went.
- Without a snapshot or a marker, such as when the plugin was installed during the session, only the current config counts.

Each host tells the hook who is calling in its own way.

- Claude Code: [Agent gates](providers/claude-code.md#agent-gates).
- Codex: [Agent gates](providers/codex.md#agent-gates).
  Codex's [hook documentation](https://developers.openai.com/codex/hooks) lists no agent fields for a tool call,
  but the input schema built into Codex 0.165.0 has `agent_type` and `agent_id` as optional fields.

## Terms

When config.json `terms.file` names a [terms file](config.md#terms), the file-write hook checks the lines an Edit, Write,
or `apply_patch` adds against its rules: an Edit's new text without the lines it replaces, a Write's content without the
lines the file already has, and a patch's `+` lines.
A `block` hit refuses the write, naming each term and its replacement, and is [recorded](#recorded-blocks) as `terms`.
A `warn` hit lets the write run and gives the agent the same lines as additional context; Claude Code shows it to the agent.
The rule has no override: a term that is right in some file belongs in its rule's `exclude`.

## Review dispositions

A `pr-review` manifest, `<state>/reviews/pr-<n>.json` ([its fields](../plugins/aidrian/skills/pr-review/references/manifest.md)),
gives each finding the `disposition` that `aidrian pr disposition` prints for its axes, never one set by hand.
Before an Edit or Write of a manifest, or of a temporary copy of one (a file in a `reviews` folder named `pr-<n>.json`,
or starting with it, such as `pr-42.json.tmp`), the file-write hook reads the file as the write leaves it.
It refuses the write when a finding's `disposition` is not a value the [disposition table](../plugins/aidrian/lib/finding-disposition.json)
gives its severity, likelihood, affects, and cost, and names each such finding with the value its axes give. A finding whose axes are not in the vocabulary refuses
whatever its disposition, even `invalid`, the word the command prints for such axes.
Both readings count: with no source, as the `pr-review` skill runs the command, and as an agent's finding in its
`raised_in` round (`--source bot --round`), where the late-round rule can change it. A finding with no `disposition` yet is not judged, and neither is one that drifted the same way before the write,
with the same id, disposition, and axes, so a run can still record its status; a new temporary copy is compared with
the `pr-<n>.json` beside it.
An edit to an axis alone refuses too, as the old disposition no longer follows from it.
The block is [recorded](#recorded-blocks) as `review-disposition`. The rule has no switch and no override:
a disposition that looks wrong means its axes are wrong.

Text that does not parse as JSON, and an `apply_patch`, whose result the hook cannot see, are let through.
A manifest written from the shell is not judged here: `aidrian pr disposition --manifest <file>` checks one, exiting 1
with each drifting finding (`drift`: its `id`, `disposition`, and the `expected` values, empty for axes outside the vocabulary),
and, under `review.fixSmallGaps`, each trivial finding set `pre_existing` (`status_drift`, [Small gaps](review.md#small-gaps)).
The hook judges no status. The `pr-review` and `pr-review-fix` skills run it after each write and before each fix.
`aidrian pr disposition` splits an argument that starts with `--` and holds spaces into words, as zsh passes a variable
of flags unsplit, so `aidrian pr disposition $flags` reads every flag.

## Markdown line length

After an Edit or Write of a `.md`, `.markdown`, or `.mdx` file in a project, the hook reads the whole file and names the lines
the write touched that are longer than `docs.wrapLimit`. The write already happened, so the agent fixes them with a follow-up edit.
Frontmatter, fenced and indented code, table rows, a [decision marker](project-folder.md#decision-markers) line, and a line whose overflow is
one unbreakable token such as a URL are never reported.
`"docs": { "wrapLimit": 0 }` turns it off.

## Delivery check

When a subagent's last message presents a `.md` or `.json` path as delivered and that path exists nowhere, the stop hook
sends it back once, on the first stop of its turn, with the missing paths: it writes them, corrects its report, or says
it removed them on purpose. A later stop of that turn is not sent back for them. Each send-back is also an occurrence of an [automatic lesson](lessons.md#automatic-lessons)
for that agent type.
A path counts as delivered only on a line that also has the 📄 marker or one of the words wrote, written, created, saved,
handoff, or output, in any case, outside a path.
A path on any other line is a mention, such as "docs/old.md does not exist", and is never checked.
A relative path counts as there when it exists under any root it can be relative to (`lib/delivery-check.mjs`):
the hook's folder, its checkout and the main checkout, the project, the project's [state folder](project-folder.md#local-state)
(`dispatch/`, `plans/`, `reviews/`, `tmp/`), every worktree of the repository, this plugin, its `skills/` folder and each
skill's folder (`references/tracker.md`), or the end of a file the agent's own Read, Write, or Edit calls named, such as a
doc in another project. An absolute or `~/` path is checked as written.
A path shortened with `...` or `…`, such as `.../review/x.json`, cannot be checked, so it is never sent back.
Nor is the tail of a glob, such as `kills/x.md` in `.claude/[!{}]kills/x.md`, nor a path no agent writes a file at:
one name right under the root, such as a service's `/openapi.json` route, or a folder named like a `.md` or `.json` file,
such as the list of names `.aidrian.json/.aidrian.local.json/config.json` a grep's include filter joins with slashes.
A path that climbs with `..`, such as `docs/../out/x.json`, is read like any other and checked resolved, as `out/x.json`,
so a report that quotes one that does not exist as an example, bare or in a code span that holds only the path,
is sent back once.
Nor is a path the line quotes rather than presents: one inside a code span with whitespace in it,
a command or its output such as `` `cat > sub/new.md <<EOF` ``, or one in single quotes, a value such as a test's
`actual 'folder/config.json'`. A code span that holds only the path, `` `docs/new.md` ``, is still a claim.
The delivery word still counts anywhere on the line, quotes included: read sentence by sentence, the check lost
real claims such as "wrote the handoff. It is at `<path>`."

An agent the host runs for itself delivers nothing, so its stop is never checked: no send-back, no lesson, and one
[`side_stop`](dispatch-log.md#side_stop-when-an-agent-the-host-runs-for-itself-ends) row instead of a `stop` row.
Claude Code runs one for a prompt suggestion after a turn and one for a compaction's summary
([Side agents](providers/claude-code.md#side-agents)). The adapter says which stops these are
(`capabilities.sideAgentStop`). On a host whose adapter declares none, OpenCode and Codex, every stop is checked,
one with no transcript included.

The check also reads the subagent's brief, the first prompt of its transcript.
A brief names the run's own handoff file with a `Handoff file:` marker, such as
`Handoff file: <state>/dispatch/<branch>-signoff-product-manager.json`, or `**Handoff file:**` or `**Handoff file**:`,
in any case, with LF or CRLF line ends. The marker opens a line, after an optional list marker, or opens a sentence
later in one, as in `Under 4 KB. Handoff file: <path>`. Inside a sentence, as in `Read the earlier handoff file: <path>`,
it names a file to read, which is never owed. A line may hold several markers, each opening a sentence. A mid-line
marker counts only with no backtick before it on the line, so one in inline code, an example the brief quotes, is not
read; a marker after a stray backtick is not read either, the residual of that rule.
Each such marker names one file: everything inside the backticks that open its value, spaces included, else its first word,
without the trailing `.`, `,`, `;`, `:`, or `)` that ends a sentence, as in `Handoff file: <path>.`.
The whole value must be an absolute path in the state folder's `dispatch/` that ends in `.json`; prose after it is not read.
A marker that names no path, or a path that is not one, such as `<state>/dispatch/...` left unexpanded or a relative
path, cannot be filled by the hook; the marker check finds it. Unless this run wrote a regular file there, by the transcript's start time, the agent
is sent back once, on the first stop of its turn, with the marker and the reason, and with no "write it now" for that
path even when its report claims it: it writes nothing at that path, which may lie outside the
dispatch folder, and hands back its report as its last message, saying that the brief's path was rejected, so its
dispatcher corrects its briefs. A report that names that path, as it is told to, never presents it as a file: the stop
row does not list it, and it files no delivery-check lesson, on that stop or a later one.
Only the files these markers name are owed, and a brief with no marker owes none: the agent still writes its own file,
and the hook no longer searches the brief's prose for one, since a file named to read there could be taken for the output.
Another file of the agent's role the brief names, such as the gate run's `<branch>-gate-product-manager.json` to read,
is never written, whether it is there or not.
In a project run's issue session, a file is owed only when the unattended write guard would let that session write it:
one named for its own issue's branch that no other issue of the run spells alike, and none when its issue cannot be read.
So one issue's report never replaces another issue's handoff.
A file a marker names must exist when the agent stops: an absolute path in the state folder's `dispatch/` whose file name ends with the agent's name,
or with it and one more word, such as `<state>/dispatch/feat-12-S1-code-reviewer.json` or `S1-code-reviewer-result.json`
for `code-reviewer`. A branch name that holds the agent's name does not make another agent's file its own.
A marked file in that folder with any other name, such as `<state>/dispatch/closure-ruling.json` or one that ends with another
agent's name, is never owed and never written by the hook, which cannot tell whose file it is. While it does not exist, a report
that names it, by any path that ends in `dispatch/` and its file name, neither sends the agent back nor files a lesson, and the stop row
does not list it. Once it exists it counts as delivered like any other path. The trade-off: an agent that
says it wrote such a file and did not is not sent back for it. A missing path the brief did not mark still is.
When a file named for the agent does not exist, and the hook has write authority for this run, its transcript or the
host's delivery request below, the hook writes the agent's final report there: the message of its last handback call (Claude Code's `SubagentHandback`)
when no text follows it, else its last message. A report that is a JSON object, alone or as its one fenced block, is
written as that object; any other report as `{ "written_by": "stop-hook", "report": "<text>" }`. A file that appeared
in the meantime, such as one its dispatcher wrote, is kept. A file counts as written by this dispatch only when it is a
regular file changed at or after the subagent's transcript began, by the timestamp of its first entry: one an earlier
dispatch of the same name left, a link, or a folder is stale and owed, and the hook replaces it with the report through
a new temporary file renamed over it, so a link is replaced, never followed, and the file it named stays as it was; a
folder stays owed.
A transcript with no timestamp keeps the older test, that the file is there.
So a brief that names the file for an agent with no file tool
or shell, or makes it optional, costs no send-back, and the report also no longer counts as naming a missing file.
The hook sends the agent back once, on the first stop of its turn, to write the file only when it has no report to write.
While a background task of its own still runs and a later stop is sure to come, that stop is no end of its work, so the
file is not due yet. A later stop is sure while a running task is one whose end starts the agent again after it ended its
turn, or while the [background check](#background-check) sends it back; this is decided apart from that check, which
still sends the agent back for a shell. On Claude Code a background shell's end notice and a background agent's report
each wake it ([Background agents](providers/claude-code.md#background-agents)), so the file waits for the stop after the
wake, even past the check's cap. The file is then neither a send-back reason, an occurrence of the lesson, nor `missing`
on the row, which says `delivered: pending` and leaves it out of `paths`, even when the report names it on a delivery line; another path the report names still counts. Such stops
once made most of the lesson's occurrences, though the next stop wrote the file. The lesson's note tells the two causes
apart: a path the report presented as written, and a handoff file the brief named that is still unwritten, with no report to write there or a write that failed. A stop let end with only tasks that
nothing wakes the agent for, such as any task on a host that declares no wake, may be its last, so the hook writes the
file then. A shell that never ends, such as a dev server, never wakes the agent either, and its file waits for a stop
with that shell stopped. It writes the file only on a stop it lets end: a stop sent back, as for another missing path, has a report the agent will correct, and the file holds
the corrected one. The file is the record its dispatcher reads:
a subagent's handback can reach another session than the one that dispatched it, such as the main session for an agent
a named teammate started, or none once that one has ended.
A forked subagent's first prompt is its parent's: a file that prompt marks for the parent is not named for the fork,
so the fork owes none.
[dispatch-log.md](dispatch-log.md) describes the rows and `aidrian report`.

## Send-back causes

The subagent stop hook sends a subagent back for five causes, and its `stop` row lists those of each send-back in
`sent_back_for` ([dispatch-log.md](dispatch-log.md#stop-when-a-subagent-ends)). `aidrian report` counts the runs each
cause sent back in its words, and `aidrian report health` names the leading one with its check.

| Cause | The report's words | When | Check | Lesson key |
| --- | --- | --- | --- | --- |
| `background` | background task | A background shell or agent it started still runs. | the [background check](#background-check) | `idle-with-children:<agent type>` |
| `missing_file` | missing file | Its last message presents a file as written that does not exist. | the [delivery check](#delivery-check) | `sent-back:missing_file:<agent type>` |
| `handoff` | handoff file | A handoff file its brief named is not written, and it gave no report to write there. | the [delivery check](#delivery-check) | `sent-back:handoff:<agent type>` |
| `marker` | handoff marker | Its brief's `Handoff file:` marker names a path the hook cannot fill. | the marker check, part of the [delivery check](#delivery-check) section | `sent-back:marker:<agent type>` |
| `evidence` | test claim with no run | Its report says a test command passed, with no finished run of its own that shows it. | the [evidence check](#check-runs) | `sent-back:evidence:<agent type>` |

A send-back can have several causes, such as a missing file and a test claim at once. A row written before
`sent_back_for` existed shows its send-back under `cause not recorded`, whose key is `delivery-check:<agent type>`.

Each cause's lesson has that one key, built by `sendBackLesson` in `lib/lesson-signals.mjs`, and one inbox: the plugin's
for an `aidrian:` agent, the project's for any other, and the plugin's for `background` whatever the agent.
An agent's lesson goes to the inbox every project on the machine reads only when its ID proves it is the plugin's:
Claude Code names a plugin's agents `<plugin>:<agent>` itself, and no project agent can take such a name. A Codex or
OpenCode `aidrian-<name>` is a plain ID a project may define itself, which its host then loads in place of the
plugin's, so its lesson, whose note names the project's paths, stays in the project's inbox.
`delivery-check:<agent type>` is also the old key of `missing_file`, `handoff`, `marker`, and `evidence`, which shared it
before each had its own: an inbox that holds a lesson under it, and none under the cause's own key, keeps that lesson.
The stop hook itself files only two [automatic lessons](lessons.md#automatic-lessons): the delivery lesson, at a
`missing_file` or `handoff` send-back, and the background lesson, at the stop the background cap lets end.
`marker` and `evidence` have keys for the health view's problems, and no lesson the hook files.

## Background check

A subagent that ends its turn goes idle. Claude Code wakes it with a notice when a background shell it started ends,
but a background agent it started, such as a reviewer resumed with SendMessage, cannot hand its report back to an idle
agent, and the work waiting on that report stalls until someone messages it.
So when a subagent stops while one of its own background tasks still runs, the stop hook sends it back, naming each task,
to wait for it in the foreground, or stop it with `TaskStop` when it should not outlive the turn. For a shell on a host
whose output `aidrian wait` can read, the message names `aidrian wait <id>`, and what its exits 3 and 2 ask for
([Waiting for a long command](#waiting-for-a-long-command));
any other task is polled with a foreground command whose loop ends on its own before the command's timeout, repeated
until the task ends. On a host that declares one, the message names the limit past which it may move a foreground command.

One send-back did not hold. A foreground wait that outlives its timeout is moved to the background, so at the next stop it
is one more running task, and some agents answered the send-back by arming a Monitor, another task, and ending the turn.
Claude Code marks every stop after the first send-back of a turn with `stop_hook_active: true`, so that flag cannot count
the rounds. The hook counts them instead, in a file per agent in the hooks' counts folder, `<state root>/hook-counts`,
which no confined session's sandbox may write (`lib/child-send-backs.mjs`), opened without following a link or waiting
on a FIFO, and only as a regular file of the user with one link:
it sends the subagent back at each stop while its task runs, up to 5 times in a row, and says which round it is.
A stop with none of its own tasks running clears the count, and a turn no stop hook started counts from zero.
The stop the cap lets end with the task still running is an occurrence of an [automatic lesson](lessons.md#automatic-lessons)
for the plugin, once per run of send-backs. The count is written before each send-back, and a stop whose count cannot be
written is let end, so the check never loops.

A host that delivers a background task's result to the subagent that started it after that subagent ended its turn,
and starts it again, declares it in its adapter (`capabilities.wakesOnChildReport`), and the check leaves such a task out:
the agent is neither sent back for it nor an occurrence of the lesson. Claude Code does
([Background agents](providers/claude-code.md#background-agents)): there the send-backs only cost turns, and an agent
with no shell, which cannot wait in the foreground, answered them by handing back before the report came.

The send-back alone did not hold: subagents still ended their turn with a background agent running. So the Agent hook
also rewrites the dispatch before it runs: a call a subagent makes, one whose payload has `agent_id`, runs with
`run_in_background: false` unless it already sets that, or the host's tool has no such field now.
A call that leaves the flag out is rewritten too: Claude Code launches a subagent's dispatch in the background by default. The subagent then gets the child's report as the call's result, and
several dispatches in one turn still run side by side. The main session's background dispatches run as written, since a
background agent's report wakes it. A background shell is left as it is, for a server the subagent polls; the stop hook
still checks it. A host whose agent tool reaches no hook, such as Codex, is not rewritten. Claude Code applies the rewrite
but still runs the dispatch in the background while its fork-subagent mode is on, its default in an interactive session
([Background agents](providers/claude-code.md#background-agents)).

Claude Code's SubagentStop payload lists the session's in-flight tasks in `background_tasks`, without the agent that started each.
A task is the subagent's own only when one of its own calls launched or resumed it.
The optional OpenCode child stop route checks the owner of a nested dispatch or shell in the host's idle snapshot.
When the same task appears twice, neither entry counts. Other task types remain unverified there.
On Claude Code the structured result the host
stores beside that call's result in the transcript (`toolUseResult`) names it: a Bash call's `backgroundTaskId`, set when
it started in the background or was moved there at its timeout; an async Agent launch's `agentId`; or a SendMessage call's
`resumedAgentId`. A result's text never counts, so a command's output or an agent's report that quotes a launch line claims nothing.
Reading, waiting on, or stopping another agent's task, such as tailing its output file, does not make it the subagent's own.
A peer teammate is never a child: a message wakes it. A payload without `background_tasks`, such as Codex's, checks nothing.

A host without a transcript can submit `handoff_request` with parsed `markers` and a positive
`started_at` timestamp in milliseconds. It retains the
role, issue ownership and file freshness checks. Either transcript path field precludes this source, even if the
transcript cannot be read.

Such a request permits reporting only, unless it also carries `settled: true`, which is the host's vouch that the
markers came from the prompt of the dispatch that started the session now stopping, read at that launch and not from
anything the child wrote, and that the turn ending gave its final report rather than failing or being cut short. With
the vouch the hook writes the final report to the markers, exactly as it does for a transcript. The vouch reaches the
delivery write and no other check, and it decides only whether a report may be written at all, never where: every rule
above still decides that, so a marker outside the `dispatch/` folder, one not named for the agent, one the issue-ownership
rule refuses, and a path the child's own report names are all written to no more than before. A host that fills in
`markers` by itself and nothing more therefore gains nothing but the report.
`OpenCode` is the one host that sends it; what it vouches on, and the one extra read that costs, are in
[its Hooks section](providers/opencode.md#hooks).

## Waiting for a long command

A host may move a subagent's foreground command to the background once it ran for a while, whatever timeout the call asks
for. Such a host declares it in its adapter (`capabilities.foregroundLimit` and `capabilities.waitCall`), and every subagent
on it that starts inside a project folder gets one `Long commands:` [start line](#start-lines): the limit, that a long
push or test run is expected to land there, and how to wait for it. Outside one it gets none, as it gets no other start
line. The line says "may", since a host can move the commands of one kind of subagent only. The agent sources and skills
name no number, but for the project run's loop, which a test holds to the adapter's. Claude Code is the one host that
declares it ([Long commands](providers/claude-code.md#long-commands)).

`aidrian wait <task id> [--max-wait SECONDS]` waits in one call for such a shell to end, for at most the host's
`waitCall`, 150 seconds on Claude Code, by default. Its first line is `ended <id>`, or
`running <id>: run the command again to keep waiting, unless the host says the task ended`; an ended task's second is
`exit code: N`, `exit code: none, it was killed`, or `exit code: unknown` when the host wrote none. Then come the last
lines of the output, at most 40, each after `| ` and without its hidden characters but tabs, since a task can print
anything, such as a line that says it ended. It starts no process and writes nothing.
Setting the machine's clock during a wait does not change how long it lasts.

| Exit | When |
| --- | --- |
| 0 | The task ended, whatever its own exit code |
| 3 | It still runs when the wait is over: run the command again |
| 2 | Invalid task id or missing or unreadable output. Retry `aidrian wait` at most once, only if the output may still appear. Otherwise use another completion check or report the wait as blocked |
| 2 | No task output reader (OpenCode and Codex). Do not retry `aidrian wait`. Use the host’s completion notification if promised, or another available completion check. Continue independent authorized work. Never rerun the task or assume it ended |
| 1 | Wrong arguments |

It finds a task through the host's adapter alone (`capabilities.taskOutput`), and only in the output folder of the session
its environment names, not of another one in the same project. It reads a regular file of this user's, reached through no
link, and only its end. Its limits:

- What it prints is a report, never evidence for a gate: its environment and the output file are the user's own to write.
- Another agent of the same session can read a task's output by its id: the host's file does not say which agent started it.
- A running command whose latest output is the host's own last line, such as `[exited with code 0]`, reads as ended.
- A task the host never wrote an end for, as when the host itself ended, reads as running, and so does a killed one that
  printed more as it shut down, since the host's line is then not the last. An end line in the middle of the file never
  counts: a running command can print one. So an agent also stops waiting once the host says the task ended.
- A plain test run the host moved to the background leaves no row on the [check-run record](#check-runs), so a report
  cannot claim it passed, whatever the wait printed. One started as `aidrian test run -- <command>`
  [records itself](#runs-that-outlast-a-call).

## Resume cost

A message to a subagent that already handed back resumes it with its whole history. Once its prompt cache has expired,
5 minutes after its last request, that whole context is written to the cache again, and every later request carries it.
Over every recorded plugin subagent run in one machine's Claude Code transcripts, 34% of all cache writes (721M of
2,123M tokens) were such rewrites after a gap, 411M of them right after a hand-back. A resume after a gap rewrote a
median 215K tokens, where a fresh agent's first request is a median 45K, and a resumed stretch of 6 to 25 requests
carried about 3 times the context per request of a fresh agent's first stretch, such as 274K against 86K for
`code-reviewer`.

So before a coordinator resumes an agent that sat idle, it weighs a fresh dispatch: an agent of the same type, with the
previous report and the new request as its brief. Resume only when the work needs the history the report leaves out.

On Claude Code, the agent gate hook, which runs before every tool call, refuses a `SendMessage` once when all of these hold:

- Its `to` names a subagent of this session: its agent id, the transcript `<session folder>/subagents/agent-<id>.jsonl`
  beside the session's own transcript, or its name, when exactly one `.meta.json` there gives that `name`, whether or
  not that agent's transcript exists yet.
- That agent handed back: every row its read holds is whole, and the last ends its turn, a reply with no tool call or
  the result of the tool that ends its turn.
- Its last request is more than 5 minutes old, and that request's context, input plus cache read plus cache write,
  is 100K tokens or more.

The refusal names the agent's type and id, its idle minutes, its context in K tokens, what the resume costs, and the
fresh dispatch. The same send to the same agent within 10 minutes of the refusal goes through, so a coordinator that
needs the history keeps it; one later is refused again. Each refusal claims a mark of its own in the hooks' counts folder
of the state root, `aidrian-resume-refused-<session>-<agent>-<n>`, created exclusively and never rewritten: the first is
`-0`, and one past the retry window of mark `n` claims `n + 1`. So of two sends at once, only the one that creates the
mark is refused, at the first refusal and at each later one; a mark not yet holding its time, or holding a time later
than the send's own clock, as one claimed by a send that started after it, lets the send through, and
the hook refuses nothing it cannot record, so a send is never refused twice in a row.

Anything else passes: an agent still at work, as during a long tool call; `main`, another session's agent, a name with
a ref, or a name more than one agent of the session was given, since a transcript's change time does not tell which
one a send means; a protocol answer, such as a shutdown response; a transcript the hook cannot read; and one with a line
that is not a whole row, as while a row is being written, even when whole rows follow it. It reads only the last 512 KiB
of the transcript, and leaves out the first line of that read, which the read cut.
The thresholds are constants in
[`lib/hosts/claude-code-resume.mjs`](../plugins/aidrian/lib/hosts/claude-code-resume.mjs), the adapter's
`capabilities.resumeCost`; a host without it gains no rule. The rule runs in the hook every tool call already starts,
so it costs no process of its own. It takes the cache's life as 5 minutes, even for the rare request that wrote to the
1-hour cache.

## Announced work

When the main session ends a turn on a message whose last paragraph announces work the AI is about to start, or names
one action it has not dispatched, and does
not start it, the Stop hook sends it back once: nothing wakes the session until the Human writes, so the Human would wait
on work that never begins. The agent does the work, asks the Human with the question tool when it needs a decision first,
or ends the turn again when the message only reports work done or work that something else wakes it for.
It sends a turn back at most once, as each Stop check does ([Send-backs per turn](#send-backs-per-turn)).

These phrases count, in any case, where the AI is its name from [names](config.md#names), "I", or "we":

- "unless the Human says otherwise", "unless told otherwise", "unless the Human objects";
- "starting now", "proceeding now", "starting on it now";
- "We will now", "I'll start", "we will proceed", "we're going to begin", "I'll continue working";
- "Next, we will", "Next up: we will", or the configured AI name followed by one of a short list of verbs;
- the AI's future tense followed by one verb that names a single action it takes — "I'll push the branch",
  "HAL9K will report when the shards land", "we're going to dispatch the reviewer" — where the verbs are
  send, dispatch, hand, report, push, open, file, post, publish, launch, run, write, draft, review, mark, and merge;
- that same action as the next thing, with no actor named at all: a sentence that ends on "next"
  ("Sending it for review next."), or a "Next:" or "Next up:" lead followed by one ("Next up: pushing the branch").
  The reason names that first shape instead of quoting it, since the words between the action and "next" are the
  message's own and the reason reaches the model as its next request.
  A sentence that only contains "next", as in "Opening next.config.js succeeded", names nothing.

When a message mentions a merge using "merged" and its last paragraph starts with "Next priority:" or
"Next step:" followed by an English word ending in "ing", the reminder asks the agent to check the original
assignment. All announcement reminders ask for the same scope check, including “I'll continue working”
or “we will continue with” anywhere in the closing paragraph. It can continue only unfinished, authorized work. A merge report by itself
requests no extra turn. Explicit deferrals such as “tomorrow” or “in the next session”, and assignments marked
“responsibility”, skip it for a start phrase such as “I'll continue working”, read in that phrase's own clause, and for
the merge priority below.
A named action is never deferred: “HAL9K will report on it tomorrow” asks for its turn, and the reason's last sentence
is what answers it, as it answers a message that only reports work already waiting. Whether a date or an owner in the
sentence belongs to the work or to what the work touches — “tomorrow/Friday” against `later/README.md`, “reviewing the
diff is up to Adrian” against “I will review whether approval is up to Adrian” — cannot be told by matching, and a
reminder withheld is this check's own failure where a spare one costs the sentence it sends.
Where a start phrase and a named action begin at the same place, the start phrase is the one read, so no sentence this
check answered before goes quiet because an action verb was added to its list.
These phrases cannot identify every handoff or every unfinished task.

It does not fire when the last paragraph ends with a question mark, waits on the Human ("once the Human approves",
"waits for the Human"), or names another actor.
It reads the last paragraph as the session's own words, so an action inside copy the message quotes counts as named.
The one send-back that costs is answered by ending the turn again, as the reason's last sentence says.
A background task of the session's own still running does not hold it:
the turn where several task results land at once is the one where a dispatch the same message names slides past, so it
is the turn the check exists for, and the reason's last sentence asks the agent to end the turn again when the message
only reports work that waits on something that wakes the session, such as a background task.
A question tool call earlier in the turn exempts nothing: the call waits for the Human's
answer, so a turn never stops on it, and an announcement written after the answer stalls the same.
The message is the payload's `last_assistant_message`, else the last turn of the transcript. Every host supplies that
field for a turn that ended on text — Claude Code and Codex in the payload, OpenCode from its idle read — so this check
needs no transcript and is blind on no host.
The [draft half](#review-loop-check) of the review-loop check folds a transcript where there is one, and reads a record
of its own where there is none.
Where a host's own read of that text fails, as OpenCode's idle read can, the field is absent, and on a host
with no transcript to fall back to that one stop is silent.
Its residual is the action named with no actor and no tense of its own, such as "the roadmap goes up once
the quorum rules": a wait on a dispatched background result reads the same as a wait on one never dispatched, and only
the turn itself knows which, so what covers that shape is the rule in
[the working agreement](working-agreement.md#rules-for-every-change), not this check.
It runs before the session-length reminder, which records a firing in its marker only when it fires, so a reminder due
on the same stop comes at the next one. A payload without `stop_hook_active` does nothing. `lib/stop-announce.mjs` holds the phrases.

It runs from the same `hooks.json` entry. Claude Code and OpenCode are verified live. On Codex, the Stop input's
`stop_hook_active` and `last_assistant_message`, and exit 2 with stderr as the continuation prompt, come from the
0.167.0 binary, and no live session has run it: [codex.md](providers/codex.md#hooks).
Codex's transcript is not read, so there the message is the payload's alone;
the reason names the question tool as each host's model calls it, `AskUserQuestion` or `request_user_input`.

## Review-loop check

When the main session ends a turn that opened or updated a draft pull request and ran no review after it, and config.json
[`github.reviewLoop`](config.md#keys) is `"auto"`, the default, the Stop hook sends it back once (`lib/stop-review-loop.mjs`).
A direct run of a skill such as `issue-implement` ends at the draft and its report, so a turn that stopped there left the
review loop, marking the draft ready, and [auto-merge](config.md#auto-merge) undone. The agent runs the `pr-review-loop`
skill on the pull request as the session's own step, or ends the turn again when a skill or agent that runs its own loop
owns the pull request, when none was opened or updated, when the run is stopped on a question only the Human can answer,
or when the Human asked the run to stop at the draft. It sends a turn back at most once, and the stop that ends the
continuation still runs the checks that have not sent it back: the merge hand-back check on a refusal there, and the
hand-back check on the report ([Send-backs per turn](#send-backs-per-turn)).

- The turn is what the transcript holds since the Human's last prompt: a `user` entry that is a prompt, not `isMeta`,
  `isSidechain`, or `isCompactSummary`, with no `origin` or `origin.kind` `"human"`, or a message the Human typed while
  the agent worked, which Claude Code writes as a `queued_command` attachment. A task notification marked with its own
  `origin.kind` is not the Human's prompt; a peer session's message with no `origin` reads as one, which only narrows the
  turn and keeps the check silent. With no such prompt, the whole transcript is the turn. A draft opened before the
  Human last wrote, such as before a request to stop, never counts.
- A draft is a `gh pr create` with `--draft` whose result is no error and names a pull request URL, or a `gh pr edit`
  that ran after a `pr-write` run, a Skill call whose result is no error or a typed slash command.
  A `pr-write` run that published nothing, such as one stopped on a failed check, is no draft.
  A `pr-write` update of a pull request reviewed earlier in the turn is the loop's own, such as copying residuals into
  the body before it marks the draft ready, and is no draft either, even when the turn started at the loop on a pull
  request from an earlier turn. A draft create after a review is a new pull request and counts, and so does an update
  of another pull request.
- A review is a `pr-review-loop` Skill call that ran, or such a typed slash command, or an `aidrian pr review` or
  `aidrian pr await-review` call whose result printed its JSON, or that sent its output to a file (`> r.json`).
  A call that sends it to a file prints no JSON, so it counts, of each pull request it was given, only when the call
  ended with no error, or stopped on a question only the Human answers (`human_required` 9, `extension_ask` 11).
  Any other nonzero exit, a round stopped at `extension_check` (10) or a file the shell could not open, leaves the
  turn a step to run, so a send-back is right; the exit is the whole call's.
  A call run in the background has only its launch as its result,
  so it settles neither a review sent to a file nor a merge. A `pr-review` run is none: it is the integration
  review `issue-implement` runs after the draft, and the loop still follows it. The health report still counts it.
- Each draft and review is of the pull request the transcript shows: a create's printed URL, an edit's target or its
  printed URL, the loop's first argument, and the `pr` each review command printed, else the one it was given, as its
  last `--pr` or its first word that is no option or an option's value.
  A draft is owed when no review of its pull request follows it in the turn: a review before it, or of another pull
  request, leaves it unreviewed. A `gh pr merge` of its pull request that ran after it settles it too: a merged pull
  request owes no review, and a merge that names none (the current branch's) settles any.
  A draft or a review whose pull request the transcript does not show matches any, since
  a false send-back costs more than a missed one: a loop run with no argument counts for every draft before it.
  The one send-back names each draft still owed, by its number, or as a draft with no number shown.
- `"ask"` turns it off, and the transcript is then not parsed for it. A background task of the session's own still
  running does not hold it: a task's end discharges no review the turn still owes, and the turn that relays several
  task results at once is where a draft or a dispatch the same message names slides past. The reminder names a
  background task already running the review among the reasons to end the turn again instead.
- A subagent's calls are not read, so a draft an `orchestrator` opens is its own loop's.

On Claude Code the draft check folds the transcript (`lib/transcript-actions.mjs` `turnActions`), as above.
On a host whose adapter declares `transcripts: false`, today Codex and OpenCode, nothing folds a turn, so the draft
comes from a record instead: the [PostToolUse hook for Bash](#session-ledger) reads each shell call
(`lib/transcript-actions.mjs` `shellCall`) and appends a
[`draft_opened`](dispatch-log.md#draft_opened-and-draft_settled-when-a-shell-call-opens-or-settles-a-draft) row for a
draft `gh pr create`, and a `draft_settled` row for each review result a review command printed. A settled stop reads
the newest open `draft_opened` row of the session (`lib/dispatch-owed.mjs` `draftObligation`) as the turn's one draft,
and the send-back names it by number. The record differs from the fold in four ways:

- It is not turn-relative. A row lives a day, and the [continuation object](#the-continuation-object) bounds it to one
  send-back, in a note of its own, `draft-<session>.json`, so the draft is named once and not at every later stop.
- Only a printed review result closes it: the JSON an `aidrian pr review` or `aidrian pr await-review` printed after
  the row, matched by the repository and pull request number that result names itself. A merge never closes it, nor
  does a review whose output went to a file, nor a dispatch, so a merged draft costs at most one extra reminder.
  A `pr-review-loop` skill run counts through the review command it runs, because no shell call shows the skill.
  A shell call holding more than one draft create or printed review records nothing, so it neither opens nor closes a
  draft.
- Only a `gh pr create --draft` is a draft, and never one with `--dry-run`, `--help` or `--web`. A `gh pr edit` after a
  `pr-write` run is none here, because the skill run that makes it one is no shell call.
- A draft create whose output links no pull request writes a row with no number. When the reader has no numbered draft
  to name, it then answers that its read failed (`unnumbered`), rather than reporting that no draft is owed, and no
  review clears it, since none can name it; a numbered draft still owed in the same window is named instead, with no
  failed read. The reader answers that its read failed, naming no draft, when telemetry
  is off, when the log is no regular file, when the window does not parse, and when the read throws. A row a day old,
  another session's row, a subagent's row, another repository's row, and a row outside the log's bounded tail name
  nothing, the same way the `dispatch_owed` reader handles them.

What obliges the session beyond that is the project's own rule and the line [`aidrian pr checks`](config.md#keys) prints
on a green draft, which every host runs the same way.
The review step itself, as against a draft, reaches this check from the turn when the turn ends on one, else from the
payload, else from an open [`dispatch_owed`](dispatch-log.md#dispatch_owed-when-a-reviews-dispatch-step-is-printed) row
of the session (`lib/dispatch-owed.mjs`) on a host whose adapter declares `dispatchRows`, which today is Claude Code
and OpenCode.
It runs after the announce check and before the merge hand-back check.

The file-backed Stop uses one regular descriptor and captures its end once. It scans backwards to the last qualifying
prompt, then folds that complete turn forwards without an arbitrary tail limit. With no prompt it starts at byte zero;
early evidence in a long final turn remains eligible. UTF-8, CRLF and valid final rows without a newline are preserved.
The reply fallback keeps its own boundary and can include the previous turn. Payload-only hosts keep their supplied reply
and review evidence. Whole-session reminder and resume calculations stream independently of the turn boundary and never
use a display usage cache as authority. A read failure after opening, including a shortened captured extent, discards
that stage's partial evidence and keeps the supplied reply or `usage_lines` fallback; check denials still stand, and
the descriptor closes on either path. With handoff reminders off, Stop builds no usage-request map: it reads only for
an eligible resume sample, stopping that forward pass at the first settled work result, or skips it with no consumer.
Final-turn checks still run.

`npm test -- test/stop-transcript-cost.test.mjs` measures the actual settled hook, including reminder and resume work,
on an incrementally built 300 MiB fixture. Its load-independent bound is one forward pass: the descriptor reads every
byte of the transcript once, plus the backward scan's single 64 KB chunk and the final turn folded forward from the
prompt it found, which is 65,728 bytes of overhead and bounded at 1 MiB. Beside it, user plus system CPU at most
10 seconds and isolated peak RSS growth below 300 MiB; the CPU figure is wide, bounds gross per-byte cost only, and is
derived in [Where a case bounds processor time](test-processes.md#where-a-case-bounds-processor-time). Wall time is
diagnostic, not a deadline.

An automatic review can also stop after the CLI requests a reviewer or finishes a batch of a split review. On Claude Code and OpenCode,
the first unprompted Stop can remind the root once when this turn loaded `pr-review-loop` and the
last tool was a successful `aidrian pr review N` or `aidrian pr review N --with-bot`.
On Claude Code, a direct typed invocation also counts when the matching skill body follows
and any explicit pull request number agrees with the result. Successful `knowledge` and
`pr-product-feedback` preflight loads preserve an existing loop on either host. They cannot
start one or carry it across a delegation, question or unrelated skill. For `dispatch`, every requested
pass must match the result's repository, pull request and commit. For `running`, the result must
name a stage and report whole pass counts with `0 <= done < total`. A result mixing pass requests
and progress counts does not qualify. A later tool, new prompt, compaction
or another status such as `checks_pending` leaves this reminder silent. A background task of the session's own still
running does not: the reminder is for work the turn still owes, which a task's end does not discharge, and on OpenCode
the bridge supplies the step on a busy idle too.
If another draft still needs review, the same send-back names both pull requests.
The check uses the current turn only. It never scans saved plans or review records, polls a forge,
starts reviewers or approves work. The session must recheck scope, ownership and the current head
against the reported commit before continuing the existing review, never duplicating a dispatch.
An earlier request to pause or only report still governs, even if a reminder appears.

Where the turn does not end on its own review step, the step reaches the hook as the payload's `review_evidence`,
which carries the stage, the pull request and the commit and nothing else. A host with no transcript to read supplies
it from the turn it saw, where its adapter has something that watches the turn: OpenCode's bridge fills that field, and
nothing fills it on Codex, which also reads no transcript, so this check reaches a native Codex session from no source
at all ([its limits](providers/codex.md#no-dispatch-rows-so-no-owed-review-reminder)). Where the payload carries none, the hook reads it from an open
[`dispatch_owed`](dispatch-log.md#dispatch_owed-when-a-reviews-dispatch-step-is-printed) row of the stopping session
instead: the row `aidrian pr review` minted before it printed a dispatch step, which no later `dispatch` row of the
session's main thread closed. It is the only way an obligation from an earlier turn reaches a check that reads this turn
alone, and it happens on a host whose adapter declares `dispatchRows`, including one whose transcript this check folds:
a `dispatch` row is the only thing that closes an owed row, so where a host writes none, as
[Codex](providers/codex.md#no-dispatch-rows-so-no-owed-review-reminder) writes none, the read is off and a session that
dispatched its reviewer is not reminded anyway. What closes such a row is
a dispatch, not the dispatch of the reviewers the step named, so the send-back asks for the same recheck rather than
claiming the work is undone; the row's own page states what it does not prove, the bounded read and the fail-open list.
A turn that ends on its own review step uses that step and never the payload's. Each such obligation sends the turn back
once: the [continuation object](#the-continuation-object) records it in the project's continuation store, so the same
evidence after the host's own process restarted, or after the session resumed, adds no second send-back. A changed
commit, a changed stage or another pull request is its own obligation and is still named. That send-back also names
the pull requests the session was told of earlier and this obligation does not supersede, by number, so one the session
stopped working on is not left with the single reminder it got, and the briefs the session issued, as the
[dispatch record](#the-dispatch-record) holds them.

### The continuation object

`lib/continuation.mjs` reads the formal workflow obligations a session still owes from the evidence the session itself
produced, as `{ kind, pr, head }`, and `review-<session>.json` in the [continuation store](handoff.md#continue) holds
the ones it was already told about, at most eight, for a day. A host that keeps that answer in its own process alone
forgets it when the process restarts. A record the hook cannot read, a refused store and a session the store cannot
name each suppress nothing: the obligation is owed again, since a missed reminder costs less than a false send-back.
Nothing is recorded on a stop a hook caused, where the check never reads the evidence, or with `github.reviewLoop`
off, where no send-back could follow. A write the disk refuses records nothing and costs no check its send-back.

Only the send-back that names the obligation records it, and it records it whichever source named the step: the turn, the
payload, or an open [`dispatch_owed`](dispatch-log.md#dispatch_owed-when-a-reviews-dispatch-step-is-printed) row. The
record then governs the obligation and not the source, in both directions: an obligation it holds is named no second
time, whichever source names that step next. The same obligation reaches one stop from the turn and the next from a row
of the log, or the other way round, so a record that bound one source alone would send a second reminder for one
obligation whenever the sources swapped places. The record is read and written on every stop where a step can be named,
including one with neither a step in the payload nor an owed row, where the turn's own step is the only source:
reading without writing would leave such a step repeatable, and writing without reading would suppress nothing.
Neither happens
on a stop a hook caused, or with the review loop off, where this check never names a step at all. The store itself is
opened only once a check asks about a step, so a stop that names none opens none.
What the source still decides is the wording the record adds, the blocked siblings and the issued
briefs below, which ride a supplied step alone. The record is read before the checks run and written by the
review-loop check itself, so a check before it in the order, such as the [announce check](#announced-work), which fires
on a host with no transcript from the turn's last message alone, ends the turn without consuming the obligation.
The stop that send-back causes does not name it either, for two reasons that are about a caused stop rather than about
this obligation: a caused stop runs a check only where the turn's own transcript shows which check already sent it back
([send-backs per turn](#send-backs-per-turn)), so on a host that writes none, or with no transcript to read, no check
runs on it at all; and this check names no review step on a caused stop even where one does run.
What that leaves is an obligation nothing has consumed, and no promise that anything names it later.
Whether it is named again depends on its source still naming it at some later settled stop, which is not guaranteed.
An open `dispatch_owed` row stays in the log, but a later settled stop reads that log only when nothing it is given
names a step still pending, and once the record is full that read still happens and withholds every row it finds, so
the row is a source that outlives the turn rather than a reread any stop promises.
A step only the turn held is gone once a new turn begins, and a step only the payload held returns only while the host
still supplies it.
A session that replies again after the announce send-back and goes idle inside that turn may also reach no further
stop at all until something wakes it.
So the obligation is not consumed, and it may still never be named: that is what telling checks apart by their own
send-backs costs, and it is why the row, which outlives the turn, is the source that survives this.
The host's own answer ([OpenCode](providers/opencode.md#hooks)) and this record hold
together; the record backs that answer across a restart rather than replacing it.

A send-back a new obligation earns names the blocked siblings beside it: one entry a pull request, each as the session
was last told of it, oldest mention first, and never the pull request of the step itself, whose later stage or commit
supersedes its own earlier entry. Only numbers are named, no commit and no stage, and nothing is recorded for a sibling,
which is in the record already. No settlement signal exists to read, so none of them is known to be unfinished and the
sentence asks for the same recheck of each rather than calling it open. A sibling adds no send-back of its own: an
obligation already recorded reaches the check as null, so a stop with nothing new owed stays quiet.

The order that sentence claims is the order the session was told, and nothing else: no dispatch is recorded, so two
children whose results reach the root in the opposite order to their dispatch are named in the order their results
arrived, which is neither the order they were dispatched in nor the order of their numbers. A result that arrives a
second time names nothing and records nothing, so a reversed order grants no permission to dispatch anything again.

Compaction has no mechanism of its own, by decision rather than for want of an input. The record lives in the store rather than
the transcript, so it already survives a compaction that drops the review result at the source; what compaction costs is
the session's own memory of an obligation the record calls told. Reviving that memory on a compaction would have the
object raise a reminder of its own, and the rule it keeps is the opposite one: it only ever withholds a send-back
another check earned, and adds none, so every announcement a session reads here is one of the existing checks'. No
compaction boundary reaches this hook either, but that is a second fact rather than the reason this behaviour is absent,
which is a rule the object keeps and not an input it lacks. The blocked siblings cover the case instead: the next
obligation's send-back names the earlier pull requests again, so a session that forgot one reads it a second time.

The object holds no owner. Discharging a review obligation needs an agent dispatch, and a session cannot dispatch an
agent inside its own cycle on every host, so an obligation such a session cannot discharge itself still reaches a
coordinator by hand. A child's obligation stays out for want of evidence: it needs a `SubagentStop` payload a default
install supplies on no host here.

Cancellation is a limit of the evidence, and names the input it waits for. Nothing that reaches this hook says a
recorded obligation ended, by cancellation or otherwise: the record is written when the session is told of one, and
nothing takes an entry out again — it leaves with the day the store sweeps it on, or when a ninth obligation pushes it
past the cap. The payload's work in flight answers for no part of it. On OpenCode the idle event's entries carry a
`kind` and no status of their own ([payload fields](providers/opencode.md#payload-fields)), and each reads as `running`
because the host lists only work that still runs, so an entry that has left the list names no outcome and a cancelled
one reads exactly as a finished one; and nothing keys an entry to an obligation in any case, since the record keys
nothing to a dispatch. The input it waits for is an end payload that names the obligation it ends, by pull request and
commit, rather than the task it ran as. Until there is one, a cancelled obligation stays on the list and is named again
as a blocked sibling above rather than being dropped. That is the safe direction, and why it is acceptable here: this
record keeps a session from hearing one reminder twice, and deciding that work it cannot see is finished is no part of
its job.

### The dispatch record

`dispatch-<session>.json` in the same store holds the dispatches a session was already told about, at most eight, for a
day, each `{ child, marker }`: the child session, and the absolute path of the handoff file the brief told it to write.
It answers what the parent otherwise forgets. A compaction drops the dispatch out of the transcript, a restart empties
the host's own launch map, and the Stop payload carries no dispatch of its own, so a session that compacted knows that
it dispatched and not what it issued, and can neither read the file nor retire the work a newer brief superseded.

The record is read and written by exactly the rules of the obligation above. It is written only by the branch of the
review-loop check that names it, so a send-back by a check before it leaves the dispatch pending for the next idle; a
record the hook cannot read, a refused store and a write the disk refuses each name the dispatch again rather than
hiding it, and cost no other check its send-back. Nothing is read or recorded on a stop a hook caused, on a stop whose
payload names no review step, or with `github.reviewLoop` off: the sentence rides the send-back that step earns and
raises none of its own. The sentence names every dispatch of the payload the session has not been told of, and every
earlier one the payload is not itself, by child and handoff file together, one entry a child, as the session was last
told of it, oldest first, and asks the session to read each file and retire the work a newer brief superseded. A session
may dispatch twice before it settles, and the later brief does not retire the earlier one's work, so a payload names as
many dispatches as the session made and one send-back names them all. Only the dispatches that payload brought are
recorded; the earlier ones are in the record already. Nothing but those two fields reaches the store: no prompt, role,
repository or report text.

A brief is replaced by resuming the child that already has one, so a replacement reaches the sentence as a second
dispatch of that child and the file it superseded is named beside it rather than dropping out with the child. The
sentence then adds that the resume replaced neither the handoff file the child's own launch named nor the work owed at
that file, and asks the session to retire the superseded work by name and give the replacement work a fresh child: on
OpenCode the child keeps the markers of its original launch and no later brief adds one, so a parent waiting on the
replacement file would wait on a file that child can no longer be asked to write. A file that was never written reports
nothing, and nothing here reads either file, so an interrupted correction leaves its work owed rather than settled.

On OpenCode the bridge parses the `Handoff file:` marker out of the prompt the dispatcher itself wrote, keeps the
dispatches of each root session, oldest first, at most the eight the record holds, and supplies them on that root's next
settled idle as `dispatch_evidence` ([provider page](providers/opencode.md#hooks)). A `subagent` call that resumes a
child is one of them, since that is how a brief is replaced; what the child itself may write stays what its original
launch named ([its markers](providers/opencode.md#hooks)). It removes none of them at an idle:
the record, not that map, keeps a brief from being named twice, so one a send-back never reached is still named at the
next idle. The map is kept whether or not the session guards are on, since the record is the root's own. The sentence
rides the review step's send-back, and that step is read from the root's latest turn, which on OpenCode may begin at the
`synthetic` message carrying a child's result: a root that dispatched and then ran the review loop in the turn a
child's result woke is exactly this case ([live](providers/opencode.md#hooks)).
`node scripts/opencode-brief-retirement-proof.mjs` runs the path on the installed plugin and a real CLI, from the launch
and the resume through `aidrian pr review` to the reason OpenCode delivered to the model.

A parent's receipt of a child's report needs no record: the child's own stop names it. On OpenCode that stop reaches
`hook-subagent-stop.mjs` with the root as `session_id` and the child as `agent_id`, but only where
[`sessionGuards`](providers/opencode.md#limits) is on, so a default install observes no receipt and an opt-in one does.

A receipt, that the parent took in a given child's result, needs that same payload.
`capabilities.wakesOnChildReport` ([the adapter's fields](providers/adding-a-host.md#the-adapters-fields)) says only that a report of
one of its task types wakes the parent and starts it again, as a standing property of the host; it never says that this
child's result reached this parent. The root's own stop carries the task ids and statuses under `background_tasks` and
one assistant message, and neither of those names the result the turn consumed. The missing signal is a child-end
payload that names both the child and the root it reports to, which on OpenCode means the child `Stop` route that only
`sessionGuards` turns on ([its limits](providers/opencode.md#limits)).

A progress-only reply after a background task ended reaches the hook only as far as that one message goes. On a host
with no transcript it is the whole text the hook has (`last_assistant_message`), so the hook can tell that no task of
the payload still runs and read the last paragraph of the reply, and it cannot tell a report of progress from a report
of completion: that needs the child's result, which it never sees. The [announce check](#announced-work) covers what is
left of the case from the same message: a progress-only reply that announces no work ends the turn, and one that
announces the next step and stops is sent back to do it.

## Judge-brief check

When the main session ends a settled turn and the dispatch log holds an open
[`judge_brief`](dispatch-log.md#judge_brief-when-a-residual-judges-brief-is-issued) row of that session, and config.json
[`github.judgeBrief`](config.md#keys) is `"on"`, the default, the Stop hook sends it back once
(`lib/stop-judge-brief.mjs`). `aidrian pr file-residuals <PR> --brief` reserves the one judge of a pull request head and
writes that row before it prints the brief — outside a confined issue session, which writes none until the dispatch, as
the last point below states — so a session that reserved the judge and never dispatched it stalls with its
own record on disk and nothing reading it, and [the residual floor](config.md#the-residual-floor) makes the stall
irreversible: the head's one judge is spent the moment the mark is taken, even on a failed append.

The reason names the pull request and the head read out of the row's `brief_mark`, and asks the session to recheck that
head in the machine's own review record first. Where the reservation is printed, it asks for one fresh judge dispatched
from the session's main thread, in the foreground, with that brief's own prompt exactly as the command printed it —
never re-rendered, re-run or reconstructed, since a prompt whose sha256 differs by one byte proves no judge for that
head and the command prints that brief no second time — and never a second judge. Where the reservation is unprinted, it
names running `aidrian pr file-residuals <PR> --brief --head <the reserved head>` again from the same session, with
`--security` where the reservation is the security judge's. The head is bound in that command because `--brief`
without it takes the head the forge gives for the pull request, so a push since the reservation would move the retry
onto the new head and spend that head's own one judge. Where the command refuses the head as no commit SHA, the
repository hashes its commits with sha256, which `aidrian pr file-residuals` cannot read at all — it refuses such a
head passed to it, and refuses the pull request's own head when it reads it (`review/state.mjs` `SHA_REF`, applied in
`review/delegation.mjs` `readCurrent`) — so no retry reaches that reservation, dropping `--head` recovers nothing, and
the reminder ends the turn there instead. Where the printed brief is no longer at hand in the session, where the judge
already ran, where the record holds its verdict, or where the Human took the pull request from here, the exit it names
is ending the turn again and leaving it to the Human. It never asks for the `pr-review-loop` skill, which it names only
to rule out, and it asserts neither that a brief was printed nor that a judge is owed a dispatch: the row is appended
before the command saves the reservation as `printed`, and that save can refuse, so the row proves a reservation and
nothing more. What the reader cannot tell apart, and why it reads no review record to tell them, is on
[the row's own page](dispatch-log.md#judge_brief-when-a-residual-judges-brief-is-issued), with the bounded read and the
fail-open list.

- **Its switch is asked before any read.** `judgeBriefDue` is `github.judgeBrief` `"on"` together with the host
  adapter's [`judgeDispatch`](providers/adding-a-host.md#the-adapters-fields), and the hook asks it before it reads the log's window, opens the
  [continuation store](handoff.md#continue) or makes any git call, so with `"off"` this check reads nothing: no log
  read, no store open and no git call of its own. It does not make the stop read-free, and no pair of switches does.
  The [review-loop check](#review-loop-check) reads the same bounded window for its own
  [`dispatch_owed`](dispatch-log.md#dispatch_owed-when-a-reviews-dispatch-step-is-printed) row under
  [`github.reviewLoop`](config.md#keys) `"auto"`, the default, and opens the same store, and the two share one window
  read a stop, so turning this switch off removes this check's read and never that one. The dual opt-out is this
  switch `"off"` with `github.reviewLoop` `"ask"` — that key's own off state, since it takes `"ask"` or `"auto"` and no
  `"off"` at all — and what it bounds is the two obligation reads: such a stop still loads the configuration, may read
  the transcript, and can open this same [continuation store](handoff.md#continue) for the
  [terminal hand-over](handoff.md#replacing-the-terminal). The
  capability half is the one `aidrian pr file-residuals --brief` is itself gated on: that command refuses before it
  reserves anything or writes a row unless the host declares `judgeDispatch`, so a host without it can hold no
  `judge_brief` row of its own session and a check due there would read the log for a reminder that can never fire.
  It also carries the owed read's closure reason, since `judgeDispatch` is the hook writing a `dispatch` row with the
  host's own agent id and so implies `dispatchRows`: narrowing the gate to it loses no coverage and leaves the check
  due only where a brief can exist. So it reaches **Claude Code alone**, the one adapter that declares it — on
  [OpenCode](providers/opencode.md#hooks), which declares `dispatchRows` and not this, and on
  [Codex](providers/codex.md#no-dispatch-rows-so-no-owed-review-reminder), which declares neither, the check is not
  due and the brief cannot be issued in the first place. The key takes `"on"` or `"off"` and
  no `"ask"`, where its neighbours `markReady` and `reviewLoop` take `"ask"` or `"auto"` and no `"off"`; an invalid
  value falls back to the default, so a value from the wrong row leaves the check on.
- **Its source.** An open row of the stopping session, read by `judgeBriefObligation` (`lib/dispatch-owed.mjs`) beside
  the reader of [`dispatch_owed`](dispatch-log.md#dispatch_owed-when-a-reviews-dispatch-step-is-printed) and by the same
  rules, from one bounded window of the log's tail that the two readers share, so adding this check adds no second read
  to a stop and no read at all to a stop where neither is due. It answers the three fields the continuation store
  validates, `kind`, `pr` and `head`, with no repository name, no mark and no text, so nothing a row carries reaches the
  model as words. It reads the review record, the forge and the transcript not at all.
- **Its own note.** The obligation is recorded in `judge-<session>.json`, beside the review and dispatch notes of the
  same [continuation store](#the-continuation-object), at most eight for a day, and each note's cap is counted on its
  own: a session full of judge obligations still hears the review-loop check's reminder, and a session full of review
  obligations still hears this one. A shared note would let either obligation starve the other, since the hook stops
  each read at its own note's cap.
- **One send-back an obligation.** The record, not the log, bounds it: a second settled stop on an unchanged log is
  silent, and a changed head or another pull request is its own obligation. A note the hook cannot read, a refused store
  and a write the disk refuses each leave the obligation owed rather than costing the turn its send-back.
- **Its place in the order.** After the [review-loop check](#review-loop-check) and before the
  [merge hand-back check](#merge-hand-back-check): both are work the run still owes, and where both are owed the earlier
  workflow step is named first, with this reminder following at the next settled stop — settled, because the stop a
  send-back causes is hook-caused and this check never fires on one. A check before it ends the turn and
  leaves the obligation owed, exactly as the [continuation object](#the-continuation-object) describes for the review
  obligation. It never fires on a stop a hook caused, and its send-back is no review step, so a host that keeps a
  once-a-turn review map does not commit that map on it (`lib/stop-review-loop.mjs` `reviewStepTold`).
- **It fails open.** Whatever the read cannot stand behind yields no obligation and the stop goes on: a hook never
  breaks a session, so a missed reminder is the direction every failed read takes.
- **A confined issue session reaches it only once that session attempts the dispatch.** The reminder rests on a row
  existing, and in a [project run](config.md#project-run)'s confined issue session the sandbox never lets the command
  write the dispatch log: there `--brief` reserves the judge and prints the brief with no row at all, and the row is
  written instead by the hook before the Agent call, when the session dispatches the judge
  (`lib/review/judge-row.mjs`, [the row's page](dispatch-log.md#judge_brief-when-a-residual-judges-brief-is-issued),
  [the writer path](config.md#the-residual-floor)). So in that one mode the case this check exists for — a brief
  printed and the judge never dispatched — leaves nothing to read, and the check is silent. What still holds there is
  the floor itself: a log with no row for that head proves no judge, so the verdict cannot be passed off as recorded
  and the Human decides. Everywhere else the command writes the row when it reserves, before it prints, and the check
  covers exactly that stall.

## Merge hand-back check

When the main session ends a turn in which [`aidrian pr auto-merge`](config.md#auto-merge) refused a pull request because
it changes a path the gate never merges, and no report of the turn hands that pull request to the Human, the Stop hook
sends it back once (`lib/stop-handback.mjs` `mergeHandBack`). The gate stopped at its path check, before its author,
comment, and review checks, so the pull request waits for the Human's review and merge, and a report that ended on
"ready, not merged" left the Human to find that out. The agent adds the item the `pr-auto-merge` skill's step 2 gives,
`needs your review and merge: #<n> touches <path>, which auto-merge never merges`, with the Human's name in place of
"your", and a rating. It sends a turn back at most once a refusal ([Send-backs per turn](#send-backs-per-turn)).
It runs on the stop that ends a continuation another check started too, such as the review loop a direct run runs after
the review-loop check sends it back, where `pr-auto-merge` refuses the pull request; a refusal that send-back held off,
earlier in the turn, is read there as well.

- A refusal counts when the gate's line reads `auto-merge off for #<n>: it changes "<path>", …`, or its `--json` object
  has `effective` false, `reason` `"paths"`, and a `why` of that shape: a guarded path, a policy file, a file the gate
  reads its policy from, the release script, a knowledge doc the start hook loads, or a file outside the project's folder.
  A refusal for a rename whose old path cannot be told, a file count, or any other reason names no path and does not count.
  Only that first line, or the object's own `reason` and `why`, is read: the other refusals the gate lists after it, or in
  `others` ([When it is on](config.md#when-it-is-on)), are no refusal to hand over by themselves.
- The gate counts only as a Bash call that runs `aidrian pr auto-merge`, by any path to aidrian. Its verdicts are read
  in order, each for the next gate command that could print it: one given that pull request, or one given none, which
  reads the current branch's. Fewer verdicts than gate commands count, as in `aidrian pr auto-merge && aidrian pr
  auto-merge 58`, where the first refusal exits 1 and the second gate never runs. Two gates on one pull request, a
  retry, print two verdicts, and the later one stands. A verdict no gate is left for is another command's: one for a
  pull request no gate names is dropped; one a gate could have printed drops that pull request's verdicts, or every
  verdict when a gate was given none. It is read after the lines that quote the command are dropped, as a refusal
  quoting it shows: a line holding the whole command or its first line, or equal, trimmed, to another of its lines.
  An `echo` of the line, an error exit with no verdict, and a path that holds the command text count as no gate run.
- The last gate run or merge of each pull request in the turn counts: a later run that passed, or refused for another
  reason, and a `gh pr merge` of that pull request whose result is no error clear an earlier refusal. `gh pr merge` with
  `--help`, `-h`, `--auto`, or `--disable-auto` merges nothing and clears nothing. gh reads the last `--auto` and the last
  `--disable-auto` only when every word is written out, as the merge guard does ([Bash rules](#bash-rules)): one with a
  false value, as in `--auto --auto=false`, merges, and a command with a word the shell fills in, as `gh pr merge 401 "$X"`
  or `--disable-auto=false --body "$B"`, counts as a toggle. A merge with no target, or one this
  cannot read as a number, counts for the number gh printed in its `merged pull request` line; gh prints that line on a
  terminal only, so one that printed no number clears a refusal only when it is the one refusal that stands then.
  A merge in a call that ended in error clears nothing. Unlike a filing or a push ([below](#merge-hand-back-route)),
  a merge is read by the whole call's exit, not each command's, so a fallback that succeeds after a failed merge, as in
  `gh pr merge 12 || echo failed`, clears the refusal: an accepted residual that can only clear a refusal, never raise one.
- The turn is the one the [review-loop check](#review-loop-check) reads: since the Human's last prompt. A refusal before
  the Human last wrote never counts. A host with no transcript reads its rows since the last stop that judged them
  instead ([below](#merge-hand-back-no-transcript)).
- The item counts in any reply of the main session after the refusal in the turn, or in the final message, as an item of
  a list addressed to the Human, as the [hand-back check](#hand-back-check) reads one. It holds the pull request as `#<n>`,
  `/pull/<n>`, `PR <n>`, or `pull request <n>`, with no digit after it; the path as the gate quoted it, or as the reason
  quotes it, or its first 200 characters when longer; and one of the hand-back check's ratings. The wording is not
  matched, so the named form passes. A sentence outside such a list does not. A wake, such as a task notification,
  does not start a new turn, so a report before it still counts, and a short reply after it with no item before it is
  sent back.
- It asks once per refusal: a refusal that one of its own send-backs after it names is not asked for again.
  A session no Human types into, woken only by other sessions' messages and task notifications, has one turn that spans every reply.
  There an item added in a form the check does not read was asked for again on every later stop.
  A later refusal of the same pull request is a new one, and is asked for, on the stop that ends the continuation its send-back started too.
- With several pull requests refused and not handed over, the one send-back names each, with its path, and asks for
  one item per pull request: after it the check is spent for each of them.
- The path is branch text. The reason quotes it as one JSON string that holds printable ASCII alone, every other
  character and `<`, `>`, and the backtick written `\uXXXX`, cut at 200 characters, and calls it data.
- A background task still running holds it, and so does a stop with no final message. The announce and review-loop
  checks are not held that way: this one is about the report the Human reads, which a later stop can still carry.
- It has no switch and follows no `github.reviewLoop` setting. The transcript is parsed for it only when it holds a
  refusal as the gate prints it, or a `route` of kind `file-residuals` or `file-findings`.
- A subagent's calls are not read, so a gate an `orchestrator` runs is its own report's to hand over.

<a id="merge-hand-back-route"></a>**A filing route not taken.** The same check sends back, once a pull request, a turn
whose gate refused under `--json` with a `route` of kind `file-residuals` or `file-findings`, which files what holds the
merge, when the turn after that refusal neither ran that filing nor pushed. Such a session handed the Human a
merge it could still clear. The reason names the route's command, built from the route's checked fields alone (its
kind, the pull request's number, `--security`, an owner/name `--repo`, and a full-SHA `--head`) and never copied from
the output, since a call's output can hold another command's line. A `--repo` that is no owner/name gives no route.
The route counts only from a call that runs one command alone, an `aidrian pr auto-merge` with `--check` and `--json`
whose output goes to no file. Its verdict must be for the pull request that command named; the repository comes from
the gate's own JSON. Any other call's refusal keeps no route: it leaves an earlier route standing, and its send-back
recommends no filing.
It also names the rule it keeps:
the `orchestration` skill's `references/review-rules.md` § Disposition actions, where fixing and another round, or the
filing route, come first and the hand-over last.

- **The filing** is `aidrian pr file-residuals` or `aidrian pr file-findings` of the route's kind and pull request, of its
  class (`--security` or not, for residuals), and in its repository. With no `--repo`, that is a route whose command
  names none; with one, the gate's `repo`. A `--repo` the shell fills in matches none.
- **A push** is git's subcommand past its global options that updates a remote. `git log -- push`, `git --version push`,
  and a push with `--dry-run`, `-n`, or `--help` are none.
- **Either counts only when the call's success shows it ran and succeeded:** no error, no background launch, and a
  line of one command or commands joined by `&&`. Under `||`, `;`, a pipe, a subshell, a substitution, or `!`, a later
  command can decide the exit, so such a line credits nothing and the reminder stays. Nor does a command that can
  succeed without running, such as `command -v git push` or one behind `flock -n -E 0`. A push before the gate in one call
  is no fix after that gate's refusal.
- **Other ends:** a later `--json` answer or pass of the gate with no route, a merge of that pull request, a merge of no
  known pull request while it is the one route open, and this check's own send-back naming it. A refusal printed plain
  carries no route, so it leaves the route standing.

A path refusal of the turn is asked for first; once each is handed over or sent back, a route still not taken is asked for.

<a id="merge-hand-back-no-transcript"></a>**On a host with no transcript.**
On Claude Code it folds the turn from the transcript (`lib/transcript-actions.mjs` `turnActions`).
On a host whose adapter declares no transcript, today Codex and OpenCode, it reads the dispatch log's
[`call_actions`](dispatch-log.md#call_actions-what-a-shell-call-did-for-the-merge-hand-back-check) rows instead: the
Bash hook writes one for each shell call of the main session, in the project of the call's folder, with the same
actions the fold would give that call, and both the path refusal and the filing route are read from them. The turn
there is every row appended since the last settled stop that ran this check read the log: that stop writes where its
read stopped, the log file and the byte offset, as a watermark, never a time, so a row appended after the read waits for
the next settled stop, while it is still in the active log and in the last 512 KiB of it that a stop reads (when the log is over 512 KiB, a row that
begins exactly at that tail's first byte is dropped, and a log truncated in place that regrew to or past the watermark before that read skips the rows below it), whatever it is stamped, before, equal to or after the rows the read held, since the Bash hook
stamps a row before it appends it; each batch is judged once, whether the report handed it over or the stop sent it
back, and an older stop that overlaps a newer one of the session judges nothing and keeps the newer watermark when that
watermark is already written as it reads the note, which it reads against a time taken just before that read and judges
against the file and the time of its own read of the log, so neither a later clock nor a rotation after both reads
undoes it, while a watermark past its read that was written before that read began is a file truncated since, and a
reset, even if the file grows back past the offset after that short read; a log truncated in place that regrew to or
past the offset before the next stop's read looks untouched, and its fresh rows below the offset are skipped, a missed
send-back; a watermark written in the instant before the note read, or across a rotation or truncation between the two
reads, or a pre-truncation note whose stop took its clock late, can still be misread, a repeated or a missed send-back;
a newer stop that writes its watermark between the older one's read
of the note and its write is overwritten, so the rows between them are judged once more at the next settled stop, a
repeated send-back and never a missed one; a
row a stop never judged, because an earlier check sent it back first, a hook caused it, or a background task held it, is
judged at the next settled stop while it is still in the active log and its last 512 KiB, past the tail's first row when the log is over 512 KiB, and above the watermark of a log truncated in place that regrew past it before that read:
the stop never reads the
rotated part or anything before that tail, so a row the log rotated out, or pushed out of the tail, before any stop read
it is never judged.
A filing or a push is credited as on the transcript path: only when the host reports the call's exit as zero and the
line is one whose exit shows each command ran and succeeded ([above](#merge-hand-back-route)).
The limits this accepts: the stop retires the whole batch whatever the check reported. Every path refusal the report
left out goes back in one reason, but a filing route goes back only when no path refusal is missing, and then only the
first, so with three routes outstanding the stop reports the first and retires the other two; a batch whose final
message is blank retires unsent; a continuation a hook caused can
finish unchecked, its refusal waiting for a later settled stop of the day; a shell `workdir` in another project files the
row in that project's log, which this session's stop never reads; and a merge is credited by the whole call's exit, so
`gh pr merge 12 || echo failed` clears its refusal. OpenCode is verified live on 2.7.0 with a scripted model
(`scripts/opencode-stop-proof.mjs --handback`). Codex is reached by the same row, by payload fixture only, not live.
Codex reports no exit for a shell call, so there a merge, a filing or a push is never credited: none clears a refusal or
a route, and only a later gate answer does. With telemetry off the row is never written, and the check is silent there.
It runs after the review-loop check and before the hand-back check, since its item carries the rating that check asks for;
the hand-back check still reads the report that adds the item.

## Hand-back check

When the main session ends a turn on a message that lists items for the Human and any item says nothing of how critical
it is, the Stop hook sends it back once (`lib/stop-handback.mjs`). Such a list once handed the Human work no agent had
tried. The agent tries each item first, through its owner, and keeps only real blocks that only the Human can clear,
such as a permission, a credential, or a product decision. Each block that stays says what is needed, why no agent can
do it, and how critical it is. It sends a turn back at most once ([Send-backs per turn](#send-backs-per-turn)).

- A list counts when a label addressed to the Human comes before it: a heading, a bold line, or a line that ends in a colon,
  such as "For Adrian", "Needs the Human", "Open items for the user", "Waiting on Adrian", or "Adrian's to-do", where the
  Human is the name from [names](config.md#names), "the Human", "the user", or "you". Text after the label's colon is an item too.
  A run of emoji a label or its line opens with, such as "🙋", a flag, or a keycap, is not part of it.
  So "### 🙋 For the Human", "**🙋 For Adrian**", and "🙋 **Needs Adrian:**" read.
  The label is tried as written, then without one more whole emoji at a time, so a configured name such as "⭐ Adrian" matches, even behind "🙋".
  Past the first 8 emoji, only the whole run is dropped.
  Nothing else is dropped: a quoted (`>`) line is no label, and a name that opens with a digit, such as "7 of 9", is matched whole.
- An item is a top-level list entry with its continuation lines. The list ends at a heading, or at a paragraph after a blank line
  that is neither an entry nor indented under one.
- A fenced code block, read as the pull request body rule reads one (`lib/markdown-sections.mjs`), is skipped:
  a Markdown example the message quotes is not work handed back, and a code block inside an item does not end its list.
- An item counts as rated when it holds one of blocking, blocker, critical, high, medium, or low, in any case.

With no such item, the same check sends back once a question for the Human about the scope of the change at hand,
one whose text up to its `?` names this pull request, the same one, or this branch, in a paragraph with a line that
opens, past markup, with a recommendation of yes: "Recommended: yes", "**Recommendation:** yes", or "Yes (recommended)".
A line that opens otherwise, such as "Not recommended: yes" or "No (recommended). Yes would grow the change.", is none. A paragraph is the lines
between blank lines, as a quoted "Decision needed" block is one; two questions in one paragraph share its recommendation,
the accepted residual of a send-back made once a turn. The reason quotes the question as data. The AI once asked whether to
add a missing check to the pull request that fixed the bug class the check guards, and the Human answered that it should
not have to ask. Work the authorized scope already covers is done there, through its owner; a decision that still needs
the Human's approval, such as a product behavior or a cost the scope did not plan, is asked again as a real choice, with
no recommended yes. The question tool's hook
refuses the same question asked there, as the rule `ask-scope`, when an option's own label recommends yes, such as
"Yes (Recommended)"; a description is not read.

In a session the background handoff route started and no Human typed into since, this reason and the
[merge hand-back check](#merge-hand-back-check)'s add one sentence: nobody may read the report, so each item that stays
also goes in the [lesson inbox](lessons.md), where the maintainer's triage finds it. A final message there whose items are
all rated, which passes elsewhere, is sent back once for that alone, as this check's one send-back of the turn. There the
merge hand-back check sends each refusal back once, even when the report already hands it over.
A project run's issue session is left out: its result reaches the run's driver, which reports it.

The announce, review-loop, judge-brief, and merge hand-back checks run first; a stop any of them sends back is checked here at the
stop that ends its continuation, unless this check sent the turn back already.

## Send-backs per turn

The announce, review-loop, judge-brief, and hand-back checks each send a turn back at most once, and the merge hand-back check once a refusal.
Claude Code marks every stop after a turn's first send-back with `stop_hook_active: true`, and writes each send-back's
reason into the transcript as a `user` entry marked `isMeta` whose text starts `Stop hook feedback:`
(`lib/transcript-actions.mjs` `turnActions`). On such a stop the hook runs the checks that have not sent the turn back yet,
when the turn's last send-back is one of theirs.
The merge hand-back check runs on it even after its own send-back, and asks only for a refusal no send-back of its own named.
A send-back is a check's when a line of it starts with that check's
reason's fixed opening, after `Stop hook feedback:` or the `[<command>]: ` the host writes before a reason, when it
writes one. Text a reason quotes, such as a pull request's path or an item of the report, sits inside its one line,
so it marks no check. So the stop that ends the continuation one check
started still checks its report: after the review-loop check sends a direct run back to run `pr-review-loop`, a path
refusal by `aidrian pr auto-merge` that the continuation's report leaves out is sent back, and so is an unrated item for
the Human; after the announce check, a draft the continuation opens with no review is sent back.
A stop whose last send-back is another hook's, the session-length reminder's, or the [result hold](config.md#project-run)'s,
which runs only on a stop no hook sent back, a transcript that shows none, a payload
without `stop_hook_active`, and Codex, whose rollout is not read, run none. Each send-back is in the transcript by the
next stop, so a chain of stops gets at most four from the other checks, and one from the merge hand-back check per refusal a new gate run printed.
Nothing can loop.

## Session length

Two hooks weigh what continuing the main session costs against a fresh session started from a handoff brief.
[handoff.md](handoff.md) has the cost model, its re-arming rule, and the config.

- When the main session ends a turn, the Stop hook reads its usage history, on Claude Code its transcript.
  Once each call costs `session.handoff.costRatio`
  times what it would in a fresh session, or the context passes the optional `maxTokens` ceiling, it sends the agent back
  for one more turn, on the cost trigger with the ratio and the calls a handoff needs to pay back. The agent judges first whether a handoff
  is worth it, and may end the turn without a word; otherwise it asks the Human (`ask`) or writes the brief (`auto`).
  It fires once, then again once the ratio doubles in `ask` mode, or climbs a step of `max(costRatio − 1, 1)` in `auto`:
  a marker in the hooks' counts folder, `<state root>/hook-counts`, holds the ratio of the last firing, and a compaction
  resets it. A firing on `maxTokens` alone names the context only, with no ratio and no payback, and fires again at the
  next doubling of `maxTokens` the context has not yet reached.
- A host declaring `capabilities.contextSample` can supply the current context size when no complete usage
  history is available. `maxTokens` applies, and the cost ratio too when the first call's context is known, saved by
  an earlier complete read or sent with the sample ([handoff.md](handoff.md)). The ceiling doubles after a firing,
  skipping thresholds already reached. A new completed compaction ID resets the ceiling and the cost backoff; a missing
  ID retains the last known one. The sample supplies no conversation, resume measurement, spend figure or compaction count.
- When the Human approves a plan (Claude Code's `ExitPlanMode`), the plan hook tells the agent to offer the same handoff
  before its first build step, from halfway to `costRatio`: a cost ratio of 1.5 by default. With `maxTokens` set, it
  also offers once the context reaches half of `maxTokens`, whatever the ratio.
- Both word the handoff for the [continue route](handoff.md#continue) the session's host can do. With `clear`, `auto`
  runs the `session-handoff` skill, whose continue step arms the continuation, and ends the turn, and `ask` names what a
  handoff then takes from the Human. With `background`, `auto` does the same and says a new session goes on in the
  background while this one does nothing more, and a Human who is not watching is no reason to skip it; `ask` says
  nothing is typed, and still counts a Human who is not watching. A background route this machine or the base branch
  has not turned on is worded as the clear route the gate falls back to, read only on a stop that fires.
  With `compact`, `auto` does the same and carries the host's own phrase, as `ask` does, and a Human who is not watching
  is no reason to skip it either. On OpenCode that phrase names the prerequisite: the machine's managed service, never a
  session started with `--standalone` or `--server`. `auto` ends the turn only when the continue step prints
  `continue: compact`. On a `continue: none` it sends the agent to the `session-handoff` skill's continue step, which
  ends the turn when the session may still compact or another session may own the work. On any other nobody would
  resume an ended turn: the agent says so in one line and keeps working, or builds, in the same turn.
  With `none`, or a route the host does not list, the text is as above.
- Neither asks for a handoff when the session's chain is at the `maxChain` of every route the gate could take, which
  the gate would continue by no route: they read the gate's own check ([At the chain cap](handoff.md#the-reminder)), and the Stop hook records the
  firing without sending the turn back.
- Both price a fresh session with this project's resume tokens, and the Stop hook records a sample for each session
  that resumed from a brief, once, at its first stop after its first edit or dispatch, in any `mode`, from a Claude Code
  transcript only ([Resume tokens](handoff.md#resume-tokens)).

Which host runs which is [handoff.md's table](handoff.md): Claude Code runs both from its transcript; OpenCode runs the
reminder at a root idle that ends on a reply finished with `stop` or at its output limit, with its tokens, from the
running service's history when its final projected row (the reader omits user messages and pending replies) is
that reply, which gives it the cost ratio too, and from a context sample of that reply, where `maxTokens` applies and
the cost ratio too once the first call's context is known ([handoff.md](handoff.md)),
whenever that read answers nothing or a compaction boundary or another call follows that reply; an idle that ends any
other way gets neither ([provider page](providers/opencode.md#the-usage-read-over-the-service)),
and has no plan offer; Codex runs neither. OpenCode samples at root idle only, so a turn that compacts
mid-turn and reaches idle below `maxTokens` is not reminded by the token trigger. The cost ratio needs a complete usage
history or a context sample with the first call's context, and recording a resume sample needs a Claude Code transcript; with OpenCode's usage
history, Stop prices a resume at a set `resumeTokens` without reading the samples; otherwise at the median of the
eligible samples Claude Code saved for the project, once there are 5 or more; otherwise at 44,000
([Resume tokens](handoff.md#resume-tokens)); a context sample is priced at the same value. A context sample with no
first call's context gives only the ceiling, so at the default `maxTokens` of 0 it never reminds.
A subagent, a payload with neither a usage history nor a context sample, or one without `stop_hook_active`
does nothing.

## Session ledger

After a Bash command, `scripts/hook-bash-post.mjs` appends a row to the session's pull request ledger,
`<state>/sessions/<session id>/prs.jsonl`, for each pull request the command created, pushed a branch of, or acted on.
`aidrian session snapshot` reads it, as display data only: no hook, gate, skill, or agent decides anything from it.
A subagent's call carries its parent's session id, so a dispatched slice lands in the same ledger, with its `agentId`.

A row is `{ at, agentId, kind, forge, host, path, number, branch, cwd }`, and never a link, command text, or output.
`forge` is the forge adapter's `id`, `host` and `path` the repository as `repoIdentity` reads it, or `remoteIdentity` for a remote's URL, and `cwd` the folder
the call ran in. A row is written only for a host the adapter declares (`hosts`, github.com today), and only when the
adapter's `changeRef` takes its fields: a path of exactly `owner/name`, a positive number, and a branch that passes
git's ref-name rules within 255 bytes and holds no hidden character. `cwd` is absolute, within 1,024 bytes, with no
hidden character: none of the Unicode categories Cc, Cf, Zl, Zp, and Cs (`lib/hidden-text.mjs`, the pattern the
snapshot's `displayText` removes). One call writes at most 32 rows and has git read at most 8 folders.

| Kind | From | Its repository and pull request |
| --- | --- | --- |
| `created` | `gh pr create`, never with `--dry-run` in any spelling, `--dry-run=false` included, which may create nothing, nor with a word that may spread into several, such as `"${opts[@]}"` or `"$@"`, which may hide one | A line of the output, from its last 64 KB, that is exactly a pull request link. Its repository must be the one `-R` or `GH_REPO` names, else one of the repositories the remotes of the call's folder name, so a fork's pull request on its parent records the parent and an echoed link of another repository records nothing. The output is read only when `gh pr create` is the line's one command, after a leading `cd` or bare variable assignments, with no other command that could print, so `git -C <folder> status; gh pr create` records no number: a `cat` with no redirection inside a substitution, such as a heredoc body, is the one other command allowed, so `gh pr create && echo <link>` records no number either. A create with no such link, as when its output went elsewhere, records its head instead, which the snapshot resolves as it does a pushed branch, and only where nothing leaves room for doubt, so any other create records none. The host saw the line finish with exit 0: Claude Code's `PostToolUse` for a call it did not start or move to the background, OpenCode's `exitCode` for a completed call whose output it read, and never Codex, which sends no exit status. The line is one segment whose first word is `gh` as written, so the exit is its own and nothing after it moved the branch: a pipe, `\|\|`, `&&`, `&`, `!`, braces, a subshell, a `cd`, a leading assignment, and any wrapper or keyword such as `env`, `sh -c`, `xargs`, `command`, `coproc`, or `repeat` record none. It submits with no prompt, as gh does when it fills its text (`-f`, `--fill`, `--fill-first`, `--fill-verbose`) or has both a title and a body: `-t`, `--title`, `-b`, and `--body` count whatever their value, as gh counts them, and `-F` or `--body-file` only when its last value is plain text that is not empty, never one the shell fills in. It has none of `-w`, `--web`, `-e`, `--editor`, or `--recover`, in any value, since those may end with no pull request. Every option is a two-letter `-x` or a `--name`, with `=value` only for an option that takes one, since a grouped or attached short option such as `-f=T`, a value that starts with `-`, or a switch given a value such as `--fill=0` reads otherwise than gh reads it; such a create records no branch row, though a printed link still records its number. Its base is the repository `-R` or `GH_REPO` names, else the one repository on a declared host in the folder's remotes, with no key set that may give gh another head or base: `remote.<name>.push`, `branch.<name>.pushRemote`, `remote.pushDefault`, a `remote.<name>.fetch` other than the remote's default, a `push.default` other than `simple` or `current`, the `remote.<name>.gh-resolved` that `gh repo set-default` writes, or a `url.<base>.insteadOf` or `pushInsteadOf` rewrite, which gh applies and this reader does not. A head its last `-H` or `--head` names is that branch of the base, a number included; an empty or `owner:branch` head records none. With no head, gh takes the branch the current one pushes to or tracks, so the current branch is recorded only with no `-R` or `GH_REPO`, the base from the remotes, and a branch that tracks nothing or the branch of its own name. pr-write's `gh pr create --draft --base <base> --title <title> --body-file <file>` records its branch; `cd <folder> && gh pr create --fill`, `git push && gh pr create --fill`, and `gh pr create --draft` record none. Two creates of one head into different bases share that branch's ref, as its pushed rows do, and show as one |
| `pushed` | `git push` | What git itself recorded, not the command's words: each remote-tracking ref whose reflog, `<git common dir>/logs/refs/remotes/<remote>/<branch>`, ends in an `update by push` entry written within the last 60 s (`PUSH_WINDOW_MS` in `lib/git-push.mjs`) whose new commit is the HEAD commit of the call's folder, so git's own remote selection, `push.default`, `remote.<name>.push`, and refspec mapping decide the branch, and `git push origin HEAD && git switch main` records the branch pushed. The branch is the ref's path after `<remote>/`, the remote the configured one whose name, the longest, starts that path, and the repository that remote's first `remote.<name>.pushurl` when one is set, so a push to a fork records the fork and a push URL that names no repository records nothing, else its first `remote.<name>.url`. Logs older than the window by their mtime are skipped, a symlink is never followed, and only each log's last line is read, from its last 4 KB, 4,096 entries at most. A push to a URL that no remote names, a tag, a delete, and a dry run update no remote-tracking ref, and a reftable repository keeps no such log, so they record nothing, an accepted limit. Every worktree of a repository shares those logs, so the HEAD commit keeps another worktree's push out; a push of a branch other than the one checked out, such as `git push origin other`, records nothing for the same reason, also accepted, and so is a sibling worktree's push of that same commit within the window. A push an earlier call made within the window is read again, also accepted, and its repeat is left out as below |
| `touched` | `gh pr ready`, `edit`, `merge`, `checks`, `view`, `comment` | A link names its own repository. A number, a branch, or no target takes the repository `-R` or `GH_REPO` names, else the one repository on a declared host the folder's remotes name, and nothing when they name several, as in a fork checkout. No target is the folder's current branch, or the pull request gh checked out on it, as its `branch.<name>.merge` of `refs/pull/<n>/head` names, and nothing when a later command on the line runs `git checkout`, `git switch`, or `git worktree add`, since the branch is read after the line. An `owner:branch` target is that branch of the owner's repository of the same name, gh's fork |

A bare `owner/name` in `-R` or `GH_REPO` names nothing while `GH_HOST` is set, since gh then reads it on that host.
A remote whose URL git reads as a path on this machine, a `file:` URL or one with neither a scheme nor git's `host:path`
form, such as `archive/widgets`, names no repository (`remoteIdentity`, as the snapshot reads origin), so no call or
push records it.

The call's folder holds under either reading of the payload's `cwd`, the folder the line started in or the one it
ended in, which no host documents for a Bash call ([Claude Code](providers/claude-code.md)): it is the absolute folder
a leading `cd <folder> &&`, `git -C`, or `env -C` names, as `lib/shell-lex.mjs` reads it, or a leading `cd <folder>` that
`;` or a newline ends, as in `cd <folder>; gh pr create` or `cd <folder>; git push`, when the line's own text opens,
after any blank or comment lines, with spaces or tabs, `cd`, and one unquoted absolute folder of plain characters with no `.` or `..` part, then `;`, or a
newline after an optional comment, so no option, redirection, heredoc, wrapper, or other character stands in it, and that folder
is a directory the hook may search just after the call, so the `cd` cannot have failed: after a failed one the
commands ran in the folder the line started in, which no row then names; or, on a line where no command, a nested
one included, runs `cd`, `pushd`, or `popd`, plain or through `builtin`, the payload's `cwd` and any literal relative
per-command override such as `env -C ../worktree`; and
otherwise none, so the call records nothing. `cd sub && gh pr create`, `cd /gone; gh pr create`, `cd <folder> & gh pr view`,
and `git push && cd /other` record nothing.
The current branch is read with `git symbolic-ref -q HEAD`, its `refs/heads/` taken off as gh takes it.
`--short` would give `heads/<name>` when a tag shares the name.
The remotes' `url` and `pushurl`, the branches' `merge`, and the keys a create's branch row checks are read with one
`git config --get-regexp`.
On a line that runs `git push`, the git common dir is read with one `git rev-parse --git-common-dir` and the HEAD commit
with one `git rev-parse HEAD`, in that folder.
No word of the line or value of the ledger reaches git's arguments.

What may point a call at another repository records nothing: a folder, repository, or target the shell
fills in, a word it fills in unquoted anywhere in a `gh` call, since it may split into a second `-R`, a line that sets,
unsets, or empties `GH_REPO` or `GH_HOST` outside the call's own prefix, a git global option other than `-C` and plain
switches such as `--no-pager` (so `-c`, `--config-env`, `--git-dir`, and `--work-tree`), and a line that changes
`GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `GIT_NAMESPACE`, or a `GIT_CONFIG` variable, or reads a shell file into the
shell with `source` or `.`, which may set any of them.
A `url.<base>.insteadOf` rewrite in the folder's config is not applied, an accepted limit: such a remote records its
URL as written, and a create's branch row with no `-R` or `GH_REPO` records nothing under one.

The forge seam: `scripts/hook-bash-post.mjs` and `lib/session-prs.mjs` name no forge. The reading of `gh pr` calls,
`GH_REPO`, and the pull request link is GitHub's, in `lib/rules/github/session-calls.mjs`, which runs nothing; the hook
hands it to `session-prs.mjs` in a table keyed by the adapter's `id`. A later forge adds its reader under
`lib/rules/<forge id>/` ([Adding a forge](providers/adding-a-host.md#adding-a-forge)).

The output comes from the host's adapter, its `shellOutput`, never from a payload field read in shared code: Claude
Code's `stdout`, Codex's one string of output, and OpenCode's `output.output`, the text of its shell tool's result.
A response the adapter cannot read gives no `created` row of a number.
It gives the head branch row above only where the adapter's `shellRun` still reports the call finished with exit 0,
which on Claude Code needs its stdout or stderr and on OpenCode its output, so most often it gives none.
`pushed` and `touched` rows still record.
A call the host reports as interrupted, a session id that fails `SESSION_ID`,
a payload folder with no project, and input the hook cannot read write nothing. The hook never refuses, always exits 0,
and prints nothing on stdout or stderr.

The folder and its file follow [the session folder's rules](project-folder.md#local-state): `lib/session-folder.mjs` makes the
folder 0700, refuses a symlink, and, when it makes one, sweeps the session folders untouched for 30 days. As for the
snapshot, a state folder inside any checkout of the repository, or one git could not list the checkouts for, or one
that, with a folder above it, fails the rule `heldFolder` sets, gets no folder, so the call records nothing. Its
`appendSessionFile` checks the folder again, as every write does (`boundFolder`), so a folder above it swapped for a
symlink since gets nothing, then opens the ledger write-only, append, create, no-follow, and
non-blocking, mode 0600, and writes only when the open file is a regular file with one link that this user owns and no
other user may read or write. Before a write it reads the ledger's last 256 KB, no-follow, as the snapshot does, and leaves out a row whose folder
is not a folder on disk, and a row whose fields, all but `at` and `agentId`, the newest row of its pull request or
branch holds, when that row was written within the last 60 s (`REPEAT_WINDOW_MS`), so a call made again at once adds
nothing. Any other repeat is written with its new time, so a touch, a push, then a touch again of one branch writes all
three and the branch resolves as its last call did, and a
pull request acted on again shows first again and stays among the 25 the snapshot shows while newer ones come.
The ledger stays within 256 KB (`LEDGER_MAX_BYTES` in `lib/session-prs.mjs`, the most the snapshot reads: it reads the
last 256 KB, so it reads every row, and drops a first line the cut fell inside if an older writer left the ledger past
the cap): a write that would pass it, or that finds the ledger past it, rewrites the ledger, through a temporary file
and a rename under the same checks, with the newest of the new rows that fit in the cap, after the newest rows of that
tail that fit in what is left and in half of it at most, so the file never passes its cap and the newest pull requests
always show. Each write, append or rewrite, is one step no other writer of the file runs beside: it holds the file's
reservations (`<file>.<window>.lock`, `reserveSessionFile`) for the 5-second window that holds its start and the next
one, and a second writer waits up to a second for them, so two hooks of one session that write together within that
second lose no row. These are the accepted limits, for display data: a writer that waits past its second, as while a
killed writer's reservations hold their two windows, writes nothing and its row is lost, and the hook does not try
again; and a writer paused for more than both windows, past the hook's own timeout, may rename a compaction over a
later append. A write after a line cut short, as a killed writer leaves it, starts on a new line, so the new row is
read and only the cut one is dropped. The `SessionEnd` hook and worktree
cleanup leave it alone, so a resumed session keeps its pull requests.

The snapshot also reads the ledgers of the sessions a handoff came from, through the `parent` each chain floor names
([Across a handoff](handoff.md#across-a-handoff)): at most 5 of them, the last 64 KB of each, from a folder it finds by
the full id and never creates. Of those it keeps only `created` and `pushed` rows on a repository the project's remotes
name, written at or before the hop, and it reads no further ledger once it holds 25 refs. A row more than 60 seconds
ahead of the snapshot's clock, of any ledger, is dropped when read.

The same hook records the worktree a session creates, in a second file, `<state>/sessions/<session id>/links.jsonl`:
one row `{ at, kind: "worktree", host, path, branch, cwd }` for each worktree an `aidrian worktree new <branch>` of a
shell call created. It reads the command with `lib/shell-lex.mjs` (`lib/session-links-writer.mjs`), and a word the
shell fills in, a branch or an option it does not know that starts with `-`, or `--plan`, records nothing. A row also
needs the command's own result in the call's output: the one JSON line `aidrian worktree new` prints, whatever happens,
here with `status: "created"`, that branch, and an absolute `worktree_path`, read from the output's first 64 KB. Each
result is matched to its own call **by the branch that call asked for** (`worktreeCalls` and `createdWorktrees`): the
line must open with bare assignments and `cd`s the walk leaves out, joined by `&&`, `;`, or a newline, then one or more
calls joined by `&&`, so nothing prints before the first call and each call runs only once the one before it succeeded.
Which result answers for which call is then the branch's to settle, not the order the two were read in: a result that
never reached the output leaves its call with none, and no arrangement of the line makes one call's result answer for
another's.
From the first call to the end of the line, every command is joined to the next by `&&`, a pipe allowed inside a
command after the calls, and only a `;` or a newline may end the line, so no command after a call runs unless that
call succeeded.
A pipe may also end the calls, sending the last call's own output through a filter, as in
`aidrian worktree new <branch> 2>&1 | tail -20`, which a session writes to keep a long bootstrap out of its context.
The command prints its result as one line and captures its bootstrap's output, so a filter has the whole result or
nothing of it: `| tail -20` keeps it and records the worktree, and a filter that drops it records nothing. What the
filter cannot do is hand the result to another call, which is why the branch decides the pairing.
What follows the last call may print anything, so `aidrian worktree new <branch> && npm test` records its worktree, and
`aidrian worktree new <a> && aidrian worktree new <b>` records both, in order.
A line with `;`, `||`, a newline, or a `&` after its first call records nothing, as
`aidrian worktree new <branch> && npm test || cat <saved result>` would let a saved result take the place of a call
that failed and printed nothing.
Pairing reads only the results above the first that is neither created nor planned: that call failed, and no call after
it ran, so a result printed below it belongs to no call of the line.
A call whose output is redirected elsewhere records nothing, with any call after it, and so do a negated
call and every call after a substitution other than a plain `cat`, whose error output the shell does not capture.
So a call that was skipped, as after `false &&`, refused, as for a branch already checked out, or printed nothing
records nothing, and neither does an echoed or replayed result, such as
`echo '<saved result>'; aidrian worktree new <branch>` or `aidrian worktree new <branch>; cat <saved result>`.
Claude Code runs `PostToolUse` only for a Bash call that succeeded, so there a worktree is recorded only when the whole
line succeeded; on Codex, which runs it either way, a line that failed after its calls still records them.
Within that rule an existing worktree is not recorded as one the session made, but the output is what the
host hands the hook, which the model's own shell call shapes: a call made to print a forged result, such as a wrapper
named `aidrian`, can still claim one. That is accepted for display data. Each command is looked up in the folder it ran
in by the ledger's rule (`knownFolders`), which holds whether a host's payload names the folder the line started in or
the one it ended in: the folder an absolute leading `cd` names, else the payload's folder only when nothing on the line
changes directory; after a relative `cd`, a `cd` the walk cannot follow, or in a folder with no project, it records
nothing. It is filed in that folder's project's session folder. `cwd` is the worktree's path as `git worktree list`
prints it in that project's main checkout, read after the call, so the snapshot compares two spellings by git; it must
be the folder the result names, through any symlink, and a branch git lists no worktree for, lists as prunable, or
holds in the main checkout records nothing. `host` and `path` are origin's repository read from the raw
`remote.origin.url` in the folder the command ran in, so an origin only that checkout's own config sets
(`config.worktree`, `includeIf.onbranch`) is the one recorded, as the snapshot there reads its remotes; a
`url.<base>.insteadOf` rewrite applies on neither side; both null with no origin. Every step of the links, finding the
project, its main checkout, origin, the list, and the session folder, for every call of the line together, shares a
1-second budget, each git read stopped by SIGKILL at what is left, the check whether git tracks the main checkout's
`.aidrian.local.json`, which finding a project makes when that file sets a machine switch or
`review.productFeedback.auto`, among them, and runs after the ledger's row is written and apart from it, so a git that stalls neither
passes the host's 5-second hook timeout nor loses the call's ledger row. Every field is checked as the reader checks it, and the row is filed under
the payload's session id, so a subagent's call lands in its session's file. The command itself writes nothing, and its
output and exit code are its own ([Session links](providers/adding-a-host.md#session-links) says why the hook and not
the command is the writer). `links.jsonl` keeps to 64 KB under the ledger's rules, through the same append
(`appendRows` in `lib/session-rows.mjs`), but with no key: every row is appended, and the reader settles repeats. Its
read-time key is `host/path:branch`, or the branch alone with no origin, and for each key the row with the newest `at`
decides, the later line on a tie. That differs from the pull request ledger on purpose: the ledger leaves out a repeat
within a minute of the row it repeats, so that row keeps its `at`, while a repeat after the minute is written with its
new `at`, and the snapshot orders its refs, and the tickets their rows, by the latest, each session's rows before the
keys of its own pull requests; `links.jsonl` keeps every row, so its newest `at` is the real latest, which a worktree
that went needs.

A `created` or `touched` row records what the command line names, not what each command did. Claude Code runs
`PostToolUse` only for a Bash call that succeeded, but one command's status inside a line is not seen, so
`gh pr view 12 || true` records its row, and on Codex a shell call that exits non-zero still runs `PostToolUse`. A failed
push leaves no record of its own, so it records nothing. A row whose branch has no
pull request shows nothing.

Where it is verified:

| On | Verified | Not live |
| --- | --- | --- |
| Claude Code | `test/hook-bash-post.test.mjs` runs the hook on `test/fixtures/hosts/claude-code/bash-post.json`, whose `tool_response` is the result Claude Code 2.1.326 recorded for a real `gh pr create` Bash call | No hook has received that payload, an accepted limit: a session may not start another to record one, and the fixture says `live: false` |
| Codex | The same test runs `test/fixtures/hosts/codex/bash-post.json`, built from the source at `rust-v0.169.0` | Any hook on Codex, which runs only after a person trusts it |
| OpenCode | The same test runs `test/fixtures/hosts/opencode/bash-post.json`, built from the types and source of OpenCode 2.4.0. The real hook also wrote [live root check records](providers/opencode.md#hooks) on 2.6.4, and on 2.7.0 one `created` ledger row for a draft `gh pr create` and one worktree link for an `aidrian worktree new`, from the plugin loaded as it is installed (`node scripts/opencode-worktree-proof.mjs --ledger`) | Live `pushed` and `touched` ledger rows, and any row from a child session |

What the Codex source says, at `rust-v0.169.0`: a shell call reaches the hook as `Bash`, with `tool_input` `{ command }`
(`codex-rs/core/src/tools/handlers/unified_exec.rs`, `post_unified_exec_tool_use_payload`); its `tool_response` is the
command's output as one string, stdout and stderr together; and a call still running or stopped sends no `PostToolUse`
(`codex-rs/core/src/tools/context.rs`, `ExecCommandToolOutput`). The payload's fields are `PostToolUseCommandInput` in
`codex-rs/hooks/src/schema.rs`. The group comes last in `PostToolUse`, so the trust keys of the tracker hooks,
`pre_tool_use:5:0` and `post_tool_use:3:0`, do not move.

## Check runs

A report once said a full suite passed, 4071 of 4071, after the runs behind it were stopped before they ended; the real
result was 40 failures. So a result a report states must be one a tool returned, and the plugin keeps the record that shows it.

After each Bash call, the PostToolUse hook appends a row to the session folder's `checks.jsonl` for each test run on the
command line's top level that the call finished (`lib/check-runs.mjs`): its command, the agent whose call ran it
(`agentId`), two git trees of the checkout's files as they are when the run ends, one with the untracked files git does
not ignore and one with the tracked files alone, each null when git cannot read it, the untracked code and test files
beside the run (20 at most), its pass and fail counts, and `passed`, `failed`, or `unjudged`.
When a host supplies `evidence_turn_id` on a child run, the row also records `turnId`.
A child stop with that field accepts only rows for the same child and turn. An invalid identifier
matches no rows. Hosts that omit the field keep the existing agent and transcript checks.

A test run is a command of config.json [`testing.fullSuite`](config.md#testing) or `testing.changedCommand`, `npm test`
and its pnpm, yarn, and bun forms, `node --test`, vitest, jest, pytest, `go test`, `cargo test`, `mix test`, rspec,
`make test`, `make check`, or `aidrian test changed`, read through wrappers such as `rtk`, `timeout`, and `npx`, with
redirects dropped. A project's own script, such as `npm run check`, counts once `testing.fullSuite` names it.
Runs through `xargs` never count, even when `testing.fullSuite` or `testing.changedCommand` names them: they write
no check-run row, count as no full suite for push first, and supply no quoted or bare pass-claim key.
Configuration whose first pipeline-connected component contains `xargs` grants no key to its feeder either.
Only `|` and `|&` connect that component; a separately configured ordinary command remains eligible.
This scope includes a final substitution-only heredoc step only when every link from the first command is a pipe.
Thus configuration written as `make smoke; <<EOF` with an expanding `$(xargs printf)` body still names `make smoke`,
as does the explicit `cat` form after the semicolon. A pipe-connected version does not. Push first still recognizes
the preserved suite, a later plain run records normally, and its bare and quoted claims still require exact evidence.
Executing the full disconnected composite does not acquire that plain run's output or status ownership.
An unrecognized statement is not verified evidence. A later ordinary test command on the same line still records
its own run; quoted claims still read only the first command that is not a directory change.
A line containing a top-level normalized `xargs` invocation gives no ordinary row its shared pass or fail counts,
even when the row is the only eligible one or runs in another project. An established successful exit with only
`&&` separators can still establish a nonnegated ordinary command's uncounted pass; without that evidence it stays
unjudged. A runner marked negated (`!`) cannot borrow the successful inverted shell exit. Its owned failure counts
can still establish failure, but shared counts remain withheld.
If normalization leaves `!` in command position, as after the shell keyword `time` before a negated group,
status remains unproven too, with or without xargs. This does not reinterpret group extent or cancel negations;
an ordinary argument such as `printf "!"` does not veto status.
An uncounted pass supports no claim of five tests, or any other stated count.
Executable identity, foreign output, status propagation and configured-component identity are separate facts.
Configured static scripts keep their keys, rows, bare and quoted claims, and full-suite push-first checks; an unread
script is not an unknown selection of a shell execution mode. Static script contents are not inspected.
A locally configured inline wrapper can own its sole nested test's counts under its exact wrapper key when the
body is complete, has one executable after any supported leading directory changes, carries status, and has no
substitution output, competing producer or unknown execution. The same rule can delegate through transparent
single wrappers. An inner test key cannot use that wrapper's row, and adjacent tests cannot share its counts.

The recorder uses defaults and already-discovered project configurations as negative recognition context.
Each discovered configuration is read once per hook call. That snapshot supplies recognition, local eligibility,
state options and recording; the next call reads afresh. A read that is not current or reports any error makes
recognition incomplete, including errors outside testing. Its fallback/default or partly validated values grant no
local custom key or wrapper delegation. Other complete local keys and built-in identities remain recognizable,
but incomplete context withholds both aggregate counts everywhere. Independently proven `&&` status can still
support an uncounted pass. Warnings alone do not mark a snapshot incomplete.
The hook emits one nonblocking `PostToolUse` additional-context diagnostic before recording when a source is
incomplete. It identifies the source root/config path with JSON-escaped control characters, bounds each displayed
path to 512 characters with an explicit truncation suffix, and caps the message at 8192 characters with a count of
omitted incomplete sources. The only reasons are “configuration validation failed” or “configuration unavailable
or invalid”. Parser messages, supplied versions, validation keys/values and configuration contents stay in
invocation-local memory, never hook output or a persisted diagnostic. Healthy calls stay silent apart from existing
attempt warnings. Fixture evidence verifies the output envelope, not live model visibility on every host.
Equal keys retain every distinct configuration origin, but each execution occurrence counts once. Context can
withhold pass and fail aggregates; it cannot grant another project's configured key, wrapper ownership, execution
folder or row. Nested tests never create rows. With foreign output a successful complete `&&` chain can still
record `passed` with both counts absent; fallback or missing status proof records `unjudged` with both absent.
Origins are assigned only by actual configured-prefix matches, deduplicated across overlapping keys for each
occurrence. Built-in recognition is separate and never supplies an unrelated configuration origin.

Claim readers do not discover foreign configurations. A composite with readable inline execution outside the
selected candidate's delegated subtree remains identifiable but unresolved when the whole command cannot carry
status, even if the local configuration recognizes no producer in that inline body. This applies to code spans
and mapped surrounding claims by execution occurrence, not equal text. A genuine standalone row cannot rescue
that composite. Thus some noncarrying composites with unrecognized inline bodies are refused despite genuine
standalone evidence; direct standalone claims and transparent configured-wrapper counts remain supported.
Whole-command status proof permits only the existing uncounted path, never a new aggregate-count grant.
Dynamic, unknown, substitution and numeric-ownership restrictions remain independent and stronger.
Quoted command-looking data creates no execution occurrence. This does not authenticate arbitrary non-runner
output or inspect opaque scripts: the existing ordinary static-cleanup compatibility remains.
A recognized nested test runner can print a foreign summary without being a top-level test candidate.
For example, `npm test || printf "%s" "$(npm test -- xargs)"` records the outer `npm test` as
`unjudged` with both counts null. The same applies without the nested `xargs` argument or with a configured nested
runner. With an established successful exit, `npm test && echo "$(npm test -- xargs)"` instead retains
`passed` with both counts null: the whole-chain status proof establishes the outer success, not ownership of
the printed summary. Without that trustworthy exit it remains unjudged. A direct uncounted claim can use the
carried pass, but a counted claim cannot borrow the foreign summary.

The execution record, not inference from prose, is authoritative. A suite occurrence associated with a remaining
executable/argument `xargs` token or foreign nested output in the same original shell segment, inside quoted or escaped literal data, or
lacking a reliable source interval remains **unverified**, even if another occurrence of the same suite has a matching successful run.
Opening parentheses and absolute paths do not hide that association. An unknown prose lead-in does not grant
credit, and `and` or `but` does not prove that a second command ran. Independent shell segments and separate list
items retain their ordinary evidence requirements. Each ambiguous occurrence remains unresolved; a supported
occurrence cannot erase it. State an independent direct claim with its own finished-run evidence.
This is not a claim that the command failed, nor that no ordinary run exists.
The raw boundaries belong to each complete list item, joined paragraph or synthesized table row before clause
splitting and outside-source attribution; removing text cannot turn literal data into a verified command.
Complete single-backtick spans are opaque to outer separators and retain their original source intervals.
Both bare and existing quoted candidates obey the same surrounding ownership: partial formatting of `xargs`
or its target does not remove that association. Original closed single/double-quoted ownership is read before
provisional prose joining. It remains literal across projected separators and code wrappers; even partial
overlap with a candidate withholds credit. Code is opaque only when no surrounding original quote is open.
A quoted candidate can ignore the xargs hazard contributed by its exact own code span only after its ordinary
first non-directory invocation qualifies statically, without negation or uncertain/dynamic attribution.
A statically recognized built-in runner's ordinary argument named xargs is not an xargs invocation; a configured
prefix alone cannot prove argument ownership. Claims and recordings share the distinction between ordinary arguments,
actual normalized xargs and potential executable association. An unpeeled carrier such as external `time`,
an unknown wrapper with an xargs argument, or xargs in an executable substitution remains potential, not ordinary.
Normalized redirection targets and consumed wrapper operands are data: a configured `make smoke` retains its
key, counts and claim when written as `make smoke > /tmp/xargs` or `env -u xargs make smoke`. These claims still
require exact evidence; omitting a claim is not verification. Executable substitutions in such operands remain
separate hazards. Thus `cat < xargs` inside a substitution contributes no xargs execution, while a redirect
filename formed by `$(xargs printf)` does. Surrounding executable substitutions also withhold credit from both
quoted and configured bare claims; single-quoted substitution text alone does not.
Potential association stays unresolved even with only `&&`; external `time` is not normalized as the shell keyword.
If the span contains actual normalized xargs (including supported wrappers and paths) or foreign nested test output, every link throughout
the span must be `&&`, with complete lexer metadata, and every original invocation must be static, certain and
nonnegated, including skipped directory changes. No precise group analysis is inferred. Pipes (`|`, `|&`), `||`,
semicolons, background `&`, and any unknown or detached link retain the
unresolved hazard, including links before or after the selected command. The safe `&&` case verifies only the
selected ordinary command, not xargs or a nested test; it restores no shared-output counts. Unknown hazard-bearing invocation
normalization is not proof of an ordinary argument. No blanket link restriction applies to spans without hazards.
Outer tokens, other external code spans and surrounding literal ownership still apply. A code span exports no
hazard only when one original closed literal contains its entire wrapper-inclusive range and the shared shell lexer
finds no executable substitution in that exact original quoted slice. Single-quoted backticks and escaped backticks
in double quotes can qualify; unescaped backticks or `$(...)` in double quotes cannot. All contributors in a literal
with a substitution stay conservative, without guessing which nested text owns which output. Partial overlap or
several disjoint literal regions cannot grant that exemption; any candidate overlap still withholds credit.
Thus literal backticks cannot taint a genuinely outside claim, without making sentence punctuation a shell boundary.
The selected command still requires its exact execution key: a run of `npm test` does not verify `npm test -- xargs`.
Quoted eligibility never discovers a later command.
In outer prose only, an unescaped ASCII apostrophe immediately between Unicode letters or numbers is a provisional
word join, outside code and explicit literals. A single contraction or possessive does not make the suite literal.
An original closed pair bracketing a candidate remains ambiguous with quoted shell data and therefore unverified,
even across separators or inline code. This can withhold ordinary prose too. Code formatting inside that region
is not recovery. Replace the ambiguous claim with an independent item outside it, backed by finished-run evidence.
The accepted wording limit is narrow: a bare statement such as “The developers' npm test passed.” remains
unverified even when an ordinary run is recorded, because its unmatched apostrophe cannot safely be distinguished
from an unclosed shell literal. Use a separate Markdown item, such as “- `npm test` passed.”, keeping possessive
context out of that item. It still requires matching execution evidence and all scope/count checks.
Do not merely append a supported item while retaining the ambiguous claimed-pass item: every unresolved
occurrence survives. This limit accepts uncertainty in wording, never false verification or a claim that execution failed.
Original display text and UTF-16 coordinates remain unchanged; execution commands use the unchanged shell lexer.
These unresolved occurrences follow the existing pull request body and first subagent-stop checks. Unchanged
old body occurrences retain their exemption one for one, matched by command, clause and unresolved classification.
An added identical occurrence is still judged. An unreadable record retains the existing no-judgment behavior, not
certification. No new ledger schema, universal prose parser or later quoted-command discovery is involved.
A key past 300 characters keeps its first 300 and a digest of the whole, so a run of other files is never its run.
A configured command is still matched as a prefix of the whole command, so a long `testing.changedCommand` with files after it is a run.
A call stopped, started in the background, or moved there at its timeout records nothing: no hook sees it end.
[A run aidrian started](#runs-that-outlast-a-call) records itself.
A line of only programs that run no tests, such as git and grep, reads no config and records nothing. Nor does
`command -v <runner>`, which only looks the runner up, or a suite behind `flock -E 0`, which can exit 0 with the suite never run.
The folder a run ran in is the call's own when nothing before it on its line moves it, else the one the line writes out:
`env -C <path>` on the run, or a `cd <path>` or `pushd <path>` that opens the line and that `&&` alone joins to the run.
Any other move leaves the folder unknown, since no variable's value is read and a run may outlive a `cd` that failed:
`env -C "$W"`, `cd "$W" &&`, `cd ~/x &&`, a `cd` that does not open the line, a negated one, and one with a `;`, `||`, pipe,
`&`, `!`, or subshell between it and the run, such as `cd <path> && true; node --test` or `cd <path> && x | node --test`.
An absolute `env -C <path>` names the folder after any of those; a relative one is unknown when the shell's folder is.
No redirection or substitution of the line is judged for it.
Such a run's row has `folder: "unknown"`, null trees, and no untracked files, so it never holds the session's own
checkout's. It supports no pull request body line, which is held to a tree: that refusal says the run's folder could not
be told from its command, and to run it again with a literal absolute path.
It still supports a subagent's report, which is read at any tree, since it finished in the session with that count.
A row with no `folder` field ran in a known folder, or is from a version before the field, and reads by its trees.
An accepted residual: a directory change the lexer does not read as one (`builtin cd`, `chdir`, or one inside `eval`,
a sourced file, a function, or an alias) is not followed, so the run keeps the folder known before it.
The row goes to the session folder of the project the call's folder is in, one whose folder is unknown too, so a refusal
can name it. A run in a folder of another project, as `cd <worktree> && node --test` or `env -C <worktree> npm test`
from a session opened elsewhere, goes to that project too, under the same session, read with that project's `testing`
config, since its pull request body rule reads the record there: another project's command on the line takes no run, and
one project's test command is no run in another. Two worktrees of one repository share a state folder, so a run in the
other one is filed once, read with that worktree's own config, or with the session's when only that one names the suite. When the call's folder holds no project, as when another session removed the worktree a session
started in and the host sends the home folder as its cwd, the run goes only to the project of the folder it runs in.
There, a run whose folder is unknown goes nowhere, since no project is known to hold it.
The line's one count goes to a run only when it is the line's one run: every run any
config of the line, the defaults included, reads on it counts once, by its command and folder, so a run in no project,
or one only another project's config reads, withholds the count. Actual or potential executable `xargs` association
and foreign nested test output also withhold both pass and fail counts, even when filtering leaves one eligible row: removing its eligibility does
not transfer its output to another command. Ordinary runner arguments, such as `npm test -- xargs`, retain their
exact key and owned counts. Configuration cannot turn an unresolved carrier into a test run.

Attribution reads both segment topology and execution-order substitutions from the same complete input.
Display spans are not re-parsed to discover execution: expanding heredoc bodies can lie outside those spans,
and their substitutions stay on the execution-order step the lexer supplies, even after an intervening segment.
A trailing substitution-only step remains whole-command negative provenance, never an invented test run.
Quoted heredoc delimiters contribute no executable substitution. Nested substitutions use the same normalized
operand roles; unread children at the lexer's depth bound remain unknown. No nested test becomes a top-level row.
Inline shell operands use the shared `inlineShellOperand` reader after invocation normalization. It returns the
selected token itself, as borrowed read-only data, so attribution checks that operand's dynamic metadata before
parsing its text. A static prefix such as `echo` does not make `"echo $BODY"` a static child command.
Skipped option values and later positional arguments do not become command operands merely because they expand.
Short shell-option groups with `-` or `+` consume one argument per `o` (also `O` for Bash/sh).
Zsh/Ksh take an attached option-name suffix instead, without treating its letters as mode flags.
With no option name left, the option-display form still reads stdin.
The existing `inlineShellCommand` text view remains compatible, including dynamic text and empty-string operands.
Consequently `flock /tmp/lock -c "xargs printf"`, the same command with a lock named `xargs`, and
`sh -c "xargs printf"` expose the same nested executable hazard; the lock filename grants no exemption.
An unread or dynamic shell operand remains unknown. No additional shell options or variable-built command strings
are decoded. The lock filename alone and `cat < xargs` remain data, while executable substitutions in data operands
contribute separately. Configuration keys are resolved from executable topology before recognizing configured
nested test output, avoiding a circular classification.
Each pending body retains its own expansion mode, and false delimiter lines containing spaces remain body data;
the shared lexer rules above apply to multiple bodies and tab-stripped input as well.
The two lexer projections must agree on original token structure and sources, segment counts and ordered spans.
Incomplete provenance grants neither successful status nor aggregate counts, and cannot grant an own-span
exemption; an identifiable claim remains unresolved. This is not a new shell grammar or a guarantee against
arbitrary programs printing misleading summaries. This bounded analysis detects recognized nested test runners
and readable shell operands, not universal output authenticity.

Claude Code runs the hook only for a call that exited 0, so there a run passed unless its counts show a failure, when
the line's status is the run's: complete provenance and `&&` links, no negated, dynamic, uncertain or residual
command-position `!` invocation, and no potential executable xargs association. This is the same status proof used
by own-span claims, before directory
changes are skipped: absolute `env -C` proves a folder, not a successful inverted group. Known actual xargs can
retain this all-`&&` status proof but never contributes owned counts. Without either status proof or owned counts,
the ordinary row is `unjudged` with null counts, not a fabricated failure. Negation alone does not remove legitimately
owned counts, so direct reported failures still count. After `;` or `||` the run may not have run,
or another command's status is the line's. Such a run, a run behind a pipe, and every run on Codex, which runs the hook
for a failed call too and sends no exit status, is judged by its counts alone: passed with a pass count above 0 and a
fail count of 0, failed with a fail count above 0, and `unjudged` when it printed no count. The run of
`aidrian test changed` or `aidrian test run --` whose own last line states a nonzero exit, as `aidrian test changed: exit 1`,
is failed, counts or none; a sibling run on the same line is not. A counts-only verdict reads
the runner's summary, not the command's exit, so a script that runs the tests and then fails a later step reads as
passed there: an accepted limit until a host sends an exit status.
OpenCode reports the completed command's exit code. A zero exit supports a pass under the same status-ownership
rules as Claude Code. A nonzero exit leaves passing counts `unjudged` because another step could have
failed. The record retains the counts, and reported test failures still count as failures.
The counts come from one family of summary lines, summed over every line of it and never added to another family's,
since a script or a monorepo tool prints one summary a runner: the first of node's runner summary (`ℹ pass 12`,
`# fail 0`); `Tests` lines, as vitest and jest print them, also behind a task prefix such as turbo's `web:test: `;
cargo's `test result:` lines, one a test binary and the doc-tests; `go test -v`'s `--- PASS: TestX` and
`--- FAIL: TestX` lines, one a top-level test, subtests left out, with at least one failure a package that failed, so a
package that did not build, a test binary that timed out, or a TestMain that exited 1 after its tests passed fails the
run; else, since go test prints no pass count, its package lines, `ok  <package>  0.01s` and `FAIL  <package>  0.01s`,
one a package, where a package whose tests were all filtered out (`[no tests to run]`) or that has none counts no
pass, as a `-v` run whose tests were all skipped counts none; go lines that count nothing, `-v` or not, leave the
counts to a later family, and with none, the run counts 0 passes; any other line with "N passed" or
"N failed", as pytest's and Playwright's; rspec's and mix's "12 examples, 0 failures". A family that names passes and
no failure counts 0 failures. Unless node's runner counted, whose fail count stands, a line that is only "N failed"
above 0, colours stripped, as Playwright's own `1 failed` line, makes the run failed; a test named
"lists 2 failed payments" never does. The counts read the last 64 KB of the output. When Claude Code keeps a stdout too
long for the payload in a file (`persistedOutputPath`), and sends only its head, the counts read the last 64 KB of that
file, then the stderr. The file is read only when it is a regular file by `lstat`, never a symlink or a FIFO, in a
`tool-results` folder whose real path is under the real path of Claude Code's projects folder (`CLAUDE_CONFIG_DIR`, else
`.claude` under `HOME`, then `projects`), so a symlinked config folder still counts and a folder linked from elsewhere does not.
It is opened without following a symlink and without taking a terminal, and its descriptor must show a regular file.
Any other path, or a file it cannot read, leaves the head.
An accepted residual: with two runners in one call, the summary that counts can hide the other's failure, so a run judged
by its counts alone, as every run on Codex is, can read as passed though the second runner failed.
The record keeps its newest rows within 64 KB.

Two checks read it:

- The [pull request body rule](#bash-rules) reads the `## Tests run` section outside fenced code, one list item,
  paragraph, or table row at a time with its wrapped lines joined, split at `;` and sentence ends. A table row is read
  as its own item, each cell before its header cell, after the header and any line right above it, and apart from the
  other rows. Every line after the delimiter row is a row, one with no `|` a row of one cell, to a blank line, a heading,
  a block quote, a thematic break, or a list marker, which starts its own item; a number other than 1, as in `2.`, is
  such a marker only when the table stands in a list item, its header indented or in the item's text, and a row
  elsewhere. A line with a `|` and no delimiter row after it is a paragraph. A cell past the header's last is not read,
  and one under "Commit" reads as "commit" and the cell. A clause that names a test command,
  in backticks or, for a `testing.fullSuite` command, as plain words, and says it passed (a pass word, a check mark, or
  "N/N"), needs a row of that command that passed with more than 0 passes, at the tree of HEAD in the folder gh runs in,
  or of the commit the clause names, such as "at 056c3c2", and with each pass count the clause states,
  so a run with no count supports no stated one. The check reads forms such as 12/12 and "12 passed"; another wording,
  such as "all 12 tests succeeded", states no count it reads. An id of digits
  alone, as about one abbreviated id in 27 is, names a commit only after "at" or "commit", and only when git knows that
  commit; otherwise it is a number, such as "at 1234567 ms", and is not the commit the clause names. A clause that
  names a commit git cannot read is not judged. A number after a word, as in "Node 22", is no count.
  Either of the row's trees may match, so a run made beside an untracked scratch file
  still proves the commit that leaves it out; the tracked files' tree alone does not count while an untracked code or
  test file sat beside the run, which it may have loaded and the commit lacks, and the deny names that file.
  A clause that names a failure, "not finished", or CI is not a pass claim: a CI result is quoted from the checks the
  forge shows, such as `gh pr checks` on GitHub. A session whose record cannot be read is not judged. The record is this
  checkout's, so a body for another branch is not judged: a `--head` that names another branch, or an edit of a pull
  request whose head is another branch or that the open list cannot show. An edit names its pull request by number,
  URL, branch name (`feat/x`, or `owner:feat/x`), or nothing for the checked-out branch's; a URL counts only as gh
  reads one, with a scheme and host, so `team/pull/3` is a branch name. A branch name is matched against each open pull
  request's `headRefName`, and an `owner:` one against its `headRepositoryOwner` too; when several open pull requests
  fit and nothing settles which, the edit is judged as if the body were new. An edit judges only the clauses its pull
  request's current body does not already hold.
  The deny ends with what the record shows for each of its first three claims: the facts of the nearest recorded run,
  which is the command's newest row at those files, whatever it recorded, else a pass of the same program with other
  words there, else the command's last pass at other files in a known folder, else its last run.
  When that run supports no pass and an earlier run of the command at the same files passed, it also names that pass
  and its counts, which a claim of what it recorded may cite.
  It states that run's status, its pass and fail counts, zero recorded passes as such, and the full id of its commit:
  the one the claim names when the run matches its tree, else
  the one among HEAD's last 100 that holds its files, or that none was found or git could not list them; with no run,
  what leaves no row. For a run that can support a pass claim, at a commit found, one instruction follows: cite one
  finished run, with its command as written in the call that ran it, its counts, and its commit; for a run with no pass
  count, cite it with none. For one whose
  commit was not found, it says to commit the files it ran on and cite that commit, or run it at the commit cited. For
  one whose folder is unknown, it says so in place of the commit, and to run it again with a literal absolute path. For
  an unjudged one with no counts at the claim's files, in a known folder whose files did not change, it says no counts
  or exit 0 establish a pass, and that its call may have come back before its run ended, as when the host moves a run
  to the background at the call's time limit. The record cannot tell whether that run ended, so the deny leaves that
  step to the agent, which saw what the host said: if the run is still going, wait until the host reports it finished,
  then write the claim from the result it recorded, or report that it recorded none; otherwise report that outcome, or
  get a passing run. It names no output line, since a run may end with none or record nothing. The deny's usual steps
  stay beside it, and a claim that states that run's recorded pass passes once its row lands. An unjudged one at other
  files gets no wait, since its end clears no claim here. Where the deny advises the wrapper, it shows a setting before `aidrian`, as
  `CI=1 aidrian test run -- npm test`, since the wrapper runs its words with no shell.
  For any other, as a failed or unjudged one, one of zero passes, or none, it says to report that outcome or get a
  passing run. The run's record key only names it, since a key drops quotes and a long one is cut.
- The evidence check of the subagent stop hook reads the subagent's final report the same way, at any tree, against its
  own rows since its run started: a run of the session or of another agent is that one's to report. The report is
  read in one pass over its lines, with fences found as the body rule finds them. A machine handoff's JSON, a
  ```` ```json ```` fence whose content parses or an object that opens on a line starting with `{` outside fenced code,
  is read one string value at a time, and the prose around it as text of its own. Any other fence, such as a
  ```` ```jsonc ```` one or a ```` ```json ```` one that does not parse, stays fenced code, so a `{` line inside it
  is no handoff and a claim after it still counts. At most 100 JSON values are parsed a report, and none is read by
  recursion, so no report makes the check throw.
  It skips only fenced code, block quote lines, and what an outside source governs: a clause that opens with
  "according to" an outside source, and a part of a clause, split at a coordinating "and", in which an outside source
  and a verb of saying come right before the command, as "the pull request body says
  `npm test` passed" or "the reviewer wrote \"`npm test` passed\"". Such a part that ends at its list of commands
  carries into the next part, whose predicate is the source's, so "the pull request body says `npm test` and
  `vitest run` passed" is all the body's, while "the issue says `npm test` hangs, and `vitest run` passed 3/3" keeps
  the second claim. Words in double quotes are the writer's own, so "`npm run check` reported \"4071/4071 pass\"" is a
  claim. An outside source is another agent, a subagent, a pull request, an issue, a review, or a handoff; a report,
  handoff, or review after "this", "my", or "our", with at most one word between, "this agent", "this subagent",
  "my run", and "the test output" are the writer's own, so "according to the test output, `npm test` passed",
  "my final report lists ...", and "fixed the issue reported in the ticket and `npm test` passed" stay claims.
  An accepted residual: a report that puts its own claim in fenced code other than a JSON handoff, or in a block
  quote, is not checked; the check stops the mistake seen live, a report written from runs that never ended, not one
  set on hiding.
  It sends the subagent back once, on the first stop of its turn, to quote the output a finished run returned or to
  call the run "not finished".

A run that passed but showed no count the record can read has null counts, and supports a claim that states none, never
one that states a count: a count in a pull request body once came from a log two agents wrote to. Such a run is one whose
output went to a file (`npm test > test.log 2>&1`), one of two test runs in one call, or one whose runner prints a summary
the record reads no count from, such as mocha's "12 passing" or unittest's "Ran 12 tests". Both checks' refusals then say to
run it again as the only test run of its call, with the summary visible in the call's output, or, when that summary holds
no count the record can read, to say it passed and leave the count out. A run that keeps a log shows its summary by printing
the log's end in the same call: `npm test > <log> 2>&1 && tail -n 20 <log>`.

`aidrian test changed` with nothing to run prints a summary of 0 tests, so its row shows no test passed and supports no claim.

### Runs that outlast a call

A host ends a call, or moves it to the background, once it ran for a while, and no hook on any host sees that command end.
So aidrian runs the test itself and records how it ended, wherever the host runs aidrian (`lib/test-run.mjs`):

```bash
aidrian test run -- npm run check    # any one test run, as the record reads one
aidrian test changed                 # records itself the same way
```

- The words after `--` run as they are, with no shell, in the current folder, their output passed through. aidrian exits
  with the command's status: 128 plus the signal's number after a signal, 127 or 126 when it could not start.
- It refuses, with exit 2 and nothing run, words that are not one test run by the project's config, a command that moves
  to another folder, as `env -C <folder>` does (start aidrian there instead), and a node given options of its own. So no
  `&&`, `sh -c`, or `VAR=value` works after the `--`: put `env VAR=value` there, or set the variable before `aidrian`,
  as `CI=1 aidrian test run -- npm test`, the form the refusal names. Either is keyed as the plain command, `npm test`,
  as a call of `CI=1 npm test` is.
- A command that ended by itself adds one row, under the plain command's words, so a line of a pull request body may
  name either form. A signal, a failed start, or the end of aidrian itself adds none, and a nonzero exit never passes.
- The files' tree is read before and after. When it changed, the row has `filesChanged: true` and no tree, so it supports
  no pull request body line, and the refusal says to run it again and leave the files alone. Files that changed and
  changed back while it ran are not seen, as with any run. git reads both trees without the settings `GIT_CONFIG_COUNT`
  and `GIT_CONFIG_PARAMETERS` give it, which still reach the command. Where git needs one to read the checkout at all, as
  a `safe.directory` set only there, the row has no tree.
- Its last line on stderr says the exit status, and that the run was recorded, at which tree, or why it was not:
  `aidrian test run: exit 0, recorded as passed for session <id> at tree <id>`. A record it cannot write, as from a
  sandbox that keeps the state folder from the shell, changes no exit status, and the line still names the tree, or says that the files changed.
- In the foreground the hook adds its own row of the same run too. Two rows of one run support what one does: when
  aidrian's last line says its row has no tree, every row the hook adds for that call has none either. When
  that line names a tree and the files have changed since, the hook's row has `filesChanged: true` and no tree. A call that hides
  that line, as with `2>/dev/null`, gets the row a plain run does, which names the tree after the run.
- The counts read the last 32 KB of each stream. Output a process the command left running prints more than 2 seconds after
  the command ended is lost.

The row goes to the session the host names in the shell's environment, and names no agent, since no host tells a shell its
subagent. So it supports a pull request body, and not a subagent's own final report, whose
evidence check reads that agent's rows alone: there the subagent says "not finished", or that aidrian recorded the run.

| Host | A run aidrian started, in the background or moved there | A plain run there |
| --- | --- | --- |
| Claude Code | Counts for the session, a subagent's run included, since its shell names the same session | Never counts, whatever `aidrian wait` printed |
| Codex | Counts for the session, a subagent's run included, by Codex's source; a sandbox that keeps the state folder from the shell stops the record, and the last line says so | Never counts |
| OpenCode | A root session's run counts. A child's run is filed under the child, which no check reads ([limits](providers/opencode.md#runs-that-outlast-a-call)) | Never counts |

Tested by `test/test-run.test.mjs` with each session named by hand. Whether a live background run counts on each host is
unknown: no live session has run it.

What the environment can change: a shell may name another session's id, put another program first on PATH, or move
XDG_STATE_HOME. A program put first on PATH fakes a plain foreground run the same way. A `git` put there can make the row
name another commit's tree, which running the fake test in a checkout of that commit does today. A row under another
session's id adds a run to that session's record, which only a claim of that session reads. Variables that point git at
another repository, such as `GIT_DIR`, reach the command and never the trees. A config file that `GIT_CONFIG_GLOBAL`,
`GIT_CONFIG_SYSTEM`, or `HOME` names is read as git's own, so a clean filter there can make the row name another tree, as
one in the repository's own config does for a plain run too. All of it takes a session set on lying:

An accepted residual: the record is a file the session's own user may write, so an agent that appends a row by hand
forges evidence the checks accept. The checks stop the mistake seen live, a report written from runs that never ended,
not a session set on lying; a forged row is itself a fabrication, and the rows name the agent and time of each run.

Where it is verified: on Claude Code, `test/check-runs.test.mjs` runs the hooks on the Bash payload shape of the
[session ledger](#session-ledger)'s recorded fixture, and the persisted output on the `persistedOutputPath` and
`persistedOutputSize` fields Claude Code 2.1.317 to 2.1.327 recorded in transcripts for long Bash results; no live hook
has run it. On Codex, the record reads the shell output the source sends, as the session ledger does, and no hook has run there.
A run in another project's checkout is tested on each host's payload shape, and on OpenCode 2.6.7, with session guards
and a scripted loopback model, one backed that project's `gh pr create` (2026-12-22). The record is written by default on all three
hosts; on OpenCode the pull request body rule that reads it runs only with [session guards](providers/opencode.md#limits).

## Push first

A subagent fixing review findings once held two small fixes for two hours: it ran the whole suite after each change on
a machine three other suites loaded, and timing tests failed under that load, while CI was green on the previous head
the whole time. So a project can make a full suite wait for the push. With config.json `testing.pushFirstMinutes` above
0 (0, the default, turns the rule off), a command of [`testing.fullSuite`](config.md#testing), as written with no more
arguments, is refused while the branch it runs on has a remote copy that lacks a commit older than that many minutes.
The remote is the branch's push remote, else `remote.pushDefault`, else its upstream's remote, else `origin`; a branch
with no remote copy is not judged, and a copy git reports as broken, or one behind a ref file the session may not read,
is a branch with no copy, by the rule the selection reads it by below. Neither is a folder whose git state the rule
could not read, and only that folder: a line that runs a suite in two folders is still judged in the other one. One read
is an exception: a git call that had to be stopped holds back every later call of that process that sets no time of its
own, so after one of those the rule judges no folder of the line at all, and the command runs. A call stopped under a
time it set for itself holds back nothing.
The deny says to push, let CI run the suite, run a reviewer's re-check on the pushed head beside CI, and run locally
only the test files the change touches:

```bash
aidrian test changed            # the touched test files, through testing.changedCommand
aidrian test changed --list     # only print them
aidrian test changed --all      # past testing.changedLimit too
aidrian test changed --base origin/main
```

`aidrian test changed` reads the change against `--base`, else its merge base with the default branch on `origin`,
uncommitted and untracked files included. It counts from where the branch left that base, so
what others merged there since selects no test, and a commit the branch already pushed is part of the change as much as
an unpushed one: CI runs the whole suite on the pushed head, and this command stands in for that suite.
The change is the checkout's net difference from that base, a diff of two trees and not a walk of the commits between
them, so a file one commit edited and a later one restored differs from neither tree and selects no test, with `--all` too.
The branch's own remote copy is the base where that default branch shares no commit with HEAD at all, as on a branch of
unrelated history, an orphan branch, a shallow checkout, or one whose `origin/<default branch>` was never fetched: an
unrelated tree is no base, since comparing against it selects unrelated tests and misses the ones the change needs.
The copy serves there as it is, with no ancestry between it and the checkout in view, as a shallow checkout holding both
trees gives: it is the same line of work either way, and git compares the checkout with the pushed tree whether or not it
can see how they are joined. With no remote copy either, the command reads no change and says to pass `--base`.
Those are the bases for an answer git gave. A read git could not finish at all, as a missing object or a call that timed
out leaves, is no answer: the command exits 2 there rather than fall to a narrower base, or to none, and report an
ordinary selection. An ancestry question it could not answer is one. A ref whose commit object git cannot read is
another, told apart from a ref that is not there by resolving the name on its own, which needs no object: git refuses to
peel either with the same answer, so a pruned object would otherwise read as a default branch that was never fetched and
hand the base to the pushed copy. A lookup of the branch's own remote copy that git could not finish is the third.
The status git exits with is its answer, and the only thing read as one: a base that is not there is the status git
gives for a name it has nothing for, whatever it also wrote on stderr, where its own warnings go and where `GIT_TRACE`
and its relatives put a line for every call. A read that never finished carries no status at all and is no answer.
Every state git answers for that way counts as a name holding nothing, and more than one of them is a state of the
repository rather than a name it lacks: a ref git reports as broken, one whose file holds no commit id or a dangling
symref, and a ref file or a folder on the way to it below `.git/refs` that the session may not read, which git reports
nothing about at all. No answer separates those from a name the repository does not hold: `rev-parse` and
`show-ref --verify` answer the same for each, and a look at the ref's file would be wrong wherever refs are not files.
So on a repository damaged or closed off in one of those ways the pushed copy becomes the base. `.git/refs` itself
unreadable is not among them: the repository is then not found, and that is a read the command refuses.
Every run names the commit it compared against, the fork point of the base it was given and not that ref's tip, so
`--base` is only for a change against something else, such as another branch's head; a revision a caller names is the
comparison it asked for, with no shared history too.
Where HEAD and that base have more than one best common ancestor, as criss-cross merges leave, the base is the revision
itself: git refuses `diff --merge-base` there, and nothing says which ancestor to pick. That is a different comparison,
not a wider one. It counts what others merged into that branch since, and it can also be smaller: where both tips changed
a file to the same contents after the ancestors, the checkout does not differ from the tip in that file, so its test is
left out, `--all` included, where a comparison with either ancestor would select it.
A test file is a changed one, a Go `_test.go`
beside a changed `.go` file, or one that names a changed file: a code file by its name and by its name without the
extension, `index.*` by its folder and name, any other file by its path. A name counts where a file is written, never
inside a longer word: `call.mjs` is not in `hook-call.mjs`, and `call` alone counts only as an import or a path writes it,
such as `'../lib/call'`, `'@call'`, `path.join(dir, 'call')`, `${dir}call.${kind}`, or `node bin/call --all`, not as the word `call`. A name with a capital letter, such as
`useAuth`, and a file outside JavaScript, TypeScript, and JSON, such as `models.py` in `from app.models import User`, count as
any whole word. So a lowercase function imported from a folder's index, with no path to its file, selects nothing: name such a test in
[`testing.changedAlso`](config.md#testing). A helper or fixture in a test folder that names a changed file brings the tests that name it. When git cannot list or search the files, `--base` names no commit, or a chosen file's
path starts with a dash, which a runner reads as an option, the command exits 2 and runs nothing. A test file in a nested package, a folder with
its own package.json, is left out for that package's runner. It runs `testing.changedCommand` with the files after it,
else `npm test --` when package.json has a test script, and exits with that command's status, which its last line on stderr
states too: `aidrian test changed: exit 1`. With `npm test --`, a test
file must also be a module `node --test` loads with no flag, `.js`, `.mjs`, or `.cjs`, and no Go test is given. Any other
file in a test folder, such as a fixture or a `.jsx` file named like a test, counts as a changed file named by its path or
its file name, so the tests that name it run instead of the fixture itself. A configured command gets every changed file
in a test folder as it is, beside the tests that name it, unless it is no longer a file on disk, staged or not, or is in a nested package.
A project with `.ts` tests sets `testing.changedCommand`. `testing.changedAlso` adds the tests
that name none of the files they read, by changed path.
A file that much of a suite uses can bring half of its tests. `testing.changedLimit` above 0 caps how many run, the
closest to the change first: the test files it edits and the ones `testing.changedAlso` adds, which run past the limit too; then the ones named
after a changed file, such as `call-args.test.mjs` for `call.mjs`; then the ones that name it; then the ones that
reach it through a helper. Of the files the change selects, the limit counts only the JavaScript and TypeScript ones that Node's
runner or Jest finds as a test by name, each name only for the extensions the runner that finds it loads: Jest's names
reach React, so `a.test.tsx`, `a.spec.jsx`, a bare `test.ts`, and anything under `__tests__` count; `a-test.js`,
`a_test.ts`, and `test-a.mjs` are Node's alone, and it loads no `.jsx` or `.tsx`, so `a-test.tsx` does not count.
Any other file may be a helper or a test, so it runs as with no limit and
takes no test's place: a suite named otherwise, such as `test_a.py`, has no limit, and neither has a React helper named
like a Node test, such as `tests/cart-test.tsx`, which no runner finds and which therefore never takes the place of the
test that uses it.
The tests of the change the unpushed part also selects, read against the branch's remote copy, run past the limit
too, and come before the rest where two are equally close: a test of a commit pushed days ago would otherwise take the
place of one the next push adds, and the local run would be short of exactly the test the push needs. So the limit never
drops a test of the change in favour of one only an already-pushed commit selects, and a selection it touched says so.
That is the limit's whole promise. What the change holds is the base's doing, by the rule above: the change counts from
where the branch left the base, so a file that does not differ from the base selects no test. A file the branch changed
and changed back is that rule applied to the branch's own commits — it stands where it did when the branch started, so
nothing about it is being pushed. Its test is not selected, `--all` included, and no notice names it, because no limit
left it out. To see it: push a commit that changes a source file, restore that file to the base's contents, and commit
again. **A path restored to the base's contents selects nothing**, so a run that names no test for a file you remember
touching is this rule, not a broken selection; `aidrian test changed --base <the pushed copy>` shows the other comparison.
One narrowing comes with it, where the restored file itself costs nothing: a test that names only that path, and is
broken by a different file the branch did change, was selected against the pushed copy and is not selected now.
[`testing.changedAlso`](config.md#testing) pins such a test, but a rule fires on a path of the change: one whose `paths`
name only the restored path never fires, since that path is not in it. Give the rule the file that can break the test —
one the branch did change, so the diff holds it — or `**`, which fires on any change at all.
Only the base this command chooses itself is widened, so with `--base` the comparison is the one the caller named, and no
commit outside it ranks a file. Where git cannot look the remote copy up, or cannot read the change against it, as when
the ref is pruned between the lookup and the diff, the command exits 2 rather than run a selection short of this
protection: a lookup that failed is not a branch without a copy, which has nothing unpushed to protect. A copy git
reports as broken is a branch without one, by the rule above, so the selection is the one the integration branch gives
on its own, and under a cap a test of an already-pushed commit can take the place of an unpushed one there.
The command never leaves one out in silence, and never only by number: the line that names the base says how many it
left to CI and that `--all` runs every one, in the run line on stdout and under `--list` on stderr; then a block on
stderr, in both forms, names every one of them, one file per line, under
`aidrian test changed: left to CI (testing.changedLimit <limit>):`. stdout carries none of those names, so under
`--list` it stays the file list a caller passes to a runner, and in the run form the line that names the command.
Every left-out name is printed, however many there are: the question a reader of a capped exit 0 has is whether the test
that covers the line they just wrote is among the ones the run never exercised, and a count, or a list cut at some
number of names, answers that for every file but the one they are looking for. The limit already keeps every file the
change edits and every one the unpushed part selects, so each name in the block is a test of the change that this run
did not exercise, whichever commit of the branch selected it.
When the command ends in jest or `node --test`, by the program its last command runs, as the shell lexer reads it with
wrappers such as `npx` peeled, or the package.json script it runs, followed through `npm test`, `npm run <name>`, and
their pnpm, yarn, and bun forms, with the words after the script's name passed on to its command as the package
manager passes them, each file goes with its pattern characters escaped:
jest reads a file as a regular expression, so `[`, `]`, `(`, `)`, `{`, `}`, `*`, `?`, `+`, `|`, `^`, `$`, and `\` get a
backslash, and node reads it as a glob, so `[`, `]`, `{`, `}`, `*`, and `?` each go inside a class, as `[[]`.
A Next.js segment such as `[org]` or `(group)` found no test before, and the run exited 1. Any other runner gets the
paths as they are, and so does jest given `--runTestsByPath` among its own words before a `--` of them, which reads exact
paths: a `--` that node or a package manager reads before jest's entry point does not count.
Node's options and a package runner's are read from a fixed list of those that take the next word as their value, and a
node script's own arguments name no runner; an option outside that list ends the scan there, and words forwarded to a
package script reach its command as written, though an npm it runs with no `--` of its own takes their options for its
own: accepted limits.
A project whose CI cannot run the suite leaves `testing.pushFirstMinutes` at 0, and runs the suite once before marking ready.

## Overrides

An override is for a human, and agents must never set one, `AIDRIAN_ALLOW_UNHELD_READY` of the [ready hold](#ready-hold) included.
A Bash rule's override is read by the hook, which runs in the session's environment,
so the Human sets it in their own shell before they start the session.
The agent gate hook refuses a session's write of an `AIDRIAN_ALLOW_*` name into a host settings file whose `env`
reaches later sessions ([Agent gates](#agent-gates)), which would turn a guard off for each of them unseen.

`AIDRIAN_ALLOW_MAIN_COMMIT=1` is different: git runs the [commit guard](#commit-guard) inside the commit, so it reads the
commit's own environment. The Human puts it in front of one command in their own terminal,
`AIDRIAN_ALLOW_MAIN_COMMIT=1 git commit …`, and never exports it before a session:
every agent command in that session would inherit it, and the guard would let each commit through with no signal.
A main session that starts with it set says so in its [start lines](#start-lines).
The [git hook bypass](#bash-rules) rule denies an agent's command that sets it.

## Commit messages

`aidrian commit-msg --file <path>` checks a commit subject against Conventional Commits and the types in config.json `git.commits.types`.
A project runs it from its own `commit-msg` git hook, where git passes the message file:

```sh
node path/to/aidrian-harness/plugins/aidrian/lib/cli.mjs commit-msg --file "$1"
```

`path/to/aidrian-harness/plugins/aidrian` stands for the plugin folder: `plugins/aidrian` in a clone of the plugin's repository,
or the folder the host installed: [Claude Code](providers/claude-code.md#running-aidrian), [Codex](providers/codex.md#running-aidrian).

## Commit guard

`aidrian pre-commit [--project DIR]` runs from a project's `pre-commit` and `pre-merge-commit` git hooks.
It is a git hook, not a plugin hook, so it has no row in the table of plugin hooks at the top of this page,
as [commit messages](#commit-messages) have none.
It is on while config.json `git.mainCheckout.guard` is `true` ([config.md](config.md)), and checks nothing while it is off.
It refuses three commits:

- **A commit in the main checkout**, which several sessions share. The message names `aidrian worktree new <branch>`.
  A repository's first commit passes, as no worktree exists before it: an unborn HEAD in a repository with no branch
  or tag. An orphan branch in a repository with history is still refused.
- **A commit that newly stages a git-ignored file**, in any checkout: each path the commit adds that `.gitignore`
  matches, such as a `git add -f` or a `git mv` into an ignored folder. The message names `git rm --cached <path>`,
  unless another branch already tracks the path; then the agent asks the Human.
  A gitlink under an ignored worktrees folder is one. A file tracked before a later `.gitignore` matched it passes.
  So does a merge that brings in an ignored file the other parent already tracks, such as a force-added `.env.example`
  on main: a path counts only when no parent tracks it. The parents are `MERGE_HEAD` while a merge waits for its commit,
  and the `GITHEAD_<oid>` names `git merge` sets for `pre-merge-commit`, which runs before `MERGE_HEAD` is written;
  a parent that is HEAD or one of its ancestors brings nothing in, and is dropped.
  A squash merge or a path restored from another branch (`git checkout <branch> -- <path>`) counts as a fresh add.
- **A commit whose staged lines add a conflict marker**, in any checkout: each line that `git diff --cached --check`
  reports as a leftover conflict marker, a line that starts with seven `<`, `=`, `>`, or `|` and then a space or its end.
  A merge's commit counts what it brings in from the other side, as the diff is against HEAD. The message names each
  file and line. A line meant to look like a marker, such as one in a doc about merges, passes once `.gitattributes`
  gives its path a larger `conflict-marker-size`. Whitespace that `--check` also reports is left alone.

The message names each problem and the override, and the commit is refused. A check whose input git cannot give,
such as an index it cannot read, finds nothing and prints one line naming what it could not read; what the other check
found still counts. A missing config.json gives the defaults, so the guard is off, except with HEAD unborn in a
repository that has branches: `git switch --orphan` empties the working tree, config.json with it, so the guard reads
the config.json committed on `origin/HEAD`, else on the local `main`, else on the first branch that holds one.
For a project below the repository root, `--project <folder>` names it, and the guard reads that folder's config.json on the same branch.
One that is there but does not load,
as when it does not parse, prints `aidrian pre-commit: config.json unreadable; not checked` and lets the commit run.

The project is the one at the hook's folder. A commit routed through `GIT_DIR` or `--git-dir` from a folder outside the
repository runs the hook in that folder: there the project is the one in the main checkout git names, the folder that
holds the common git folder, and that repository is judged. So when git finds the hook through the git folder
(`.git/hooks`, or an absolute `core.hooksPath`), such a commit on the main checkout is refused too.
A hook script that finds the plugin through `git rev-parse --show-toplevel` finds it in that outside folder and fails;
name the plugin by an absolute path, or by one relative to the script (`"$(dirname "$0")/…"`), as below.

The override is `AIDRIAN_ALLOW_MAIN_COMMIT=1`, per command in the Human's own terminal,
`AIDRIAN_ALLOW_MAIN_COMMIT=1 git commit …`, and never exported before a session ([Overrides](#overrides)).
CI is not exempt: the command does not read `CI`, which any agent or child process could set.
A CI job that commits in its own checkout either runs without the project's git hooks installed,
or sets `AIDRIAN_ALLOW_MAIN_COMMIT=1` in the job's env, a line the Human writes in the workflow file; agents never set it.

It does not cover the commits that run neither hook: `cherry-pick`, `rebase`, `revert`, `am`, `pull --rebase`,
`stash`, and `commit-tree`; nor a fast-forward merge or pull, which makes no commit.
From agents, the [main-checkout](#main-checkout) Bash rule blocks each of these in the main checkout but `stash`
and the fast-forward ones.
`--no-verify` and a `core.hooksPath` override skip it; from agents the [git hook bypass](#bash-rules) rule denies both.
It does not cover a relative install either: a relative `core.hooksPath`, such as `.githooks` or husky's `.husky/_`,
is read against the commit's work tree, so a commit routed through `GIT_DIR` or `--git-dir` from another folder runs
no hook at all. A relative one that names nothing in the checkout it is read in, as `.git/hooks` does in a linked
worktree, where `.git` is a file git never follows to the gitdir it points at, runs no hook there at all either, and git
says nothing about it: [`aidrian check`](project-folder.md#setting-up-and-checking) names that path and fails.

To install it, put the lines in `.git/hooks`, or in a folder an absolute `core.hooksPath` names
(`git config core.hooksPath "$PWD/.githooks"`, run once per clone by the Human in the main checkout).
Use the plugin folder as in [commit messages](#commit-messages):

```sh
# .git/hooks/pre-commit, or the pre-commit file in the folder core.hooksPath names
node path/to/aidrian-harness/plugins/aidrian/lib/cli.mjs pre-commit
# .git/hooks/pre-merge-commit, which a non-fast-forward git merge runs instead of pre-commit
node path/to/aidrian-harness/plugins/aidrian/lib/cli.mjs pre-commit
# .husky/pre-commit and .husky/pre-merge-commit, in a project that uses husky
node path/to/aidrian-harness/plugins/aidrian/lib/cli.mjs pre-commit
```

husky sets the relative `.husky/_` again on each install, so under husky the guard runs for no commit whose work tree
is elsewhere. This repository's `make hooks` sets its own `.githooks` by absolute path.
A project without these lines still gets the [main-checkout](#main-checkout) Bash rule, which reads command text:
it blocks an agent's commit in the main checkout, but not the Human's.

## Recovery initialization budget

The unfinished-file classifier charges 128 entries and 64 KiB before its empty-template, bare `git init`,
without refunding that allowance to the final directory size. It covers transient files as well as persistent
ones. This is private classifier overhead within the shared 2000-entry/64-MiB recovery budget, not another allowance.
The subsequent source reads, snapshots, child input/output, validation reads and payload writes are charged separately.

The bound follows Git's [2.30 initialization](https://github.com/git/git/blob/v2.30.0/builtin/init-db.c)
and [2.50.1 initialization](https://github.com/git/git/blob/v2.50.1/setup.c):
with no template, inherited config, shared mode or worktree, at most seven config setters write format,
object format (SHA-256 only), file mode, bare mode, and the optional symlink, case and Unicode results.
Each setter parses and maps the prior config and writes its replacement through `config.lock`, then renames it
([config writer](https://github.com/git/git/blob/v2.50.1/config.c)).
The config contains only those fixed keys and scalar values; it grows monotonically and stays below 1 KiB.
For each of seven setters, two input passes, generated replacement material and the write cost at most 4 KiB,
28 KiB in total. The generated default HEAD and its lock fit within another 4 KiB. The remaining half of the
64 KiB envelope covers configuration rereads between initialization phases and filesystem probes.
Empty file/symlink probes, including macOS's
[Unicode probe](https://github.com/git/git/blob/v2.50.1/compat/precompose_utf8.c), leave the total below 64 KiB.
The entry allowance covers the repeated lock/config inspections and creations, six generated directories,
HEAD/ref probes and the filesystem probes; it is deliberately not the final eight persistent entries.
The [files ref backend](https://github.com/git/git/blob/v2.50.1/refs/files-backend.c) writes HEAD through
`HEAD.lock`; bare initialization with no log policy writes no reflog.

Before any old snapshot enters the store, validation requires exactly the six directories plus regular,
single-link `HEAD` and `config`, each at most 1 KiB. Any unexpected output refuses recovery.
Tests exercise both accepted object formats with real system Git, check the precharged envelope and
refusal before init with insufficient headroom. These checks complement the source-derived transient bound;
final output inspection alone cannot measure a child's deleted or renamed files.
