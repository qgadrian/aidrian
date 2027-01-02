# aidrian harness

###### what is this (concept)

* Think this harness of a mini-team
* Think of yourself of the product manager of such team
* Goal is to automate as much as possible (for details see below/read docs/ask your LLM)
* Goal is to loop engineer projects and make them feed themselves
* Goal is to work on your projects "product driven" rather than "coding driven"

###### what is this (disclaimer)

* Supports Claude Code, Codex and OpenCode (agents, hooks, skills, side effects...)
* Very opinionated, it might be extended or not
* Very opinionated, deterministic behavior preferred ("less AI" for things that do not need it)
* Vibe coded and maintained _holistically_

###### what is this (how it works)

* You (your project) defines a set of "rules" (read the docs)
  * a config to define harness behaviour (review cycle, merge logic, automation level, etc...
* Knowledge is indexed inside the `.aidrian/` folder
* Agents/skills read your docs to know how they should work
* Think of `task -> (development -> review -> fix)+ -> release`

## Concepts

- **The Human**: what agents call the person running the session. [`names`](docs/config.md#names) changes it.
- **Knowledge bucket**: a folder of Markdown docs with one team's rules, and its index in `.aidrian/knowledge/`.
- **Project folder**: `.aidrian/` at the repository root. It holds `config.json` and the bucket indexes.
- **State folder**: one folder per project outside the repository, for plans, handoff briefs, lessons, and the dispatch log.
- **Tag**: a word, such as `testing`, that marks a doc in a bucket index. An agent reads the docs with the tags its task needs.
- **`always` doc**: a doc in a bucket that every agent reads, whatever the tags.
- **Orchestrator**: the agent that splits a task into parts and dispatches each one to the right agent.
- **Autopilot**: the skill that runs one task from issue to pull request without the Human, or takes over a session already under way.
- **Review bot**: the GitHub app that reviews each pull request. The agents wait for it, then fix what it finds.
- **Task worktree**: a git worktree in `.worktrees/`, one per task, so the main checkout stays clean.
- **Dispatch**: one agent handing a task to another. The dispatch log records each one.
- **Slice**: one part of a larger task, built on its own branch.

## Prerequisites

- Node 22 or later, and git.
- Claude Code 2.1.314 or later, Codex CLI, or both. OpenCode 2.0 or later runs the start lines, the hooks
  after a tool call, and a root session's Stop and end hooks, with [optional session guards](docs/providers/opencode.md#optional-session-guards), and its
  hook scripts need Node 22 on its service's PATH ([Running aidrian](docs/providers/opencode.md#running-aidrian)).
- The GitHub CLI, signed in with `gh auth login`. The `aidrian pr`, `aidrian report`, and `aidrian worktree` commands,
  and the `pr-*` skills, call `gh`.
- Optional: a review bot. The default is `chatgpt-codex-connector[bot]`, the Codex GitHub connector, which reviews pull requests.
  Without one, see [No review bot](docs/config.md#no-review-bot).
- Optional: an issue tracker. The [tracker reference](plugins/aidrian/skills/knowledge/references/tracker.md) says how agents use it.

## Install

### Claude Code

Run these in a terminal:

```sh
claude plugin marketplace add qgadrian/aidrian
claude plugin install aidrian@aidrian-harness
```

Optional: the [Claude mod](docs/claude-mod.md), a band above the prompt with the handoff verdict and the session's
pull requests, a pane, and notifications. It needs the `aidrian` plugin:

```sh
claude plugin install aidrian-mod@aidrian-harness
```

Optional: the [TypeScript language server](docs/providers/claude-code.md#typescript-language-server), the official
one with tsserver's V8 old-generation heap capped at 3072 MB; its RSS can pass that somewhat.
It runs `typescript-language-server` from `PATH`, 6.0.1 or later to restart cleanly after tsserver hits the cap, and
6.x needs Node.js 22.22.2 or newer, so install that first. Then turn `typescript-lsp@claude-plugins-official` off,
since only the first registered TypeScript server serves `.ts` files, and install the capped one at the same scope:
off in `~/.claude/settings.json` with the install below, or off in one repository's `.claude/settings.local.json`
with `--scope local` added, run in that repository.
A repository whose `.claude/settings.json` turns the official plugin on overrides the user-wide `false`,
so in such a repository also set `"typescript-lsp@claude-plugins-official": false` in its `.claude/settings.local.json`.

```sh
npm install -g typescript-language-server@latest typescript
claude plugin install aidrian-typescript-lsp@aidrian-harness
```

### Codex

Run these in a terminal:

```sh
codex plugin marketplace add qgadrian/aidrian
codex plugin add aidrian@aidrian-harness
aidrian_dir="$(ls -d "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/aidrian-harness/aidrian/*/ | sort -V | tail -1)"
node "${aidrian_dir}codex/install-agents.mjs"
```

The last two lines install the agents from the newest installed version.
Then open Codex and trust the plugin's hooks in `/hooks`.
Installing from a private fork or mirror: [Codex](docs/providers/codex.md#private-fork-or-mirror).

### OpenCode

On OpenCode 2.0 and later the plugin runs each session's start lines, the hooks after a tool call, the session ledger
among them, and a root session's end. At root idle, the Stop hook can request another model turn.
No aidrian tool guard holds an OpenCode session until the plugin option `sessionGuards: true` adds them
([optional session guards](docs/providers/opencode.md#optional-session-guards), [its limits](docs/providers/opencode.md#limits)).
Run this in a terminal:

```sh
opencode plugin add 'github:qgadrian/aidrian#main::path:plugins/aidrian'
```

The skills arrive with the plugin: on OpenCode 2.6.4, mention `@knowledge` to load the project's rules. The agents do
not. Each user installs them once per machine, as managed Markdown in the global agents folder. The installed plugin
runs the install too, from its own package root, but it puts `aidrian` on the `PATH` of an OpenCode shell alone, so a
reader at their own prompt starts from a clone instead, at the ref the plugin runs. Check each action, then repeat
with `--apply`, then restart the service ([managed global setup](docs/providers/opencode.md#managed-global-setup)):

```sh
git clone --depth 1 --branch main https://github.com/qgadrian/aidrian.git && cd aidrian
node plugins/aidrian/scripts/opencode-agent-setup.mjs install --review-team
node plugins/aidrian/scripts/opencode-agent-setup.mjs --apply install --review-team
opencode service restart
```

A session started after that restart lists the roles; a host already running is not known to pick one up.
A `preserve` action is a role the setup leaves alone, with the reason beside it, and
[managed global setup](docs/providers/opencode.md#managed-global-setup) says what each reason asks of the reader;
`unchanged` is a role whose file already matches the packaged definition, which is what a repeat of these commands
reports for every role it wrote. That section also resolves the installed package's root, for the reader who runs
these commands from an OpenCode shell with no clone and no ref to match, as `scripts/opencode-agent-setup.mjs`:
the `plugins/aidrian/` prefix above is the path inside a checkout.

`--review-team` selects six roles: the primary `aidrian-coordinator`, and the subagents `aidrian-code-reviewer`,
`aidrian-product-manager`, `aidrian-ux-researcher`, `aidrian-ux-specialist` and `aidrian-architect`. It sets no model.
The install also writes every packaged role a selected role may dispatch, and the roles those dispatch, so the
coordinator arrives with each subagent it routes to, such as `aidrian-agent-issue-writer`; the preview lists them all.
It is one selection of the [31 packaged roles](docs/agents-and-skills.md), not all of them, and a skill reaches only
for roles that are installed, so name the ones a project needs instead, as `install aidrian-coordinator aidrian-explorer`.

The setup writes `aidrian-coordinator` as a primary agent, beside Build and Plan, and every other role as a subagent,
which a session reaches by name rather than from the agent switcher
([what the install wrote](docs/providers/opencode.md#managed-global-setup)).
The hooks need Node 22 on the PATH of OpenCode's background service. Pinning a release, a project entry, and what
runs there: [OpenCode](docs/providers/opencode.md).

#### Coordinated launch (optional)

Add `"orchestration": true` to the plugin's `options` in the global
`$XDG_CONFIG_HOME/opencode/opencode.json` (by default `~/.config/opencode/opencode.json`), which turns the entry
`plugin add` wrote there from a string into an object. Change that entry in place, keeping its ref and any
`sessionGuards` already in its `options`: a second entry of this plugin fails as `Duplicate plugin ID: aidrian`
([coordinated sessions](docs/providers/opencode.md#coordinated-sessions-and-personal-settings)).

```jsonc
{ "package": "github:qgadrian/aidrian#main::path:plugins/aidrian", "options": { "orchestration": true } }
```

Then restart the service again, because the plugin reads that option as it loads:

```sh
opencode service restart
```

### In CI

CI needs no plugin. Give the job Node 22 or later, and pin a tag or commit instead of the default branch:

```sh
git clone --depth 1 --branch <tag> https://github.com/qgadrian/aidrian.git /tmp/aidrian-harness
/tmp/aidrian-harness/plugins/aidrian/bin/aidrian check
/tmp/aidrian-harness/plugins/aidrian/bin/aidrian lint
```

Updates, install errors, and installing from a checkout: [Claude Code](docs/providers/claude-code.md), [Codex](docs/providers/codex.md),
[OpenCode](docs/providers/opencode.md).

## Quick start

Run the commands below in a terminal, at the root of the project's repository. Step 3 then opens a session.
Inside a Claude Code session, `aidrian` is already on the PATH. In a terminal, put it there first; for Claude Code:

```sh
plugin=$(claude plugin list --json |
  node -p 'JSON.parse(require("fs").readFileSync(0)).find((p) => p.id === "aidrian@aidrian-harness").installPath')
export PATH="$plugin/bin:$PATH"
```

If that fails, run the commands from the plugin folder instead: [Running aidrian](docs/providers/claude-code.md#running-aidrian).
For Codex, see [Running aidrian](docs/providers/codex.md#running-aidrian); the OpenCode bridge puts it on the PATH of a
local shell, by the 2.4.0 source ([Running aidrian](docs/providers/opencode.md#running-aidrian), [Limits](docs/providers/opencode.md#limits)).

1. Set up the project folder and index the existing docs:

   ```sh
   aidrian init                  # creates .aidrian/config.json
   aidrian-knowledge init docs   # indexes the folder of Markdown docs; name yours if it is not docs
   aidrian check                 # prints ok, or one line per problem
   ```

   No Markdown docs yet? Skip the middle line, and run it once the project has a folder of them.

2. Commit `.aidrian/` and push it to the default branch. New task worktrees start from there.

3. Start a session with the orchestrator, the agent that splits work and routes each part:

   ```sh
   claude --agent aidrian:orchestrator
   ```

   In Codex, ask the session for the `aidrian-orchestrator` agent by name.

[Adopting in a project](docs/adopting.md) finishes the setup: tags, `always` docs, `AGENTS.md`, and the team's install.
Or the Human runs the `harness-setup` skill, `/aidrian:harness-setup` in Claude Code (in Codex, by name):
it does step 1 and that page in one session. It asks its questions before writing, shows the docs before writing them,
and prints the commit for step 2.
On a set-up project, it says what to fix.

## Let the terminal follow a handoff

With the [fully automatic handoff](docs/handoff.md#continue), a session that runs long hands its work to a new
background session. Run this once, in a terminal, so the terminal that ran the old session switches to the new one,
and to each session after it:

```sh
aidrian shell-init zsh --install    # for bash: aidrian shell-init bash --install
```

Update the plugin first, `claude plugin update aidrian@aidrian-harness` for Claude Code
([Update](docs/providers/claude-code.md#update)): an older copy answers `unknown command: shell-init`. Check that the
`aidrian` the terminal runs is the new one.
It writes a marked block to `~/.zshrc` (or `~/.bashrc`), and changes no other line. The block is the shell function
itself, `function claude`, which runs `claude` as before; when a handoff ends the session, it opens the new one with
`claude attach`. No plugin code runs when a terminal starts. Run again after a plugin update, it replaces the block
with the current one; a session says when the block is older than the plugin, and when its terminal will stay
behind at a handoff, as when a launcher or an editor command started it. An alias for `claude` that points
elsewhere, such as `alias claude=~/.claude/local/claude`, runs past the function, and the block says so on stderr.
Most people type `claude` and need nothing more. `--wrap` is an advanced option, only for a launcher script on PATH
that ends in `exec claude "$@"`, such as `claude-work`: `aidrian shell-init zsh --install --wrap claude-work` lets
that script's terminal follow too ([Replacing the terminal](docs/handoff.md#replacing-the-terminal)).
Sessions never run it for the Human: the agent gate refuses it, and a session hands over the command with `!` instead.
Open a new terminal for it to take effect. To undo it:

```sh
aidrian shell-init zsh --uninstall  # removes the block and nothing else
```

Without it, nothing changes: the old session stays open beside the new one, and its last line names the command that
opens the new one. [Replacing the terminal](docs/handoff.md#replacing-the-terminal) has the details.

## What is in the plugin

### Commands

Run `aidrian` or `aidrian-knowledge` with no arguments to list every subcommand and its options.

| Command | What it does | Read more |
| --- | --- | --- |
| `aidrian init` | Creates the project folder. | [Setting up](docs/project-folder.md#setting-up-and-checking) |
| `aidrian check` | Checks the project folder and its indexes. | [Setting up](docs/project-folder.md#setting-up-and-checking) |
| `aidrian lint` | Lints the project's skills, agents, paths, knowledge size, banned terms, the review config, and persona docs. | [Setting up](docs/project-folder.md#setting-up-and-checking) |
| `aidrian state` | Prints the state folder. | [Local state](docs/project-folder.md#local-state) |
| `aidrian plan` | Marks a local plan's slice, or the plan itself, with its status, and records an outcome that changes no slice. Names the other sessions that marked the plan recently, and refuses nothing by them. | [Marking a plan](docs/project-folder.md#marking-a-plan) |
| `aidrian mcp` | Reviews and generates project MCP configuration for Claude Code and OpenCode. | [Shared MCP servers](docs/project-folder.md#shared-mcp-servers) |
| `aidrian worktree new` | Creates a task worktree. | [Task worktrees](docs/project-folder.md#task-worktrees) |
| `aidrian worktree cleanup` | Removes the task worktrees whose work merged. | [Task worktrees](docs/project-folder.md#task-worktrees) |
| `aidrian pr await-review` | Waits for the review bot. | [`pr-review-loop`](plugins/aidrian/skills/pr-review-loop/SKILL.md) |
| `aidrian pr attest` | Records the review the review gate asks for before the bot. | [Review gate](docs/config.md#review-gate) |
| `aidrian pr checks` | Gives a one-line verdict on the checks. | [`pr-merge-when-green`](plugins/aidrian/skills/pr-merge-when-green/SKILL.md) |
| `aidrian pr auto-merge` | Says whether a session may merge a pull request unasked (`--check`), or whether it merged. | [Auto-merge](docs/config.md#auto-merge) |
| `aidrian pr disposition` | Decides what to do with one review finding. | [`pr-review`](plugins/aidrian/skills/pr-review/SKILL.md) |
| `aidrian test changed` | Runs only the test files a change touches, the local check before a push; CI runs the full suite. | [Push first](docs/hooks.md#push-first) |
| `aidrian test run` | Runs one test command, in the background too, and records how it ended, so a pull request body can cite it. | [Check runs](docs/hooks.md#runs-that-outlast-a-call) |
| `aidrian wait` | Waits in one call for a command the host moved to the background, and prints its exit code and the end of its output. | [Waiting for a long command](docs/hooks.md#waiting-for-a-long-command) |
| `aidrian commit-msg` | Checks a commit message. | [Commit messages](docs/hooks.md#commit-messages) |
| `aidrian pre-commit` | Refuses a commit in the main checkout, one that newly stages a git-ignored file, or one that adds a conflict marker, while `git.mainCheckout.guard` is on. | [Commit guard](docs/hooks.md#commit-guard) |
| `aidrian lesson` | Keeps the lesson inbox. | [Lessons](docs/lessons.md#commands) |
| `aidrian handoff` | Checks a session handoff brief, and arms the continuation that resumes from it. | [`session-handoff`](plugins/aidrian/skills/session-handoff/SKILL.md) |
| `aidrian push-preflight` | Says whether the host would let a run no Human attends push to the remote of the folder it will work in, `--cwd` or this one, before it starts work. | [The push preflight](docs/handoff.md#the-push-preflight) |
| `aidrian shell-init` | Prints the shell function that opens the new session in the same terminal after a background handoff; `--install` adds it to the shell's startup file once, `--wrap` (advanced) also under a launcher script's name, `--uninstall` removes it. | [Let the terminal follow a handoff](#let-the-terminal-follow-a-handoff) |
| `aidrian sessions idle` | Lists the background sessions the harness started that a host still holds while idle, their turn ended or waiting on a response, which may be mid-task, with the line that stops each; it stops nothing. | [Idle sessions](docs/handoff.md#idle-sessions) |
| `aidrian quorum` | Runs Codex as a quorum adversary or advocate, checks a quorum ledger's citations, prints a mode's roles and caps from config.json, says what happens to one product decision, and records work continuing on a product ruling. | [Local state](docs/project-folder.md#local-state) |
| `aidrian decisions resolve` | Says whether an agent may settle one decision or must ask the Human. | [Decisions](docs/config.md#decisions) |
| `aidrian decisions list` | Lists the decisions agents made alone, from the markers in the indexed docs. | [Decision markers](docs/project-folder.md#decision-markers) |
| `aidrian decisions set` | Records the Human's answer on one decision. | [Decision markers](docs/project-folder.md#decision-markers) |
| `aidrian decisions undo` | Puts back the wording one decision replaced and removes its lines, or refuses and writes nothing. | [Decision markers](docs/project-folder.md#decision-markers) |
| `aidrian decisions residuals` | Sets a pull request body's accepted residuals beside the decisions on record and ADR consequences, checks the judgment, and keeps each clean verdict while the residual and the record are unchanged. | [Accepted residuals against decisions](docs/review.md#accepted-residuals-against-decisions) |
| `aidrian report` | Shows what each agent type cost and read. | [The report](docs/dispatch-log.md#the-report) |
| `aidrian report docs` | Lists the knowledge docs agents read. | [Doc reads](docs/dispatch-log.md#doc-reads) |
| `aidrian report sessions` | Shows what each session cost. | [Sessions](docs/dispatch-log.md#sessions) |
| `aidrian report reviews` | Shows the review bot's rounds and findings. | [Reviews](docs/dispatch-log.md#reviews) |
| `aidrian report health` | Flags each signal past its threshold. | [Health](docs/dispatch-log.md#health) |
| `aidrian-knowledge route` | Lists the docs to read for a tag. | [Knowledge commands](docs/knowledge.md#commands) |
| `aidrian-knowledge search` | Finds docs by words. | [Knowledge commands](docs/knowledge.md#commands) |
| `aidrian-knowledge init` | Drafts the index for a docs folder. | [Indexing](docs/knowledge.md#indexing-a-repository-that-has-docs-but-no-buckets) |

### Agents and skills

[Agents and skills](docs/agents-and-skills.md) lists each one, grouped, with what it does. In short:

- **Coordination**: the `orchestrator` agent splits work and routes each part; the `autopilot` skill runs one task unattended, or takes over a session already under way with `--continue`.
- **Planning**: agents that plan, design, and write tracker issues, and skills that plan an issue or review a plan.
- **Build**: backend, frontend, and docs agents, and the skills that build an issue or a plan to a draft pull request.
- **Pull requests and review**: `code-reviewer`, `security-engineer`, and the skills that write, review, and fix pull requests.
- **Product, design, support, and growth**: agents for product rules, UI and UX, support answers, and marketing.
- **Harness**: `harness-librarian`, and the skills that set up the project and load and update its knowledge and lessons.

Claude Code names an agent `aidrian:<agent>` and runs a skill as `/aidrian:<skill>`.
Codex names an agent `aidrian-<agent>`; ask for a skill by name.

## Docs

| Doc | Read it to |
| --- | --- |
| [Adopting in a project](docs/adopting.md) | Finish setting up a project. |
| [Claude Code](docs/providers/claude-code.md) | Update the plugin and see how Claude Code runs it. |
| [Codex](docs/providers/codex.md) | Update the plugin and see how Codex runs it. |
| [OpenCode](docs/providers/opencode.md) | Install the plugin on OpenCode, and see what runs there and what does not. |
| [Claude mod](docs/claude-mod.md) | Install the band, pane, and notifications, or the status line fallback. |
| [Agents and skills](docs/agents-and-skills.md) | Find the agent or skill for a job. |
| [Agents](docs/agent-sources.md) | See how the agent sources are written and built. |
| [Architecture](docs/architecture.md) | See how the plugin's parts fit together. |
| [Project folder](docs/project-folder.md) | Know the `.aidrian/` folder, the state folder, and task worktrees. |
| [Config](docs/config.md) | Change a setting in `config.json`. |
| [Knowledge buckets](docs/knowledge.md) | Write and index the project's rules. |
| [Hooks](docs/hooks.md) | See what each hook blocks, and turn one off. |
| [Dispatch log](docs/dispatch-log.md) | See what agents cost and read. |
| [Lessons](docs/lessons.md) | Use the lesson inbox. |
| [Contributing](docs/contributing.md) | Change the plugin itself. |
