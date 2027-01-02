# The project folder

A project that uses the aidrian plugin keeps everything the plugin reads in one folder: `.aidrian/` at the project root.
The plugin's commands, hooks, agents, and skills find the project's knowledge and settings there.
Nothing else in the project configures the plugin.
What the plugin writes on one machine, such as plans and lessons, goes to a [state folder](#local-state) outside the repository.
Task worktrees go in `.worktrees/` at the repository root, which git ignores.

[`examples/consumer`](../examples/consumer) is a complete, checked example.

## Structure

```text
.aidrian.json                    names another folder as the project folder (optional, committed)
.aidrian.local.json              adds knowledge sources, model choices, names, telemetry settings, agent gates, decisions, and the auto-merge, review-approvals, background handoff, and product feedback choices on one machine (optional, git-ignored)
.worktrees/                      task worktrees, one folder per branch (git-ignored)
.aidrian/
├── config.json                  the folder version and the project settings (committed)
├── terms.json                   the banned terms, when config.json terms.file names it here (optional, committed)
└── knowledge/<bucket-id>.json   one index per knowledge bucket (committed)
```

The committed files are JSON, and the project folder holds nothing else.
The docs a bucket indexes stay where they are: each index names its doc folder in `dir`.

- `config.json` needs `version`; every other key is optional. [config.md](config.md) lists the keys.
- `knowledge/<bucket-id>.json`: the file name is the bucket id. [knowledge.md](knowledge.md) describes the file.
  Buckets load in file-name order, so `10-engineering.json` comes before `20-product.json`.
- `terms.json`: the [terms file](config.md#terms); config.json `terms.file` may name another place.

## Location

The project root is the nearest folder, at or above the current one, that has `.aidrian.json` or `.aidrian/config.json`.
In a git checkout the search stops at the checkout's top folder.
In a git worktree that is the worktree itself, so a branch reads its own committed knowledge.
A worktree whose branch has no project folder has no project, even inside a main checkout that has one: the hooks stay silent there.
`aidrian check` there says the worktree was created before the project folder was committed and pushed.

To keep the folder somewhere else, commit `.aidrian.json` at the project root:

```json
{ "dir": "tools/aidrian" }
```

`dir` is the relative path of a folder inside the project.
Every `.aidrian/` path in this document then starts with `tools/aidrian/` instead.
`.aidrian.json` is the only place that moves the folder; nothing inside the folder names its own location.

## Versioning

`version` in `config.json` is a whole number that names the format of the whole folder: the config keys and the index files.
This plugin reads version 1 only.
When `version` is missing, older, or newer, `aidrian check` fails with a link to [Migrating](#migrating),
every other `aidrian` command that reads `config.json` stops with the same error, and the hooks read nothing else from the folder.

A release that changes the format raises the version and lists, under Migrating, what a project changes.

## Setting up and checking

`aidrian init` creates the folder and keeps its local state out of git. Run it at the project root:

```console
$ aidrian init
wrote .aidrian/config.json
added to .gitignore: .aidrian.local.json, .worktrees/
next: add a knowledge index with aidrian-knowledge init <folder of docs>, then run aidrian check
```

It writes `config.json` with `version` alone, and adds each `.gitignore` line for an entry git does not ignore yet:
`.aidrian.local.json`, the [worktrees folder](#task-worktrees), and the [state folder](#local-state) when config.json puts it in the repository, which `aidrian check` warns about and the review-record commands refuse ([review.md](review.md#the-record)).
Init writes only inside the checkout it runs in.
In a linked worktree, a folder that resolves into the main checkout, such as the default `.worktrees`, is left to the main checkout's own `.gitignore`.
It never overwrites a file. Run again, it prints `nothing to do: .aidrian is set up`.
It writes nothing at all when a symlink would take a write outside the project, or a `.gitignore` outside its own folder.

`aidrian check` validates the whole folder. Run it locally and in CI. It prints `ok`, or one line per problem and exits 1:

- `.aidrian.json`, when present: valid JSON, no key but `dir`, and `dir` inside the project.
- `config.json`: the version first, then every key and value. With `github.autoMerge.allow` true and `review.visual`
  unset, a screen file git tracks is a warning, not a failure: [Auto-merge](config.md#auto-merge).
  While `github.requiredChecks` has entries and `github.conditionalChecks` is empty, check says that any check those
  entries do not name may report `SKIPPED` or `NEUTRAL` and a head with it still reads ready, and names
  `github.conditionalChecks` as the setting that changes it. With `github.autoMerge.allow` true it is a `warning:`,
  since nothing reads the skipped names before such a merge and the verdict alone decides; otherwise it is a `note:`,
  since `aidrian pr checks` prints every skipped name for the person who merges. Either way the check does not fail.
  It states what those two lists permit, from the configuration alone: it reads no workflow file and no check a forge
  reported, so it never says whether the entries cover the checks that run ([Limits](config.md#limits)).
  A project that configures no `github.requiredChecks` at all gets no such line; that one is the project run
  preflight's own auto-merge blocker, which names the empty list
  ([Auto-merge and CI](project-run-setup.md#auto-merge-and-ci)).
- Every knowledge index, as [knowledge.md](knowledge.md#checks) describes.
- `.aidrian.local.json`, when present: every source, as [Local knowledge sources](#local-knowledge-sources) describes,
  `models`, as [config.md](config.md#models) describes, `names`, as [config.md](config.md#names) describes,
  and `github.autoMerge`, the machine's auto-merge choice: `{ "enabled": true }` or `{ "enabled": false }`, or the older `"on"` or `"off"`.
  Unset follows the team's `github.autoMerge.default` for an attended merge, and is off for a merge no Human
  asks for, which needs this machine's own `{ "enabled": true }` ([merge trust](review.md#merge-trust)).
  When it turns auto-merge on and config.json `github.autoMerge.allow` is false, check prints
  `warning: auto-merge is on locally but the team does not allow it`, and does not fail.
  Whenever it turns auto-merge on, allowed or not, check prints a `note:` line that says this machine consents to
  merging with nobody watching and names the file to delete to withdraw it, and does not fail: the consent is correct,
  and the note is where a person sees it at all ([Auto-merge](config.md#auto-merge)).
  `github.unattendedWaiver`, the machine's [unattended waiver](config.md#unattended-waiver) choice, takes the same shapes, and unset is off,
  unless the team sets [`solo`](config.md#solo).
  When it is on and config.json `github.unattendedWaiver.allow` is false, check prints
  `warning: unattended waiver is on locally but the team does not allow it`, and does not fail.
  These two are the only `github` keys the file takes; an error in that group reads both `"off"`.
  `reviewApprovals`, the machine's [review approvals](review.md#sign-off-by-the-human) choice, must be `"on"` or `"off"`;
  anything else is an error, and it reads `"off"`.
  `handoff` reads two keys. `background`, the machine's [background handoff](handoff.md#the-background-route) choice, is
  `"on"` or `"off"`; another value is an error, and it reads `"off"`. Unset is off, unless the team sets
  [`solo`](config.md#solo). `maxTokens`, the machine's own token ceiling for the handoff reminder, is a whole number of 0
  or more and replaces the team's `session.handoff.maxTokens` on this machine; another value is an error and the team's
  value stands ([Keys](config.md#keys)). It is read only from the main checkout's file.
  `autonomy`, the machine's [full autonomy](config.md#full-autonomy) choice, reads only `full`, `{ "enabled": true }` or
  `{ "enabled": false }`; another value is an error, and it reads `"off"`. Unset is off, unless the team sets `solo`.
  When it is on and config.json `autonomy.full.allow` is false, check prints
  `warning: full autonomy is on locally but the team does not allow it`, and does not fail.
  None of these three warnings prints when config.json was not read, missing, not parsed, or of another version:
  check names that error instead, since an unread file says nothing the team allows.
  When git tracks `.aidrian.local.json`, in any case, a branch could carry it,
  so `github.autoMerge`, `github.unattendedWaiver`, `reviewApprovals`, `handoff.background`, and `autonomy.full` read `"off"` and check names the
  error, with the fix `git rm --cached .aidrian.local.json`. So does a checkout where git cannot say whether it tracks the file.
  In either case `handoff.maxTokens` is ignored, with the same error, and the team's ceiling holds.
  `review.productFeedback` takes only `auto`, true or false. In the main checkout's file, a tracked copy, or a checkout where git
  cannot say, has its value ignored and the same error: [Product feedback](config.md#product-feedback).
  A key the plugin does not read, such as one a newer release adds, top-level or a field inside a setting, is a warning,
  and the check passes; the key is ignored, and the rest of the file applies: [Plugin version](config.md#plugin-version).
- The project's own agents, where a host that reads another folder than they live in is set up here, by that host's own
  setup probe: check warns with the count, the IDs, each refused source and its reason, and
  `aidrian agents sync --opencode`, the one command that fixes it ([A project's own agents](#a-projects-own-agents)).
  It is a warning: the exit code does not change for it, and a project no host's probe answers for gets no line.
- `.gitignore`: git ignores `.aidrian.local.json`, and the worktrees and state folders when they are inside the repository.
- This checkout's `core.hooksPath`, when one is set: the folder it names is there. Git resolves a relative one against
  the top of the working tree and never follows a `.git` file's gitdir pointer, so `.git/hooks` names nothing in a linked
  worktree, and a hooks path that names nothing is no error to git: it starts no hook and says nothing, and every commit
  under it succeeds with no [guard](hooks.md#commit-guard) run. The check names that path and fails, the same as a reader
  that cannot read; it says nothing when the folder is there, when no hooks path is set, and when git cannot answer.

On success it also prints the state folder, the size of the `always` docs against their
[budget](config.md#knowledge-budgets), the longest index summary against
[`knowledge.summaryChars`](config.md#keys) on a line of its own, and the readiness line below:

```console
$ aidrian check
ok: .aidrian (2 buckets, 8 docs)
state: /home/you/.local/state/aidrian/projects/notes-1a2b3c4d
budget: 2479 of 16384 always-doc bytes (engineering 2479, product 0)
summaries: longest 148 of 160 characters ("docs/knowledge/engineering/sync-protocol.md", 12 characters left)
readiness: specialists claude 31, codex 31, opencode 31; skills 40; model pins 0 of 0
```

### Readiness

A session needs four things before it starts work: the project's knowledge, the specialists it may call, the skills it
may load, and the models the project gives them. The first three lines above report the knowledge; `readiness:` reports
the other three, from the plugin copy that runs: the specialists in each host's generated catalog, the skills both hosts
read as they are, and how many of the [`models`](config.md#models) pins that copy can confirm.

Anything the check cannot establish is an error, not a zero, so a session names it rather than proceeds past it:

- A catalog folder it cannot read prints `unread` on the line, and an error saying the copy cannot say which specialists
  a session may call, or which skills it may load, with the model pins it leaves unconfirmed.
- A pin for an agent that host's catalog in this copy does not ship is an error. config.json validates an agent name
  against one host's folder, so a name another host's folder lacks passes that check, and that host would otherwise drop
  the pin from every dispatch without a word.

The [start lines](hooks.md#start-lines) name the same problems in the main session, and print nothing when there are none.

In a Claude Code session, `aidrian` is on the PATH while the plugin is enabled. It needs Node 22 or later.
Elsewhere, run it from the plugin folder the host installed: [Claude Code](providers/claude-code.md#running-aidrian),
[Codex](providers/codex.md#running-aidrian). In CI, run it from a clone: the README's [In CI](../README.md#in-ci).
`bin/aidrian` is a shell script, so run it directly, not with `node`.
Where no shell runs it, use `node <plugin folder>/lib/cli.mjs`, and `node <plugin folder>/lib/knowledge-cli.mjs` for `aidrian-knowledge`.

`aidrian lint` keeps the project's AI instructions cheap and portable, with the limits in config.json. Run it beside `aidrian check`:

- `skills`: each `.claude/skills/<name>/SKILL.md` has a one-line YAML `description` within `skills.descriptionChars`,
  and all skill names and descriptions together fit in `skills.listingBytes`. Both hosts list them in every session.
  A `SKILL.md` of 8,000 bytes or more fails, because Codex cuts it there; one above 7,500 bytes passes with a warning.
  No Markdown file in a skill's folder, its references and brief templates included, asks for `git commit --amend`:
  the [amend rule](hooks.md#bash-rules) refuses it, so the dispatch that asked is wasted. Ask for a new commit instead.
  A prohibition passes when it governs the amend directly, as "never `git commit --amend`", "instead of amending",
  or "`git commit --amend` is blocked"; write any other one that way.
- `agents`: each project agents folder of every host, `.claude/agents/*.md` and `.opencode/agents/*.md`, by that host's own
  vocabulary: a `description`, no amend asked for, and, where the host names the models and efforts a definition may ask
  for, as Claude Code does, a `name` equal to the file name and a known `model` and `effort`. OpenCode names neither, and
  takes a role's ID from the file name, so a definition there needs no `name`.
- `paths`: no tracked file holds a personal home folder such as `/Users/<name>/`; `--staged` checks the staged files only, as the index holds them.
- `budget`: the [knowledge budgets](config.md#knowledge-budgets) that `aidrian check` also holds. It prints the `always` bytes per bucket.
  `aidrian lint budget --pin` writes the docs over budget into `knowledge.budgets.baseline`: [Enforcing the budgets](config.md#enforcing-the-budgets).
- `personas`: each knowledge doc tagged `personas`, except `product-access`, has the [persona sections](personas.md#the-persona-contract),
  a `Success:` line under every `### <task>`, and no two tasks with one title.
  A `Success:` paragraph that holds a span in double quotes or backticks passes with a warning. A project with no personas passes.

`aidrian lint skills <folder>` and `aidrian lint agents <folder>` check other folders. A folder named there that is one
host's own agents folder, such as `.opencode/agents`, is held to that host's vocabulary, the same as the run above holds
it: a definition that passes one of the two passes the other.

## Shared MCP servers

Keep shared project MCP definitions in `.aidrian/mcp.json`, or beside `config.json` when the project
folder is relocated. Run `aidrian mcp` anywhere in the Git checkout or worktree. The command writes
only to that checkout.

```json
{
  "servers": {
    "metrics": {
      "command": ["node", "tools/metrics.mjs"],
      "env": { "METRICS_TOKEN": "{env:METRICS_TOKEN}" }
    },
    "docs": {
      "url": "https://docs.example.com/mcp",
      "disabled": true
    }
  }
}
```

Local servers use stdio and take a `command` array and optional `env` map. Remote servers use HTTP and
take a `url` and optional `headers` map. Set `"auth": "headers"` for a server that uses only header
credentials; this disables OAuth in OpenCode. Static protocol headers can coexist with OAuth. Common
credential headers such as `Authorization` and `X-API-Key` require a reference instead of a literal value.
Named credential values can use references too, for example `"Cookie": "session={env:SESSION_ID}"`.
Use `{env:NAME}` for secrets, including secrets embedded in arguments or URLs. Both clients expand references
in their own environment; the sync command never resolves them. OAuth sign-ins and project approvals stay
with each client.

Set `"disabled": true` on either transport to turn off a project MCP by default. OpenCode keeps the
definition with `disabled: true` for on-demand connection; the Claude Code generator omits it from
`.mcp.json`, which has no per-server disabled field. Omit the setting or set it to `false` and sync to
restore the project definition in both clients. Separate user settings and account connectors are unaffected.

For a remote OAuth server that requires a pre-registered OpenCode client, set `opencodeOAuth` to an
object with `client_id` and `client_secret` as `{env:NAME}` references and the registered `callback_port`
as an integer. Set `redirect_uri` when the registered HTTP loopback URI differs from the client default;
its port must match `callback_port`. This setting is emitted only in OpenCode and cannot be combined
with `"auth": "headers"`. Set `"opencodeOnly": true` when a server belongs in OpenCode but the equivalent
Claude Code setup is managed separately, for example by a Claude connector.

```sh
aidrian mcp preview
aidrian mcp sync --claude --opencode --dry-run
aidrian mcp sync --claude --opencode
aidrian mcp sync --claude --opencode --check
```

Select one or both clients. Preview inventories existing project definitions even without a manifest. It reports
equivalent entries, same-name conflicts, and potential aliases without printing definitions. Decide which
servers belong in the manifest; the command never merges or imports definitions automatically.

To start from an existing project `.mcp.json`, import its servers before adopting the file:

```sh
aidrian mcp init --from claude --dry-run
aidrian mcp init --from claude
```

Init creates only the manifest and refuses to replace an existing one. It imports stdio and HTTP servers,
converting `${NAME}` to `{env:NAME}` without expanding it, and stops if any definition cannot be translated.
It reads only the checkout's `.mcp.json`, with no import from OpenCode or user settings. Review literal arguments,
environment values, URLs, and headers for credentials before committing the new files.

Before syncing to OpenCode, review each HTTP server that sends headers. Init cannot tell whether a server
uses only header credentials or also needs OAuth. Set `"auth": "headers"` in the manifest for header-only
servers. Leave it unset for OAuth servers that happen to send headers.

```sh
aidrian mcp sync --claude --opencode --adopt-claude --dry-run
aidrian mcp sync --claude --opencode --adopt-claude
```

Sync owns `.mcp.json` for Claude Code and `.opencode/opencode.jsonc` for OpenCode. Adoption requires
equivalent definitions for every existing entry and refuses extra settings. Move Claude Code-only
entries to local or user scope before adopting. OpenCode-only entries can stay in a separate project
OpenCode config. Remove matching names from those files before generating the shared overlay; sync
reports collisions and refuses to replace a hand-written `.opencode/opencode.jsonc`.

Commit the manifest and the generated files together. Edit the manifest and regenerate when the
shared list changes. `--check` exits nonzero on drift without writing. User, managed, and other
directories' settings remain outside the command's scope.

## A project's own agents

A project keeps its own agents in `.claude/agents/<id>.md`, whichever host it dispatches them on. Claude Code reads that
folder itself. OpenCode reads `.opencode/agents/`, so `aidrian agents` generates a definition there per source:

```console
$ aidrian agents preview
local-reviewer: not registered (.opencode/agents/local-reviewer.md)
  local-reviewer: ignored: model
  local-reviewer: MCP server not declared by this project for OpenCode: supabase; its tools carry as ask rules, its server does not, so run `aidrian mcp sync --opencode`
$ aidrian agents sync --opencode
local-reviewer: wrote .opencode/agents/local-reviewer.md
```

- `preview` prints one line per source with its state and everything it lost on the way, never a definition's body.
  It writes nothing and exits 0, even where a source is unregistered or refused.
- `sync --opencode` retires a generated definition whose source is gone or whose source the translation no longer
  carries over, and then writes `.opencode/agents/<id>.md` for every supported source. It exits 1 when any role was
  refused, is defined twice, or could not be written; the roles it did write stand, because the rest must not wait on
  one refusal. **The retirements run first, and one file it cannot write stops neither them nor the roles after it**,
  so a definition this command retires is gone even from a run that could not finish. That covers the three states it
  retires in: a source that is gone, a source the translation no longer carries over, and a source whose grants
  narrowed in a run the budget refuses to write. It does not cover a role whose own write failed: that role keeps the
  definition it had, with the rules it had, and the run says which file it could not write. Nothing is removed because
  its replacement could not be written, since that would leave the project with no role at all.
- `--dry-run` prints what it would write and writes nothing. `--check` prints what is out of sync, refused, defined
  twice or ambiguous, writes nothing, and exits 1 when anything is: that is the line for a project's own checks. The
  two flags together are a usage error.

Every one of the four says the same thing about the same state, and each says what the rules a generated role carries
mean — a writing run before it touches the first file, the other three after their report:

```console
$ aidrian agents sync --opencode --check
local-reviewer: not registered (.opencode/agents/local-reviewer.md)
Review the permissions these definitions carry: everything is denied first, each mapped grant is asked for, and no rule is an allow.
An ask here is appended after the ordinary config rules and the last match wins, so it can replace a global permission deny for the same action and resource; a managed policies tool.use deny stays terminal. Where a rule's action could be borne by more than one of a server's published tools, the prompt names the action and not the tool, and their arguments may be identical too, so it may show no way to tell which tool will run.
What OpenCode otherwise does with an ask is its own permission resolution, which these rules do not decide: see https://opencode.ai/docs/permissions.
A shell rule is not sandboxed on OpenCode.
```

**The table is a floor, not a sandbox.** What the translation guarantees is its shape: everything denied first, an
`ask` for each grant it could map, and no `allow` anywhere, which a test holds. A grant it could not map gets no rule
and a `not mapped:` warning of its own, so read the summary as covering the mapped grants and the warnings for the
rest. It does not guarantee what a call resolves to. OpenCode decides that across its own permission layers — the dispatching session's rules, config and
managed policy, saved approvals, its plugin hook and its auto-approval flags — and this page deliberately does not
restate them: read [OpenCode's permission documentation](https://opencode.ai/docs/permissions), which is current for the
host you run. Three attempts to state that model here were each found wrong by the review after the one that wrote it,
so what is left is the part this plugin owns.

**One effect of installing such a definition is worth weighing before you do.** OpenCode appends an agent's rules after
the ordinary config rules and takes the last match, so an `ask` here lands after a global `permission` deny for the same
action and resource and **replaces** it: an operator who relied on that global rule no longer has a refusal there, and
what stands in its place is the host's own resolution — a prompt, or a saved approval satisfying the `ask` without one.
It stops at a managed hard denial — a `policies` `tool.use` deny is terminal, and no agent rule overrides it — which is
the line between this warning and the over-broad reading of it.

Two further things follow for a reader of generated roles. The table bounds what a role's own definition grants, never
what the session dispatching it grants; and a call can resolve to an allowance even though no rule in the file carries
`allow`.
An unattended dispatch with nothing else in play does fail with `permission.rejected` and
`non-interactive run cannot ask`, measured in [Project specialists](providers/opencode.md#project-specialists) — read
that as one measurement, not as the rule. Dispatch a registered role from a session whose own permissions you know.
Three lines are always printed; the fourth, above, only where a role was actually granted a shell, which OpenCode does
not sandbox.

Run it anywhere in the Git checkout or worktree; it writes only inside that checkout, under a lock in its git folder.
Commit the sources and the generated definitions together.
A run that rewrites `.opencode/agents/<id>.md` changes what the next turn of any child of that role runs, finished
children a session can still resume included, and the command cannot see them
([the limit](providers/opencode.md#limits)). Whatever the role's own rules say, the wider grant such a turn carries can
resolve to an allowance with no prompt, so sync when no session holds a resumable child of a role being rewritten, and
give replacement work a fresh child instead of resuming the existing one.

**A definition already there under the same ID is never overwritten.** A generated file carries
`# Generated by aidrian agents sync` as its first frontmatter line, read with its line endings normalized, so a
checkout that gives these committed files CRLF keeps them this command's own; nothing else claims it: a hand edit to one is
overwritten by the next sync, and deleting that line keeps the edit, since the file then reads as the project's own.
A definition without that line is kept byte for byte and reported as `hand-written`.
That is also how a project keeps one agent off OpenCode or shapes it differently.
Both spellings OpenCode reads, `.opencode/agent/` and
`.opencode/agents/`, their subfolders, and `.opencode/mode/` and `.opencode/modes/`, are searched before a source counts
as unregistered, so a project that already registered a role by hand gets no duplicate.

An ID that an `agent` or `agents` entry in `opencode.json`, `opencode.jsonc`, `.opencode/opencode.json` or
`.opencode/opencode.jsonc` also defines stops that ID alone, naming the file. Both spellings of the key are read, in
each of those four files. Which layer wins for one ID is proven by
nothing here, so the command neither writes nor retires that ID and never guesses. With no Markdown definition there,
generated or hand-written, that is the project's own answer for the ID and every mode exits 0 on it; where one for the
same ID still stands, whichever wrote it, two layers claim the role, which is a conflict: the file is left
exactly as it is, `sync`, `--check` and `--dry-run` exit 1, and the fix is to remove one of the two.
That holds whether or not the ID still has a source, and whatever wrote the Markdown definition.
A project that removed the source in the same change that added the ID to config gets the conflict and keeps
the file, not the retirement a generated definition with no source left would otherwise get, and a hand-written
definition with a config entry and no source is reported the same way.
Only a generated definition at this command's own target is ever retired. A definition whose frontmatter `name` claims a role other
than its own file name stops the whole run and writes nothing, because OpenCode takes a role's ID from that field, so
one such file makes discovery ambiguous for every role. A `name` is read in every spelling of the key and of its value
the host reads: the parser resolves `"na\x6de":` and an explicit `? name` to the same key, and reads a folded, quoted,
aliased or flow-mapped value to the same string.
**A definition's role is its file name.** Discovery keys every definition in those folders by its path stem and reads
no frontmatter to decide it, so a definition this reader cannot read claims its stem like any other, stops nothing, and
is kept and reported with the reading that failed — with a source of the same ID, with a config entry claiming it, and
with neither, where it is the only thing the run has to say. Everything else the sync needs of such a file is settled
without reading its fields: the ownership marker on its first line, a byte comparison against the render for drift, and
its measured size.

**What a file name does not settle.** OpenCode takes a role's ID from a frontmatter `name` where it holds a string, so
a definition whose `name` differs from its file name is one the host gives another ID than this does, and a second
definition written for that role collides on the **role**, not on a path: no write refuses it and the host chooses
between them, with different instructions and different permissions. Keep a definition's file name and its `name`
equal. That mismatch stops the run, in every spelling of the key and of its value: the parser resolves `"na\x6de":`
and an explicit `? name` to the same key, and reads a folded, quoted, aliased or flow-mapped value to the same string
the host reads. **`id` is not one of those keys**: OpenCode gives `theirs.md` holding `id: reviewer` the role `theirs`,
so reading `id` as an identity field stopped a project for a collision the host does not have. A `name` that is not a
string is no claim either; the host falls back to the stem for it, as it does for a document with no mapping at all.

**What the host does that a strict parser does not.** OpenCode reads these folders with `gray-matter` and **retries a
failed parse with recoverable values rewritten as block scalars**, so a document this reader refuses can still be
loaded there with its `name` intact. Measured on the installed 2.6.7 with `opencode debug agents`: a `theirs.md` whose
`description` holds `Review: carefully` loads as `reviewer`, and so does one with a tab in its indentation, while an
unterminated quote, an unclosed flow collection, an invalid escape and a second document in the block are each loaded
as nothing at all. Which class a given failure falls in cannot be told without reimplementing that retry.

**Its framing is wider than this reader's too**, so a fence this reader will not frame is no answer about the file
either. Measured the same way: a trailing space after the opening `---` loads under its `name`, so does a leading
byte-order mark, so does a block whose closing fence is written `---x`, and so does a block with no closing fence at
all whose every line below the fence is YAML. Four or more dashes on line 1 is the one shape that reader reads no
frontmatter from, and it gives such a file its own stem, as this reader does.

So **a definition this reader cannot parse, or cannot frame, holds back every role that is not installed yet**: that is
the only way one run could add a second file for a role the host already loads. What is installed keeps being checked,
rewritten and retired, so a revocation still reaches the host, and the run names the file to fix. The hold fires where
a document reached a parser — this reader's, or the wider one's — and failed there, and nowhere else: a `name:` written
in a prompt below a block that framed and read cleanly holds nothing back, and neither does a file neither reader
frames.

**The residual that leaves.** A file whose **bytes** this run never read — over the 64 KiB cap, or unreadable — may
carry a `name` the host reads and this reader never saw: an 80 KB definition loads under its `name` there. Nothing here
can know what it says, and nothing it says reaches a generated definition.

**The reader is the parser, and the parser is the host's.** `plugins/aidrian/lib/` carries the `yaml` package
(`lib/vendor/yaml`), because two of the three hosts install the plugin as a Git checkout with no `node_modules`
([the working agreement](working-agreement.md), [adr/0001](adr/0001-carry-the-pinned-yaml-parser.md)). What it reads is
therefore what any host reads, and the two readers of a definition — this one and the checkout exporter below — agree
by construction rather than by comparison. What stood here before was a reader written by hand against Node's
built-ins, and nine rounds of review found the same three defects in it: a shape a real loader reads refused, which
deletes an installed role, and a value left open read as closed, which let a source grant permissions from lines that
are no fields. **A source must now be YAML**: a document a parser refuses is refused here, where it used to be read for
the keys the mapping needs. An anchor, an alias, a folded or literal block, a tag the parser resolves and a flow
mapping are each read as the host reads them, and none of them refuses a role any more.
What this reader decides is **mapping policy**, which is a different question from syntax: a key it reads may carry
text or a list of text, so a nested map under `tools`, a scalar that reads as a number or a boolean, and a list item
that is a collection are each refused by name and line. **OpenCode's own native `tools: {read: true}` form is such a
map**, so a definition written in it is refused — `tools` (line N): a needed key cannot carry a nested map — and a
definition an earlier sync generated for that role is retired with it. That is a mapping policy and no longer a
reader's limit; whether the mapping should read the map belongs with what the sync does with a read value.
Every spelling of nothing is one verdict — `tools:`,
`tools: # cleared`, `tools: null`, `tools: ~` and `tools: ""` all leave the key without a value, and clearing a tool
list revokes a grant whichever way it is written, so none of them may preserve what another takes away. Write
`tools: []` for an empty list, and leave a key out to inherit.

**Whether the document is sound is asked of the whole document, before and independently of what the mapping reads.**
A document a loader does not resolve defines no role, so reading a field out of one and writing it into a role's
permissions grants what no loader granted. Four faults refuse a source wherever in the block they sit, each named at
its own line rather than at a key: a parse **warning**, where the parser resolved something it could not vouch for and
fell back to a plainer reading, as `tools: !typo [Read]` falls back to a plain `[Read]`; a **dangling alias**, naming
an anchor the document does not define; a **doubled key**, at any depth; and a **key that is no scalar**. None of them
asks whose key it is: an alias may carry an anchor's unresolved tag into a pair that looks clean, a tag on the root
mapping stands above every pair there is, and a fault under `notes:` once left `tools: [Read]` standing beside it and
wrote an OpenCode `read` rule out of a document the exporter — and the host's own loader — refuses.
**A key the mapping does not read is recorded by name, and no mapping policy is applied to its value**: the definition
the sync generates carries the names of the dropped keys and none of their text, so nothing of such a value reaches a
document any host parses. So a `model: sonnet # fallback: haiku`, a flow map keyed by numbers or a nested `mcpServers:`
block costs a source nothing, where a `tools:` carrying any of those is refused.
**A source refused loses the definition an earlier sync generated**, by the rule below: the bytes were read and this
reader is what could not read them, so the installed grant goes rather than standing on the reader's say-so.
A frontmatter block opened by `---` and closed by no `---` line of its own is a file this reader could not frame, and
so is one opened by a `---` line that carries anything else, a byte-order mark included; a block opened and closed
with nothing between the fences is a definition with no fields, which is read and judged like any other. The closing
fence is the **next** `---`, never a later one, so a `---` thematic break in the Markdown below is body and not a fence:
taking one for the fence read a role's own instructions as its fields.

A role is refused, with no file written and its reason printed, when the translation cannot carry it whole: a
non-default `permissionMode`, a scoped or wildcard tool rule, frontmatter no parser reads, a value the mapping cannot
carry, no `name` or one that is not the file name, no description, nothing below the frontmatter, a source that is not
a readable regular file of at most 64 KiB, a generated definition that would be larger than that, since the render adds
to what the source holds, or an ID OpenCode reserves.
What the two readers of a definition owe each other is held over a corpus generated from YAML's own constructs: for a
definition both accept, the value each gives `name`, `description`, `tools`, `disallowedTools`, `permissionMode` and
`skills`, and the set of key names each records as ignored, are equal. Over that corpus neither accepts a document the
other refuses, in either direction. Of its 3,803 documents a real loader reads, this reader refuses **none**.

Which refusals retire the definition an earlier sync generated, and which leave it exactly as it stands:

| The refusal | The generated definition |
| --- | --- |
| The source was read and does not carry over: no `name` or one that is not the file name, no description, no instructions, a mapped key with nothing after it, a value the mapping cannot carry, an unsupported `permissionMode`, a scoped or wildcard tool rule, an MCP rule whose action is one of OpenCode's own, a render past the per-file cap | Selected for retirement, because it holds rules this mapping would not write now |
| The frontmatter could not be established: a document the parser refuses, at the line it names, a key twice, a root that is no mapping, a block never closed, a warning on a value the mapping reads | Selected for retirement, unless its own table demonstrably grants nothing past the deny-all |
| The source's bytes could not be read at all: unreadable, past the 64 KiB cap, a link, a folder or no regular file | Left exactly as it stands, byte for byte |
| The run's writes would leave the folders past what one scan reads, and this role's grant narrowed | Selected for retirement, since the run cannot replace the wider rules it carries |

**What cannot be read decides which way a refusal fails, and the two unreadables are not one rule.** Where the
source's **bytes** are unavailable, the source is what cannot be read: nothing says its content changed, the installed
file came from a source that was readable when it was written, and it stands — retiring there would make one symlink in
a checkout a denial of every role in the project. Where the bytes **were** read and this reader could not establish
them, the content is in hand and the reader is what failed, so the installed grant stands on an untrusted reader's
say-so and the grant goes: a source narrowing a shell to a read-only role must not keep the shell because the reader
could not parse the file around it. Its partial fields are no help in deciding — in one such source this reader refuses
four lines above `tools` and holds nothing about tools at all, and in another it holds `tools` and holds it wrong,
empty where YAML reads `[Read]` — so there is nothing to compare and nothing to narrow the rule with.

That retirement says so in its own words, in every mode and in `aidrian check`, because it makes a different claim from
a source the translation read and refused: **whatever the source now grants, a revocation included, is not installed**,
and the fix is the frontmatter at the line the role's own refusal names. A run that said `the translation no longer
carries over` for both asserted a reading that never happened.
**A source that was read and becomes refused retires the definition an earlier sync generated for it**, so a grant the
project has since narrowed, such as a `Bash` tightened to a scoped rule, does not stay installed as the rule it used to
be. A source whose **bytes** could not be read retires nothing: it is refused by itself, and the definition an earlier
sync wrote from it is left exactly as it stands, because the source is what could not be read there.
A role that only loses tools **is** written, and the loss is named both in the output and inside the role's own prompt,
so a session that dispatches it is told by the role itself. An MCP tool a source grants **does** carry: it becomes the
`ask` rule for that one tool, under the action OpenCode asks that tool by, `<server>_<tool>` with the resource `*`, so
it is not among the tools the role is told it lost. What does not carry is the **server**: an agent definition declares
no `mcpServers` of its own, so the rule reaches a tool only where that server is configured for OpenCode,
and a role whose source names a server this project does not declare says so, naming the server and
`aidrian mcp sync --opencode`. A server is matched by the namespace OpenCode gives it, so one configured as `team.docs`
is the `team_docs` a rule names. A project that declares the server gets no warning for that tool at all. A rule this
mapping cannot carry exactly refuses that role by name — **in `tools`**: a pattern in parentheses, a glob in any
position, a name with no server or no tool, a name whose OpenCode action would be one of OpenCode's own tools, such as
`mcp__external__directory`,
and a name whose action could answer for a second tool, since the action flattens the boundary between server and tool:
`mcp__team__docs_read` and `mcp__team_docs__read` are both `team_docs_read`. That last one is one condition rather than a
list of cases, and it is the same condition the provider guide states:

> A grant whose action a second tool could claim is refused where the source **excludes** an identity sharing that
> action, where a **claimant** of the action — the rule's own server, or a declared namespace the action could be a tool
> of — is declared under **two config keys**, such as `team.docs` beside `team docs`, or where a declared claimant's own
> identity is **not granted**. Where the source grants every identity sharing the action and neither of the other two
> holds, the one rule they share carries, since it then reaches nothing the source did not name.

In `disallowedTools` those refusals do not apply, because nothing is carried from that list and an author writing one is
narrowing by intent. A plain name there bars that tool, a built-in action among them, and refuses nothing. A glob in the
tool position — `mcp__supabase__*`, or `mcp__supabase__execute_*` — bars that server's tools whose own name starts with
the literal part: a grant it covers is dropped and the rest of the role stands, and a grant of another server whose
flattened action reaches into the barred space is refused as an exact excluded twin is. Only a shape whose barred set
cannot be named is refused there — a glob in the server position, a `?`, a pattern in parentheses, or a server this
mapping cannot tell from another's — and the reason says that rather than speaking of carrying
([Export project roles](providers/opencode.md#export-project-roles) tabulates both lists).

The reserved actions are the ones OpenCode 2.6.7 asks under, read from its binary, and nothing holds that list against a
running host: a built-in added in a later release, with an underscore in its action, is carried until someone reads the
binary again.

A server only a user or global OpenCode config declares is
invisible to this, and reads here as one the project does not declare, so that a project's committed definitions never
depend on one person's machine. One inventory serves every path that reads a definition — `aidrian agents` in sync and
preview, the checkout export, and the structural comparison — so the blind spot is the same in all three, and so is the
warning. The residual that leaves is bounded on both sides: such a server can claim a rule's
action, and an approval saved for that action then covers the colliding tool as well as the granted one — but the
host's own registry collapses those two tools as well, under one effective name, so reading further configs could only
refuse the role and never write a correct rule. **A second tool of the same configured server collides the same way and
takes nothing else at all**: OpenCode normalizes a raw tool name before it builds the action, so one server publishing
both `execute_sql` and `execute.sql` offers two tools under one action, with no second server and no unread config layer
involved. Nothing here can detect that — it would need the server's published tool list, which only the running host
has — so it stands as a residual too. The unit this table grants is the **tool**, never the server, which is why a
server-wide glob in `tools` is refused; so where two published names collide, the extra reach is not confined to what
the role was trusted with — a role granted a read tool can reach a tool of the same server that writes, if that is the
one the host retained, and a server's own restraint may live outside the permission table entirely. What keeps this low
is narrower: the two colliding names have to be two operations of **different authority** rather than two spellings of
one, which is a strange thing for a server to publish. That is an assumption about servers and not a measurement, since
the published list belongs to the running server, so it is the first part of this residual to revisit
([Export project roles](providers/opencode.md#export-project-roles) carries the full statement, and the two mitigations
refused on the record).
It does not pass through the declaration at all: the rule carries
whether or not this project declares its own server, and the evaluator matches an action string without mapping it back
to a server. It is an accident class and not an attack path — whoever can write a personal config can declare any server
with any tools outright, and needs no collision to do it. The four conditions reaching it, and why the second is the
limiting one, are in [Export project roles](providers/opencode.md#export-project-roles).
Those rule shapes were read from the installed OpenCode 2.6.7 binary, where an MCP tool asks its permission as
`{ action: "<server>_<tool>", resources: ["*"] }`; no live dispatch proved them
([Export project roles](providers/opencode.md#export-project-roles)).

Nothing is read through a link, wherever one stands: a `.claude`, `.opencode`, or either folder below them that is a
link or a file refuses the run by name, since a `.claude` pointing at a personal configuration folder would otherwise
have one person's private definitions copied into files the project commits. A source that is itself a link is refused
by name too, a working link and a broken one alike, as is an entry whose name ends `.md` and is no regular file, such
as a folder: a link is not followed, which is the exporter's verdict as well, so one verdict covers both readers and no
source resolves outside the project. Each of those refuses that role by itself and **retires nothing**, for the reason
an unreadable source retires nothing. A link in a folder the host reads is refused by name and stops the whole run,
not that role alone: such a link can claim any ID through its own frontmatter `name`, and learning which would mean
reading through it, which nothing here does, so no refusal could be held to one ID. A folder whose name ends `.md`
claims no role at all and is passed over, because the host's own scan is a file glob and loads no folder as a definition.
A run whose writes would leave the folders
OpenCode reads larger than one scan reads is refused whole, before anything is written, because a folder the next run
cannot read holds no check, no update and no retirement of any role. **A limit it finds already broken refuses nothing**:
the whole plan is held to the rule each write is held to below, so a run that leaves a folder worse than it found it is
refused and one that brings it closer is not, whether or not the shrink clears the whole excess. A checkout written
under an earlier sizing policy sits past the projection above while a scan still reads it, and the only way back under
it is the rewrites that shrink it; refusing them for the excess they reduce wedged every rerun, and the rule that
retires a role whose grants narrowed then took a role whose rewrite would have fitted.
Every generated definition is measured at the size a CRLF checkout gives it, against the per-file cap and that folder
budget alike, and whether this run writes it or keeps one an earlier run wrote: the scan that reads one back reads the
file as the checkout holds it, not as the write left it, so a definition sized at its own line endings alone could pass
both on the way out and be rejected on the way back, and reserving that allowance only for the files of one invocation
let each run of LF syncs accept a little more than the next CRLF checkout can read. Every other definition in those
folders counts at the bytes the scan measured, and a file a run replaces or retires gives back the very number it was
charged, so no operation credits a byte the folder never held.
Each write is also held against what the run has already **completed**, not against the plan: a removal or a shrink
that fails frees nothing, so the write that counted on it is refused by name and the rest of the run still stands.
A write that is refused that way, or that fails outright, still selects for retirement the definition it was to
replace where that file grants something its source no longer yields, by the rule a run refused whole already follows: a role narrowed
from a shell to a read-only one must not keep asking for a shell because the run could not write its replacement.
Before a definition is removed it is read again and matched against the file the scan read, byte for byte, so a
definition changed before this run reached it is never the one a run takes away, and the lock in the git folder keeps
two runs of this command apart. That match is a read of **a file this checkout holds**, and nothing else counts as
one: every directory from the checkout root down to it is asked for with `lstat` and must be a real directory, the
file itself is opened with `O_NOFOLLOW`, and a read that does not cover the whole file is no match. The scan's own
reader follows a link to a regular file, because it answers what the host would load; this one answers whether a
file is the very one already scanned, and a link anywhere on the path reads through to a file this checkout does not
hold, whose bytes may match and whose removal is then someone else's loss. A folder below `.opencode/agents`, and
every component once discovery has run, is covered by nothing else: discovery refuses a `.md` link by name and the
run refuses a linked `.opencode` or `.opencode/agents` before it reads anything, and both of those happen earlier.
The read runs to the end of a buffer one byte longer than the file is said to hold, or to end of file, and only a file
of exactly the stat's size is accepted: a writer appending between the stat that sizes the read and the read itself
would otherwise leave the digest covering a matching **prefix**, and a prefix was leave to unlink a file that already
held more. One read was not enough to establish that, because a read may return fewer bytes than asked for without
having reached the end. The bytes hashed are also checked to be the bytes of the file whose own metadata was checked,
by device and inode, both read as exact 64-bit values: an inode does not fit a `Number`, and two files of one device
whose identifiers round to the same `Number` are two files.

**The directories are checked twice, once before the read and once after it**, each of them asked for with `lstat`
and required to be there: the walk a write is checked with passes a component that is absent, because a writer may
create what is not there yet, and a verifier may not — a descriptor goes on returning the right bytes after the file
and its folder are gone. A match is accepted only when both looks agree. The identity check above cannot answer a
redirect that keeps the file's identity — a folder **moved** out of this checkout with a link left at its old path
holds the same file, by device and inode alike — nor one put in place after the open, which a descriptor reads past.
Both of those stay, and the second look is what sees them.

**What is left, and it is wider than a swap and a restore.** A walk checks the components in order, by pathname, one
`lstat` each, so every component stands unguarded **from its own last check onward**: the first one checked is
unguarded for the rest of that walk, the read, the second walk, and the unlink or the line that follows it. A link
put at any component after its last check, with the components below it still resolving, is not refused, and nothing
has to be put back for that to hold. The residual is therefore the window **from each component's last check through
the unlink or the report**. What the two looks do refuse is a redirect in place when a look reaches that component,
which is every redirect that was there before the run and every one that stays while the second look comes round. A
third look would move the window rather than close it, since the window is what a walk by pathname leaves behind:
closing it needs an open resolved against a directory already verified, and the Node 22 built-ins this plugin is held
to expose no `openat`, no `O_PATH`, and no descriptor-relative open, while the one built-in that would, `process.chdir`,
is process-global state a library inside a host's process may not take. What remains is therefore the same class of
window as the one below, which this command has always stated rather than closed.
**None of that closes the window between the comparison and the removal.** There is no
compare-and-unlink: the match is one system call and the removal another, and `unlink` takes a path, not the
descriptor the match read, so an editor or a checkout that replaces that path in the moment between the two has its
replacement removed. No ordering of those calls prevents it, and the guarantee stops there.
That path is also the parity the refusal above does not carry: `Nothing is read through a link, wherever one stands`
is a promise about what the run **reads**, while the removal resolves by pathname for the reason just given, so the
window stated above runs through the unlink and a component redirected after its own last check takes the removal to
whatever that path names then.
The writes that free room run before the ones that take it, so a run that stops part way never leaves the folders
larger than the finished run would. Such a run still retires the generated file of a
role whose grants narrowed, since the rules in that file are wider than the ones its source now yields and the run
cannot replace them; a role that is merely out of sync, by a changed description or a reordered tool list, keeps the
definition it has and is reported as refused. Where **such a run** cannot read back the installed file's own
`permissions:` line — a hand edit to a YAML block list, say — its grants are unknown, which counts as wider, so the
file goes with the ones whose grants narrowed: an installed file that cannot be read says nothing about what it
already grants, which is the same answer reached for a source this reader could not establish.

### What replaces a hand-edited generated definition

A hand edit to a generated definition is no refusal of its source: the file is not what its source makes, so it is out
of sync like any other and the sync writes this command's own table over it, in place. Removing the ownership marker is
what keeps an edit, since the file then reads as the project's own.

That rewrite is what happens where all of these hold:

1. the scan reads every definition in the folders OpenCode reads;
2. the file claims no role but its own file stem;
3. no `agent` or `agents` entry in one of the project's four OpenCode config files claims its ID;
4. the source is there, readable, and carries over into a definition;
5. the folders take the rewrite in the run's own projection;
6. the write lands: the folders still take it against what the run has completed, and the filesystem accepts it.

Where one of them does not hold there is no rewrite, and the run names the reason. **Which reason, and what it leaves
installed, is the run's to say and not this page's.** `preview`, `--check` and `--dry-run` read the plan, so they
answer the first five and report what a sync would do, an over-budget rewrite refused among them; only a writing sync
reaches the sixth, where capacity is weighed again against the removals and shrinks that actually succeeded, so a
dry run that says it would rewrite is a statement about the plan.

Where a run may not leave the installed file carrying rules its source no longer yields, a writing sync **attempts**
to remove it — the table above is which refusals select a definition for retirement and which leave it where it
stands. The attempt re-reads the file and unlinks it only where the re-read matched the digest the scan read; either
step can fail, and then this run took nothing away at that path, so whatever stands there stands there unchanged by it.
**What a path holds after a removal that did not happen is read off the path, never taken from the failure**: the run
looks once more, and says `still there` only where the file it finds is, byte for byte, the one the scan read, since
that is the only state in which the old definition and every rule it carries are installed as they were. Where it is
not — the match found the file gone, replaced, read through a link, or too large for this reader to identify, or the
unlink found nothing to remove, and an errno proves neither way, because `unlink` may answer `EACCES` for a path that
holds no file at all — the line says that this run took nothing away there and leaves what stands there now to a look
at the path.
A retirement attempted after a rewrite that was refused or failed reports the same way, beside the role's own lines:
that role's state line is about its **source**, `out of sync` because the source narrowed the grant, and the errnos
are about the two calls, so neither of those answers whether the wider grants are still installed, and a reader was
left to infer it. Both failures of that attempt are reported, as both of a removal's are.

`aidrian check` names the gap where OpenCode is set up in the project and sources are unregistered, so a session learns
about it at check time instead of mid-task. It ends with the one command that fixes it, naming the checkout those
definitions live in, since `aidrian agents` reads the checkout it is run in and a bare command would register whatever
checkout the shell that runs it stands in; where the project sits below the top of its checkout, that command would
register another set of roles and leave these untouched, and the warning says that instead of offering it, as it does
where git could not establish a checkout at all. It asks for the inventory by name alone, which hands on no definition,
and judges the folder budget on the same projection the writing run takes: both measure each role by the definition it
renders to, so a check never claims a refusal the sync does not reach and never misses one it does. A source's own size
is no stand-in for that render in either direction — translation drops the value of every key the mapping does not read,
so a source can be larger than what it renders to, and a generated file already installed may be one the run would
rewrite smaller or retire. The gap stays a warning: a read of the
inventory that fails is reported with the path and the check's exit code is unchanged.

Two ownership markers for OpenCode roles exist on a machine that runs both tools, and neither reads the other's:
this command's `# Generated by aidrian agents sync` first frontmatter line in `.opencode/agents/<id>.md`, and the
`# aidrian-managed <id> <digest>` line the plugin's own `scripts/opencode-agent-setup.mjs` writes. A file carrying one is not claimed by
the other tool, so a project that uses both keeps each tool's files apart.

`.opencode/` is a [guarded path](config.md#auto-merge), as `.codex/` and `.claude/` are, so committing generated
definitions keeps auto-merge off for that pull request exactly as committing their `.claude/agents/` sources already
does, and a person reviews it.

## Local state

The plugin writes plans, session handoff briefs, agents' machine handoffs, review state, quorum ledgers, persona audits, pull request body drafts, the lesson inbox,
and the dispatch log on each machine. They live in one state folder per project, outside the repository, so git never sees them; the review-record commands and the merge guard refuse a state folder inside the repository's checkouts:

```text
$XDG_STATE_HOME/aidrian/projects/<project-id>/
├── plans/                local plans, and the <plan>.lock.<n> lock files aidrian plan leaves beside one it marked
├── continued-<sha256>.md private manual copy from aidrian handoff prepare (handoff.md)
├── handoffs/             session handoff briefs, which the session-continue skill reads
│   ├── .prior/           the brief a refresh supersedes, and the last brief that passed aidrian handoff check
│   └── .continue/        the handoff continuation's markers: check stamps, armed and ready continuations, chain floors, requests to end, follow records, the worktrees aidrian worktree new made per session
├── decisions/            residual-verdicts.json, the accepted residuals judged clean, as hashes (review.md#accepted-residuals-against-decisions)
├── dispatch/             machine handoffs that dispatched agents write for the orchestrator and the skills it runs
├── reviews/              review manifests, and the agents the specialist-review skill keeps warm
├── quorum/               quorum ledgers, one per plan or question file and its hash
│   ├── questions/        the question files of the quorum's decide mode
│   └── product/          the product mode's question files, in questions/, and its ledgers
├── audits/               persona-audit reports, each with its JSON sidecar and the screenshots it cites,
│                         and triage.json, the decision on each finding (personas.md#triage)
├── product-feedback/     one record.json per pull request, at <owner>/<name>/pr-<n>/ (config.md#product-feedback)
├── runs/                 project runs, one folder per run (config.md#project-run)
│   └── <run>/            snapshot.json, ledger.jsonl, summary.md, machine.json (the machine switches the driver's
│                         wait writes for confined sessions, off once 30 minutes old, config.md#project-run), and these folders:
│       ├── attempts/     one folder per attempt, <issue>.<attempt>/: the clone (work/), its git folder (git/), drop/, and cache/;
│       │                 the sweep keeps one that may hold work no commit on the forge has, with a `kept` row
│       ├── results/      each issue's result, as wait took it in
│       ├── issues/       each issue's text, as the tracker's answer gave it, which a start writes to the attempt's issue.md
│       ├── stops/        each issue's archived stop actions (stop-history.mjs)
│       └── logs/         each attempt's session log, <issue>.<attempt>.jsonl
├── lessons/inbox.jsonl   the lesson inbox, and its inbox.jsonl.lock.<n> lock files
├── sessions/<session id>/  what aidrian session snapshot caches for one session, and its pull request ledger, for its user alone:
│   ├── usage.json            the transcript read so far, as the handoff numbers fold it, and a hash of its first and last 64 KiB, saved step by step
│   ├── prs.jsonl             the session's pull request ledger, one row per pull request a Bash call touched (hooks.md#session-ledger)
│   ├── links.jsonl           the worktrees the session's aidrian worktree new calls created, one row each (hooks.md#session-ledger)
│   ├── checks.jsonl          the session's check-run record, one row per test run a Bash call or aidrian finished (hooks.md#check-runs)
│   ├── plans.jsonl           the local plans the session marked, a row per aidrian plan set or record that exited 0 (#marking-a-plan)
│   ├── prs-cache.json        the ledger's pull requests as the forge last answered, and when it was last asked
│   ├── merged-heads-cache.json  the merged pull requests' head commits, and when the forge was last asked
│   └── <cache>.<window>.lock  held for a moment while a snapshot records its forge attempt
├── tmp/                  pull request bodies and review comments that skills draft, and review findings files
├── resume-tokens.json    the tokens each session resumed from a brief read before its first edit or dispatch (handoff.md#resume-tokens)
├── judged/               one file per stand-in judge's mark, named by its sha256, never removed, so a head takes one judge (dispatch-log.md#judge_brief-when-a-residual-judges-brief-is-issued)
├── dispatch-log.jsonl    the dispatch log
└── dispatch-log.1.jsonl  its rotated part, once the log reaches config.json telemetry.maxMb
```

- `$XDG_STATE_HOME` defaults to `~/.local/state`.
- Agents write into the state folder by its absolute path. The main-checkout guard lets that write through when its target is outside the main checkout, and not when the state folder is inside it or a link there leads back in: [The state folder](hooks.md#the-state-folder).
- Beside `projects/`, the state root `$XDG_STATE_HOME/aidrian/` holds what no config.json moves: `sessions/`, the gates
  each session started with ([hooks.md](hooks.md#agent-gates)), `unattended/`, the marks of the sessions the
  [background handoff route](handoff.md#the-background-route) started, owner-only, kept 30 days, with each project run
  driver's `driver.<session id>.json` ([hooks.md](hooks.md#agent-gates)) and `issue-reads/<session id>/`, the issue texts
  a tracker read answered a session, `<KEY>.json` for a whole read, marked `whole: true` (one without the mark, from an
  older plugin version, counts as partial), and `<KEY>.cut.json` or `<KEY>.part.json` for one without the whole
  description, which a [project run](config.md#project-run) keeps, swept after a day, `hook-counts/`, the hooks' counts
  folder, which holds their block counts and markers, such as the
  [session-length reminder](handoff.md#the-reminder)'s, and `signoffs/`, the
  [sign-off store](review.md#merge-trust), `<owner>/<name>/<PR>.json`, owner-only, which only `aidrian pr signoff` in a
  session the Human attends writes,
  and `handoff-terminals/`, the record a shell reads to open the session a handoff replaced its own with, owner-only, valid
  60 seconds, deleted when the shell reads it, and `follows-<shell pid>`, the session the shell's terminal shows,
  by its id or the hex of the name it was opened by, deleted when that program exits
  ([Replacing the terminal](handoff.md#replacing-the-terminal)), and
  `session-origins/`, the state folders each session started with, which the session-folder guard holds for its
  subagents wherever they work ([hooks.md](hooks.md#agent-gates)), owner-only, kept 30 days, and
  `guard-receipts/<root session id>.json`, what a guard of a host whose guards are optional leaves behind when it judged
  a call ([The guard receipt](hooks.md#the-guard-receipt)), owner-only, kept 7 days.
- The project folder's `sessions/<session id>/`, apart from the state root's `sessions/`, holds the caches of
  [`aidrian session snapshot`](handoff.md#the-snapshot), display data no hook, gate, skill, or agent decides from, and the
  [check-run record](hooks.md#check-runs) `checks.jsonl`, which the pull request body rule and the subagent stop hook read. Every write goes through `lib/session-folder.mjs`: the session id passes
  `SESSION_ID`; the `sessions` folder and each session folder are real folders, no symlink, owned by the user, with
  mode 0700, no bit for the group or others, checked before every write, read, and sweep, which also checks that the
  session folder's real path is still the one it was made at, so a folder above it swapped for a symlink gets none, and
  that the state folder and every folder above it pass one rule (`heldFolder`), as OpenSSH's StrictModes holds the
  folders above a key, so no other user can swap a folder between a check and the write that follows: read with
  `lstat`, it is no symlink; the user owns it, or root does above the state folder; others may write it only with the
  sticky bit; and its group only with the sticky bit, or when it is the user's own folder in a user private group, its
  group the user's primary group whose id is the user's id, as Debian, Ubuntu, and Fedora give each user, whose umask
  002 makes folders 0775. `/tmp`, root's and sticky, passes. A state folder not there yet is checked by the nearest
  folder above it before anything is made. Each file is written as a
  temporary file, mode 0600, renamed over it, under the cache names alone, with four exceptions: the check-run record
  `checks.jsonl`, appended and read the same way within 64 KB (`lib/check-runs.mjs`), the plans the session marked
  `plans.jsonl`, appended the same way within 16 KB (`lib/session-plan-marks.mjs`, [Marking a plan](#marking-a-plan)), and the ledger
  `prs.jsonl` and the session's links `links.jsonl`, which `lib/session-rows.mjs` appends to in place through the helper's `appendSessionFile` for the
  [session ledger hook](hooks.md#session-ledger), no-follow, mode 0600, only while it is a regular file with one link
  this user alone may read, and the snapshot reads the ledger's last 256 KB, and the last 64 KB of the links, through `readSessionTail` under the same checks,
  no-follow and non-blocking, and each within its cap, 256 KB and 64 KB, rewritten by a temporary file and a rename with its newest rows when a
  write would pass that or finds it past that, the writer reading the same tail; a cache's reservation for one fixed window,
  `<name>.<window>.lock`, which makes reading and recording its last attempt one exclusive step in that window, is
  created only where nothing is, never through a symlink, mode 0600, and removed only by the process that made it, so
  one a killed process left blocks its own window alone. A state folder inside a checkout of the repository, the
  main checkout or any linked worktree, or one git could not list the checkouts for, gets no session folder,
  and neither does one whose `sessions` folder or session folder resolves inside a checkout, as with `state.dir` set to
  `..` in a repository whose folder is named `sessions`; the snapshot reads the lesson inbox and the audits folder under
  the same rule. Nor does a disk whose modes cannot keep it to its user, such as one mounted with fixed modes:
  the snapshot's cached sections are then null, with their names in its `errors`. Creating a session folder removes the
  others untouched for 30 days, deleting only the cache files, the ledger, the links, the check-run record, and the
  plans record, their temporary files, and their
  reservations that are regular files, then the folder once empty.
- A chain floor in `handoffs/.continue/` may name its `parent`, the session that handed off
  ([The chain](handoff.md#the-chain)). The snapshot follows those names to the folders of the earlier sessions and reads
  their ledgers ([Across a handoff](handoff.md#across-a-handoff)): it finds each by its full id, under the same rules
  as the session's own, and creates or sweeps none. A subagent, and a session the background route started, may not
  write in `sessions/` ([Agent gates](hooks.md#agent-gates)).
- `aidrian worktree cleanup execute`, without `--only`, removes from `tmp/` the drafts named for a pull request's number
  once the forge reads that pull request as merged or closed: `review-<n>-<owner>--<name>/`, the findings files of
  `aidrian pr review` (`review-<n>/` from before they were keyed by repository, and `@<key>-review-<n>-...` in an issue
  session, led by its issue key), `pr-<n>-review.md`, and
  `product-feedback-<n>.md` with `product-feedback-<n>-items.json`. A findings folder keyed by its repository goes when
  that repository's pull request has ended. A draft that names no repository may be any repository's pull request of its
  number: it goes only when every repository this machine holds a review record of that number for reads it as merged or
  closed, and with no such record, when the checkout's own does. It reads at most 50 pull
  requests a run, the lowest numbers first. The drafts of an open pull request, or of one whose state the forge cannot
  give, stay; so do drafts named for a branch, such as `pr-body-<branch>.md`, and scratch folders.
  The result's `drafts` lists what was `removed`, `kept`, and `failed`.
  Under node's test runner (`NODE_TEST_CONTEXT` set), a state root in the user's home folder, outside the temporary
  folder, is refused with an error, so a test can never write into the developer's own state folder or lesson inbox.
- `<project-id>` is the repository name and a short hash of its `origin` URL, such as `notes-1a2b3c4d`.
  Every worktree and every clone of the repository shares it.
  A repository with no `origin` uses its folder name and a hash of the main checkout's path.
  A project in a subfolder of the repository adds that subfolder's path to the hash, so two projects in one repository
  get two state folders; a project at the repository root keeps the id above.
  Because the id follows `origin`'s URL, renaming `origin` (as `gh repo fork` does) or pointing it at another repository
  moves the default folder. The review and attest records are then still read from the folder each other remote's URL
  would key, under the same per-repository rules ([review.md](review.md#answering-in-the-session)), and their next write
  lands in the new folder. A record in a folder whose URL is no longer any remote's is not found; the plans, lessons, and
  other state of the old folder stay there.
- `"state": { "dir": "<path>" }` in config.json moves the folder; [config.md](config.md) lists the key.
  A relative path starts at the repository root. When it stays inside the repository, `aidrian check` warns about the folder,
  the review-record commands and the merge guard refuse it ([review.md](review.md#the-record)),
  and while it stays, check requires git to ignore it. A relative path that leaves the repository, such as `../state`, is allowed.
- The default folder gets the same warning and refusal when it lies inside a checkout, and so does a folder the review
  records go in that leads into one through a link, whichever way `state.dir` is set.
  Plans, lessons, and audits keep using the folder either way.
- A checkout at the folder the review records go in gets the same warning and refusal, wherever the state folder is.
  A checkout elsewhere under the state folder does not.
- A state folder whose path holds a line break gets a warning and refusal of their own, wherever it lies, since git's list
  of checkouts cannot show such a path.

`aidrian state` prints the folder. Skills use it to find plans and handoff briefs, and to draft pull request bodies;
the orchestrator uses it to name each background agent's handoff file.
`aidrian state --project <folder> --id` prints that folder's `<project-id>` instead, as the plugin computes it, for a
reader that has to tell which project a folder is: the default folder ends in the id, but `state.dir` names a folder of
its own, so the id is no part of the path there and the folder's last segment identifies nothing. It writes nothing, and
the id follows `origin` and the checkout alone, so no setting of `state.dir` moves it. A `--project` that is not a folder
on this machine has no project to identify, so it prints no id and exits 1, where the folder form still answers, naming
where that project's state would go whether or not the folder is there yet.
`aidrian plan` marks a local plan and records outcomes in it, and names the other sessions that marked it recently ([Marking a plan](#marking-a-plan)).
`aidrian lesson` adds, lists, resolves, and counts lessons in the inbox ([lessons.md](lessons.md)).
`aidrian audits` lists the persona audits and records their triage ([personas.md](personas.md#triage)).
A lesson for the plugin goes to the [plugin's inbox](lessons.md#the-plugins-inbox), in the state folder of the plugin's own repository.
`aidrian handoff` checks a handoff brief against the one it supersedes, that it says it is advice, not a spec,
and that it holds the sections a resume needs ([handoff.md](handoff.md#the-skills)).
`aidrian handoff continue` arms the continuation of a checked brief, for the route `session.handoff.continue` or its `--route` names
([handoff.md](handoff.md#the-gate)); `aidrian handoff route` prints that route as this host runs it, and writes nothing
([handoff.md](handoff.md#the-route-the-host-runs)); `aidrian handoff verify <copy> <sha256>` holds the copy a background
continuation reads to the sha256 its first message names, and prints the bytes it checked for that session to follow
([handoff.md](handoff.md#the-background-route)); `aidrian handoff owner <id>` names the background session that owns
the work of a handoff chain now, from the id of any earlier one, and writes nothing
([handoff.md](handoff.md#the-background-route)); `aidrian handoff end` asks the last background hop of a chain, its work
done, to end itself once its turn ends ([handoff.md](handoff.md#ending-the-last-hop)).
`aidrian report` summarizes the [dispatch log](dispatch-log.md).

### Quorum ledgers

The `quorum` skill runs in one of three modes, and its ledger records which in `mode`.
A plan-mode ledger, `quorum/<name>-<plan-hash>.json`, records the objections two adversaries raised against a plan,
the architect's ruling on each, and the Human's answers. `<name>` is the plan's file name without `.md`,
or `<parent-folder>-plan` for a file named `plan.md`, and `<plan-hash>` is `git hash-object` of the plan.
Its schema, `LEDGER_SCHEMA`, and the schemas of Codex's answers, `OBJECTIONS_SCHEMA` and `REBUTTALS_SCHEMA`,
are defined in `lib/quorum/*-schema.mjs` and exported by `lib/quorum.mjs`.
Each objection, ruling, and rebuttal cites its evidence as `{kind, ref, quote}`.
The `quorum` skill's `references/ledger.md` lists every field.

The skill reports **participation** separately from **validation**. For fresh work, the Ledger item gives
each round's role, runner and outcome, separating agent calls (fresh or resumed) from external calls. Only
observed child identities count as distinct; missing observations are unknown. `same_model` means runner
overlap, not model identity. The report traces one claim through a response and its effect, or says what
was missing. A launch is not a reply. Silence does not establish agreement.

The coordinator checks a complete record against the current input and checkout before reuse. Reuse starts
no new debate; open or invalid records restart. Only a final `aidrian quorum check` exit 0 validates the
record. That does not imply approval, a winner or even zero warnings. A terminal failure reports `blocked`
with the stage, safe field or citation position and reason. Product runs that end before a ledger report
the premise or remaining options instead. The coordinator summarizes diagnostics, including on retries and
fallbacks, without private prompts, host IDs, secrets or transcripts. The CLI's own output and the local
ledger can contain source material. Neither is a public report or a record of host dispatches.

A ledger written by the plan mode of the `quorum` skill carries `mode: plan`, and with it the fields its briefs fill:

- `notes`: improvements no one rules on.
- `merged_into`, on an objection whose status is `merged`: the other adversary's duplicate it was folded into.
- On each first and final ruling: `tested`, one verdict per citation of the entry ruled on; `inferences`, one verdict
  per `inference:` line of its claim; and `ground` on a reject, one of `covered`, `implementation`, `settled`,
  `off-goal`, `disproportionate`, or `speculative`.
- `proportionality`: the architect's review of the accepted changes as a set, with the ones it flagged, and
  `failed: true`, with nothing flagged, when the pass returned no usable answer.

`runners`, on any plan ledger, records each adversary's final runner, `agent` or `codex`: `codex` while every run went
to Codex, `agent` once one did not. A ledger written before it has none.

A ledger with no `mode` is plan mode under the rules it was written with: 7 objections each, `improvement` allowed,
and none of the rules below that need `mode`. `check` never adds the field. Such a ledger is `complete`: `check`
exits 1 on an `open` plan ledger with no `mode`, since the skill writes it on every ledger it opens.
Two commands keep a ledger honest, `roles` tells the skill who runs each role, `route` says what happens to a product decision, and `provisional` records work continuing on one:

- `aidrian quorum codex --plan PLAN --brief BRIEF --out FILE [--mode object|case]` runs Codex read-only on the brief
  and then the plan, for at most 780 seconds, and writes its answer to FILE. `--mode object`, the default, holds the answer
  to `OBJECTIONS_SCHEMA`, Codex's objections. `--mode case` holds it to `CASE_SCHEMA`, an advocate's opening case.
  `aidrian quorum codex --mode rebut|cross --ledger LEDGER --plan PLAN --brief BRIEF --out FILE` answers a ledger.
  `--mode cross` holds the answer to `CROSS_SCHEMA`: at most 5 points `{against, claim, citations}`, each against a
  position LEDGER holds. LEDGER must be a decide ledger, or the run fails with
  `--mode cross answers a decide ledger, and this ledger is in plan mode`.
  On a decide ledger, `--mode rebut` holds the answer to `DECIDE_REBUTTAL_SCHEMA`, `{rebuttal: {verdict, claim, citations}}`,
  and a concession must cite at least one citation.
  On a plan ledger, `--mode rebut` holds it to `REBUTTALS_SCHEMA`:
  at most 7 entries `{objection_id, verdict, claim, citations}`, where `verdict` is `rebut` or `concede` and a concession
  cites at least one citation when LEDGER carries `mode`, and may cite nothing when it does not; without
  `objection_id`, an entry is that objection's ledger `rebuttal`, whose `ruling` starts null.
  The answer must also fit LEDGER, which may live anywhere and is read and schema-checked before Codex starts:
  each id once, each one of B's objections ruled `reject` or `accept` (a partial accept's rebuttal covers the rejected
  part) and not `escalated`, since an escalated objection goes to the Human, and an entry for every one of B's objections
  with status `rejected`. The reason names each id that breaks this.
  An answer off its schema or its ledger is `failed` and is not written. It prints one line, `{"status", "reason"}`, where status is
  `done`, `unavailable`, `timed_out`, `quota`, or `failed`, and exits 0 on `done`, 3 on `unavailable`, and 1 otherwise.
  Any other `--mode`, `--mode rebut` or `cross` without `--ledger`, `--ledger` with `object` or `case`, or a missing flag
  prints the usage error and exits 1 without starting Codex.
- `aidrian quorum roles plan|decide|product` prints that mode's roles, judge, and caps as one JSON line, from config.json
  [`quorum`](config.md#quorum), with today's values where it sets none. Each role has `provider`, `agent`, and
  `fallback`: the agent on `agent`, or the agent that takes over on `codex`. Plan adversary A is always `agent`;
  plan caps are `maxObjections` and `maxDispatches`. Decide prints the `odd` runner of positions A and C and the
  `even` one of B and D, `swap`, and `caps`, the dispatch cap for each position count from 2 to 4. It reads nothing
  else and writes nothing. An invalid config.json, or a mode other than `plan`, `decide`, or `product`, exits 1.
- `aidrian quorum premise FILE` checks a framer's `open: false` answer, which ends a product run before any ledger exists:
  exit 0 when every citation passes, and 1 otherwise, printing each problem. Any other `open`, or a bad shape, is a problem.
- `aidrian quorum route --domain D --class C [--reversible A,B,C,D] [--hard A,B,C,D,E] [--doc PATH]... [--runs N]` says what
  happens to one product decision, as one JSON line, `{ route, wait, reason, resolve }`,
  from [the table in config.md](config.md#automatic-product-quorums).
  `route` is `as-today`, `agent`, `human`, or `quorum`. `wait` is true when work on the decision waits for the Human,
  so a `quorum` with `wait` false is provisional. `resolve` is what `aidrian decisions resolve` prints for the same question:
  both commands share one lookup of the base branch, the pending markers, and `unattended`, so they cannot disagree.
  A route adds `resolve`'s row to the [dispatch log](dispatch-log.md), with the same `key`.
  `--hard` holds the five answers `no` or `yes`; anything but five `no` is hard. `--runs` counts this session's automatic runs, 0 when left out.
  Any domain other than `product` or `ux` is `as-today`, in both forms, before hardness is read.
- `aidrian quorum route --ledger LEDGER --domain D` reads LEDGER as JSON, and never runs `quorum check` on it. It says what
  happens after a product ruling, adding two lists to the line above: `settle`, the flipping facts to settle first with one read-only
  `explorer` dispatch, and `listed`, the others, for the Human's review. Each entry is `{ fact, how_to_settle }`, with its `count` when the ledger holds one. A fact whose count has a result is never in `settle`.
  `--domain` is required, so a ruling resolves under its own domain's answer.
  It reads the Ruling's answers from `ruling.class`, `ruling.reversible` (as `--reversible` spells it, or a
  list of those words), `ruling.docs`, `ruling.domain`, `ruling.severity`, and `ruling.reverts_by`, and each entry's `settles_from_repo` and `could_harden_undo` from `outcome.flips_if`.
  Those are optional fields of the product ledger, which `check` holds to their shapes.
  For `--domain product` or `ux`, the route is `human` when `ruling.domain` is missing or differs from `--domain`, and work continues only when they match,
  and `resolve` judges the class, so a `product-behaviour` ruling resolves under `product` whatever `--domain` says.
  Any other domain stays `as-today`.
  Under `review-later` and `decide`, the route is `human` unless `trigger` is exactly `the route, with resolve's decide`, so only `the route, with resolve's decide` continues: a run the Human started, one whose route asked, and a ledger with no `trigger` wait. A script holds this, here, in the writer, and in `check` on a provisional ledger.
  On a ledger with `provisional`, work continues only while its marker is `unconfirmed`. So the route is `human` when its marker is `confirmed`, as after `aidrian decisions set` with `confirmed` or `changed`,
  An invalid config.json reads as no marker on record, so while it is broken a provisional ledger with dead citations loses its exemption, and `quorum check` names them. That fails closed: fix the config and check again.
  since the Human settled it and the rule to read is in its doc, and when its marker was rejected or is not on record in the indexed docs, as after `aidrian decisions undo`.
  The route is `human`, whatever the settings, for a ledger of another mode, a `status` other than `complete`, and a ruling that escalates.
  So it is for no `human_answer`, ruling, class, reversible, docs, winner, severity, `reverts_by`, or `outcome.flips_if`,
  and for an entry whose `fact` or `how_to_settle` is not a non-empty string, or whose either boolean is missing or not a boolean.
  A non-null `human_answer`, an empty string included, is `human` too, whatever else the ledger holds: the Human's answer governs,
  and `wait` stays true so no caller goes on with the recommendation.
  `resolve` is null when the ledger asks no question, a `ruling.domain` that is missing or differs from `--domain` included, under any domain, and that case adds no row.
  With a `settle` list, `wait` is true until that dispatch ends: a result that keeps the winner is recorded and work continues, and any other waits.
  With `autoStart` off, the route is `as-today`, and `wait` is true, since the Human answers a product ruling.
  Either form exits 0, or 3 on a bad argument with nothing on stdout: a flag it does not take, a missing `--domain` or `--class`,
  a bad `--reversible` or `--runs`, a flag beside `--ledger` that the ledger answers, or a LEDGER that cannot be read or parsed.
  An invalid config.json exits 1 on every path.
- `aidrian quorum provisional LEDGER --plan PLAN --marker ID` is the one writer of `provisional`. It holds a product LEDGER to `check` as if the field were absent, so no exemption applies,
  and to the field's own rules below. It then applies `route --ledger`'s rule under `ruling.domain`, the base branch's settings, and `resolve`'s answer, which adds `resolve`'s row with the same `key`,
  and refuses unless the route is `quorum` with `wait` false or a `settle` list. A marker the Human settled or rejected stops it, as it stops the route, and one not yet on record does not, since the writer runs first.
  It refuses too when `resolve` prints a `secondLook`, `ruling.severity` is at or above its `minSeverity` or unknown, and `second_look` is missing, its `agent` is not the one `secondLook` names, or its `sign_off` is not `approved`. It writes `provisional: { marker: ID }` and exits 0 only when each passes and the Human has not answered.
  Otherwise it exits 1, naming each problem, and leaves the file as it was. A LEDGER that records another marker is refused.
  `check` cannot tell who wrote the field, so one written by hand is held only to the rules `check` applies.
  Its one extra flag stays out of the quorum skill's text, as `route`'s do.
- `aidrian quorum check LEDGER --plan PLAN` checks every citation. `doc` and `adr` cite `path#anchor`, and the quote
  must be in that section; `code` cites `path:line`, and the quote must be in the file; `plan` cites `#anchor` in PLAN;
  `absence` cites a path, and the quote must be in no regular file `git ls-files` lists there; a path with no tracked file fails.
  When `git ls-files` itself fails, the citation fails with git's exit code and its last stderr line.
  An anchor matches a heading by its text, the anchor GitHub gives it (`-1` for a repeated heading's second copy), or that anchor with `_` dropped and hyphens collapsed;
  a `#` line in a fenced code block is not a heading.
  A fence may open after a list marker, as in "- ```bash". A fence-like line 4 or more columns past its list item's
  content column, or past column 0 outside a list, is indented code, not a fence; and an unclosed fence inside a list
  item ends with the item, while one outside a list runs to the end of the doc (`lib/markdown-sections.mjs`).
  A quote is at most 200 characters, compared with whitespace collapsed.
  A `pending` objection with no passing citation becomes `opinion`; one already ruled on keeps its status and is named.
  A ruling, or a rebuttal that rebuts, with no passing citation is named invalid.
  Each citation of a ruling's `inferences` is checked as well, named as `<ruling>.inferences[i].citations[j]` when it
  fails, and a ruling, first or final, is invalid when an inference that holds has no passing citation:
  `inference "<statement>" holds on no passing citation`. One that does not hold may cite nothing.
  A rebuttal that rebuts is also invalid when it cites nothing new: every passing citation of it is already cited by an
  objection or its ruling, by kind, path, anchor, and quote. Other rebuttals do not count. It prints each problem and writes the ledger back.
  A ref path outside the repository, as `..`, an absolute path, or through a symlink, is a failed citation that it warns
  about on stderr; it never reads that file. A ref with a control character is not a relative path, and `doc` and
  `code` read only a regular file.
  It exits 1 on a schema error, on an objection id other than `A1` to `A7` or `B1` to `B7` or one used twice, on
  `same_model` true with no `same_model_reason` or false with one, on a ledger with `runners` whose `same_model` is
  not whether `runners.A` and `runners.B` match, on a Human answer for an objection the ledger does
  not hold or a second answer for one, or on a `complete` ledger with an objection still `pending` or ruled on with no
  `ruling`. On an objection the Human did not settle (not `escalated`, not answered), a `complete` ledger also fails
  on a rebuttal with no final ruling, a final ruling other than `accept`, a status its final decision does not give, a
  `rejected` objection with no rebuttal or concession, or an invalid ruling or rebuttal, as after cited code changed.
  An unflagged valid partial accept's first ruling counts even on an escalated or answered objection, since its
  accepted part stands. A flagged one does not count: the flag escalated its accepted part too, so it is the Human's.
  Such a ledger is not written back, so it is not reused. Citation checks run no command but `git ls-files`. PLAN and the ledger
  may live anywhere, such as this folder.
  On every ledger, it exits 1 on a `merged` objection with a ruling or a rebuttal, or whose `merged_into` names no
  objection, one of its own adversary, or one that is merged or an opinion, or one whose citations are not all among
  its survivor's (by kind, ref, and quote, whitespace collapsed), and on a `proportionality` with
  `failed: true` that flags any objection; it removes a note with no passing citation and names it.
  On a ledger that carries `mode`, it also exits 1 on more objections from one adversary than config.json
  `quorum.plan.maxObjections`, 5 by default, while the ledger is `open`, which is the only time it reads config.json,
  so it also exits 1 on an invalid config.json; on more than 5 once it is `complete`, so a cap lowered after a run
  finished never voids its ledger; on an `improvement`
  objection, on a complete ledger with an accept ruling and `proportionality` null, and on a flagged objection with no
  accept ruling or one neither escalated nor answered. It names a ruling invalid, first or final, when:
  - an accept cites no `plan` section, or rests on no citation of the entry that passes and that `tested` marks
    supporting;
  - `tested` does not name each citation of the ruled entry once;
  - an `inference:` line of the ruled claim has no `inferences` entry;
  - a reject has no `ground`, or another decision has one;
  - the reason does not open with a `Covers: ` line;
  - an accept has no `Cost: ` or `Removes: ` line.

  With `mode`, it also names a concession invalid when no citation of it passes.
  On every plan ledger, with `mode` or without, its last line reads
  `checked: mode plan, N objections, N opinion, N problems`.

A product-mode ledger carries `mode: product`: a premise, 2 or 3 options, the end user's interview and walkthrough, two grillers' points, a draft,
a ruling, and an `outcome`. It has no rebuttal round, and only `human_answer` settles it, on a rule or an escalation.
The ruling may also hold `class`, `reversible`, `docs`, `domain`, `severity`, and `reverts_by`, and each `outcome.flips_if` entry `settles_from_repo`, `settles_from_data`, `count`, and `could_harden_undo`.
`sizing: { question, result, source, not_run }` says how often the problem happens in real data, `counts` lists the ones run at the ruling in the same shape, and a `count` is the same without the question:
a `result` with its `source`, or `not_run` with why. `check` exits 1 on an `open` ledger, or one with `counts`, that has no `sizing`, on a `count`, `sizing`, or entry of `counts` that holds neither or both,
and on a `complete` ledger whose fact has `settles_from_data` true, or left out beside a `sizing`, and no `count`,
so the Human is never asked over a count nobody ran. A `complete` ledger written before these fields stays valid.
An optional `provisional: { marker }` records work continuing on the recommendation under the decision marker `marker` names.
An optional `second_look: { agent, sign_off, reason }` records the second look on the ruling, which the writer reads.
For an ordinary run `provisional` is valid on a `rule` and never on an `escalate`. `check` reads no settings to grant continuation. It exits 1 where no setting could let `route --ledger` continue: a ledger not `complete`, a ruling that does not rule,
a missing Ruling field or `flips_if` boolean, a `trigger` other than `the route, with resolve's decide`, or a fact with `could_harden_undo` true. With no `provisional`, any ordinary `trigger` stays valid. `settles_from_repo` true stays allowed. It also exits 1 on a `marker` no decision marker can hold.
Product files live under `quorum/product/`. `check` exits 1 when a `complete` ledger misses a case, the ruling, or a rule's outcome.
On an unanswered `complete` ledger, it also exits 1 on an invalid premise, a winner backed only by personas, or a winner whose case lost its evidence; on an open one it prints each as a line.
A `provisional` ledger whose marker is `unconfirmed` or `confirmed` is exempt from those exits, as an answered one is, since implementing the recommendation can change the code its cases quote, and it prints each as a line.
`check` looks the marker up in the indexed docs: once it is rejected or not on record, as after `aidrian decisions undo` or before the marker is written, the exemption ends, and dead citations exit 1 as on any unanswered ledger, so the next run starts over. A ledger whose citations hold still passes.
What no code change can cause still exits 1 on a `provisional` ledger: a ruling whose `tested` or `inferences` miss what it rules on, or a rule with no supporting verdict on its winner's case.
A ledger holding both passes with the full exemption, and `human_answer` governs.

For ordinary and paired product questions, the winning case needs at least one passing citation marked
supporting that is neither a recorded persona nor a repository persona in the nearest project's current index.
The persona check uses the same passing citations as the ruling without reading the winning case again.
The list of passing citations stays out of the ledger. Each `check` or `provisional` call checks them afresh.
Aliases of the same file count as the persona. `check` and `provisional` compare paths from the checkout root
without adding new personas to `persona_docs`. An ordinary ledger needs no project or complete index:
the check uses the persona entries it can read. A pair requires a valid index.

For [two personas](personas.md#comparing-two-personas), the title is followed by `## Personas`, one JSON
array of two normalized repository-relative paths in selection order, then `## Context`. Text in Context
is not metadata. `check` requires this header and the paired fields together. Before reuse, even with an answer,
it checks `plan_hash` with `git hash-object --stdin` on the full question and rechecks the selected personas.
Use that same raw byte hash for the question filename's seven-character suffix, the ledger filename and lookup.
`witness` and `second_witness` name distinct regular files inside the checkout and come first in
`persona_docs`, once each in header order. `check` saves repeated paths for other personas only once,
even when several buckets index the same doc. Adding an unrelated persona neither changes that list nor invalidates an answer. Each interview repeats
`interview_questions` in order with one nonblank answer per question. Completion requires both walkthroughs
and a nonblank `draft.walkthrough`. Every pair needs `sizing`; at completion each flipping fact needs
`count` unless `settles_from_data` is false. Only ordinary ledgers can predate these fields.

`loops` stays empty, `trigger` is `the Human asked`, and only a nonblank Human answer settles the pair.
`check` rejects a provisional pair. Even on unchecked JSON either paired field makes `route --ledger` wait
without a settlement dispatch. `provisional` refuses either field or the question header, leaving the ledger unchanged.

A [direct request to decide this product question](../plugins/aidrian/skills/quorum/modes/product.md#decide-this-question)
changes the reply, not the record. For an ordinary or paired discussion the owner's checked choice leaves
`human_answer` at `null` and grants no approval or continuation. Reuse rechecks the same question, honors any
earlier Human answer and never assumes the previous request to decide still applies.
For an unanswered provisional record, check the route and marker first. A settled marker points to the
current rule, which may differ from the recommendation. A rejected, missing or unreadable marker blocks
the choice. An unconfirmed marker still requires live evidence. Delegation never starts settlement or work.

A decide-mode ledger carries `mode: decide`. Advocates argue 2 to 4 positions on a question, and the architect rules
which one the evidence supports. The question is a file, `quorum/questions/<slug>-<h7>.md`.
`<h7>` is the first 7 characters of `git hash-object` of the file. `<slug>` comes from the question's first line,
without its `# `: lowercase it; drop backticks, `*`, and `_`; turn each run of other characters outside a-z and 0-9
into one `-`; leave no `-` at either end; cut it to 60 characters, with no `-` left at the end; use `question` when
nothing is left.
The skill names the file, and never overwrites one. An edited question file is a new question, and inherits no earlier
answer. `check` does not enforce the name. The ledger is `quorum/<name>-<hash>.json`, where `<name>` is the question
file's name without `.md` and `<hash>` is `git hash-object` of it; its `plan` field holds the question file's path.
`DECIDE_LEDGER_SCHEMA` holds its shape: `positions`, `cases`, `cross` (the cross-examination points), `ruling`,
`rebuttals`, `final_ruling`, and `human_answer`.

On a decide ledger, `check` holds the decide rules only. It exits 1 on a schema error, and on any of these:

- positions that are not 2 to 4, from `A` in order;
- a case for a position the ledger does not hold, or a second case for one;
- a cross id other than `A1` to `D5`, or one used twice;
- a cross point by a position other than its id's letter, or `is by X, not a position in this ledger`;
- a cross point against its own position, or against one the ledger does not hold;
- a rebuttal from a position the ledger does not hold, from the first ruling's winner, or a second one from a position;
- a ruling of `rule` with no winner, an `escalate` that names one, or a winner the ledger does not hold;
- a final winner that is neither the first ruling's winner nor a position that rebutted;
- `rebuttals and a final ruling follow a first ruling of rule only`;
- `final ruling rules, but no position rebutted`;
- `human_answer: set but nothing escalated`;
- `same_model` that does not match the runners: it is `true` exactly when two positions share a runner;
- `same_model is true, so same_model_reason must say why two positions share a runner`;
- `same_model is false, so same_model_reason must be null`.

A `complete` decide ledger also fails when a position `has no case in a complete ledger`, or when
`ruling is null in a complete ledger`.
Under a first ruling of `rule`, unless the final ruling escalates, it also fails when a position
`lost the ruling and has no rebuttal in a complete ledger`, or a rebuttal `rebuts with no final ruling in a complete ledger`.

Then it checks every citation as for a plan ledger, and names each problem:

- A case with no passing citation is named, `case X: no citation passes`; its position cannot win.
- A `pending` cross point becomes `backed` when a citation passes, or `opinion` when none does:
  `relabeled opinion (was pending): no citation passes`. A `backed` one whose citations stop passing is named:
  `no citation passes; kept backed`.
- A ruling or final ruling is invalid when `the ruling has no passing citation`, when `tested` does not name each
  citation it rules on once, or when an `inference:` line has no `inferences` entry. The first ruling rules on every
  case and every backed cross point, each verdict keyed by `of`; a final ruling of `rule` on every rebuttal.
  A verdict keyed to anything else reads `tested names X, which the ruling does not rule on`.
  A final `escalate` is not held to `tested` or to an `inferences` entry per line, so the skill can write one when the rebuttals fall short.
- Each citation of a ruling's `inferences`, first or final, of any decision, is checked as every citation is, and the
  ruling is invalid when an inference that holds has no passing citation: `inference "<statement>" holds on no passing citation`.
  A first `escalate` is held to both, but no invalid line fails a ledger that escalates, so the skill can write one
  with `tested: []` when the architect's first ruling is invalid twice.
- A `rule`, first or final, is invalid when `the winner's case has no passing citation`.
- A first `rule` is invalid when `a rule rests on no supporting citation of the winner's case`, and a final ruling
  that names another winner when `a flip rests on no supporting citation of the winner's rebuttal`.
  A supporting citation is one that passes now and that `tested` marks `supports: true`: a verdict on a citation
  that stopped passing supports nothing.
- A rebuttal is invalid when `the rebuttal has no passing citation` or `the rebuttal cites nothing new`: every one of
  its passing citations is already in a case, a cross point, or the first ruling. A concession is invalid when
  `the concession has no passing citation`.

When a complete decide ledger has no `human_answer` and no `escalate` ruling, first or final, each invalid line fails
it, and it is not written back. Any `complete` decide ledger fails, unwritten, when
`the governing winner's case has no passing citation`. The governing winner is the final ruling's winner when the final
ruling is `rule`, and the first ruling's otherwise.
Otherwise it writes the ledger back, and its last line reads
`checked: mode decide, N cases, N cross points, N opinion, N problems`.

### Marking a plan

`aidrian plan` makes the edits of a local plan that change nothing a slice must do, so no `planning-agent` run is spent on them.
The plan's content, the frontmatter statuses `ready` and `open-questions`, and every plan git tracks stay `planning-agent`'s.
A decision that changes what any slice must do is content, so it never goes in as a record alone.

| Command | What it changes |
| --- | --- |
| `aidrian plan set <file> <slice> pending\|in_progress\|complete\|blocked [--note TEXT]` | The slice's `status:` line, and with `--note` a line added to its `notes:` field, which goes after the status when the slice has none. |
| `aidrian plan set <file> --plan in-progress\|complete\|blocked` | The frontmatter's `status:` line. `in-progress` is taken from `ready` or `in-progress` alone; `complete` needs every slice `complete`. |
| `aidrian plan record <file> --by <who> (--text TEXT \| --text-file FILE)` | One entry, `- <date>, <who>: <text>`, at the end of `## Revision history`, or that section added at the end of the file. The date is today's in UTC. |
| `aidrian plan status <file> [--json]` | Nothing: it takes no lock, records no mark, and writes no file. It prints the file, `plan: <status>` from the frontmatter (`(none)` without one), then one `<id> <status>` line a slice in the plan's order, or `no slice`; `--json` prints `{ "file", "status", "slices": [{ "id", "status" }] }`, `status` null without one. It finds each slice and its status as `set` does, so a slice `set` would refuse is refused with the same reason and exit 2, and it takes the file rules below. Sessions read which slices are done here, never by parsing the file. |
| `aidrian plan marks <file>` | Nothing: it takes no lock, records no mark, and writes no file. It prints the [warning](#another-session-marked-the-plan), or `no other session marked this plan within 2 hours`. |
| `aidrian plan adopt <file>` | No byte of the plan: it only records the session the host names as one that marked it (below). It takes the file rules below and their exit 2, and an extra operand exits 2 too; an unknown option or an invalid config.json exits 1, as for the others. The write guard, the plan's lock, and the fail-open record further down are `set`'s and `record`'s alone, since `adopt` writes no plan: exit 0 prints the file and the session it recorded, then the [warning](#another-session-marked-the-plan) on stderr as `set` does, and with no session named, or a record refused or not written, it exits 1 with one line saying so and records nothing, since the record is all it does. The [session-continue](../plugins/aidrian/skills/session-continue/SKILL.md) skill runs it on a typed resume for the plan its brief names: no chain floor links such a session to the one that marked the plan, so that plan does not reach it through the handoff. |

- A slice is found by the first word after `### Slice `, outside every code fence, without a colon after it.
  Its own block is the fenced block whose `slice_id` is that word, or the first one under its heading when none there holds a `slice_id`.
- Every other byte stays, line ends included. A `status` keeps its quotes; a `# comment` after it goes when the value changes.
  `generated_at` never changes: a record is no revision. The command prints each line it changed, old and new.
- `--note`, `--by`, and `--text` are one line each, with no tab or other character that does not show. A note is written in double
  quotes, escaped, or as a line of its own in a `|` or `>` block. It adds to the notes the slice has, and adds nothing when it is already the last of them;
  `--note ''` clears them. Notes in any other shape, such as `[a, b]`, are refused, not replaced. A text file may hold several lines, which go indented inside the one entry, and none may open a heading or
  a code fence, or be only dashes or equals signs, behind list or quote markers too. No record holds an HTML tag or comment,
  which could hide what follows it: one is written in a code span, a pair of single backticks on one line. A text file is UTF-8.
- The file is a `.md` file directly in the state folder's own `plans/`, not in a subfolder, with every symlink resolved, and one git does not track:
  a `state.dir` may lie in a checkout. It is checked by path and written by path, which hostile code that shares the folder can still race.
  The command checks nothing about who runs it: it records the session the host names (below), and allows or refuses nothing by it.
  For `set` and `record`, on a host with the guards, the [write guard](hooks.md#agent-gates) reads the file as a path the call writes,
  so a session no Human attends edits only the plans it may write; `adopt` writes no plan, so that guard holds no `adopt`, and writes `plan`, the action,
  and the file out in full, with no variable, glob, or `~`. The hold has that guard's limits: what a script or another program runs is not read,
  nor what a program or script built at run time runs, and a host with no guard holds nothing.
- `--by` is the caller's word: no record and no note is a gate's approval, whatever handoff file it names.
- These marks are what `aidrian session snapshot` counts in its `progress` section, and so what a status line and the
  [Claude mod's band](claude-mod.md#what-it-shows) show for the plan whose own `workspace_decision` names this checkout
  ([Plan progress](handoff.md#plan-progress)). Since the command checks nothing about who runs it, the count is of the
  slices a caller **declared** complete, which is how every surface words it; nothing there checks a slice's own marker,
  and nothing in the snapshot writes one.
- A mark also makes the plan this session's for that section. The session record below names who ran it, and where no
  checkout or created worktree resolves a plan, the plans the session marked resolve, then the plans of the sessions it
  was handed off from ([A marked group matches by file name](handoff.md#marked-plans)). A marked plan stays this
  session's until it is `complete`, so a session that marks a second live plan shows neither.
- Exit 0 also records the mark in `plans.jsonl`, as a row `{ at, kind: "plan", plan }`, `plan` the plan's file name, in the folder of the session
  the host names, `<state>/sessions/<session id>/` (`lib/session-plan-marks.mjs`), within 16 KB, its newest rows kept.
  Every mark appends its row, so a plan's newest row is its last mark, which the warning reads, and its first is the
  one an ancestor's handoff cut reads. The snapshot ignores rows more than 60 seconds ahead of its own clock, and an
  ancestor's rows count only up to its handoff time. An append that would pass 16 KB rewrites the record as the new
  row plus the newest earlier rows that fit in 8 KB, which can drop old rows, a plan's mark included, and a session's
  repeats of one plan bring that rewrite on. The cap counts each row as JSON, with its newline: 58 bytes plus the
  plan name, and one more for each `"` in it, which JSON escapes. Another plan's only row, of `p` bytes, stays while
  the `k` rows of repeats after it, each of `r` bytes, leave room for it, `k × r + p ≤ 8192`. So it can go at the
  repeat after `⌊(8192 − p) / r⌋ + 1` of them, whatever the record held before. On a file system whose names hold 255
  bytes, the plan's released lock `<name>.lock.<generation>.released` limits every `set` and `record`: a name of up to 238 bytes
  can be marked repeatedly, through lock generation 99. `adopt` takes no lock, so it marks any name the record takes,
  up to 255 bytes. An edit also writes a temporary file beside the plan, which
  holds it to 229 bytes for a seven-digit process id. So the row can go after as few as 16 repeats, where the
  repeated plan's name is 235 `"` and `.md` and the other's 234 `"` and `a.md`, rows of 531 and 530 bytes; 28 with
  two 238-byte names of no `"`, 296-byte rows; and 86 with 96-byte rows. Longer serialized rows give lower
  floors, so 16, for the 531- and 530-byte rows, is the lowest `set` and `record` can reach; `adopt` reaches 15, where
  the repeated plan's name is 252 `"` and `.md` and the other's 251 `"` and `a.md`, rows of 565 and 564 bytes. Within 2 hours, the
  warning then misses that session for the other plan, and the snapshot counts one plan where it marked two.
  Exit 0 then prints the [warning](#another-session-marked-the-plan) on stderr, when it names anything, and nothing more.
  The session is the one the host's shell variable names ([Claude Code](providers/claude-code.md#session-ids),
  [Codex](providers/codex.md#session-ids), [OpenCode](providers/opencode.md#session-ids)): a mark in a Claude Code
  subagent files under the main session, one in any Codex thread under `CODEX_SESSION_ID`, and one in an OpenCode
  child under the child's own id. For `set` and `record`, a shell whose host names no session, or an id that fails `SESSION_ID`, records nothing
  and says nothing of the record; its warning leaves out no session as its own.
  For `set` and `record` the record is fail-open: one it cannot write, as in a sandbox or where `plans.jsonl` is a symlink or a named pipe,
  leaves the plan marked, stdout and the exit status as they were, and prints one line on stderr naming the session and
  which read or write refused it: a file name the record takes no row of, checkouts git could not list, or a session
  folder it cannot write. `adopt` names the same three, and a session the host does not name, in its one line at exit 1.
  A refusal or a failed write of the plan records nothing.
- Exit 2 says why it refused, and wrote nothing. Besides the rules above: a slice the plan lacks or holds twice, one with no fenced block of its own
  or no `status:` line it can read, a notes field whose end it cannot tell, `--plan complete` with a slice not complete or with no slice, an empty record,
  two `## Revision history` sections, or a code fence left open before the entry. Exit 1 is an unknown option, an
  invalid config.json, a plan another process keeps locked, or a write the system refuses; the plan stays as it was. The write is one rename under the plan's lock, so two marks at once both land.

#### Another session marked the plan

After a mark, `aidrian plan set`, `record`, and `adopt` print on stderr what `aidrian plan marks` prints on stdout
(`lib/session-plan-marks.mjs` `otherMarks`). It is information: no command, hook, or gate refuses by it, and the
exit status and stdout stay as they were. Each line is one of:

- `another session marked this plan within 2 hours and may be driving it: <id>, last mark <time>`, one line a root
  session, newest first. A root is the session an OpenCode child was dispatched from, by the dispatch log's
  `dispatch` rows, and the session itself when none maps it; a child's marks count as its root's. The caller's own
  root and the sessions it was [handed off](handoff.md) from are left out. Only a session folder whose `plans.jsonl`
  changed within the window is read, and the dispatch log only once another session's mark is found.
- `a recent handoff brief names this plan: <path>`, for at most three briefs in `<state>/handoffs/` changed within
  the window whose text names the plan's whole file name: the start of the text, a `/`, whitespace, a quote, a
  backtick, a bracket, or a Markdown emphasis `*` before it, as in `**a.md**`, and one of those, the end, or a
  sentence's closing `.` after it. `_` is a file name's character, so `_a.md_` is not one. So `new-a.md`,
  `v2+a.md`, and `a.md.bak` are no reference to `a.md`, and neither is `a.md,`.
  Each is read as the handoff gate reads one: no symlink, no other user's file.
  A brief records no writer, so it is listed beside the sessions, never tied to one, and it says nothing about whether
  the plan was taken over.
- `could not read <what>`: a session id, `the session folders`, `the dispatch log`, also when it was read only in part,
  so a child may be named as a root of its own, `the handoff store` when the
  store is refused, so neither its briefs nor the lineage are read, or a brief's path.

Only session ids, times, and brief paths are printed, never a brief's text. `aidrian plan marks` exits 1 only when
the sessions folder cannot be listed. The window is two hours and no config key changes it. Its limits: a session
that marked the plan and stopped is named for up to two hours; one that marks nothing for two hours is missed, and so
is one whose only mark of this plan its own repeats of another plan compacted away ([above](#marking-a-plan)); on Codex
every thread has its own id and no dispatch row maps it, so a sibling thread may be named; and the warning reaches an
earlier session only at its next `plan set` or `record`. An unattended session's [write guard](hooks.md#agent-gates)
reads `marks` as no plan write.

## Task worktrees

Each task gets its own git worktree, so the main checkout stays clean and on the default branch.
`aidrian worktree new <branch>` creates one and runs config.json `git.worktrees.bootstrap` in it, such as `npm ci`;
`aidrian worktree cleanup` removes the ones whose pull request merged. The `worktree-new` and `worktree-cleanup` skills drive both.
Both commands print JSON for those skills to read, not for a person.
`aidrian worktree cleanup` alone prints the plan; `aidrian worktree cleanup execute` reads the decisions for its `confirm` rows on stdin,
as `{"<worktree path>": "delete", "<other path>": "keep"}`, or `{}` for none.
Empty stdin, other JSON, or a value other than `"delete"` or `"keep"` stops it with nothing removed.
`--only <path>`, on either, sorts that one worktree and lists no other, so a merge step removes exactly its pull request's worktree;
a path that is not a worktree's folder stops it with nothing removed. `--min-age 0` turns the age guard off, so a worktree made
minutes ago lands in `auto` when its merged pull request's head is clean; the worktree the session runs in is still skipped.
Before execute removes a worktree, it runs config.json `git.worktrees.teardown` in it, such as a command that stops a
preview server the worktree started, so no process outlives its folder; the plan's `teardown` names the command.
The teardown runs in its own process group. After 60 seconds execute kills that whole group with SIGKILL, which no process
in it can trap: the shell, the command it waits on, and anything it started in the background.
Interrupting execute, with Ctrl-C, SIGTERM, or SIGHUP, kills that group the same way, then ends execute as the signal would. Only a process that left
the group, as `setsid` does, outlives the kill; once the shell exits, its exit status stands, even while such a process
still holds its output open. Execute reports the exit and the end of the output as the row's `teardown`.
After a teardown, execute checks the worktree again before it removes it, file by file, against what git status listed
just before it: an untracked or git-ignored file that appeared meanwhile, such as a `.env` the teardown or another session
wrote, or a file staged meanwhile, keeps the worktree and its branch, in `refused` with the teardown result, even inside
a folder that already held untracked or ignored files. A worktree whose files git cannot list, before the teardown or
after it, is kept the same way, and one it cannot list before runs no teardown.
So is one where git lists a folder as one entry, as it lists a nested repository (`?? exports/`) even when asked for every file:
a file added inside it would change no listing. A nested repository committed or staged as a gitlink, an index entry of
mode 160000 read with `git ls-files --stage`, counts too when its folder holds anything: git status lists none of its
files, and a forced removal would delete them with the repository's own commits. Such a worktree runs no teardown and
stays with its branch, even with `--force`, until the nested repository is moved out of the worktree or deleted;
committing it does not help. One whose teardown creates such a folder is kept with the teardown result.
The one exception is a git-ignored file inside a `git.worktrees.disposable` folder; an untracked file there still counts.
That holds with `--force` too, since the delete decision covered the worktree as it was inspected.
A teardown that exits non-zero, times out, or cannot start keeps the worktree and its branch, in `refused` with the reason;
with `--force` the worktree goes anyway, and its `removed` row's `teardown_error` says the teardown failed.
Execute still runs `git worktree prune`, which drops only the records of worktree folders already gone.
Without `--only`, execute also removes the [state folder drafts](#local-state) of merged and closed pull requests.
They live in `.worktrees/` at the repository root: editors show them beside the code,
and Claude Code edits them without asking, because they are inside the folder the session opened.
`"git": { "worktrees": { "dir": "<path>" } }` in config.json moves them; a relative path starts at the repository root,
and `aidrian check` requires git to ignore the folder while it is inside the repository.

- The folder takes the last part of the branch name: `feat/login` goes to `.worktrees/login`.
  `--slug <name>` picks another name. When the folder already exists, the command stops and creates nothing.
- A new branch starts at `origin/<default branch>`, or at the local default branch when there is no `origin`; `--base` picks another.
  So `.aidrian/` must be on that branch first: committed, and pushed when there is an `origin`.
  A worktree made earlier has no project folder ([Location](#location)); push, then create a new worktree.
- A worktree whose `core.hooksPath` names a folder that is not there is refused, in the `hooks` phase, after the
  bootstrap has run: git starts no hook from such a checkout and says nothing about it, so every commit and push there
  would succeed with no hook of the project's own run ([Setting up and checking](#setting-up-and-checking) states the
  condition, which `aidrian check` refuses by the same path). The worktree is kept, as a failed bootstrap keeps it, and
  `next_step` names `git.worktrees.bootstrap`, by its config file's own path, the folder to run it in, and the
  `aidrian check --project '<this project in the worktree>'` that judges the repair, since a bootstrap can exit 0 and
  leave the folder missing. That argument is this project's own place carried into the new checkout, not the checkout's
  top: `aidrian check` searches upward, so a project folder under a subdirectory would be judged by the repository's
  root project, or by none, while the worktree it was asked about still has no hooks.
  Every command it offers stands alone on its own line, after the prose, and carries its path quoted, as the
  rerun line of a failed bootstrap carries its own: a space in the repository's path would otherwise arrive as two
  arguments, and prose around a command joins its last argument, where the sentence's own period would name a folder
  that is not there and send the judging check up to the main checkout's project, which passes.
  It never names a removal: removing the worktree would leave its branch behind, and
  the next create would stop at `confirm-reuse`. The hooks folder a project installs, such as
  husky's `.husky/_`, is built by that install and git-ignored, so it is in the main checkout and in no worktree that
  never ran one, and copying it by hand resolves the path while leaving every command in it unresolved.
  A project that sets no hooks path at all, or whose hooks path is a folder that is there, such as an absolute one in
  the main checkout, sees nothing of this.
- The command prints its result as one line of JSON, with `status` and `worktree_path`, for the skills that run it.

To keep agents from editing the main checkout at all, turn on the main-checkout guard: [hooks.md](hooks.md#main-checkout).

## Local knowledge sources

This is an advanced option; most projects never need it.

A developer can add knowledge from outside the repository, such as personal notes or a knowledge base several repositories share,
without committing it. List the folders in `.aidrian.local.json` at the project root:

```json
{ "sources": ["~/kb/personal", "../shared-kb"] }
```

`aidrian init` adds the file to `.gitignore`, so it stays on one machine. In a git worktree, the plugin reads it from the main checkout.
The same file can hold one developer's model and effort choices for the plugin's agents, [config.md](config.md#models),
the [names](config.md#names) agents use for that developer and for themselves, the [telemetry](config.md#telemetry) settings,
and the [`decisions`](config.md#decisions) keys `mode`, `domains`, and `unreviewed`, which the team's `maxMode` and pause limits hold down.
`decisions` is read only from the main checkout's copy.

- A leading `~` is the home folder. Any other relative path starts at the folder that holds `.aidrian.local.json`.
- Each source is a folder with the project folder's knowledge layout: `knowledge/<bucket-id>.json`, and optionally a `config.json`
  that holds only `version`.
- A source's index names its doc folder in `dir`, relative to the source, and every doc stays inside that source.
  The sources are the only paths that may be outside the repository.
- The project folder is always the first source; the others follow in the listed order.
  Two sources that define the same bucket id fail, and the error names both index files.

`aidrian check`, the `aidrian-knowledge` commands, and the start hook cover every source.
`aidrian check` prints a count per source, such as `ok: .aidrian (2 buckets, 8 docs), ~/kb/personal (1 bucket, 1 doc)`.
A doc from a local source prints with its absolute path, and `route`, `search`, and `index` add its source as the last column:

```console
$ aidrian-knowledge route testing
docs/knowledge/engineering/working-agreement.md
docs/knowledge/engineering/testing.md
/home/you/kb/personal/notes/testing-habits.md	~/kb/personal
```

## Decision markers

A decision an agent made alone, under [`decisions`](config.md#decisions), stays on record in git, in the indexed knowledge doc that governs it.
It is one HTML comment on a line of its own, directly below the rule's last line, the one place undo looks for that rule.
A rule ending in a code block takes its marker directly below the closing fence.
A table row's marker goes directly below the table, with the row as its old and new wording. Under a bullet, the marker is indented to the bullet's text.

Every decision records the wording it wrote, in `decision-new` lines directly below the marker, so undo can find exactly that text.
A decision that replaces a written rule also keeps the old wording, in `decision-old` lines above them. One that fills a gap has no such line:

```md
Refunds take five days.
<!-- aidrian:decision id=refund-copy status=unconfirmed class=copy domain=ux date=2026-11-04 pr=41 -->
<!-- aidrian:decision-old id=refund-copy text="Refunds take ten days.\nAsk support first." -->
<!-- aidrian:decision-new id=refund-copy text="Refunds take five days." -->
```

A wording states the rule as it holds, and never its build state: "not built yet" goes in the tracker issue or in text outside the block,
so building the rule changes no record.

- `id` is lowercase letters, digits, and `-`, unique across the docs.
  It takes at most 32 characters, so the longest marker fits on one screen at the default `docs.wrapLimit`.
- `status` is `unconfirmed`, `confirmed`, or `rejected`. An agent writes `unconfirmed`; only the Human moves it, and nothing settles a decision by time.
- `class` is an ordinary class of `lib/decisions.json` or of [`decisions.classes`](config.md#project-classes), since a floor class never reaches an agent.
- `domain` is `product`, `ux`, `architecture`, or `backlog`.
- `pr` is `none` until the pull request exists; a writer on a branch whose pull request already exists writes the real number.
  The [`pr-write`](../plugins/aidrian/skills/pr-write/SKILL.md) skill has `doc-updater` write the number on each marker the branch added with `none`, commit, and push.
  That push moves the head, so it comes before the review of the new head, or the report says it did not.

The slice's implementer writes the marker in its commit; else `doc-updater`.
The dispatcher gives the writer the decision, its domain, and the doc that governs it.
`product-manager` and `architect` decide, and neither writes.
[`decisions.md`](../plugins/aidrian/skills/knowledge/references/decisions.md) is the rule they follow.

`text` is a JSON string holding the lines exactly as in the doc, indentation and any fence lines included, so a line break or a quote stays on one line.
`-->` would end the comment, so it is written `-\u002d>`.
Wording may span several `decision-old` or `decision-new` lines, one piece each, joined with nothing between them.
The [line-length check](hooks.md#markdown-line-length) skips marker and wording lines, since wrapping one would break it.

A later decision on the same rule makes a stack: its lines go directly below the earlier decision's, oldest nearest the rule.
Its old wording is the new wording of the marker above it, which makes the two a chain.
Decisions on different rows of one table share the lines below that table with no chain between them.
A stack is independent when it holds two chains or more, a lone marker counting as one, and the last marker of each has new wording
that stands exactly once in the block, on lines no other takes, with every decision line of the stack readable.
A gap-fill starts a chain of its own.

`aidrian decisions list` reads the indexed docs of the working copy, so a decision on an unmerged branch lists only on that branch.
Each row is the id, status, class, domain, age, doc and line, pull request, and whether it has old and new wording.
`--json` adds the date, the wording, and `through`, the decision's last line:

```json
{ "decisions": [{ "id": "", "status": "", "class": "", "domain": "", "date": "", "pr": 41, "line": 2, "through": 4, "hasOldWording": true, "oldWording": "", "hasNewWording": true, "newWording": "", "doc": "", "ageDays": 0 }],
  "problems": [{ "doc": "", "line": 2, "problem": "" }],
  "notes": [] }
```

A marker it cannot read, or an id on two markers, is a `problem` and the list goes on, with exit 0.
So is a marker out of place, which still lists: one inside a table, or one that, past the decision lines of its stack,
is on a doc's first line or under a blank line or a heading.
So is a marker with no `decision-new` line, and an old wording line below a new one.
`hasOldWording` true with `oldWording` null means the old wording cannot be read, and `hasNewWording` true with `newWording` null the same of the new.
Two more problems compare the wording with the doc.
An unconfirmed marker at the bottom of its stack has drifted when its new wording is not in its block exactly once.
The remedy is to put the wording back as it was. A changed wording is the Human's to settle, with `aidrian decisions set`:
`undo` refuses it until the wording is back, and no command rewrites a `decision-new` line.
A confirmed marker is exempt, since the Human may reword what they kept.
A rejected marker is exempt too: `set rejected` changes no wording, so a later hand edit is expected.
And in any stack that is not independent, each marker's old wording must be the new wording of the marker above it.
A marker in a code fence or a code span is a quote, not a decision.
A doc from a [local source](#local-knowledge-sources) lists too, but no other machine sees it, so markers belong in committed docs.
A marker in a tracked Markdown file no index lists is a `problem` with its doc and line: it counts toward the
[domain pause](config.md#decisions), and `set` and `undo` read only indexed docs, so move it to an indexed doc, or index its doc.
A doc reached through a symlink is the file it reaches. At `--added-since` a doc indexed through a symlink is not read,
and a new marker in it reports as stray. When `git grep` fails in a checkout, the list says those markers could not be scanned,
as a `note` row, or in `notes` in the JSON, and still exits 0.
`aidrian check` warns about each problem, and still passes.

`aidrian decisions residuals` sets a pull request body's accepted residuals against these markers before the body ships
([Accepted residuals against decisions](review.md#accepted-residuals-against-decisions)).

`aidrian decisions list --added-since <ref>` lists what the branch committed since it left `<ref>`, read from git at the merge base and at `HEAD`:
`decisions`, `settled`, and `removed` are the branch's; `problems` may also hold rows marked `inherited`.
A decision counts when no marker at the merge base has its id, whatever its status and however it is indented,
so a moved marker or a changed status does not.
A problem the merge base already has, the same text on the same line, stays in the list, marked `inherited: true`, and its row ends in `inherited`.
A change to a valid `status` or `pr` alone does not make a line new, and an invalid value does.
So a branch that rewords an inherited rule sees the drift as its own.
A new decision in a Markdown file no index lists is a `problem`: markers belong in an indexed doc.
Its JSON adds `settled`, each inherited marker whose status the branch changed, with `was`, the status at the merge base.
`removed` holds each id at the merge base that no indexed doc at `HEAD` holds, such as one undone, with its `status` and `doc` there.
A marker the merge base held in an unindexed file, which `HEAD` still holds in that file, is not `removed`.
It also adds `pullRequest`, the branch's number from `gh`; `null` means no pull request, or `gh` could not say.
With a number, a new marker still at `pr=none` is a `problem`.
It adds `queue` too: [`decisions.record.queue`](config.md#recording-decisions) from the base branch, never the working copy.
It exits 1 when git cannot compare the two.
A repository with no project folder holds no markers: it prints the empty result and exits 0, and still exits 1 when git cannot compare the two.

`aidrian decisions set <id> confirmed|changed|rejected` rewrites only that marker's `status`, every other byte as it was, and leaves the old wording in place.
`changed` writes `confirmed`, for wording the Human replaced, and the [dispatch log](dispatch-log.md#decision_confirmed-and-decision_overridden-when-the-human-answers) counts it as an override.
It changes the working copy, so run it in a task worktree and commit the change. It refuses an unknown id, an unreadable marker, and an id on two markers.
With [`git.mainCheckout.guard`](hooks.md#main-checkout) on, it refuses a tracked doc in the main checkout, as an edit is refused,
under the same `AIDRIAN_ALLOW_MAIN_WRITE=1` and `allowWrites`.

`aidrian decisions undo <id>` takes a decision back in the working copy, guarded and run as `set` is.
It finds the new wording in the marker's block, replaces it with the old wording, or deletes it when there is none.
Then it removes the marker and its wording lines.
Every other byte stays as it was; when removal leaves two adjacent blank lines, one stays. It prints the doc and the lines replaced or removed.
The block runs up from the marker, past the decision lines of its stack,
to a blank line outside a fence, a heading, another decision line, or the doc's start.
Fenced lines are part of it. Lines compare with trailing whitespace trimmed and nothing else.
Status is no gate, and `set rejected` keeps its meaning: it records the answer and changes no wording.

Only the bottom marker of a chain can be undone, so a chain goes back bottom up, to the original wording.
In an independent stack, the bottom marker of each chain can be undone on its own, in any order.
A stack that is neither one chain nor independent cannot be undone until its lines are fixed.
Undo refuses, exits 1, and writes nothing, whenever it cannot do this safely.
For an unknown id it prints the reason alone.
For a marker that does not parse, or one in a file no index lists, it prints the reason, the raw wording lines, and the block.
Otherwise it prints the reason, both wordings, and the block, for: an id on two markers; any other problem on the marker's own lines;
a decision line directly below the marker, a later decision or one it cannot read, such as an unterminated comment or a marker on a prose line,
since only the bottom of a chain can go back; a decision line directly above whose new wording is not this marker's old wording, or cannot be read;
new wording not found in the block, or found more than once; and a doc that is not valid UTF-8.
In an independent stack, a readable decision directly below or above that does not chain to this marker is no refusal.

The [`decisions-set` rule](hooks.md#bash-rules) denies both commands to a subagent: the main session runs them on the Human's word.
That denial is a Bash hook, not a command-level identity check. On OpenCode with session guards off,
neither command refuses a subagent for being a subagent. The CLI's main-checkout check still applies,
but cannot establish who answered a decision. A subagent must return the decision to the main session;
the absence of a refusal is no authority to settle it. Neither the command nor the hook verifies the
Human's answer when a main session runs it.
The [`decision-review`](../plugins/aidrian/skills/decision-review/SKILL.md) skill goes through the unconfirmed decisions with the Human, in a batch.

Markers count toward the [knowledge budgets](config.md#knowledge-budgets), as any line of a doc does.

## Migrating

Version 1 is the first version of the folder, so there is nothing to migrate.
