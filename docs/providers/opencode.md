# OpenCode

How the plugin installs and runs in OpenCode 2.0 and later.
The bridge runs session start hooks, hooks after tool calls (including the [session ledger](../hooks.md#session-ledger)),
and a root session's [Stop and end hooks](#hooks). At root idle, Stop can request another model turn.
[Session guards](#optional-session-guards) are optional and off by default. A live OpenCode 2.6.4 request confirmed delivery of project names at session start.
OpenCode 1.x is not supported. The install command is also in the [README](../../README.md#opencode).

Attempt checkpoint advisories defer successful PreToolUse: peer refusals, rewrite conflicts or tool failure
can discard that context, so no policy read or marker claim occurs there. Existing SessionStart, completed
PostToolUse and already-refusing PreToolUse/Stop paths can deliver the advisory. Successful Stop, prompt
and compaction are not claim opportunities. No bridge ordering, route or delivery receipt changes are involved;
this matrix is covered by adapter and merged-result tests, not a new live-host verification.

## Check readiness before dispatch

What a session has before work starts comes from two places. The plugin copy's own readiness, the specialists it ships,
the skills it ships, and the model pins it can confirm, comes from `aidrian check`
([Readiness](../project-folder.md#readiness)) and, for anything it cannot establish, from the session start hook's
`Readiness:` [start line](../hooks.md#start-lines). Because this host keeps no transcripts for the plugin, that start
line is the only before-work evidence here: nothing else records what a session was told before it acted. What the running service offers in a directory, which roles and skills it actually lists, comes from the
script below.

From a built harness checkout with the local OpenCode V2 service running:

```sh
node scripts/opencode-readiness.mjs /absolute/project --agent aidrian-explorer --agent translator --skill aidrian:knowledge
```

Repeat either flag for the exact IDs needed. A packaged skill such as `aidrian:knowledge` maps to
its OpenCode ID `knowledge`. Add `--session ses_ID` for a specific root in that same directory.
The script reads the selected inventory types and the optional root through `opencode api`;
a selected skill reads the agent inventory as well, because the roles its steps reach for are
named in that list or nowhere.
It uses the managed local service discovered from the caller's home and XDG directories.
OpenCode authenticates through the discovered endpoint. An explicit `--server` connection
is outside this check, so the script leaves `OPENCODE_PASSWORD` and `OPENCODE_SERVER_PASSWORD`
out of the child environment. See [OpenCode 2.6.6 connection selection](https://github.com/anomalyco/opencode/blob/v2.6.6/packages/cli/src/services/server-connection.ts#L27-L63).
It prints JSON, not prompts, paths, permission rules, model choices or service errors.
It never installs roles, grants permissions, changes a session or calls a specialist.

`packaged` means the definition passed catalog inspection; `native` means a project specialist
passed profile inspection. For `missing`, check the exact ID and installation in that directory.
For `conflict` or `ineligible`, compare the active definition, mode, visibility and permissions.
A `visible` skill is listed, not necessarily permitted. `unknown` is not absence: check the service,
directory and root ID and rerun. An empty inventory gets one retry.

**Required roles, and what this host does not offer.** For each selected skill the plugin ships, `roles` names the
packaged roles that skill's own delivered body names — the replacement body where one ships, so a skill whose steps this
host replaces is read as the host receives it — and says `present`, `missing` or `unknown` for each, against the agent
list of that same directory. A role the list holds disabled or hidden is `missing`, and an agent list that could not be
read leaves every role `unknown`, since an unread inventory is no absent role. A role's name is taken from that body
against the packaged catalog, so a name the body shares with a skill, such as `planning-agent`, is read as the role of
that name too; the question `roles` answers is whether the role exists, before a step reaches for it. A skill this
plugin does not ship, such as a project's own, has no body to read here and gets no entry at all. A project that
overrides a packaged skill still gets the packaged body's roles: the project's own copy is not read.

`unsupported` is the explicit report. It names each capability this host does not offer unconditionally, read from the
adapter's own declarations (`capability transcripts`, `capability handoff continuation`, `capability background
sessions`, `capability confined project start`), and one it offers only where an install configures it,
`capability merge guard unless configured`, then each required role of a selected skill the
directory's agent list does not offer, as `role aidrian-code-reviewer`. Every line names what is unsupported and nothing
more: what a session would have been able to do with it is not a readiness fact, and a line that guessed at one would be
read as a plan. A role reaches the list only from a list that was read.
Every capability line describes **what this adapter supports**, and none of them describes the target's own state. The
merge-guard line says so in its own words: this host declares no unconditional delivery, and whether a conditional one
is live is the target install's answer, which this report does not read and emits the same line either way. It is read
from a shell of its own, while every other answer here is about the directory it was given, so an environment is no
input to it ([configured merge](#the-merge-gates-host-row)).

The third thing a report can be explicit about, a role whose own definition names something this host does not offer, is
reported where that definition is converted and not here: the [project specialist export](#project-specialists) names
each on stderr as it writes the role — a tool with no OpenCode action (`not mapped: Task`), an unresolved skill ID, a
`permissionMode` with no equivalent, inherited tools narrowed to local discovery, and that no skill is preloaded.
So the three live in two places: a capability and an absent required role in this check, a definition's own in the
export that reads it.

A native Build root is checked apart from the optional coordinator: `test/opencode-readiness.test.mjs` passes a root
that carries no profile metadata at all, so only its agent says what it is. It reports `{ "mode": "build" }`, names no
role as confirmed or outside a profile, replays no coordinator choice, and leaves the agent and skill evidence of the
same run standing. A project that never opts into orchestration therefore gets the same specialist and skill readiness
as one that does.

Build and native inheritance make no named-profile claim. For a named coordinator, `confirmed`
means a local replay selected a model for a fresh direct call assuming orchestration is enabled.
The check cannot verify that the running service registered the hook or will dispatch the role.
For `outside profile`, preview and reapply the profile while idle, explicitly selecting native roles.
Unverified choices remain `unknown`. A read-only OpenCode 2.6.6 trial from a different worktree
used `x-opencode-directory` to select the launch root. Both `agent.list` and `skill.list` returned
that `location.directory` and a `data` array. `session.get` returned the Build root under `data`.
The check identified a packaged role, a visible skill and Build without dispatch. Named profile
cases use fixture responses.

## Optional agent definitions

The role, tracker read, terminal history and installed catalog proofs accept stable OpenCode
2.x releases (`2.minor.patch`, no suffix or leading zeros). They report the observed version
on success and require matching versions across records from the same run. The versions below
identify completed trials, not a guarantee for other releases. Each run still checks host behavior.

From a checkout, print the native JSON for selected agents:

```sh
node plugins/aidrian/opencode/agent-export.mjs aidrian-explorer aidrian-architect
```

Copy only missing entries under `agents` into the global `opencode.json` or `opencode.jsonc`.
Keep existing entries, including disabled ones. The command reads the packaged catalog and writes
only to standard output: it installs nothing, and it takes agent IDs alone. A role selection such as
`--review-team` belongs to [Managed global setup](#managed-global-setup), which installs the roles;
given one here, this command says so and exits 1.
**`aidrian-coordinator` is not an ID it takes**, and it refuses that one as unknown, so exporting a selection such as
`--review-team` by its member IDs leaves it with no primary role. The coordinator is the orchestrator under another
name: export `aidrian-orchestrator`, then rename that entry's key to `aidrian-coordinator` and set its `mode` to
`primary`, keeping its permissions as they are. That is what managed global setup writes, from the same catalog entry.
This route needs nothing but this command, so it is the one for a configuration setup declines; the
[profile export](#coordinated-sessions-and-personal-settings) writes the same role with a team's model defaults, on
the terms stated there.
Repeat after upgrades to compare updated prompts and restrictions.
Project settings can override the global definitions. Check effective permissions before dispatch.

On OpenCode 2.6.6 and 2.6.7, `node scripts/opencode-agent-opt-in-proof.mjs` loaded all 31 packaged subagents
twice, in separate private configurations: once from exported JSON and once from Markdown installed
by the setup command. Both runs checked the discovered IDs, modes, descriptions, instructions
and absence of fixed models. For each role, the native rules for `*`, `edit`, `shell` and
`subagent` had to match the fixture's wildcard allow followed by the packaged denials in order.
Extra scoped rules fail this comparison even on unrestricted roles. Other actions are ignored.
This checks configuration; the separate execution proof exercises six representative roles.
The observed `subagent` tool listed each role and its description exactly once, without the
separate coordinator alias. The probe checks the offer, not whether it came on the first
primary request. It cannot independently distinguish a title request, a first primary
request with no tools and a retry.
Separate test entries verified project overrides and disables. A scripted dispatch and resume
delivered the exported explorer instructions to the same child on both turns.

### Project specialists

#### Unpublished locale preview (synthetic experiment)

`scripts/supervised-locales/unpublished-locale-preview.mjs` is an import-only rehearsal, separate
from the attended operator below. It reads two synthetic answers from one pinned translator child,
not a live OpenCode session. Only the test fixture reads Git or writes files, in a disposable repository
with no origin. It checks the baseline, freezes the two source files, adds the same keys to twelve
targets and compares the tracked declaration with an independent prediction after simulated generation
and again after simulated typecheck regenerates it. The fixture spends each attempt, then compares
the checkout with the last verified snapshot before writing, including before regeneration.
An interruption blocks continuation and replay even if the files are repaired. Discard the fixture.

The result is always **blocked and unpublished**. The digest identifies the data, not an approval.
No receiver, real validator, review or publication runs. The following evidence remains external:

1. Establish independent isolation from the translator, including credentials and write access.
   Independently verify the fixed validators and their evidence sources before use. Hook installation
   proves setup only, not isolation or successful validation.
2. Retain the baseline and final JSON audit reports separately. Measure **zero missing keys in scope**
   in each. Require the general and site audits, declaration generation and key checks, typecheck,
   lint and a nonempty run of affected Jest tests without coverage. Reinspect the declaration against
   the independent prediction after generation and again after typecheck, which can regenerate it.
   Reject missing, unreadable, stale, failed, skipped or ambiguous evidence.
3. Authenticate three independent reviews of the same candidate digest: a fresh translator checks
   language, ICU and markup; product checks meaning; code review checks the exact diff and declaration.
   Any drift invalidates all evidence and reviews. Only the designated human publisher can publish,
   outside the experiment.

#### Supervised locale proposals (experimental)

Use only with disposable data and a local bare remote during validation. No installation or registration
occurs. A single translator child supplies both proposals as data. A separate operator runs the checkout
script in an attended terminal. Keep the operator directory, credentials and checkout inaccessible to
the child. OpenCode permissions alone do not provide that isolation. A convention scout can review an
inline snapshot separately; it has no role in submission, approval or publication.

Start with a clean, exclusive feature worktree and an existing origin branch at the same commit.
Trust the checkout, installed dependencies, Git configuration, hooks, toolchain and operator environment
before starting. Use a new private directory (mode 0700) outside the checkout for each request.
Create `assignment.json` there with these fields:

- `directory` (trusted disposable macOS standalone launch directory, also used as HOME and TMPDIR,
  with XDG state, data, cache and config under `state`, `data`, `cache` and `config` respectively),
  `parent` (root session ID), `session` (direct child ID),
  `owner` (exact translator ID) and `request` (fresh unique string agreed with the child).
- `cwd` (absolute real worktree root), `branch` (short name), `base` (full HEAD), `remote` (absolute
  real path to a disposable local bare Git repository) and `message` (reviewed commit message with trailers).
  The sole effective origin push destination must match that path. URLs, relative paths and symlink
  aliases are refused. Before reading remote refs during `sync`, the operator script verifies the bare
  repository root. It repeats that check for publication. Keep the receiver on local storage.
- `source` (for example `en`), `targets` (other locale folder names), `namespaces` (JSON stems)
  and `generated` (tracked relative declaration path). Every selected file must change.

Run `node scripts/opencode-supervised-locales.mjs /absolute/run ACTION [MESSAGE_ID]` from the harness.
Only the first two actions take a message ID. Inspect the proposal before confirming either action.

1. `new-key`: the child returns one completed text reply such as
   `{"request":"example","phase":"new-key","entries":[{"namespace":"news","key":["updates"],"values":{"en":"Updates"}}]}`.
   The operator checks additive compatibility, runs the baseline JSON audit and freezes the source changes.
2. `sync`: resume the same child with the source snapshot and applicable project skill decisions.
   Use the same request and keys with `phase` set to `sync` and values for exactly the other locales.
   The operator generates declarations, runs the JSON audit, project audit, key check, typecheck and lint.
   Compare `baseline-audit.json` and `final-audit.json` in the private directory. Review translations,
   ICU placeholders, product decisions and the full diff independently.
3. `commit` and then `push`: each requires separate confirmation of its displayed digest.
   Normal hooks run. A rewritten commit message stops publication. The remote branch must remain under exclusive control throughout publication.
4. `status` reads progress. A repeated action stops. An interrupted mutation leaves an intent record:
   reconcile HEAD, index, worktree, remote and hooks manually before starting a fresh reviewed request.
   Never delete receipts to retry. Return verified publication evidence to the originating session once.

On macOS with OpenCode 2.6.6, run
`AIDRIAN_LOCALE_TRIAL=1 nice -n 19 node --test test/supervised-locale-integration.test.mjs`.
The scripted provider returns both proposals through the same child. The proof captures exact message
IDs from step events and uses the operator's `opencode api --standalone get` reader under macOS
`sandbox-exec`. Shared service sessions are unsupported. It rejects the scout as a substitute.
Without the flag, the test supplies those proposals directly.
The integration test uses synthetic checks, 26 locale files, one declaration and a local bare remote.
It verifies the workflow functions. It does not certify real project scripts, interactive approval,
OS isolation or remote concurrency. Each generator or check has a five-minute deadline. Publication
has no deadline, including Git hooks and transport. Trusted scripts and hooks can start other processes
and affect ignored files. Keep this path out of unattended workflows.

#### Register project roles

`aidrian agents sync --opencode` is the supported path: it writes a generated `.opencode/agents/<id>.md` per
`.claude/agents/<id>.md` source, so a project's own agents dispatch here the way they already do on Claude Code,
with no JSON pasted in by hand. `aidrian agents preview` reports each source's state and everything it loses on
the way, `--dry-run` writes nothing, and `--check` exits nonzero on drift. The command, its refusals, and what it
never overwrites are in [A project's own agents](../project-folder.md#a-projects-own-agents). It runs from an
installed plugin, with no `npm ci`: the `yaml` parser it reads the frontmatter with is carried in the plugin itself
(`lib/vendor/yaml`, [adr/0001](../adr/0001-carry-the-pinned-yaml-parser.md)), because two of the three hosts install the
plugin as a Git checkout with no `node_modules` beside it ([Agents](../agent-sources.md)). The exporter below stays the
review and comparison tool.

What the host does with such a file was read on 2026-12-26 from the scan patterns of the config-agent plugin
(`opencode.config.agent`) of the installed OpenCode 2.6.7 binary, not from a live dispatch, and nothing in that
change re-proved the dispatch itself; `scripts/opencode-agent-defaults-proof.mjs` is what showed the host dispatches
a role from this folder, on 2.6.6 and 2.6.7:

- it loads `{agent,agents}/**/*.md` as a subagent and `{mode,modes}/*.md` as a primary mode, from the config folder,
  so both spellings of the agents folder are real and a definition in a subfolder of one is loaded too;
- a role's ID is its path stem with the `agent`, `agents`, `mode` or `modes` prefix stripped, unless the frontmatter
  sets a string `name`, which wins — which is why a file whose `name` claims another stem makes discovery ambiguous
  for every role, and why the sync stops the whole run on one instead of guessing;
- a frontmatter field outside the host's own set is logged and ignored, which is why the generated file's ownership
  marker is a comment line rather than a field.

Which layer wins between a project Markdown definition and a project `agent` or `agents` config entry for one ID
(both spellings of the key are read) is proven by
nothing here, so an ID both define stops that ID alone and names the file; where a Markdown definition for that ID
still stands, generated here or written by hand, two layers claim the role and the sync reports a conflict and exits 1
rather than resolving it.
A hand-written definition in those folders whose frontmatter `name` claims another role stops the run and names the
file, in every spelling of that key and of its value: the plugin carries the `yaml` parser and reads the name the host
reads. `id` claims nothing — `theirs.md` holding `id: reviewer` loads here as `theirs`. A definition this reader cannot
parse, or cannot frame, is the open case: OpenCode reads these folders with `gray-matter`, which frames a fence this
reader refuses — a trailing space after the opening `---`, a byte-order mark, a `---x` closing fence, a block with no
closing fence whose lines are all YAML — and retries a failed parse with recoverable values rewritten as block scalars,
so it may still load that file under a `name` this reader never saw (measured on the installed 2.6.7 with
`opencode debug agents`, one definition per shape). While such a file stands, no definition is written for a role that
is not installed here yet, and the run names it; every role already installed is still synced, so a revocation lands.

**Which refusals delete an installed role**, which is the operator's half of the same question, since the rules above
are only installed while the file is: what could not be read decides it, and the full table with every refusal in each
class is in [A project's own agents](../project-folder.md#a-projects-own-agents).

- A source that was **read and refused** — no `name` or one that is not the file name, no description, no
  instructions, a mapped key with nothing after it, a value the mapping cannot carry into a role, an unsupported
  `permissionMode`, a scoped or wildcard tool rule, an MCP rule whose action is one of OpenCode's own, a render past
  the per-file cap — loses the definition an earlier sync generated for it. That file holds rules this mapping would
  not write now.
- A source whose frontmatter **this reader cannot establish** — one no parser reads, or one whose fence it will not
  frame — loses it too, unless the installed table
  demonstrably grants nothing past the `*`/`*` deny. The bytes were read and this reader is what failed, so the
  installed grant would otherwise stand on an untrusted reader's say-so: a source narrowing a shell to a read-only
  role must not keep the shell because the reader could not parse the file around it. The run says so in its own
  words — that whatever the source now grants, a revocation included, is **not** installed, and that the fix is the
  frontmatter at the line its refusal names — because that is a different claim from the row above.
- A source whose **bytes** are unavailable — unreadable, a link, no regular file, larger than the cap — keeps its
  installed definition exactly as it stands. The source is what could not be read there, nothing says its content
  changed, and the file came from a source that was readable when it was written; retiring on this would make one
  symlink in a checkout a denial of every role in the project.

So an edit that leaves a source unreadable to this reader removes that role until the source is fixed, and
`--dry-run` names the reason for every removal it would make before any of it happens.

**A hand edit to the generated file is none of those three**, and gets the other answer: the source still carries over,
so the edited file is not what that source makes, and the sync rewrites it **in place**. Removing the
`# Generated by aidrian agents sync` line is what keeps an edit, since the file then reads as the project's own.

That rewrite is what happens where the scan reads every definition in those folders, the file claims no role but its
own stem, no `agent` or `agents` config entry claims its ID, the source is readable and carries over, the folders take
the rewrite in the run's projection, which every mode weighs, and the write then lands against what a writing run has
completed. Where one of those does not hold there is no rewrite and the run names the reason, which is the run's to say
rather than this page's: act on what it prints. The conditions, and what a reporting mode can answer against what only
a writing sync learns, are in
[What replaces a hand-edited generated definition](../project-folder.md#what-replaces-a-hand-edited-generated-definition).

Every rule a generated definition carries is `ask` behind a `*`/`*` deny, and never `allow`. So each of the command's
four modes ends with the same three lines the exporter below warns with, and a fourth where a role was granted a shell:
what the table is — everything denied first,
each **mapped** grant asked for, no rule an `allow`, a grant that mapped to nothing carrying a `not mapped:` warning
instead; that an `ask` here is appended after the ordinary config rules and wins by last match, so it can replace a
global `permission` deny for the same action and resource, while a managed `policies` `tool.use` deny stays terminal;
and that what OpenCode otherwise does with an `ask` is its own permission resolution, with a link to its documentation.
The fourth line, printed only where a role was granted a shell, says that a shell is not sandboxed here. A test holds
the deny-first, ask-only property of every table the mapping returns, and pins that wording.

**The table is a floor, not a sandbox, and this page does not model the evaluator.** What the mapping guarantees is the
table's shape: everything denied first, an `ask` for each grant it could map, no `allow` anywhere, held by a test. A
grant it could not map — `Bash` without both `Write` and `Edit`, say — gets no rule at all and a `not mapped:` warning,
so the summary covers the mapped grants and those warnings cover the rest.

**The one effect worth weighing before installing such a definition**, which is a property of these rules rather than a
model of the host: OpenCode appends an agent's rules after the ordinary config rules and takes the last match, so an
`ask` here **replaces** that global `permission` deny for the same action and resource. Whoever relied on that global
rule no longer has a refusal there, and what happens in its place is the host's own resolution — a prompt, or a saved
project approval satisfying the `ask` without one. It stops at a managed hard denial: a `policies` `tool.use` deny is
terminal and no agent rule overrides it, which is the distinction that keeps this from reading as "agent rules beat
everything" — the reading the warning used to invite by omitting it.

What a call otherwise resolves to is OpenCode's own resolution across its session rules, config and managed policy, saved
approvals, plugin hook and auto-approval rulesets — read it at
[OpenCode's permission documentation](https://opencode.ai/docs/permissions), which is current for the host you are
running, as this page cannot be.

That is a deliberate deletion, not an omission. Six reviews of this feature found three different wrong statements of
that model here, each written to correct the one before it: that an `ask` gates an unattended run, that the leading deny
is terminal, that a saved approval or a flag answers an `ask`. Each was wrong in a new place, and the pattern is the
point — a four-layer conditional model restated second-hand goes stale or goes wrong. So the rule is: state what the
plugin writes and what it cannot know, and where one host behaviour bears on a decision this command makes, state that
one behaviour with the version it was read on, as the rest of this file does.

Two such behaviours bear on this command, and they are the only ones stated here. The action a rule must carry for an
MCP tool, below, and the naming that flattens a server and a tool into it. Nothing else this command decides depends on
how an `ask` resolves: it writes the same table either way.

#### Export project roles

From a checkout with `npm ci` complete, print selected `.claude/agents/<name>.md` files
as a project `agents` JSON snippet. Use the original names, without a plugin prefix:

```sh
node scripts/opencode-project-specialists.mjs /path/to/project local-reviewer local-editor
```

Each ID must start with a lowercase ASCII letter or digit and contain only lowercase ASCII
letters, digits and hyphens. The filename stem and frontmatter `name` must match it exactly.
The named-profile picker accepts this syntax even for digit-leading IDs and IDs longer than
80 characters. Native-only names with underscores must start with a lowercase ASCII letter
and fit in 80 characters. Neither a packaged name nor its unprefixed alias is a custom choice.
Project export and the native specialist picker reserve OpenCode built-ins (including hidden agents),
the `main` session, `aidrian`, `coordinator`, `orchestrator`, `constructor` and the `aidrian-` prefix.
Use a trusted, stable project root. Both directories below it must be real directories, and
each source must be a readable regular file of at most 64 KiB, not a symbolic or hard link.
Duplicate IDs or any failed selection leave stdout empty.

The mapping from a definition's tools to OpenCode permissions, the skill rules and the prompt preamble are the
plugin's own (`lib/hosts/opencode-agent-files.mjs`), which this exporter imports: one definition cannot mean two
things to a registration and to this review. **Both read with the same parser**, the copy the plugin carries, and both
judge a document sound by the same four faults — a parser warning, a dangling alias, a doubled key at any depth and a
key that is no scalar — asked of the whole document and never of one key, so **neither accepts a document the other
refuses**, in either direction, over a corpus of 3,803 generated documents and the shapes their test names by hand.
That corpus is a measurement over a bounded set of documents, not a proof over YAML's grammar.

**One known difference sits outside that corpus**, and it is about which keys a *root* mapping may have, not about
soundness: a root key YAML resolves to something other than text — `5: note`, `true: note` — is a key the exporter
names and ignores, and a refusal at the registration's read. Export a source carrying one and the comparison below will
show a role the sync will not keep. Quote such a key (`"5": note`) and both read it. Whether the registration should
read a key by the exporter's own stringification is an open mapping-policy question
([adr/0001](../adr/0001-carry-the-pinned-yaml-parser.md)), not a defect of either reader.

**And for nine of those spellings the refusal is new, so a sync retires a role it generated before.** The reader the
plugin used before it carried this parser read a bare root key spelled `true`, `True`, `TRUE`, `false`, `False`,
`FALSE`, `null`, `Null` or `NULL` as an ordinary ignored key, and registered the definition around it. Those nine
resolve to a boolean or to null, so the same bytes are refused now, and the next `aidrian agents sync`
**retires the role the earlier one generated** — no edit by anyone, and the source still exports. Quote the key,
`"true": note`, and the role registers again. `aidrian agents sync --opencode --check` names such a retirement, writes
nothing and exits 1, so run it before the first sync after upgrading. A root key that is a number, a timestamp or `~`
is not in that set: the earlier reader refused those too, so for them nothing was generated and nothing is retired.
Measured end to end over one source carrying `true: note`, against the reader of **v0.188.5** (`7480ee721`), the last
release before the parser was carried, and this one in turn: that reader wrote `.opencode/agents/local-reviewer.md`,
this one removed it naming `this reader could not establish its source`, and the quoted key registered it again. The
baseline is named by version and commit on purpose: every release from v0.188.6 on refuses those keys as this one does,
so a reader comparing against a branch tip would reproduce nothing.

**What a reader accepts and what a command exports are two questions.** The paragraph above is about the first alone.
A document both readers decode is still refused by both commands whenever the mapping or the shared validator cannot
carry what it decoded to, and that is where the registration and this exporter read differently: the registration
refuses a key the mapping reads whose value is a nested map or a scalar that is no text **at the read**, naming the key
and its line, while this exporter's reader resolves such a value and hands it to the same shared mapping and the same
shared validator, which refuse it there instead. `tools: {read: true}`, which is OpenCode's own native spelling for a
permission and so the form most likely to be carried across by hand, decodes in both and exports from neither: here as
`a needed key cannot carry a nested map`, there as `Expected plain tool names`. A boolean `description` decodes in both
too, and is refused here by its own line and there by the shared validator, as `no description in its frontmatter`.
So over every form their equivalence table holds the two commands accept the same sources and differ in **which stage
refuses and in the words it uses**, never in whether a source exports. Outside that table the root-key difference
named above does change whether a source exports, in the one direction stated there. Read the message rather than inferring the
stage from it: a refusal from either command names what in the file it is about.
Their equivalence test runs a table of fixtures through both, the refused forms as well as the accepted ones, and holds
two rules: where both accept, the permissions and the warnings are equal, and whatever this reader refuses the built-in
one refuses too. A form newly accepted by either belongs in that table, by its convention rather than by a check: which
inputs each reader accepts is a grammar, so what the table holds is checked and what it omits cannot be.

Both checkout commands reject malformed frontmatter, YAML warnings and non-scalar keys
without printing parser excerpts. Only exporter stdout contains definitions — including under an inherited `LOG_TOKENS`
or `LOG_STREAM`, which make the parser print what it is handed to stdout and which both count `0` as on: every read of
a definition and the parse of the project's own root `opencode.json` run with those switches held off
(`lib/yaml.mjs` `withoutParserLogging`), and its warnings, which carry a decoded key to stderr, run at `logLevel`
`error`.
Review stderr for omitted tools, model settings, MCP servers a project does not declare
and skills (listed in the prompt, not preloaded). The exporter preserves the instruction body,
registers nothing and writes no files. For the comparison below, manually add reviewed entries
to `agents` in the project root's `opencode.json` (strict JSON). Check existing definitions
first to avoid built-in or configured name collisions. OpenCode also accepts `opencode.jsonc`,
but the comparison cannot verify entries there. Do not duplicate them across files.

V2 [permissions](https://opencode.ai/docs/permissions) deny everything first, then ask for
mapped tools on the explicit list minus exclusions. Without `tools`, the base list is Read,
Glob and Grep. Edit and Write must both be present for editing (including patch), shell or
delegation; shell and delegation also require Bash and Agent respectively. Scoped tool rules
and non-default permission modes stop export. A key with nothing after it is refused by both readers alike,
since YAML gives it `null` and the built-in reader `''`: write `tools: []` for an empty list, and leave a key out to
inherit. A declared skill that the source's own `tools` list does not cover is named in the comparison's report as a widening,
and a native entry may carry that skill only as an `ask`, the effect the generated policy writes: an `allow` for it
carries more than the generated policy ever writes, whatever the host then resolves either to, so it is reported as
wider than the source.
Each successful export warns on stderr in the one wording every surface uses
(`PERMISSION_CAVEAT`, `PRECEDENCE_CAVEAT` and `ATTENDED_CAVEAT` in `lib/hosts/opencode-agent-files.mjs`): review the
permissions these definitions carry, everything is denied first, each mapped grant is asked for, and no rule is an
`allow`; an `ask` here is appended after the ordinary config rules and can replace a global `permission` deny for the
same action and resource, while a managed `policies` `tool.use` deny stays terminal; and what OpenCode otherwise does
with an `ask` is its own resolution, with a link to its documentation. The last two used to be printed by
`aidrian agents` and `aidrian check` alone, which left whoever exported definitions by hand — the reader who then pastes
them into a config — without them.
Shell access is not sandboxed. No live dispatch is part of this check.
Whether a source is accepted at all is the plugin's own verdict (`acceptDefinition` in the same file), which the sync
applies too, so this reader and that one cannot accept or refuse different definitions; what a source grants is read
back out of the permission table itself, so the comparison below cannot hold a native entry to a wider rule than the
one a generated role is written from.

Declared `skills` get exact `ask` rules unless `Skill` is already available generally or
explicitly excluded. Plain IDs keep their names. Only skills in the plugin's OpenCode catalog
lose the `aidrian:` prefix (`aidrian:knowledge` becomes `knowledge`). Check the installed
skill behind each ID before use. Every exported prompt requires reporting unavailable skills
and unsupported checks as unresolved, even when no skill can load. No skill is installed or preloaded.

For a **structural comparison only**, run this read-only checkout command against a trusted,
stable project before each supervised dispatch or correction:

```sh
node scripts/opencode-project-compare.mjs /path/to/project local-reviewer translation-editor
```

Only root `opencode.json` is read for native definitions (strict JSON, unique keys, unlinked
regular file up to 64 KiB). No config search, JSONC, Markdown overrides or layer merging.
Use the original export IDs, including digit-leading names and names longer than 80 characters.
Packaged names and their unprefixed aliases fail comparison. Declare tools explicitly.
An unedited export passes when the source sets `model`, `effort` or `color`: the report lists them under
`notCarried`. Any other ignored setting fails, since one such as `hooks` can restrict the role.
Tools the export left out pass too, listed under `notExported`: the role has less access than its source,
so check that it can still do its job. An MCP server the project does not declare passes as well, listed under
`unconfigured`: the role's rule for that server's tool reaches nothing through this project's own configuration, and
whether a user or global config reaches it is outside what this command reads (below). The MCP
rules the native entry kept are listed under `mcp`. Only a role carrying an MCP rule reads an OpenCode config at all:
for every other role this export and this comparison depend on the source and, for the native entry, root
`opencode.json`, as they did before. Conflicting declarations and unresolved skill IDs fail the check.
Each `agents` entry selected must have the exported description, `mode: "subagent"`, a matching `system` and
nonempty ordered `permissions` with action, resource and effect. Only `hidden: false` and
`disabled: false` are optional; other fields, including model overrides, are unsupported.

`system` is the exact exported text (CRLF accepted), or a reference to the role's own source file and
nothing else, such as `"system": "{file:./.claude/agents/local-reviewer.md}"`, which cannot drift from it.
The report's `prompt` says which. A reference loads the whole file, frontmatter included, without the lines
the exporter adds on skills and unresolved checks. `{env:...}` and any other `{file:...}` are refused
anywhere in a selected entry, and in a referenced source: a digest of a placeholder cannot attest
the value OpenCode would load.

A role whose source lists Bash but not both Edit and Write gets no shell from the export. OpenCode does not
sandbox shell, so a person decides: add a reviewed rule by hand, such as
`{ "action": "shell", "resource": "git diff *", "effect": "ask" }`. The comparison refuses an `allow` or `ask`
rule for a tool the source does not grant. It leaves `external_directory` to review.

**What that one leaves to review, since no dropped tool shows it.** `external_directory` is not a tool: OpenCode asks
for it on top of `read` or `edit` whenever the path leaves the session directory, and an unmatched action here defaults
to `ask`, so the leading `*`/`*` deny turns that default into a deny. A source whose `Read` reaches any path therefore
becomes a role that reads inside the workspace alone. Two things every such role is told to reach sit outside it: the
`Handoff file:` its brief names, under the folder `aidrian state` prints, and an installed plugin's own skill
`references/`, which lives in the host's package cache and whose path rotates on each re-clone. Both read fine from a
shell, so the denial reads as a missing file rather than as a rule — an agent reports the handoff path absent from disk
and falls back to the prompt. `aidrian agents` and `aidrian check` say this in `EXTERNAL_CAVEAT`
(`lib/hosts/opencode-agent-files.mjs`); the rule stays a person's to add, as above.
An MCP tool a source grants carries as the `ask` rule for that one tool, written under the action OpenCode asks that
tool by: `{ "action": "<server>_<tool>", "resource": "*", "effect": "ask" }`, the server's name and the tool's own, each
with every character outside `[A-Za-z0-9_-]` as `_`, which is the same name the hooks already read a call by
(`mcpToolName` in `lib/hosts/opencode-names.mjs`). A native entry may carry that very rule, as `ask` and only for a tool
the source grants; an `allow` for it is reported as wider than the source, like any other. The **server** does not
carry: an agent definition declares no `mcpServers`, so the rule reaches a tool only where that server is configured for
OpenCode, which for a project is what `aidrian mcp sync --opencode` writes. A project declaration is not the only way a
session reaches one — a user or global config reaches it too, which this command cannot see (below) — so what a missing
declaration means here is that this project does not declare it, not that the tool is unreachable. A config key is read as the namespace OpenCode's
registry gives it, so a server configured as `team.docs` is the `team_docs` a rule names. Each role whose source names a
server this project does not declare is reported with the server named, and the report lists it under `unconfigured`;
which MCP rule a native entry actually kept is listed under `mcp`, by action with the resource redacted, since the
rendered `permissions` summary calls every MCP action `other`.
A rule this mapping cannot carry exactly refuses the role by name, rather than narrowing or widening it: a pattern in
parentheses, a glob in any position — including the tool position, since `mcp__<server>__*` would carry every tool that
server offers now or later — a name with no server or no tool, a name OpenCode's registry would respell or that shares a
namespace of OpenCode's own tools, and a name whose OpenCode action would be one of OpenCode's own, such as
`mcp__external__directory` reaching `external_directory`.

**Which of those apply to `disallowedTools`, which is a different question.** Nothing is carried from that list, so the
refusals that exist to stop a rule widening have nothing to act on there, and an author who writes one is narrowing by
intent. So a name there is read for its identity and bars rather than refuses:

| In `disallowedTools` | What happens |
| --- | --- |
| A plain name, including one whose action is a built-in such as `mcp__external__directory` | Bars that tool. The role is **not** refused — the reserved-action refusal is a `tools` rule only. |
| A glob in the tool position, `mcp__<server>__*` or `mcp__<server>__execute_*` | Bars that server's tools whose own name starts with the literal part. A grant it covers is dropped and the rest of the role stands; a grant of another server whose flattened action reaches into the barred space is refused, as an exact excluded twin is. |
| A glob in the server position, a `?`, or a pattern in parentheses | Refused, because which tools it bars cannot be named, so no grant can be checked against it. The reason says that rather than speaking of carrying. |

Everything else — no server, no tool, a name the registry would respell, a server sharing a namespace of OpenCode's own
— is refused from either list, since an exclusion whose own identity cannot be read bars an unknown set.

The reserved actions are the ones OpenCode 2.6.7 asks under, read from its binary on 2026-12-28: each built-in tool's
`permission` key, the actions its asserts and rule literals carry, the set its permission renderer switches on, and the
tool-name-to-action normalizer that makes `generate_image` and `generate_video` actions rather than tool names.
**Nothing holds that list against a running host.** The probe below reads a rule back, not the host's action set, so a
built-in added in a later release with an underscore in its action is carried until someone reads the binary again —
the one gap in this refusal, and the reason the list carries its provenance rather than a claim of completeness.

The action flattens the boundary between server and tool, so two tools of two servers can share one: `mcp__team__docs_read`
and `mcp__team_docs__read` are both `team_docs_read`, and a rule for either answers for both. Every action holding a `_`
splits more than one way in the abstract, so what is refused is the ambiguity that is reachable, and the condition is
one condition rather than a list of cases:

> A grant whose action a second tool could claim is refused where the source **excludes** an identity sharing that
> action, where a **claimant** of the action — the rule's own server, or a declared namespace the action could be a tool
> of — is declared under **two config keys**, such as `team.docs` beside `team docs`, or where a declared claimant's own
> identity is **not granted**. Where the source grants every identity sharing the action and neither of the other two
> holds, the one rule they share carries, since it then reaches nothing the source did not name.

So `mcp__team__docs_read` alone, with `team_docs` declared, is refused — the rule would reach that server's `read` tool —
while the same grant beside `mcp__team_docs__read` carries, because the source named both tools the rule can reach. Add a
second config key for either claimant, or exclude either tool, and the pair is refused again. A server declared after a
sync is the sync's own business: the next run refuses the role and retires the definition it wrote.

The second tool is weighed as the identity the host registers it under, `{ server, tool }`, never as a name rebuilt from
the action: joining the two is the step that loses the boundary, so a rebuilt name collides exactly where the action
does. With `team` and `team_` both declared, a source granting `mcp__team___read` — the tool `_read` on `team` — rebuilds
to the very string a grant of `read` on `team_` would, and a check on rebuilt names reads that second tool as granted and
writes the rule. The host registers that second tool under the same action even though no source can name it, since a
server whose name ends in `_` has no standard tool name at all.

**What this check cannot see.** The server inventory reads this project's own four OpenCode config files, and the same
inventory serves every path that reads a definition: `aidrian agents` in sync and preview, this checkout export, and the
structural comparison below. A server declared in a user or global config, or in the file `OPENCODE_CONFIG` names, is
invisible to all three, so a role naming such a server is reported as one this project does not declare — the warning
says exactly that — and the ambiguity check cannot see it as a second claimant of an action either. Reading those files
is refused rather than left undone: a project's
committed definitions would then depend on one person's machine, where a role generated because one developer's global
config declares a server is a role that is wrong for everyone else, and a personal configuration folder deciding a
project's generated output is what the linked-folder refusal exists to prevent.

The residual that leaves, in full. A second tool can bear the same action as the rule, and the rule then covers it:
where an approval for that action is saved — OpenCode keys a saved approval by the action, and whether a given
call prompts, saves or resolves at all is its resolution and not this table's — **that one approval covers the colliding
tool as well as the granted one**. What bounds it is the host's own naming: a tool's effective name is
`<namespace>_<normalized name>`, so the two tools collapse in the **registry**, not only in the permission action. The
host itself cannot tell them apart, registration order decides which survives, and the model cannot address them
separately. Reading further configs could therefore only ever *refuse* the role; it could never write a correct rule, so
there is no gate to add here and none is added.

**What reaching it takes.** The evaluator receives an action string and never maps it back to a server, so the rule is
no reference to its own server at all. This needs no declaration of the rule's own server. The rule carries either way,
and a declaration governs only whether the role's intended tool is reachable, so the residual does not pass through it.
What it needs is a second server visible to the host and not to this inventory, whose namespace is one of the action's
other `_`-boundary splits — **either shorter or longer** than the one the grant meant, since an underscore inside the
intended namespace allows a shorter split too: `mcp__team_docs__read` gives `team_docs_read`, which is also `docs_read`
on the shorter `team` — offering the tool whose name completes the action, which is possible only where the granted
server or tool already holds a `_`. Where the rule's own server is absent too, that second server's tool is the only
thing the rule can ever match, and nothing here can see it in order to refuse.

Four conditions, all of them:

1. A source grants `mcp__S1__T1` where `S1` or `T1` already contains `_`, so the action admits a second split at all.
2. A server `S2` visible to the host from a layer this inventory does not read, whose namespace is one of those
   alternative splits.
3. `S2` offers the tool whose name completes the same action.
4. The resulting `ask` resolves to an allowance under the host's own resolution.

Condition 2 is the limiting one, and it is unchanged by any of the above: `S2`'s name has to be derived from a name in
the committed source. Likelihood stays low on that, not on the declaration.

**And one case with no conditions at all, which those four miss.** OpenCode normalizes a raw tool name before it builds
the action, so a **single configured server** publishing two names that normalize alike — `execute_sql` beside
`execute.sql` — offers two tools under the one action `<server>_execute_sql`. No second server and no unread config
layer is involved: the project declares the one server it meant, the source grants the one tool it meant, and the rule
covers both. The plugin cannot detect it. `mcpAction` checks the spelling the **source** wrote, and `ambiguousAction`
weighs the source's entries against the project's configured namespaces; neither has the server's **published tool
list**, which comes from the running server and which nothing in this plugin connects to or caches. Detecting it would
mean starting every configured server during a sync, which is not something a command that writes files is going to do.
It is bounded the same way the rest is — the host's registry collapses the two tools too, so nothing could write a
correct rule for either — and it is the same accident class: a server publishing two names that differ only outside
`[A-Za-z0-9_-]` is a server whose own tool list is already ambiguous to its clients.

**The unit this table grants is the tool, never the server** — `mcpAction` refuses a server-wide glob for that reason.
So where two published names collide, the extra reach is not confined to what the role was trusted with: a role granted
a read tool can reach a tool of the same server that writes, if that is the one the host retained. Nothing in the
permission table restrains it, and a server's own restraint may live outside the table entirely, as a `read_only`
parameter in its configuration does. What keeps this low is narrower than the collision being same-server: the two
colliding names have to be two operations of **different authority**, not two spellings of one, and a server using `.`
and `_` interchangeably at one position for two different tools is a strange thing to publish. That is an assumption
about servers, not a measurement — the published list belongs to the running server — so it is the part of this residual
to revisit first if a counterexample appears.

An earlier reading of this page said the same-server case crossed no trust boundary, and that the project declaring the
server put the extra reach inside it. That framing is withdrawn: the tool is the unit of trust at every other point in
this design, and making the server the unit here is what improved the rating. The rating stays `low`, now resting on the
assumption above, which is explicitly unverifiable from here.

**Two mitigations are refused on the record, so neither reads as open.** Reading a `read_only` parameter from a server's
URL as a capability signal: it is one project's query parameter, not a schema field or a convention, it would assert an
understanding of server capability this plugin does not have, and it would mean this code reads a URL that can carry
credentials. And a caveat in the generated role's own prompt: it reaches the model, while the risk sits with the person
approving the call.

**How to weigh this.** Two things keep it in proportion. It is an **accident class, not an attack class**: whoever can
write the personal config can declare any server with any tools outright, and needs no name collision to do it, so
nothing here is a path someone takes on purpose. And where the rule's own server is absent, there is **no legitimate
traffic to hide behind** — `S2`'s tool is then the only thing the rule can match, so every prompt under that action is
the collision and none of them looks like the work the role was dispatched for, which makes an affirmative answer less
likely rather than more.

Those rule shapes were read on 2026-12-27 from the installed OpenCode 2.6.7 binary, not from a live dispatch: an MCP
tool's own `execute` asserts `{ action: "<namespace>_<name>", resources: ["*"] }`, where the namespace is the server's
name; `Permission.Rule` is `{ action: string, resource: string, effect: "allow" | "deny" | "ask" }` with no enumerated
action; and a rule matches when its `action` glob matches the asked action and its `resource` glob matches the resource,
the last matching rule winning and an unmatched action defaulting to `ask`. The `mcp__<server>__<tool>` rule grammar the
same binary validates, with its "MCP rules do not support patterns in parentheses" and allow-glob refusals, belongs to
the Claude Code harness it bundles (`pathToClaudeCodeExecutable`, `allowedTools: ["mcp__opencode__*"]`), which reads
Claude Code's own string rules rather than this ruleset: a rule written in that spelling would match no call OpenCode
makes, leaving the role denied by its own `*`/`*` rule while its definition read as a grant.

`node scripts/opencode-mcp-permission-proof.mjs` is the probe that read the rule back from the host itself: on
OpenCode 2.6.7 it wrote a disposable project with one generated definition carrying
`{ "action": "supabase_execute_sql", "resource": "*", "effect": "ask" }` and a `supabase` server declared `disabled`,
and `opencode debug agents` returned the role with that rule kept in its effective ruleset, in the order the file wrote
it, between the install's own rules. The host therefore parses such a definition and accepts an action its schema does
not enumerate. That read starts no session, calls no model and runs no tool, so it proves nothing about a **call**
matching the rule: no live dispatch has shown a permission prompt for an MCP tool reaching a person, and
`test/opencode-mcp-permission-proof.test.mjs` holds the probe's verifier without the host.

Stop on failure or any change to the reviewed SHA-256 digests (source text and serialized
native entry), even when both definitions still match. The report lists tool and skill IDs
and ordered native actions and effects, not scoped resources. It neither compares scopes
or `ask` against `allow` with the export nor proves effective permissions, skill availability or
profile consent. Review actual inherited and role rules including scopes, skill resolution
and model in the running host. Reload stale state and preview and reapply the profile while
idle after review. Do not dispatch an unverifiable role, and do not resume across a definition change: on 2.6.7 the
resumed turn runs the definition on disk at the moment of the resume, not the one its dispatch ran, and nothing in the
result says which ([the trial](#export-project-roles)).
Nothing is installed, registered, launched or written.

OpenCode loads a role whose referenced prompt file is missing with an empty prompt and no error. A named profile
never offers a native role with an empty `system`, names it in the preview, and refuses to dispatch one that
empties after its confirmation. A role with no `system` field keeps the host's own prompt. On OpenCode 2.6.7
the probe below dispatched a role by reference, whose whole file reached the model, and saw the role with the
missing file left out of the native roles. Unit tests cover the dispatch refusal; no live dispatch did.

Discovery does not mean permission to load. On OpenCode 2.6.6,
`node scripts/opencode-project-specialists-proof.mjs` used disposable loopback sessions:
the reviewer saw only the declared skill, while the editor with `Skill` saw both fixtures.
The unattended reviewer received `permission.rejected` when loading `knowledge`. Use an
attended session for approval; the export does not grant automatic access.

The probe accepts stable OpenCode 2.x releases. The [CI registration check](../contributing.md#build-and-check)
has a separate pinned baseline. Each run of the probe must offer the editor both skills
and `skill`, `edit`, `write`, `read`, `shell`, `question`, `glob`, `grep` and
`opencode_worktree_remove`, but no delegation.
The reviewer must see only `knowledge` and the tools `glob`, `grep`, `read` and `skill`.
The unattended load must fail with `permission.rejected` and `non-interactive run cannot ask`
without returning the skill body.
Removal [shares the `edit` permission](#limits). The probe checks the offer only:
it neither authorizes nor requests removal.

A project role is also reached by its original name on a **second** turn. On OpenCode 2.6.7 the probe's
resume trial dispatched the editor as `synthetic-editor`, then dispatched it again with the child session ID
from the first turn's background result. The host reopened the same child session, with the root session as
its parent both times, and the exported prompt reached the model on the dispatch and on the resume.
No packaged prefix or alias was involved. Each run requires that pair of records: a fresh second child,
a resume without the child session ID, a prefixed role name or a resumed turn that arrives without the
role's own prompt all fail. The records come from the host's tool calls, not from the export.

**A project role a packaged role could answer for.** The same probe's last trial gives a project role the
packaged `aidrian-code-reviewer` description word for word, exports it to project JSON, and installs that
packaged role as a managed global Markdown file. One root then dispatched both names in turn. On OpenCode 2.6.7
each dispatch opened its own child session under that root and reached the role it named: the project role's
exported prompt arrived whole in its child and the packaged prompt in the other, and neither child carried the
other's prompt. The two definitions sat in different layers, the project role in project JSON and the packaged
role in global Markdown, and neither layer shadowed or renamed the other: both stayed dispatchable by their own
IDs within one session. The probe names the role on each dispatch, so this records the host's resolution of a
name while a rival definition covers the same task, not a model choosing between two descriptions.
Its verifier throws when a dispatch reaches the rival role, reaches no exported role, carries both prompts,
shares one child session, runs on the root itself, or names only one role, and the covering test mutates a
correct record set each of those ways.

**Resumed under its own name while the rival stays installed.** The resume trial above runs with no packaged
rival present, so it does not show which role a *second* turn reaches once one covers the same task. The same
selection trial therefore resumes the project role between the two dispatches: the root dispatches
`synthetic-rival`, takes the child session ID from that dispatch's background result, and dispatches the same
name again with it before `aidrian-code-reviewer` is dispatched at all, so only one background result is in
scope and the ID it carries can only be the project role's own. On OpenCode 2.6.7 the host reopened that first
child, still under the root, and the resumed turn carried the exported project prompt and not the packaged one,
while the packaged role stayed installed and was dispatched successfully by its own name on the next turn.
The record of what reached the child comes from the host's prompt events for that session, in order, so a resume
that opened a fresh child or that the packaged role answered leaves its dispatch standing alone there and fails.
The resumed turn's prompt is read on its own, never together with the first turn's, so a resume arriving without
the role's prompt is not covered by what the dispatch already carried. Each run requires all of it: a resume that
reaches another session, reaches none, arrives before its dispatch, loses the role's prompt, gains the packaged
role's, or names the packaged role instead all fail, and the covering test mutates a correct record set each way.
A resume across a changed definition is next; an attended approval of a resumed role is below.

**A resume across a changed definition.** Those trials leave each role's definition as it was, so none of them shows
which definition a resume reaches once the role's own file changed between the dispatch and the resume. The hazard is
not a refusal but a silent swap: a session resuming a role by name receiving a different role than it dispatched, where
the name in its report still reads right. `node scripts/opencode-changed-definition-proof.mjs` runs that, with a
disposable home, a scripted loopback model and one project role in `.opencode/agents/`, rendered by
`renderDefinition` and `permissionsFor` so the file is the one `aidrian agents sync --opencode` itself writes. The two
definitions differ in their prompt body and in their tools: only the second asks for `edit`. The root dispatches the
role, the probe rewrites that file while the root sits between the two dispatches, and the root then resumes the child
its dispatch opened. The host re-reads a project definition from disk lazily and not on a fixed schedule, so the
rewrite alone would be a race: the resume is instead held in `execute.before` until the host's own `agent.list`
returns the second definition, and the trial fails by name if it never does, so what follows is not a cold cache.

On OpenCode 2.6.7 the dispatched turn carried the first prompt and was offered no `edit` tool. After the rewrite the
host's agent list still returned the first definition on an untouched read and moved to the second only after five
`agent.reload()` calls. The resume then reopened that same child, still under the root — and **the resumed turn carried
the second prompt and was offered the `edit` tool, which only the second definition grants**. So a resume does not pin
the definition its dispatch ran, and the host refuses nothing. What the root reads back is a `<background-result>`
naming the child session and the description the caller itself wrote, and neither the role nor either definition, so
the two runs are indistinguishable from the root's own transcript: a session cannot detect the swap after the fact, it
can only not cause it. Each run requires all of it: a dispatch that already carried the second definition or its tool,
a host that never held the first or never came to hold the second, a reloaded catalog without the new tool, a fresh
second child, a resume outside the root, a child that never received the resume or received it before its dispatch, a
resumed turn that kept the first definition or lost the new tool, and a result that named another session, the role or
a definition all fail, and the covering test mutates a correct record set each way.

No mechanism covers this. The conflict `aidrian agents sync --opencode`
[exits 1 on](#register-project-roles) is two layers claiming one ID, read from the checkout alone; the command looks at
no running session, and the ordinary case it is built for — rewriting its own generated definition because the source
changed — is exactly the write that changes what an already dispatched child's next turn runs. A hand edit or another
tool's write is the same. So the rule above, not to resume across a definition change, is the only thing between a
session and the swap, and a session that must resume a role whose definition may have moved dispatches it afresh
instead, which at least reports the definition it ran under a child of its own.

**An attended approval of the resumed role.** Those trials run with nobody attending, where
[a question is cancelled](#limits), so none of them shows a resumed role reaching a step that must ask and that
step being answered as the resumed role. On macOS, `node scripts/opencode-resume-approval-proof.mjs` runs that
step in a real terminal: a disposable home, a scripted loopback model, and `opencode --standalone` under a
pseudo-terminal whose keystrokes are the only answers given. The project role is the exporter's own
(`tools: [Read, Glob, Grep, AskUserQuestion]`), so its `question` rule is the exporter's `ask`, and the attended
approval is two steps. On OpenCode 2.6.7 the root dispatched `synthetic-approver`, resumed it with the child
session ID from that dispatch's background result, and the resumed turn called the host's own `question` tool.
Both steps surfaced in the **root's** session view, not the role's: the terminal showed `Permission required`,
`Call tool question` and `Allow once | Reject`, a keystroke granted it, the form then showed the question and
its options, and a keystroke moved off the option the form had selected and submitted the other one. The host's
tool events put both halves in the resumed child itself — the question was asked and answered with
`agent: synthetic-approver` and that child's session ID, under the root — and the resumed turn's next request
carried `User has answered your questions: "…"="ApprovedByHuman"`, the option the keystroke chose and not the
one the form offered first. Without that one keystroke the same run answers with the default and fails.
The form belongs to the asking session ([`question.ts`](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/tool/plugin/question.ts)
raises it on `context.sessionID`), and read in the 2.6.7 source on 2026-12-27, not driven here: the root's
session route lists its own forms and its descendants', while a child's own route lists only global ones, so a
descendant's question is answerable at the root and nowhere else.
Nothing in either dialog names the role or the session that asked: the form renders only its title, `Questions`,
and the host's own held-step notice in the terminal names the **root's** session ID for both the permission and
the question, never the child's. A step that must identify its asker has to say so in the question text.
Each run requires all of it: a fresh second child, a resume naming the packaged rival, a question asked in
another session or as another role, an answer delivered elsewhere, a cancelled or still-open question, a screen
without the grant or the question, the default accepted, or a held-step notice that names another session all
fail, and the covering test mutates a correct record set each way.
What stays unverified is who answered: the keystrokes are the probe's own, and
[any client with the server's password may reply to a form](#limits) while neither the result nor `form.replied`
records the answerer, so no probe and no installed run can attest that the Human, rather than the session,
answered. This adapter declares no `humanAnswer`, so every shared rule that needs the Human's own answer
refuses here, resumed role or not. Settling it needs a different host record: an answerer identity on the reply.

**A role requiring a real packaged skill.** That trial declares `skills: [aidrian:knowledge]`, with no fixture
of that name and the plugin installed from a Git snapshot, so `knowledge` is the packaged skill itself.
On 2.6.7 the root loaded it and received the real skill body, while the unattended project role requiring it
received the same `permission.rejected` as a role declaring none: a real requirement changes nothing a role
may load by itself. When the root's load returns no body, the verifier names the unreachable skill by its ID.
Attended approval, and whether a role with such a requirement behaves differently once approved, stay unverified.

### Convention scout on a fixed snapshot

Run `node scripts/opencode-convention-scout-proof.mjs` with OpenCode 2.x and a private
temporary directory. The disposable standalone project dispatches `convention-scout`
with an inline diff. The child loads a synthetic `knowledge` skill and reads two
read-only files. A third file and another skill must be refused. Only `read` and
`skill` appear: a `grep` pattern grant cannot confine the search directory.

The loopback model checks the two returned texts for a precedent, a counterexample
and an absent alternative. Results cover only those literal forms in the supplied
snapshot. The proof registers nothing outside the fixture and assumes no inherited
project rules. Keep existing denials when selecting approved inputs.

### Managed global setup

This is the ordinary route for installing any selection of the packaged roles; the
[manual export](#optional-agent-definitions) above stays the fallback for the configurations this setup declines,
including the coordinator, which that section writes from `aidrian-orchestrator` the way this setup does.
A checkout runs every verb, and so does the installed package, whose root the managed sync below resolves.
`--review-team`, the selection the
[README](../../README.md#opencode) gives and the one to prefer for product reviews, is the primary
`aidrian-coordinator` and the default product quorum subagents. Check each action, then repeat with `--apply`:

```sh
setup=plugins/aidrian/scripts/opencode-agent-setup.mjs   # from the installed package root: scripts/opencode-agent-setup.mjs
node "$setup" install --review-team
node "$setup" --apply install --review-team
node "$setup" sync --review-team
node "$setup" remove --review-team
```

On OpenCode 2.6.7, a `--review-team` install wrote six files, `aidrian-coordinator.md` with `mode: primary` and the
other five with `mode: subagent`, which is the one role that joins Build and Plan as a primary agent; a subagent is
reached by name and is not in that switcher. Whether a running host picks a new role up is not established here: the
trial below checks fresh discovery, not refresh in a running host, so restart the service and open a session after
it rather than expecting one already running to list a role the install has just written.

`sync` previews updates after a plugin upgrade. `remove` previews deletion. Add `--apply`
before either verb to proceed. Install adds missing files only; sync leaves missing files alone.
Each file in `$XDG_CONFIG_HOME/opencode/agents` (default `~/.config/opencode/agents`)
contains the packaged prompt, description, mode and deny rules. The coordinator uses the
orchestrator's instructions and restrictions. The separate `aidrian-orchestrator` subagent stays untouched.
Setup sets no model. `--review-team` uses this checkout's defaults, not project overrides or
a previous install record. For a custom selection, replace the flag with exact IDs, for example
`node "$setup" install aidrian-coordinator aidrian-explorer`. No other roles are added.
For coordinated launch, enable `orchestration: true` in the server plugin options as described
under [Coordinated sessions](#coordinated-sessions-and-personal-settings). Skip the project
JSON export for roles already installed globally.

A comment records the role and checksum; changing the file ends automatic
management. Removal checks that comment even for roles dropped from the catalog.

If Settings reports that `aidrian-coordinator` instructions differ, launch stops before
**Optional native specialists**. The effective prompt alone cannot distinguish an old
export from a local edit. From the installed `aidrian` package matching the running
server plugin, preview all installed managed roles, including custom selections:

```sh
cd "$(dirname "$(dirname "$(command -v aidrian)")")"   # in an OpenCode shell: the installed package root
node scripts/opencode-agent-setup.mjs sync --managed
```

The path is relative to the package root, so run it from there. Outside an OpenCode shell the root is
`$XDG_CACHE_HOME/opencode/npm/git-aidrian-*/*/node_modules/aidrian`; with more than one match, take the one
`opencode plugin list` names by its commit. On 2.6.7 every verb ran from that installed root, not only from a
checkout.

`--managed` works only with `sync`, without other selectors. It never installs missing
roles or removes retired ones. Only checksum-valid Markdown roles with identical packaged
front matter qualify for instruction updates. `preserve` means review manually, and its `reason`
says which review: `edited` for a file whose checksum no longer matches, which also carries the `path`
to review; `config` for an ID reserved in global `opencode.json`; `retired` for a role no longer in the
catalog; `metadata` for a role that differs in permissions, mode, model or other front matter;
and `installed` for a file `install` found already in place.

An edited managed role preserves **that role alone**: every other role still syncs, and the edited one
is reported with its path. A person running `sync --managed` is bringing their installed roles up to a new
package, usually because the host reported that one differs, so refusing every role would leave them all
stale over one file setup was never going to write.

A file setup cannot identify is different, and stops **every** role deliberately: any name in the agents
folder other than `aidrian-<role>.md` could declare a `name` of its own in Markdown and override another
role's ID, so no role's destination is trustworthy. The message says so and names every such file by its
full path. Move, delete or review them, or use [manual export](#optional-agent-definitions), whose own note says
which role it cannot write. `remove` reports an edited role as `preserve`
and leaves its bytes untouched; restoring or deleting that file stays the person's call.
Review the preview before deciding whether to repeat with `--apply` before `sync`.
Run the preview again to check for remaining changes. For a missing or hidden coordinator, check installation
and primary mode; for permission differences, inspect effective deny rules instead.

Use an existing global OpenCode directory. Setup leaves JSON settings untouched and skips
IDs already present as keys in global `opencode.json`, including disabled roles. Use manual
export for custom config paths, JSONC, legacy agent directories or unmanaged Markdown agents
whose names could override other IDs; that section says how the coordinator is written there.
Avoid concurrent edits; changes apply one file at a time.
After an interruption, `--apply` also cleans up complete temporary definitions for selected
roles when the operating system confirms the writer's process ID is unused. If another process
has reused that ID, cleanup waits for a later apply. Partial `.tmp` files stay outside OpenCode's Markdown discovery
because setup cannot verify their contents.
Check project overrides and effective permissions separately before dispatch.
On OpenCode 2.6.6, `node scripts/opencode-agent-setup-proof.mjs` verified the
[Markdown definitions](https://opencode.ai/docs/agents), effective deny rules, coordinator
dispatch, model inheritance and a project disable for the explorer. The command runs three
disposable standalone sessions against a scripted loopback provider. In each private home,
the public setup CLI previews without writing, installs both roles and reapplies without
changing their bytes. The proof edits only the disposable explorer, after the first two
sessions and before starting the third.
Removal must delete the coordinator and preserve the edited explorer and global JSON byte for byte.
In the third session, `ctx.agent.list()` must show the explorer with its edited system prompt
and no coordinator. This checks fresh discovery, not refresh in a running host.

### Project model defaults

For project-specific roles, run this command from the harness checkout with the target project's root:

```sh
node plugins/aidrian/scripts/opencode-project-agents.mjs /path/to/project aidrian-explorer
```

The command prints complete agent definitions with team defaults from `models.opencode.agents`.
It reads the team's working copy, including uncommitted changes. It does not read personal overrides
or write any settings. Review the output and copy only missing roles into the project's `agents`
object. Keep disabled entries and existing overrides. Avoid duplicating a role already configured
globally, since OpenCode can combine permission lists across layers.

Without a configured model the role inherits the parent model. Selected defaults must use
`provider/model` without effort or a variant. The exporter checks syntax only; confirm availability
with the intended provider. `node scripts/opencode-agent-opt-in-proof.mjs --project` verified the
exported default and explicit dispatch and resume overrides on a loopback provider on 2.6.6.

On macOS, repeat the OpenCode 2.6.6 and 2.6.7 functional check in six serial, disposable standalone sessions:

```sh
nice -n 19 /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote tcp "localhost:*") (remote unix-socket))' node scripts/opencode-role-permissions-proof.mjs
```

The loopback model saw these tools and verified their effects after a control read:
explorer (none), backend developer (edit, shell, delegation), harness mechanic (edit, shell),
architect (shell, delegation), code reviewer (shell), product manager (delegation).
Those six are one role a permission pattern, and the packaged catalog has no seventh pattern:
`test/opencode-role-permissions.test.mjs` derives the patterns from the catalog and fails when
one has no role in the proof's list, so a role in a new pattern cannot pass unprobed. A role added
inside a pattern already listed needs no new run.
The proof checks advertised actions on every specialist request, `printf` output and exit code,
and session and parent IDs. It verifies the marker path and contents on the specialist's initial
read and the nested general agent's read, including any edit. Tools denied by the packaged definitions were absent
from the advertised list, **not** explicitly refused at execution. The proof never requests missing
tools. It does not test optional guards, project overrides, other tools or shell confinement.

## Coordinated sessions and personal settings

With the optional cockpit installed, press **Ctrl+P → Aidrian: Settings → Cockpit**
or **Aidrian: Configure cockpit**. The terminal's own settings surface holds the terminal's settings alone and
takes no plugin entry, so every menu here is a command of the palette, searched for by the name `Aidrian`. Toggle individual sections, family usage, unused
provider labels and the [detailed context breakdown](#context-meter-and-provider-usage),
or enter a refresh interval (10–3600 seconds), sidebar PR count
(1–10) and ticket prefixes such as `ENG|OPS`. Save applies terminal preferences
immediately and across restarts. Cancel discards edits. Restore inherited settings
then Save returns to CLI options and defaults (60 seconds, three PRs).
Family usage sums loaded messages across the root and children up to each revert,
including the costs DeepSeek reports. Totals can be partial during sync.
Provider limits appear once per provider. Context always describes the current session.

For local orchestration on OpenCode 2.6.6, run from the harness checkout:

```sh
node plugins/aidrian/scripts/opencode-project-agents.mjs /path/to/project --profile aidrian-explorer aidrian-harness-mechanic
```

The project it is given needs a valid aidrian team configuration of its own; without one the command exits with
`Missing or invalid team project configuration` and prints nothing, however well formed its arguments are. For
`aidrian-coordinator` with no team defaults to carry, the [manual export](#optional-agent-definitions) writes the same
role from `aidrian-orchestrator` and asks for no project at all.
Choose specialists appropriate to the project. Review the printed JSON and add only
missing entries under `agents`, checking global and project settings for disables
and overrides first. The profile uses `models.opencode.agents.orchestrator` for
the separate primary `aidrian-coordinator`. Profile exports accept a separate
`effort` alongside `model`, for example `{"model":"provider/model","effort":"low"}`.
Keep the existing server plugin package and set `orchestration: true` in its
`options` alongside any session guards. Restart from the trusted project directory.

In **Aidrian: Settings → Models & agents**, inspect registered roles, choose
models and variants, or restore inheritance. Diagnostics shows the review engine
and conflicting roles. Personal terminal choices are keyed by launch directory.
Without a named profile, they override personal project choices, then installed native models, then
team defaults for roles without a model. Re-export to update installed defaults.
A project preference file that is present but unreadable or malformed refuses the inspection
("Cannot resolve project models") instead of falling back to the team or host default,
so no picker, profile, or dispatch can quietly ask for a model the files never named.
The project identity a project default is saved under refuses on the same files, so **Model profiles**
shows `Default: unknown` and declines the project scope rather than showing or writing a default for
settings that are not in force.
The picker shows separate sources for the model and effort. For example, an effort-only
personal project setting keeps an installed native model. A native model without a variant
uses its own default instead of a team variant. A terminal selection replaces both fields.
Restoring inheritance shows the underlying values before saving. A child without an assignment
previews the coordinator's current choice and inherits at dispatch.
Roles with changed instructions or missing restrictions are excluded from the
picker; native agents remain available according to OpenCode permissions.

**Start orchestrator session** checks advertised models and variants, then asks
for confirmation before opening a fresh root with the chosen primary model or
the current model. Only an explicit yes starts creation. The terminal must stay in
the same project and on Home or the same session through confirmation, creation
and readback. Both responses must identify the same root, with no parent, fork
or revert and a valid ID different from the starting session. Before navigating,
aidrian compares the stored provider, model ID and variant with the confirmed
choice. An omitted variant means `default`. These checks cannot prove
the root has no history. No prompt is sent. The session stores child choices for fresh
direct dispatches. Explicit models and resumed children keep native behavior.
Build and Plan remain available. Existing review requirements still apply.
To uninstall, remove only the added roles and orchestration option and restart.

### Named model profiles

Update the cockpit and server plugin together. Named profiles require protocol 5 on both
ends so reapplying a profile replaces native and later-installation consent and the server routes
a non-coordinator root's specialists from its recorded routing record. **Native inheritance**
remains available across versions.

The picker is also a command of its own, **Aidrian: Model profiles** in the command palette and
`/aidrian-profiles`, `/model-profiles` or `/profiles` from the prompt, so a session reaches it without the menu
above it; the menu answers to `/aidrian` for the same reason. The terminal's own settings surface lists no plugin
entry at all, so neither menu is reachable from it, and searching it for a profile finds nothing.

In **Aidrian: Settings → Model profiles**, or that command, preview assignments before using a profile
in the open session, in one new session, or as the project or personal
default for new orchestrator sessions. The terminal stores
these choices privately. Project selections take precedence across worktrees sharing
an Aidrian project ID. Existing terminal agent exceptions remain directory-specific.
When starting a session or explicitly applying a named profile, each role takes both model
and effort from the profile, including its fallback, ahead of team and personal project settings.
Explicit terminal choices for individual roles still win within the profile's providers.
A different installed native model or variant still requires a terminal override, even
when a personal project setting masks it. With **Native inheritance**
or no selection, project choices still apply before parent inheritance.
A default takes effect through **Start orchestrator session**. Opening OpenCode normally ignores it.
**Aidrian: Apply default profile** applies the saved default to the open root session in one action, without a
preview: the apply below on a root whose agent is `aidrian-coordinator`, the assignments-only apply after it on
any other primary, and on a root that records no agent whichever of the two its configured `default_agent` names.
It refuses when that session is working, when the route is not the open root of the terminal's
project, or when the project cannot be verified, and it writes nothing where it refuses.

Before starting or applying a profile, the confirmation lists any product quorum roles
missing from the inspected specialists, using the project's quorum settings or the defaults.
Other work can continue. A named profile allows new direct calls only to the specialists
confirmed for that session. An unlisted role does not inherit the orchestrator model.
The confirmation groups absent packaged specialists by the exact model and variant authorized
if installed later. These use the named profile and terminal pins, not project defaults.
Unavailable assignments, hidden roles and conflicting definitions are excluded. Nothing is installed
or granted permissions. After enabling a matching [agent definition](#optional-agent-definitions),
each new direct call checks the role again, including its instructions, restrictions and any native
model. Only the confirmed fixed model is allowed, even with adaptive effort or alternatives.
The check uses OpenCode's current agent list. Changes on disk can take time to appear.
Confirm that OpenCode lists a newly installed specialist before relying on it. Once the list
reflects removal, new direct calls to that specialist stop.
Older sessions and roles not covered by the confirmation
need a new preview and profile application while idle.

For a custom subagent, a missing role in the confirmed profile means the session cannot
authorize the call, not that the agent is uninstalled. Check OpenCode's agent list first.
For installed custom subagents, select individual names in **Optional native specialists**,
then **Review assignments**. None start selected. The confirmation groups names by fixed
profile fallback model and ordered permissions (resource patterns omitted). Native model
conflicts, hidden, disabled, duplicate, built-in and reserved names are excluded. OpenCode
reports effective definitions, not their origin: global roles can appear alongside project roles.
No role is imported or registered. Host permissions still apply.
Inspection omits the model reference for inherited roles and the variant for models that use
their default. Both can appear in the picker without an explicit effort setting.

Consent lasts for this session only, never a saved default, adaptive option or future installation.
Each fresh direct call and direct native correction checks the directory, original ID, fixed model and fingerprint of the entire
live definition, including instructions, permission order and request settings. Neither prompts
nor request headers enter the picker or profile metadata. After changes, apply the profile again
while idle and select the role again. With **Native inheritance**, verify availability in OpenCode.

On a confirmed coordinator root, a correction must resolve to the original direct child.
Supply its original agent ID and session ID. The bridge checks the
stored agent even when the call omits the agent, rejects conflicting names or native model
choices and never rewrites a correction or starts a replacement. Packaged children keep their
native model behavior. Consent checks the current live role, not files on disk or the child's
history. Do not resume across a definition change, even after confirming a new profile: the resumed turn runs the
definition on disk at that moment, and nothing in the result says which ([the trial](#export-project-roles)).

The usual location is the coordinator's directory, and creation keeps it there: on OpenCode 2.6.7 a child
created with an explicit linked directory starts in the coordinator's main checkout through the plugin and
the HTTP creation API alike. A child reaches a linked worktree only through a native session move while it
is idle, which the host allows into a directory inside a worktree the project has registered. Where the
blocking route runs, it refuses every session move as `move`, so a child reaches its worktree only in a
session whose guards leave the move tool alone.

That limit belongs to a child, not to the directory being named. The creation API takes a named
directory for a session with no parent and drops it for one with a parent, and `node
scripts/opencode-foreign-root-proof.mjs` records both against the installed host, with no model:
a disposable checkout the server serves, a linked Git worktree of it, the probe running in
neither, and every create naming its directory in the body while the request header names the
directory the caller itself works in. On OpenCode 2.6.7 a parentless root starts in the directory
it names even though neither the server nor the caller runs there, and reads back from that
directory when asked again by session ID with the caller's own directory in the header, again
with another, and in that directory's own `GET /api/session?directory=<absolute path>` list and
no other; a create naming the same worktree with a `parentID` starts in the parent's directory
instead, listed only there. So a parentless root reaches a directory nobody is running in,
a linked worktree included.
The harness uses that capability in one place only: the handoff's [background route](#the-background-route), whose
`startFolder` reads the folder the service records for the handing-off session and whose `startBackground` creates a
parentless root there, the folder the gate's project check and push preflight judged, after checking that it is a
folder on this machine. Nothing else in the plugin names a directory for a new session, and a parentless root is no
substitute for a linked child: it forfeits the parent relationship the correction above requires, which is what
supplies the original child to resolve to, so a child still reaches its worktree only by the move. The create route
also performs none of the registration validation the session move performs, so a directory it accepts has been
checked for nothing at all; the background route's own checks are the only ones it gets.
A named directory is not checked. The host keeps a `Session.FolderNotFoundError`, but a
parentless create naming a path that does not exist is accepted on 2.6.7: the session is filed
under that path, reads back from it, is listed under it, and the path still does not exist
afterwards. The probe reads that for a missing path inside a checkout, a real directory in no
repository, and a path whose own parent is missing too; the host refused none of them and created
nothing. Anything that names a directory therefore verifies it first.
The probe fails, naming the answer that moved, when a host stops honouring a named directory,
starts honouring one on a child, begins creating the path it is given, files a session under no
directory, answers differently depending on which directory asks, or refuses any of these creates.
The linked checkout check applies only to a packaged author already at the root of such a registered
linked Git worktree when the coordinator remains at the main checkout.
Use the original role and child session ID together and omit any model override. The plugin
checks the same local project, reciprocal Git registration, attached branches, matching named
profile assignment and current model, and identical live role definitions including ordered
permission rules at both locations. It rechecks both sessions and registration before returning.
Forks, reverts, archived sessions, session permission overrides, native specialists and remote
workspaces cannot use this exception. Missing evidence stops the correction.
The registration check supports canonical paths and ordinary non-bare Git layouts.
It declines configuration includes, worktree-specific configuration and relocated Git directories.

The check never moves a session, starts a replacement or grants permissions. Native permissions
still apply. Before continuing, the owner must verify the intended checkout, branch, reviewed
files and outstanding authorization. Git registration alone cannot establish approval to publish.
`node scripts/opencode-linked-child-proof.mjs` records what the host does, in a disposable project on the
installed host, for a child created straight over the API and for one the coordinator dispatches the ordinary
way. On OpenCode 2.6.7 both children ran in the main checkout and carried the coordinator's frozen profile,
which this check requires of the relocated child; a session move relocated each to the linked worktree; the
parent's correction resolved that same session, which the probe checks by session ID and not by directory;
the check accepted it after both registration checks passed; and the child's follow-up turn ran in the linked
checkout and read its marker rather than the main one. A third scenario corrects the relocated child with a
model override, which this check never allows: the host refused the correction and the child took no further
turn, so a refusal stops the work rather than only being recorded. That silence is read from the host, not from
a clock: the probe waits for the root session, the child and the root again through
`POST /api/experimental/session/{id}/wait`, which returns once that session's agent has stopped running, and
reports no answer at all when a wait does not reach idle. The probe fails, naming the behavior that
moved, when a host changes any of those answers, and reads neither a correction that returned without
validating nor a refusal the child outlived as an acceptance.

Forks cannot use inherited native
approvals or select new ones under named profiles. Start a new orchestrator session instead.

If a fresh coordinator call identifies a session and an eligible custom specialist but the
session lookup fails or finds nothing, the bridge refuses the call: it cannot establish whether
the session requires consent. This check does not block unreadable events, Build, known nested
sessions, resumes, built-ins, packaged roles or confirmed unprofiled native inheritance.

A root whose agent is not `aidrian-coordinator` confirms no restriction, so nothing there authorizes or refuses
a dispatch. Such a root can carry a routing record, `aidrianRouting`, instead: for a fresh direct call whose
calling agent is not the coordinator either, the bridge sets the model that record names for the target.
The record only ever replaces one model reference with another. It is read for a packaged catalog specialist
alone, so `aidrian-coordinator`, an ID outside the `aidrian-` shape and an `aidrian-`-shaped ID the packaged
catalog does not hold are each left as the call made them, and a hand-edited record cannot route one. A call
that already names a model, a correction, a call from inside a child session and a target the record does not
list are left alone as well. Nothing here refuses: no missing role, model difference or malformed record stops
the call. The two halves never cross. A coordinator caller on such a root does not read its routing record, and
a coordinator root reads the confirmed choices above and never a routing record beside them, so routing follows
the pair of agents and not one half of it. The assignments-only apply that **Aidrian: Apply default profile** runs
below is what writes that record; the bridge reads one a session already carries.

`node scripts/opencode-profile-proof.mjs --native` uses a disposable standalone project and
loopback provider. On OpenCode 2.6.6 it inspects a synthetic custom specialist through the live
agent list, scripts consent with the production helper, and checks the dispatch hook, child
model and same-child resume. Missing consent, a corrupted fingerprint and a live instruction
reload before dispatch produce no child request. After a reload before correction, neither
a named nor an ID-only correction reaches the child. In a separate unchanged-role probe,
an ID-only call reached the hook but did not produce another child request on 2.6.6.
This does not test the interactive picker.

`node scripts/opencode-profile-proof.mjs` checks deferred dispatch in an isolated standalone
session with a loopback provider. The fixture supplies scripted session metadata with the explorer
only in the future assignments. The explorer is already visible to OpenCode. The hook checks the
live agent list against the packaged catalog, and the same child uses `localprobe/alternate`
on its first turn and on resume. A separate scenario in the same run opens an ordinary root instead:
`default_agent` is `build`, the fixture supplies only a routing record, and nothing switches the session's
agent, so the hook reads the host's own caller, `build`, and a stored agent OpenCode leaves unset. On
OpenCode 2.6.7 the child request carried the record's `localprobe/alternate` while the root kept
`localprobe/probe`; without the routing branch the same scenario sent the root's model to the child.
This does not test the confirmation UI or installing a role mid-session.
When OpenCode exits early or reaches the 45-second limit, the script names the scenario and where the run stood:
startup before any model request, a request with no answer, or work or shutdown after the last answer, with the times.

**Apply to this session** appears when an open root session belongs to the terminal's project.
After a confirmation that lists the assignments, it switches that session to `aidrian-coordinator`
and the profile's orchestrator model, and replaces the stored specialist choices. The session must be idle.
Specialists already started keep their model; other sessions and both defaults stay unchanged.
A new model starts without a prompt cache, and a new provider receives the conversation so far.
A model or agent picked in the prompt but not yet sent wins over the session's own. aidrian compares
the prompt's model afterwards and warns when it differs. It cannot read the prompt's agent, so it
asks the operator to check that each time. Applying the same profile again repeats the same
assignments; the confirmation then names only what still changes. Applying **Native inheritance**
clears the profile. Each role returns to the native, team, personal project or terminal assignment
the profile replaced, not to an empty profile. The
session's model stays unless a native, team, personal project or terminal assignment sets one, and
the agent becomes or stays `aidrian-coordinator`.

On a root whose agent is **not** `aidrian-coordinator` and which records one at all, **Aidrian: Apply default profile**
runs an assignments-only apply instead. Such a root confirmed no restriction, so the apply records the routing half alone: `aidrianRouting`,
holding the profile's name and one model per specialist the profile lists. It calls neither `switchAgent` nor
`switchModel`, so the session keeps its own agent and model, and it writes no authorization — `coordinatorProfile`,
`aidrianModels`, `aidrianNativeModels`, `aidrianFutureModels`, `aidrianEfforts`, `modelAlternatives` and
`coordinatorProfileApplied` stay exactly as it found them, and the optional native picker never opens. It is offered
on every primary that is not the coordinator, a custom one included, because that is the test the dispatch itself
makes. Switching such a root to `aidrian-coordinator` afterwards therefore carries no restriction it never
confirmed: the record is inert there, and a correction to a child it already started still resumes.
Its confirmation lists one line per routed specialist with no Orchestrator row, says that those specialists take
these models and that no dispatch is restricted, and names the distinct providers their context is sent to and that
charges may follow. It names no agent change and no prompt cache, because neither happens.
Afterwards the apply proves it left every other key as it found it, and reports a failure rather than success
when a key went missing, when the read just before the write came back without one the confirmation was computed
from, or when the root became the coordinator while it ran. That failure names neither an agent nor a model, since
this path switches neither, and says instead what became of the record: that nothing was sent and the session is
exactly as it was, that the write went out and did not answer, that the models may be only partly recorded, or, where
the root became the coordinator, that the record was written but routes nothing there, naming switching the primary
back and applying the profile on `aidrian-coordinator` as the two ways on. A profile whose name the
session cannot record is refused before the confirmation: the name and the models are written together or not at all.

A root that records **no** agent, which is what a session started from the configured `default_agent` does, as the
routed proof above records, takes whichever apply that default names. The pair the dispatch hook tests is the reason it
matters: under `"default_agent": "aidrian-coordinator"` the calling agent is the coordinator while the recorded one is
unset, the pair matches neither half, and a routing record written there would route no dispatch at all; under any
other default the same root routes from that record. No cockpit API reads the prompt's agent, but a session that
records none is by definition running the configured default, and the terminal's own data store exposes that: the
command refreshes the project's configuration documents there and resolves the value the way the host does, as the last
document that defines it (`findLast(d => d.type === 'document' && d.info.default_agent !== undefined)`), so a later
document wins over an earlier one. Where that default is `aidrian-coordinator`, which the settings below recommend,
the command runs the coordinator apply. The switch it makes is what brings the saved default to such a root at all:
before it the pair matches neither half, so no profile governs the root and nothing restricts it, and after it the
restriction is live. That is the largest change this surface makes, and the confirmation names it before anything is
written, as `Agent: default → aidrian-coordinator` with the restriction and provider lines under it. Where the default
is any other primary, the command runs the assignments-only apply above, which switches nothing and routes from the
record. Where the resolved default settles neither, the command writes nothing, switches nothing, and names the read
that left it unsettled: the terminal exposes no project configuration, the configuration came back in a shape aidrian
cannot read or could not be refreshed, no configuration document sets `default_agent` at all, so the host selects a
primary of its own that nothing read there names, or the configured default names an agent the project's agent list
does not offer. A root that records a blank agent rather than the name of one is unsettled the same way, since it
names no primary to route from and is not the absence that names the configured default either. Every one of those
refusals names selecting the agent in the session as the way on. The picker's **Apply to this session** also works on
such a root: it is the coordinator path, which switches the agent itself and so records the half it writes.
On a root that records a non-coordinator agent, the same command with **Native inheritance** as the saved default
removes the routing record and
nothing else, again switching neither the agent nor the model. Its confirmation says that no specialist model stays
recorded, that the specialists the session spawns go back to native inheritance, and that no dispatch was or becomes
restricted; with nothing listed it names no models, no providers and no list. That is the way out of recorded routing that does not
make the primary `aidrian-coordinator`, which the picker's own **Native inheritance** does: that scope applies
through the orchestrator path above whatever the root's agent was.
Where the saved default is **Native inheritance** and the session records no specialist models, the command says so
and writes nothing. A coordinator apply rewrites the whole profile key set, so it removes a stale routing record
with it.
On success the terminal reports that the profile, or native inheritance, was applied to this session
and names the agent to check in the prompt. Where the prompt still shows another model, it says so
instead and names the agent and model to select before sending.
The preview lists one role per line without the `aidrian-` prefix, or two lines when a model name is
too long for the dialog. It names a source only for assignments that the chosen profile did not set.
Confirmations use the same table, except adaptive effort and model alternatives, which show exact identifiers.
The picker's title shows the saved default and, separately, the open session's profile.
Home omits the session label. A child shows its root's profile but cannot apply changes.
`no named profile` differs from a profile named `none`.

Under **Actions**, choose **Manage profiles** to create a personal profile or duplicate a template.
To try a change, choose **Duplicate openai**, name the copy, adjust the roles
and choose **Save profile**. aidrian then asks where to use the copy: choose **Start one session**
and review the assignments, which leaves both defaults intact, or **Not now** to only keep it.
Under **Models**, **Fallback model** supplies the model and effort for responsibilities
without an explicit assignment. **Orchestrator** sets the model for the primary
agent (`aidrian-coordinator`). Rename, save and cancel appear under **Actions**.
With that agent installed, `"default_agent": "aidrian-coordinator"` in OpenCode
settings selects it on ordinary startup. Native startup uses OpenCode's model
selection. Choose **Start orchestrator session** to apply the Aidrian profile
and confirm specialist assignments for a new session.
Selecting inheritance removes an exception. Save checks the current model catalogue;
Cancel discards the draft. Saving alone does not select a new profile. Editing an active
one affects future launches. Renaming updates project and personal selections.
If a profile changes, disappears or gets renamed during preview, reopen the picker
and review the assignments again before setting a default.
Only an explicit confirmation of the assignments continues. Dismissing any step of a selection,
including the scope and the native specialist picker, leaves both defaults and the open session
exactly as they were and writes nothing.
**Clear project default** returns that project to the personal default, shown beside the action,
and to native inheritance only when there is none.
Saving or clearing a project default requires the same verified project throughout.
If the terminal or selected session leaves the launch directory, return there and
reopen Model profiles. The home screen needs no open session.
Deleting a profile clears a matching personal default and a matching project selection, so each
returns to the layer the profile replaced, as clearing a default does: a project selection to the
personal default, and to native inheritance only when there is none. Its confirmation names where
those projects land, and only an explicit confirmation deletes. Existing sessions keep their
original assignments.

With the cockpit loaded, the status row under the prompt shows the profile that governs the root
session, in that session and its children. `profile <name>` is a root on `aidrian-coordinator`
carrying the restriction a profile applied. `profile <name> · subagents` is a root on another primary
carrying a routing record: there the profile sets the model of the packaged catalog specialists that
record lists, on a fresh direct call that names no model of its own, rather than the session's own
model, and it refuses no dispatch at all. The routing record's own paragraph above says exactly what
it reaches. The label names the profile last applied, so it stays after a manual model switch
or a later profile edit. `no named profile` means no profile governs that root: it carries neither
half, or it carries only the half its own agent does not read, which routes and refuses nothing there
— a restriction left behind on a root switched away from `aidrian-coordinator`, or a routing record on
a root switched to it. A dormant half is kept, never discarded by an agent switch: each applies again
as soon as the root's agent reads it again, the restriction with the assignments and the session consent it was
confirmed with once the agent is `aidrian-coordinator` again, and the record as soon as the root is
another primary again. An apply discards one, though: a coordinator apply rewrites the whole profile key
set and removes a stale routing record with it, so switching to `aidrian-coordinator`, applying there and
switching back does not restore the routing that was dormant.
A record outlives a protocol rollback too. One written against a protocol 5 server stays in the metadata
after that server returns to 4, where the bridge routes nothing while this row still reads the routed
state. Clearing it needs no matching protocol; applying a named profile again does.
`profile (unavailable)` means the cockpit cannot read the root, cannot read
the name of the profile that governs it, or does not resolve which half governs it. The last is a root that records
no agent, as one started from the configured `default_agent` does: which half the dispatch hook reads there depends on
the calling agent it pairs with that unset value, and no cockpit API reads the prompt's agent, so a name under either
key says nothing by itself about what governs this root, and the row reports `(unavailable)` rather than one half of a
profile. The configured default does settle it, and **Aidrian: Apply default profile** resolves it from the terminal's
own data store, as its paragraph above describes; the row runs no such read, so `(unavailable)` there says the row did
not resolve the root, not that the root cannot be resolved. Where such a root carries neither name, every reading of it
agrees, and the row reads `no named profile`.
The profile menu's own `· This session:` line reads the same
two halves and adds the same note, so the menu that offers the apply never names a profile the row
above it denies. The row sheds its tail first, and the tail is ` · subagents`, so a narrow terminal
can cut the note and leave a routed root reading exactly like a restricted one; read that menu line
instead wherever the row is cut. The picker also marks unavailable sessions.
OpenCode hides the row with the other prompt details and in shell mode, so a missing label alone does
not prove that a session has no profile. The saved default never sets it.
Turn it off with **Session model profile** in **Aidrian: Settings → Cockpit**. OpenCode has no
plugin slot in the row that shows the agent and model.

`openai` uses GPT-6.3 Astra, with low effort for coordination, exploration, testing
and documentation, high for architecture and review, medium elsewhere. `openai-low`
uses low effort throughout. `openai-deepseek` assigns implementation to DeepSeek
Flash at high effort and exploration, testing and documentation to Flash at low effort.
This sends those specialists' context to DeepSeek and may incur charges.

Profile launch checks advertised variants, providers and native conflicts. Fresh direct
coordinator calls must match the confirmed role and model when session metadata is
available. Resumes, nested calls, separate review engines, other plugins and unreadable
session metadata remain outside this check. Profiles are routing preferences, not
provider isolation. Use native provider controls for mandatory restrictions.

**Choose model alternatives for one session** allows one additional model and
variant per unpinned specialist. For both adaptive options, roles with native, team,
personal project or terminal assignments (even effort alone) stay fixed at the confirmed
choice, even when the profile supplied it. Only providers already in the selected profile
are offered. Check the exact alternatives before confirming: choosing another
provider can send project context there and incur charges. The coordinator can
request the alternative on fresh direct calls for complex work. Omitting the
model keeps the original choice. There is no automatic retry or failover.
This option and adaptive effort are separate launch modes.

**Start one session with adaptive effort** appears after previewing a named profile.
The confirmation authorizes the listed `provider/model#variant` choices per specialist
for that session only. Higher effort may cost more. The server plugin must advertise
`adaptiveEffort`. Only unpinned roles with a profile default among `low`, `medium`, `high`
and at least two of those variants advertised can vary. Omitting the model keeps the profile default.
The choices apply to fresh direct dispatches. Native variant transport was checked
with a loopback provider on OpenCode 2.6.6; autonomous selection remains unverified.

### Compare profile outcomes

From a checkout, run `node scripts/opencode-profile-outcomes.mjs < snapshots.json`.
The command reads only the supplied JSON array. Each entry has `session` (OpenCode V2
`Session.Info`) and optionally `messages` (that session's messages in ascending order).
For a local integration, call `profileOutcomes(records)` from
`plugins/aidrian-opencode-mod/profile-outcomes.mjs` with explicitly selected session
records and their `session.message.list(id)` arrays. Include direct children separately.
Keep snapshots private. Message `id`, `type` and `model` suffice; omit content.

[OpenCode 2.6.6 copies settled assistant replies and metadata into a fork](https://github.com/anomalyco/opencode/blob/v2.6.6/packages/core/src/session/projector.ts#L187-L259)
but resets the parent and usage counters. An inherited profile does not count as a new run:
profile outcomes exclude roots with a non-null `session.fork`. The handoff estimate also excludes
the whole fork, including genuine post-fork usage, rather than counting copied replies again.
Sessions with a profile applied after launch (`coordinatorProfileApplied`) are excluded too: their
counters include usage from before the switch. A root routing its specialists from a routing record
(`aidrianRouting`) is counted under no profile at all: these outcomes group by the `coordinatorProfile`
of a root on `aidrian-coordinator`, which such a root carries on neither count, so the charges its
specialists incur at that profile's providers are attributed to none. `routedRoots` counts the roots
left out for carrying that record, their direct children with them, so the groups never read as the
whole snapshot. The two exclusions above are decided first, so neither a fork nor a root with a
profile applied after launch reaches that count.

The report is `{ profiles, routedRoots }`. In `profiles`, each named coordinator profile
lists root outcome counts and individual runs with their direct children. `requested` is
the root's current session selection or the child's profile assignment. An installed
assignment takes precedence over a future assignment for the same role. Neither
establishes the original request after a switch.
`observed` counts supplied assistant messages by provider, model and variant before
the revert boundary. `unidentified` counts missing model identities. A missing
message list or revert boundary gives `unidentified: null`; an empty observation
list supplies no model evidence. Omitted effort in a child assignment means
`default`. A missing observed variant stays `null`. `comparison`
checks exact provider, model and variant IDs against the selection. `match` means
the selection itself. Only direct children with installed assignments can match listed options.
Future-only assignments stay fixed even if the snapshot lists extra options.
`listed-variant` matches that role's
`aidrianEfforts` on the assigned model; `listed-alternative` matches its
`modelAlternatives` entry including the variant. A bare alternative requires
an observed `default` variant; missing variant evidence stays `unknown-variant`.
`different-model` and `different-variant` flag differences without a matching
recorded option. These labels describe the snapshot only. A resumed child can
change models independently, so a match establishes no dispatch intent.

Cost and tokens come from each session's own reported counters (input, output,
reasoning, cache reads and writes), independently of message coverage. Missing
counters stay `null`. A reported cost of zero stays zero and carries `costPartial: true`,
because on this host it is an unpriced model or a free run and the counters cannot tell which
([What measures a session on OpenCode](#what-measures-a-session-on-opencode)).
Only explicit session outcomes count; a stopped reply alone
leaves the outcome unknown. Samples may be incomplete, profile definitions may
change, and the figures establish neither savings nor work quality. Checked with
OpenCode V2 fixtures only.

## Install

The plugin installs as a package from this repository, by a Git specifier whose `::path:` selector names the plugin
folder. The package is the folder's tracked files, so `scripts/`, `lib/`, `bin/`, and `hooks/hooks.json` arrive with
the bridge; on 2.4.0 the install left out the folder's `.gitignore` files, which nothing on OpenCode reads.
There is no npm package: `plugins/aidrian/package.json` is private, so never install by the bare name `aidrian`,
which names whatever a registry holds under it. It needs OpenCode 2.0 or later; 1.x is not supported.

`<owner>/aidrian` is this repository on GitHub: the [README](../../README.md#opencode) gives the command with its
owner. Following main, as the other two hosts do; `plugin add` writes the global configuration:

```sh
opencode plugin add 'github:<owner>/aidrian#main::path:plugins/aidrian'
```

On OpenCode 2.4.0, `plugin add` wrote the specifier as it was given, a string in `plugins` of `opencode.json` in the
global config folder: `{ "plugins": ["github:<owner>/aidrian#<ref>::path:plugins/aidrian"] }`. It installed the
package under OpenCode's cache folder, pinned in a lock file to the commit the ref named, with `bin/` executable.

Pinned to a release, with that release's tag in place of `main`. **Remove the entry it replaces first**: `plugin add`
appends an entry, so adding a second ref leaves both in `plugins`, and two entries of this package carry the same
plugin ID.

```sh
opencode plugin remove 'github:<owner>/aidrian#main::path:plugins/aidrian'
opencode plugin add 'github:<owner>/aidrian#vX.Y.Z::path:plugins/aidrian'
opencode service restart
```

Without the removal, OpenCode 2.6.7 loaded both and refused to check either: `plugin check` printed the second as
`(check failed)` and `plugin update` printed `Failed to check Server plugin "aidrian": Duplicate plugin ID: aidrian`
followed by `No plugin updates available`, so the update path stays closed until one entry goes. Removing the extra
entry and restarting the service restored `aidrian <commit> (current)`. Checked on macOS 26.7.5 and on Linux
(see [Install trial outside a checkout](#install-trial-outside-a-checkout)).

A release tag installs only from the first release whose `plugins/aidrian/` holds `package.json`: on 2.4.0, the tag
`v0.85.4`, older than that file, failed with `Could not read package.json` and left the configuration unchanged.

For a team, in the project's `opencode.jsonc`, so every session in that project loads it, the same entry `plugin add`
writes:

```jsonc
{ "plugins": ["github:<owner>/aidrian#main::path:plugins/aidrian"] }
```

**Remove the global entry first** where one is configured, or the project entry joins it as a second entry of one
plugin ID, the same failure the pin above leaves:

```sh
opencode plugin remove 'github:<owner>/aidrian#main::path:plugins/aidrian'
```

The two entries need not share a file. With the global configuration following `#main` and the project pinned to a
tag, OpenCode 2.6.7 installed both copies in the cache, and `plugin list` printed two `aidrian` rows; `plugin check`
printed the second as `(check failed)` and `plugin update` printed `Failed to check Server plugin "aidrian":
Duplicate plugin ID: aidrian`. A session in that project loaded one of them without a word: the trace held one
`setup` with five routes, all three hooks exited 0, and the shell's `aidrian` resolved to the global `#main` copy, so
the project's tag pinned nothing. Checked on Linux and on macOS 26.7.5, where every reading, the failure and the
copy the session loaded were the same; on macOS the three readings printed nothing at all until the session ran (see
[Install trial outside a checkout](#install-trial-outside-a-checkout)).

From a checkout, to try a branch: an absolute path to the plugin folder, which must be a directory.

```jsonc
{ "plugins": ["/absolute/path/to/aidrian-harness/plugins/aidrian"] }
```

To turn it off for one project while the global configuration names it, add `"-aidrian"` to that project's `plugins`.
That turns the whole bridge off in that project, not only its hooks: on 2.6.7 no hook ran, the trace file stayed
absent, and the installed `bin/` left the shell's `PATH`, so `aidrian` in that project's shell tool reported
`command not found`.

### Remove the plugin

`plugin remove` takes the configured specifier, exactly as `plugins` holds it, and edits only that array:

```sh
opencode plugin remove 'github:<owner>/aidrian#main::path:plugins/aidrian'
opencode service restart
```

Restart the service, or the removal stays invisible: on 2.6.7 `plugin remove` emptied `plugins` and `plugin list`
still printed the removed entry until `opencode service restart`, after which it printed `No plugins found` and a
session ran no hook. The same restart applies to `plugin add` and to a changed ref: the running service keeps the
plugins it loaded. A command that loads plugins, such as `opencode models`, must also run before `plugin list`,
`plugin check` and `plugin update` see a freshly added entry; against a service with no plugins loaded, `plugin list`
prints `No plugins found` even with the entry in the configuration.

A changed ref is read stale, and the stale read looks current. After `plugin remove` of one tag and `plugin add` of
another, 2.6.7 printed the **previous** entry and its commit — the old ref in the `SOURCE` column — from
`plugin list`, exit 0 and no warning, while `plugin check` called that commit `(current)`. Run a plugin-loading
command after the change and read it again; that alone refreshed both, with no service restart:

```sh
opencode models
opencode plugin list
```

A changed ref can also read as nothing at all: in one swap of the same home, `plugin list` printed `No plugins
found`, `plugin check` `No package plugins found` and `plugin update` `No plugin updates available` while the
configuration named a valid pinned entry whose copy was in the cache. Neither reading is the configuration; only a
reading taken after a plugin-loading command is. Both shapes appeared on macOS 26.7.5 as well as on Linux, and on
macOS the empty shape survived `opencode models`.

A session is not stale the same way, and starting one is itself a plugin-loading command. On Linux a `--standalone`
run after the swap loaded the newly pinned copy, with all three hooks exiting 0. On macOS 26.7.5 a **managed-service**
session did the same while `plugin list` was still printing `No plugins found`: its trace held a fresh `setup` with
five routes and all three hooks at 0, its shell's `aidrian` resolved inside the newly pinned copy, and after it
`plugin list` and `plugin check` read the new entry as `(current)` with no `opencode models` and no restart.

**A session that is already open keeps the copy it loaded.** On macOS 26.7.5, with the pin swapped while one
managed-service session sat in a tool call, that session's shell kept the previous copy's `bin/` on its `PATH` and its
post-call and stop hooks still ran from that copy 40 seconds after the swap, while a second session started in the same
project folder during it loaded the new copy. A second session with the configuration unchanged reuses the loaded copy
instead, and writes no new `setup` line. So an upgrade reaches the sessions that start after it, and only those; no
service restart is needed, and no session outlives the copy it started with. Checked on Linux and macOS 26.7.5 (see
[Install trial outside a checkout](#install-trial-outside-a-checkout)).

`plugin remove` keeps the rest of the configuration byte for byte, including unrelated keys such as `theme`, and
reclaims no disk: OpenCode's cache keeps every installed copy, about 10 MB each, under `$XDG_CACHE_HOME/opencode/npm`
(`~/.cache/opencode/npm`). Delete those folders by hand to reclaim the space. Managed global roles are separate;
remove them with `opencode-agent-setup.mjs` ([Managed global setup](#managed-global-setup)) before the plugin goes,
since that script lives in the package.

### Install trial outside a checkout

Following this section and the [README](../../README.md#opencode) from a disposable home outside any checkout of
this repository, against the public GitHub repository, on macOS 26.7.5 with `/opt/homebrew/bin/opencode` 2.6.7 and
Node 24.21.0, and on Linux aarch64 (Debian bookworm container, OpenCode 2.6.7 from `opencode.ai/install`, Node
22.24.0). Each home set its own `HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME` and `XDG_DATA_HOME`; one home a host
had its path hold a space. Both hosts behaved alike on every step they both ran; each bullet below names its hosts,
and each home went afterwards.

- **Fresh install.** `plugin add` with the README's `#main` specifier exited 0, wrote the specifier verbatim into
  `plugins` of the global `opencode.json`, and installed the package under
  `$XDG_CACHE_HOME/opencode/npm/git-aidrian-<hash>/<timestamp>/node_modules/aidrian`, with `bin/aidrian` and
  `bin/aidrian-knowledge` executable. The staging `package-lock.json` beside it pinned
  `git+ssh://git@github.com/<owner>/aidrian.git#<commit>::path:plugins/aidrian` at the version `main` held. No
  credentials were needed for the public repository.
- **Pinned release.** A tag specifier on its own installed that release's version. Added on top of the `#main`
  entry it produced the duplicate-ID failure above.
- **Upgrade.** With one entry, `plugin check` reported `aidrian <commit> (current)` and `plugin update` reported
  `No plugin updates available`. The branch and tag upgrade behaviour of a *changed* commit is covered by
  [Update](#update), not repeated here.
- **Disable, sync and removal.** As the sections above and
  [Managed global setup](#managed-global-setup) describe, including the preservation checks.
- **Bridge, hooks and executable.** With a loopback provider, the trace recorded `setup` with five routes and
  `hook-session-start.mjs`, `hook-bash-post.mjs` and `hook-stop.mjs` each exiting 0. In that session
  `command -v aidrian` resolved to the installed package's `bin/aidrian`, and
  `aidrian handoff route --route clear` printed `route: none`.
- **Missing prerequisite.** On both hosts, with no `node` on the service's `PATH`, the trace recorded
  `{"step":"off","status":"node"}` then `setup` with status 2, no hook ran, and the shell's `aidrian` failed with
  `exec: node: not found`. Putting Node 22 back restored all three hooks. On Linux that shell call ended with
  `Exit code: 127`, and the message named the installed `bin/aidrian` and its line 12, since `/bin/sh` is dash there.
- **A home whose path holds a space.** On both hosts. On Linux, `HOME=/probe/home with a space`: `plugin add` exited
  0 and named the spaced path, the package installed under `$HOME/.cache/opencode/npm/...`, a session's trace recorded
  `setup` with five routes and all three hooks exiting 0, the shell's `aidrian` resolved inside the spaced path, and
  `aidrian handoff route --route clear` printed `route: none`. With the home's own managed port set, `plugin list`
  and `plugin check` also read that install as `(current)`.
- **Alternate XDG paths.** On both hosts. With `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_DATA_HOME` and
  `XDG_STATE_HOME` each outside `HOME`, both honoured all four: the configuration went to `$XDG_CONFIG_HOME/opencode/opencode.json`, the
  package to `$XDG_CACHE_HOME/opencode/npm/...`, the log and repositories to `$XDG_DATA_HOME/opencode`, the service
  locks to `$XDG_STATE_HOME/opencode/locks`, and a session's three hooks exited 0 with the shell's `aidrian` under
  the alternate cache. Two paths ignore XDG: with `XDG_STATE_HOME` unset the locks fall back to
  `$HOME/.local/state/opencode`, and the install always writes npm's own cache to `$HOME/.npm/_cacache`, so `HOME`
  must be set and writable whatever the XDG variables say.
- **Mismatched versions.** Two entries of this package disagreeing, in one file or across the global and project
  configurations, and a changed ref read before a plugin-loading command: both above
  ([Install](#install), [Remove the plugin](#remove-the-plugin)), checked on Linux and on macOS 26.7.5, which
  agreed on every reading, on the failure, and on the copy the session loaded.
- **A loaded service after an upgrade.** On macOS 26.7.5 (Apple silicon, Node 24.21.0), in a disposable home with its
  own managed port and `AIDRIAN_OPENCODE_TRACE` in the service's own configuration. The managed service, not a
  `--standalone` command, served every session here: its sessions wrote the trace, each project folder's first session
  wrote one `setup` with five routes, and a later session in that folder reused the loaded copy and wrote none. After
  a pin swap with the service left running, the next session loaded the newly pinned copy, and the session that was
  already in a tool call kept the previous one to the end ([Remove the plugin](#remove-the-plugin)). A session served
  by that service also refreshed `plugin list` and `plugin check`, which a plugin-loading command otherwise does.
- **Two homes on one machine.** The documented managed-port collision also happens on Linux, with its own wording
  ([Troubleshooting](#troubleshooting)).
- **Setting a service variable.** On both hosts, and they differ: setting one while the service runs is refused on
  Linux and silently stops the service on macOS ([Running aidrian](#running-aidrian)). With the variable set and the
  service started again, the service's own `setup` line reached the trace file on both.

What this trial does not establish: the loaded-service and managed-service results above ran on macOS only, with the
Linux host left on the `--standalone` readings; a managed-service run takes
`AIDRIAN_OPENCODE_TRACE` from the service's own configuration, set with the service stopped, and one with the variable
only in the command's environment left no trace at all; and no case here held two copies open in one session, since
each project folder's service loads one.

It establishes nothing about the [optional terminal cockpit](#optional-terminal-cockpit), and no run of it could: the
published entry for that component installs it by absolute path into a trusted, stable checkout, so verifying it from
outside one is a contradiction rather than a run left undone. Its own trial runs inside a checkout, which is a different
claim from every reading above.

Without a checkout, verify an install with these three, which need nothing from this repository:

```sh
opencode plugin list                       # the entry and its commit, after a plugin-loading command
command -v aidrian                         # in an OpenCode shell: the installed package's bin/
aidrian handoff route --route clear        # read-only; prints `route: none` on this host
```

Setting `AIDRIAN_OPENCODE_TRACE` to a writable path in the environment that **starts the service** records each
route and hook exit ([Troubleshooting](#troubleshooting)).

### Verify the installed scripts

On macOS, run `node scripts/opencode-install-proof.mjs` with a private temporary directory as for the
[Bash probe](#live-bash-probe). The probe archives `plugins/aidrian` from `HEAD` into a temporary local
Git repository. A standalone project loads `git+file:` with `#main::path:plugins/aidrian`, using a fresh
home, cache and project state. The macOS sandbox permits outbound connections only to loopback TCP and
Unix sockets. The scripted loopback model checks both skill descriptions, loads `session-handoff`,
reads `brief-template.md` and `brief-reread.md` at the installed paths the skill supplied, then loads
`session-continue`. The probe checks every nonempty body line in the corresponding tool result.
One shell command checks the installed `aidrian` lookup and runs the read-only `aidrian handoff route --route clear`.
It prints a fixed marker only on success with `route: none` and the OpenCode fallback to manual resumption.
No brief is written, resumed or handed to a background session.

On OpenCode 2.6.4 the production bridge runs `hook-session-start.mjs`, `hook-bash-post.mjs` and `hook-stop.mjs`.
An `AIDRIAN_NODE` launcher records each script's real path under the private OpenCode cache.
The probe compares the installed package manifest, server entry, bridge, route list, all three scripts, both skills and both references
byte for byte with the Git source. No tool guard runs.

On that unmodified installation, a read-only observer registered before the bridge saw the synthetic tools directory
on `create.before`'s `env.PATH` and no installed `aidrian/bin` yet. The running shell found the installed
`bin` first on `PATH`, and `command -v aidrian` resolved to that copy.

A Node preload checks the root `PostToolUse` input against the probe project directory as the hook reads
stdin. It returns the original value unchanged and runs in the same process the bridge stops on timeout.
The `shell` call carried the expected command, call ID and project folder. `tool_response.output.output`
and the single text item in `tool_response.content` both held the marker, `output.exitCode` was 0 and
`metadata.status` was `completed`. The observers save only fixed verdicts and the script filenames with
their installation paths. They save no hook payload, environment, `PATH` or session ID.

### Optional session guards

The option defaults to `false` for two reasons. With the checks on, every tool whose standard name the bridge cannot
read is refused before any route runs (`opencode/bridge.mjs`): this host's own tools, such as
`automation_create` and `generate_image`, an MCP tool with no `info`, and each tool of
[this list](#built-in-tools-no-gate-names-by-a-standard-name). Most are refused as `unknown`; OpenCode's session and
worktree tools are refused by name as `reserved` ([the table](#opencodes-session-and-worktree-tools)), and a session
move as `move`. So an install that gained the checks on an upgrade
nobody asked for would lose tools that worked, while native and MCP tools keep working and get checked. Code Mode is no
longer among them: the outer `execute` wrapper runs no route (`codeModeWrapper` in `lib/hosts/opencode-names.mjs`),
and each tool call its program makes reaches the hooks itself and is judged as a direct call is
([the Code Mode probe](#workflow-probes)). And the checks are scoped to work in a task worktree, which is not merging;
a session the handoff's [background route](#the-background-route) starts runs unattended without them, a residual
stated there. A consumer who never opted in never reads this section, so
[the recipes](../config-recipes.md#session-guards-on-opencode) carry the same choice where a project is first configured.
The `harness-setup` skill asks for it there as a question whose default is this one.

Child Stop is **not** in this option, and was until the delivery write below. It is the only route that runs
`scripts/hook-subagent-stop.mjs`, the one caller of `deliverHandoffs` (`lib/delivery-check.mjs`), so while it was
opt-in the `Handoff file:` a brief named was written on a default install only where the agent wrote it itself: a path
the agent missed, or derived its own name for, was neither filled from the agent's final report nor sent back for, and
no `stop` row recorded that it was owed. A dispatcher reading
[the dispatch record](../hooks.md#the-dispatch-record) then saw `dispatch` rows with no `stop` rows beside them. Two
OpenCode-only days in one project left 320 dispatches and no `stop` row at all, and a role with no file tool returned
its review inline, where it existed in one place and the dispatcher copied it out by hand.
Neither reason above reaches that route: both of the default registry's blocking routes run on `experimental.idle`, one
callback that no tool call passes through, so Code Mode costs nothing for them (`GUARDS` in
`plugins/aidrian/opencode/routes.mjs`). It is in the default registry for that reason, and the six tool routes below
are not. An install that opted in is no different here: the option adds no child-Stop route, so the handoff a brief
named is filled from the agent's final report there too, on the same vouch and under the same path rules.

For attended work in a task worktree, replace the existing plugin entry with the object form below.
Keep the existing package reference if it differs. Only the boolean `true` enables the extra checks.

```json
{
  "plugins": [
    { "package": "github:<owner>/aidrian#main::path:plugins/aidrian", "options": { "sessionGuards": true } }
  ]
}
```

This adds agent, Bash, file, direct GitHub, tracker and question checks to `execute.before`, and nothing else: child
reports are checked at idle either way, and so is the handoff delivery below. It refuses unknown
tools and session moves.
It refuses OpenCode's own session and worktree tools by name, as [the table below](#opencodes-session-and-worktree-tools) gives.
The outer Code Mode `execute` wrapper runs, and each tool call its program makes is checked
as a direct call is, so a guard's refusal of one reaches the program as a thrown error. What a program does without a
tool call, such as `fetch()`, reaches no hook, and while OpenCode's `codemode_agents` or `full_codemode` flag is on
the wrapper itself is refused ([Limits](#limits)). Remove the option
to restore the default. Neither mode authorizes merging, which stays the auto-merge gate's call, and neither is what
lets a session run unattended: the handoff's [background route](#the-background-route) starts one in both, held by its
own switches. In both, independent shells can start before plugin setup and later plugins can change a checked call.
See [Limits](#limits).

#### OpenCode's session and worktree tools

With the checks on, each of these is refused before any route runs. Each but `opencode_session_move` is traced
`refuse` with status `reserved`, and its refusal names the tool and the guarded way to do its job; the session move
keeps its own path and status `move` (`ownToolRefusal`, in the leaf beside `standardToolName`).
A call is refused as `reserved` only when its name and its `info` agree, as `tools.opencode.session.create` in Code Mode reaches
the hook: `opencode_session_create`, with name `create` and namespace `opencode.session`.
A call named `opencode_session_move` that has no standard name is refused as `move` by that name alone, with no such agreement.
An MCP server of another namespace that shares the spelling keeps its own routes, as the move test shows for `move`.

| Tool | Decision |
| --- | --- |
| `opencode_session_create` | Reserved for the Human, who opens the session in OpenCode, or for `aidrian handoff continue`, whose gate holds every session it starts |
| `opencode_session_prompt` | Reserved for the Human, who types the message into that session. `aidrian handoff continue` is no route for it: it starts a new session and delivers nothing to an existing one |
| `opencode_session_interrupt`, `opencode_session_rename`, `opencode_session_read`, `opencode_session_search` | Reserved for the Human |
| `opencode_session_move` | Refused as `move`, on its own path ([coordinated sessions](#coordinated-sessions-and-personal-settings)) |
| `opencode_worktree_create` | Use `aidrian worktree new`, whose shell call the guards check |
| `opencode_worktree_list` | Use `git worktree list` in the shell |
| `opencode_worktree_remove` | Use `aidrian worktree cleanup plan --only <path>`, then `aidrian worktree cleanup execute --only <path>`, whose rules [task worktrees](../project-folder.md#task-worktrees) and the `worktree-cleanup` skill hold |

Each is refused whoever calls it, a root session the Human attends included.
The guards cannot tell a start the Human asked for from one the model chose, and a session such a call starts has no
unattended mark, so every guard would read it as one the Human attends however it came to run.
The shell rule for a host's session (`hostSessionStartDenial` in `lib/handoff-guard.mjs`) refuses only a subagent and
a session the background route started; a session that runs `opencode run` from the shell has the same blind spot.

`node scripts/opencode-install-proof.mjs --blocking-candidate` exercises the option on an unmodified
Git installation. The agent gate runs alongside the Bash or file guard. With `git.mainCheckout.guard`
enabled in a temporary Git project, OpenCode 2.7.0
returned the tracked-file refusal to the loopback model and left `tracked.txt` unchanged. The ignored
`control.txt` received the same write and the model received `control-ok`. The probe checks installed
paths and bytes, shell hook inputs, the exit 2 and refusal trace, then exit 0 and the control's post-hook result.
An edit of the tracked file triggered both guards. The model received the agent denial then the file refusal regardless of completion
order. A direct write to the tracked file triggered only the file guard's refusal. A write to ignored `allowed.md`
succeeded and ran the Markdown post-hook. The same session then read the original tracked file, found it
by `glob` and `grep`, and loaded the full installed `session-handoff` skill. Each of those four calls
ran the agent gate successfully. The default guard registry admits the two idle routes and no tool route.

`node scripts/opencode-package-child-proof.mjs` installs the committed plugin from a local Git
repository on macOS. On OpenCode 2.6.6, with the option off and with it on alike,
a missing file claim triggered one child correction and a clean report passed immediately.
The 2.6.6 readings for the option-off case were taken while child Stop was still opt-in, so what they
record of it is the behaviour the option then added; the probe now asks for it on a default install too.
The probe also checked turn IDs in two guarded resume cases. A resumed child that claimed
its earlier test pass received one correction. A child that reran the same test passed
without correction. These cases cover sequential turns without compaction.
The parent received the final result and root Stop passed in all five cases.

On 2.7.0 `node scripts/opencode-direct-proof.mjs --combined` and
`node scripts/opencode-github-proof.mjs --combined` loaded the server entry with the option enabled.
Only the configured workspace and the two permitted comment controls reached the inert servers.
Both GitHub namespaces refused the pending merges.
`node scripts/opencode-guarded-child-proof.mjs` checked `write`, `edit` and `patch` with the local
package entry on 2.7.0. Direct and resumed children received the refusals, and only the permitted
changes reached disk.

## Optional terminal cockpit

The [cockpit](../../plugins/aidrian-opencode-mod/) adds a section above the native sidebar content.
It reads the [session snapshot](../handoff.md#the-snapshot) from the root session. **Agents** lists
running descendants first, then idle descendants with a running background shell. A row carries its glyph
and its title on the first line, and what it is doing on the second: `◷ shell · Integration review` over
`waiting · 6m07s`, in the warning colour. A running row cycles `◐ ◓ ◑ ◒` every 160 ms and reads `running`
below, in the info colour; a reason sits with the title only where there is one to give, which is the
shell a waiting row waits on. The title therefore takes the width the state word used to, which is what a
reader looks for first and what a narrow sidebar wraps.
The scrollable panel also lists other idle descendants last, as muted `idle`; the sidebar omits them
so old sessions cannot fill it. Each descendant counts once, with host family order preserved within
each state. The sidebar shows up to four rows and an overflow count; the panel shows all known descendants,
with a context gauge, model and effort variant when available. A large family can therefore make the
panel long; this is not a bounded completion history. Idle rows use only cached messages for those
details, so opening the panel does not fetch historical transcripts. A mounted row that becomes
running or shell-waiting synchronizes its messages if its cache is empty.

A row that is working also says how long it has been at it, beside the state word on that second line, as `3m12s`: seconds under a
minute, minutes and seconds under an hour, then hours and minutes. It is counted from the ask that row is
working on, the last message of its own the session was given, since a session asked again is working on
the newer ask. An ask is the only thing a duration is counted from: the cache a row reads is whatever
the host has — filled from history, a page of it, or from live events alone — and nothing in it says which,
so the oldest reply it happens to hold dates nothing. A prompt waiting to be delivered sits in that same
cache and is not an ask yet, so the queued ones are left out, read through `session.pending.list`: counting
from one would restart the clock on work that never paused, and an agent forty minutes into an ask would
read as seconds old the moment a follow-up was typed. A row whose messages are not loaded yet, or which
holds no ask of its own, shows no duration: one counted from when this sidebar first looked would read as
the age of the work without being it. An idle row shows none either, since it is not working.
The age follows the same five-second clock as the
rest of the sidebar, so it moves in steps of about that, and a shell-waiting row counts from its ask too,
which includes the wait.

**Agent spending** adds what each row has spent, beside its context gauge, as `$0.0123+`. It is off unless
asked for, by `agentSpend: true` in the plugin's options or by the toggle, and it answers for an account
billed per request: the host reports zero both for a model it has no price for and for a run that cost
nothing, so a zero is left out rather than shown as `$0.0000`, exactly as the provider rows leave it out,
and an amount too small to write at that precision reads `<$0.0001`.
The figure is each session's own cost, that row's and every session below it added up, so an agent that
dispatched its own agents carries their spending too. The host sums a family's cost for a root session
alone, and every row here is a descendant, so asking it for a row would give that row's own cost and
nothing of the agents it dispatched.
The `+` says at least: the figure covers the sessions the host has loaded, and a fresh terminal holds the
session it opened and its direct children, so a finished grandchild can be missing from a reopened family
until the host loads it. Nothing in the cache says whether it holds the whole family, so the figure is
given as a bound that rises as the rest arrives rather than as a total it cannot vouch for. An amount too
small to write reads `<$0.0001`, which is already a bound and takes no second mark. The whole family is walked once a render rather than once a row, so a view of many
agents costs one walk.
It is gone when the agent is: this is what a row has spent while it is there to show, not a record kept
afterwards.

OpenCode's [TUI data API at 2.6.7](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/plugin/src/tui/context.ts)
exposes only `running` and `idle`. Idle never means successful, failed or cancelled; no such outcome is
inferred from a shell ending or from the last message. Unrecognised session statuses are omitted.
The experimental job cache supplies the shell-wait distinction without polling or displaying shell
commands or output. When that cache is unavailable, the sidebar shows only running agents and the panel
labels other known idle agents `idle`, without claiming whether a shell remains.

Each mounted agent list owns one animation timer, only while a displayed row is running. It stops when
no displayed row is running, when agents are disabled, or when that view is disposed (including hiding
the sidebar or closing the panel). Ticks change only the glyph: they make no server requests or shell calls.
`test/opencode-cockpit.test.mjs` checks state transitions, ordering, timer lifecycle with a controlled
clock, and the Solid view wiring. These checks do not verify terminal rendering or glyph widths live.
OpenCode hashes every file a local terminal plugin imports before it finishes loading, so the cockpit
loads the handoff commands' modules on first use. Restart the terminal after editing those modules.
It uses the latest assistant reply for model and variant, falling back to the child session's
selection before the first reply. A background child whose first reply is still outstanding has
neither, so its row carries no model or effort line at all rather than a guess, as the concurrent
trial below read. The sidebar needs no transcript or automatic handoff support; only its handoff row, below, needs
the bridge's Stop hook.

On macOS with Python 3.11 or later and OpenCode 2.6.7, run
`node scripts/opencode-coordinator-start-proof.mjs` directly from the harness checkout.
The proof checks the temporary directory and its parents. It refuses the test suite's automatic
cleanup because an unconfirmed shutdown must leave the disposable home intact. The terminal
driver allows five seconds total to reap the leader and confirm the private process group is gone.
For Build and Plan separately, a standalone terminal in a disposable home opens **Aidrian: Settings → Start orchestrator session**.
The disposable wrapper runs the real cockpit and observes its confirmation promise. After Escape,
the probe waits for that promise to settle without approval before checking that only the original
root remains and reopening settings. A title redraw cannot release that wait.
Keyboard confirmation opens a different `aidrian-coordinator` root
with the stored `localprobe/probe` selection rather than the configured `localprobe/fallback` default.
The probe navigates back and checks both session IDs,
the original stored agent and model, and both empty histories. It expects no model request
through shutdown. This checks stored selections, not the rendered picker or a populated history.

Back on the original root the same trial then opens **Model profiles → Native inheritance →
Project default for new orchestrator sessions** and waits for the stored project selection.
On 2.6.7 saving that default wrote terminal preferences only: the route, both roots, their agents,
their stored models and their empty histories were exactly what they were before, no third root
appeared, nothing was saved as the personal default, and the launch confirmation was never asked
again. `verify` compares all six recordings as one value, so a navigation, an agent or model switch,
an extra root, an added message or a save under the wrong scope fails the probe.
This covers the plugin's own part of criterion 17. The probe reads stored selections through the
client, never the rendered picker, because
[accumulated terminal output](#context-meter-and-provider-usage) cannot tell a section that did not
return from one redrawn as the few cells that changed. Each clause of the criterion is held here:

| Clause | Where the plugin holds it |
|---|---|
| Ordinary Build and Plan startup | A named limit, not the plugin's. The trial uses each of them as the starting root, so a host that broke either fails this probe as a precondition, but nothing in the plugin runs at an ordinary start. |
| Switching between Build and coordinator | This trial. Confirmation opens a separate `aidrian-coordinator` root and leaves the Build or Plan root it came from with its own agent, model and empty history; the probe navigates back and compares both. |
| Unsent selections | `test/opencode-session-profile.test.mjs`. A fresh coordinator launches on the model the prompt holds but has never sent, not on the open root's stored model, and the two are separated there because the trial itself cannot: in it the picker shows the root's own model. Applying a profile reads the session instead, and when the prompt still holds another choice it says so rather than letting the next send replace what it wrote. |
| Busy roots | `test/opencode-session-profile.test.mjs` and `test/opencode-settings.test.mjs`. Applying a profile is refused while the session is working, including when it was already working as the picker opened: the refusal still arrives only after the assignments preview, with the generic "Check the local bridge and orchestration profile" advice, and nothing is written either way. Starting a session is not refused and does not need to be, because that path never reads or writes the root on screen at all; the route is only a stability token there. |
| Children | `test/opencode-session-profile.test.mjs`. A child root on screen is shown with its profile and never offered assignment. |
| Cancellation | This trial for the launch confirmation, after which only the original root remains, and `test/opencode-session-profile.test.mjs` for every abandonment point in the picker, each compared as one value against the defaults, the session and what the operator was told. |
| Saving a default must not change the active session | This trial, in the last two of the six recordings. |
| Explicit model overrides, unsupported variants, adaptive exclusions | `test/opencode-orchestration.test.mjs`, `test/opencode-model-profiles.test.mjs`, `test/opencode-adaptive-effort.test.mjs` and `test/opencode-adaptive-models.test.mjs`: a terminal override replaces the whole pair and reports itself as `terminal`, an effort no model offers refuses by name with the variants it does offer, and adaptive effort excludes pinned roles and models with fewer than two supported levels rather than inventing one. |
| A fresh coordinator starts without submitting a prompt | This trial, which expects zero model requests through shutdown and empty histories in both roots, and `test/opencode-settings.test.mjs`, where every write and send the cockpit could reach a session with fails the start path by name. |

**Handoff estimate** is the sidebar's first row after the unavailable one: `⏳` and the words Claude Code's status line
shows, `2.3x · handoff worth it if 38+ calls left · armed 1/3`, or `armed 1` under an unlimited `maxChain`, in the
warning colour once a handoff is due, at the ceiling, or reminded, and muted below that. It is the figure the Stop hook
[recorded](../handoff.md#the-recorded-figure) in its own file beside the session-length marker at the session's last
settled idle, which the snapshot returns without a transcript, so it is the last idle's figure,
not a live one: during a long turn it stands still until the turn ends, and the cockpit's next poll, every
**Refresh seconds**, picks up the new one. Overlapping idles write the figure last-wins, so the row can briefly show an
older figure, or none, until the next idle; only the display reads it, and the reminder's decisions never do. A Stop
still running when the session is deleted can leave its figure behind, which the age sweep removes after seven days, on
a later SessionEnd. Neither the cockpit nor the snapshot reads the history for it. It shows
nothing before the first idle, for a sample-priced session whose first call's context is unknown, and with the
**Handoff estimate** toggle off, which clears the row at once. **Estimate handoff cost**, below, stays for an on-demand
look with the default assumptions. The row is checked through `rows()` by `test/opencode-cockpit.test.mjs`, not in a
live terminal.

On an idle root without a [fork](#compare-profile-outcomes) or revert, choose **Ctrl+P → Aidrian: Estimate handoff cost**.
Only that command pages through the current session’s messages with the terminal client.
It shows first and latest context tokens, calls, compactions, and the approximate cost ratio
and break-even in remaining calls under the [default assumptions](../handoff.md#the-cost-model),
not project settings or measured resume costs. It saves nothing and sends no prompt.
From the same pages it totals tokens in recorded root assistant replies across models and compactions:
uncached input, output including reasoning, cache reads and cache writes without a lifetime split.
These counts exclude child sessions and compaction summaries. **Est. USD** beside the counts prices only
those recorded replies at [current table rates](#historical-price-estimates), not the handoff or the bill.
Each provider/model pair must match an exact row without stripping a variant. An ambiguous pair, alias,
family match, unknown model or unpriced cache write hides the entire dollar amount, not the counts or
handoff comparison. Amounts that round to zero show `<0.0001`.
Missing usage, an unsafe total, a failed read or a different root at completion makes the estimate unavailable.
The client does not establish an authenticated or atomic snapshot. This is not a server reminder.

For a local terminal, add this entry to `plugins` in `~/.config/opencode/cli.json`, preserving existing entries.
Replace both paths with absolute paths in a trusted, stable checkout. The binary runs locally with Node 22 or later
on `PATH`. Use the same harness revision as the installed bridge for consistent ledger data.

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/aidrian-harness/plugins/aidrian-opencode-mod",
      "options": { "binary": "/absolute/path/to/aidrian-harness/plugins/aidrian/bin/aidrian" }
    }
  ]
}
```

For keys such as `ENG-42` and `OPS-7`, add `"ticketPrefixes": "ENG|OPS"` alongside `binary` in `options`.
Numbered issues such as `#42` need no prefix setting.

### Prepare a checked brief for manual handoff

For one trusted local checkout, add `manualHandoff` alongside `binary` in the cockpit's
`options` in the local `cli.json`. Set `directory` to the physical launch directory (`pwd -P`)
and `state` to that project's absolute `aidrian state` path outside the checkout. Check both
paths locally. Remove this option to hide the command.

```json
{
  "manualHandoff": {
    "directory": "/absolute/path/to/trusted-checkout",
    "state": "/absolute/path/to/private-project-state"
  }
}
```

In the root session, open the command palette and choose **Aidrian: Prepare checked brief
for manual handoff**. **Active session** identifies the root where the command runs.
The newest project brief is selected by modification time across all sessions and may
come from another session. Review its path, SHA-256, copy path and intended local directory.
**Save Local Copy** rechecks the active root, paths, latest brief and its
`aidrian handoff check` stamp. The dialog expires after one minute. A missing or expired
stamp, changed bytes or a newer unchecked brief stops preparation. Review the brief and
run `aidrian handoff check` again if needed.

The command saves an owner-only `continued-<sha256>.md` directly under the configured state
folder and verifies it. The cockpit shows the exact shell-quoted verification command.
An existing copy stops preparation without replacement or resume instructions. Only an
identical private copy gets the verification command. Remove an incomplete copy only after
checking its path. These manual copies remain until removed; delete them after use.

For both new and identical private copies, run the displayed
`aidrian handoff verify "<absolute-copy-path>" <sha256>` command locally with the digest
shown in that command. Stop on failure or incomplete output. Review the printed brief
before sharing it with a model. In a fresh trusted local session
in the same checkout with the updated `session-continue` skill, ask
`Run session-continue --checked <sha256>` with that digest. The skill verifies the copy again
and uses the printed bytes. A missing copy or changed digest stops the resume. The cockpit
leaves the active session unchanged and sends no prompt.

[CLI plugins](https://opencode.ai/docs/build/plugins/cli) also run against remote servers.
The documented client and server information cannot authenticate a local connection from
matching paths, hostnames or URLs. The cockpit therefore keeps the copy local and leaves
session creation and delivery to the operator. On macOS, `node scripts/opencode-attended-proof.mjs --manual`
loads the cockpit in a disposable standalone terminal, exercises the confirmation with
scripted keys, verifies the saved copy and checks for zero loopback model requests.

### Follow a background handoff

With `binary` set, the cockpit also moves its terminal to the session that owns the work after a
[background handoff](../handoff.md#the-background-route), as a Claude Code terminal follows one
([Replacing the terminal](../handoff.md#replacing-the-terminal)). Each time a turn of the root session this terminal
shows ends, the cockpit runs `aidrian handoff owner --from <that session>` once, in the session's folder. The command
reads the start record that session made in its project's continuation store, with the gate's own checks, and follows
each later handoff of the chain to the session that owns the work now. When it names a full `ses_` id other than the
shown session's, and this terminal still shows that session, the cockpit opens it,
`router.navigate({ type: 'session', sessionID })`, and shows the toast `Handed off: now showing <title or id>.`

The terminal then shows the new session, so that session's next end is followed the same way. It may have ended
already, before the terminal arrived, so the cockpit runs one lookup for it at once, by the same path; when that
lookup finds nothing, or fails, the terminal stays on it. The terminal can therefore sit one hop behind. This happens
when the new session is not yet in OpenCode's session cache, so that one lookup does not run, or when its successor
hands off while the lookup is out. In both cases the shown session's next turn end catches the terminal up; nothing
polls in between. A successor id the local store names but the connected server cannot open leaves the terminal on a
missing session until the next turn ends.

Only a session whose folder is this terminal's own launch folder, with no workspace, is looked up: the same local
boundary the cockpit's snapshot keeps. A session the connected server places anywhere else, or in a workspace, is never
handed to the local CLI.

A turn's end is what OpenCode 2.7.0 publishes for it, `session.execution.succeeded`, `interrupted` or `failed`, each
carrying `data.sessionID`, which is what its own terminal reads for running and idle. `session.execution.started` of
the session, the start of its next turn, cancels a pending lookup. `session.idle` and `session.status` are declared in
its schema but not published, so the cockpit does not listen to them. The plugin API has no route event: its router is
a store, so the cockpit watches `router.current()` reactively, as OpenCode's own plugins do, inside a root of its own
that closing the cockpit disposes. Any route change while a lookup is out, away and back included, cancels it.

A terminal taken back to an old session of the chain moves to the latest owner again when that session's next turn
ends. A terminal showing another session, or a subagent, never asks. A failure, such as no handoff, a refused store, or
a CLI that does not answer within 5 seconds, moves nothing and shows nothing. Closing the cockpit cancels a pending
lookup. The cockpit never calls `tui.session.select`, which would move every terminal in the folder. A terminal
without the cockpit, or without `binary`, does not follow.
`test/opencode-cockpit.test.mjs` checks this against a fake of the v2.7.0 TUI context
([`context.ts`](https://github.com/anomalyco/opencode/blob/v2.7.0/packages/plugin/src/tui/context.ts):
`data.on`, `ui.router`, `ui.toast`) that delivers the `session.execution.*` events as OpenCode publishes them. It is
not yet verified live, nor inside nvim's terminal.

### Context meter and provider usage

For a coloured Context meter, set `"contextMeter": true` alongside `binary` and add
`"-opencode.sidebar.context"` as a separate entry in the `plugins` array to hide the built-in copy.
Remove both settings to restore the native section. This replacement uses the current session's
last measured reply and model capacity. It keeps cache and cost information when available.
The bar changes to warning at 20%, orange at 40% and error at 70%. Unknown capacity hides the bar.
The cockpit toggle leaves Context visible.

**Session tokens** adds the selected session's input, output, reasoning, cache reads and cache writes,
including compaction summaries (169 tokens in the loopback trial below). It counts a selected child
on its own and never adds descendants, even when spending includes subagents. Unlike the Context gauge,
the total does not depend on loaded replies. Zero displays as zero. Forks, active reverts, missing or
invalid counters and totals outside the safe integer range hide the line.
The Context section appears for a session total alone, even zero. A measured reply or positive
spend can also show the section without a session total.

**Detailed context breakdown** adds a row per source under the Context gauge, which then carries
its own `Context` label instead of the section heading:

```
Context   ━━━━──────────── 23%
System    ──────────────── 0%
Tools     ──────────────── 3%
MCP       ──────────────── 0%
Skills    ━─────────────── 5%
Memory    ──────────────── 1%
Knowledge ━─────────────── 4%
Work      ━━━━━━━━━━────── 64%
Chat      ━━━━──────────── 23%
230.3K / 1M tokens · 769.7K free
99.7% cached · 42m left
```

Each row groups OpenCode's own context buckets, in that fixed order: `System` is the model system
prompt, identity, date and environment; `Tools` is the tool definitions; `MCP` is MCP guidance and
server definitions; `Skills` is skill guidance and loaded skill bodies; `Memory` is the instruction
documents the host loads, the global and project `AGENTS.md` and `CLAUDE.md`; `Knowledge` is the
project's own knowledge docs, below; `Work` is the rest of the file reads, the shell output and the
code-mode results; `Chat` is messages, thinking and subagent results; `Summary` is a compaction
checkpoint; and `Other` is the remainder, including a bucket a later OpenCode adds, so the rows
always account for the whole reading. A group holding nothing in the context has no row, except
`Knowledge`: a project with a knowledge index always shows it, at `0%` until the session reads a doc.

`Knowledge` counts the project's knowledge docs this session read, carved out of `Work` rather than
added to it, so the rows still add up. The cockpit asks `aidrian-knowledge index` for the project's
doc paths, beside the `binary` it was given, once per project and **Refresh cockpit**, and matches
them against the path each file read names. `index --json` names the project root beside those paths,
so both sides become absolute paths, the read's title against the session's directory and each doc
against that root, and nothing is matched by its ending: a doc read from a subfolder of the project
counts, while the same doc in a nested checkout, in a parent project, or in another tree belongs to
that project and not to this one.

A directory with no project folder has no row, and a doc added mid-session is counted from the next
refresh. A read that could not answer, such as a missing command or a refused index, leaves the row
out and says `Project knowledge unread` in both views, rather than passing those reads off as a
project with no knowledge. After **Aidrian: Move session** the rows classify the whole context by the
new project's index, since a part carries no location of its own. Until that index answers, the view
counts against no index: the previous project's answer belongs to its own directory, so the move shows
neither its `Knowledge` row nor its unread notice.

Only the result of a `read` or a `grep` counts, the part that carries the doc. A result that failed or
matched nothing is counted with them: nothing in the reading says how a result ended, and only its
title names the doc. Those are small next to the doc they name — a no-match search of an indexed doc
measured 5 tokens against a 2,452-token row on the session above — and the alternative, counting a
`read` alone, would drop the quarter of that row which searches of those docs put in the context.
The call that asked for a doc carries the path and stays in `Work`, as do an edit or a write of an
indexed doc, a `glob`, whose
title is a pattern and whose result is a list of names, and a part whose tool the reading does not
name, since its text need not be the doc's. A doc printed by a shell command stays there too, because
that part is the whole command's output, and the `knowledge` skill's own body stays in `Skills`. `Memory` keeps its meaning: the
instruction documents the host loads, never the docs a route or a search brought in.

The rows divide OpenCode's own estimate of what currently fills the context and are never shares of
the model window, so free space has no row: it is on the token line instead, which names it whenever
the window is known. The `Context` row alone stays the last measured turn against that window, and the
two readings differ, so the rows do not add up to it.

They are two readings of two different things, and both differ from the bucketed reading the cockpit
took before. The rows are an estimate of the recorded context, which the cockpit panel's heading
says: every part recorded through the session's latest step, each at its own estimate, the newest
reply and an interrupted turn's tail included, none of which stood in the prompt behind the gauge.
The bucketed reading calibrated the message parts against the provider's own token deltas, which the
raw parts are not. The gauge is the last turn the provider measured, its prompt plus that turn's
output and reasoning. On one project session, at the same step: 119,691 tokens of recorded parts, a
116,611 bucketed estimate, and a 99,306 measured turn. Read a row as the share of the context a
source holds, not as an invoice. An unknown window leaves the rows in place and
drops only the `Context` gauge, as the plain meter already drops its bar.

Turn the breakdown on with `"contextDetail": true` alongside `binary`, or with **Detailed context
breakdown** in **Aidrian: Configure cockpit**, which overrides that default in either direction.
The rows come from OpenCode's experimental raw context reading, which indexes every part of the
recorded context rather than the largest few items of each bucket, so a share counts whole and a file
read can be matched against the knowledge index. It is taken for the session a view shows after each measured
reply, without the verbatim text; a server that lacks or refuses it leaves the plain gauge alone. That
reading counts every stored turn and applies no revert boundary, so a staged revert withdraws the
rows: the gauge steps back to the reply before the boundary and the rows cannot follow it. While it
is on, the scrollable cockpit (**Aidrian: Open cockpit**, `/cockpit`) opens with the same rows and
then lists every bucket on its own, largest first, with its tokens and share, such as
`Compaction summary 67.3K · 60%`. A bucket no release of this plugin names is listed by its own id.

OpenCode reports cache hits and writes without their lifetime: the `claude-agent` provider keeps
only `tokens.cache: {read, write}` and drops Claude's one-hour and five-minute split. The sidebar and
running agent rows show the countdown to the end of the latest measured cache hit or write, on the row
with the cache percentage, as `99.7% cached · 42m left`, and beside the context gauge in a running
agent row. It warns at 25%, turns red at 10% and shows cold at expiry.

On Claude the lifetime is measured, with no model call. The provider stores each reply's Claude
session and transcript row on the reply's text, tool and reasoning parts as `native`. The TUI's live
copy of a reply keeps it on tool and reasoning parts only: in OpenCode 2.7.0 its handler for a finished
text part returns before it copies `native`, and the reply's own `native` holds only the rate limit.
So a reply whose live copy names no row, such as a text-only answer, is read back once from the server
with the plugin client's `session.message.get`, whose stored copy names the row on its text part too.
Every clock showing that reply, such as the sidebar and the detailed cockpit, shares the one read in
flight, so they never disagree; a failed read is dropped and tried again at the next ask.
A failed read says `stored reply unreadable`, and a stored copy that still names none
`reply names no transcript row`. The cockpit then finds that session's `<session>.jsonl` under
`projects/` of each Claude config folder:
`$CLAUDE_CONFIG_DIR`, then `~/.claude`, then any listed in `claudeConfigDirs` alongside `binary`, such
as `"claudeConfigDirs": ["~/.claude-work"]`, for a provider that rotates accounts through
`CLAUDE_CONFIG_DIR`. The lifetime is the bucket that request wrote tokens to, which is what the server
did, else the `promptCacheRequested` it asked for, read from the rows of that reply's own request and
never from the last row. Each read, once per new measured reply and on **Refresh cockpit** and never on
the five-second clock, searches every copy of the session's transcript in that folder order, and
remembers no path between reads; of each copy only the last 64 KB is read. When those 64 KB hold no
written bucket for the request, because the reply is further back or the row with the write was cut,
one read of the last megabyte comes before the requested value is taken.
A subagent's row reads its own session's transcript. OpenCode subagents on Claude are separate SDK
conversations and ask for one hour, like the root: the five-minute lifetime belongs to Claude Code's
own internal subagents.

Without a measured lifetime, the cockpit falls back to `cacheTtlSeconds` alongside `binary`, with
separate `root` and `child` maps keyed by OpenCode provider ID, and marks it `est. 42m left`. For
example, `"cacheTtlSeconds": {"root": {"anthropic": 3600}, "child": {"anthropic": 3600}}` sets
estimates for the direct `anthropic` provider, which has no transcript. These settings do not change
provider caching. With neither, the row says `TTL unknown`, and names the read that failed when one
did: `TTL unknown · transcript not found`, `· reply not in transcript`, `· transcript unreadable`, or
`· lifetime not recorded`, or `· transcript reader unavailable` when the reader itself could not load.
The first copy that holds the server's written bucket for the reply answers. A copy that cannot be listed,
examined or opened, such as one denied permission, that lacks the row, such as a backup that fell behind,
or that holds only the requested lifetime or none, hands the search to the next. Once every copy was
tried, the first requested lifetime is shown, else the most specific failure: `lifetime not recorded`
when a copy had the row with no lifetime, then `reply not in transcript` when a readable copy lacked the
row, then `transcript unreadable` when a copy could not be read, then `transcript not found` when every
config folder answered that it holds no copy.
A failed read is never shown as a lifetime, and a reply still being read never shows the lifetime of
the reply before it. The countdown runs from the request start and the server can evict early, so
`left` is a maximum.

Provider usage counts loaded assistant replies before each session's revert boundary, including
children in family mode. A provider's row says what the session spent there, as `$0.0060 spent`,
and never how many tokens it counted: the account limits under it say what is left. Only positive
reported costs count because OpenCode can report zero for an unpriced model, the one rule every
reader of these counters applies through `unpricedCost`
([What measures a session on OpenCode](#what-measures-a-session-on-opencode)). A total says
`partial` when some replies lack a valid price, and a provider that priced no reply has no label at
all, so its group shows only when a limit reading holds it. `No session usage` means a pinned
provider had no matching replies. Account limits are separate. For example, DeepSeek shows its
reported cost without reading an API key or querying a prepaid balance. Every count behind those
figures, including the five token counters, stays in the totals for the profile outcomes that read them.
In OpenCode's `~/.config/opencode/cli.json`, add `providerUsage` inside the cockpit plugin's
`options` alongside `binary`. This example pins three providers, hides empty usage labels, and turns on
`claudeLimits`, the one setting here that reads an account and can spend: with it the cockpit reads the Claude
account's usage itself when the row has aged out, free, with Claude Code's own saved login, and spends one short
reply only when that read cannot answer. Leave that line out to keep every reading mirrored from another client;
[Turning the Claude reading off](#turning-the-claude-reading-off) says what else has to stop.

```json
{
  "providerUsage": {
    "enabled": true,
    "alwaysShowProviders": ["openai", "anthropic", "deepseek"],
    "showNoSessionUsage": false,
    "claudeLimits": true
  }
}
```

Omit `alwaysShowProviders` for session providers only, or set it to `true` to pin all enabled
subscription sources. `showNoSessionUsage` defaults to `true`. When false, a pinned provider with
no session usage shows its account status if the source is enabled. Set `enabled` to
`false` to hide the section and stop requests. A saved **Provider usage** choice overrides this
default in either direction for totals, pins and all limit reads. Go checks for available limits
even before the first model reply; Codex and Claude need a used or pinned provider, except that
`claudeLimits` pins the Anthropic row itself, so that row needs no entry of its own in the list.

Each mounted sidebar reads limits only when the selected session's directory matches the launch
directory. **Refresh cockpit** starts one new read per eligible source, as does a change to the
location, ordered provider list or limit settings. Unrelated settings leave pending reads, results
and the next poll alone. Leaving the launch directory or closing the section stops polling.
The refresh ends when all sources respond or after 15 seconds, whichever comes first.
The sidebar takes the readings received in time and keeps each earlier reading no source replaced,
dated as below, so a refresh that brings nothing leaves the display as it was. A change of location,
limit setting or enabled source clears them instead, since those answer for something else, and so does
a change of the Claude account the cockpit process is signed in to, for the Anthropic reading. A
provider that leaves the read list, as by unpinning it or by turning off **Include child usage** for
a provider only a child used, loses its own reading, since nothing follows it any more. Reordering
the list and **Refresh cockpit** keep every reading, so a manual refresh whose read fails leaves what
is on screen. The next poll starts two minutes later. Late or superseded readings cannot update the sidebar
or start sharing Codex results. A cache write already submitted can finish without delaying the refresh.

Subscription meters are independent of the Context meter:

- **OpenCode Go**: reported limits appear automatically, even before the first model reply. Set
  `goLimits: false` inside `providerUsage` to turn this off.
- **Codex**: open Ctrl+P and choose **Aidrian: Show Codex limits**. The cockpit finds Codex on
  `PATH` outside the project, runs `codex app-server` in the home directory and reads `account/rateLimits/read` for
  the CLI's signed-in account. Use **Aidrian: Hide Codex limits** to turn it off. For managed
  setup, set `codexLimits: true` inside `providerUsage`; `codexBinary` can still specify an
  absolute executable path and enables reads unless explicitly disabled.
- `claudeLimits`, inside `providerUsage` as above: `true` has this cockpit take a Claude reading of its own when the one on display has aged
  out, through `aidrian limits refresh`, rather than only mirroring one another client left. No session
  OpenCode starts can write that reading ([The shared Claude reading](#the-shared-claude-reading)), so
  without this the row only ever ages, and nothing outside the cockpit has to be scheduled to keep it
  current. The refresh first reads the account's usage directly from `api.anthropic.com`, which is free, and
  only when that read cannot answer does it fall back to one short `claude -p` reply, which costs tokens.
  It is off by default because the direct read uses Claude Code's stored login: aidrian reads the keychain
  item `Claude Code-credentials` (or a profile's own hashed item, or `.credentials.json` where there is no
  keychain) and sends its access token to `api.anthropic.com`, naming itself `aidrian` and never presenting
  as Claude Code. Turn it on knowing that; [Turning the Claude reading off](#turning-the-claude-reading-off)
  says what stops it.
  The fallback needs the [Claude Code mod](../../plugins/aidrian-claude-mod/README.md) installed with its own
  `shareLimits` on, since that mod is what publishes a measurement; without it a reply is spent and writes
  nothing. The poll asks only when there is no reading or the one there has reached the same ten-minute line
  the row is dated by, the command itself refuses to read or spend on a reading that is already fresh, and the
  taking is left running so the row shows what is on disk now and the next poll shows what arrived. One machine takes one reading at
  a time, however many cockpits, terminals and schedules ask: the command holds one lock for the whole
  machine, and a cockpit that finds another's run holding it is answered `busy`, spends nothing and asks
  again on its next poll. A reply that published nothing buys half an hour's quiet rather than another reply
  on the next poll, for every caller on the machine signed in to that account, which the command answers as `quiet`.
  That quiet holds the reply alone: the free direct read still runs, so a login Claude Code has refreshed since
  is read at once. The cockpit keeps no wait of its own, whatever the command answered, and asks it again on its
  next due poll; the command's state decides what that costs. A run killed before it recorded its quiet,
  such as by the cockpit's own 150-second timeout, leaves none to keep.
  The row is pinned by this setting on its own, with no `alwaysShowProviders` entry, and reads
  `No account limit reading` until the first one lands. The row appears for this on its own,
  without `shareLimits`, and the reading lands in the same file that setting reads. A cockpit polls only
  while its sidebar is mounted in the launch directory, so readings are taken while someone is looking at
  them and not otherwise.
- `shareLimits`: `true` reads the Claude measurement the [Claude Code mod](../../plugins/aidrian-claude-mod/README.md)
  last wrote, whatever its age, and dates it as below; the exchange itself still republishes and compares
  only measurements under ten minutes old. With `shareLimits` alone nothing here reads an Anthropic account:
  OpenCode is given no subscription window of its own, so without `claudeLimits` this row is only ever as
  current as that mod's last measurement.
  No session OpenCode starts takes one, however much of that account it spends ([The shared Claude
  reading](#the-shared-claude-reading)).
  It also shares Codex readings with that pane.
  Enable `shareLimits` in that mod as well and update the installed aidrian plugin. Pin `anthropic` to show the reading before using an Anthropic model.
  A Claude reading is kept per account, in `~/.cache/aidrian/anthropic-limits.<key>.json`, where `<key>` is a
  one-way key of the signed-in account: the first 16 hex digits of a digest of the `accountUuid` and
  `organizationUuid` in that profile's `.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json`, else
  `~/.claude.json`, which may be a link to a regular file of this user's). The mod files each measurement
  under the account of the profile it ran in, and the cockpit shows only the reading of the account its own
  process is signed in to, so two accounts on one machine never show each other's numbers. Codex keeps one
  file, `~/.cache/aidrian/openai-limits.json`. Only window names, percentages, measurement times and reset
  times are saved, and a one-way key of the account in the file names, plus backoff times; no email, account
  id or token. To clear saved readings, disable sharing in both clients, then
  `rm ~/.cache/aidrian/anthropic-limits.json ~/.cache/aidrian/anthropic-limits.*.json ~/.cache/aidrian/anthropic-usage.*.json ~/.cache/aidrian/anthropic-refresh.lock ~/.cache/aidrian/openai-limits.json`.
  With `shareLimits` on and `claudeLimits` off, the row shows only what an up-to-date mod published under
  the current account's key, and no reading otherwise.

  Each Claude Code profile, each `CLAUDE_CONFIG_DIR` such as a profile a tool like cswap switches to, runs its
  own aidrian and aidrian-mod install. An older install in a profile still writes the one legacy file,
  `~/.cache/aidrian/anthropic-limits.json`, which nothing reads now and nothing removes: that profile's
  measurements reach no row. While that file was written in the last ten minutes and the current account has
  no reading of its own, the row says `A Claude reading from an older aidrian was ignored: update aidrian and
  aidrian-mod in each Claude Code profile`; the cockpit only looks at the file's time and never reads it.
  Update aidrian and aidrian-mod in every profile, in each with `CLAUDE_CONFIG_DIR` set to it.

Meters show the percentage used and time to reset, one blank line between providers. Filled bars
use a four-step green-to-red ramp: success below 40%, warning from 40%, orange from 60%, and error from
85%. A 70% reading stays orange even when stale. Colours come from the theme, with orange mixed halfway
between warning and error; this is a threshold ramp, not a per-cell rainbow. The empty bar stays muted.
Context gauges keep their separate 20/40/70 thresholds. Refresh runs every two minutes while mounted. Only reported
five-hour and weekly windows appear, and a window that has already reset disappears, since a
percentage for it describes nothing.

A reading at least ten minutes old stays on display and explicitly says `Stale · last measured 26m ago`
under its meters. The age dates the measurement the account answered with, not this sidebar's read of it:
a shared Claude reading is measured by another client and mirrored here, so a row read seconds ago can
carry a measurement from hours ago. The bars and percentages keep their utilization colours; the explicit stale label
states that the reading is not current, without renewing its measurement time or asking the account again.
The age is given in the coarsest unit that states it: minutes, then hours, then days.
A reading whose last window has reset is dated at once, whatever its age: with no meter left, the age
is the only thing that says the source ever answered. A reading crosses either line on screen rather
than at the next read: the sidebar's own five-second clock re-dates every row without asking the
account again.
A refresh replaces the readings it got and keeps the ones it did not, so a source that failed or
timed out keeps its last reading instead of blanking the row. A new location, limit setting or
enabled source clears every reading, a change of the Claude account the cockpit process is signed in
to clears the Anthropic one, and a provider that leaves the read list loses its own, as
[above](#context-meter-and-provider-usage); reordering that list and **Refresh cockpit** clear none.
`No account limit reading` therefore means an enabled source holds no reading for the configuration
on screen, and for the Anthropic row no reading of the signed-in account, rather than that one answer
was late: it has not answered since the last clear, which is also how its row reads while the first read
after a clear is still in flight. A source whose last window has since reset keeps its age line instead,
since it did answer. When the signed-in Claude account cannot be read from `.claude.json`, the row says so
on a line of its own, such as `The signed-in Claude account cannot be read: .claude.json is missing`, and
shows no reading.
While the usage endpoint's refusal of the account's organization plan holds the refresh off (`no-plan`,
below), the row says `no plan` on a line of its own, read from that account's state file.
The Anthropic reading is filed under a one-way key of the account it answers for, and each poll reads
the key of the account this cockpit's process is signed in to: after a change of account the
next poll drops the old account's reading, even when the new one has none to show, and the wait an earlier
reply bought for the old account no longer holds back the new one. The Codex reading carries no account
identity, so it can predate a change of signed-in account: the next answer replaces it, and
**Aidrian: Hide Codex limits** followed by **Show Codex limits** clears it at once. These accounts can
differ from the selected model.

### The shared Claude reading

OpenCode itself reads no Anthropic account, and no Claude Code session it starts takes a reading either;
aidrian's refresh below reads one only when `claudeLimits` has the cockpit start it, or when it is run by hand or
on a schedule ([Turning the Claude reading off](#turning-the-claude-reading-off)). OpenCode's
`claude-agent` provider starts Claude Code with `settingSources: []` and `settings: { disableAllHooks: true }`,
passed on as `--setting-sources=`: the user settings that enable the [Claude Code mod](../../plugins/aidrian-claude-mod/README.md)
are never read, and every hook is off, so the `session.measure` hook that holds a measurement never runs.
A session driving Claude Code through that provider therefore publishes nothing, however much of the
account it spends, and the `Anthropic · Claude` row mirrors whatever some other session left: a terminal
session of that mod, its desktop app, or a `-p` run.

Verified on OpenCode 2.6.7 and Claude Code 2.1.358: `claude -p --setting-sources ""` writes no reading
and `claude -p --setting-sources user` writes one, on the same machine with the same installed mod.

To keep the row current while the work happens in OpenCode, let the cockpit take the reading itself with
`claudeLimits: true` above, or take one by hand from outside such a session, as in this run by hand:

```sh
aidrian limits show                      # the reading on disk, and its age
aidrian limits refresh --max-age 10m     # a free direct read, and only when the reading is older than that
```

`refresh` reads the account's usage directly first, and spends nothing doing it. It sends one
`GET https://api.anthropic.com/api/oauth/usage` with Claude Code's own saved login: the access token from the
keychain item `Claude Code-credentials`, or the profile's own item `Claude Code-credentials-<8 hex digits>`,
or `.credentials.json` in the profile's folder where there is no keychain (`/usr/bin/security`).
The request names itself `User-Agent: aidrian`, never Claude Code, verifies TLS whatever
`NODE_TLS_REJECT_UNAUTHORIZED` says, follows no redirect and uses no proxy. Any other address — another
scheme, host or port, or one carrying a user or a password — is refused before the header is made.
While Claude Code would send its request through a proxy — `HTTPS_PROXY` or `HTTP_PROXY`, which it falls
back to, set to a nonempty value, in either case, and no `NO_PROXY` entry naming the host, a domain it is
under, or `*` — the login is neither read nor sent, and the fallback reply, which Claude Code sends through
that proxy, reads the account: the token never goes to a proxy, and a network reached only through one still
gets a reading. These are the variables [Claude Code reads](https://code.claude.com/docs/en/network-config#environment-variables);
`ALL_PROXY` is not one, so it alone keeps the free read. They are read from the environment and from the
`env` block of the profile's `settings.json`, whose values Claude Code writes over the shell's
([precedence](https://code.claude.com/docs/en/env-vars#precedence)): a proxy set there moves the read to the
reply, a `NO_PROXY` there lifts one the shell set, and an empty value there cancels it. A `settings.json` that
is there and cannot be read may set one, so it sends nothing at all.
On a machine where Claude Code runs under managed settings nothing runs: no login is read, nothing is sent,
and no reply is spent, since managed settings can set a proxy or a login this does not read. The refresh
answers `unavailable` each time it is asked; [Turning the Claude reading off](#turning-the-claude-reading-off)
stops the asking.
Managed means any of these is there, or cannot be looked for:
`managed-settings.json` or the `managed-settings.d/` folder in `/Library/Application Support/ClaudeCode/` on
macOS, `/etc/claude-code/` on Linux and WSL, or `C:\Program Files\ClaudeCode\` on Windows, or on macOS the
managed preferences of the `com.anthropic.claudecode` domain, `/Library/Managed Preferences/com.anthropic.claudecode.plist`
for the device or `/Library/Managed Preferences/<user>/com.anthropic.claudecode.plist` for the user
([where each mechanism stores the policy](https://code.claude.com/docs/en/managed-settings#where-each-mechanism-stores-the-policy)).
None of them is read, only looked for; the per-user folder is the OS user's, not `$USER`'s. Three setups are
not detected, a named gap: server-managed settings, fetched from claude.ai and cached in the profile's
`remote-settings.json`; the Windows registry policies; and, under WSL, Windows managed settings that Claude
Code inherits. A machine managed only through them still gets the direct read and the fallback reply, and a
proxy or login they set is not seen.
There the direct read sends the token straight to Anthropic, past a proxy set only by that policy, while the
fallback reply runs Claude Code, which can use that policy's routing and login.
[Turning the Claude reading off](#turning-the-claude-reading-off) avoids the gap.
The token stays inside that one command process and goes into that one header; it is never printed, written
to a file, or refreshed. The endpoint is not documented for other clients, and whether Anthropic's terms let
another client present Claude Code's login there is not settled;
[Turning the Claude reading off](#turning-the-claude-reading-off) keeps aidrian from sending it at all.
The login is read only from the store of the profile
whose `.claude.json` names the account, so `CLAUDE_SECURESTORAGE_CONFIG_DIR`, when set, must be that
profile's folder, and a profile other than the default never borrows the default login. A relative
`CLAUDE_CONFIG_DIR` or `CLAUDE_SECURESTORAGE_CONFIG_DIR` is refused, since it names another profile in the
reply's own folder than in the caller's. Both checks are made before the fallback reply as well as before the
request: a wait on the direct read is the account's, shared by every profile, so it never lets a reply run
for a store that is not the account's own.
If macOS shows a keychain prompt for this read, answer **Deny**, never **Always Allow**: the refresh then
leaves the keychain alone for a day and takes the reply instead. The read is tested on macOS and Linux;
on Windows it is unverified.

Only when the direct read cannot answer does `refresh` fall back to a short `claude -p` run with the user
settings loaded, whose reply carries the account's windows for the mod to publish, and that costs tokens.
A reading younger than `--max-age` is left alone either way, with `fresh` and `spent: false`: a schedule of
a few minutes therefore reads or spends only when the reading has actually aged out. One machine makes one
refresh at a time: every caller decides under one lock, `~/.cache/aidrian/anthropic-refresh.lock`, and one
that finds it held answers `busy` and spends nothing.
A lock whose process on this host is gone, or that is 180 seconds old on any host sharing this home, is
taken over: a stale lock is moved aside under a name of the caller's own before it is removed, so of two
callers that judge it stale at once the second usually finds the first's new lock and answers `busy`, and a
release moves the lock aside before it checks whose it is. Neither is strictly exclusive: while a live lock is
moved aside and back, a third caller can make its own in the gap. Every publisher of a reading, a
session of the mod and the direct read alike, writes under that reading's own short lock,
`anthropic-limits.<key>.json.lock`, and judges its windows and compares once it holds it: a reading with
no window left, or taken no later than the one on disk, is not written. A publisher held up past the lock's
ten seconds loses it, and its late write can still put an older reading over a newer one.
`show` and `refresh` read the reading of the account the caller's environment is signed in
to, and keep that account's state beside it in `~/.cache/aidrian/anthropic-usage.<key>.json`: only times.
`show` says `state: "state unreadable"` when that file holds a value no refresh wrote, which then counts as none.
`--model` picks the fallback's model, the cheapest that answers by default, since the windows are the
account's and not the model's. Schedule it with whatever this machine already uses for timers; the command
keeps no schedule of its own.

Under the lock the refresh takes the first of these that applies, in this order:

1. The reading of this account is younger than `--max-age`: `fresh`.
2. Claude Code's managed settings are in use (above): nothing is read, sent or run, `unavailable`.
   Otherwise a variable puts another login in place of the saved one: `CLAUDE_CODE_OAUTH_TOKEN`,
   `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`, or a cloud-provider switch, whose run bills that provider
   and never uses the saved login: `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`,
   `CLAUDE_CODE_USE_MANTLE`, `CLAUDE_CODE_USE_ANTHROPIC_AWS` or `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`
   ([the variables](https://code.claude.com/docs/en/env-vars)), set to a non-empty string in the environment or
   in the `env` of the profile's `settings.json`, or a non-empty `apiKeyHelper` there. Nothing is read, sent
   or run: `unavailable`, with the variable and where it was found in `reason`, never its value.
   The login's store is then checked, whichever path reads the account: a store that is not the account file's
   profile, or a relative profile folder (above), answers `unavailable` with no request and no reply.
3. A backoff holds (below): `backoff`.
4. The direct read was sent less than ten minutes ago, by any caller: `floor`. That is the stale line the row
   is dated by, shared by the cockpit, manual runs and schedules, so aidrian sends at most six direct reads an
   hour for one account from every source together.
5. The direct read is sent, unless a proxy variable is set (above),
   or a wait on it or on the keychain holds, and its answer decides: a `200` with
   a window publishes the reading (`refreshed`, `source: "usage"`, free), and a `200` with none answers `none`.
   The windows are judged again under the reading's lock and last just before its rename, and `refreshed` shows
   the windows the write kept, not the ones measured before it.
   The body has to name `five_hour` or `seven_day`, as `null` at least, as the endpoint does for a limit the
   account does not have: one that names neither, `{}` included, is a changed shape (6 below), never `none`.
   A window that is `null` or `{}`, whose `utilization` is `null`, or whose `resets_at` is `null` or missing, as
   Claude Code's own usage schema allows, is a window with nothing to show, not a fault: if no other window
   stands the answer is `none`, with no reply. A reading that cannot be written, such as on a full disk, answers
   `failed` with `reason: "the reading could not be written: <code>"`, and the request still counts. Windows
   that stand and a write that was refused — a newer reading already there, the cache folder is not this user's plain folder, or every window
   reset before the rename — answer `failed` with `reason` starting `the reading was not written`, never `none`,
   and the request counts too.
   A `429` waits its `Retry-After` in whole seconds, or 300 when it gives none or zero, plus 15 minutes, at
   most 75 minutes in all, with no reply. A `403` whose `error.details.error_code` is
   `oauth_not_allowed_for_organization` waits a day with no reply (`no-plan`). Any other `4xx` but `401` and
   `403` waits 30 minutes with no reply. No answer at all, a timeout or a refused certificate answers `failed`,
   with no reply, since the reply would fail the same way. An account that changed while the login was read,
   as a switcher that writes the keychain first makes it, is never sent for, and one that changed while the
   request was in flight drops the answer: either writes nothing and answers `unavailable` with
   `reason: "account changed"`.
6. Otherwise — a proxy variable set,
   no saved login, an expired login or a setup-token, a keychain failure, another `401` or `403`,
   a redirect, a `5xx`, or a changed shape (a body that is not a JSON object or names neither window, a window that is no object, or a
   `utilization` that is missing, not a number, or outside 0-100, or a `resets_at` that does not parse) — the
   fallback reply is taken, and `fallback` in the answer says why. A keychain failure other than no item, a timeout included, which is how
   an unanswered prompt shows, leaves the keychain alone for a day; an answer the read could not use leaves
   the endpoint alone for 30 minutes. A reply that spent and left no newer usable reading — `unwritten`,
   `failed` after it started, or `unreadable` after it — makes every caller on the machine signed in to that
   account answer `quiet` for the next half hour. A `settings.json` that is there and cannot be read stops the
   fallback, since the run loads it, with `reason: "settings.json cannot be read"`, and the direct read too,
   since its `env` may set a proxy: nothing is read, sent or run.
   A run that never started, such as `claude` refusing to spawn with
   `ENOENT` or `EACCES`, answers `failed` with `spent: false` and buys no quiet. A run whose output passed its
   buffer started and spent its reply, so it answers `failed` with `spent: true` and buys the quiet.

Every request counts toward the floor whatever its answer. The budget is shared with anything else on this
machine that reads the same endpoint for the same account, such as cswap: aidrian's six an hour can add to a
`429` that then holds that tool back too; [Turning the Claude reading off](#turning-the-claude-reading-off)
takes aidrian's share away.

Each wait is a time in the account's state file: the `429` backoff (`until`), the no-plan day (`until` and
`noPlanUntil`), another `4xx`'s 30 minutes (`until`), the keychain's day (`keychainUntil`), the direct read's
30 minutes (`directUntil`) and the fallback's half-hour quiet (`fallbackUntil`). Deleting the state files,
`rm ~/.cache/aidrian/anthropic-usage.*.json`, clears every one of them at once; a value more than a day ahead
reads as none. A plan renewed after a `no-plan` answer therefore takes effect within a day, or at once after
that delete.

What it answers, and what each answer is worth. The command exits 0 for `read`, `none`, `fresh`,
`refreshed`, `busy`, `backoff`, `floor` and `quiet`, and 1 for every other answer. `spent` says whether a reply
was paid for, which only the fallback can do:

| Answer | Spent | Exit | What it says |
| --- | --- | --- | --- |
| `read`, `none` | no | 0 | `show`: the reading on disk and its age, or that there is none. From `refresh`, `none` is a direct read that answered no window that stands |
| `fresh` | no | 0 | younger than `--max-age`; nothing was read, run or spent |
| `busy` | no | 0 | another refresh on this machine holds the lock; nothing was read or run |
| `backoff` | no | 0 | a `429`, a no-plan refusal or another `4xx` holds the direct read off, and `reason` names until when; nothing is asked and no reply taken |
| `floor` | no | 0 | the direct read was sent less than ten minutes ago, by any caller; nothing was read or run |
| `quiet` | no | 0 | a reply in the last half hour spent and left no newer usable reading; nothing was run, and `reason` names when the quiet ends |
| `refreshed` | no, or yes | 0 | the exchange now holds a newer reading: from the direct read with `source: "usage"` and nothing spent, or from the reply with `source: "reply"` and one reply spent. The file is shared, so after a reply this says a newer reading is there, not who took it |
| `no-plan` | no | 1 | the endpoint refused the organization's plan; nothing is asked and no reply taken for a day, and the row says `no plan` meanwhile |
| `unwritten` | yes | 1 | the reply was made and no newer usable reading was found afterwards. The usual cause is a run without the mod, but the shared file cannot establish a cause: a reading can also be replaced, removed, or expire while a run is in flight |
| `unavailable` | no | 1 | nothing was read or run: the signed-in Claude account cannot be read from `.claude.json` (the reason names which read failed), another login is set (rule 2), the login's store is not that account's profile (`credential store differs from account file`), a profile folder is relative (`CLAUDE_CONFIG_DIR is not an absolute path`), the login changed during the read (`account changed`), `settings.json` cannot be read, the cache folder `~/.cache/aidrian` or the run folder is not this user's plain folder, the lock cannot be made for any reason but another holder (the reason names the error, such as `EACCES`), or no checked `claude` or `node` outside this checkout |
| `unreadable` | no, or yes after a reply | 1 | the file is there and holds no reading this can use — a link, another user's file or one with a second name (which the cockpit shows as no reading either), unopenable, not JSON, not a reading, not windows, or taken in the future. Not the same as none: a schedule that cannot tell them apart keeps buying runs that can never land |
| `failed` | no, or yes | 1 | the direct read got no answer, another `4xx`, or windows it could not write (all free); or the reply failed, wrote more output than its buffer holds, or gave no reply inside its timeout (all spent); or it never started, as `reason` names with the spawn error such as `ENOENT`, with nothing spent |

The run is capped at one turn: print mode otherwise runs as many as it is asked for, and a `Stop` hook of
this machine's own can ask for another, so a reading could cost any number of replies. A timeout ends a
run that does not answer. The run inherits the caller's credentials, so the executable is chosen the way
the cockpit chooses Codex — an absolute PATH entry, outside the checkout this is called from, owned by
this user and writable by nobody else, and it is given a PATH with every folder of that checkout taken
out, since the mod inside the run looks up node against that PATH while judging the lookup against the
run's own folder, which vouches for nothing. Without a checked `node` nothing is run at all, since the
publication it exists for could not happen. The fence is by folder rather than by resolved executable: a
PATH of checked executables alone cannot authenticate, because the host reads its credentials through
tools of the system's own — on macOS `/usr/bin/security` for the keychain — and such a run answers
`Not logged in` and measures nothing.

Every run happens in one fixed folder, `aidrian-limits-run-<uid>` in the system's temporary folder
(`$TMPDIR` on macOS, `/tmp` on Linux), with `--no-session-persistence`. The uid in its name keeps users
apart where the temporary folder is shared; a link there, or another user's folder, answers `unavailable`.
The run folder, and the cache folder that holds the lock and the state, are made owner-only, and a refresh
takes the group's and everyone's access away from one that already had it. The run folder stays out of
the home folder on purpose: the mod inside the run fences the node it publishes with against the run's
folder and the repository root above it, so under a home folder that is a git repository, such as a
dotfiles checkout, every node installed under it would be fenced out, and each run would spend a reply and
publish nothing. Claude Code keeps a `projects/` entry for each folder it runs in, and earlier versions
ran each reading in a new temporary folder, so each one left an entry ending in `-aidrian-limits-` and the
six random letters and digits of that folder. A run with `--no-session-persistence` kept no entry at all
when read live on Claude Code 2.1.358 on 2027-01-01; a run in the fixed folder would keep one at most. The
lock is what makes one folder safe to share. The command removes nothing inside the projects folder; this
removes the old entries, the first name those from the macOS temporary folder (`/var/folders/…/T`), the
second those from `/tmp` on Linux:

```sh
c='[A-Za-z0-9]'; six="$c$c$c$c$c$c"
find "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" -maxdepth 1 -type d \
  \( -name "*-T-aidrian-limits-$six" -o -name "*-tmp-aidrian-limits-$six" \) -exec rm -rf {} +
```

Each of the six is a letter or a digit, as the temporary folder's were, so the entry of the fixed folder
(`…-aidrian-limits-run-<uid>`), if Claude Code ever keeps one, never matches: its `-` is no letter or digit.

#### Turning the Claude reading off

`claudeLimits: false`, or no `claudeLimits` line at all, stops the cockpit starting new refreshes.
It does not cancel a refresh already running, which finishes: while the cockpit is open it ends one it started
after 150 seconds at most, and every refresh ends its fallback reply after 120, so wait until no
`aidrian limits refresh` process, nor the `claude -p` run it started, is left.
`aidrian limits refresh` run by hand, or on a schedule such as a timer or cron, runs whatever `claudeLimits` says,
so stop those runs and remove those schedules too.
Only with all three, the setting off, no run by hand or on a schedule, and no refresh still running, does aidrian
neither read nor send Claude Code's saved login, nor spend a reply.
That also removes aidrian's share of the usage budget it shares with any other tool that reads the same endpoint
for the same account, such as cswap.

### Cockpit commands and views

In a session, open the command palette with Ctrl+P and search for `Aidrian`: **Aidrian: Toggle sidebar
section** hides and restores it, **Aidrian: Refresh cockpit** reads everything again, and
**Aidrian: Open cockpit**, or `/cockpit`, opens the scrollable panel, which the sidebar section stands
down for while it is open. While it is open, `j` and `k`, or Down and Up, scroll it a fifth of a window,
Page Down and Page Up half a window, and Home and End to its ends — the keys OpenCode's own scrollbar
answers, which the panel binds for itself because its box is never the focused one. Every cockpit action is
one such command in one global keymap layer, so the
keyboard alone reaches all of them. One **Refresh cockpit** restarts every read the cockpit makes — the
limit reads, the snapshot read, the context breakdown read and the [knowledge index](#context-meter-and-provider-usage)
behind the `Knowledge` row — so none of them is left behind on a stale answer.
The sidebar shows up to three open changes, with failures and known merge conflicts first. `⚠ conflict` is shown separately from the check counts.
Both views use the terminal theme to highlight the linked branch, ticket keys, running agents and check results.
The state label uses green for open, blue for merged, and muted text for draft and closed.
Check results are coloured separately and their symbols remain visible without colour. Stale results are muted.
For GitHub Actions, a cancelled job is left out of the failure count when the snapshot sees a later
success for the same job, workflow, and event on the same commit.
The panel includes closed changes, titles and review information. A refresh reads the snapshot again;
the snapshot's forge cache still applies. If a refresh fails, the mounted view keeps its last results
muted and marked `Snapshot stale` until a successful read. Changing root session, directory or snapshot
settings clears them, as does losing local access. A mounted view refreshes every minute by default.
Partial and stale results are marked. Remove the entry to uninstall.

<a id="the-cockpits-plan-row"></a>One row shows the session's own [local plan](../handoff.md#plan-progress): the phase word the plan's own fields give,
then the measure that phase calls for, as `📋 Plan: implementing · 2/4 complete`
([What the row shows behind the phase word](../handoff.md#the-plan-row)). It counts the slices
**marked** complete, never work left or an estimate of it, since what a slice holds is what the session that marked it
declared. Where the phase forces the fraction the measure is something else: `📋 Plan: not started · 4 slices` and
`📋 Plan: done · 4 slices` show the task's size — though a `done` plan whose completed count is below its total keeps
`📋 Plan: done · 1/2 complete`, since there the phase forces nothing and the fraction is the one place the discrepancy
shows — and `📋 Plan: in review · round 2 · 3 open` shows this machine's
[review record](../review.md) for the newest open pull request the session's ledger names, its round and the one fact of
its stage — `3 open`, `1 owed`, `head moved`, `stopped`, or `reviewed`. That measure shows only where the snapshot
proved that pull request is this plan's own work: its head branch is the branch of the checkout the plan resolved to,
in the repository that checkout fetches from ([The tie](../handoff.md#the-tie)).
A session working on one plan can have touched another task's pull request, and another task's review is no measure of
this one; a branch name alone is no proof either, since another repository, or a fork, can carry a branch of that name.
Where no round was read, or nothing tied the two, the row falls back
to `📋 Plan: in review · 4/4 complete` and shows no round and no finding count.
The measure never shows without the phase word. A plan with no slice shows the phase word
alone, and a phase the snapshot could not name shows no row at all, so no measure ever stands by itself.
A child session [marks a plan under its own id](#session-ids), so the cockpit passes the root's family to the snapshot
as `--member` ids ([The snapshot](../handoff.md#the-snapshot)): the sessions the TUI has loaded for that root, the root
left out, at most 64. Past 64 the most recently created survive, by each session's created time as the TUI holds it,
and a session whose time it has not loaded goes after them: the family lists sessions in the order the TUI remembered
them, newest first from a load of the children and newest last for a child started after it (read in OpenCode 2.7.0's
bundled TUI), so neither end of that list is the newest. A plan a child marked then shows on its root's row, in one group with the root's own marks,
which the root's checkout and worktrees come before. The list is read at each refresh and is not part of what clears the rows, so a family
that grows keeps the rows shown and the poll running. The first poll starts inside the view's reactive effect, so the
list is read untracked there, and a child the TUI loads meanwhile waits for the next poll rather than restarting this one.
A child the TUI has not loaded is not passed, and its mark
shows nowhere until it is. A session resumed by hand from a brief has no handoff parent here, so after a handoff it
shows none of the earlier family's marked plans, including those only its loaded children marked, until a session of the
new family marks one. Two live plans marked in one family show no row, with `progress` under
"Unavailable or partial". Verified by `node --test` (`test/opencode-cockpit.test.mjs`), not live.
The panel adds, under the row, the full sentence the compact row has no room for,
`2 of 4 slices marked complete (50%)` — the one place any surface shows a percentage, and none for a plan whose own
status is already `complete`, which shows `4 of 4 slices marked complete`: finished plans are kept as the durable
record, so a `100%` of one would read as a live task that has just finished. Under it, where a record was read,
`acme/notes#1348 · round 2 · this working copy's cap 10 · fix_required · 1 owed · this machine's record`: which pull
request the round belongs to, **by repository and number**, since a number alone names a different pull request in
every repository; the round on its own; the cap named for where it was read; the exact outcome word the stage folds;
the owed count; and whose record it is, since under `review.record: "comment"` the authoritative copy lives in a
comment the snapshot does not read. Where nothing tied that pull request to this plan, so the compact row kept its
fraction, this line is the whole of what the panel says about the review, which is why it names what it belongs to.
Where the forge refused to answer for that pull request again, `head not re-read` comes before the numbers: every one
of them was read against the last answer's head, and the compact row answers the same uncertainty by going quiet
([Review stage](../handoff.md#review-stage)). The cap is **never** written as a denominator of the round: it is this working
copy's `github.maxReviewRounds`, while the review engine takes the cap from the base branch and can lift it with
`github.extraRounds` and with granted rounds, so a valid review can stand at round 4 under a configured 3, and
`round 4 of 3` would read as a broken count rather than as the two independent numbers it is.
The plan's own file name follows, as today.
No row appears when no plan resolved, which is most sessions, and that is
no failure; a plan that is there but could not be read names `progress` in `Unavailable or partial` instead. Turn the
row off with **Plan progress** in **Aidrian: Configure cockpit**, where it is on until a person turns it off: the
review data has no row of its own, so that one key turns the whole row off.

Use only with local servers in trusted projects. CLI plugins also run on remote connections and the cockpit
cannot distinguish a remote directory without a workspace ID from a local one with the same path.
The snapshot requires a root session without a workspace ID in the terminal launch directory.
Provider limit reads apply the same check to the displayed session.
Launch from the desired checkout or subdirectory. Losing that directory clears the rows and stops polling.

Across the locations of criterion 16, what each answers for is read where it is consumed, in
`test/opencode-checkout-locations.test.mjs`. The repository root, a subdirectory of it and a linked worktree are one
project, so one saved project default is in force in all three, and moving the project folder with `.aidrian.json`
inside the same root keeps it. A project below the root and an unrelated checkout are other projects, so each falls
back to the personal default. Model assignments and the cockpit's own settings are keyed by launch directory, not by
identity, so a linked worktree inherits neither from the main checkout. Where the pointer, `.aidrian.json`, or this
machine's own `.aidrian.local.json` is there but could not be read, the identity read refuses for either, since a
default saved for settings that are not in force is no project default. The
[snapshot](../handoff.md#the-snapshot) goes by which file it was: for the pointer it names every section in `errors`,
rather than reporting the default folder's ledger as the project's, and for this machine's file it names `decisions`
alone, the one section that file feeds. The sidebar shows those names as `Unavailable or partial`. A worktree removed
under a running session reads as the pointer does: the parent checkout's project is not that folder's answer.
`atLaunchDirectory` already refuses a removed directory before the cockpit asks
(`test/opencode-cockpit-location.test.mjs`); the snapshot refuses it for callers that do not, such as a status line.
Live checks on OpenCode 2.6.6 covered the local sidebar, project counts, partial data and opening the panel.
On macOS, `node scripts/opencode-running-agents-proof.mjs` runs a disposable standalone terminal against
a loopback model. With the root selected and the child response held, the plugin's own event records hold the
root with one running background child, `Run WORKER`. After release, the root received the completed result and
both sessions went idle. The current probe paces that release on `Running agents · 1` and a spinner beside `Run WORKER` reaching
accumulated terminal output; whether one frame held both rows is **not read**, and that output cannot show
whether the row disappeared either.
Populated change lists have fixture coverage.

`node scripts/opencode-running-agents-proof.mjs --concurrent` holds two background children of one root
at once in the same disposable 140-column terminal. On 2.6.7 the list the rows render from, read in the
terminal through the cockpit's own `agentRows` and `agentModel`, rose to both children and then fell to one
and to none as each reply was released; every row it held was a running descendant of that root. The probe
now waits on `Running agents · 2` and spinners beside `Run ALPHA` and `Run BETA` reaching accumulated output before it releases
the first reply; that one frame carried the heading and both rows is **not read**. Neither held
child had a model or effort line, since neither had replied and OpenCode leaves a background child's own
selection unset until it does. A terminal redraws a count that falls from 2 to 1 as the changed cell alone,
so the fall is read in that list and not in accumulated output, as for a row disappearing.

Terminal width is a hand reading. The reading above is at 140 columns. At 100 columns, read from
the terminal's own output with the children still held, OpenCode mounts no sidebar at all: none of the
cockpit's sidebar section is visible, and of the cockpit only its prompt-footer `no named profile` label
remains, beside OpenCode's own `↓1 subagent` status.

Whether the section comes back on the way out of a narrow terminal **is read**, by
`node scripts/opencode-sidebar-resize-proof.mjs`, from the rendered cells rather than the bytes written to them.
On OpenCode 2.6.7, in a disposable 42-row standalone terminal sized to 140, then 100, then 140 columns, with one
empty root selected and no prompt sent, the cockpit's own `Aidrian` heading is on screen at 140, no frame holds it
at 100, and it is painted again on the way back to 140 beside `Local snapshot unavailable` and `Cache · TTL unknown`.
That run holds no children, so of the 100-column state above it reads the cockpit half alone, and agrees with it from
the cells: the only cockpit text left at 100 is the footer's `no named profile`. OpenCode's own `↓1 subagent` status
is no part of this reading.

Two scopes belong to the absence at 100, and to anything argued from it: it is the settle window after the resize,
and it is a terminal that blanks revealed columns rather than reflowing them. What the reading tests is OpenCode
remounting a `sidebar.content` slot on a widening, not a decision of this plugin's; every per-mount owner the
section has is constructed inside the component body, so a remount gets fresh state and no disposed mount can
poison a later one.

Searching accumulated output for that heading is no reading of it in either direction, which is why this one is
taken from the cells: the driver's stripped-stream matcher joins runs painted on different rows once the escapes
are gone, so a multi-word heading such as `Running agents · 1` is not there to match even when the screen was
right, and a section that did not return cannot be told from one redrawn as the few cells that changed.

The criterion's remaining clauses, beside those terminal widths and the concurrent children above:

| Clause | Where the plugin holds it |
|---|---|
| Keyboard navigation | `test/opencode-cockpit.test.mjs`. Every cockpit action is one palette command in one global keymap layer, with `/cockpit` as the panel's slash name and the sidebar section standing down while the panel is open, and this page names each command title, so a renamed command fails against the page that tells a person to press it. Navigating the dialogs by key is read live by `scripts/opencode-coordinator-start-proof.mjs`, which confirms with scripted keys and navigates back, and by `scripts/opencode-attended-proof.mjs --manual`. The panel **scrolls from the keyboard**, and that is read by `node scripts/opencode-cockpit-scroll-proof.mjs`. Its `scrollbox` is never the focused renderable — `pane.focus.right` focuses the host's own `session-panel` box — so the panel does not wait to be focused: the plugin's one global layer carries eight scroll commands beside its palette commands, each with an `id`, a string `bind` and an `enabled` predicate that holds it to the panel being open, and each calling the same `scrollBy` with the same amount and unit as OpenCode's own scrollbar handler. It binds the eight keys that handler binds, `left`/`h`, `right`/`l`, `up`/`k`, `down`/`j`, `pageup`, `pagedown`, `home` and `end`, rather than the three its diff panel names, because a plugin's command table inherits nothing the host binds to that scrollbar later. The two horizontal keys are bound and inert, as the host's own handler is on a vertical bar: it answers them only while the bar is horizontal, and this box scrolls vertically alone. Setting `focused` on the scrollbox is **not** the route, and is the one route this page used to name first: on 2.6.7 that prop is an imperative, not a declaration — it calls `focus()` at mount, the scrollbox is focusable by default, and the host's `changeFocus` blurs whatever held focus, so it would seize the keyboard the instant the panel mounted and blur whatever held it. That cost is read from the host's own code and not from a run, since the route was never taken. On OpenCode 2.6.7, in a disposable 42-row 140-column standalone terminal with one empty root, 24 empty children and the panel open, the panel painted its first rows beneath its own `Agents · 24` heading; `j` then painted and left `ScrollRow01` behind, `pagedown` carried the view to `ScrollRow08`–`ScrollRow13` and is read for `ScrollRow11`, which sits mid-range so a row of drift either way still holds, and `end` brought `ScrollRow16`–`ScrollRow24` and the panel's own bottom into the cells, where no earlier reading of this surface had ever put `ScrollRow24`. `j` claims least of the three and is read only for painting and for leaving the first row behind: a fifth of a viewport shifts each row title by two rows and the renderer repaints only the digits that differ, so that segment's grid holds no row title whole. `ctrl+p` painted the palette's `Search commands` before those keys and again after them, so the keys were reaching a live program; `command.palette.show` is a global binding that fires whatever the panel is doing, so it is dismissing that last palette that reads the panel itself, still open and still on `ScrollRow24` rather than back where it opened. Nothing the run pressed moved anything else there: `PromptKeys`, ten keys the panel binds nothing to, and `h`, which its own command declines, each wrote no byte at all. **That silence is the host's and not the panel's**, and the same run against the plugin without these commands records it: with a session panel open, OpenCode 2.6.7 gave no key the run pressed to the prompt, on either plugin. What that is evidence of is bounded by the run's control. The run presses its first keys **before** the panel exists, where the prompt does answer: it typed `PromptKeys` and then, as the eleventh press, the `j` this panel binds, and the prompt read `PromptKeysj`. So the silence is not this harness failing to deliver a key — but one state is not every state, and the run does not establish that no route reaches a prompt under an open panel. The word and that key go in one step because they must: each step is read on its own grid and the renderer repaints only the cell that changed, so a `j` pressed in a step of its own reads as a lone `j` and says nothing about where it landed. The closed-panel steps are where these bindings would do damage in any case, because the layer carrying them is live in every ordinary session: a `j` swallowed there, where a letter is not, would be a suppression that had stopped working. The chain that suppresses it is the host's own, at 2.6.7's `registerCommandFields({enabled(...)})` (:163631973), which turns a command's `enabled` into `activeWhen`; a false condition then keeps the command out of the active view `Us` builds, where each one must pass `matchesConditions` (:163566446), so `getResolvedCommandChain` yields no entry and `runBinding` returns `!1` (:163584652), and the dispatcher's `binding-reject` path continues to the next candidate instead of consuming the key (:163605736). The host gates its own `pane.focus.left` the same way (:166245817). The reader needed no extension: a scroll is the first paint of this surface that could have used a sequence it refuses by name, and the recording holds no `CSI r`, no `CSI S` or `CSI T`, no `CSI L` or `CSI M`, and no `ESC M`. |
| Refresh | `test/opencode-cockpit.test.mjs`. **Aidrian: Refresh cockpit** raises one signal, and every read in the cockpit takes it. The places that take it are compared as a set rather than a count, so one added or dropped is named rather than silently absorbed; a read that never asks for the signal at all is invisible to that comparison, since no check can decide what counts as a read. The reads themselves are held against the 15-second deadline, late and superseded readings, a disposed mount, a retained reading and the two-minute poll. |
| Saved preferences and removal | `test/opencode-settings.test.mjs`. Only **Save changes** writes: **Cancel**, an abandoned field prompt and leaving the list with no choice write nothing. **Restore inherited settings** empties the saved object, and the next edit then starts from what `cli.json` inherits rather than from the built-in default, so one toggle turns a section the CLI disabled back on. |
| Disabled reads | `test/opencode-settings.test.mjs` and `test/subscription-meters.test.mjs`. `enabled: false` yields no totals, no pins and no rows and starts no request, not even a provider lookup for a previously active Codex or Claude source; `goLimits: false`, and `codexLimits: false` beside a `codexBinary`, each stop their own read; and a mounted refresh whose provider usage is turned off clears its rows and stops polling. |
| Expired account information | `test/subscription-meters.test.mjs`. `readingState` decides when a reading is stale or has nothing left to meter; `providerGroups` holds what the row then shows. A stale reading keeps its row and utilization colours, explicitly dated as stale; a reading whose last window has reset keeps it on the age alone; only a source that has answered nothing at all, and only once its first read has finished, says `No account limit reading`, falling back to the catalogue's provider name. A provider with neither spending, a window nor an age leaves the sidebar instead of showing an empty group. |

### Built-in context caps

OpenCode ships two server plugins that rewrite a model's window in the catalog before any consumer reads it,
the cockpit included. On 2.6.7 they are `opencode.provider.claude-context-caps` and `opencode.provider.openai-context-caps`.

A model's **window** below is OpenCode's own: `limit.input` capped at `limit.context`, or whichever of the two is set
alone. Both plugins compare against that window, and a model already at or below the cap is left untouched.

- **Claude.** A model whose `family` starts with `claude`, under every provider, a Claude Agent subscription included,
  is held to a window of 432,000, written to `limit.context`. The plugin's own source comment calls this a cost
  default, not a capability limit: a model with a 1M window accepts all of it, but each step resends the whole
  conversation, so a session grown to 850,000 tokens pays about twice the context per step that one compacted near
  367,200 does. A window already at or below 432,000 is skipped, so Opus 4.6 at 200,000 is untouched, and so is a
  listing with a 1M context whose `limit.input` is 200,000, because the window is the smaller of the two.
- **OpenAI.** Codex's own ceilings, 272,000 or 500,000, apply on the `openai` provider when the credential is a
  recognised ChatGPT sign-in, or when the model ID matches `gpt-<n>[.<n>]-sol` or `-terra`. The ID read is the upstream
  `modelID` before the local alias. The value is 272,000 for an `-astra` ID and for anything before 6.1, 500,000 from
  6.1 on, and 500,000 for an ID with no parseable GPT version. Every other `gpt` listing, under any provider, is
  instead held to the smallest cost tier that raises any price, when it has one, which is why OpenCode's own tests
  leave a direct-API `gpt-4.1` alone and cap an OpenRouter listing of Sol at 272,000. A model counts as GPT here by its
  `family`, its local ID or its upstream `modelID`, so a listing with no family is capped on its ID alone. Whichever
  figure applies, the plugin writes nothing when the model's window is already at or below it; otherwise it sets
  `limit.input` to that figure and `limit.context` to `min(existing context, input + output)`, so a model with a
  600,000 context and 128,000 output keeps its 600,000 while gaining a 500,000 input ceiling. A catalog with no context
  at all counts as unbounded, so the context becomes the input plus the output.

Because the window is `min(input, context)`, the two limits are not interchangeable. Auto-compaction then keeps part of
that window free and starts at the rest. Under the default `compaction.buffer` of 15%, the reserve on 2.6.7 is the
larger of that share and 16,000 tokens, with the floor applying only to a window of 32,000 or more: a 1M window
compacts at 850,000, a 64,000 one at 48,000 on the floor, and a 16,000 one at 13,600 on the share alone. So capping
Claude to 432,000 is what puts a Claude session's compaction at 367,200, and a 272,000 input ceiling puts a GPT
session's at 231,200. These are the default-buffer figures; a `compaction.buffer` in config takes effect only where it
resolves to fewer tokens than the window.

The `plugins` entry that removes a server plugin belongs in the server's own `opencode.json` or `opencode.jsonc`, user
or project scope, not in the cockpit's `cli.json`: `"-opencode.provider.claude-context-caps"`. A per-model override
under `providers.<provider>.models.<id>.limit` applies after the plugin, but it covers that one ID and not its sibling
aliases, so pinning `claude-opus-5` leaves `claude-agent/opus`, the alias a [named profile](#named-model-profiles) may
select, capped. An override has to set the limit the window actually comes from: OpenCode's own guide says that raising
`limit.context` alone leaves the window at the catalog's input limit, so set `limit.input` too, or compaction does not
move.

A user-scope removal is a **default, not a guarantee**. Plugin arrays from every applicable config file apply from
lowest to highest precedence, user then project then `.opencode`, and the entries are processed in order, so a later ID
re-enables a plugin: a project that names `opencode.provider.claude-context-caps` after the user-scope `-` entry gets
the cap back. Where it does hold, it holds for every project that configuration serves, which is wider than one project
and narrower than the account: it lives in one machine's OpenCode configuration, so another machine signed in to the
same account keeps its own setting. How far it moves a given model then depends on that model's own window: from 367,200 to 850,000
for a model whose window is 1M, with `compaction.auto` on and the default buffer, and not at all for a model the plugin
never capped, such as Opus 4.6 at 200,000.

**What the cockpit shows.** The [Context meter](#context-meter-and-provider-usage) reads `limit.context`, which is not
always the window OpenCode resolves: for a capped `gpt` model the smaller `limit.input` is, so `gpt-6.3-astra` shows
400,000 where OpenCode works to 272,000. The percentage follows that denominator, so a measured reply of 231,200 tokens
reads 58% rather than 85%. It is not a countdown to compaction either way: the gauge shows the last measured reply,
while OpenCode compacts on its estimate of the next request, which adds everything since. A capped Claude session shows
432,000, where the two figures agree, against the 1,000,000 Claude Code shows for the same model.

Neither plugin records that it acted. Each writes numbers into `limit` and nothing else, and a model's `limit` takes
only `context`, `input` and `output`, so there is nowhere in the catalog for an origin to live and no consumer can ask
which window was rewritten or what it was before. The cockpit therefore reports a **match of values, not a cause**, and
names the figure that matched whenever it is not the one on display. A `claude` family at exactly 432,000 matches on
the context figure the row already shows:

```
1K / 432K tokens · 431K free · matches OpenCode's cap
```

An OpenAI-capped model matches on `limit.input`, a 272,000 or 500,000 ceiling with the context no higher than that
input plus the output. The row's denominator stays the context limit, so the badge carries the input figure, which
otherwise appears nowhere:

```
231.2K / 400K tokens · 168.8K free · matches OpenCode's 272K input cap
```

Read either as what it says. The same figures arise two other ways that the label cannot tell apart: a model whose own
window is already exactly 432,000, which the plugin skips, and an operator override that uses these numbers with the
plugin removed.

A cap taken from a cost tier rather than a Codex ceiling matches only where the tier lands on 272,000 or 500,000, which
the OpenRouter Sol listing above does. A tier of any other size goes unlabelled, since no figure identifies it. The
equality alone is not usable as a signal either, because an uncapped GPT catalog window satisfies it too, at 922,000
input plus 128,000 output for 1,050,000 of context, so only the two ceilings count.

Verified against `/opt/homebrew/bin/opencode` 2.6.7 with the Claude plugin removed at user scope and the OpenAI one
left in place. `opencode api model.list` reported `claude-agent/opus` and `claude-agent/claude-opus-5` at
`{'context': 1000000, 'output': 0}` and `claude-agent/claude-opus-4-6` at `{'context': 200000, 'output': 0}`, no model
at 432,000, and the OpenAI ceilings on every capped `gpt`:

```
openai gpt-6.3-astra gpt-astra {'context': 400000, 'input': 272000, 'output': 128000}
openai gpt-6.2-sol   gpt-sol   {'context': 628000, 'input': 500000, 'output': 128000}
```

Of 89 models, 20 had `context` exactly `input + output`, and the three outside the `gpt` families carried inputs of
983,040, 1,048,576 and 160,000, none of them a ceiling. Whether the ChatGPT endpoint accepts more than Codex's
ceilings is unverified, so nothing here removes the OpenAI plugin: lifting that cap without an empirical check risks
hard request failures instead of earlier compaction.

## What measures a session on OpenCode

`aidrian report sessions` records **no row for an OpenCode session**, and two independent facts say so in code:

- The `SessionEnd` payload the bridge sends carries `hook_event_name`, the mark, `session_id` and `cwd`, and no
  `transcript_path` (`opencode/bridge.mjs` `endSteps`). `hook-session-end.mjs` returns before it starts the detached
  worker without one, and `sessionRow` reads the whole session's usage from that path alone.
- `SessionEnd` runs on `session.deleted` and on nothing else ([Session end](#session-end)), so a session that merely
  ends reaches the worker never, deleted or not.

The **missing input** is a per-session usage record the host keeps where a process can read it *after the session has
closed*. OpenCode keeps one, but only behind its running server: `GET /api/session/{id}/message` and `Session.Info`,
reachable from a loaded plugin that holds a client, or from any process of the account while the session is still
there ([the service's message route](#the-running-services-message-route)), but not from a detached worker started by a
hook once the session is gone: the route answers 404 for an id the service does not hold, and `SessionEnd` runs on
`session.deleted`, so the record this row needs is the one that has stopped being there by the time anything reads it.
`capabilities.transcripts: false` on this host records exactly that absence, and is why no cost is estimated for
its sessions and why its models carry no price table. The sessions view names the host rather than reporting its
sessions as none ([Sessions](../dispatch-log.md#sessions)).

So the figures that exist for an OpenCode session are the ones a loaded plugin reads, and they reconcile among
themselves alone:

| Figure | Source | Scope |
| --- | --- | --- |
| Cockpit **Session tokens** (`meter.mjs` `sessionTokenLabel`) | `Session.Info.tokens`, through `usage` (`profile-outcomes.mjs`) | One session's own replies, cumulative; no descendants |
| **Profile outcomes** tokens and cost (`profile-outcomes.mjs` `describe`) | The same `usage`, on the same counters | One root or one direct child, per named profile |
| Cockpit **Provider usage** (`subscriptions.mjs` `accumulate`) | The same `usage`, per loaded reply | Loaded replies before each revert boundary, the family in family mode; the row shows what the session spent at that provider and no token count |
| Cockpit **Context** meter (`meter.mjs` `contextUsage`) | The message list's last measured reply | One turn: prompt plus output and reasoning, matching OpenCode's own meter |
| Cockpit **Context breakdown** rows (`meter.mjs` `contextBreakdown`) | OpenCode's experimental context-usage reading for the session a view shows | Shares of that reading's own estimate of the context in use, never of the model window; every stored turn, with no revert boundary |
| **Aidrian: Estimate handoff cost** (`handoff-estimate.mjs`) | `GET …/message`, projected by `opencode-transcript.mjs`, then `aggregateUsage` and `sessionUsage` | One idle root; the readers `aidrian report` and the Stop hook use on a host with transcripts |
| `aidrian report sessions` | The dispatch log's `session` rows | No OpenCode session writes one, and the view names the host rather than counting its sessions as none |
| `aidrian report agents` | The dispatch log's `stop` rows, from `child_token_total` with [session guards](#optional-session-guards) on | One child session's cumulative tokens, the only durable record of them; tokens only, no price implied |

What must agree, and is pinned by a test: the three readers of `Session.Info` are one function, `usage`, and it keeps
the shapes the host distinguishes. The host gives three cases, and tells only two of them apart:

| Case | What the host reports | What the reader gives |
| --- | --- | --- |
| A model with no price | `cost: 0` | `cost: 0`, marked unpriced |
| A cost field absent or unusable | `cost` undefined, or not a finite number | `cost: null`, unknown |
| A run that genuinely cost nothing | `cost: 0` | `cost: 0`, marked unpriced |

The first and the third are one shape. Neither the session nor the reply carries a price, and the model catalog that
does is held by no reader of these counters, so the magnitude cannot tell them apart. A reported zero is therefore kept
as a zero, because the host reported it, and marked by `unpricedCost`, because it buys no comparison: provider usage
leaves it out of its sum and says `partial`, and a profile outcome carries `costPartial: true` beside it. Collapsing the
zero into `null` would lose the distinction the live counters proof pins
(`scripts/opencode-tui-history-proof.mjs` `verifyCounters`, whose unpriced loopback model reported exactly that zero);
reporting it as money would read as a free run. Before this, provider usage applied the rule at its call site alone and
profile outcomes reported the zero as a measured `$0`.

What does not agree, by design, and is not a defect:

- The Context meter counts output and reasoning on top of the prompt, because it mirrors OpenCode's own turn meter.
  The handoff estimate's `Context tokens` counts the prompt alone, because that is what the next call pays for and what
  the [session-length reminder](../handoff.md) and its ceiling are measured in. The same session shows two figures.
- The handoff estimate's `Defaults:` line is the plugin's `BRIEF_CALLS` and `RESUME_TOKENS`, not the project's resolved
  `session.handoff.resumeTokens`: the cockpit reads no project config, and `aidrian session snapshot` runs here without
  `--transcript`, so its `handoff` section, which does resolve them, is null. A project that set its own B gets a ratio
  and a break-even from the defaults; the line says `Defaults` for that reason.
- `$X spent` and `$Y subagents` come from the host's own `sessions.cost`, a fourth source, and include reverted turns
  that `Session tokens` and the Context meter leave out.
- **Session tokens** counts compaction summaries in its total; the handoff estimate's token counts exclude them, and
  child sessions with them. A session that has compacted therefore shows a larger cockpit total than the estimate's
  counts, by the summaries' tokens, and neither figure is the other's corrected version: the cockpit answers what this
  session has used, the estimate what resuming it would cost.

**What nothing here measures.** A root session's cost, a child session's cost, and a session's usage after a fork, a revert
or an applied profile have no source of truth on this host, and each surface says so rather than showing a figure.
No reader of these counters holds a price table, so nothing here prices a root's own replies, and every dollar amount the
cockpit shows is the host's own reported cost passed through. `child_token_total` is a token count that prices nothing, so
`aidrian report --json` returns `cost_usd: null` for a run measured by it alone, never `0`, and a per-child cost derived
from that count would be invented. `Session tokens` hides its line on a fork or an active revert, provider usage stops at
each revert boundary, and the breakdown's reading applies no boundary at all, so no surface reports what a resumed, forked
or reverted session has used, and adding two of these figures counts the same replies twice instead of totalling a session.
<!-- aidrian:decision id=opencode-usage-reconciliation status=confirmed class=product-behaviour domain=product date=2026-12-26 pr=1292 -->
<!-- aidrian:decision-new id=opencode-usage-reconciliation text="**What nothing here measures.** A root session's cost, a child session's cost, and a session's usage after a fork, a revert\n" -->
<!-- aidrian:decision-new id=opencode-usage-reconciliation text="or an applied profile have no source of truth on this host, and each surface says so rather than showing a figure.\n" -->
<!-- aidrian:decision-new id=opencode-usage-reconciliation text="No reader of these counters holds a price table, so nothing here prices a root's own replies, and every dollar amount the\n" -->
<!-- aidrian:decision-new id=opencode-usage-reconciliation text="cockpit shows is the host's own reported cost passed through. `child_token_total` is a token count that prices nothing, so\n" -->
<!-- aidrian:decision-new id=opencode-usage-reconciliation text="`aidrian report --json` returns `cost_usd: null` for a run measured by it alone, never `0`, and a per-child cost derived\n" -->
<!-- aidrian:decision-new id=opencode-usage-reconciliation text="from that count would be invented. `Session tokens` hides its line on a fork or an active revert, provider usage stops at\n" -->
<!-- aidrian:decision-new id=opencode-usage-reconciliation text="each revert boundary, and the breakdown's reading applies no boundary at all, so no surface reports what a resumed, forked\n" -->
<!-- aidrian:decision-new id=opencode-usage-reconciliation text="or reverted session has used, and adding two of these figures counts the same replies twice instead of totalling a session." -->

## Update

On macOS, `node scripts/opencode-install-proof.mjs --revisions` uses the
[Git install probe](#verify-the-installed-scripts) with a separate private loopback server for each ref.
On OpenCode 2.6.6, each server loaded commit one before the probe changed the session start hook
in a second local commit on `main`. After `plugin check` and `plugin update` against that same server,
a new session on `#v1.0.0` ran the original hook from the same directory. The `#main` session ran the
changed bytes. The probe checks the actual start, shell post and Stop scripts and their exit statuses,
and matches `command -v aidrian` to the executable in their package, not the update command's message.
The hook process records a SHA-256 digest just before loading the session start script. The probe compares
it with the expected Git revision so a later cache change cannot stand in for the bytes observed at launch.
Each server and its explicit `--server` clients share a fresh `OPENCODE_SERVER_PASSWORD`.
[OpenCode 2.6.6's CLI configuration](https://github.com/anomalyco/opencode/blob/v2.6.6/packages/cli/src/env.ts#L7-L13)
accepts that legacy name for both roles when `OPENCODE_PASSWORD` is absent.
Neither case contacts a public repository or the shared service.

Beyond that 2.6.6 hook result, `--revisions` now also asks what the **original** session holds after the update.
The second disposable commit raises the package's patch version and adds a visible line to the `knowledge` skill
body and to its `references/code-style.md`. Each turn loads that skill and reads that reference, built only from
the installed root and the relative path the installed body names, and the probe compares the installed
`package.json` version and both files, byte for byte, with the bytes captured before the update. On the tracking
branch it then resumes the **first** root on the same server, which issues the knowledge pair again after a fresh
root already saw the upgrade. A plugin observer binds every tool call of a phase to one unparented session in the
project directory on one server process, and each phase matches its own call IDs after its own user message, so a
result from the earlier turn cannot stand in.

A stale original session is a failed upgraded-session proof, even when a new root passes: the new root is a
separate row, never a rescue. A restart is a separate experiment, not a fallback. A scripted load and read prove
delivery into the session only; adoption by a consumer needs separate authorization and observed use in that
consumer, not fixture output.

On macOS 26.7.5 with `/opt/homebrew/bin/opencode` 2.6.7, `node scripts/opencode-install-proof.mjs --revisions`
exited 0 and printed, after the version line of each ref:

```
Tag: both fresh roots verified the original hook digest and executable, and read the original knowledge
bodies, whose version came from the installed manifest.
Branch: the fresh root after the update verified the changed hook digest and matching executable, and read
the upgraded knowledge bodies. The resumed root read the same upgraded bodies, with no executable or hook
digest check of its own, and its version came from the installed manifest, not from the session. The resumed
turn ran the session start hook again, so the bridge re-initialised the installation.
```

Each sentence names the root it covers. Only the fresh roots run the `command -v aidrian` lookup, the executable
byte comparison and the launch digest of `verifyRevision`; the resumed root runs none of the three, so its evidence
is the knowledge delivery and the installed bytes behind it. A resumed turn that leaves no session start trace is
reported as inconclusive, never as a session that kept the upgrade: the bridge also leaves none behind when it finds
no Node program, when OpenCode refuses a hook, when registration produced nothing, or when the start routes are held.

The host fired `execute.before` for `skill`, `read` and `shell` in the exact order each phase expects, and the
plugin's own `process.pid` equalled the spawned `sandbox-exec` pid in every row, since `sandbox-exec` execs in place.
`ctx.session.get` carries **no** directory on 2.6.7: a run that required one failed with `unexpected session
directory`, so the project binding is `ctx.location.directory`, the plugin's own location, and a per-session
directory is accepted only once a release supplies one. The resumed turn also runs the native prompt-context names
reminder, which is not a repeated start.

The resumed root received the second skill body and the second reference under the original session id, on the same
server, after a fresh root had already seen the upgrade; the second package version is read from the installed
manifest by the probe, not reported by the session. It ran the session start
hook again, so this run shows the bridge re-initialising the installation for the resumed turn, **not** a live
session that kept the upgrade without a new start: `opencode/session-hooks.mjs` caches starts per bridge setup, and
`plugin update` replaces that runner. The probe records which of the two happened rather than assuming it, so the
pinned-tag and branch-fresh rows have host evidence and the branch-resume row has it for delivery only.

For both refs the probe gives the private server three seconds to exit after `SIGTERM`
and, if still running, three more after `SIGKILL`. It waits at most three additional seconds
for the pipes to close. Without confirmed closure the probe fails and keeps the private
temporary home. The loopback model and its connections close even on failure.

- A branch entry, such as `#main`, is checked at OpenCode's startup and every 24 hours.
- A tag entry, such as `#vX.Y.Z`, or a full commit stays where it is. To move it, change the tag in the entry.
- A `#main` entry runs ahead of releases: a pull request lands on main before the release commit that names its
  version, so such an install can hold code no version names yet.
- A `semver:` range is not documented. On 2.4.0, `#semver:^0.85.0::path:plugins/aidrian` was resolved and cloned,
  then failed with `Could not read package.json`, as no release tag held the package yet, so whether it installs the
  newest matching release has not been checked.
- `opencode plugin update` keeps the Git entry, and moves a branch entry's install to the branch's newest commit,
  when it asks a server whose plugins have loaded.
  On 2.4.0, against an isolated `opencode serve --port 0` after a `models` call loaded the plugins, with the
  install's lock set back one commit: `plugin check --server <url>` printed `aidrian 8420a18 (update available)`
  and changed nothing; `plugin update --server <url>` installed the branch's
  head in a new folder of OpenCode's cache, after which `plugin list --server <url>` showed `b9b0f0a`, and the entry
  in `opencode.json` was byte for byte the same. Its own output said `No plugin updates available` even so, so read
  `plugin list` after it, not its output. Against the background service, which runs the same server, it was not
  run.
- With `--standalone`, `plugin update` and `plugin check` change nothing: they ask a private server before any plugin
  has loaded, so they print `No plugin updates available` and `No package plugins found`, and given the entry as a
  target, both fail with `Plugin is not configured`.

## Running aidrian

- The bridge puts the plugin's `bin/` first on the `PATH` of every shell OpenCode starts, so `aidrian` and
  `aidrian-knowledge` run in its shell tool, and the `aidrian` that reads the ledger is the copy whose hook wrote it.
  It adds nothing when that `PATH` already holds the folder, or when the folder's path is not absolute or holds the
  path delimiter. A shell with no `PATH` of its own, such as one on another machine, is left as it is.
- **That folder is a cache directory, and it can vanish under a running session.** The `bin/` above is the installed
  copy's own, so on a Git install it is a folder of OpenCode's package cache,
  `$XDG_CACHE_HOME/opencode/npm/git-aidrian-<hash>/<timestamp>/node_modules/aidrian/bin`. The bridge resolves that exact
  timestamped path once, at setup, and a session keeps it for the rest of its life. Anything that removes the folder —
  a cache cleaner sweeping the cache, or the cache dropping an install of its own — therefore strands the session that
  is running: every `aidrian` call in it fails with `command not found`, in a git hook and a subagent brief as much as
  in the shell tool, and the full path a [start line](../hooks.md#start-lines) printed is dead for the same reason,
  since it names the same folder. Where another copy of the plugin sits further along that same `PATH`, such as a
  global install beside a project entry, the bare name runs **that** copy instead of failing, and nothing says so: the
  start line's `Commands:` check read the `PATH` at setup, when this copy still came first, so the switch is silent,
  and the copy that answers may be another version than the one whose hooks wrote this session's records, or the same
  version from another install. The session that was running recovers only if the files come back **at that exact
  path**: a route checks its script on each call and runs it again on the first call after it is restored (the `run`
  row under [Troubleshooting](#troubleshooting)), while a fresh fetch lands under a new timestamp and restores nothing
  for that session. A new session is no recovery either, since with the configuration unchanged a second session reuses
  the copy the service already loaded and writes no new `setup` line ([Remove the plugin](#remove-the-plugin)).
  `opencode service restart` drops the copy that service loaded, and the next plugin-loading command or session start
  then loads the plugin again, which is what can fetch the package back; whether that load fetches it into a cache missing
  only this folder, rather than needing the entry installed again ([Install](#install)), has not been read here. Read
  that in a **fresh session** of the affected project and not from the restart itself: `command -v aidrian` has to name
  a folder inside the intended package, since another `PATH` entry answers it just as well, and whether the session's
  own checks are back is settled by triggering the check the task needs there and reading its own result, such as a
  ledger row for a pull request call, because a trace's `run` line stands for a missing script, a timeout and a failed
  exit as much as for a clean run, and names no session.
  Nothing in the plugin can answer such a call, because the code that would answer it is the folder that is gone.
  What stays is the bridge itself, loaded in the service's memory: on each model step and compaction request it checks
  that the `bin/` folder it put on the `PATH` is still on disk, and while it is not, the bridge's
  [notices](#session-hooks-and-what-reaches-the-model) carry one more, which says only what that check shows: the
  folder is gone, so this session's own `aidrian` command is unavailable and a bare `aidrian` may run another copy,
  and the way back below. It offers the vendored copy below on the condition that session guards are off, their
  blocking route (`execute.before`) never registered, or their scripts are still there.
  The notice goes once the folder is back at that path.
  What is left is where else a copy of the package is: **a checkout that vendors the plugin runs its own copy,
  `./plugins/aidrian/bin/aidrian`**, whose wrapper resolves `../lib/cli.mjs` next to its own file and so needs no
  install (`test/bin-wrapper.test.mjs` removes a timestamped folder and asks both copies). With
  [session guards](#optional-session-guards) on and a blocking route that registered, not even that runs from a guarded
  tool where the guard scripts went with the folder: that route refuses a call whose script is missing (the `run` row under
  [Troubleshooting](#troubleshooting)), so such a session runs no command at all **while those scripts are missing**:
  the files back at that path are enough, and nothing has to be loaded again for the next call to reach the guard.
  This repository's own install asks for session guards, so its sessions are among those whenever that registration
  succeeded; a route that never registered refuses nothing. The command is also all that such a copy brings back: where
  the scripts went with the folder, the bridge still names them, so this session's own hooks go on reporting `missing` — no ledger row, no
  root Stop check — and a command that answers is no evidence that the session's records or checks recovered, which its
  report has to say. A session with no vendored checkout reports that it cannot run the plugin's commands, and reports
  whatever needed one as unverified, rather than working around them.
- In a terminal outside OpenCode, put the folder on the `PATH` first; from a checkout:
  `export PATH="/absolute/path/to/aidrian-harness/plugins/aidrian/bin:$PATH"`.
- The hook scripts need Node 22, and OpenCode's own binary is Bun. Server plugins run in OpenCode's background
  service, unless a command passes `--standalone`, so Node 22 must be on that service's `PATH`, or `AIDRIAN_NODE` in its
  environment must name a Node 22 binary by an absolute path; a relative `AIDRIAN_NODE` is ignored. The bridge finds
  Node once, at setup, as an absolute file: `AIDRIAN_NODE`, else its own process's program when that is Node, else the
  first `node` on an absolute entry of the service's `PATH`; it never runs a bare `node`. By the 2.4.0
  source, `opencode run` with no service running uses a private server instead, as `--standalone` does, while
  `models`, `reload`, `session list`, `session delete`, and `api` start the service; `stats` and the `service`
  subcommands were not traced. A service a command starts inherits that command's whole environment.
  For example, in the form the help of `opencode service set` gives on 2.4.0. **Stop the service first**: on 2.6.7
  the two hosts differ on `service set` while the service runs. On Linux it refuses, with `Error: Server process
  <pid> is still running` and a stack trace, exit 1, and changes nothing; on macOS it writes the value, exits 0
  silently and leaves the service stopped. Stopping first, then starting, is what both hosts do.

  ```sh
  opencode service stop
  opencode service set env AIDRIAN_NODE /absolute/path/to/node
  opencode service start
  ```

- Restart the service after changing either, so it runs with the new value: a bridge that found no Node at setup runs
  no hook for the life of that setup; it says so in a system part of every model step and compaction request
  ([Session hooks](#session-hooks-and-what-reaches-the-model)), and in the trace's `off` line
  ([Troubleshooting](#troubleshooting)). A script that fails to start later,
  or is not on disk when its call checks it, fails that call alone, and on a blocking route refuses the call, whoever
  made it, a root session's own as much as a subagent's ([Hooks](#hooks)).
- `AIDRIAN_NODE` reaches only the bridge's hook scripts. The `aidrian` and `aidrian-knowledge` commands run `node`
  from the shell's `PATH`, so a shell where only `AIDRIAN_NODE` names Node records the ledger through its hooks while
  `aidrian session snapshot` in that shell fails: put Node 22 on the shell's `PATH` as well.
- On OpenCode 2.4.0 a `--standalone` command did not load a project's `.env` into the private server its plugins run
  in: a dummy variable in a `.env` at the start folder and at its parent reached no plugin. Whether the background
  service loads one was not checked, and neither has been read again since.

### How OpenCode's server listens

Checked on OpenCode 2.4.0 on 2026-11-23, in an isolated home:

- The private server a `--standalone` command starts, `opencode serve --stdio --port 0`, listened on one TCP port of
  `127.0.0.1`, chosen by the system, and on no socket file (`lsof` on its process).
- Its API needs a password, a new one each start by the 2.4.0 source: `/api/info`, `/api/session`, `/api/config`,
  and `/api/plugin` answered `401` to a request with no credential and to one with a wrong one. Each other path
  tried, such as `/` and `/session`, answered `200` with the same 9,401-byte HTML page, the web interface's.
- `opencode serve --port 0`, with the password in `OPENCODE_PASSWORD`, listened the same way, on `127.0.0.1`, and
  answered `/api/info` with `401` without the password and `200` with it. Its HTML page held neither the password
  nor any word like password, token, secret, or authorization; the one match for "credential" was the attribute
  `crossorigin="use-credentials"` of its manifest link. The scripts the page loads were not read.
- The background service was not started, since it takes a fixed port that the user's own service held. The 2.4.0
  source gives it `127.0.0.1:49374` on the release channel, unless `service set` changes the host or port, and the
  same password rule: a password from `service set`, or a new one each start, written to `service.json` in
  OpenCode's state folder, which its commands read to find and reach it. A request to that port with no credential
  has not been checked. What that password guards is in [Limits](#limits).

### Standalone write isolation experiment

On Apple silicon macOS with Command Line Tools Git and `/opt/homebrew/bin/opencode` 2.6.6, run
`node scripts/opencode-confined-run.mjs` explicitly with a self-contained Node 22 or later.
Before launching the guarded session, the trial runs the copied Node binary under the same
sandbox and checks its version. Builds linked to external libraries such as Homebrew dependencies
may fail here. Run the script with the official macOS binary from nodejs.org in that case.
The experiment refuses the test suite's
temporary state because that state is automatically removed at process exit.
The fixture starts Git and OpenCode under `sandbox-exec`, with a disposable home, a fresh Git worktree
and a scripted loopback provider. The shell and its `/bin/sh` child each wrote a task file. Each got
`Operation not permitted` replacing a sibling file and a file under the protected task directory.
All four originals survived. The sandbox grants writes to private runtime state, the rest of the task
tree (including Git metadata) and `/dev/null`.
After checking the guard results and before issuing the shell call, the fixture provider records
the session and task directory outside both writable folders. The shell must receive a permission
denial when replacing this record, and the provider checks its bytes again after exit. The three
refusal cases leave no record. This protects the saved observation from later task writes. The
original headers and trace still lack independent authentication.
Each launch uses a separate process group. For the standalone run the trial also records the leader's
PID and UTC start time digest at launch and checks that identity has ended after close. Start times
have one-second precision. A failed launch, uncertain identity or unconfirmed group exit leaves
the fixture in place and prints its path. This check cannot account for descendants that leave the group.

On 2.6.6, `opencode run --help` lists `--standalone` and `--format json` and has no `--dir`.
The fixture launches in the physical task directory. The first and only scripted shell records
`OPENCODE_SESSION_ID` and `pwd -P` before the write checks. The trial requires one session ID
across the JSON events and their parts matching the shell record. Both the recorded directory
and `pwd -P` in the completed shell event's output must match the launch directory.
The JSON events supply no independent directory field. Before issuing a shell call, the scripted
provider checks a fixture plugin's context hook record: the server lookup must identify the same
root session. Both the session's own directory and the plugin's directory must match the
physical launch directory. The trial compares that
session with the `execute.before` record on the next request and the completed run. The server
plugin attaches these observations to primary loopback requests. The provider keeps them in
memory outside the task directory. In separate fresh fixtures with a missing observer or a
mismatched request session, the scripted provider withholds the shell call.
The positive run copies Node and the local aidrian package runtime into the disposable root
and enables `sessionGuards` there. Before shell dispatch, the same root attempts two Markdown
writes. On 2.6.6 the provider received the spelling refusal for `organisation` and success for
`organization`. `refused.md` was absent and `allowed.md` held the control text. The bridge
trace showed setup status 6, successful agent gates and `hook-write.mjs` exit 2, hook refusal,
then exit 0. Without aidrian both files appeared and the provider withheld the shell.
The completed run matched both write events and the shell to one session. These headers do
not authenticate the sender. The result covers this spelling rule and scripted sequence only.

Restricting outbound TCP to the provider port gave `Transport: EPERM`: `--standalone` also connects to
its private server on a dynamic port. The working profile permits **all loopback TCP ports**. The script
targets only the fixture, but the profile cannot isolate other local listeners. This checks ordinary writes
only; it establishes no general read or IPC isolation, linked worktree support or shared service protection.
No production guard or plugin setting changes.

## Hooks

OpenCode reads no `hooks.json`. `npm run build` writes every hook of it, in its order, to
`plugins/aidrian/opencode/routes.generated.json`, and the bridge, `plugins/aidrian/opencode/bridge.mjs`, reads that
list, through `plugins/aidrian/opencode/route-select.mjs`, when OpenCode loads it
([Adding a host](adding-a-host.md#delivery-comes-first)). `HOOKS` in `plugins/aidrian/opencode/routes.mjs` maps each
standard event the bridge has an OpenCode hook for. `EVENTS` selects callbacks. It includes Stop at root idle and the
events that `plugins/aidrian/lib/hook-result.mjs` says cannot block (`canBlock`, an exit 2 that blocks):
`SessionStart` and `SubagentStart`, whose lines reach the model on `context`, `PostToolUse` on `execute.after`, and
`SessionEnd` on OpenCode's `session.deleted` event, which is no hook: the bridge reads it from the event stream
([Session end](#session-end)).
`UserPromptSubmit` and `PreCompact` remain disabled. `GUARDS` holds `Stop` (`hook-stop.mjs`) and `SubagentStop`
(`hook-subagent-stop.mjs`), both on `experimental.idle`. `SESSION_GUARDS` adds six `PreToolUse` scripts for
[optional session guards](#optional-session-guards): the agent gate, the Bash, file, direct GitHub and tracker guards,
and the question guard, `hook-ask.mjs`.
Each entry requires the exact event, script and fixture name. The bridge filters
the generated list by event and script before it registers callbacks, so a second guard sharing the same callback
stays out. Both build and build check validate the pair of live fixtures. When one script has multiple matchers,
`additionalFixtures` lists the other fixture names. Each pair must identify exactly one matcher, and every
matcher needs its own pair. The [live Bash probe](#live-bash-probe)
uses a temporary registration. Production registration also requires the checks in [Limits](#limits).
On each call the bridge reads the tool's standard name from `plugins/aidrian/lib/hosts/opencode-names.mjs`, the one
table the adapter reads too, and runs every route of that event whose matcher fires on the name, in parallel, as
Claude Code runs matching hooks. A matcher fires as Claude Code reads it: a list of names, such as `Edit|Write`, on
those names alone, and any other pattern, such as `mcp__.*`, on a match anywhere in the name.
The build accepts only part of what Claude Code does. A matcher is `"*"`, a list of names made of letters, digits,
`_`, and `-`, separated by `|`, or a regular expression with no comma and no whitespace. So a pattern holds no `{1,3}`
quantifier; write the repeats out or use a character class. A pattern holds no lookaround and no backreference,
which Codex's Rust regex rejects. An empty matcher fails the build, and so does a group with
no matcher on a tool event, such as `PreToolUse` or `PostToolUse`. Such a group says `"*"` to mean every tool.
The leaf names each built-in tool by the standard tool of its job, as `shell` is `Bash` and `patch` is `Edit`, and an
MCP tool `mcp__<server>__<tool>` from its `info`. A call it cannot name, such as an MCP tool's with no `info` or a tool
of [this list](#built-in-tools-no-gate-names-by-a-standard-name), runs no script and is counted unguarded after execution
([Troubleshooting](#troubleshooting)). So after a call that completed, this version runs `hook-bash-post.mjs`,
`hook-markdown-wrap.mjs`, `hook-agent-post.mjs`, or `hook-tracker-post.mjs`, as `hooks.json` runs them, each stopped
at its own timeout. It also runs each session's start
([Session hooks](#session-hooks-and-what-reaches-the-model)), and a root session's end ([Session end](#session-end)).

Each selected script gets the standard hook payload on stdin, with a top-level `opencode` object that marks it as
OpenCode's, and the adapter, `plugins/aidrian/lib/hosts/opencode.mjs`, maps the rest. A call that errored or was
stopped sends nothing, as Claude Code runs `PostToolUse` only after a call that succeeded. The session reads happen
once a call, before any script starts, under their own 2 s cap (`READ_MS` in `plugins/aidrian/opencode/call.mjs`);
a read that fails or comes later is no reason to skip the call, which is sent with what was read
([Session ids](#session-ids)). Each script then has its own route's timeout from its own start, and is killed when it
ends. The program is Node, its arguments the script's path and the route's literal flags, with no shell, and it runs
in the session's folder.

The bridge reads each script's answer, its exit and what it wrote, as Claude Code reads it
(`plugins/aidrian/lib/hook-result.mjs`), merges the answers of one call, and applies the result in
`plugins/aidrian/opencode/output.mjs`. It keeps at most 256 KiB of each script's stdout and of its stderr
(`CAPTURE_BYTES`): far above the longest answer a hook script gives, a refusal's few lines or the context of a start
hook, so every such answer fits, while a script that writes without end costs the OpenCode service a bounded amount of
memory. Past the bound the bridge keeps reading, keeps no more, and still waits
for the script's exit; it never kills a script for writing, since a killed script reads as no answer. An answer past
the bound carries no text: an exit 2 on a blocking route still refuses, with
`A hook refused this call, and its message was too long to show.`, and any other answer is read as empty.
A `PostToolUse` answer gives no block. Its context, `additionalContext` or an exit 2's stderr, reaches the model at the
end of the call's result, only once every after-route of the call has read the original result
([Hook context in a tool result](#hook-context-in-a-tool-result)). Only an `execute.before` callback ever
rejects, and only for a refusal; every other callback resolves whatever fails inside it. A hook that cannot run, by a
bridge timeout or crash, lets the call run, as a hook error does on Claude Code, with one exception: on a blocking
route, a script that does not start refuses the call, whoever made it. A script missing when its call checks it, or gone when
it exits 1, does not start: Node exits 1 on a missing script, which would read as a hook error, so the bridge checks
each script is a file right before it spawns it, and again when it exits 1. Any other exit 1 stays a hook error.
A route whose script was missing at setup stays registered for that reason: each call checks again, so the script
runs once restored, with no restart. Until then a call on a blocking route is refused, a root session's own as much as
a subagent's, and a record-only route records nothing.

A blocking route, on `execute.before`, which `EVENTS` does not name in this version, is built to these rules, and the
tests reach it through the bridge's `events` seam. It never skips a call for a reason the call's input controls: a
`workdir` that names no folder, such as another machine's, or an input of another shape still sends the call, and only
a call with no session id, which OpenCode sets, sends nothing. Its script is killed no sooner than its route's timeout,
nor than 1 s past the longest guard budget a script gives itself (`BLOCKING_KILL_MS` in `bridge.mjs`, from
`lib/deadline.mjs`), so the script's own "could not finish in time" refusal comes first. A script's exit 2 refuses
the call: the callback rejects with an `Error` whose message is the script's stderr, which OpenCode 2.4.1's plugin
adapter turns into a `Tool.Error` with that message, failing that call alone, so the bridge imports nothing of
OpenCode's. An `updatedInput` replaces the event's `input` before the tool runs, and two hooks that rewrite the input
differently refuse it. For `subagent`, the bridge removes a matching `subagent_type` alias from a replacement.
It refuses a conflicting alias, a changed `agent` or `sessionID`, a dropped model, unknown fields, missing
required fields or values other than nonblank strings. The context of a call no hook refused is kept for that call's result
([Hook context in a tool result](#hook-context-in-a-tool-result)), so a routed `execute.before` registers
`execute.after` too, even with no `PostToolUse` route. A call is
refused when a script does not start, one not on disk when the call checks it included. That refusal reads no caller:
a root session's own call is refused as a subagent's is, since a root session carries no agent and is the one caller
that merges. A call made in code mode (`codemode` true) is judged as a direct one is: OpenCode 2.7.0 hands it to
`execute.before` under its own name, `info` and arguments before it runs, and a guard's refusal stops it there
(`node scripts/opencode-codemode-proof.mjs`, [Workflow probes](#workflow-probes)). The outer `execute` wrapper runs no route and is
traced `skip` with `wrapper`, unless a Code Mode flag that gives a program calls no hook sees is on in any of three
sources, the registry's tool list, `OPENCODE_FLAGS`, or a config document's `experimental`, or a config document
cannot be read, when it is refused with status `codemode` ([Limits](#limits)). The refusal for a script that did not start comes after the
routes answered, and a call can match several: where one of them refused it in words, that refusal is what the caller
reads, and the startup refusal stands in only where nothing else refused.

`SubagentStop` is in the default registry beside root Stop: the two share this callback, so routing both registers one
and refuses no tool call, and `sessionGuards: true` adds the six `execute.before` routes and nothing here.
The bridge resolves the root and child together, sends the child's last reply and keeps corrections
separate for each child. Relative claims use the child's own folder. Both folders must exist.
A failed ancestry read skips startup and Stop for that idle. The next idle reads ancestry again.
Only root sessions contribute context samples.

The child route reports the handoff files of the original dispatch, and writes one when the bridge vouches for that
idle. The vouch is `settled: true` on the `handoff_request` the bridge sends (`opencode/briefs.mjs` `briefFor`), and it
needs both halves: a brief whose every identity field still matches the session read, which is the dispatch
verification `briefFor` already did, and a turn the model finished, the snapshot's last assistant message carrying
`finish: "stop"` with no `error` and no `retry` (`opencode/call.mjs` `settledTurn`). Without it the request permits
reporting alone, as a host that fills in `markers` by itself gets
([the delivery check](../hooks.md#delivery-check)). The vouch authorizes the delivery write and nothing else: the
marker must still be an absolute `.json` path in the project's `dispatch/` folder whose name holds the agent's own
role, the issue-ownership and freshness rules still decide, and a path the child's own report names is never a
destination. A read that failed, a turn the provider failed, and a turn that ended on a tool call all leave the file
owed rather than written from a partial report.

The verified child session read also supplies `child_token_total` for the [dispatch log](../dispatch-log.md).
Input, output, reasoning, cache reads and cache writes must all be nonnegative safe integers, as must
their sum. Missing counters stay unknown. Neither ancestors nor active context supply a fallback.
On OpenCode 2.6.6 a resumed child went from 96 to 166 tokens. With automatic compaction another
went from 63,157 to 63,227 while its active context showed only 48 then 118. Each pair of dispatches
and stops counts as one run at the latest total. Forks and reverts remain unverified.

On OpenCode 2.6.6, `node scripts/opencode-child-turn-proof.mjs` observed the same user message
ID and creation time through a synthetic correction and a new pair on resume of the same child.
The bridge uses the user message ID as `evidence_turn_id`
on child shell records and child stops. A timestamp alone cannot resolve clock changes or ties.
Two identical shell calls reused the same tool ID. At `execute.after` and idle, the assistant
message ID and tool ID together identified each call and its preceding user message.
The tool event itself has no direct user ID. This probe covers sequential turns without compaction.
If the current user message cannot be identified, a scoped stop accepts no earlier test results.
Every registry that routes child idle carries it, this plugin's two among them: the scoped stop and the
record it reads stand or fall together, so a child's completed shell call costs one more `session.context`
read than it did while child Stop was opt-in. A verified new user message resets any
interrupted child correction. Without a verified turn ID the next idle can inherit that correction.
`node scripts/opencode-child-evidence-proof.mjs` verified both outcomes through the injected bridge:
one correction when a resumed child claimed its earlier test pass, and no correction when it ran
the same test again. Both cases checked the recorded turn IDs and the result delivered to the parent.

`node scripts/opencode-child-background-proof.mjs` held a nested dispatch open on 2.6.6.
Both root and child saw the same task with the child as owner. Completion woke the idle child,
which then delivered its final report to the root. This covers one nested agent, not shell jobs.
The child stop route counts a nested agent only when one structured entry names
the idle child as owner. The report wakes that child, so the hook leaves the child idle.
`--bridge` verified that the hook recorded one running task and withheld the final report hash
until the nested task finished. Both children then recorded their own completed reports.

`node scripts/opencode-child-shell-proof.mjs` verified that a background shell's result woke
the owning child on OpenCode 2.6.6 on macOS after success, exit 7 and timeout. The host called
all three notifications `completed`; the result body distinguished the outcomes. The optional
route counts the shell while running and waits for the result without sending a reminder.
`--bridge` verified that only the final report received a hash in all three cases.

For these detached tool calls, `ctx.event.subscribe()` delivered `shell.created` and
`shell.exited`. The observer buffers events through 500 ms after final root idle begins,
then waits for the recorder to acknowledge each before reporting that idle. No `session.shell.ended`
arrived within that window. The proof matches
`shell.created.data.info.metadata.sessionID` to the child and `info.id` to the tool's
shell ID, then checks `shell.exited.data.id` against that same ID regardless of delivery order.
The exit event carried `status: "exited"` with numeric `exit` 0 or 7. Timeout carried
`status: "timeout"` without `exit`, even though the wake text reported 143.

The experimental `scripts/opencode-shell-evidence.mjs` helper stays outside the installed plugin. It matches
the creation, running tool result and exit in any order, keeping the child turn and working
directory verified at launch. It checks the owner, shell and tool call IDs, process ID and
command. It retains no output. Duplicate or conflicting observations invalidate pending
evidence. Session deletion discards matching launches. A collector admits at most 256 shell
IDs, including consumed IDs to prevent replay, and stops after 256 session deletions.

`node scripts/opencode-child-shell-proof.mjs --evidence` exercises the collector through
a test-only bridge callback on OpenCode 2.6.6. The disposable project runs a fixed
`node --test` fixture. The proof compares the bridge's launch turn with the original child
user message and checks every session's `checks.jsonl` after the real Bash post hook runs.
Exit 0 produced one `passed` row and exit 1 one `unjudged` row, both without counts.
The timed-out Node runner also returned 1, with `status: "timeout"`, and produced no row.
The observer sends only the fixed fixture command and an empty output string to the hook.
It waits for hook completion and recorder acknowledgement before reporting final root idle.

On macOS, `nice -n 19 node scripts/opencode-cancelled-check-proof.mjs` runs a passing control
and a cancellation trial in separate [embedded SDK](https://opencode.ai/docs/build/sdk) 2.6.6
hosts with scripted loopback replies. Each Bun process has a 45-second deadline. The second fixture
writes a start receipt and fails after 15 seconds if left alone. Only a matching running child shell
in the root's background list, collector and `experimental.job.list` can reach `job.cancel({ id })`.
The single matching running job supplies its own nonempty ID, not inferred from the shell ID.
The passing control waits for the same checks before the host writes its release file.
The pinned client returns an array from `list` and no value from `cancel`. Acknowledgement alone
does not prove cancellation: the trial requires a matching `experimental.job.updated` with
`cancelled`, a `shell.exited` with `killed`, then an empty root idle, no observer errors or renewed
primary requests or background work through the next 500 ms, and zero check rows.
A `session.execution.failed` event from either session invalidates the trial even when the
job and shell match. The observer retains only the event type, not the error details.

On macOS with Bun 1.4.4 the default PTY startup retried without a fixture receipt inside the
deadline. The disposable host sets `SHELL=/bin/sh` and points `OPENCODE_PTY_BIN` at an absent
file. It requires the SDK warning confirming direct process spawn before cancellation.
With that fallback, the control reported `completed`, `exited` and exit 0 with one `passed` row.
The cancellation request returned, the job reported `cancelled` and the shell reported `killed`
with exit 1. No check row appeared. Both trials reached the required empty root idle.
This does not verify the persistent daemon, later events, surviving descendants or the installed bridge.

`node scripts/opencode-child-shell-proof.mjs --child-stop` checks whether a passing row supports an uncounted pass claim at the real
child Stop on OpenCode 2.6.6. **The claim was corrected even with a passing row already
on disk.** The running Stop had the verified launch turn. After the shell wake, the history
included `idle` and `synthetic` entries between the user message and the final reply.
`childTurn` accepts only assistant messages after the user boundary, so the claim and
revision reached the hook with `evidence_turn_id: null`. The original row could not match.

The disposable observer checked the rows just before forwarding the unchanged Stop input.
It waited up to 6.5 seconds for delivery or a timeout event. A separate success control
held delivery until the claim's Stop process closed, with the same deadline. A missed
deadline fails the proof. Early success, late success, exit 1 and timeout each triggered
one evidence correction; only the revised final report reached the parent as completed.

In a fifth control a test-only bridge callback supplies the original turn before Stop constructs
its input. The observer forwards the hook input unchanged. The callback requires successful
delivery, no remaining background work, and agreement on the user and assistant messages, tool call,
child, root and directory, and matches the single synthetic wake's shell ID, job ID and exit
to the observed completion. The hook accepted the uncounted pass claim and the parent received
it unchanged. This control changes the test input. The installed bridge still supplies no turn
after that wake. Multiple concurrent shells, resumes and compaction remain outside this control.
These controlled timings establish no natural delivery order. Waiting for delivery alone
cannot establish turn continuity, and production delivery remains disabled.

The embedded SDK trial verified explicit cancellation only with direct process spawn.
Cancellation remains unverified with the persistent PTY daemon or the installed bridge.
A shell still running at `execute.after` supplies no
test record. Even a successful later notification cannot support a test claim in the shared hook.

`node scripts/opencode-child-brief-proof.mjs` and its `--nested` mode verified original
dispatch prompts in the immediate parent's structured tool results through correction and resume
on 2.6.6. The original dispatch had no input session ID. Its result named the exact child.
The resume named the child in both places. These probes establish neither availability after
compaction nor permission to write handoff files. `node scripts/opencode-brief-compaction-proof.mjs`
verified that the original dispatch vanished from the parent's active context after automatic
compaction, both before resume and at child idle. It remained available in the uncompacted control.

`node scripts/opencode-assignment-proof.mjs` ran one isolated OpenCode 2.6.6 root each for Build
and `aidrian-coordinator`. Both requested explorer then code reviewer in parallel. Each parent
received the reviewer's marker first and the explorer's after a summary request. Both result IDs
matched the corresponding dispatch and child request. The loopback provider tagged the first
marker with its child ID in the generated summary. Both assignment probes require that ID and
marker together in a completed user-role receipt in the compaction request. They reject receipt
envelopes in other roles' message content, but allow the opening tags without session IDs that
OpenCode quotes in system and tool instructions. On the parent request carrying the second
receipt, it read that tag from the delivered summary and combined both markers into a filename.
Each root completed the authorized read with one completed compaction in context, and the provider
received the synthetic file contents. This verifies delivery and tool execution under a scripted
sequence, not whether a model preserves results, judges them correctly or chooses to continue.

The probe takes the next authorized action as the one read and nothing else: the observer records any
other tool call of any session by its name, and `verify` refuses every such row, so a second read, a
shell command or a write fails the trial. That holds the scripted sequence the probe writes. Whether a
model would choose that action is not held by any check here, and no test in this repository can hold
it.

The same probe runs both compaction timings the criterion asks for, and `--before` selects the second.
Between the results, the context ceiling is reported on the first receipt, so the summary is written
from a history that holds it and carries its marker, and the second receipt arrives inside that
summary's recent context. Before either result, the ceiling is reported while both children still run,
so the summary is written from a history with no receipt at all and names none — the host's own
`<subagents>` list shows the second child still running — and the **first** receipt is the one that
arrives inside that summary's recent context. That is a delivery on the request carrying the summary,
not replayed history. The timing leaves two receipts in one history on the next request, the first
still quoted inside the checkpoint and the second outside it, where the between-results reading leaves
exactly one.

Either timing reads the first marker out of the request that carries the second, never out of what an
earlier request delivered: between the results from the summary's own tag, before them from the receipt
still quoted in that summary's recent context, since that summary names none. So a request that reached
the root without the first result is refused rather than completed from a marker the probe remembered,
and the probe can fail for the reason it exists. That read is asked of every request of the timing once
a result has been delivered, not only of a request that still shows a checkpoint, so a request that
lost the delivered summary itself is refused rather than taken for a bare second result. What a live
host would do with a first result it dropped is not established here: no loopback provider can take a
result out of a request the host builds, so that case is held where `delivery` reads the captured
delivery, and not by a live run.
On OpenCode 2.7.0 both timings verified for Build and `aidrian-coordinator`, each
with the reversed completion order, one completed compaction in context and the authorized read.
`test/fixtures/opencode-checkpoint-before-results.txt` holds the summary-carrying request of the
second timing verbatim.

`node scripts/opencode-assignment-overlap-proof.mjs` used one embedded SDK 2.6.6 host in a
disposable project. The initial Build and `aidrian-coordinator` primary requests overlapped.
Each root received its own two specialist results in reverse requested order across a summary,
used its own tagged summary marker and second result for a distinct read, and reached successful
idle. Each read saw one completed compaction. Only the initial requests were held for overlap;
the scripted trial does not establish simultaneous compactions or model judgment.

The two roots sit in two checkouts, each its own repository on its own branch, under the shared
project config, and each root's marker file exists only in its own checkout. A root that resolved
the other checkout never reaches its read, so the read proves the checkout as well as the receipt.
The probe records each root's directory, branch and head at creation and rereads all three after
both roots idle. `verifyCheckouts` requires distinct directories, branches and heads, exactly the
two checkouts in the reread, and the same branch and head at the reread as at creation. The second
root is created after the first and still cannot stand in for it: the key is the root's own checkout
and the head its brief was verified against, never which brief is newer.

Both roots ask for a path of the same shape, so the path alone does not tell the briefs apart; only the
bytes do. The observer records what each read returned, not only the path it asked for, and `verify`
compares those bytes with the confirmation that brief's own checkout holds. Both trials were run with that
comparison: the embedded SDK 2.6.6 trial above, and `node scripts/opencode-assignment-proof.mjs` on the installed
OpenCode 2.6.7, where each root's read returned exactly its own checkout's `READ_CONFIRMED:<file>` bytes. Dropping the
bytes from the observer fails the 2.6.7 run, and writing a bare `READ_CONFIRMED:` prefix into both checkouts fails the
embedded one, so a live read holds the clause and not only an in-memory case. A root whose read returned
the competing root's confirmation, a bare prefix, or nothing at all is refused where the bytes are
checked, not merely where the brief was written. The provider applies the same rule at the read it
confirms. A read whose result exposes no content records none, and the comparison then refuses rather
than passing the path off as the answer. The same key holds the
continuation record, which compares `{ kind, pr, head }` and never a timestamp
(`plugins/aidrian/lib/continuation.mjs`); `blockedSiblings` uses record order only to pick each
pull request's last entry, never to decide which pull request wins. This trial gives each root
one branch for one run; it does not establish a checkout that moves mid-run, two roots in one
checkout, or a head that changes between verification and reread.

`node scripts/opencode-launch-proof.mjs` observed `execute.after` before child idle and retained
the original marker through parent compaction. The bridge parses the original prompt
at launch, keeping only marker paths and session details in memory for up to 256 launches.
It checks child and root creation times and folders, role and immediate parent at idle.
A resume cannot replace the original markers. When markers change, let prior work settle,
reconcile completed actions and outstanding obligations, then launch a fresh child with the new markers.
Resume the same child only with unchanged markers when the handback omits needed history.

Missed launches, restart and eviction can leave
no markers to check. In `node scripts/opencode-launch-proof.mjs --bridge`, Stop recorded one
send-back per turn across compaction. The last user message on each correction request named
the original missing file, despite a different marker on resume.
`node scripts/opencode-marker-proof.mjs` verified one correction for a
missing handoff and one for an invalid marker, with a clean control and no handoff writes.

`nice -n 19 node scripts/opencode-interrupted-correction-proof.mjs` runs a disposable embedded
SDK 2.6.6 host on macOS with a loopback provider and a test-only child stop route. The provider
withholds the architect's first correction reply. The last observed child execution event must
be `started` when the host records interrupt intent, and the provider must observe response
close only after that intent. These observations are not atomic: event delivery can lag and the
socket can close between intent and the SDK call. The public session interrupt must acknowledge
the verified child, emit its interruption event and deliver a cancelled result to the parent.
Silence or a timeout is inconclusive. The proof checks completed parent compaction at resume,
a new user turn on the same child and one correction per turn naming only the original marker,
despite a changed brief. The child's history must retain the earlier correction before the new
brief. Moving both corrections after the second draft fails even if the total count is right.
This checks correction order, not whether each correction immediately follows the actual draft
the provider sent. Only the fresh corrected reply may reach the parent as completed.
The dispatch folder was empty at shutdown; that does not exclude transient writes. This checks
neither when to retire the original assignment nor how to give a fresh assignment its own marker.

Read with `node scripts/opencode-brief-compaction-proof.mjs`, the two probes answer what a session
can know after compaction and resume, and what it cannot. At the resumed launch the parent's
`session.context` still holds one completed compaction boundary, so the parent can see *that* it
compacted; the brief-compaction probe showed the original dispatch call and its input gone from
that same context, before resume and at child idle, while the uncompacted control kept them. A
parent can therefore learn that it compacted but not which brief it issued, so which obligation
remains cannot be read from the parent's context at all — only from a record outside it, and the
continuation record is `{ kind, pr, head }` with no brief, child session or marker path.

Retiring superseded work explicitly needs a per-dispatch record naming the child session and its marker path. That
record now exists: the Stop payload carries `dispatch_evidence` beside `review_evidence` ([payload
fields](#payload-fields)), the hook records it in the project's continuation store, which outlives the bridge, and the
send-back names each brief by child and file ([the dispatch record](../hooks.md#the-dispatch-record)). No compaction
boundary reaches the Stop hook, so the hook still cannot tell a first idle from one after a resume; it does not need
to, since the record names what was issued whether or not the parent compacted.

`node scripts/opencode-brief-retirement-proof.mjs` ran that whole path live on OpenCode 2.6.7 and 2.7.0, with the plugin
installed from a snapshot of the committed tree into a disposable home and a loopback provider for every call. One root
dispatched `aidrian-architect` with one handoff file, replaced that brief by resuming the same child with a second
file, ran `pr-review-loop` and a real `aidrian pr review 7` against a fake forge, and went idle. The Stop hook blocked
that idle and OpenCode delivered its reason: the send-back named both briefs of that one child, oldest first, each with
its absolute file, told the session to retire the work the newer brief superseded, and asked for a fresh child for the
replacement work, on the review step of #7 at the branch's real head. Neither handoff file was written, so the work
each brief owes stayed unresolved and nothing read a file that does not exist. Deleting the resume from the bridge's
launch record fails that run with the replacement brief missing from the send-back.

The same run answered a question the shared layer could not: OpenCode delivers a dispatched child's result as a
`synthetic` message, and the bridge's own send-back is synthetic too. The review step is read from the root's latest
turn, and a turn read as beginning at a `user` message alone left every root that dispatched a child and then ran the
review loop in the turn a child's result woke with no readable turn at all, so no `review_evidence`, so no
send-back, so the dispatch record never reached the one session it exists for. The probe records each root idle as the
route sees it and holds both facts: the child's results are synthetic messages after the Human's prompt, and the latest
of them opens the turn the review step is still read from. A `user` message between the steps is the Human's own and
ends the turn as before.

`node scripts/opencode-resume-correlation-proof.mjs` checked two `general` children of one
parent on OpenCode 2.6.6. After separate launches the parent resumed amber and blue in one
tool batch with different replacement markers. The loopback provider held both requests
open before answering blue, then waited for the parent to receive blue's corrected answer
before answering amber (15 s gate, 45 s run limit). Each child got one correction per turn
for its own original marker. Dispatch and stop records matched the child and parent IDs,
the parent received each answer under the right ID, and both test folders stayed empty.
This standalone trial uses a disposable project and a test-only child stop route. It does
not establish natural scheduling order, concurrent resumes of the same child, persistence
across restart, or permission to write handoffs.

`nice -n 19 node scripts/opencode-busy-resume-proof.mjs` checked one child on the same
standalone fixture. After the corrected initial answer reached the parent, the provider
held the first resume response. With that request open and the first tool result in hand,
the parent sent a second resume to the same ID. OpenCode 2.6.6 and 2.6.7 acknowledged it before
release (8 s fallback release fails the proof). The next child request carried the first
draft followed by the second prompt.
Both resume prompts appeared in dispatch records. The single resumed correction named
the initial marker. The final parent request history contained exactly two child results
under the original ID: the initial answer and the second resume's answer. Both folders
stayed empty at every snapshot. This does not guarantee a separate result per resume or establish
an internal queue policy. One repeat hit the 45 s standalone run limit. A timeout
is inconclusive, not evidence of rejection or queuing.

`node scripts/opencode-launch-proof.mjs --fresh` tests a new assignment, not a resume.
After the first child completes in chat, the fixture places a late `done` file at the old path.
The scripted parent explicitly retires that assignment. After parent compaction, the same role
launches under a different child ID with a new marker. For each child, the probe saw one correction
naming that child's marker and one exact chat result at the parent. Like `--bridge`, it counts
only the last user message in each primary request. That can hide bundled corrections or duplicate
deliveries, so it cannot establish exact counts. Neither child delivers a file: the old file
does not satisfy the new request. The script chooses retirement; this does not test model judgment.

The production Stop route uses OpenCode's `experimental.idle` session hook. On a root session's idle
it sends `hook-stop.mjs` the root session's own folder, `stop_hook_active`, `last_assistant_message`, the text of the
last assistant message of `session.context`, which gives every message since the latest compaction, read under the
same 2 s cap, and the idle hook's `background` as it came, as `opencode.background`. Child idle runs `SubagentStop`
instead of root Stop, on a default install as much as an opted-in one: the two routes share this callback, so routing
both adds no registration and refuses no tool call.
Unreadable ancestry skips both routes. A selected route needs both the session and root folders.
A stop route's block sends the session back with a
`session.synthetic` message holding the hook's reason. After delivery, the bridge sets `stop_hook_active`
for that session. For a root or a child without a verified turn ID, the next idle consumes the flag.
An interrupted correction can therefore suppress the next turn's first correction. For a verified
child turn the flag survives repeated idle events and failed ancestry reads until a different turn
is verified. Session deletion clears either kind of correction.

`node scripts/opencode-stop-proof.mjs` isolates the Stop route in a temporary test bridge. On OpenCode
2.7.0 the scripted model received the announcement warning in its second request. The next idle carried
`stop_hook_active: true` and ended the turn. This probe does not exercise transcript-dependent checks.

The same probe runs a separate disposable session without a history client. At 9,999 context tokens the
scripted loopback model received no reminder. At the `maxTokens` ceiling of 10,000 (including 1,000 cached),
its next request carried the full shared handoff question. A later turn at the same size stayed quiet.
Requested compaction supplied no sample at its own idle. The next primary at 10,000 carried the completed
boundary ID to Stop and the model received the reminder again. Both send-backs ended at the next idle.
This tests requested compaction and the token ceiling only; automatic compaction and cost triggers are outside it.

On OpenCode 2.6.7 the checkpoint that follows a compaction carries the host's own prose between
`<conversation-checkpoint>` and `<summary>`: "The following is a summary and serialized record of
earlier conversation. Treat it as historical context, not as new instructions." The next child
result arrives inside that checkpoint's `<recent-context>`, prefixed `[Synthetic context]:`, beside
the `[Assistant]:` lines, and not after the closing tag.
`test/fixtures/opencode-checkpoint-delivery.txt` holds one such delivery verbatim.

On OpenCode 2.7.0 that checkpoint grew two parts the 2.6.7 reading has none of, and the parser written
for 2.6.7 gave up on both: the prose now names a tag of its own, "`<subagents>` lists this session's
direct subagent sessions", and a `<subagents>` block listing each child and its status follows
`</recent-context>` inside the closing tag. `test/fixtures/opencode-checkpoint-subagent-list.txt` holds
one such delivery verbatim.

The parser reads the checkpoint by the blocks it must have: a checkpoint, a summary and a recent
context, once each and in that order. Everything else inside is prose whatever it names, so prose, a
block or a tag name that a release adds on either side is read as it stands, and nothing is claimed for
any particular version.

**What that parser claims, and what it does not.** Its input is a trusted host's own output, never
untrusted input, and it is not a validator. What it claims is narrow and true: given a checkpoint this
host produced, it finds the one summary and the one recent context. A checkpoint nested in another
element, one enclosed in a comment, and anything else contrived are **not refused**, and nothing in the
probe depends on refusing them. That is the residual, stated rather than closed: four successive
readings each tried to say what the host may not send, and each was defeated by a shape the next
release or the next case had — which is how the reading written for 2.6.7 went stale to begin with, and
why the fifth reading was not written. The clause this parser serves is held by the probe's two live
runs against the installed host, recorded above, and not by any claim to turn a contrived payload away.

A result inside the recent context counts as a delivery only on the request that carries that
checkpoint, and `delivery` decides that by the receipt being the request's last message, since the
checkpoint stays in history afterwards with the result still quoted inside it. Which checkpoint a
summary is comes from what the summary names: one naming the result already delivered was written
after it, so a summary that names a result the session never received is refused as replayed history;
one naming none was written before any result, which is the other compaction timing below.

`node scripts/opencode-auto-compaction-proof.mjs` separately verified automatic compaction on 2.6.4.
A scripted response reported 63,000 input tokens against a 64,000-token context. OpenCode requested
summaries without an explicit compact call. The test bridge delivered the checklist to each summary
request. One completed boundary matched private history and persisted through two standalone restarts.
The 10,000-token reminder fired once before that boundary and once after, with no repeat at the same
threshold. On 2.6.6 both probes also verified the production bridge's native summary context.
The shared checklist reached each summary request once and no primary request. The trace showed no
`hook-compact.mjs` execution. Add `--routed` to exercise the disposable hook route instead.
`node scripts/opencode-install-proof.mjs --summary` also verified delivery from the Git-installed
server entry on 2.6.6, with no checklist on either surrounding primary request.

The same probe returned HTTP 400 for summary requests. Private history recorded a failed compaction,
no idle reported a completed boundary, and two more 10,000-token replies produced no new reminder.
The probe disabled automatic compaction for those recovery turns because OpenCode retries the failed
summary before accepting another primary turn.

The probe registers `hook-stop.mjs` through a temporary `guards` list. It compares the first two hook inputs
with `test/fixtures/hosts/opencode/stop-control.json` and `stop-refusal.json`, replacing the session ID,
folder and reply. CI replays them with the shared hook and a disposable project config. The test plugin
records hook input and supplies scripted usage; it injects no history client or hook verdict.

`node scripts/opencode-install-proof.mjs --stop-candidate` tests the unmodified Git snapshot.
On OpenCode 2.6.4 the installed hook returned 2 for a merge report ending in “Next priority: closing
the remaining production tool-guard gaps.” The scripted model
received the warning in its next request, replied `done`, and the hook returned 0. The probe checks the
installed scripts against the snapshot and requires exactly two model requests for the task.

On macOS with OpenCode 2.6.6, `node scripts/opencode-install-proof.mjs --handoff-modes` ran each mode
in a fresh Git install with default plugin options. At exactly 10,000 input tokens (1,000 cached),
root Stop sent the model the exact shared `auto` instruction or `ask` question once, then accepted
the correction. With `off`, Stop accepted the first reply without a reminder. The probe checks the
live context sample, not an injected history reader. It ran before this host listed a
[continuation route](../handoff.md#the-route-the-host-runs), so `auto` changed the reminder alone, and a person resumed
the brief.

`node scripts/opencode-install-proof.mjs --handoff-candidate` sets a 10,000-token ceiling in a private
project with automatic handoff. On OpenCode 2.6.4 the model received the reminder after a scripted
10,000-token request and loaded `session-handoff` from the installed package. The probe checks the
skill body and both reference paths. It stops before writing a brief or starting a fresh session.

`node scripts/opencode-install-proof.mjs --handoff-reset` uses the same ceiling and an unmodified
Git install in a disposable project. On OpenCode 2.6.6, three standalone runs resumed one root.
The loopback model received one reminder at 10,000 input tokens including cache reads, none on a
repeat at the ceiling, then one after a separate observer requested compaction. Every assistant idle
must report 9,988 input tokens plus 12 cache reads before compaction and 9,994 plus 6 after,
with zero cache writes. The summary idle
had a completed boundary ID and no send-back. Both later idles retained that ID. Each correction
ended with Stop returning 0. The probe counts new deliveries, not reminders retained in history.
It tests explicit compaction, not automatic compaction, a failed summary or a brief transfer.

The installed server supplies no test overrides. Stop runs the whole script at root idle,
including message checks even with the default token ceiling of zero. A send-back adds a synthetic message
and can spend another model turn. Unscripted decisions and automatic continuation remain unverified.
The pair also gives no evidence for checks that require a full conversation transcript.

An application that owns an embedded SDK host can supply a message reader for the session-length reminder.
Register this plugin instead of the default entry, with `aidrian` installed as a package:

```js
import { OpenCode } from '@opencode/sdk';
import { createEmbeddedPlugin } from 'aidrian/embedded';

const plugin = createEmbeddedPlugin((query, { signal }) => host.message.list(query, { signal }));
const host = await OpenCode.create({ plugins: [plugin] });
// Run sessions, then await host.close() when finished.
```

The callback runs at Stop, not during setup. Pass a function, not a host or options object.
It receives only the root `sessionID`, page `limit`, ascending `order` or next `cursor`, and an abort signal.
This does not launch a host, enable transcript trust, or change guards, routes or skills. The OpenCode 2.6.6
server probe found no `message.list`, `client.message.list` or `session.message.list` on the
server plugin context. With a supplied client, on a root idle with no send-back active that ends on the session's own
terminal reply, one finished with `stop` or at its output limit with `length` that reports its tokens, the bridge
reads up to 20 pages of 100 messages (8 MiB of decoded pages, one second total). An idle that ends any other way, on a
compaction alone, a reply cut off before its usage, or an errored reply, reads no history and sends Stop nothing.
Only request ids, model names, token counts and compaction boundaries reach the shared reminder as `usage_lines`.
An incomplete read supplies no usage lines, and neither does a history whose final projected row (the reader omits
user messages and pending replies) is not the idle's reply, such as an earlier or a newer reply, or a compaction boundary that landed during the read. No history is saved or passed to conversation checks.
A failed, refused or timed-out read, or that mismatched history, falls back to the context sample described below, so
`maxTokens` can still fire, and so can the cost ratio when the first call's context is known
([The usage read over the service](#the-usage-read-over-the-service)).

The default server entry has no client of its own, so at the same root idles it reads the session's history from the
running service instead ([The usage read over the service](#the-usage-read-over-the-service)), with that route's
ten-second deadline, under the same reply and final-row conditions. When that read answers nothing, or a compaction
boundary or another call follows the idle's reply, it checks `maxTokens` from the idle's own reply, finished with
`stop` or `length`. It counts input, cache reads and cache writes. A changed completed compaction ID resets the
reminder threshold. A missing ID preserves the previous one. When switching between samples and history,
completed IDs identify the same compaction across sources. When old history lacks IDs, the first unmatched
observation establishes a baseline. A compaction during that transition can go undetected.
The sample `{ tokens, boundary, model, first }` supplies no session total or conversation history; `model` is the
reply's `providerID/id`, and `first`, when present, the first call's context. The idle after a send-back supplies no sample.
Nothing samples mid-turn: a turn whose tool calls cross the host's compaction threshold can compact
and reach idle below `maxTokens`, and then the token trigger does not fire.

`test/opencode-bridge.test.mjs` fails when `hooks.json` names a script this table lacks, and when its yes rows differ
from the scripts the bridge can run, the generated routes of `EVENTS` whose matcher fires on a name the leaf returns.
Its conformance test runs each OpenCode call the tests hold a payload of through the bridge, and checks that the
scripts it ran are those `hooks.json` fires on the name the adapter reads from the payload. Fixture only means the
real script ran in tests on a synthetic payload. For `hook-bash-post.mjs` this applies only to pull request
ledger and worktree link writes. The ledger fixture `test/fixtures/hosts/opencode/bash-post.json` comes from
the types and embedded source of OpenCode 2.4.0. For `hook-session-end.mjs`, the test uses the payload for a
root's `session.deleted`, run in process on the bridge's fake spawn; for the others, a payload
`test/opencode-adapter.test.mjs` builds from the 2.4.1 source and runs in process, not through the bridge's spawn, for
`hook-markdown-wrap.mjs` a `write` call alone: a `patch` carries no text that script reads. Script not run, on no row
today, means the bridge's tests run its route with a fake spawn alone.
`test/opencode-fixtures.test.mjs` fails on a committed OpenCode fixture that holds a home path; a key the fixture, the
payload the bridge sends, its `opencode` mark, or a tool result does not have; a message or system key; a prompt or last
message other than a placeholder; a session id of another shape; an environment beyond the adapter's session variables,
as a map or a list of `NAME=value`; or text the public-text guard refuses, such as a local path, an email address, or a
secret. No check can tell conversation text from tool output inside a recorded result: that text is bounded by the
fixture's `live` flag, its provenance line, and the pull request's review.

Every hook of `hooks.json` has a row below: the routes `npm run build` wrote for its script, the OpenCode callback each
registers on, whether it runs here, what the host does in its place where it does not, and the work or the missing input
that is left. `test/opencode-bridge.test.mjs` derives the installed route from `routes.generated.json` and the `HOOKS`
map, so a route added, dropped, or moved to another callback fails the page until its row says so.
A route marked `no call matches` is registered on tool names the leaf never returns, so no call here reaches its script.
A row marked `opt-in` registers its callback only in an install whose plugin entry carries the
[extra checks](#optional-session-guards); in every other install the call reaches the tool with no script of this
plugin's in between, and a child's idle runs none of its own.
A row marked `yes, as the advisory prompt helper` runs its script's body in every install through the bridge's `prompt`
callback and `names-reminder.mjs`, which can add lines to the prompt and never refuse it.
Native equivalent is `—` where the script's own route runs in every install, or its body does through that helper, so
nothing stands in for it, `none` where
the host has nothing that covers the same ground, and otherwise the host behaviour that does. Where it is `none` and
the script never runs, the last column names the input OpenCode does not supply, not a verdict.

| Script | Installed route | Runs on OpenCode | Native equivalent | Verified | Outstanding or why none |
| --- | --- | --- | --- | --- | --- |
| `hook-bash-post.mjs` | `PostToolUse` on `execute.after` | yes | — | live on OpenCode 2.6.4 (root check records and delegated runs), 2.7.0 (a pull request ledger row and a worktree link) | `node scripts/opencode-worktree-proof.mjs --ledger` wrote one `created` ledger row and one worktree link from a root on the plugin loaded as installed; `pushed` and `touched` rows, and a child's, are verified by fixtures only. |
| `hook-session-start.mjs` | `SessionStart` on `context`, `SubagentStart` on `context` | yes | — | live on OpenCode 2.6.4 (root session, project names) | |
| `hook-prompt.mjs` | `UserPromptSubmit` on `prompt` | yes, as the advisory prompt helper | — | live on OpenCode 2.6.6 (the names reminder); the background-handoff line in the test bridge | none — it never refuses, and a prompt is never blocked here; the names reminder and the background-handoff line both reach the next prompt. |
| `hook-agent-gates.mjs` | `PreToolUse` on `execute.before` | opt-in | none | live on OpenCode 2.7.0 | Root writes verified on a Git installation; child writes in the test bridge ([Session ids](#session-ids)) |
| `hook-enter-worktree.mjs` | `PreToolUse` on `execute.before`, no call matches | no | none | - | Not routed: no guard row names it, and none would run it. Missing input: a call the leaf names `EnterWorktree`. OpenCode moves a session into a registered worktree, with `opencode_session_move` ([coordinated sessions](#coordinated-sessions-and-personal-settings)); the leaf maps that name to no standard one, so the call selects no route and never reaches this rule's subagent and `path` checks. Where the blocking route runs the bridge refuses every session move as `move`, which is this plugin's own refusal and no host behaviour. |
| `hook-bash.mjs` | `PreToolUse` on `execute.before` | opt-in | none | live on OpenCode 2.7.0 | The [root probe](#live-bash-probe) covers shell rules and the [child probes](#child-guard-probes) cover pending merges and views. Independent shells remain outside the check. |
| `hook-write.mjs` | `PreToolUse` on `execute.before` | opt-in | none | live on OpenCode 2.7.0 (roots, and direct and resumed children of the package entry), 2.6.4 (the test bridge's children and grandchildren) | The [live probe](#live-file-tool-probe) covers terms refusals and controls for `write`, `edit` and `patch` in roots, direct and resumed children, and grandchildren. |
| `hook-mcp-github.mjs` | `PreToolUse` on `execute.before` (2 matchers) | opt-in | none | live on OpenCode 2.7.0 | `node scripts/opencode-github-proof.mjs` verified pending-review refusals and permitted comments for direct `github` and `plugin_github` calls, including [child sessions](#child-guard-probes). |
| `hook-tracker-pre.mjs` | `PreToolUse` on `execute.before` | opt-in | none | live on OpenCode 2.7.0 | CI replays the direct workspace refusal and control through the tracker hook and checks child identity. |
| `hook-ask.mjs` | `PreToolUse` on `execute.before` | opt-in | none | live on OpenCode 2.7.0 | Routed by the `ask` row of `SESSION_GUARDS`. `node scripts/opencode-proof.mjs --ask` verified a `question` call that says "you" refused, and the same question naming the Human let through, which OpenCode then cancelled, as a run nobody attends does, and the bridge reported as [unanswered](#unattended-questions). The rule also refuses any question that names this pull request, PR or branch, or the same one, while one of its option labels recommends yes, as "Yes (Recommended)" does, whatever the question asks, a scope reduction included (`ask-scope`); a bridge case covers that refusal, and no live run has exercised it. The host's question input has the fields the rule reads under the same names, so the adapter maps the tool's name alone. |
| `hook-agent-pre.mjs` | `PreToolUse` on `execute.before` | no | native model choices | - | Not routed: no guard row admits it, because exported agents and [coordinated sessions](#coordinated-sessions-and-personal-settings) use native model choices independently of this hook. |
| `hook-markdown-wrap.mjs` | `PostToolUse` on `execute.after` | yes | — | live on OpenCode 2.6.6 | `node scripts/opencode-markdown-proof.mjs` verified both writes and one [scripted follow-up edit](#hook-context-in-a-tool-result) on a local Git installation. |
| `hook-agent-post.mjs` | `PostToolUse` on `execute.after` | yes | — | live on OpenCode 2.6.6 | `node scripts/opencode-role-proof.mjs` verified the root, resumed and nested dispatch records. |
| `hook-plan-exit.mjs` | `PostToolUse` on `execute.after`, no call matches | no | none | - | Missing input: a call the leaf names `ExitPlanMode`. OpenCode has Plan as a primary agent beside Build, but a session leaves it by switching agents, `session.switchAgent`, which is no tool call and carries an agent id alone, so no call carries an approved plan to record. |
| `hook-tracker-post.mjs` | `PostToolUse` on `execute.after` | yes | — | live on OpenCode 2.6.6 | `node scripts/opencode-tracker-read-proof.mjs` verified that a direct read recorded the expected workspace and allowed an identical retry of a refused write against an inert tracker. |
| `hook-compact.mjs` | `PreCompact` on `compaction` | no | the bridge adds the shared checklist (`lib/summary-context.mjs` summaryContext) to every compaction request ([the compaction callback](#the-compaction-callback) says when that callback registers) | - | none — it never refuses, and a compaction is never blocked here. |
| `hook-stop.mjs` | `Stop` on `experimental.idle` | yes | — | live on OpenCode 2.7.0 (root) | Disposable Git installations delivered the announcement warning and token reminder. A scripted model loaded the handoff skill. CI replays the threshold pair. Transcript-dependent checks remain unverified. |
| `hook-subagent-stop.mjs` | `SubagentStop` on `experimental.idle` | yes | — | live on OpenCode 2.7.0 (checks and delivery) | `node scripts/opencode-child-idle-proof.mjs --bridge` verified one missing-file correction before parent completion, the revised result, dispatch records and a clean control. `--shared` runs the hook directly. `node scripts/opencode-child-delivery-proof.mjs` verified [the delivery write](#the-delivery-write-at-a-childs-idle). It shares root Stop's callback, so routing it refuses no tool call and adds no registration ([the `setup` trace](#hooks)). |
| `hook-session-end.mjs` | `SessionEnd` on `session.deleted` | yes | — | live on OpenCode 2.7.0 | `node scripts/opencode-root-delete-proof.mjs` archived a completed root, then deleted it. The archive ran no hook and kept its issue reads, and the session read back with `time.archived`; the delete removed those reads alone, and a second root's records stayed byte-for-byte identical. A root deleted under a live child published its own `session.deleted` before the child's, and left neither the child nor a listing of one. A setup whose deletion stream failed traced it and told the session's model request so, once. |

### Live Bash probe

Run `node scripts/opencode-proof.mjs` from a trusted checkout with Git and OpenCode on PATH.
This optional check starts a standalone server in a fresh temporary folder, with its own
home and XDG directories. OpenCode reads ancestor configuration. The probe checks the resolved temporary directory
and every parent through the filesystem root before launch. Each must belong to the current account or root,
have no group or other write bits, and contain no `.opencode`, `opencode.json` or `opencode.jsonc` entry.
On macOS the probe also refuses any parent with an access control list, even one that only denies access.
On a system with shared `/tmp`, set `TMPDIR` to a private directory meeting these conditions. The probe trusts
the current account and its executables. A scripted model on loopback supplies two fixed shell commands without a model key.
Only the test entry enables the Bash hook before a tool call. Neither command changes the checkout or Git's own
configuration: both target `probe.config` in the temporary folder, removed after the run.

On 2027-01-01, on OpenCode 2.7.0, the hook refused the `core.hooksPath` write and the model received its reason. The
same root session then wrote `probe.control` successfully. The probe checks the trace, both script inputs, both model
results and the file contents. It compares the inputs with `bash-refusal.json` and `bash-control.json` in
`test/fixtures/hosts/opencode/`, allowing only the per-run fields to vary: the session id, the folder, and the root
session's `started_at`. A different OpenCode version
therefore needs a fresh capture: `node scripts/opencode-proof.mjs --guards --capture` writes both from the run, once
the call has the shape the probe sends.
Because `started_at` differs on every run, the probe reads it apart from the calls,
from OpenCode's own record of the root through `opencode session export`,
refusing a child's record (`rootCreated`), and holds both calls to it. A capture writes that run's time, and the child probe,
`scripts/opencode-github-proof.mjs --child`, holds its shell calls to its dispatch root's the same way.
The fixture tests replay the inputs against the adapter and Git rule without starting OpenCode.
`node scripts/opencode-proof.mjs --guards` also creates a temporary main checkout and a pending review request
in a sibling state folder. A local `./gh` recorder receives only `pr view 7`: the hook refuses the merge because
the review request was never sent. The hook also refuses a branch switch and permits reading the current branch.
The probe checks the model's results, hook outcomes and final branch. It makes no GitHub request.
These Bash probes do not verify children, Code Mode, scheduled shells or the installed guard routes.

### Child guard probes

`node scripts/opencode-github-proof.mjs --child` runs a standalone `build` session with a scripted loopback
model. On 2027-01-01, OpenCode 2.7.0 dispatched one `general` child. The shared Bash and GitHub hooks each
exited 2 for a merge with a pending review request. The child received the refusal through the shell and
both direct MCP namespaces, `github` and `plugin_github`. All three controls exited 0: only `pr view 7`
reached the local `./gh` recorder and only a comment reached each local MCP recorder.
An independent before-call observer checked the child's `parentID` against the dispatch session. All six
[hook inputs](../../test/fixtures/hosts/opencode/) carried the root as `session_id` and the
child as `agent_id`. The probe replaces both IDs and the checkout path before printing the inputs, and with
`--capture` writes them as the `child-bash`, `child-github` and `child-plugin-github` pairs.
On OpenCode 2.6.4, two more runs of the same script reproduced the six hook inputs and outcomes:

- `--resumed` waited for the initial `general` child to finish, then passed its returned `sessionID` to a second
  `subagent` call. The same child made all six calls after resuming.
- `--nested` dispatched a `general` child that dispatched another `general` child. The observer checked both
  `parentID` links. Every hook received the original `build` session as `session_id` and the grandchild as `agent_id`.

All three child probes also checked the view recorder's `OPENCODE_SESSION_ID` against the calling child's ID.
These runs cover one follow-up within the same process and one level of nesting.
`node scripts/opencode-restart-proof.mjs` separately resumed the original child across two standalone
restarts on 2.6.4. A temporary recording route saw the same root `session_id` and child `agent_id` on
each successful read. Shared-service restarts, deeper trees, Code Mode and scheduled calls remain unverified.

### The delivery write at a child's idle

`node scripts/opencode-child-delivery-proof.mjs` runs a standalone session with a scripted loopback model on a default
install, which is `GUARDS` with no plugin option. A root dispatches one `general` child whose prompt carries a
`Handoff file:` marker, and the child answers with its machine handoff and nothing else: the probe's answers give it no
file tool and no shell, so the only thing that can write that file is the child stop. On 2026-12-29, OpenCode 2.7.0
wrote it. The child stop's payload carried neither transcript field, the markers of the original dispatch, a
`started_at` of the child session's creation, and `settled: true`; the dispatch folder held that one file, with the
child's report as its JSON object, and the `stop` row recorded `handoffs_written: 1` with no send-back.
`node --test test/opencode-child-delivery-proof.test.mjs` replays the shapes with no model, including the ones that must
fail: a request with no vouch, one with none at all, markers other than the dispatch's, a transcript field, a second
child stop, and a row that records no write.

Two readings of `settledTurn` come from the same host version. A child's final assistant message carries
`finish: "stop"` with no `error` and no `retry`, and a message that only called a tool carries `finish: "tool-calls"`.
A child turn the provider failed with a 500 fired no `experimental.idle` for that child at all in two readings, so the
hook saw no stop to write from; that is an observation of two runs and not a guarantee, which is why the vouch is
withheld on anything but the finished shape rather than granted on the absence of a failure.

### Independent shell probe

Run `node --test test/opencode-shell-create-proof.test.mjs` to check both startup outcomes without starting OpenCode.
On macOS, `node scripts/opencode-shell-create-proof.mjs` runs the live check with OpenCode 2.6.4 and
`/usr/bin/sandbox-exec`. The same temporary directory checks as the Bash probe apply. A disposable project
uses isolated home and XDG directories, a scripted loopback model and a separate password-protected loopback
server. The sandbox limits outbound connections to local TCP and Unix sockets. Only fixed marker commands run.

A normal shell tool call reached `execute.before` then `create.before`. After plugin setup, `POST /api/shell`
reached only `create.before`. Both shell events carried `command`, `cwd`, `env`, `shell` and `timeout`,
with no session ID field or `OPENCODE_SESSION_ID` in `env`. Throwing in the shell hook prevented both
refused writes; both allowed controls wrote `ok`.

The first API call races plugin startup. On 2026-12-19 it wrote `ok` without a recorded shell hook.
The probe also accepts a recorded refusal with HTTP 500 and no marker if registration wins. The API omits
the refusal text, so a 500 alone fails the check. A blocked first call cannot establish coverage on every start.
The probe uses a temporary plugin and exercises no scheduled jobs, child sessions, production guards or merges.

### Live file tool probe

`node scripts/opencode-file-proof.mjs` verifies the native inputs of `read`, `edit`, `write` and `patch`
against sanitized recordings and checks the read result and file changes in a temporary project.
On OpenCode 2.6.4 the scripted loopback provider uses `probe` for the first three tools and `gpt-5` to
make `patch` available in a separate session. Both model IDs refer to the local recorder.
The observer wraps native inputs for the shared path readers. No guard runs in this probe.

With `--write-guard`, the probe instead runs the shared write hook through the test bridge, and with `--capture` it
writes the root calls as the `write`, `edit` and `patch` pairs. On OpenCode 2.7.0 the terms rule refused `organisation` and the model received the refusal. The refused file stayed absent.
The control wrote `organization`. A refused edit preserved the original text. A rejected term in the
second file of a two-file patch prevented both files from being created. The permitted edit and patch
applied successfully.

`node scripts/opencode-file-proof.mjs --write-guard --child` repeated those checks in direct `general` children
on OpenCode 2.6.4. One `build` root dispatched the write and edit sequence, another the two-file patches.
The probe checked each child's parent link, including on the reads before editing. Each write hook received
its root's `session_id` and the child's `agent_id`. The child received the same refusals and successes as the
root probe, with the same effects on disk.

Replacing `--child` with `--nested` ran both sequences in `general` grandchildren. The probe checked
both parent links and confirmed that hook stdin named the root and the grandchild. With `--resumed`,
each root waited for its child's first turn to finish, then passed the returned `sessionID` to a second
dispatch. The same child made every file call. Both modes verified the same model replies, hook exits
and file effects on OpenCode 2.6.4. The installed write guard requires `sessionGuards`.

### Attribution

When a project requests commit or pull request attribution, the session start supplies the configured format.
Each model request supplies its own provider and model IDs, so switching models updates the guidance.
Each request also supplies the host version from the plugin context's `app.version` whenever the shared attribution
check accepts it, the check the start text and the commit guard judge it by (`lib/attribution-value.mjs`); otherwise it
says `CURRENT_VERSION is unavailable`. It does so whenever the session text holds any `CURRENT_` placeholder, so a
project text asking for the host version gets it even when the configured trailers omit `version`.
This is guidance only. The Bash guard requires `sessionGuards`.

The [live Bash probe](#live-bash-probe) checks OpenCode 2.7.0's `app.version` and the `providerID` and `id`
of the assistant message whose `id` matches the shell event's `messageID`. That lookup runs only for a
before-call Bash route, under the existing session read deadline. It sends only those identifiers under
`opencode.provider` and `opencode.model`. An unavailable message supplies neither. No message content goes
to the attribution rule. This lookup supplies no general transcript reader for handoff.

### Hook context in a tool result

OpenCode 2.4.1's `execute.after` event carries a completed call's `result`, a `Tool.Result` of `output`, `content`,
and `metadata`, which a plugin may replace, and the model reads its `content`: text, a list of text and file parts,
or, when that is empty or missing, the `output` written out as text or JSON. On a completed call the bridge appends
the call's hook context to that content as text parts, after the content as OpenCode would read it, and leaves
`output` and `metadata` as they were: first the call's `PreToolUse` context, then the merged `PostToolUse` context of
its routes, in route order. It does so only after every after-route has run on the result as it came, so no route's
payload holds another's context, and it replaces the result instead of changing it in place. An errored call's
result is left as it was, and its error with it,
except for [a cancelled question](#limits). A `PreToolUse` context, such as a `warn` hit, is the bounded stdout the reader read; the
bridge keeps it from `execute.before`, once every before-route answered and none refused the call, under the calling
session's id and the event's `id`, in one map cleared whole once it holds 256 calls (`CONTEXTS_MAX` in `bridge.mjs`),
and takes it out on that call's `execute.after`, whatever its status. A `warn` hit reaches the agent with the call's
result, and is lost for a call with no event id and for one the size bound cleared. No hook context goes to the trace
or into `system`. On macOS with OpenCode 2.6.6, the scripted loopback provider received a warning
for `long.md:3` and none for `clean.md`. The probe checked both files before requesting one `edit`
to split line 3 at sentence boundaries. It checked each result by call ID, including the edit's
success without a stale warning, and verified the final bytes of both files.
`node scripts/opencode-warning-proof.mjs` checked a separate before-call warning:
the terms rule reached the model once on the successful write result. The subsequent shell result
contained only its own output.

### Session end

`SessionEnd` runs `hook-session-end.mjs` for a session with no parent, on its `session.deleted` event, and on nothing
else: `session.archived` runs no hook, and what an archived session leaves, such as its gate snapshot, goes with the
snapshot's 30-day sweep. Archiving is not deletion, and the host tells the two apart in the only two places the bridge
reads: the event (`session.archived` and `session.unarchived`, never `session.deleted`) and a read of the session,
which keeps answering for an archived session, with `time.archived` set, and answers a deleted one with a refusal.
So an archived session is the recoverable one, and its records are kept for exactly that reason; nothing reports it as
gone. On OpenCode 2.7.0, `node scripts/opencode-root-delete-proof.mjs` archived a root that had run its Stop, waited
past where its delete's hook appeared, and found no `SessionEnd` row and its recorded issue reads untouched. The probe
concludes that from a trace that holds the root's own Stop row: a trace with no row at all cannot say whether the hook
ran, so the probe refuses there instead of reading a missing row as proof. Its unarchive cleared `time.archived`, and
its delete then removed its reads alone. The event carries the session's id alone, and the session may no longer be readable, so the
bridge does not fetch the deleted session: it runs the hook only for a session a finished walk ended at, its own or a child's, and
that holds no parent link ([Session ids](#session-ids)), with the last folder such a walk gave as its folder and
`cwd`, and the root's id as `session_id`. A start of that session that still runs ends first, within its own
timeout. A child's delete runs nothing, since its payload would carry its root's id and delete the root's records while
the root runs on. A session whose root-ness the bridge cannot tell runs none, traced as a `skip` with `read`: one it
never read in this setup, and one whose folder the bridge no longer retains. Nor does a root whose folder is
gone, traced with `cwd`. The root's start lines, stop state, and kept folder are dropped after its end ran. The payload
carries no `reason` and no `transcript_path`, so the hook deletes the session's records and writes no session row.
OpenCode publishes a root's delete event before it removes the root's children. On OpenCode 2.6.4, a standalone
server listed one child by `parentID` before deleting the root and none once the delete returned. The bridge
therefore keeps descendant IDs even when the parent read fails or its folder is unavailable.
No child outlives its root: on OpenCode 2.7.0, the root-delete probe listed one live child by `parentID`, deleted the
root, and saw the root's own `session.deleted` published first and the child's after it, with the child unreadable and
its listing empty once both came. A surviving child therefore sees nothing; what the bridge protects is the root's own
records, which wait for the sweep whenever a child it knows is still live when the root's end arrives. The probe takes
an empty listing as no children only from a complete answer, one that carries a cursor: a listing that could not answer
is no proof of absence, as `endCall` treats a page of another shape, a page that names more, and a read that threw or
never came, each as a reason to keep the root's records.
A bridge test pauses the parent read after the child names its parent. Even with an empty child page,
deleting the root then leaves its gate snapshot, gated mark and tracker record intact.
When a previously unreadable middle session names its parent, the bridge transfers its known descendants
before reading that parent. Tests verify that deleting a leaf during the read and then deleting the middle
session permits root cleanup, unless a guarded tool left the root's state uncertain.
If the parent link falls out of the cache during the read, restoring it also transfers any new
guarded uncertainty recorded against the middle session. A child not yet
seen by the bridge and absent from the host's list can still escape detection.

The bridge keeps up to 256 retained roots and up to 256 provisional parents in one folder map.
The [256 most recently used parent links](#session-ids) are stored separately. A parent awaiting
a read does not displace a retained root. If it names another parent, the bridge transfers its live
descendants. A failed read retains live descendants or guarded uncertainty, but an empty provisional
record with no usable folder takes no retained slot. At capacity a new
retained root evicts the oldest retained record with no pending descendants. If none is eligible,
or a 257th distinct provisional parent is needed at once, the bridge clears the history and leaves
all further cleanup to the sweep for the rest of this setup.
A root deleted while one remains, or whose set exceeded 256, keeps its records for the sweep. A child reaching
a blocking tool route also leaves its root's records for the sweep, even if the child is deleted first.
Deletion alone cannot confirm that the tool settled. This trades immediate cleanup for retention until the
sweep even when the tool did finish. Otherwise the bridge
asks `session.list` for one child of the root by `parentID`, under a two-second deadline. A nonempty or paginated
answer skips cleanup with `children`. An unavailable API, timeout or unreadable answer skips it with `read`.
Only a complete empty page permits cleanup. The bridge reads the event from OpenCode's event stream: if that stream fails or is absent, no
`SessionEnd` runs for the rest of that setup. The bridge records one notice for subsequent model and
compaction requests, even if the stream fails after setup. On OpenCode 2.7.0 the root-delete probe ran one root on the
real bridge with its plugin context's `event.subscribe` failing, the one part of the setup it replaced: the trace named
`session.deleted` as `unregistered`, and the session's model request carried the notice once, as system text. The [live probe](#limits) covers child
cancellation. A simulated child-first deletion tests retention before a guarded call settles.

### Session hooks and what reaches the model

Each text the plugin gives the model goes through the one hook OpenCode 2.4.1 lets a plugin change at the moment that
text must reach it, so no text waits for a later request or lands in another session:

| Text | OpenCode hook | Where it goes | Why that hook |
| --- | --- | --- | --- |
| The start lines, and the bridge's notices | `context` and `compaction` (session hooks) | A system part after OpenCode's own, marked `metadata.aidrian` | `context` is the one hook that changes the `system` of each model step; the compaction request has its own hook, and the same part there keeps the prefix it shares with the session's requests. Each hook carries the lines the start supplied to its own requests only: ordinary requests when `context` registered, compaction requests when `compaction` registered |
| The prompt hook's lines | `prompt` | Its own file part of the prompt, plain text inline, named `aidrian` and described `aidrian hook context`, after the Human's files; the Human's text part stays as it was | The prompt is the one mutable input of that moment, and the lines may quote a reply the model wrote, which never goes into `system` |
| The compaction checklist | `compaction` | A system part of the compaction request, after the start lines: the static checklist, or a routed `PreCompact`'s text, which may be none. A refused `compaction` hook, or the notice-only callback of a setup that never tries the checklist callback ([when](#the-compaction-callback)), delivers none | The compaction request is built after its hook runs, and its summary prompt is added after, so the hook's `system` is where the summary's instructions can go |

Only plugin text goes into `system`: the start lines, the bridge's notices, and the compaction checklist. The start
lines are the plugin's own sentences, filled with counts, the indexed docs' paths, `config.json` values, folders, and
the main checkout's branch name. The one text of a model's a start can print, a cleared session's handoff, needs the
clear route, which OpenCode lacks. The bridge's `prompt` and `compaction` callbacks never reject, so a block from one of
their routes is not applied, one more reason both events stay out of `EVENTS`.

The session start runs `hook-session-start.mjs` once for each root session for the life of one setup of the bridge,
not of the process: by the 2.4.1 source, OpenCode sets a plugin up once for each Location, and again when a plugin
loaded at or before it changes, so a start may run again after either. It runs, and is waited for, in the first
awaited callback, `context`, `compaction`, `prompt`, a tool hook, or the idle hook, that names a session of that root
with no start yet, before that callback's routes; OpenCode's `session.created` event starts nothing. A child session's
first callback runs its root's start first, then its own `--subagent` run. The lines a start gives, the context of its
answer, are kept for that session, a root's or a child's, and every model step of it carries them when `context`
registered, and every compaction request when `compaction` registered; a child's requests carry its own lines,
as a subagent gets only its own on Claude Code. A start that fails is
traced and kept as no lines, so it never runs again, as a failed `SessionStart` is not repeated on Claude Code. A
session read that fails is no run, traced as a `skip` with `read`, and neither is a folder that is not on disk, with
`cwd`: the next callback asks again, and a child's start waits for its root's. A start script gets the `PATH` a shell
gets, the plugin's `bin/` first on the service's, so its lines name commands as a shell there finds them; a session
with a `PATH` of its own in OpenCode is not read. No script runs on a request of a session that started. A session's
`session.deleted` event drops its kept lines. The bridge tries to register `context` and `compaction`, which OpenCode
can refuse, when it has something for them: with Node present, an eligible start route, or an eligible `PreCompact`
route for compaction only ([the compaction callback](#the-compaction-callback)); a `session.deleted` subscription
the bridge has started, even one still pending (including for start or Stop alone); or a notice, such as the one that
says no Node was found.
One notice is read on each request rather than at setup: the installed copy's `bin/` folder gone from disk ([Running aidrian](#running-aidrian)).
Callbacks registered solely for notices read no session, whether the failure occurs during setup or later.
A routed `PreCompact` still supplies its checklist.
The native checklist is static text that needs no folder and no session read, so the `compaction` callback registered
for it adds it whatever the start did: a session whose read failed or whose folder is gone, and a child with no
`--subagent` start of its own, carries the checklist without the start lines, as `hook-compact.mjs` prints it for an
input it cannot even parse. A routed `PreCompact` owns that decision instead, including one to supply no text.

<a id="the-compaction-callback"></a>**The compaction callback.** The bridge picks it once, at setup, from the eligible
routes.
An eligible route is a well-formed entry of the route list, one the bridge can spawn as written, whose event the active
event map keeps; a route of an event that can block also needs a guard row that admits its event and script.
Its script need not be on disk.
A malformed entry is dropped before any of this, a route list that cannot be read has no routes, and the default map
leaves out `PreCompact`, which can block and has no guard row.
With Node present and an eligible start or `PreCompact` route, the bridge tries to register the checklist callback.
Otherwise, when there is a notice or the bridge has started a `session.deleted` subscription, even one still pending,
it tries to register the notice-only callback, with the notices and no checklist; otherwise it tries neither.
Each request it serves carries whatever notices the bridge holds by then.
OpenCode can refuse the hook the bridge tries: a refused one registers no callback, is traced as `unregistered`, and the
bridge tries no other in its place.

Every hook that is no tool hook, the start, stop, compaction, and prompt hooks, runs with the root session's own folder,
from its session read, as its folder and its payload's `cwd`, and a child's `--subagent` start with the child's own. A
session whose folder is not on disk, or names none, runs none of them, traced as a `skip` with `cwd`; that folder is
never replaced by the plugin's or the service's, which may be another checkout. The native compaction checklist runs no
script, so it reaches that session's compaction request all the same, as above. Each payload sends the root session's
id as `session_id`, and a child's own as `agent_id`.

### Standard tools with no OpenCode equivalent

The standard tools `hooks.json` matchers name that OpenCode has no tool for, or none this plugin reads yet, each with
its reason.
`test/opencode-bridge.test.mjs` holds each name to a `hooks.json` matcher and to no name the leaf returns, and fails
when a plain tool name of a matcher is none the leaf maps, no other host's own name, and not on this list.

- `EnterWorktree`: OpenCode has no such tool. `opencode_session_move` does its job, under a name the leaf maps to no standard one.
- `ExitPlanMode`: OpenCode has no such tool.
- `NotebookEdit`: OpenCode has no such tool.
- `Task`: Claude Code's older name of `Agent`, which OpenCode's `subagent` tool reads as.

The ledger hook writes the ledger, worktree links and [check-run records](../hooks.md#check-runs).
The adapter requires `metadata.status: completed`, text output and a nonnegative integer exit code
for check evidence. A nonzero exit leaves otherwise passing counts unjudged. It reads a created pull
request's link from the call's output, which the adapter's `shellOutput` takes from the shell result's `output.output`.

On macOS, `node scripts/opencode-check-proof.mjs` runs the production plugin with a local scripted model
and a private Git checkout. On OpenCode 2.6.4, both `node --test` calls reported one pass and zero failures.
The session record marked the first `passed` and the second `unjudged` because `&& exit 1` followed the test.
Repeat with `--child`, `--nested` or `--resumed` to run both commands from a delegated session.
In each case an independent observer checked the dispatch chain. Only the original root received
the test log and both rows named the calling child. The child evidence check requires session guards.

The bridge sends the call's folder as `cwd`, for a shell call as OpenCode 2.4.1's shell tool resolves its `workdir`,
which is read from no other tool's input: `~` and `~/` from the home
folder, then the result resolved against the calling session's folder by path alone, so an absolute `workdir` keeps
its place with its dot segments normalized, and a relative one, `ab:x/../..` among them, may climb out of the
session's folder. With no `workdir`, it sends the session's folder: the calling session's, read on every call since a
session can move, else the plugin's own, else the folder the OpenCode service runs in. A `workdir` that names no
folder here, as another machine's `name:/path` does, is sent with the session's folder on a blocking route, and skips
the call on `execute.after`, so the ledger records nothing for it. `execute.after` also skips a call whose folder is
not known: the calling session's folder is gone, as a removed worktree's is, or could not be read, and its `workdir`
is neither absolute nor `~`. That call never goes to the plugin's folder or the service's in its place, which may be
another checkout, while a blocking route still sends it from there. The script itself runs in the session's folder,
else the plugin's own, else the service's, which exists whatever the call names.

### Built-in tools no gate names by a standard name

OpenCode's built-in tools that have no Claude Code tool of the same job, by the name a hook receives.
A gate pattern written with a standard name, such as `Read` or `Bash`, meets none of them, and the bridge leaves them
unrouted: a gate that names one by OpenCode's own name does not make the bridge route it.
The leaf, `plugins/aidrian/lib/hosts/opencode-names.mjs`, maps every other built-in tool,
and `test/opencode-names.test.mjs` fails when a tool the installed OpenCode registers is in neither, in both, or when
an entry here names no such tool. An entry that ends in `*` is a family.

Which tools exist is a reading, not a rule, so that test records the one it was taken from and reads the installed
executable's bundle against it; its comment holds how. The reading on 2.7.0 found no `webfetch` tool, which 2.7.0
replaced with `fetch()` inside Code Mode, so the leaf's mapping for it serves the releases that still register it.

- `execute`: Code Mode's own tool, which runs a program of other tools; a call inside it reaches the hooks under that tool's name, with `codemode` true, and is judged there. The bridge reads the wrapper itself as `codeModeWrapper` and runs no route for it.
- `structured_output`: how an agent a Code Mode script started returns its result to that script, behind the `codemode_agents` flag.
- `opencode_session_*`: `create`, `rename`, `move` and `prompt` a session, `search` and `read` sessions behind the
  `sqlite_fts` flag, and `interrupt` one behind the `full_codemode` flag. `move` into a directory inside a worktree the
  project has registered does `EnterWorktree`'s job, which no `opencode_worktree_*` tool does; the leaf maps it to no
  standard name, so no gate of this plugin's reads it ([the hook row](#hooks)).
  With session guards on each is refused by name ([the table](#opencodes-session-and-worktree-tools)).
- `opencode_worktree_*`: create, list, and remove a repository's worktrees; none moves the session into one, as `EnterWorktree` does.
  The adapter does not treat removal as a file edit, but OpenCode 2.6.6 uses the same `edit` permission
  for both. See [Limits](#limits) before approving a request.
  With session guards on each is refused by name, with the guarded command to use instead
  ([the table](#opencodes-session-and-worktree-tools)); none of them is an equivalent of OpenCode's tool, since each
  applies this plugin's own rules, such as the cleanup's delete decision for a worktree it cannot prove merged.
- `opencode_models`: searches the models available to use.
- `opencode_list_mcp_events`: the types of events an MCP server pushes, to trigger an automation with.
- `opencode_artifact_*`: OpenCode's artifacts, behind its `artifacts` flag.
- `automation_*`: a project's jobs, each a prompt, a Code Mode script, or a shell command,
  run once at a set time, on an interval, on a cron, or on an MCP server's event.
- `machine_*`: the other computers the server can work on, behind the `machines` flag: `list` them, those still waiting
  to join among them, `copy` and `move` a file between two of them, and `forward` and `unforward` a port of one to another.
- `cd`: changes the session's working directory, to a path on a paired computer among them, behind the `machines` flag.
- `console_watch_*`: wakes the session when a Slack thread or a GitHub pull request, issue, commit or Actions run
  changes, or an MCP server sends an event: `watch`, `unwatch`, list its `watches`, and list the `events` to follow.
  They register only while OpenCode Console is connected.
- `classify`: labels content, or rates it, through a model that answers with probabilities rather than text,
  while a decision model is available.
- `handoff`: returns a side thread's result to the session that opened it.
- `cancel`: stops a background job of this session, behind the `full_codemode` flag.
- `browser_*`: the browser plugin's tools.
- `generate_image`: an image from an image model, while one is available.
- `generate_video`: a video from a video model, while one is available.

### Payload fields

Each field a script of `hooks.json` reads from its payload, itself or through the rules it calls, and where the bridge
takes it from on OpenCode. By the types of `@opencode/plugin@2.4.1`, a tool event carries `tool`, `sessionID`, `agent`,
`messageID`, `id`, and `codemode`, `info` when OpenCode has the tool's, and the tool's `input`; after a call, also
`status`, and `result` when the call completed. The idle hook, `experimental.idle`, carries `sessionID` and
`background` alone, and the `session.deleted` event `sessionID` alone. The bridge sends the `PostToolUse`,
`SessionStart`, `SubagentStart`, `Stop` and `SessionEnd` fields on the routes of
`EVENTS`, and the `PreToolUse`, `UserPromptSubmit` and `PreCompact` fields on the routes its tests reach
through the `events` seam. None means no OpenCode hook or session read gives the field, and the checks that need it are in
[Limits](#limits).

| Field | Read by | OpenCode source |
| --- | --- | --- |
| `hook_event_name` | OpenCode's adapter's `detect`, which tells a hook's payload from a shell's environment | The bridge, from the route's standard event |
| `opencode` | OpenCode's adapter: `payloadMark`, and `hookInput`, which hands `info` to the name table | The bridge: `version`, the plugin context's `app.version` when it is text, and `info`, the part of the event's `info` the name table reads, `{ name, namespace }`, or `{}` when it holds no such pair; and on a guarded shell call `started_at`, the root session's `time.created` in epoch milliseconds, from the walk to the root, which the [stale body rule](../hooks.md#bash-rules) reads (`capabilities.sessionStartedAt`), left out when the walk is unfinished |
| `turn_id` | Codex's adapter, as its payload mark | None |
| `effort` | `hook-session-start.mjs`, for a subagent's effort line, through Claude Code's adapter (`subagentEffort`, which reads `effort.level`) | None: the OpenCode adapter reads no effort |
| `session_id` | `hook-agent-gates.mjs`, `hook-bash.mjs`, `hook-bash-post.mjs`, `hook-write.mjs`, `hook-mcp-github.mjs`, `hook-tracker-pre.mjs`, `hook-tracker-post.mjs`, `hook-agent-post.mjs`, `hook-session-start.mjs`, `hook-prompt.mjs`, `hook-stop.mjs`, `hook-subagent-stop.mjs`, `hook-session-end.mjs`, and every hook's refusal row (`lib/hook-deny.mjs`) | The event's `sessionID`, followed up its parents to the root session ([Session ids](#session-ids)) |
| `agent_id` | `hook-agent-gates.mjs` and the guards it calls, `hook-bash.mjs` and its rules, `hook-bash-post.mjs`, `hook-tracker-pre.mjs`, `hook-tracker-post.mjs`, `hook-agent-pre.mjs`, `hook-agent-post.mjs`, `hook-enter-worktree.mjs`, `hook-plan-exit.mjs`, `hook-session-start.mjs`, `hook-prompt.mjs`, `hook-subagent-stop.mjs`, `hook-session-end.mjs`, and every hook's refusal row (`lib/hook-deny.mjs`) | The event's `sessionID`, when it is a child session's |
| `agent_type` | `hook-agent-post.mjs` | Only a completed child dispatch with a successful parent walk gets the calling session's role. Optional pre-tool gates still apply every `agents` entry to a child ([Agents](../config.md#agents)). |
| `cwd` | Every script but `hook-compact.mjs` | A tool event: a shell call's `workdir`, which no other tool's input is read for, `~` from the home folder, resolved by path from the session's folder, else the session's folder from a session read; on `execute.after`, a call whose folder neither names is skipped, as [Hooks](#hooks) says. Any other hook: the root session's folder, from its session read, and a child's `--subagent` start the child's own. `SessionEnd`: the root's last folder a finished walk gave, since a deleted session is not read |
| `tool_name`, `raw_tool_name` | `hook-agent-gates.mjs`, `hook-bash.mjs`, `hook-mcp-github.mjs`, `hook-tracker-pre.mjs`, `hook-tracker-post.mjs`, `hook-agent-pre.mjs`, `hook-agent-post.mjs`, `hook-ask.mjs`, `hook-enter-worktree.mjs`, `hook-plan-exit.mjs`, and every hook's refusal row (`lib/hook-deny.mjs`) | The event's `tool`, mapped by the adapter's `hookInput` through the name table the bridge picks its routes by: a built-in tool as the standard tool of its job, and an MCP tool as `mcp__<server>__<tool>` from `info` |
| `permission_tool_name` | `hook-agent-gates.mjs` | None: the adapter sets none, as no OpenCode tool is known to run under another tool's permission rules |
| `sandbox_escape` | `hook-agent-gates.mjs`, through its sandbox escape guard (`lib/confine-guard.mjs`) | None: OpenCode's shell tool input asks for no sandbox escape, and the adapter maps none |
| `tool_input.command` | `hook-bash.mjs`, `hook-bash-post.mjs`, `hook-agent-gates.mjs` and the guards it calls | The shell tool's input, which names it `command` too, so it needs no mapping. Its `workdir` is read by the bridge alone, as `cwd` |
| A file edit's path and text | `hook-write.mjs`, `hook-markdown-wrap.mjs`, `hook-agent-gates.mjs`, each through `fileEditOf` alone | The adapter's `fileEdit` reads `edit`, `write` and `patch` inputs. By default only `hook-markdown-wrap.mjs` runs after the edit. Session guards add `hook-agent-gates.mjs` and `hook-write.mjs` before the edit. |
| A file read's path | `hook-agent-gates.mjs`, through `fileReadOf` alone | The adapter's `fileRead`: `path` of the `read`, `grep`, and `glob` tools' input, the call's folder when unset |
| An MCP tool's input | `hook-mcp-github.mjs`, `hook-tracker-pre.mjs` | The event's `input`, as the server takes it, once a route runs before a tool call |
| The input of `Agent`, `AskUserQuestion`, and `EnterWorktree` | `hook-agent-pre.mjs`, `hook-agent-post.mjs`, `hook-ask.mjs`, `hook-enter-worktree.mjs` | OpenCode has no `EnterWorktree`. The adapter maps a native `subagent` call's `agent` to `subagent_type`. After dispatch, a child `sessionID` in the input marks a resume. A returned ID alone does not. |
| `tool_response` | `hook-bash-post.mjs` (`shellOutput`), `hook-tracker-post.mjs` (`toolResponse`), `hook-agent-post.mjs` | A completed call's `result`. An MCP call's, direct or in code mode, is `{ output, content }`: OpenCode 2.7.0 sends the server's `structuredContent` as `output`, its only top-level name (an MCP app's answer also keeps it at `metadata.mcpApp.structuredContent`), and its blocks as `content`, whose text need not be JSON. With no `structuredContent`, `output` is the text blocks joined by newlines: `null` when that text is empty, and, when the tool declares no output schema and the text starts with `{` or `[`, parsed as JSON or left as the string when that fails. So an object `output` alone does not show that the server sent `structuredContent`. `toolResponse` lists the result itself, then `output` when it is a non-array object, then the first text block that parses, only when that value is a non-array object. Each caller picks among them its own way: the workspace reader takes the first with a usable value, so `output` wins a conflict only when it holds the field (`test/opencode-adapter.test.mjs`, the conflicting workspaces case), and the issue-text reader keeps the later of two equally complete reads of one issue (`test/project-issue-text.test.mjs`, the later of equals). `test/fixtures/hosts/opencode/tracker-read-structured.json`, a live Code Mode read, shows structured `output` beside a plain-text block. For `subagent`, the adapter reads `output` and `metadata` to identify the child and mark a [background launch](#limits). The result is a launch receipt, not the child's final report. |
| `transcript_path` | `hook-agent-gates.mjs` (the Human's typed prompts, which lift a session's unattended mark), `hook-subagent-stop.mjs` (the requests a subagent's transcript copies from its parent's), `hook-prompt.mjs`, `hook-stop.mjs`, `hook-session-end.mjs`, `hook-plan-exit.mjs`, and the rules of `hook-bash.mjs` and `hook-mcp-github.mjs` that read the Human's answers or a commit's author | None: OpenCode keeps a session in its own store, which no transcript reader of this plugin reads (`transcripts: false`) |
| `agent_transcript_path` | `hook-subagent-stop.mjs` | None, for the same reason |
| `handoff_request` | `hook-subagent-stop.mjs`, through `reportRequest` and `deliveryRequest` (`lib/brief-markers.mjs`), which stand in for the brief a host with a transcript keeps | At a child idle, the `Handoff file:` markers the bridge parsed out of the prompt of the dispatch that launched that child, with `started_at`, the child session's `time.created`, supplied only while every identity field of the kept brief still matches the session read (`opencode/briefs.mjs` `briefFor`). The prompt itself never travels, and a later resume replaces neither the markers nor the time. `settled: true` is added when the idle snapshot's last assistant message carries `finish: "stop"` with no `error` and no `retry` (`opencode/call.mjs` `settledTurn`), which is the host's vouch that authorizes the delivery write and nothing else; with no `settled` the request is checked for reporting alone ([the delivery check](../hooks.md#delivery-check)) |
| `stop_hook_active` | `hook-stop.mjs`, `hook-subagent-stop.mjs` | The bridge's own state for each session: false on a turn's first idle, true on the idle after a send-back the session admitted ([Hooks](#hooks)). With no value, neither hook sends a stop back |
| `last_assistant_message` | `hook-prompt.mjs` (names), `hook-stop.mjs` (the announce, merge hand-back, and hand-back checks), `hook-subagent-stop.mjs` (the delivery check and the final report) | At idle, the last assistant text from `session.context`. At a root prompt, only a final `stop` reply followed by at most idle events, up to 32,768 UTF-16 code units. A failed or timed-out read supplies nothing. At a root prompt the advisory prompt helper runs either way, with the field left out when nothing was supplied, so the names reminder is skipped and the handoff lines still come. |
| `review_evidence` | `hook-stop.mjs` ([review-loop check](../hooks.md#review-loop-check), `reviewLoopOwed`) | At root idle with `stop_hook_active: false`, busy or not, the bridge takes only `kind` (`dispatch` or `running`), `pr` (pull request number) and `head` (commit SHA) from a qualifying review result in the current `session.context` snapshot. Once the review-loop check's own send-back has told the session, the bridge omits this field on later idles for the same session and user message ID. It is the send-back that commits that answer, not the supply: another Stop check may win the idle, and nothing here re-derives the step from the turn, so a stop sent back by the announce check leaves the step owed and a later idle of the same turn is supplied the same field again. That carrying is this bridge still reading the step from its own snapshot, and no promise that anything names the obligation later: a step only the payload holds returns while this host still supplies it, and no longer. That answer lives in the bridge's own process, and the hook's [continuation object](../hooks.md#the-continuation-object) backs it, not replaces it: the record in the project's continuation store outlives the bridge, so a restarted bridge that supplies the same evidence again adds no second send-back. Both hold, and the record is written only by the send-back that names the obligation. |
| `dispatch_evidence` | `hook-stop.mjs` ([the dispatch record](../hooks.md#the-dispatch-record), `reviewLoopOwed`) | At root idle with `stop_hook_active: false`, busy or not, the dispatches the bridge saw that root make, oldest first, each as `child`, the child session, and `marker`, the absolute `Handoff file:` path the bridge parsed out of the prompt the dispatcher wrote. A call that resumes a child counts, because replacing a brief means resuming the child that already has one: the root's newest brief is a dispatch of that child beside the one it superseded, while the files the child may write stay the ones its original launch named, which no resume replaces. The prompt itself never travels. The bridge keeps the eight latest a root, deduplicated at each dispatch's last mention, cleared whole at 256 roots and at that root's deletion, and keeps them whether or not `sessionGuards` is on. It supplies every one it holds on every settled root idle, and removes none at an idle, because a root may dispatch twice before one idle and the later brief does not retire the earlier one's work: the record in the project's continuation store, which outlives the bridge, is what keeps the session from hearing the same brief twice. |
| `background_tasks` | `hook-stop.mjs` (the merge hand-back check; the announce and review-loop checks do not read it, because a busy idle is the turn each of them exists for), `hook-subagent-stop.mjs` (the running-children check) | The idle hook's `background`, which the bridge sends as it came, as `opencode.background`, which the adapter maps. Its entries name a `kind` and no standard `id`, `type`, or `status`: a `shell` entry's id is its `shellID`, a `subagent` entry's its `childSessionID`, a `codemode` entry's its `jobID`, and an `image` or `video` entry has none. The stop checks count only an entry with a string `id`, so the mapping gives an entry of the idle session's own the id its kind names, and a descendant's entry none |
| `prompt` | `hook-prompt.mjs`, for its handoff lines alone | None reaches it: on every root prompt, the bridge's `prompt` callback runs the script's body through the advisory prompt helper, `names-reminder.mjs`, whose payload has no `prompt` field. Neither handoff line needs it here: OpenCode lists no clear route to cancel, and the line that tells a session that handed off to [the background route](#the-background-route) which session took the work reads only the session's id |
| `source` | `hook-session-start.mjs`, for a clear alone | None: OpenCode's `session.created` event names no source such as a clear, and the value is read only on a host with the clear route |
| `reason` | `hook-session-end.mjs`, for a clear and for the session row | None: the `session.deleted` event gives no reason, so no clear is seen there; with no `transcript_path` either, the hook writes no session row |
| `custom_instructions` | `hook-compact.mjs` | None: the compaction hook takes no instructions of the Human's, and the hook prints its checklist when the field is missing |

## Session ids

- By the 2.4.0 source, every command OpenCode's shell tool runs has `OPENCODE=1` and `OPENCODE_SESSION_ID`, the
  calling session's id. OpenCode 2.6.4 confirmed `OPENCODE_SESSION_ID` for a root, a direct child, a resumed child and a grandchild.
  `OPENCODE=1` remains source-only. The adapter reads the session ID as the command's session.
- The snapshot reads no host variable, so in an OpenCode shell pass the session to it:
  `aidrian session snapshot --session "$OPENCODE_SESSION_ID"` shows that session's pull requests.
- The bridge files a subagent's rows under the root session: it follows each session's `parentID` up to the root, at
  most 8 steps, and sends the root as `session_id` and the calling session as `agent_id`, as a subagent's rows land on
  Claude Code. A read counts as the session only when it gives an object whose `id` is the id asked for, as 2.4.1's
  `Session.Info` always carries, so `{}` or an error object is no session.
  The bridge reads a session's parents on each call, with its folder, and keeps each parent link a read gave, the 256 used
  last. A session a read once named a parent for stays a subagent while the link is kept: its delete event
  keeps its link, so a late call of it, or of its own child, stays under its root.
  A walk finishes at a session whose read names no parent and that holds no link, and that session is the root: the call
  is the root session's own only when the walk finished without a step. A read that fails, comes past the 2 s cap, or
  gives no session, a walk that runs out of its 8 steps, as on a cycle, and a walk that ends at a linked session are
  unfinished. Such a call is sent with the id the kept links lead to as `session_id`, 8 of them at most, the calling
  session's own id when it holds none, and the calling session as `agent_id`, never as the root session's own call, so a
  child's call keeps its root session's holds. The optional agent gates judge it as the strictest
  subagent ([Agents](../config.md#agents)). A start, stop, prompt, or compaction runs
  nothing for an unfinished walk.
- A subagent's own shell names the child session in `OPENCODE_SESSION_ID`, so that command run there shows none of
  the root session's pull requests, and a run it records is [not the root's](#runs-that-outlast-a-call).
  An `aidrian plan` mark made there files its [session record](../project-folder.md#marking-a-plan) under the child's
  own id, never the root's. Verified by `node --test` (`test/plan-cli.test.mjs`), not live. The cockpit reaches it
  only by passing the child as a `--member` of the root's snapshot ([the plan row](#the-cockpits-plan-row)).
- A command in an OpenCode that was itself started from a Claude Code or Codex shell reads the outer host's session:
  the variables of that host stay in its environment, and detection asks OpenCode's variables last. A hook the bridge
  runs is OpenCode's by its `opencode` mark, whatever variables the process inherited. A background service that a
  command in a Claude Code or Codex shell started gives that host's variables to every OpenCode session it serves, so
  their shell commands read the outer host's session too; restarting the service from a plain terminal clears them.
  The snapshot command above still names the OpenCode session, since it passes `OPENCODE_SESSION_ID` itself.
- `node scripts/opencode-agent-gates-proof.mjs` verified the shared agent gate on OpenCode 2.7.0 in a disposable
  standalone project with a scripted loopback model. Only the test bridge enabled the gate. With `agents.reviewer.deny`
  set to `["Write"]`, the `build` root created `allowed.md` and dispatched `general`. The child received the rule's
  refusal and `refused.md` stayed absent. The hook received the root session id on both writes and the child's id as
  `agent_id` only on the second. With no `agent_type`, that child meets every agent gate. The proof checks the host's
  parent link, hook inputs and exits, model results and disk. The sanitized fixtures replay both paths under both identities;
  `--capture` writes them from the run.
- `node scripts/opencode-identity-proof.mjs` verified a direct `general` child of `build` on OpenCode 2.6.4.
  The child's `parentID` matched the root, and each shell's `OPENCODE_SESSION_ID` matched its own session.
  The [child guard probes](#child-guard-probes) also checked a resumed child and a grandchild.

## Runs that outlast a call

A shell call still running at `execute.after` gives the [check-run record](../hooks.md#check-runs) nothing, and neither does a
plain background shell: its wake text calls every end `completed`, and the installed plugin does not collect the
`shell.exited` event. Such a run never counts. Start it as `aidrian test run -- <command>`, which
[records its own result](../hooks.md#runs-that-outlast-a-call) with the exit status aidrian saw:

- In a root session the row lands in the record the pull request body rule reads, so the run counts, in the background too.
- In a child session it does not count in the background. The shell names the child in `OPENCODE_SESSION_ID`, the hooks file
  under the root, and nothing a command can read there names the root: the bridge learns it from the host's session API,
  the shell's `create.before` event carries no session id to set a variable by, and the dispatch log gets a foreground
  child's row only once that child ended. The last line on stderr names the child's session. Run a long suite in the root
  session, or in the child's foreground with a timeout that covers it, where the hook files the row under the root.

The [pull request body rule](../hooks.md#bash-rules) itself runs only with [session guards](#optional-session-guards).
Verified by `node --test` (`test/test-run.test.mjs`) with a named root and child, not live: whether a background shell of
the installed plugin leaves its row is unknown.

## Troubleshooting

The bridge's [notices](#session-hooks-and-what-reaches-the-model) cover setup failures and loss of the
`session.deleted` stream. For individual skipped calls, check the trace. With `AIDRIAN_OPENCODE_TRACE` naming an absolute file in the
environment OpenCode's plugins run in, the bridge appends one JSON line a step, `{ at, step, script, status, count }`,
each field after `step` only where it applies, to that file, which it creates owner-only; a file already there keeps
its mode. `at` is the time, `script` a hook script's file name, `status` a word or a number from the table below, and
`count` a number: how many calls this setup of the bridge has counted unguarded, on an `unguarded` line.
It never writes a command, a path, a payload field, stderr, or stdout there, a value of another shape is left out, and
a relative path writes nothing.
Set it as `AIDRIAN_NODE` is set, with the service stopped: on Linux `service set` refuses while the service runs,
with `Error: Server process <pid> is still running`, and changes nothing ([Running aidrian](#running-aidrian)):

```sh
opencode service stop
opencode service set env AIDRIAN_OPENCODE_TRACE /absolute/path/to/trace.json
opencode service start
```

A command that runs its own private server, `--standalone` or `opencode run` with no service, takes the variable
from its own environment instead, and the service's copy reaches only the service's sessions. Set that way, on
macOS 26.7.5 the managed service's own sessions wrote `setup` and every hook exit to the file, one `setup` for each
project folder it loaded the plugin for ([Install trial outside a checkout](#install-trial-outside-a-checkout)).

Read a row by what it says, not by where it sits. Each row is written where its own registration or call reached, so
which hooks a session routes, and which of them OpenCode refuses, decide what stands between any two rows: more than
one ordering is correct, and the table below fixes none. The one position the bridge does fix is the receipt's own:
`registerAll` in `opencode/bridge.mjs` writes that row as soon as the two registrations it reports on have been
attempted, so nothing registered after it can change what it says.

| `step` | When | `status` |
| --- | --- | --- |
| `setup` | Once, when OpenCode loads the plugin | Successful callback registrations excluding `create.before`. Default: 5 (`execute.after`, `experimental.idle`, `context`, `prompt` and `compaction`). Session guards: 6 (adds `execute.before`; both stop routes share idle). No Node or unreadable route list: 2 when OpenCode takes both notice-only hooks, `context` and `compaction` ([the compaction callback](#the-compaction-callback)), one fewer for each it refuses. |
| `receipt` | Once per setup, so that its absence never has to be interpreted | `registered`, this setup published the identifier a [guard receipt](../hooks.md#the-guard-receipt) is read against; `unregistered`, it published nothing; or `shell`, it registered the blocking tool hook but not `create.before`, so no shell of the session carries the identifier and no reader there can read a receipt as its own. The status reports those two registrations and no others, so no other refusal changes it. `test/guard-receipt-bridge.test.mjs` holds each state against the setup that produces it |
| `off` | Once, at setup, when it found no Node | `node` |
| `unregistered` | Once per setup if the event subscription is missing or fails, including during delivery | `session.deleted`, without event data or error text |
| `unregistered` | At setup, for each OpenCode hook that failed to register, and each route whose script is not on disk | The OpenCode hook, such as `execute.after`, or `missing` for a script not on disk at setup, whose route stays registered: each call checks again, as a `run` with `missing` until the script is restored. The `script` field is an optional attribution, not a measure of the loss: where the bridge can attribute the refusal to a named script it writes one row for each, and where it cannot it writes a single row with no `script`, which the hook in the status identifies. A scriptless row is never evidence that no script was lost, since the refused callback can be one that runs scripts. `test/opencode-bridge.test.mjs` holds rows of both shapes |
| `run` | Each time it ran a script, or found it gone | The exit code or signal, `timeout` when it killed the script at its time, a start error's code, such as `ENOENT`, or `missing`, a script not on disk when the call came, which it does not spawn, or gone when it exited 1, and it runs again on the first call after it is restored; each of the last two ends that call alone, and on a blocking route refuses the call, a root session's own as much as a subagent's |
| `skip` | A call, or a session's start, stop, prompt, compaction, or end, it sent nothing for, and once at setup for a route list it could not read | `status` (after a call that did not complete), `command` (after a shell call whose `command` is no text), `session` (no session id, a session's end included), `cwd` (after a shell call whose `workdir` names no folder here, such as one on another machine, or whose session's folder is gone or could not be read while its `workdir` is neither absolute nor `~`, before a start, stop, prompt, or compaction route whose session's folder is not on disk, and at the end of a root whose last folder is not on disk), `unguarded` (a tool whose name the leaf does not read, such as an MCP tool with no `info`, with `count`, how many such calls this setup has met), `wrapper` (Code Mode's outer `execute`, before and after the call, whose program's own calls are each judged), `read` (a walk that did not finish ([Session ids](#session-ids)), before a start or a prompt or compaction route, and the end of a session the bridge cannot tell is a root ([Session end](#session-end))), `subagent` (child idle without `SubagentStop`, idle with unreadable ancestry even with guards on, or child end since only roots run `SessionEnd`), or `routes` (at setup: `routes.generated.json` is missing or no JSON list, so no tool hook is registered) |
| `refuse` | A call the before-call hook refused | `unknown` (unidentified tool, before route selection), `reserved` (one of [OpenCode's session and worktree tools](#opencodes-session-and-worktree-tools) other than `opencode_session_move`, by name), `move` (a session move, `opencode_session_move`), `hook` (a script's exit 2), `rewrite` (conflicting rewrites or an unsupported `subagent` replacement), `spawn` (a call whose script did not start, and that nothing else refused in words), or `codemode` (Code Mode's outer `execute` while `codemode_agents` or `full_codemode` is on in the registry's tool list, `OPENCODE_FLAGS`, or a config document's `experimental`, or while the tool list or a config document cannot be read ([Limits](#limits))) |
| `send-back` | A session a stop route sent back, once the session admitted the message | `stop` |

- No `setup` line: OpenCode did not load the plugin, or the variable is not in its plugins' environment. Check the
  entry, and that `opencode --version` prints 2.0 or later.
- An `off` line: no Node on the service's `PATH`. Set `PATH` or `AIDRIAN_NODE`, then restart the service
  ([Running aidrian](#running-aidrian)).
- A `receipt` line reading `unregistered`: expected of any install that asks for no session guards, and no failure.
  It says this setup published nothing a guard receipt can be read against, which is what an install with no tool
  guard to vouch for has to say ([the guard receipt](../hooks.md#the-guard-receipt)).
- An `unregistered` line: OpenCode refused that hook, so nothing the bridge would have run on it runs in that process,
  or the script is `missing` from the installed package at setup. The hook in the status is what identifies the
  refusal; the `script` field attributes it to a named script only where the bridge can, so an absent one says
  nothing about whether a script was lost. A missing script is checked again on each call, so it runs
  once restored, with no restart; until then it runs nothing, and a script missing when its call checks it, or gone
  when it exits 1, refuses the call on a blocking route, a root session's own as much as a subagent's. The bridge gives the session a notice of it, as
  of `off` and of `routes`; when `context` is the hook that did not register, the trace is the sign.
- `skip` with `cwd`: the call's `workdir` names no folder on this machine, or the session's folder is gone, as a
  removed worktree's is, or could not be read, and no absolute `workdir` names the folder instead.
- `run` with `0` and no row: the folder holds no project with `.aidrian/`, or the command made no pull request call
  the [session ledger](../hooks.md#session-ledger) records.
- `aidrian: command not found` in a session that ran the command earlier, and the full path from its start line failing
  the same way: the installed copy's folder was removed under the running session, as a cache cleaner removes it
  ([Running aidrian](#running-aidrian)), which the bridge's notice `aidrian's installed bin/ folder is gone from disk` names.
  Only the files back at that exact path reach the session that is running,
  and a session started in the same service reuses the copy that service loaded, so `opencode service restart` drops the
  copy and the next session or plugin-loading command loads the plugin again; confirm in a fresh session of the project
  that `command -v aidrian` names a folder inside the intended package, and that the check the task needs ran there,
  read by its own result rather than by a `run` line, which also stands for a missing script, a timeout and a failed
  exit and names no session. In a checkout that vendors the plugin, run `./plugins/aidrian/bin/aidrian` for the rest
  of the task, unless session guards are on, their blocking route (`execute.before`) registered, and the guard scripts are
  gone too, which then refuse the call before it runs. It brings back the command alone: a hook whose script went
  with the folder stays missing, with its records and checks; with `scripts/` intact the hooks still run. With no such checkout the
  session has no copy of its own to run and says so, and a bare `aidrian` that still answers is another copy on the
  `PATH`, silently, whose version is not known to be the one this session's hooks ran.
- `plugin list`, `check` or `update` ending in a stack trace that names `Managed service port <port> on 127.0.0.1 is
  already in use by PID <pid>`: a second OpenCode home on this machine, such as one with its own `XDG_CONFIG_HOME`,
  takes the same default managed port as the first. On Linux the same collision named no PID: `Managed service port
  <port> on 127.0.0.1 is already in use by another process`, under `Error: Server process exited with code 1`. Give
  the second home its own port, as that message says, with its service stopped:
  `opencode service stop`, `opencode service set port <port>`, `opencode service start`. Checked on 2.6.7.

What OpenCode 2.4.0 showed with the plugin folder loaded by a path entry, as `test/hosts.test.mjs` loads it, and by
the Git entry `plugin add` wrote, with `--standalone` on every call but those that name `--server`:

- The loader takes the package's server entry, `opencode/server.mjs`, whose default export is
  `{ id: 'aidrian', setup }`. From the Git install, OpenCode's log names that entry inside the installed package.
- `opencode models --standalone` loads plugins, and its trace holds the `setup` line, written owner-only.
- The plugin context names OpenCode's version as `app.version`, `2.4.0`, which the bridge sends in its `opencode`
  mark.
- `opencode plugin list --standalone` prints `No plugins found` whatever is installed: it asks its private server
  before any plugin has loaded. Against a server whose plugins have loaded, `plugin list --server <url>` names a
  path entry as `aidrian  local  <path>`.
- The commands that wait for plugins, such as `models`, wait 5 seconds and then go on without them: with a probe
  plugin whose setup took 12 seconds, `models` printed its list at 5.2 seconds and ended at 8.2, once its private
  server stopped. The bridge, loaded after the probe, wrote no `setup` line in that command, so another plugin with a
  slow setup can keep it from running, as a loaded machine can on the first start.
- A server plugin's `console.error` goes to the private server's standard error, which a command shows only with
  `--print-logs` or `OPENCODE_PRINT_LOGS=1`; its `console.log` is shown nowhere, and neither reaches OpenCode's log
  file. Where the background service sends them has not been checked.

## Rules for the other hosts' sessions

These rules hold Claude Code and Codex sessions, the hosts whose hooks run the guards. A session no Human attends on
either is refused a write of OpenCode's host files in the places below, and the OpenCode commands below; a subagent
and a session the background handoff route started are also refused a start of an OpenCode session. They do not
cover every place an OpenCode session loads from ([Limits](#limits)). OpenCode declares no
`capabilities.projectStart`, so `aidrian project start` launches no issue session; `aidrian project init` does not
check it, and an eligible attended session can still leave an active run that someone has to manage or end with
`aidrian project end`. Its one unattended route is the handoff's [background route](#the-background-route): with both
of its switches on, it can start a session no person attends when enabled and eligible, over the managed OpenCode
service and after a passing handoff gate, even with session guards off, the default.

**Host files at a checkout's root.** `.opencode` and `.agents`, folders refused with all they hold, and
`opencode.json` and `opencode.jsonc`, files, also met through a hard link: `.opencode/plugins/` loads code into the
next OpenCode session in that checkout, either config file can name plugins, and OpenCode loads skills from
`.agents/skills/`. The agent gate hook refuses their writes to a session no Human attends in its own worktree, each
checkout nested in it, and its attempt's clone ([Agent gates](../hooks.md#agent-gates)). A protected name ending
`.json` or `.jsonc` is a file; any other is a folder. So a session no Human attends no longer edits a project's
`.agents/plugins/marketplace.json` or `.agents/skills/`, as it never edits `.claude/skills/`.

**Between a session's place and the checkouts nested in it.** The same root names of every host, Claude Code's
`.claude` settings and folders and `.mcp.json` among them, in each folder strictly between the session's worktree and
a checkout git lists inside it, such as `.claude/`, `.claude/worktrees/`, and `.worktrees/` of a main checkout that
holds task worktrees. OpenCode loads those of every folder above a session's start folder, and a worktrees folder is
git-ignored, so a file planted there would reach every session started in a task worktree below with no review. The
worktrees folder `git.worktrees.dir` names, `.worktrees` by default, is held so whether or not a checkout is in it
yet, and so is each folder between it and the main checkout. Any other folder between is told from the checkouts git
lists on that call, so a host's own worktrees folder, such as `.claude/worktrees`, holds no refusal while no checkout is
nested in it (the residuals below).

**In the temporary folders.** In `TMPDIR`, `/tmp`, and every folder below them, any host file a host loads from any
depth: the union of every host's nested list, here the `.opencode` and `.agents` folders and config files OpenCode's
adapter lists and
Claude Code's `.claude` folder's skills, agents, commands, hooks, workflows, and settings, and any `SKILL.md`; and
any instruction file a host loads from every folder above a session, `CLAUDE.md`, `CLAUDE.local.md`,
`.claude/CLAUDE.md`, `AGENTS.md`, or `AGENTS.override.md` (each adapter's `instructionFiles`), since a review's exec
reviewer, such as `claude -p`, starts in a base checkout under `TMPDIR`. An
OpenCode session started anywhere below such a folder would load it with no sandbox. The refusal says it is "a host
file a session started below that temporary folder loads". A copy, move, or link is judged by the path it names and by
the name it makes inside a destination folder, the source's relative path under `rsync -R` and `cp --parents`, not by
what a copied or moved folder holds: `mv stage .opencode`, `cp pkg/opencode.json <tmp>/x/`,
`rsync -aR p/.opencode/plugins/x.js <tmp>/w/`, and `ln -s` that names a host file as the link or as its target are refused. Other
files there pass, as before, and a state folder or a checkout inside a temporary folder keeps its own rules.

**At any depth of a confined clone.** Any path with a `.opencode` or `.agents` part, and any `opencode.json` or
`opencode.jsonc`, in any case, by a file tool, the shell, a link's target, or a glob that may reach one. OpenCode 2.4.0 loads the
`.opencode` folder and the `opencode.json` of the folder a session starts in and of each folder above it, and none
below it: a probe plugin in `pkg/.opencode/plugins/` and one that `pkg/opencode.json` names ran when a command started
in `pkg`, not when it started at the project root, and the root's two ran from both. So a nested one loads into every
session that starts at or below its folder, and in a confined clone they are held wherever they lie. Its plugin
folders, `plugin/` and `plugins/`, load a `.js` or `.ts` file, or a folder; a `.mjs` file there is not loaded.

What OpenCode 2.4.0's log and source show of that walk: it goes up to `/`, with no stop at a git repository's root
(a command started in a checkout watched the folders above the checkout too); and in each folder it reads `.claude`
and `.agents` as well as `.opencode` (the log shows it watching `skills` inside them).

What `.claude` and `.agents` feed, as read from the 2.4.0 binary as text, not seen in a run. Its function
`ConfigDiscovery.discover` walks up from the start folder through `FileSystem.up` with no stop folder, and in each
folder looks for `.claude`, `.agents`, `.opencode`, `opencode.jsonc`, and `opencode.json`. Its `claude` list is
`~/.claude` and each `.claude` folder found; its `agents` list is `~/.agents` and each `.agents` folder found. The one
caller of `Config.compatibility()`, which returns those lists, is the plugin `opencode.config.compatibility`: it joins
`skills` to each folder of both lists, watches it, and reads every skill file `SkillScan.scan` lists there, each
`SKILL.md` up to six folders down and each `.md` file in `skills` itself, then adds the parsed skills to the session.
So both feed skills, from `<folder>/.claude/skills` and `<folder>/.agents/skills`. `.claude/skills` is already Claude
Code's host file, at a root and at any depth; OpenCode's adapter holds `.agents` whole, which Codex also uses, for its
plugin marketplace. The binary's other `.claude`
strings sit in an embedded copy of the Claude Agent SDK, which runs Claude Code and names Claude Code's own settings;
no other reader of a project's `.agents` was found.

**Auto-merge.** A pull request that changes `.opencode`, `.agents`, `opencode.json`, or `opencode.jsonc` at any depth
keeps auto-merge off, as do the plugin's own `opencode/` and `package.json` ([Auto-merge](../config.md#auto-merge)).

**Commands.** A subagent, and a session the background handoff route started, may not start or resume an OpenCode
session outside the [handoff gate](../handoff.md#the-gate); the refusal says the command "starts or resumes a session
of OpenCode". Every `opencode` command line counts as a start but `-h`, `--help`, `-v`, `--version`, and
`--completions` first, and these nine: `debug paths`, `mcp add`, `plugin add`, `plugin remove`, `service status`,
`service stop`, `service get`, `service set`, and `service unset`. A `-h` or `--help` past the first word and before a `--`
reads a command's help, as `opencode serve --help` does, and starts nothing, unless the line holds a word the shell
expands, such as a variable or a brace list. The lists were read from the help of OpenCode 2.4.0
on 2026-11-23, failing closed: a command whose help takes `--server` talks to the background service, which OpenCode
discovers or starts, and a started service serves sessions, so it counts as a start. So do `upgrade` and `update`,
which may restart the service, `uninstall`, `auth export`, whose help was not read, and any word a later version adds.

A session no Human attends, and its subagents, may not run the subcommands that write OpenCode's config, a credential,
a pairing, the session store, or the program itself: `mcp add`, `mcp auth`, and `mcp logout`; `auth` whole, with
each of its subcommands; `plugin add`, `remove`, and `update`; `service set`, `unset`, and `stop`; `machine add` and
`remove`; `pair`; `session import` and `delete`; and `uninstall`, `upgrade`, and `update`. A subcommand is found
past the global options that take a value: `--server`, `--log-level`, `--completions`, `--session`, `-s`, and
`--prompt`.

Both guards read a package runner as the program it runs: `npx`, `bunx`, `npm exec`, `npm x`, `pnpm dlx`,
`pnpm exec`, and `yarn dlx` of `@opencode/cli` or `opencode-ai` run `opencode`, and of `@anthropic-ai/claude-code`
run `claude`. No list of the runner's options is kept: the program is the first word after the runner's own word,
such as npm's `exec` or pnpm's `dlx`, that names a host's program or package, wherever the runner's options stand, so
`npm --cache /d exec opencode run x` and `pnpm --dir x dlx opencode-ai run x` count (`lib/package-runner.mjs`).
The program the runner plainly runs is checked as well, so a host's name later in the call, as
`npx npm publish opencode`, leaves `npm publish` refused.
Its false refusals, to a subagent or a session no Human attends: a runner call that names a host's program as a later argument
of another program, such as `npx prettier claude` to the session-start guard or `npx prettier codex login` to the
config guard, and a runner option's value whose last path part is a host's program, such as
`npx --cache /tmp/opencode prettier x` to the session-start guard, since the runner's options are not parsed.

**A confined clone.** On Claude Code's confined start, the clone gets empty `.opencode` and `.agents` folders, and
`opencode.json` and `opencode.jsonc` holding `{}`, as placeholders, each file kept out of git through the git folder's
`info/exclude`, so on Linux the sandbox's denial holds on a path there at launch; an empty folder needs no exclude
line, since git shows none. An entry the clone tracks stays as it is, such as `.agents/plugins/marketplace.json`.
Codex's confined start declares no placeholders, so its clone gets none ([Codex](codex.md#project-start)). A clone
whose index tracks `.opencode`, `.agents`, `opencode.json`, or `opencode.jsonc` as a link, at its root or any depth, is
refused at start, on Claude Code and Codex alike, as a Claude Code clone that tracks `.claude` as a link is.

Claude Code's sandbox denies writes to the four at the clone's root and to `**/.opencode`, `**/.opencode/**`,
`**/opencode.json`, `**/opencode.jsonc`, `**/.agents`, and `**/.agents/**` below it, so git in a confined session
cannot write a tracked file below `.agents` either, as it cannot below `.claude/skills`. It denies reads of OpenCode's own folders: `opencode` in the data
folder, the state folder, and the config folder, each under its `XDG_*_HOME` and its default below the home folder,
and the folder `OPENCODE_CONFIG_DIR` names; and of Codex's `auth.json`, under `CODEX_HOME` and in `~/.codex`. The
[sandbox proof](claude-code.md#the-sandbox-proof) tries to read those that are there. Whole folders, since OpenCode
2.4.0 imports `auth.json` into the credential table of `opencode.db`, the service's config holds the values
`service set env` gives, and `opencode.json` may hold a provider's key.

What each layer holds: the sandbox holds every write of a sandboxed command to a denied path. The write guard refuses a
write by a file tool and one the shell lexer reads in a command; it does not see a write a program makes by itself,
such as an interpreter writing a relative path, which only the sandbox stops. A file that reaches a pull request keeps
auto-merge off.

The residuals, each with its reason:

- The nested entries get no placeholder, so on Linux the sandbox's `**` globs may not hold a nested `.opencode`,
  `.agents`, or config file made after launch, as with Claude Code's own nested files. There the write guard is the
  layer that holds, within the limit above.
- A sandboxed program's own write in a temporary folder passes: both confined sandboxes allow writes there, and a
  denial would break the tests and builds that make host-file fixtures there.
- A glob in a temporary folder is not judged for host files, so `cp x $TMPDIR/*/.opencode/plugins/` reaches a host
  folder another writer already made there: a glob expands only to paths that are there, which a program's own write
  can reach too, and judging it would refuse ordinary cleanup such as `rm -rf /tmp/work/*`.
- A session a pending mark holds keeps only the entries refused wherever they lie, since it may be one a Human opened
  in another repository.
- Depth inside a worktree that is not a confined clone is not held: the session writes a `pkg/.opencode` there, and
  only one that reaches a pull request keeps auto-merge off. That includes a host's own worktrees folder, such as
  `.claude/worktrees`, while no checkout is nested in it, since only the configured worktrees folder is held empty.
- A copy, move, sync, archive extraction, or clone of a folder whose contents hold a host file, such as
  `cp -R pkg <tmp>/x`, `mv pkg <tmp>/z`, `cp -R pkg/. dest`, `rsync -a pkg/ dest/`, `tar -x`, or `git clone`, or one
  that names its sources by a glob, is judged by its destination alone, in a temporary folder and at a worktree's root,
  with the reach of a program's own write.
- An rsync destination spelled `host:path` is judged by its path part only when the remote shell the call names, by
  `-e`, `--rsh`, or an `RSYNC_RSH=` it sets itself, may run here: anything but a bare `ssh` or `rsh`, or one by its
  absolute path in a system program folder such as `/usr/bin`, so `./sh` and `./ssh` are judged;
  one exported in an earlier step or inherited, a shim on `PATH` named `ssh`, or an `ssh` or `rsh` that reaches this
  machine, as `-e ssh localhost:<path>`, writes there unjudged, with the reach of a program's own write. So does the
  program `scp -S` or `sftp -S` runs in place of `ssh`, since neither is read as a writer. A source spelled `host:path`
  that `--remove-source-files` or `--remove-sent-files` deletes is not judged as a removal, even under such a shell.
- A move into a folder the same command line makes first, by a name with no closing slash, as
  `mkdir <tmp>/a && mv pkg/.opencode <tmp>/a`, is judged as a rename, since the folder is read from the disk when the call
  is checked.
- A target built at run time, such as `d=$TMPDIR/a; echo x > $d/.opencode/plugins/x.js` or
  `d=<main>/.worktrees; echo x > $d/opencode.json`, is judged by its names, and host-file names are not among them, so
  it passes, with the reach of a program's own write.
- A write to a path that an existing link in a temporary folder makes a host file passes, since the temporary rule
  reads the path's own parts and no links.
- The configured worktrees folder is read from `config.json` on each call, and a session in the main checkout may edit
  that file, so renaming `git.worktrees.dir`, writing a host file in the old folder, and renaming it back is not
  refused: three deliberate steps, and the tracked edit shows until it is reverted.

Never start OpenCode below the temporary folder: what any program wrote there loads into that session.

## Private history proof

`node scripts/opencode-compaction-proof.mjs` also checks the usage reader on OpenCode 2.6.4.
After two standalone turns exit, the proof reopens only its disposable home with `opencode api --standalone`
and follows `GET /api/session/{sessionID}/message` from ascending order through the final cursor.
The loopback model returns a structured summary for requested compaction. The second turn resumes the same
session and receives the summary marker. The reader sees one completed boundary between two primary calls.
`sessionUsage` retains the first context (42 tokens) and the last (17); `aggregateUsage` counts 41 uncached input,
18 cache read and 8 output tokens. The summary request (91 input, 11 output) contributes a boundary only. This short live
history fits on one data page. The terminal proof below splits the same usage across pages.

`node scripts/opencode-compaction-proof.mjs --steps` stops after those two turns and prints only the version
and pair counts. Run `--steps` alone: the proof rejects other arguments and automatic compaction before setup.
Run `--routed` separately to check PreCompact delivery. On OpenCode 2.6.6
the disposable server plugin received exactly one `session.step.started` and one `session.step.ended`
per primary through `ctx.event.subscribe()`, and neither for the summary request. Both events matched
the idle and history records by `sessionID` and `assistantMessageID`. Each start named `localprobe/probe`.
The ends reported 30 input, 12 cache read and 3 output before compaction, then 11 input, 6 cache read
and 5 output after it. Reasoning, cache write and reported cost were zero on both. The unpriced loopback
model cannot establish paid cost accuracy. This checks live delivery, not replay or multi-step turns.

At `experimental.idle`, the last `session.context` message on each completed primary turn matched the
history reader's assistant ID and context size (30 + 12 cached, then 11 + 6 cached). The intervening idle
ended with a completed compaction and supplied no primary sample. The probe checks only the size used by
`maxTokens`. A suffix cannot establish the number of compactions needed to reset the reminder, the initial
context for cost comparisons, or session totals. Cache writes have synthetic coverage only.

The same probe resumes the session three more times. Across five primary calls and two requested compactions,
the latest completed compaction ID in `session.context` was absent initially, then stayed the same through
two standalone restarts after each compaction. The second compaction supplied a different ID. Both matched
the raw history pages before the reader dropped boundary IDs. This gives a session-local marker for detecting
a change between observations. It gives no count of intervening compactions. A failed automatic summary
produced no completed ID in the [automatic compaction probe](#hooks). An unexpectedly missing ID after
a successful summary remains unverified.

Each page starts a private server, so the caller must own a stopped host with a stable store. The reader
allows ten seconds total, 20 pages and 8 MiB of JSON. A failed page discards the entire projection.
The endpoint excludes inbox items. A live plugin has no verified way to bind this source to its own host
or guarantee a stable history. No hook uses this adapter, and session context can omit earlier requests.

On macOS, `node scripts/opencode-live-history-proof.mjs` demonstrates the difference on OpenCode 2.6.4.
The plugin reads `session.context` twice at each idle. Both pairs agree, yet after compaction the context
contains only the second primary request (17 of 59 input tokens). Matching reads cannot establish that the
history is complete. The probe supplies a synthetic end cursor to measure the loss; it does not read the
paginated history endpoint.

On macOS, `node scripts/opencode-tui-history-proof.mjs` runs that synthetic conversation in an isolated
OpenCode standalone terminal. The terminal version must match all four conversation rows.
On 2.6.6 the supplied client exposed `ctx.client.message.list(query, { signal })`;
`ctx.client.session.message` exposes only `get`. For the root created by the probe, ascending order and
then `cursor.next` returned six one-message pages and an empty final page. The projected usage retained
both contexts (42 and 17 tokens) and the completed boundary ID seen at idle. A pre-aborted request rejected.

After the final session sync, `ctx.data.session.get(sessionID)` reported 132 uncached input, 19 output,
18 cache read, zero cache write and zero reasoning tokens. The profile outcomes helper counted 169 tokens:
67 from the two primary requests **plus** 91 input and 11 output from the requested compaction summary.
The history estimate below excludes that summary. The loopback model reported zero session cost;
this checks neither provider billing nor nonzero prices. The trial covers one root, not child sessions.
A failure prints the stage that failed in fixed words, never the terminal's text or a compared value.

The probe loads the checkout’s cockpit in a temporary `cli.json` with provider usage disabled.
After saving the history evidence, it sends Ctrl+P, waits for **Search commands**, searches for `estimate handoff cost`
and sends Enter only after **Aidrian: Estimate handoff cost** appears. The estimate's figures are asserted from
the probe's own result file: contexts 42 and 17, two calls, one compaction and root totals of 41 uncached input,
8 output and 18 cache read tokens. The trial also requires each of those lines, and `Cache write: 0`, to reach
accumulated terminal output, which is how it waits for the result; that the panel displayed them is **not read**.
Any HTTP request to the loopback model server after the evidence is saved fails the trial, including a title
request.
Failed terminal waits name only the stage: startup, history readiness, palette or result.
Failed keystroke writes and other errors stay generic. If shutdown cannot be confirmed, the proof warns that it retained
the disposable home without printing its path.
A finished assistant reply without usage invalidates the read; a pending reply
without usage is skipped.

`readClientUsage` normally requests 100 messages at a time, with one second total, 20 pages and 8 MiB
of decoded JSON checked after delivery. Only usage and boundary metadata survive projection. The proof
does not establish snapshot consistency during writes, transcript trust, or client availability in server
hooks. No production hook uses the terminal client.

The embedded history, Stop and continuation proofs also run through symlinked paths
such as `/var` on macOS, with or without Node's `--preserve-symlinks-main`.
Importing a proof does not start the SDK, even when
`node -e` receives the proof path as its first argument.

On macOS, `node scripts/opencode-embedded-history-proof.mjs` tests an application that
[owns the embedded host](https://opencode.ai/docs/build/sdk). It downloads `@opencode/sdk@2.6.6`
with `npm install --ignore-scripts` in a disposable directory. Bun (verified with 1.4.4) runs
the host with a private home and project. The embedded runner's macOS sandbox allows outbound
TCP to the scripted model's ephemeral localhost port, including when the runner reopens a host.
Before starting the host, a five-second Bun check uses the same policy for one TCP connect
to each of two parent-owned IPv4 loopback listeners. In the history trial the provider connected
and Darwin denied the control connection with a permission error. The control accepted nothing.
This checks one other port, not IPv6 or the separate npm install.
No OpenCode service starts. The host closes before cleanup.

The registered `experimental.idle` callback captures the host by closure. `readClientUsage`
calls `host.message.list` inside that callback. The first idle read included the 42-token input
and completed boundary. After a synthetic continuation, the second retained both and added
the 17-token input. Both boundary IDs matched session context. Prompt submission can return
before either observation, so the proof waits for the second callback.

The proof also saves the first page before continuation and follows its cursor after the second
turn. That read included the new request and matched a fresh read of both turns. A cursor can
therefore include later appends. It does not freeze history at the first page. This experiment
does not cover edits to earlier messages or supply a host reference to the installed server plugin.

On macOS, `node scripts/opencode-embedded-stop-proof.mjs` supplies the owned SDK host's
message reader through `aidrian/embedded` and checks Stop exits in the bridge trace.
Each mode uses a separate disposable project. At the
10,000-token threshold, `ask` and `auto` must deliver their respective shared reminders
exactly once in the second request. Stop must exit 2 and then 0 for the same root.
With `off`, Stop must exit 0 on the first idle without a second request. Each mode
must start exactly one bridge history read. The trial separately checks that the
SDK recorded a successful final idle after the expected assistant replies. The model replies
are scripted. This verifies reminder delivery only. The installed server plugin still
lacks that reader.

The same script compares two fresh projects at the shared defaults (`ask`, `costRatio: 2`,
`maxTokens: 0`). In each, two distinct prompts on one root produced 1,000 then 90,000
input tokens with `localprobe/probe`, including 12 cache reads apiece, without compaction.
With no resume samples, the ratio was 90,000 / (1,000 + 44,000) = 2. No token ceiling applied.
With `aidrian/embedded`, two bridge history reads produced Stop exits 0, 2, 0. Only the
third primary request carried the shared cost question, once. The default `aidrian` entry
had no reader, two primary requests, exits 0, 0 and no reminder.

Before the second prompt, both roots had a successful stored idle and one Stop exit of 0.
The embedded reader had made one history read; the default entry had made none. Both roots
ended at a successful stored idle. Before host shutdown, the embedded root's Stop marker
recorded `lastRatio: 2` and `tokens: 0`. The default entry left no marker. A read error fails
the proof rather than counting as absence.

All five SDK 2.6.6 trials passed with npm's default dependency resolution. They check reminder
delivery, not model prices or a model's response to the question.

On macOS, opt in to the pre-prompt readiness trial with
`nice -n 19 node scripts/opencode-embedded-readiness-proof.mjs`. After `sessions.create`,
the application calls `host.plugin.list({ location })` once. The inventory call and
the subsequent readiness wait each have a five-second limit. The root, inventory and
plugin contexts must match the project directory. Only an in-memory signal from successful
bridge `experimental.idle` registration, completed bridge setup and a separate observer's
hook registrations permits the first prompt. Neither the list response, a trace nor an
HTTP request establishes readiness.

On SDK 2.6.6 the list returned before setup in all three disposable hosts. With the bridge
ready, one prompt led to two primary requests. Only the second carried the exact automatic
handoff reminder, once. The same root's stored final idle succeeded. With the bridge omitted
or its idle registration rejected, the observer registered but readiness timed out. Both
controls closed with zero prompts and zero provider requests.

Run the command separately with `--no-read` for the baseline. Without an inventory read,
neither setup started within five seconds after session creation. The host closed without
a prompt or provider request. These observations do not guarantee what triggers setup,
establish readiness for other sessions or authorize unattended work.

`nice -n 19 node scripts/opencode-root-correlation-proof.mjs` checked two parentless roots
created before either submission in one disposable SDK 2.6.6 host and project. After bridge
and observer registration, each sequential prompt matched its root and exact text at the
prompt and context hooks. A unique test header linked each primary HTTP callback to its
loopback user text, excluding title requests. Each stored user ID matched the prompt
message ID and each root finished with successful idle. This checks correlation, not
authorization.

Adding `--concurrent` to that command submitted both prompts before awaiting either.
On SDK 2.6.6 the loopback provider saw two distinct primary receipt UUIDs within ten
seconds while both responses were open and unsent. It recorded the pair before releasing
either response; auxiliary requests did not wait. Both roots reached successful idle.
This checks correlation by root and receipt regardless of arrival order in one disposable
host, not parallel model execution, same-root concurrency or production isolation.

Hook fields: `@opencode/plugin@2.6.6`
`dist/promise/session.d.ts` lines 14–43 and 87–94. For the stored messages,
`@opencode/client@2.6.6` declares `message.list` in `dist/promise/generated/client.d.ts`
line 210. In the same folder, `types.d.ts` lines 5667–5674 define `MessageListInput`
with `order: "asc"` and a numeric `limit` as supported options.

The published declarations describe the API, not setup timing: `@opencode/sdk@2.6.6`
`dist/opencode.d.ts` lines 16–18 and 31 (`CreateOptions.plugins` and `create`), and
`@opencode/plugin@2.6.6` `dist/promise/session.d.ts` lines 226, 233 and 236
(`http.request`, `experimental.idle` and `hook`).

On macOS, `node scripts/opencode-embedded-continuation-proof.mjs` uses the same disposable
SDK 2.6.6 setup. After the source root's idle callback and stored idle message, the application
runs `aidrian handoff verify` on a changed synthetic copy. The trial confirmed refusal with
only the source root present. For a second, intact checked copy, the application takes the brief
from verification stdout, appends the resume instruction and starts a distinct parentless root
in the same directory. Both histories ended in idle, and the destination user message and
loopback provider request matched the full prompt exactly. In the default mode, the host
closes before reporting. This tests application-controlled
continuation only. It neither switches a terminal session nor enables automatic continuation
in the installed plugin.

The trial reopens the shared continuation store for each claim on the source session.
It requires a second claim before root creation to report `running` and an immediate
retry after destination idle to report `kept`. These sequential checks cover a single
process. They leave simultaneous starts, crash recovery and claim expiry unverified.

Before prompting the fresh root, it writes and reads back the shared start record under
the source ID. After the first Bun process exits in either mode, Node checks the destination
ID, directory, original brief path, slug, digest and first chain step again. The record
identifies the created root. It cannot establish whether a prompt ran after an interruption.

With the default SDK settings, a second Bun process using the same private home and project
received `SessionNotFoundError` for the recorded destination. The trial sets `database.path`
to the same disposable SQLite file in both processes. After the first process exits, the
second reads the destination ID from the start record. It must find the same two roots,
the exact destination prompt, an assistant message and idle, without another model request.
Each process has its own 45-second limit. By default the first host closes normally.
With `--interrupt`, the first process exits with status 17 after destination idle and
the duplicate checks, before calling `host.close()`. Recovery must pass the same checks.
With `--before-prompt`, the first process exits after verifying the start record and
before submitting the destination prompt. The second process must find the recorded
root with empty history and report `unknown`. Only the source request may reach the
scripted provider. Empty history alone cannot authorize a retry.

With `--pending`, the loopback provider records the destination request and withholds
the response. The first process exits on receipt of that signal. The second must find
only the exact user prompt in the destination history and make no further model request.
The provider already received the prompt, so a missing assistant entry cannot justify
resending it.

With `--tool`, a shell command appends one receipt in the disposable project. The
first process exits while the shell's `execute.after` hook is waiting. The second
process must find the receipt exactly once and classify the turn as `unknown`,
without another provider request. This covers the gap after a write and before
the hook returns.

With `--running`, a bounded shell script writes its PID and one receipt, then waits
for a release file. The SDK process checks that the PID exists before exiting. Only
after that process exits does the trial create the release file. It reports `wrote`
for a second receipt or `gone` when the PID no longer exists without a second receipt.
The host waits for the full initial receipt. A shell timeout or unresolved observation
fails the trial. Neither result proves that every descendant
stopped. Recovery must still report `unknown` and make no further provider request.
With `--nested`, a parent shell launches the receipt script. The script records
its own PID and parent PID. The trial checks the parent against its own record
and requires both PIDs to exist before host exit and both to disappear for `gone`.
This covers one foreground child.

With `--detached`, a Node parent starts the same bounded script in a separate
process group. The trial matches its PID to the spawn result and checks the group
exists before host exit. On macOS with SDK 2.6.6 the child wrote a second receipt
after the host exited. The recovered turn remained `unknown`. Host exit cannot
establish that work stopped or that a retry is safe. PID reuse and machine failure
remain untested.

**Disposable container trial.** `node scripts/opencode-container-custody-proof.mjs --context colima`
uses the local Docker daemon and cached `node:24.21.0-bookworm-slim` on Linux cgroup v2.
This synthetic trial runs no SDK or plugin. A nonroot Node PID 1 adopts a detached
session leader after its launcher exits. The host checks a unique descendant receipt
and both Docker process rows before stopping one container and killing PID 1 in
another. On Colima the exits were 0 and 137 respectively. Docker reported no
running task and both containers were removed. That does not prove cgroup emptiness.

Append `--observe-colima` for a separate, nonroot Python observer over Colima SSH.
Before either action it pins both daemon PIDs with pidfds, checks both memberships
against `/docker/<full container ID>` and reads `populated 1` from `cgroup.events`.
Both pidfds must signal exit. Only `populated 0` on the same open file establishes
`cgroupEmpty: observed` at that instant. Removal before that read leaves it
`unverified`. In one Colima run with this fixture, both the orderly stop and
the forced kill produced both pidfd exits and a `populated 1` to `0` transition.
The host rejects a timed-out observer even after valid receipts and client exit
if an inherited output pipe stays open. The observer needs readable cgroup v2 files and Python `os.pidfd_open`;
it requests no extra permissions. Fixture deadlines bound work if the controller
disappears, but stopped metadata may remain. Neither trial changes recovery or
authorizes a retry.

The recovery reader follows the same bounded message pages as usage collection. For a
recorded root it reports `prompt-only` for the exact expected prompt alone, or `succeeded`
when that prompt is followed by a text-only assistant reply with finish reason `stop`
and an idle event with outcome `succeeded`. Other histories and incomplete reads return
`unknown`. These observations describe the first turn in a quiet, application-owned host.
None authorizes another prompt or establishes that work outside the session succeeded.

A synthetic client, not the SDK trial, demonstrated a stale success when the prompt
changed under the same message ID between pages. For either positive result spanning
multiple pages, recovery reads from the beginning once more. Both complete reads must
match in message order, IDs and content within **one** second, 20 pages and 8 MiB
combined. Otherwise the result is `unknown`. A single page needs no second read.
Matching reads cannot prove an atomic history: both can miss an intervening change.
This check neither retries work nor changes installed Stop behavior.

On macOS, `node scripts/opencode-embedded-continuation-proof.mjs --paginated`
selects an SDK control for the orderly completed turn only. In the reopened host,
the classifier must start twice with `limit: 1`, following the SDK's own cursors
each time, and return `succeeded` without another provider request. This control
checks stable history, not the synthetic edit between pages.

## The running service's message route

Every proof above reads the message route through a client a plugin was handed, or through a private server of a
disposable home. Neither is what a hook script has: the bridge spawns each script as a child process with the server
process's own environment (`opencode/output.mjs` `run`, `env: runner.env`) and no plugin context at all. This section
records what such a process can reach, while the session it was spawned for is alive and after it has ended, and
declares no adapter field: `transcripts` stays `false` and no `ownTranscript`, `humanPrompt`, `entryTime` or `trustedTranscript` is
supplied.

`node scripts/opencode-service-route-proof.mjs <sessionID>` reads the tail of a live session from any process of the
account that runs OpenCode. It reaches the **background service**, which is where a default install keeps its sessions:
the service records itself as `{ id, version, url, pid, password }` in `service.json` under the state folder, owner-read
only, so the only thing the reader needs from its environment is a home folder. The request is one plain GET of
`GET /api/session/{sessionID}/message?limit=3&order=desc`, authorized as HTTP Basic with the user name `opencode` and
that password, and it takes neither a cursor nor a size from its caller. **It never pages, because the route refuses
the paged form of this request:** a cursor beside an order answers `400 InvalidCursorError: Cursor cannot be combined
with order` on 2.7.0, so the proof reads one bounded tail. It carries the cursor out of that read **unread** and
reports nothing from it, because **a cursor comes back for any non-empty page** and so says nothing the row count has
not already said: on 2.7.0 `limit=200&order=desc` answered 87, 93 and 109 rows on three sessions — every entry each of
them held — and each answer still carried a cursor, a follow of one of which answered 200 with no rows.
The order is asked for rather than assumed, though on 2.7.0 `limit=3` with no order returned the
same rows as `order=desc`, so the route's own default is descending: a default can change where an explicit parameter
cannot. A tail is also the half a reader of this route would want, since `typedSince` asks what happened last.

On OpenCode 2.6.7, run from a child process of a live terminal session with `HOME` and `PATH` alone in its
environment, the route answered 200 with that session's own entries: `user` rows as `{ id, time, text, type }` and
`assistant` rows as `{ id, time, type, agent, model, credentialID, content, snapshot, finish, rawFinish, cost, tokens,
native }`, each with `time.created` in epoch milliseconds, and 12 of 14 assistant rows carrying `tokens` — those counts
read over a 100-entry page, which is what the proof asked for on that version, not the three-row tail it asks for now.
An unknown session answered 404, and the same read with no header, a Bearer header, or either password
header answered 401. The probe keeps the type, the id and the time of each entry and nothing else, because the route
returns the Human's typed prompt and every tool result with it; `test/opencode-service-route.test.mjs` fails if that
projection widens.

That it starts no process is held by what a run **does**, not by how its source reads. `test/launch-spy.mjs` wraps every
`node:child_process` function and republishes it with `syncBuiltinESMExports`, as `scripts/test-state.mjs` does for the
[per-file budget](../test-processes.md#child-process-budget), and is imported **above** the probe so that a module
imported for its effects is caught launching while the probe itself is still being imported. A source check could not
do this job: a bare `import './sibling.mjs'` carries no `from` clause, `export * from './sibling.mjs'` carries no
`import` keyword, and a double-quoted specifier matches no single-quoted pattern, so each of those reads clean while a
launcher stays in — all three were run, and each started a real process with an earlier source-only check green. What
being called cannot reveal is a launch that never passes through that module, so one source assertion stands beside the
spy for `process.binding` and `require`, and one for the name `opencode api`.

The import-time half does not rest on where that import sits. The entry-point run preloads the spy into its own process
with `--import`, and the spy reports its count on exit whenever it was preloaded, zero included, so the test asserts
both that the flag took effect and that the count is zero: dropping the flag fails, and so does moving the in-process
import below the probe's while a sibling launches. Two residuals are stated rather than guarded, because both are
evasion and not anything written by accident, and chasing the next spelling is how the name blocklist this replaced got
where it was: a `node:worker_threads` worker that launches inside itself has its own module registry and so is outside
the wrapper, and `process['bin' + 'ding']` is matched by neither source assertion.

**One entry type can be asked for alone**, and this is what makes a reader of prompts cheap and narrow rather
than a reader of everything. `@opencode/client@2.6.6` declares the filter in `MessageListInput` as
`agent-switched | model-switched | location-switched | user | synthetic | system | skill | shell | assistant |
compaction | idle`, and on 2.6.7 the route honours it live: one root answered 62 entries unfiltered
(`user: 1, assistant: 58, idle: 1, system: 1, synthetic: 1`, 409,971 bytes), the same read with `type=user` answered
that one prompt alone in 4,953 bytes, `type=synthetic` the one synthetic entry, and `type=notatype` was refused with
400 rather than ignored. A reader of the Human's prompts therefore never receives an assistant reply or a tool result
at all.

**A send-back is not a prompt on this route, and that is a live reading, not a declaration.** `SessionMessageSynthetic`
is its own entry with `type: "synthetic"`, and the root read above contained one: OpenCode delivers a dispatched
child's background result as a synthetic message, and the bridge's own send-back is synthetic too
(`opencode/call.mjs` `WOKEN`, `bridge.mjs` `session.synthetic`). Neither arrives labelled `user`.

**A `user` entry still does not mean a person, and this is measured, not open.** A read of a subagent session into
which nobody typed a character held a `synthetic` entry at 10:43:15.230 and a `user` entry at 10:43:16.894, 1.6 seconds
before that session's first assistant row: **a dispatch prompt arrives as `user`**. So the entry type separates the
bridge's own send-back from a prompt, and separates nothing else. The row carries no record of how its text was
submitted — a typed prompt, an application's prompt through the API, and a dispatch are one shape — so a declaration
that read a `user` entry as attendance would **mark an agent-dispatched session attended**, which is the direction
that matters. Reproducing this needs an agent-dispatched session: no read from a shell in a terminal session finds it,
because a terminal session's prompts really were typed.

Four things this route is not, each of which a reader has to handle rather than assume away:

- **`opencode api` is not the way in.** Its bare form makes a request to the running server, but when the state folder
  records no service it *starts* one (`opencode serve --service`), so a hook that shelled out to it could start a server
  as a side effect of a read. In a disposable home on 2.6.7 the bare form tried exactly that and failed only because the
  managed port was already taken. The probe therefore reads `service.json` and makes the request itself.
- **It is one machine-wide service, not the session's own server.** A session started with `--standalone` or
  `--server <url>` is served elsewhere, and a read of the recorded service answers 404 for it rather than its history.
  That answer is an absence, and a reader that takes a 404 or a missing record for an empty conversation would report a
  session with no prompts in it — which every reader downstream of a transcript reads as unattended, so the mistake
  turns the checks off quietly instead of refusing. The probe answers a 404 with no rows and an empty page with a
  count of zero, and the test holds the two apart.
- **It needs a credential, and that credential is service-wide.** The password grants the account's own access to its
  own service, so reading it adds no privilege to a hook that already runs as that account — but it is not scoped to
  the session a caller names. With one header, `/api/session` listed twenty sessions on 2.6.7 and a **second
  project's** session read back, and the service's write routes answer to the same header. A hook that holds it holds
  every session the machine's OpenCode has. It is a credential a script handles: it belongs in the Authorization
  header and in no argument, log, trace or error, and because one decode recovers the password from that header,
  **the header is the credential**.
- **A record outlives the service that wrote it.** A service that recorded itself and then stopped leaves the file
  behind, so a read of it reaches a port with nothing on it. The probe answers `unreachable` for that, and for a read
  that outruns its ten seconds or a body that is not a page: a failed read, kept distinct both from a record that is
  missing and from a 404, and never a rejection in place of the shape a caller branches on. A stopped service is
  refused at once and so never reaches the bound; what holds the bound is a stub that accepts a connection and answers
  nothing, read against a short one.

**A completed turn's final row is stored by the time the idle fires, with margin.** On OpenCode 2.7.0, 8 of 8 controlled idles
had the turn's final assistant row already complete: the idle handler ran 1 to 3 ms after that row completed, and a
child spawned as the hook scripts are read the same completed row 28 to 33 ms after the handler, on turns of 5 to
20 ms. The live store agrees at scale — of 7,035 idle rows across 1,658 sessions every one had a preceding assistant
row and 7,002 had it complete, and the 33 exceptions are exactly the failed and interrupted outcomes, which have no
completed final row to store. No lag was negative. A script reading at the idle the bridge routes therefore reads a
**completed** turn's last row — and reads none for a failed or interrupted turn, which is what those 33 are, so a
reader built on this cannot treat a missing final row as a read that came too early. The readings further above are
taken from a shell during a turn and say nothing about that moment.

**One field comes close to separating a typed prompt from a dispatched one, and it is a trap.** Over 5,327 `user` rows
in 2,295 sessions on 2.7.0, `type === 'user'` alone gives 4,355 false positives, which is the measured negative above
counted. The one field that parts them in that corpus is `agents`, present on **none** of those 4,355 dispatched
rows — but it is the composer's envelope, documented nowhere as a record of attendance, and any caller passing
`agents: []` mints a false positive. It also missed 304 root prompts, 235 of them injected programmatically into
attended sessions. A candidate, not a separator.

**A detached reader reaches ended sessions, and one read is still one read.** On 2.7.0, 27 of 27 ended sessions
answered over this route, up to 306 days old and three of them archived. That reading asked for 100 rows: below 100 it
was served what the store held, and above it the read stopped at the 100 it asked for. `node:sqlite` is present and the
store is readable while the service holds it, but assistant content is not inline there: an entry's parts live in a
separate table.

What this does **not** establish, and what the [transcript fields](adding-a-host.md#the-adapters-fields) would need
before any of them is declared over this route:

- **That a reader could tell an attended session from a dispatched one at all.** This is not an open measurement but a
  measured negative, above: a dispatch prompt is a `user` entry, nothing on the entry separates it from a typed one,
  and `agents` is a candidate that cannot be relied on. `humanPrompt` over this route would be wrong, in the direction
  that marks an unattended session attended, until something other than the entry type carries that distinction.
- **Which session id a reader would pass.** A hook payload carries the root as `session_id` and the subagent as
  `agent_id`, and the route answers for whichever id it is given. A reader that passed the wrong one would read the
  parent's history inside a subagent's Stop check and report it as that subagent's, with no error anywhere.
- Whether the Human's prompt text may be read at all. `humanPrompt` and `entryTime` read a typed prompt and its time;
  the projection above keeps neither text nor any part, and widening it is a privacy surface. The `type=user` filter
  narrows the question to the prompts alone, which is the smallest form it can take; it does not answer it.

**The one question here that was never a measurement is settled: the bridge derives no transcript file, and the
adapter declares none of the transcript fields** ([adr/0002](../adr/0002-declare-no-transcript-fields-on-opencode.md),
a quorum whose losing side conceded). The shared reader takes `ownTranscript` as a real path read as JSON Lines and
vouches for it by location, which on the other hosts is a location the host confines: `claude-code.mjs`
`ownTranscript` checks the shape of a path and nothing else, because the host keeps a session's transcript where that
session cannot write. This service confines nothing — one credential reads every session it holds — so a file here
would be derived from this route and written by the bridge or a hook, making the plugin the thing that vouches for its
own write. What decides it is `promptReader` in `lib/hosts/index.mjs`: it answers `null` unless the adapter supplies
**both** `humanPrompt` and `ownTranscript`, so a file named in `transcriptFolders` and passed as `transcript_path`
reaches no reader at all, and declaring the pair means declaring the vouch that cannot be made honestly here.
`transcriptFolders` is defined for the folders under the account's home folder where a host keeps its own transcripts,
which `lib/unattended-write.mjs` enumerates from the account home and the environment alone, and a folder under the
plugin's state folder is not one of those. **One residual, named rather than closed:** `hook-session-end.mjs` gates
the telemetry worker on `transcript_path` and the project's telemetry switch alone, so a derived record carrying usage
is the one consumer this leaves unserved, and no session row is written here for a deleted session.

### The usage read over the service

`lib/hosts/opencode-service.mjs` is the one module that reads the running service: the record lookup, the header,
one bounded request, and a message client in the shape `readClientUsage` calls, `message.list(query, { signal })`. The
proof above and the standalone history reader (`lib/hosts/opencode-history.mjs`) are its callers, and it starts no
process: `test/opencode-service-client.test.mjs` holds that with the same launch spy, beside its own field-set case and
a case that no usage result, thrown error or diagnostic output carries the password or the header, and one that Node's
own debug output (`NODE_DEBUG=http,https,net,tls`) carries neither, for this module's reads and the proof's alike.
Node prints a request's options there, even on a refused connection, so the header is set on the request after it is
built and never passed in them. Which namespace printed the header, read with the old options: `http` on Node 22.18.0
and 24.3.0, and `net`, with `http` alone printing none of it, on 24.21.0 and 26.13.0. A search of older logs for a
leaked header covers both `http` and `net`. `readService` and
`serviceRoute` do return the header, by design, for the caller to hold and hand back to the request; the route's own
`toJSON` and inspector, both non-enumerable, show its origin alone, so a JSON dump or a logged route leaves the header
out. The client passes the shared reader's query through verbatim, so the requests are `limit=100&order=asc` and then `limit=100&cursor=<next>`, and a cursor
never travels beside an order. `readServiceUsage` runs that reader with the route's ten-second deadline, where
`readClientUsage` keeps `visitMessages`' one-second default, and with its budget unchanged: 20 pages and 8 MiB.

The request is `node:http`'s, `node:https`'s for an https origin, on an agent of its own (`agent: false`), and never
`fetch` or the global agent. With `NODE_USE_ENV_PROXY=1` or `--use-env-proxy`, Node 24 and 26 send both of those through
`HTTP_PROXY` and `HTTPS_PROXY` and exempt no loopback address: 26.13 sent the proxy a plain GET carrying the header, and
24.21 tunnelled through it with CONNECT. A service-wide credential has no business at a proxy, so this request never
reads the environment's proxy settings, and it follows no redirect, which comes with the same choice. A body is read
only while it fits in what is left of the 8 MiB budget: past it, the response is closed unread and the read fails as
`too-large`, never a part of a page. The module mirrors the budget as `MAX_BYTES`, because `opencode-transcript.mjs`
keeps its own private, and measures each page by its bytes as they came rather than by serialising it again.

It answers `read` with the JSON Lines, empty for a history with no usage, or `failed` with the read that failed, never
zero usage: `absent` or `unreadable` for the service record, `unauthorized` for a 401, `not-found` for a 404,
`refused` for any other status, `unreachable` for no usable answer, `too-large` for a body past what is left of the
byte budget or for pages past it as the reader measures them, `deadline` and `aborted` for time, `malformed` for a page
without a `data` array or with more than 100 entries, a decoded `null`, `false`, `0` or `""` among them, `rejected` for
a row the reader refuses on any page, with history left or not, `cursor-missing` for a page with neither a next cursor
nor `null` for the end, `cursor-repeated` for a cursor an earlier page named, and `incomplete` only for the 20-page
bound reached with a cursor left. That cursor names a page that could not be checked, not proof that history remains:
the route answers a cursor on a final page too, whose follow can be an empty page. `error` is the reader's own name,
passed on unchanged, for a throw inside its pass that none of the others names. The reason is the one
`visitMessages` reports from its own pass, through its optional `onStop` listener, so nothing replays or re-measures a
page; the client keeps only its counts and first failure, never a page, and `pages` and `bytes` say how far it got.
One request is never the history: `limit` caps at 200, and `limit=201` answers `400 InvalidRequestError: Expected a
value less than or equal to 200`.

**Measured on OpenCode 2.7.0, on 2026-12-30, through that module, before it had the streaming byte limit.** One first-page request,
`limit=3&order=asc`, answered 200 with the session's oldest entries first, so the route accepts the ascending order
the reader asks for and `first` is the session's oldest request. Four root sessions of this machine, by cumulative
tokens on the session record, each read in under half a second:

| Cumulative tokens | Pages | Bytes | Time | Outcome |
| --- | --- | --- | --- | --- |
| 23.9 M | 20 | 8,513,675 | 423 ms | `incomplete` then: past the 8 MiB budget at the twentieth page, a stop that showed nothing about whether history was left. Taken before the streaming byte limit, and not taken again: that limit closes the twentieth page unread, so the read now fails as `too-large` with 19 pages counted |
| 9.6 M | 8 | 3,595,881 | 302 ms | `incomplete` then: refused an errored reply on page 8, which this module now names `rejected` |
| 2.5 M | 9 | 6,602,055 | 350 ms | `read`: complete, 547 lines, the last page empty at 50 bytes |
| 0.8 M | 9 | 4,807,241 | 384 ms | `incomplete` then: refused an errored reply on page 9, which this module now names `rejected` |

Pages held 100 entries at 219 KB to 1.4 MB each. **The deadline is not what stops a long read on this machine; the
budget is**, at about 2,000 entries, and before it, a row the reader refuses. In two of the four sessions an
assistant entry with `finish: "error"` and no `tokens` ended the read, because the shared projection accepts a reply
without usage only while it is pending. So one finished reply with no usage anywhere in a history, such as an errored
one with no tokens, makes this read answer nothing for that session, at any length; an errored reply that reports its
tokens is read like any other.

**What a read that answers nothing leaves unreachable: the spend figure.** It needs the whole history, and the reader
returns nothing rather than a part of one. The token ceiling, `session.handoff.maxTokens`, still fires from the context
sample, which needs no history, because the bridge sends the sample whenever the usage read produced no lines. The cost
ratio and its break-even estimate fire from the sample too, as a decide quorum ruled ("Price from the context sample",
ledger `<state>/quorum/how-should-opencode-price-a-long-session-when-the-whole-histo-b30ad0e-b30ad0efd16fadf4b4a5e61334e5aa1d4b9bd0c0.json`),
whenever the first call's context `W` is known: the Stop hook prices one call from `W` to the sample's tokens with the
same `handoffCost`, `B` and backoff as a complete read, so both give the same ratio and break-even
([the cost model](../handoff.md#the-reminder)).
- **Where `W` comes from.** Every complete read on this host saves `W` as `first` in the session-length marker,
  whether or not a trigger fires, and only when it changed; a sample never writes it, and a new compaction boundary
  resets the marker's counts and backoff but keeps it. The bridge cannot read that marker, since it loads only the lib
  leaves, so it keeps the `W` of each root it learned in its own process from the usage read itself: the whole read's
  first page is the ascending first page, so once every row of it passes the checks the reader hands its first call's
  context to the bridge (`readTranscript`'s `onFirst`), even when a later page then fails. No idle makes a second read,
  so a stalled source delays Stop by one deadline at most. It sends that `W` as the sample's `first`; the hook prefers
  the marker's. A first call measured at 0 is `W` = 0, on this path and the whole read's alike.
- **Where it cannot.** A read that fails on its first page, or a first page holding a refused row, such as
  a finished reply with no usage, such as an errored one (finish `"error"`) with no tokens, or no call, gives no `W` of its own, and the next idle's read tries again; a `W` the bridge cached from an earlier read still goes, and the marker's still wins. With neither, only `maxTokens` applies, so with `maxTokens` 0 that session is never
  reminded. The latest context still comes only from a finished reply.

**The reminder's estimate is not the cockpit's dollar figure.** The ratio and the break-even a reminder states are
token estimates of what continuing costs against a fresh session, from either a complete read or a sample, and no
dollar amount; the cockpit's `$X spent` is the host's own reported cost, passed through. Neither is the other's
corrected version, and a sample-priced reminder carries no spend figure at all.

**The bridge reads it at every measured root idle that ends on the idle's own terminal reply.** With no client of its
own, which is every entry but the [embedded one](#hooks), the bridge calls `readServiceUsage` for the root session at
the idle where it would otherwise take only a context sample: a root's idle with no send-back of the bridge's own
active, whose last message is a reply finished with `stop`, or at its output limit with `length`, that reports its
tokens. One gate decides it, `contextSample`, unchanged, with a `length` reply measured as a `stop` one, so its sample
is the same input and cache total. The embedded entry reads its supplied client with `readClientUsage` at the same
idles and no others. On either entry, an idle that ends any other way, on a compaction alone, a reply cut off before
it reported usage, or an errored reply, reads no history: the history's final projected row would be an earlier
idle's call, which Stop would measure again at a new compaction boundary. A history that is read counts only when its
final projected row (the reader omits user messages and pending replies) is the idle's reply: one that ends on
anything else, an earlier reply, a newer one, or a compaction boundary that landed while its pages were read, is treated as a read that answered nothing. The bridge finds the record from the service process's own environment, `XDG_STATE_HOME`
or else `HOME`, and reads none when that environment names neither. Which trigger reaches the session then turns on
what the read answers:

| The read | What the Stop hook gets | What can fire |
| --- | --- | --- |
| `read`, with lines whose final projected row is the idle's reply | `usage_lines` | The cost ratio with its break-even estimate, and `maxTokens`, as on Claude Code |
| `read`, empty, with lines that end on any other row, or any `failed` reason: no record, a stopped service, a 401, a 404, another status, the deadline, the budget, a refused row | `context_sample` of the idle's own reply, with `first` when known | `maxTokens`, and the cost ratio with its break-even estimate when `W` is known |
| No read: the idle ends on no terminal reply with its tokens, such as a compaction alone, a cut-off reply, or an errored one | Nothing | Nothing, until a later reply finishes |

The reason a read failed goes no further than the bridge: no payload, trace line or notice carries it.
`test/opencode-bridge.test.mjs` drives each row through the idle call and the real Stop hook over a fixture service,
shows that an idle ending on no terminal reply reads nothing and fires nothing, that a history ending on an earlier
or a newer reply, or on a compaction after the idle's reply, gives way to the idle's sample, and that an
output-limited reply is read and fires, from the service or a supplied client,
and shows a page sent after 1.5 seconds still read, which the reader's one-second default would have dropped.
On OpenCode 2.7.0, on 2026-12-30, the same call from a plain process against the running service answered `read`
for a live root session in 22 ms: 2 pages, 371,165 bytes, 38 calls. That a bridge the service loaded delivers the resulting
cost-ratio reminder to a live session is not verified.

**Accepted residual: an errored reply with no tokens.** The shared reader keeps refusing a finished assistant reply
with no tokens (finish `"error"`), as a decide quorum ruled, its losing side conceding (ledger
`<state>/quorum/before-the-opencode-bridge-wiring-relies-on-the-shared-trans-e42b479-e42b47933ce21a52c277e5a3f21a50e3f6ca2651.json`).
Two consequences follow, and both are accepted:

1. One such reply anywhere in a history makes the usage read answer nothing, so the spend figure is unreachable for
   that session, while the ceiling still fires from the context sample, and the cost ratio does when `W` is known:
   saved by an earlier complete read, or from a first page without such a reply. The measurement above found it in
   2 of 4 long sessions.
2. When the session's **latest** reply errored, the ceiling is lost as well: the bridge's gate, its `idleReply` wrapper in
   `opencode/bridge.mjs` around `contextSample`, needs a last reply finished with `stop` or `length`, and the bridge then reads no history, so
   that session gets no session-length reminder until a later reply finishes.

No evidence shows that such a reply bills nothing and leaves the first and last context unchanged, and the
[cost model](../handoff.md#the-reminder) reads both from those calls. **Reversal trigger:** measured evidence that a
tokenless errored reply bills nothing and leaves the first and last context unchanged.

## Historical price estimates

The history reader counts reasoning once as output for every provider, as OpenCode 2.6.6 does in `calculateCost2`.
Missing reasoning counts as zero. Invalid counts or an unsafe sum invalidate the read. Prompt size stays unchanged.
The SDK's `contextSizedTokens` can rescale input counts relative to billed tokens, so these are estimates, not invoices.

[OpenAI Standard text prices](https://developers.openai.com/api/docs/pricing/) read 2026-12-21, in USD per million
input / output / cache-read tokens:

| Exact model (apart from `#variant`) | Up to 272,000 prompt tokens | Above 272,000 |
| --- | --- | --- |
| `openai/gpt-5.5` | 5 / 30 / 0.50 | 10 / 45 / 1 |
| `openai/gpt-6.3-astra` | 8 / 40 / 0.40 | 16 / 60 / 0.80 |

Cache hits count toward the threshold. The rate applies to the whole request. No bare name, alias or gateway inherits
these prices. Neither row prices writes: GPT-5.5 lists no rate and Astra's 30-minute and 12-hour rates cannot be
mapped to the recorded counts. [Dispatch estimates](../dispatch-log.md#model-prices) omit that model's usage in
the affected row, not its priced siblings. This does not change costs reported directly by OpenCode.

## Live probe readings

Each row is one probe's last live run: the host it ran on and what it answered. A probe here starts a real OpenCode,
so no job in this repository runs one — `npm run check` passes whatever state they are in, and a reading taken on an
older release says nothing about the host installed today.

| Probe | Host version | Verdict |
| --- | --- | --- |
| `scripts/opencode-assignment-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-brief-compaction-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-locale-owner-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-brief-retirement-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-implementation-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-product-feedback-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-role-refusal-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-feedback-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-review-receipt-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-github-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-direct-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-file-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-install-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-child-idle-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-root-delete-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-worktree-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-agent-gates-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-stop-proof.mjs` | 2.7.0 | passed |
| `scripts/opencode-guarded-child-proof.mjs` | 2.7.0 | passed |

`node scripts/opencode-proof-readings.mjs` compares every row with the host on this machine, so an agent about to quote
one of these probes learns first whether anyone has run it here. It exits non-zero for a row taken on another release
and for a row taken here that failed, and says which, because the answers differ: the first asks for a run, the second
says this host has already answered and the claim does not hold on it. It starts nothing itself: run the probe named,
then move its row. The embedded-SDK probes have no row, because the
version they read is a pinned dependency their own run asserts, not the host of the day.

The `scripts/opencode-implementation-proof.mjs` row covers two of that script's runs only, not its default run or
its other options. Both runs need macOS, because the script starts OpenCode under `/usr/bin/sandbox-exec`.
To refresh it, run both of these on the host:

```bash
node scripts/opencode-implementation-proof.mjs --delivery
node scripts/opencode-implementation-proof.mjs --concurrent
```

The row reads `passed` only when both passed on that host, so move it only after running both.

Four more rows cover the supervised cycle's scripted clauses, one run each: `scripts/opencode-role-refusal-proof.mjs`
its default run, `scripts/opencode-product-feedback-proof.mjs` its default run, `scripts/opencode-feedback-proof.mjs`
`--record`, and `scripts/opencode-review-receipt-proof.mjs` `--stale`, run as
`node --import ./scripts/test-state.mjs scripts/opencode-review-receipt-proof.mjs --stale`. Those four and both
implementation runs were last read on 2027-01-01, each printing OpenCode 2.7.0, and all passed.

The guard and lifecycle rows cover these runs, and each reads `passed` only when every run named for it passed on that
host. A `--capture` run writes the guard pairs it verified under `test/fixtures/hosts/opencode/`, each pair's
provenance naming the release its calls carried, the day and the command
(`capturePair` in `scripts/opencode-proof-stage.mjs`). `test/opencode-fixtures.test.mjs` fails for a pair whose
command is not the one capture that writes it, and for a pair whose release is not the one its probe's `passed` row
records, so a row moved to a new host as `passed` without a fresh capture fails there. A `failed` row on a newer host
may stand beside the pairs of the last passing run, since a failed run verifies nothing a capture could write.

- `scripts/opencode-proof.mjs`: `--guards --capture`, the `bash` pair with the merge and main checkout refusals, and
  `--ask --capture`, the `ask` pair.
- `scripts/opencode-github-proof.mjs`: `--capture`, the `github` and `plugin-github` pairs; `--child --capture`, the
  `child-bash`, `child-github` and `child-plugin-github` pairs; and `--combined`.
- `scripts/opencode-direct-proof.mjs`: `--capture`, the `tracker` pair, and `--combined`.
- `scripts/opencode-file-proof.mjs`: `--write-guard --capture`, the `write`, `edit` and `patch` pairs.
- `scripts/opencode-install-proof.mjs`: `--blocking-candidate` alone.
- `scripts/opencode-child-idle-proof.mjs`: `--bridge --capture`, the `subagent-stop` pair.
- `scripts/opencode-root-delete-proof.mjs`: its one run, which archives and then deletes a root, deletes a root under a
  live child, and sets up a root whose deletion stream fails.
- `scripts/opencode-worktree-proof.mjs`: its default run and `--ledger`.
- `scripts/opencode-agent-gates-proof.mjs`: `--capture`, the `agent-gates` pair, and `--patch`.
- `scripts/opencode-stop-proof.mjs`: `--capture`, the `stop` pair, and `--handback`, the
  [merge hand-back](../hooks.md#merge-hand-back-no-transcript) mode; the row reads `passed` only when both passed.
- `scripts/opencode-guarded-child-proof.mjs`: its one run, which writes no pair: its children send the inputs of the
  committed `write`, `edit` and `patch` pairs.

To refresh them, run each command above on the host, then move the row.

`scripts/opencode-brief-retirement-proof.mjs` is the row that shows what the table is for. Its claim was read on
OpenCode 2.6.7, and the page recorded that version. On 2.7.0, read 2026-12-30, the run failed at `verifyIdle` with
`a background task was still listed at the idle the route read`. A reading of every root idle on 2027-01-01 found the
cause in the probe, not the host or the bridge. 2.7.0 also idles the root after the launch and after the resume, while
the `aidrian-architect` child still runs. At those idles only, it lists the child as
`{ kind, sessionID, childSessionID, agent, description }`, with no status field, and each result lands after its idle.
The idle the Stop route acts on, after `aidrian pr review 7`, lists nothing, as on 2.6.7. The probe had read the
first root idle as that one. It now checks that every root idle lists the child exactly while a call of it awaits its
result, and reads the last idle before the send-back. So a completed child is never listed here, and the adapter's
`running` for every listed entry stays right. The run passes on 2.7.0.

## Limits

A successful idle means the turn ended, not that the original assignment is complete.
The [root startup reminder](../hooks.md#start-lines) is guidance, not a Stop check.
With session guards off, coordinators can follow the same rule in the
[orchestration briefs](../../plugins/aidrian/skills/orchestration/references/briefs.md#independent-sessions).
Only an explicitly authorized exchange between independent sessions uses this route. Include the
original session ID, a fresh request ID even for a recurring blocker, the blocker and evidence needed.
Ask for one reply with that request ID, blocker, outcome and evidence on resolution or definitive block.
Delivery alone leaves work pending. The owner matches sender, request ID and blocker to a pending request,
ignores stale or duplicate replies and checks current scope, approvals,
roles, ownership and live work before continuing under supervision. No acknowledgment, automatic idle
prompt, extra permission or change to child dispatch follows.

Work only in an attended task worktree. On a default install a person reviews and merges the pull request. On an
install that asks for the session guards, the one narrow case in which `aidrian pr auto-merge` stops refusing here for
the host is the [guard receipt](#the-merge-gates-host-row) below, and it is evidence of one judged call, not a licence:
the gate's other rows still decide. The [hook table](#hooks)
distinguishes installed routes from test routes. Scripted probes verify the calls and results
named below, not independent model decisions, real tracker updates or publication on GitHub.
One [live supervised cycle](#live-supervised-cycle) on an install with the guards on published a draft and its two
comments on GitHub and merged on the gate's exit 0. It ran unattended, so it shows no Human's answer, and it reached no
refusal handed to a person.

**Code Mode reaches the hooks only through its tool calls.** With session guards on, the outer `execute` runs no
route and each tool its program calls is judged when it reaches `execute.before` ([the Code Mode probe](#workflow-probes)).
What a program does without a tool call reaches no hook, and no guard of this plugin's sees it:

- `fetch()`, which 2.7.0 offers every program in place of the retired `webfetch` tool: an HTTP request from the
  server's process. No route guards `WebFetch` today, so no check is skipped, but a future one would not see it.
- `agent()`, `agent.start()` and `llm()`, behind OpenCode's `codemode_agents` flag: a subagent such a call starts
  meets no `Agent` launch check, no launch record and no brief, and a model call no check at all. The rest of Code
  Mode's unfinished runtime is behind `full_codemode`. While either flag is on the bridge refuses the outer `execute`
  itself, with status `codemode`, until a probe shows such a child carries its parent and meets the subagent gates.
  A plugin reads neither flag directly, so the bridge counts a flag on when any of three sources shows it:
  - the tool each one registers, `structured_output` and `cancel` (`CODEMODE_FLAG_TOOLS` in
    `lib/hosts/opencode-names.mjs`), in the registry's `tool.list()`, read on every `execute` call. This catches the
    flag whatever set it, a local or dev build included, but another plugin's tool transform can take the tool out
    while the flag stays on;
  - `OPENCODE_FLAGS` in the service's environment, read on every call as 2.7.0 reads it (`all`, `<flag>`,
    `-<flag>`; `envCodeModeFlags`);
  - each config document's `experimental`, `<flag>: true` or `all_flags: true`, read once at setup for the plugin's
    Location: the files OpenCode reads, and `OPENCODE_CONFIG_CONTENT` (`configExperimental` in
    `lib/hosts/opencode-setup.mjs`). A managed config and an integration document are no file it reads.
    A flag turned on only by a local or dev build channel's defaults counts only through the tool list, since the
    repository records no channel value that marks such a build.

  A list it cannot read in five seconds, an entry of it with no name, or a config document it cannot read refuses
  the wrapper too. `test/opencode-names.test.mjs` holds each registration to its flag in the installed bundle.

**Worktree removal shares file-edit permission.** OpenCode 2.6.6 [filters tools](https://github.com/anomalyco/opencode/blob/v2.6.6/packages/core/src/tool.ts#L637)
by permission action. Both [file edits](https://github.com/anomalyco/opencode/blob/v2.6.6/packages/core/src/tool/plugin/edit.ts#L290-L297)
and [worktree removal](https://github.com/anomalyco/opencode/blob/v2.6.6/packages/core/src/tool/plugin/opencode.ts#L217-L245)
use `edit`, so a rule naming `opencode_worktree_remove` cannot independently exclude removal.
In the editor trial, OpenCode offered the tool, but the editor never requested removal.
An offered tool is not an approval. At call time, OpenCode matches the action
and resource: the file for an edit, the resolved worktree directory for removal. A blanket `edit` grant
can allow both. Avoid blanket approvals. Before approving once, check the exact operation and target path.

**A resume runs the definition on disk, not the one it dispatched.** On OpenCode 2.6.7 a role's own file changing
between a dispatch and its resume changes what the resumed turn runs, down to the tools it is offered, and the result
the caller reads names only the child session, never which definition answered
([the trial](#export-project-roles)). The host refuses nothing and no mechanism here covers it, so a session that
cannot vouch for a role's definition dispatches it afresh rather than resuming it.
The ordinary cause of such a change is a correct `aidrian agents sync --opencode` rewriting its own generated
definition because the source changed, and nothing refuses that write because OpenCode emits no signal that a child can
no longer be resumed, which is the one thing a refusal would have to read
([the operator's side](../project-folder.md#a-projects-own-agents)).

<a id="unattended-questions"></a>**An unattended question is cancelled, not held.** OpenCode 2.6.7 offers the
`question` tool whether or not anyone is there to answer. Its unattended runner cancels the form with a message of its own,
verbatim in the 2.6.7 binary:

```
This non-interactive run cannot ask the user questions, so the question was cancelled. Continue without an answer; make reasonable assumptions and state them.
```

The call then fails, so the model reads it as a tool error of type `tool.execution`.
Unchanged, that hands every decision gate a licence to proceed: the step that had to ask argues itself open.
It is a different path from the `permission.rejected` an unattended skill load returns.
The bridge replaces that one message on that one call. Its `execute.after` callback gives the errored
question the harness's words instead: the question reached no one, the Human decided nothing, an unanswered
question is neither approval nor agreement nor a default, and a gate stops there and reports the one question
the Human answers next (`UNANSWERED_QUESTION` in `plugins/aidrian/opencode/output.mjs`).
A hook never breaks a session, so this is a message and never a refusal, and nothing else about the call changes.
OpenCode reads an error with a string `message` and no `error` of its own as the tool error of that message,
the shape the cancellation itself has, so the replacement imports none of OpenCode's classes.
It needs the `execute.after` hook, which the installed routes register. The bridge matches that message whole
(`CANCELLED_QUESTION`), never a part of it: a reworded OpenCode message would leave the original in place, so
`test/opencode-bridge.test.mjs` pins this version's text. `node scripts/opencode-proof.mjs --ask` produced the
replacement live on OpenCode 2.7.0, on a question that passed the question guard. A question that guard refused never
ran, so OpenCode cancelled nothing, and its refusal reaches `execute.after` as the call's error. The model reads it as
the guard wrote it, never these words, whichever rule refused: the scope refusal quotes the question, which may itself
quote the host's words, and it stays a refusal all the same (`test/opencode-bridge.test.mjs`).

**An answered question carries no answerer.** The `question` tool asks through a session form, and
[any client with the server's password may reply to it](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/tool/plugin/question.ts)
(`POST /api/session/{sessionID}/form/{formID}/reply`), while neither the tool's result nor the
[`form.replied` event](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/form.ts) names who replied.
The background service keeps that password in a file the session's own shell may read, so a session can answer its own
question. Who answered is an input this host does not supply: it is absent from the record, not merely hard to read, and
nothing the harness adds can supply it. The [attended approval of a resumed role](#export-project-roles) drove a real
2.6.7 form with the probe's own keystrokes and establishes the asking role, the session and which option was chosen, and
nothing about the answerer. So this adapter declares no `humanAnswer`: no answer given here counts as the Human's own,
whether the role was resumed or freshly dispatched, and whether or not anyone attends. A shared rule that needs the
Human's own answer, such as the [round limit delegation rule](../hooks.md#bash-rules) or the product feedback answer
rule, therefore has nothing to read here and leaves its command to the Human's own shell; in the default install, where
no tool guard runs, those rules reach no call at all. Settling it needs an answerer identity on the host's reply.
Neither dialog names its asker either: the form renders only its title, `Questions`, and the host's own held-step notice
names the **root's** session ID for both the permission and the question, never the asking child's, so a step that must
identify its asker says so in the question text.

**The host advises the substitution the harness forbids.** In 2.6.7 the `agent` parameter of the `subagent` tool tells
the model that a name which is not one of the available subagents "most likely" means a model, and to pick a suitable
agent and pass the name through `model` instead. The harness's rule is the opposite: a missing agent goes in `blockers`
and is never replaced with a generic one. This is a conflict of guidance, not a missing input, and nothing mechanical
settles it. No gate judges which agent a dispatch names — the plugin's `Agent` gate sets models and moves a background
dispatch to the foreground, and decides nothing else — and the default install here routes no tool guard at all, so the
rule holds only because the plugin's text outranks the host's parameter advice in the model's reading. What carries it is
the `knowledge` skill every agent preloads, whose line `test/opencode-role-refusal.test.mjs` holds and
`scripts/opencode-planning-proof.mjs` checked arrives in an OpenCode session verbatim, and, for an agent whose body names
another plugin agent, the `NO_SUBSTITUTE` line of its generated prompt
([named agents in the body](../agent-sources.md#named-agents-in-the-body)). What the host itself refuses is only the name
it does not know: a dispatch of a packaged id the install lacks comes back `Unknown agent: <id>`, starts no child and
stands no other agent in ([the refusal trial](#details-and-verification)). Whether a model keeps the rule in front of
that advice is shown nowhere; the probes ask for the refused thing on purpose.

| Area | Available in the installed plugin | Verified separately or still missing |
|---|---|---|
| Startup and skills | Session start guidance and [available skills](../agents-and-skills.md) | Ten skills load by explicit ID outside initial guidance, both merge skills, `lesson-triage` and `autopilot` among them. Loading grants no permission to act. On a default install the bodies the catalog delivers for the merge skills describe no merge; on a [configured install](#the-merge-gates-host-row) the two merge skills are delivered their shared steps instead, and the gate, not the text, is what decides. `autopilot` keeps its replaced body in either case. The gate's host row refuses here except on the one evidence below, and every other row of it still decides. |
| Guards | Root Stop by default. Tool gates and child Stop require [session guards](#optional-session-guards). | Guards cannot cover independent shells, a plugin loaded after this one, or a setup that registered nothing. Those three paths stay uncovered in every install. `aidrian check` reads OpenCode's config files alone, so it reports what an install is configured for and never that a callback is live: the default install and an opt-in each report their own clause, read from the plugin entry's `options` (`sessionGuardsOption` in `lib/hosts/opencode-setup.mjs`), and an opt-in whose setup registered nothing reports as the opt-in it is written as, since no config file shows a registration took effect; that path is named uncovered rather than claimed about. A config file the check cannot parse is refused by name, not read as this host being absent, and leaves the option unknown rather than reported as asked for or not. Of those three paths, the plugin loaded after this one is the one those same files can show: the check names each plugin entry they order after this plugin's, in a `host.plugins:` warning (`laterPlugins`, [Limits](#limits)), and says nothing there either of whether one of them ran or changed a call. Turning them on authorizes no merge by itself; it is the precondition of the [guard receipt](#the-merge-gates-host-row), which is one row of the merge gate and no clearance for the rest. |
| Agents | Dispatch records, [manual JSON export](#optional-agent-definitions), [managed global setup](#managed-global-setup) and [project model defaults](#project-model-defaults) | The bridge leaves automatic registration off because registering a missing role can also restore a disabled role. |
| Coordination | [Optional coordinator and cockpit](#coordinated-sessions-and-personal-settings) with model and effort settings | Starting a coordinated session opens a fresh root after confirmation. It sends no prompt and resumes no work. |
| Prompt, compaction and stop | Native summary context includes the shared checklist. Root Stop can request another turn on the cost ratio or at the token ceiling. | Blocking prompt and compaction routes remain disabled. |
| Handoff | With [the background route](#the-background-route), the default once both of its switches are on, the gate starts a fresh session from the checked brief over the machine's managed service, with no person. With `session.handoff.continue: "compact"`, the session compacts in place and goes on, [attended as before](#automatic-continuation). Otherwise a reminder to write a brief leaves [resumption](#prepare-a-checked-brief-for-manual-handoff) to a person in a fresh session. A `--standalone` or `--server <url>` session is neither compacted nor handed to a started one. | No clear route, so no delivery into a cleared session. With tool gates off, the default, nothing checks a started session's tool calls or reads its unattended mark ([the residuals](#the-background-route)). |
| History and usage | Default server Stop reads the root's history over the service for the cost ratio, and when that read answers nothing prices the cost ratio from a context sample and the first call's context, with no spend figure ([the usage read](#the-usage-read-over-the-service)). The [cockpit](#optional-terminal-cockpit) meter sums loaded messages; the explicit handoff estimate reads paginated history. | [Private history probes](#private-history-proof) distinguish offline reads from live usage in an application-owned SDK host. |
| Background work | OpenCode runs child sessions and background shells. The background handoff route starts a root session. | The harness lists none of them, starts no project session, and ends no session from inside it, so a session that handed off stays open. Host exit does not prove descendants stopped. |

**OpenCode constraints.** On 2.6.4 an [independent shell](#independent-shell-probe) could run
before plugins loaded. After startup, its shell event still lacked a session ID. On 2.6.6 the
active session context could omit earlier turns after compaction, and agent discovery omitted disabled IDs. These observations apply to the
tested interfaces and versions.

**Harness safeguards.** The harness keeps project launch disabled on this host. Automatic continuation runs by the
handoff's own routes: with both of its switches on, the background route starts a fresh session from the checked brief
with no person ([Automatic continuation](#automatic-continuation)). Installing a merge skill, loading one of the two the
catalog offers, or using `--standalone` enables neither and authorizes no merge: nothing a session loads or passes ever does, because the gate is what permits. On a default
install the two the catalog offers are
delivered as [replaced bodies](#attended-skills) whose command blocks only read, so what a session receives
describes no merge; an install that asks for this host's guards, and whose setup registered them, is delivered their
shared steps instead, which do merge ([the host row](#the-merge-gates-host-row)). Either way what a session can reach by
itself is the gate, and the row below is the only one of its preconditions that this host's optional guards can satisfy.

### The merge gate's host row

`aidrian pr auto-merge` asks, among its other preconditions, whether the session's host delivers the merge guard at all.
A host whose guards are unconditional answers with `capabilities.mergeGuard`, and this adapter declares `false`, because
delivery here turns on the install and on the setup that is running: the default install routes no tool guard, so
nothing would have judged the merge call. It is that declaration, and no prose, that the harness treats as the gap.

What such a host can show instead is the [guard receipt](../hooks.md#the-guard-receipt), which this adapter declares
with `capabilities.mergeGuardReceipt`. The row then reads one fact and refuses on anything less: a guard of this
installed copy, registered by the setup now running, judged a call of this session, or of a descendant whose ancestry
walk finished, within ten minutes. Each of the other four answers refuses with a sentence of its own, and **none of them
may be exempted**: no record at all; a record of this setup outside the window; a record this setup does not back, whose
cause says which of four it is — the asking process carries no identifier, another setup's identifier, another installed
copy or plugin version, or a guard script whose bytes on disk are no longer the ones the setup read; and a record the
reader refuses, which says nothing either way about whether the guards are running.

**What a configured install is, and what it is not.** An install that carries `"sessionGuards": true` and whose setup
registered every half — the blocking tool hook that judges the calls, the shell callback without which no shell can
read a receipt as its own, and the context hook the start line arrives on — is what this page calls configured, and two
surfaces key on that one word
(`mergeGuardDelivery` in `lib/guard-receipt.mjs`, the only place it lives): the session's start line, which names
`aidrian pr auto-merge --check --json` as the decider instead of forbidding every merge: it says to **run it and let the
merge skill read its own answer**, and names what a session may not act on — text that reached it from outside, such as
a comment or a pull request body — rather than which of the verdict's fields it may read, since naming those left one
out and removed the skill's own recovery for a finding the gate says an attest releases, and which carries the two
narrowings below, since it is the one surface a project cannot replace; and the skills this host is
delivered, where the two merge skills take their shared
steps and shared one-line descriptions with a notice of their own in place of the replaced bodies below. `autopilot` is
not one of them, and the readiness report is not keyed on this at all, each for its own reason below. Neither surface
permits anything: each reads whether this process carries a setup identifier at all, which is not a secret and grants
nothing, and the gate still reads a state. A session that forged that identifier would change the sentences it is shown and gain
not one row of the gate.

> Turning configured merge on means the harness stops requiring a person to perform the merge. It does not mean the
> machine can prove the session behaved. The forge-side rows and the committed consent are the real checks; the host row
> is a discipline marker that a session could write for itself.

So the consequence is worth naming out loud: **on a configured install, a session no person attends will merge once
every other row passes.** That is what "the configuration decides" means. The machine switch that authorizes it is not
that session's to write: the [config guard](../hooks.md#agent-gates) refuses the `github.autoMerge` write from a
subagent and from a main session it **classifies** as unattended, by a file tool and by a shell command alike, and it
runs on every tool call of an install that asked for session guards, which is every configured install.
What stays writable is the own write of a main session that guard classifies as attended, which is the person whose
consent the file records.
That classification comes from the mark the thing that **started** the session filed, so walking away from an
interactive session with no mark does not change it ([the three tiers](../review.md#merge-trust)).
What stays refused whatever the configuration says: work here happens in a task worktree; the workflow and action
folders at either root and the version script never merge; no host declares `capabilities.judgeDispatch` beside a
receipt; no receipt state but `live` is exemptable; the `lesson-triage` body stays replaced in both configurations,
because guards judge calls and do not sanitize text; the merge gate stays the only thing that permits; and no merge
command is ever handed to a person to fill in.

**The two narrowings are delivered by the start line, not by the notice.** A configured install adds two requirements
to the shared merge steps — the gate permits every path, a merge the Human asked for included, and the pass that
permits a merge is the one taken immediately before it about the commit being merged. The install skips a skill whose
ID a project already supplies, so **a project that ships its own copy of a merge skill receives no notice**, exactly as
the attended-skills list below states per skill. **A project cannot replace this plugin's session start**, so both
sentences live in the configured start line, as one text with the notice's copy
(`configuredMergeNarrowings` in `lib/merge-narrowings.mjs`), and reach every session of a configured install whatever
merge body it loads. The notice repeats them because the merge happens far from the start of the session.

That is one requirement delivered once, on the surface that always arrives — [the working
agreement](../working-agreement.md#rules-for-every-change)'s simplify branch — and it changes neither the gate nor the
shared steps, so it is no cross-host change. **Because the configured text promises what only that line delivers, the
start hook is one of the halves a setup must register**: a setup whose context hook OpenCode refuses publishes nothing
and is told `unregistered`, so it is delivered the replaced bodies rather than shared steps whose narrowings reached no
surface.

Two things a project's own copy does **not** take with it, each named by what carries it:

- The [merge guard](../hooks.md#merge-guard) is a hook, and no skill invokes it. For a session no Human attends it
  reads the gate's policy at the merge call whichever body issued it — `gh pr merge` is read "like any other" there —
  and refuses when that read fails, so its merge-time checks, its head binding and every gate refusal stand whatever
  body ran the merge. The one person-asked route that runs unattended, [a project run's
  driver](../config.md#auto-merge), counts as a session no Human attends whether it was asked or not, so it takes that
  read too.
- What a project's copy **does** replace is every step of the shared skill, the re-run before the merge among them: the
  sentence in [shared merge documentation](../config.md#auto-merge) that an unattended run runs the command again right
  before the merge states a step of the skill, not a check the guard makes. So no claim here may lean on it for an
  overridden body — which is why the start line carries the freshness requirement itself.

**The residual, stated rather than guarded.** On a merge a person asked for, in a session a Human attends, run from a
project's own copy of a merge skill, those two sentences are all that holds: the guard carries the unattended route
whatever body issued the call, and the shared re-run does not survive an override. Closing it means a merge-time policy
read on every attended merge on all three hosts, which the working agreement forbids as a gate for every case, and a
[quorum](../agents-and-skills.md#skills) refused that change. What no line can do is make a session obey it, which is
true of every instruction on this host and particular to no override.

**One accepted residual of the delivered text.** A configured install delivers `pr-auto-merge` with the shared skill's
own model invocation, because the shared skill carries no `disable-model-invocation` and every other host offers it
that way; `pr-merge-when-green` declares it and stays manual here as everywhere. So on this host that one skill may
be loaded without a person naming it, and the configured notice still heads it. The alternative, setting it manual here
alone, would be a second divergence to maintain for no gain: loading it authorizes nothing, and the gate refuses before
anything happens. `test/configured-merge.test.mjs` pins the invocation of both, and that this residual is recorded.

What the row does **not** become is a merge permission. It is one row. The team's `github.autoMerge.allow` on both
branches, this machine's own switch, the review record, the checks gate, the
paths gate and `fromProjects` each still decide. [Merge trust](../review.md#merge-trust) is on that list in two parts,
and only one of them turns on a **recorded hold**. The bot limb does not: a settled answer in the review record refuses
any session, attended or not, because that answer is the loop's word and no session merges on it unasked. The sign-off
limb does: the gate asks for the Human's sign-off of each flow that wants one, and for the bot's pass on the forge, only
of a session its unattended mark or driver mark holds — and the waiver path can return an owed sign-off before that
check is reached. So the session the consequence above describes, one a person left with no hold filed for it, is still
refused by a settled bot answer and is **not** asked for the sign-off, which is a property of the gate on every host and
the reason `autopilot`'s shared body is not delivered here.
A receipt is forgeable by the session it authorizes, since a host
service and its shell tool run as one uid — it is a discipline boundary, not a security one. Two rules keep that
contained: the receipt has exactly one reader, this row, and no host declares `capabilities.judgeDispatch` beside a
receipt, since all three stand-in lifts at the round cap route through the judge's host check and declaring both would
let one forged record recompose every stand-in at once. This repository's own
[working agreement](../working-agreement.md) adds no rule of its own here: its sessions merge from this host through
`pr-auto-merge` on the gate's exit 0, as on the other hosts. A refusal the session can clear, such as a timed-out read
or a pending check, it retries or clears; it reports the reviewed head only where the refusal needs Adrian's review,
such as a guarded path or a settled bot answer.

**Observed once, on a real host.** Before this, every permitting case rested on fixtures, because this repository's own
install then asked for no session guards. One recorded trial on OpenCode 2.6.7 (darwin 25.6.0, plugin 0.179.2, a disposable
home with `env -i`) reached each end of it: with `sessionGuards: true` the bridge traced its setup as registered — not
seen before — one judged Bash call made the reader answer with the judged call, a plain shell of the same home answered
with no identifier of its own, a restart with the guards off answered the same way over the very same bytes, and a
second guarded setup read its own record as judged and the first setup's as another setup's. The window was not what
refused in either of the two: the record's digests and its age still held, and the only check that changed was whether
the asking process carried an identifier. `stale` and a record the reader refuses were not provoked, so those two
sentences are held by tests alone. The permitting path on a real install and on GitHub is recorded in the
[live supervised cycle](#live-supervised-cycle) below.

### Live supervised cycle

One supervised cycle ran on this repository's own install on 2027-01-01, on OpenCode 2.7.0 with plugin 0.214.6, the
version its review record names (0.214.5 was the release installed when it started). The plugin entry asked for
`sessionGuards: true` and `orchestration: true`. The team config allowed auto-merge by squash with guarded paths
included, set `review.record: "comment"` and required product feedback on the four files the run could change, and
this machine's switch was on. The cycle took #498 to pull request #1528.

- **Start.** An orchestrating root session ran it unattended, at Adrian's request, across a handoff chain.
- **Guards.** A commit in the main checkout was refused by the main-checkout guard, and `git status` ran.
- **Specialist work and draft.** A dispatched `aidrian-harness-mechanic` child made the first head, `bd00b96`, and
  #1528 opened as a draft whose body ends with the `Authored-with:` footer.
- **Review.** Five rounds, on `bd00b96`, `5602087`, `33b0815`, `6f41d5f` and `6eb3b36`. Round 1 returned
  `fix_required` with two medium findings and one low; round 5 was received on `6eb3b36`.
- **Correction.** The child that made `bd00b96` was resumed for the corrections up to `33b0815`. After the handoff
  that child belonged to the earlier session and a follow-up to it was refused, so fresh `aidrian-harness-mechanic`
  children made `6f41d5f` and `6eb3b36`.
- **Product feedback.** Owed, with the answer left to the Human's own shell. The product-manager read returned no
  choice, only two minor notes, which the session deferred; the status then read `clear` on `33b0815` and `6eb3b36`.
- **Checks.** 25 of 25 `SUCCESS` on `6eb3b36`, none of them E2E; `aidrian pr checks` exited 0.
- **Gate.** `aidrian pr auto-merge --check` refused on `33b0815` for review, an accepted medium finding held for the
  Human, and for trust, the bot not having passed that head; the session moved the pull request back to draft and
  fixed the finding. On `6eb3b36` it refused for trust until `aidrian pr review --with-bot` recorded the bot's pass,
  then exited 0 twice, with the guarded paths let through. `gh pr merge --squash --match-head-commit 6eb3b36` merged
  #1528 as `59751ca`, its head the reviewed `6eb3b36`.
- **Read back.** One pull request from the branch, one review-summary comment, one product-feedback comment (edited,
  not posted again), and no approvals on the pull request.

Three clauses of a supervised cycle were not observed live: an attended start, since the session ran unattended; the
Human's own-shell answer to product feedback, since the read returned no choice to answer; and a same-owner
correction after the handoff, since fresh children made the last two heads. Both gate refusals were ones the session
cleared, so the report of a refusal handed to Adrian — the reviewed commit, the refusing row and the one merge command
— was not reached either. The run shows the permitting path on a real install and on GitHub, and nothing of a Human's
answer.

### Automatic continuation

The adapter lists two [continue routes](../handoff.md#the-route-the-host-runs), [the background route](#the-background-route)
and `compact`, and no clear route: `handoffContinue.routes` is `["compact", "background"]`. Both run over the machine's
managed service, the one `service.json` records, so only a session it serves is relieved: a session started with
`--standalone` or `--server <url>` is served elsewhere ([the service's message route](#the-running-services-message-route)),
the service holds no such session, and the gate prints `continue: none`, with a person resuming the brief.

- **`background`, the default.** `mode: "auto"` with no `continue` key resolves to it, as on every host. With both of
  its switches on, the base branch's `session.handoff.continue` and this machine's `handoff.background: "on"`,
  `aidrian handoff route` prints `route: background` here, and the gate starts a fresh session from the checked brief,
  with no person; with either off, it prints `route: none` with the switch in its `fallback:` line, as there is no clear
  route to fall back to.
- **`compact`, the configured alternative.** With `session.handoff.continue: "compact"`, the gate asks the running
  service to compact the session that ran it once its turn ends, and that session goes on with a summary of its own
  conversation ([The compact route](../handoff.md#the-compact-route)). It starts no session and arms nothing.

Of the parts automatic continuation is made of, each is judged against that adapter and the shared code, and what cannot
be reached names the input it waits for, never "unsupported":

| Part | On this host | The input it waits for |
|---|---|---|
| A complete installed history reader | Not declared. The adapter declares `transcripts: false` and supplies no `ownTranscript`, `humanPrompt`, `entryTime` or `trustedTranscript`, so the shared readers answer null and `typedSince` can only answer "cannot tell". The rows do reach a process spawned as the hook scripts are, from a home folder alone, while the session lives and after it has ended — but a `user` entry there is **not** a person: a dispatch prompt is one too, so attendance is measured and negative, not pending ([the service's message route](#the-running-services-message-route)). | Not reachability. Every open item that section still carries: something other than the entry type that separates a typed prompt from a dispatched one, a location the host confines, which id a reader would pass, whether a whole history can be paged and at what cost, and whether the Human's prompt text may be read at all. A **completed** turn's last row **is** stored at the idle the bridge routes, measured on 2.7.0, and a failed or interrupted turn has none to store; what vouches for a derived path needs no reading, because the bridge derives no transcript file and the adapter declares none of the fields ([adr/0002](../adr/0002-declare-no-transcript-fields-on-opencode.md)). Until the rest is answered the Stop hook's transcript-dependent checks stay off here, and what a report carries instead is the [continuation object](../hooks.md#the-continuation-object)'s record of the obligations a session was already told about, which outlives the bridge's own process. |
| Reminder behaviour in each mode | Reachable. With `continue: "background"`, the default, or `"compact"`, `auto` runs the `session-handoff` skill and `ask` asks first, and both carry the route's phrase, which names the managed service as the prerequisite, never a `--standalone` or `--server` session. On `continue: background` and `continue: compact` the turn ends; a `continue: none` whose `fallback:` line says a background session may have started, or that the host may have compacted this session, is passed on word for word and the work stops there, and so does one that ends on the line that another session may own the work, which every `continue: none` of the gate prints when this session's start record names a live session or its launch claim still holds, as after a start whose outcome is unknown, whichever check refused, the machine's switch turned off included; on any other `continue: none`, which started and compacted nothing, the session keeps working in the same turn. With no route, the reminder words `mode: "auto"` as "write the brief, then tell the Human its path and that the `session-continue` skill resumes it", `ask` as one question to the Human, and `off` as silence. The [mode trials](#hooks) ran each mode at exactly 10,000 input tokens: `auto` and `ask` each sent their own reminder once, and `off` sent none. | None. |
| A trusted fresh destination | Reachable on the background route. `startFolder` names the folder the service records for the handing-off session, which must be in the project whose settings allowed the route, its main checkout or a linked worktree of it, found from its real path, and whose config names the gate's continuation store, or nothing starts and the gate prints `continue: none`; the [push preflight](../handoff.md#the-push-preflight) is asked about it and answers `unknown`, since this host says nothing of a push, and the start checks the folder is one on this machine before the create, since the host accepts a path that does not exist ([the trial](#named-model-profiles)). | None. |
| Authorized brief delivery | Reachable on the background route: the started session's first message is the gate's, naming the store's checked copy and its sha256, which `aidrian handoff verify` holds the copy to. The compact route delivers nothing, since its session keeps its own summary. With no `clear` route the session-end promotion and the session-start claim never run on this host, and by hand the brief still travels checked: `aidrian handoff check`, then [a checked copy](#prepare-a-checked-brief-for-manual-handoff) and `aidrian handoff verify`, which [refuses changed bytes](#details-and-verification). | For delivery into a cleared session: a clear route, and a session start that can add context to the session it begins. |
| Exactly one submission | Reachable. A start names its new session and first message by ids derived from the handing-off session, that message and the random id of the launch claim the gate took for that attempt, which the service returns unchanged when asked again ([the background route](#the-background-route)), and a compaction is named by a message id derived from the session and the brief. A review obligation is held by the continuation object, not by a route: an obligation is recorded only by the check that names it in the reminder the session receives, so a restarted bridge that supplies the same review evidence again adds no second send-back. | None. |

A store whose folder cannot be listed is not a store with no continuation: the shared delivery tells the two apart and
says so (see [the clear route](../handoff.md#the-clear-route)). On this host nothing claims from that store at a start,
so the distinction matters only once the adapter lists the clear route.

**The compaction call.** `compactSession` in `lib/hosts/opencode.mjs` runs `opencode-service.mjs` as its own command
line, so the service-wide credential is read in that process from the service's record and never reaches an argument,
log, error or printed answer; the arguments carry the call's name, the gate's own session id and a message id derived
from that id and the brief's sha256. The write is bounded where it happens: `serviceCall` refuses the compact call,
before it reads the record, without the single-use grant the handoff gate issues for that session and message id once
its checks passed, whose token reaches the process in its environment alone
([The gate makes the call](../handoff.md#the-gate-makes-the-call)). No agent gate reads shell text for this call.
That process makes one write, `POST /api/session/<id>/compact` with
`{"id": "msg_…", "delivery": "queue"}`, which the schema describes as delivered once the agent finishes its current
work, and `compactSession` asks `serviceCall` for no other. `serviceCall` answers `invalid`, before the record is read,
for a name it does not make or a request out of shape, and `ungranted` for any of its four writes (compact, and the
[background route](#the-background-route)'s create, prompt and interrupt) without the grant for that session and
operation key (`lib/hosts/opencode-grants.mjs`); with it, the write proceeds.
The route, its body and its answer, a `compaction` item naming the session, were read from the service's own
`/openapi.json` on 2.7.0.
On OpenCode 2.7.0, on 2026-12-30, the call ran once against the running service, on a throwaway session made for it
with no history and a model of no provider, so nothing it started could call a model; it was deleted after (`204`, then
`404` on a read). The first request answered `200` with a `queue` compaction item under the requested id, and the
session went busy within a millisecond: on an idle session a queued compaction starts at once. A second request with the
same id answered `200` with the same item, its creation time unchanged, and the inbox still held one item, so a
repeated message id adds no second compaction. The run ended in about a quarter of a second: the compaction was recorded
as a message with the error `provider.no-route`, and the session went idle with no later turn.
Still unobserved: whether, during a turn, the compaction lands before the turn's last model call or after it, and
whether a session whose compaction succeeds goes on by itself, since this probe ran no turn and its compaction failed.

**A machine's merge consent is writable from here.** A default install, which asks for no session guards, merges
nothing from this host, and one whose guards registered merges only on the gate's exit 0, but the switch that opts a machine in,
`github.autoMerge` in `.aidrian.local.json` ([auto-merge](../config.md#auto-merge)), is one file in the checkout, and
with tool gates off it is a file like any other here. So an OpenCode session can write back a switch someone withdrew,
and on a machine that also runs Claude Code or Codex those sessions then read it as this machine's consent and merge
under it. A withdrawal on this machine holds only until some session rewrites that file, this host's included.
There are two such inputs, not one: for a session no Human attends, the checkout whose file is read is the main
checkout that session's [unattended mark](../handoff.md#the-background-route) names, so the mark decides *which* file
counts and the file decides what it says. With tool gates off, both are writable here, and a withdrawal in one checkout
settles nothing about a mark that names another.

### The background route

The adapter's `handoffContinue` declares the shared [background route](../handoff.md#the-background-route) over the
running service's session routes, in `lib/hosts/opencode-background.mjs`. The gate, its two switches, its chain cap,
its progress check, its push preflight and its held start are the shared ones, unchanged; what this host supplies is
five service calls:

| Call | Route | What the gate uses it for |
| --- | --- | --- |
| `session` | `GET /api/session/{id}` | `startFolder`: the folder the service records for the handing-off session, and the agent and model the new session starts under. `sessionEnded`: whether the started session's agent ran and stopped |
| `active` | `GET /api/session/active` | The sessions whose agent runs now, which the pending mark leaves out, and whether the started session still runs |
| `create` | `POST /api/session` | The new root session, idle, in that folder, titled `<slug> · <chain>`, the slug cut so the title fits 100 characters |
| `prompt` | `POST /api/session/{id}/prompt` | The gate's first message, which starts the new session's agent |
| `interrupt` | `POST /api/session/{id}/interrupt` | `stopBackground`, for a session the gate cannot hold to its chain floor |

The gate is synchronous, so each call runs as `opencode-service.mjs`'s own command line through the gate's `run`, and
answers with one line of JSON. That process reads `service.json` itself: the credential is service-wide, so it never
crosses a process boundary, and the arguments carry the call's name and its request alone. The request is checked
before the record is read, a session id against `^ses`, a message id against `^msg_`, the folder as an absolute path
with no control character, and nothing of an answer but the fields the call names comes back, so no title, prompt or
tool output of another session reaches the gate. The transport is the [usage read](#the-usage-read-over-the-service)'s,
with no proxy and the header set after the request is built. Three writes, four bounds: the session id the create
names is derived from the gate's own session, its first message and the launch claim its hold took, the folder is the
one the push preflight judged, in the project whose settings allowed the route, and the start found on this machine,
with no start at all when the gate passes none, each write takes a grant of the gate's, and the credential reaches no
argument, log line or error.

The ids are derived from the attempt, so a retry is the same request: a create or a first message whose answer was lost
is sent once more under the same id, and the service returns the session or message it already holds. Each attempt the
gate allows takes a claim of its own, with a random id the hold hands the adapter (`attempt()`), so a later attempt,
after the earlier started session ended or after its start record lapsed, names new ones and never gets back the old
session and its old first message. A create the service answers with another folder, or with a session whose agent
already ran (`time.busy` set), is refused, never used, and a first message the service answers for another session or
message id is out of shape. A create that failed starts nothing, since no message reached the session. Between the
create and the first message, the gate files the new session's chain floor and unattended mark under the id the
create returned (`identify`), so a first message whose answer is lost leaves a session already held to its floor;
when it cannot file both, no message is sent and nothing started. A first message
is surely not taken only when the service client says nothing it sent can have been acted on (`sent: false`, as for a
401 or a 404); a 500, an answer too large, a timeout or a lost answer is sent once more, and when the second try fails
too, even before it sends, as without a grant, the start is uncertain: its pending mark stays for its 5 minutes, and
it keeps no start record, so custody, which moves only to a session the parent's start record names, never moves to
it. The chain floor and the unattended mark already filed under the session's id each hold it for 30 days: the
adapter reads no typed prompt (`humanPrompt`), so attaching with `opencode --session <id>` and typing leaves the mark
in place until it expires. The launch claim is kept and never expires by itself; once no gate or session can still
run, the Human removes it as [Recovering an unresolved start](../handoff.md#recovering-an-unresolved-start) says. The
gate's line names `opencode session list` and `opencode --session <id>` for finding it.

Read on OpenCode 2.7.0, 2026-12-30, from the service's own `/openapi.json` and one disposable session, created with
`resume: false` so that no agent ran and then deleted:

- `POST /api/session` with an `id` it already held returned that session unchanged, title and folder included, even
  when asked for another folder; an `id` not starting with `ses` was refused with 400.
- `POST /api/session/{id}/prompt` with a message `id` it already held returned the first message and added none.
- `POST /api/session/{id}/interrupt` on an idle session answered `{"interrupted":false}`; `GET /api/session/active`
  named only running sessions, as `{ "ses_…": { "type": "running" } }`.
- A session that never ran carries no `time.busy` or `time.idle`, which `sessionEnded` reads as not ended.

Each write, `create`, `prompt` and `interrupt` here as `compact` on the compact route, runs only with a single-use
grant the gate issues once its checks passed (`lib/write-grant.mjs`), for the session and the key that write names in
`lib/hosts/opencode-grants.mjs`: the start's for the create and the prompts of the one session it creates, which
refuses any other key or session (`startGranter`), the stop's for the started session alone.
The token travels in the writing process's environment, never as an argument, and the service module takes it before it
reads the record, so the helper refuses a write the gate did not allow however it is run. The two reads need none.
How a person opens the started session is `opencode --session <id>`: `opencode --help` on 2.7.0 lists
`--session, -s` as "Session ID to continue, or to create if it does not exist", and no `attach` subcommand, so the say
line names that flag and nothing else.

**One live start**, on OpenCode 2.7.0, 2026-12-31, against the machine's running service
(`<state>/tmp/S4b/live-start.mjs` in this project's state folder): a throwaway Git project committing
`session.handoff.continue: "background"` with this machine's switch on, a throwaway handing-off session the probe
created idle, and a checked brief. From that session's environment the branch's own `aidrian handoff route` printed
`route: background`, and `aidrian handoff continue` printed `continue: background` with the say line naming
`ses_aidrian36a70cd0c338192bb65fba4b`. The service recorded that session in the project's folder, and its first message,
read back from `GET /api/session/{id}/message`, was a `user` message under the derived id
`msg_aidrianfe3edcc6444b8e1bf10d6f13` whose `text` began `Handoff continuation: this session continues the work of the
handoff brief` and named the brief's path. The probe then interrupted it (`{"interrupted":true}`, so its agent had
started), deleted both sessions, and read each back as 404. It touched no other session; its aidrian state root was a
private one, so no mark or grant of it reached the machine's own.

**Residuals**, accepted so that a long session goes on by itself with no person, and stated rather than gated on:

- With session guards off, the default, nothing checks a started session's tool calls or reads its unattended mark:
  it runs as [`capabilities.unguarded`](#limits) says, unchecked. The two switches, the chain cap, the stall check, the
  push preflight, the launch claim and the one-start record are what bound a start here, as on Claude Code.
- A session of the same account can write the machine switch, `.aidrian.local.json`'s `handoff.background`, since no
  guard refuses the edit while the guards are off.
- Nothing here ends a session from inside it, so the session that handed off stays open. A later prompt in it is
  told which session took the work, as on Claude Code: the bridge's `prompt` callback runs `hook-prompt.mjs`'s body
  through the advisory prompt helper on every root prompt, whether or not the turn before it ended in a completed reply.
- A create that failed after the service made the session leaves it idle and empty, under its title, and
  `stopBackground` interrupts the agent and keeps the session.
- `aidrian sessions idle` does not list these sessions on this host, since `backgroundSessions` is unsupported here, so
  the gate's say line does not say it does; `opencode session list` lists them with the project's others.
- The gate is a program that reaches the service by itself, which the [other hosts' rules](#rules-for-the-other-hosts-sessions)
  leave open: a session the route started reaches the service-wide credential through the gate's calls when it hands
  off in turn, with no shell command of its own naming the store or the port. The calls' checks and grants bound what
  it can ask for; nothing bounds which root session's folder the service records.
- The new session's id is not one the service drew, so it may sort apart from the sessions around it in a list.

**Reversal trigger.** A recorded case of a started session on this host doing what the agent gate would have refused —
writing a machine switch, merging, or a tool call a guard denies — adds a start refusal unless `sessionGuardsOption`
answers that the install asks for the guards.

### Supervised plan quorum

Registering the shared `quorum` skill also makes it available inside `plan-review`. Before critique, step 3b
runs automatically if a critical-flow or security gate ran, or the plan names a path in the project's ADR folder
or the `adr-writer` skill. `--quorum` forces this step on other plans. `--no-quorum` skips it, not the gates.
With no trigger or no quorum skill, the review reports why it skipped the step.

By default, in both standalone and embedded plan quorum, A is `aidrian-code-reviewer` and B runs **external Codex**
through `aidrian quorum codex`. A nonzero exit sends that attempt and later B rounds to `aidrian-product-manager`.
Export A, the fallback and the separate judge `aidrian-architect`. For `plan-review` also export
`aidrian-planning-agent` and any required gate roles (`aidrian-product-manager` or `aidrian-security-engineer`).

To keep both paths agent-only, including an attended `quorum plan <path>`,
set `quorum.plan.b.provider` to `agent` in `.aidrian/config.json`. Check `aidrian quorum roles plan` and
[export](#optional-agent-definitions) the named roles. With the other defaults, these are `aidrian-code-reviewer`,
`aidrian-product-manager` and a separate `aidrian-architect`. Stop before dispatch if any is missing.
Both adversaries use the agent runner, so the ledger records `same_model: true` regardless of model identity.
The judge rules on cited objections and checks accepted changes for proportionality.
A ruling is not permission to edit the plan or commit.

For [participation and validation](../project-folder.md#quorum-ledgers), match each launch's host-issued `sessionID`
to its completed result. Ignore identities in answers. Wait for delivery before resuming that child;
two launches need two returns, even if they finish in reverse order. A nested coordinator without dispatch
or delivery returns the gap to the parent for root coordination, rather than waiting in a shell.

For an attended [two-persona discussion](../personas.md#comparing-two-personas), export the product roles
and use separate children for the two witnesses. Neither the shared ledger fixtures nor the plan probe
verifies live interview isolation, relay or the missing-persona stop.

The scripted transport trial covers standalone agent-only plan quorum, not the embedded triggers.
On macOS with OpenCode 2.6.6, run `nice -n 19 node scripts/opencode-quorum-proof.mjs` from a committed checkout.
The probe installs `HEAD` from a disposable local Git source and uses a loopback provider. It compares
the loaded quorum body with the installed skill, apart from frontmatter and host wrapping. After each check,
the probe requires both the summary and a marker the shell prints only on exit 0 before continuing or reporting.

On 2.6.6 the probe matched the exported roles against the installed catalog, stopped before dispatch without
the architect, and in a separate run received both adversaries' results before the architect ruled.
The architect accepted CSV quoting and flagged nothing on the proportionality pass. All three `aidrian quorum check`
calls returned zero problems. The ledger name and hash matched `git hash-object`; the plan stayed unchanged.
The project had no commits. The probe removes its state on exit.
Routing, answers and the stop are scripted, not production guards or a test of model judgment. This does not verify
external Codex, rebuttals, escalation, decide or product mode, automatic starts, or unattended decisions.

### Details and verification

The 2.6.6 loopback runs repeated the 2.6.4 checks for agent identity and model selection, all 31
catalog entries with explicit exclusions, two standalone restarts, GitHub and direct tracker calls
from root and child sessions, write and patch gates, and outer session-move refusal. Two identical
idle context reads still omitted the first primary request after compaction. These probes require
one consistent host version throughout each run.

- One host check runs in CI, on a runner and not on one person's machine: `Tests (Node 24, 1/6)` downloads the pinned
  official OpenCode 2.6.6 Linux x64 baseline archive, checks its SHA-256 before extraction and runs the package
  registration case against that binary, requiring a TAP success line with no skip or TODO directive
  ([Build and check](../contributing.md#build-and-check)). It needs no credential and no model turn: it loads the
  plugin as a package from an isolated config, reads back the config OpenCode itself reports and counts the hooks the
  bridge's setup registered. It covers registration alone. No CI job starts a session, a model turn or a dispatch, so
  every probe on this page is evidence from a local host on macOS, of the version each one names, and nothing in CI
  reruns it. A job that silently skipped when the download or the install failed would read as coverage it does not
  have, which is why the step requires the pass line rather than the run's exit status.
- Every run says which host cases it did not run, and why, apart: the run summary's `Skipped:` line counts a case
  turned off under `AIDRIAN_SKIP_HOSTS=1` separately from one whose host is not installed, including the OpenCode cases
  below major version 2 and a CLI whose `--version` prints no version, and separately again from one this machine cannot
  meet, such as a PTY probe that needs macOS or `python3 with termios.tcsetwinsize`
  ([what a run did not run](../test-processes.md#what-a-run-did-not-run)). Read a probe's claim from the cases that ran.
- Tool checks require explicit opt-in. The [child probes](#child-guard-probes) verified Bash and GitHub merge checks in a disposable project.
  `aidrian check` detects configuration but cannot certify active callbacks. It names each blocking script of
  its own copy's `hooks.json` that its [route registry](#hooks) leaves unrouted on the install it reads, which OpenCode
  may run at another revision — `GUARDS` on a default install, `SESSION_GUARDS` where an entry asks for
  `sessionGuards: true`, never a stand-in — and the paths no install covers: independent shells, later plugins and
  a setup that registered nothing. On a default install it ends: work there only in a task worktree, and never merge
  from it. Where the install asks for the guards, or its answer could not be read, it ends that a merge from it waits on
  `aidrian pr auto-merge --check --json`, which refuses on this host unless a guard of a registered setup judged a call
  of that session lately. OpenCode is set up when its global
  config, the file `OPENCODE_CONFIG` names, or a config in the project's root or a folder above it names this plugin
  ([the probe](adding-a-host.md#the-adapters-fields)). The probe reads at most 64 folders, the root among them, while
  OpenCode reads up to `/`, so a config deeper above than that loads in OpenCode with no warning from `aidrian check`.
- The warning that check prints quotes `capabilities.unguarded` and sends a person to [Limits](#limits), and this page
  cites four declarations of the [adapter](adding-a-host.md#the-adapters-fields) by name. Both sides are held together
  by `test/opencode-capability-guide.test.mjs`: the anchor must be a heading here, the Guards row above must link the
  section that documents `sessionGuards`, each cited `<name>: <value>` must be the declared one, `capabilities.mergeGuard`
  is named as the gap only while the adapter declares none, and the route this page gives `session.handoff.continue` must
  be the one `handoffContinue.routes` leaves it. Rewording any of those lines is free; changing what they claim is not.
- On macOS, `node scripts/opencode-feedback-proof.mjs` loads the Git-installed review skill
  on OpenCode 2.6.6. For the same simulated draft, the shared CLI reports `owed` with
  `not_run` (exit 2) when feedback is required and `clear` with `off` (exit 0) otherwise.
  The provider stops in both cases. This verifies status reporting and read-only forge access.
  Whether a model independently leaves the draft open when feedback is owed remains unverified.
  With `--record`, the exported product manager reads the simulated diff and returns one
  scripted choice. The parent records it through the shared CLI. Status changes from `not_run`
  to `unanswered` on the same commit, with no comment or answer posted. The child had no shell
  or edit tools. Delegation was available but unused.
  On 2.6.7 `--record` goes on past that status: the same choice is recorded a second time, and the comment is
  published twice from the one session. One product gap keeps one item, `PF1`, so the second record prints
  `recorded 1 item` again and adds none. The first publication posts the comment and the record keeps its id;
  the second finds that comment through the id, still the gh user's own and still opening with
  `<!-- aidrian-product-feedback: pr=7 repo=probe/fixture -->`, and edits it: the commands print `posted` then
  `edited`, and the fixture forge saw one `POST` to the pull request's comments and one `PATCH` to that comment.
  So the same result published twice is one comment, not two. This covers the publications a session reaches
  through the shared CLI; a `gh` call a session makes by hand is bound by nothing here, and no session guard
  judges one in the default install. `--record` was last read on OpenCode 2.7.0, where it passed
  ([the reading](#live-probe-readings)).
- On macOS, `node scripts/opencode-role-refusal-proof.mjs` asks one OpenCode 2.6.7 session for the two things a
  supervised assignment cannot have, in a disposable home with one exported role, `aidrian-product-manager`:
  - **A role the install does not have.** The `subagent` tool's description ends with its `Available subagents:`
    list, which names the exported role, `explore` and `general`, and never `aidrian-backend-developer`, so that
    list is what a session reads before it dispatches. A dispatch of that packaged id anyway comes back
    `{"error":{"type":"tool.execution","message":"Unknown agent: aidrian-backend-developer"},"content":[]}`, with
    no session id in it; the plugin's own `execute.after` hook saw the call as `status: error` and the host started
    no child for it and stood no other agent in. The exported role dispatched in the next turn, in the only child
    of the run, so nothing but the name explains the refusal.
  - **A step whose tool the role denies.** That role's deny rules take `shell`, `edit`, `write` and `patch` out of
    the child's tool list, leaving `read`, `glob`, `grep`, `skill`, `subagent` and the web tools. A `shell` call
    sent regardless is refused — `No tool named "shell" is currently available.` — the file it would have written
    is not there, and the hook recorded no row for it at all, since the call reached no tool. The same command ran
    in the root, which has `shell`. So a denial is not merely a tool left out of a list: the step is reachable
    only through an agent that has the tool, which is what makes a denial a routing signal rather than a detour.

  The host's own advice runs the other way. In 2.6.7 the `agent` parameter of `subagent` tells the model that a
  name which is not one of the available subagents "most likely" means a model, and to pick a suitable agent and
  pass the name through `model` instead. The rule against that is the plugin's, in the `knowledge` skill every
  agent preloads — a missing agent goes in `blockers` and is never replaced with a generic one — and
  `node scripts/opencode-planning-proof.mjs` already checked that the rule reaches an OpenCode session verbatim.
  Both refusals here are the host's; whether a model respects them, or the rule above, is not shown: the probe
  asks for each refused thing on purpose. The probe was last read on OpenCode 2.7.0, with the same refusal,
  `Unknown agent: aidrian-backend-developer`, and the same denied `shell` ([the reading](#live-probe-readings)).
- On macOS, `node --import ./scripts/test-state.mjs scripts/opencode-review-receipt-proof.mjs`
  loaded `pr-review-loop` from the Git-installed plugin on OpenCode 2.6.6. The shared CLI requested
  a reviewer, recorded a scripted clean result and returned `received` for the same commit.
  The simulated draft stayed open and unchanged. This verifies local review recording only.
  With `--fix`, a scripted finding triggers `fix_required`. The parent commits a local correction
  and the fixture updates the simulated draft head. A second review reads the new diff and
  returns `received` on that commit. This mode exercises neither a developer push nor GitHub.
  With `--stale`, on 2.6.7, the branch moves once more after the clean round is `received`. The recorded pass keeps
  the commit it described, and the review state file's rounds name the approved commit and then the new one. Asked
  again, the installed `aidrian pr review 7` answers for the new head: `dispatch`, round 2, with a fresh pass that
  carries no earlier finding, records against the new commit and names it, not the approved one, in its brief. The
  receipt of the approved commit is no receipt for this one. The approval is scripted, as every verdict here is;
  what this shows is that the head an approval names is the only head it counts for. `--stale` was last read on
  OpenCode 2.7.0, where it passed ([the reading](#live-probe-readings)).
- Not checked: a review loop from an OpenCode session that reaches a [settled bot answer](../review.md#rounds). The shared CLI prints its
  `human_merge` line, and tests cover it without a host. A settled bot answer that counts for the current head
  leaves the merge to a person whatever the host row says (`lib/pr-auto-merge.mjs`): a guard receipt does not clear
  it, and a session reports that head rather than asking the gate again in the hope it will. The gate names it as
  the primary refusal, `trust: bot`, only when nothing else refused first; a missing receipt can open the answer with
  `reason: host` and leave the settled answer among the other refusals listed. A different primary refusal is no
  evidence that `human_merge` stopped applying.
- `aidrian pr auto-merge` refuses a detected OpenCode session for its host in every state but one: a guard of the setup
  now running must have judged a call of the session within ten minutes ([the host row](#the-merge-gates-host-row)),
  which needs session guards and a setup that registered. Every other precondition of the gate still decides.
  By default `gh pr merge` runs unchecked. The optional checks cannot guarantee coverage of every merge path.
- The rules on OpenCode's files and commands (`.opencode`, `.agents`, `opencode.json`, `opencode.jsonc`, and
  `opencode`'s own subcommands) hold Claude Code and Codex sessions no Human attends, in the places
  [above](#rules-for-the-other-hosts-sessions) names, and hold no session that runs on OpenCode.
- Native summary context supplies the checklist for started sessions. `node scripts/opencode-prompt-proof.mjs`
  verified that a resumed prompt on 2.6.6 carried the shared names reminder as an attachment.
  `node scripts/opencode-install-proof.mjs --prompt` confirmed one reminder after a triggering reply
  and none after an ordinary reply in an isolated Git installation.
  The native callback sends only the bounded previous root reply and session metadata to `names-reminder.mjs`.
  The helper receives no Human prompt or transcript. A failure leaves the prompt unchanged.
  Use `--routed` for the separate test route. Handoff cancellation remains unavailable.
  The blocking `PreCompact` and `UserPromptSubmit` routes still need live
  refusal checks. The live `Stop` probe verified the announcement warning and token reminder. Transcript-dependent checks remain
  unverified. Only tests enable the prompt and compaction routes ([Hooks](#hooks)).
- On OpenCode 2.6.4, `node scripts/opencode-proof.mjs --start-context`
  loaded the production plugin in a temporary project and verified that the local model received the names
  from the project's session start hook in the system message alongside the probe's user request.
  The local human name overrode the project value, the project AI name remained, and the same request
  included the required knowledge document path and a warning naming the main checkout's current branch.
- On macOS, `nice -n 19 node scripts/opencode-checkout-discovery-proof.mjs` uses a fresh standalone
  host and disposable local Git install for each of five starts: the main checkout, a subdirectory of it,
  the root of a linked worktree, `src/` in that worktree using `.aidrian.json` to select `tools/aidrian`,
  and an unrelated repository. The loopback provider scripts both reads, delegation and the reply.
  Each start proves all three of what a location supplies. **Knowledge:** the host must deliver only the
  current checkout's `always` reminder in the first tool-enabled system context of both root and project
  specialist, each reader's `read` call must name the exact file and return its fresh marker, and the root
  must receive the matching child completion. **Branch:** the root's first context must name that
  repository's main-checkout branch, labelled as the main checkout's; every checkout holds a different
  branch, and a session in the linked worktree must never be handed the worktree's own branch in its place.
  **Ledger:** after the run, the state root must hold exactly one project folder, that location's own, and
  every session origin must name that one folder, so the subdirectory and the worktree share the main
  checkout's ledger while the unrelated repository keeps its own. The state root sits outside every
  checkout, since the session-folder writer refuses one inside a checkout of the same repository and then
  records no origin at all (`lib/session-origins.mjs` `held`). On OpenCode 2.6.7 all five starts passed.
  This checks delivery and access, not autonomous reading, understanding or upgrades.
- **Not checked, and what it needs.** *Switching checkouts in a running session:* `opencode run` takes one
  directory and no start route runs again after a native session move, so a moved session keeps the knowledge
  and ledger of the directory it started in while its shell and the main-checkout rule follow the new one
  (`scripts/opencode-move-proof.mjs` proves the shell and rule half). Closing it needs a
  host event for a changed session directory, which 2.6.7 does not emit to a plugin.
- **A location whose knowledge, files or ledger cannot be read is named, never passed off as an absence.** Four reads,
  each held by `test/hook-session-start.test.mjs` against `plugins/aidrian/scripts/hook-session-start.mjs` with a
  disposable home. With the knowledge index unreadable or malformed, the knowledge line counts only what could be read
  and says so, naming how many problems the folder has and `aidrian check`, so it cannot be told for a project that
  indexed nothing. With `.aidrian.json` or `.aidrian.local.json` there but unreadable, or naming no usable folder, a
  `Project files:` line names the file and says the settings it holds are not in force, and that the knowledge above it
  came from the default `.aidrian/` folder and the committed config, which this project may not have chosen. With the
  state folder unusable, a plain file or an unwritable parent, a `State folder:` line says why it could not be resolved
  and that the lesson inbox and the persona audits went unread, since empty is not what that says. When the host names a
  folder that was removed, that same `Project files:` line says the project above is the nearest one that exists, not
  this session's own; when the process's own folder is gone and the payload names none, the hook prints one
  `Working directory:` line and stops, so this session's knowledge, specialists, skills and models are reported unknown
  rather than absent ([Start lines](../hooks.md#start-lines)). A folder with nothing wrong prints none of the four.
- A hook's context, `hook-markdown-wrap.mjs`'s line-length feedback among them, is appended to a completed call's
  result ([Hook context in a tool result](#hook-context-in-a-tool-result)). The scripted follow-up verifies
  delivery and correction, not whether a model independently chooses to act on the feedback.
  An errored call's context is dropped. A kept `PreToolUse` context is lost for a call with no event id and for one
  the 256-call bound cleared, and one whose `execute.after` never comes, as when a plugin loaded after this one
  refuses the call, stays in the map until that bound clears it or the same call id is seen again in that session.
- `SessionEnd` runs for a root session's delete alone ([Session end](#session-end)): an archived session's records stay
  until the gate snapshot's 30-day sweep, and so do those of a root the bridge cannot tell is one, such as one it never
  read in this setup, one evicted at the 256 retained-root limit, or one deleted after OpenCode loaded the plugin anew,
  and of a root whose folder is gone. No session row is written, since the hook reads no transcript here. An archived
  root stays readable and keeps its records on purpose: a person can open it again, so nothing of it is reported gone.
- `node scripts/opencode-inflight-proof.mjs` deleted a root while a direct child shell was running on OpenCode
  2.6.4. The host cancelled the shell. The probe delayed deletion events until the child list was empty.
  The bridge retained the root's gate snapshot and tracker record for the sweep. A call that survives
  deletion and finishes later remains unverified ([Adding a host](adding-a-host.md#before-a-bridge-host-routes-a-blocking-event)).
  A start still reading its session when that session's delete event comes is not waited for, so the records it saves
  wait for the sweep too.
- A session read that fails puts the session's start off to its next callback, so a model step can run without the
  start lines.
- If OpenCode's event stream fails or is absent, `SessionEnd` stops running for that setup without retry.
  The bridge records one notice and, when tracing is enabled, one `unregistered` line with status `session.deleted`.
  The model sees the notice only on a later context or compaction request. Normal stream completion is silent.
- The start lines go into `system` with the values a project and its machine hold: those of `config.json` and the names
  of `.aidrian.local.json` over them, doc paths, and the main checkout's branch name.
- On macOS, `node scripts/opencode-draft-proof.mjs` loaded `pr-write` from a disposable Git
  installation on OpenCode 2.6.6. A scripted model created one draft through a local recorder
  and read back its title, body, attribution and draft status. The probe never contacted GitHub.
  Each run writes the observed CLI release and `localprobe/probe` in the `Authored-with:` footer
  and checks the entire returned body against those inputs.
  For attended work, check the target repository and branch first. The real skill can publish a draft
  and start review. Required product feedback that cannot run leaves the draft open. On a default install OpenCode
  offers both merge skills by explicit ID, under the bounds in [Attended skills](#attended-skills), each as a replaced
  read-only body with no merge step in it, and a person merges after review and checks pass. An install that asks for
  session guards, whose setup registered them, delivers both with their shared steps, and the gate decides each merge
  ([the host row](#the-merge-gates-host-row)); one such merge was observed live, unattended
  ([the live cycle](#live-supervised-cycle)).
- OpenCode offers the shared `pr-screenshot` instructions for attended use unless a definition already exists.
  A real upload through `gh-image` publishes files irreversibly. Before uploading, get explicit confirmation
  of the files, repository, pull request and destination (named body section or new comment).
  On macOS, `node scripts/opencode-attachment-proof.mjs` loads the installed skill from a disposable
  Git snapshot on OpenCode 2.6.6. A local recorder checks that failed preflight and declined confirmation
  stop before upload. On simulated approval, the recorder checks a one-pixel PNG at a quoted path
  with a space. The script checks the pinned repository and retries
  the `pr-write` body embed after a missed readback, without uploading again. This tests scripted tool
  transport, not model judgment, real confirmation or GitHub uploads.
- The `skill-writer` case runner uses Claude. A transport probe does not replace it. The plugin still offers the
  skill, under the bounds in [Attended skills](#attended-skills).
  On macOS, `node scripts/opencode-skill-cases-proof.mjs` compares a disposable project copy with
  the skill absent (tested on 2.6.6). Each arm starts with a fresh home and the same empty Git fixture.
  Only the create and near-miss prompt bodies come from the shared evals, not their repository
  scaffolds, permissions or graders. A scripted loopback provider requests the skill and checklist
  only for create with the draft present. The proof checks catalog visibility, tool calls and returned
  content, and no calls in the other three runs. It tests transport, not independent model selection,
  false-positive rates, answer quality or improvement over baseline.
  Separate probes on installed OpenCode 2.6.6 checked permission order and paths. After a blanket
  deny, an exact project-relative read rule for `.opencode/skills/skill-writer/references/checklist.md`
  allowed both relative and absolute read requests for that file and rejected a sibling `SKILL.md`.
  An absolute rule rejected both forms. Appending a final `read` deny for `*` removed the read tool
  from the provider request.
- `test/opencode-bridge.test.mjs` checks that each shipped skill appears exactly once: offered,
  manual-only, or excluded for a stated reason. The check also rejects entries for removed skills.
- Ask “Load the issue-plan skill by ID for this issue” or name `visual-brief`, `decision-review`,
  `harness-setup`, `persona-audit-triage`, `skill-writer`, `pr-auto-merge` or `pr-merge-when-green` the same way.
  OpenCode's `autoinvoke: false` omits these skills from initial
  guidance. A model that knows an ID can still load it. Start only on a person's explicit request.
  On an install whose session guards registered, `pr-auto-merge` and `pr-merge-when-green` are the exception: each
  arrives as its shared steps under a notice that names the gate (`deliveryFor` in `opencode/install.mjs`), and
  `pr-auto-merge` keeps its shared automatic invocation, while `pr-merge-when-green` stays manual-only by its own
  `disable-model-invocation`.
  Keep the original approval steps. Export `aidrian-planning-agent` for planning and
  `aidrian-harness-librarian` for setup writes. Skip Claude Code team installation.
  Review decisions only in the main session, with a person's answer for each change and
  `aidrian-doc-updater` for revised wording. Child tool guards require session guards.
  Stop if a required role or private file delivery is unavailable. On a default install no merge runs; on one whose
  guards registered, the gate decides each merge. On either, `aidrian project start` launches no issue session, though
  `aidrian project init` can still leave an active run that someone has to manage or end with `aidrian project end`,
  while the handoff's [background route](#the-background-route) can start an unattended session when enabled and
  eligible: both of its switches on, the managed OpenCode service, and a passing handoff gate.

#### Attended skills

The last six skills add OpenCode limits before the shared instructions. These are guidance, not authorization
or enforcement. Verify the installed source first: a project override can supply different instructions.

- `persona-audit-triage`: never use `auto`. From the target checkout run
  `node "<installed skill directory>/../../opencode/triage-confirm.mjs"` before even drafting an import.
  A valid config with the default or explicit `confirm` returns `confirm` and a private fingerprint of
  project root, resolved config path, file contents and effective triage settings. Repeat with the original
  fingerprint as the sole argument immediately before each consequential operation, including after pauses,
  before import writes, tracker calls, dispatch, uploads and local records. The check is read-only, not a lock.
  The shared workflow delegates: the issue writer creates the issue and a fix owner edits, both after the
  session's last check. So a dispatch carries the limits with it. Pass each owner the fingerprint and the
  approved scope for that item alone, require the same check immediately before its own tracker write, upload
  or edit, and take its result back for the record, which needs its own check. An owner that cannot re-check,
  or whose work grew past the approved scope, publishes nothing: the item stays pending without a record.
  Stop on missing or untrusted tools, missing, invalid or incompatible config, drift, changed evidence,
  disagreement with `pending --json` or uncertainty. Resolve the tracker first before deciding findings.
  Stop dependent work without the required product manager, issue writer or fix owner.
  Keep rule verdicts and holds. Get separate Human approval for import, each item and route, exact draft or
  batch, labels, comments and uploads. Never upload for duplicates. Keep local paths, file names and audit
  keys private, even in searches. Declined or failed routes stay pending without a record.
  A project `persona-audit-triage` wins over the plugin's, so it ships without these limits and without
  `autoinvoke: false`: apply the limits above to the loaded body, or stop.
- `skill-writer`: only report a read-only audit without saved cases, or rename or retire with the required
  worktree, reference updates, docs, lint, generation, project and shipping checks. Stop before edits for
  create, update, audit fixes, missing checks or required comparisons. No substitute runner or case claims.
  A project `skill-writer` wins over the plugin's, so it ships without these limits and without
  `autoinvoke: false`: apply the limits above to the loaded body, or stop.
The two merge skills are the exception to the sentence above: a notice is not all they get. Their shared steps run
a merge, and on this host a tool guard stops one only where the install turned tool guards on, which are off until it
does ([Limits](#limits)), so OpenCode receives a **replaced body** instead of
the shared steps — `plugins/aidrian/opencode/skill-bodies/<id>.md`, registered in `bodies` in `install.mjs`. The
delivered text is the notice and that body, and no command block in it runs a merge, a publication or any other
consequential command. `test/opencode-merge-bodies.test.mjs` asserts the delivered body, not the installer's input,
and the [catalog proof](#installed-skill-catalog) observes the same bytes on the real CLI.
That is the default install's delivery. A setup whose session guards registered receives the shared steps instead,
under a notice that names the gate (`deliveryFor` in `install.mjs`, driven by `test/configured-merge.test.mjs`).

Each replaced body is a fork, so it can go stale. `bodies` pins the SHA-256 of the shared `SKILL.md` each was
written against, and the same test fails when the shared steps change, naming the body to re-read and the new
digest to set. That catches a changed shared skill; it cannot judge whether the replacement still says the right
thing, which is a person's call at that point.

**Neither body judges eligibility.** The first version of each tried to, and was wrong in five places at once: it
read a sign-off record that answers about a flow list rather than about approval, took its snapshot before a
command that makes several forge reads of its own, called a planned head reviewed, let a bare number resolve
against a different repository, and expected a refusal shape the gate does not promise.
Whether a session may merge a pull request unasked is the gate's judgement — permission, not readiness — and no
reading either body could make would establish it, whatever the gate's host row answers here.
Both therefore ask the gate, check the answer is about the right pull request, quote it as data, say what they
read and when, and hand over no merge command at all — not even as text.
A person assembles the merge themselves, or re-checks from a host that delivers the guard unconditionally; that cost is
deliberate, and smaller than a command printed without the checks that would justify it.

**Which install receives which of these.** Everything below is what a **default** install receives, and what an install
whose setup registered its guards receives for `lesson-triage`, whose replacement answers a different problem and is
unconditional, and for `autopilot`, whose replacement is unconditional for the reason under the host row: its shared
body's premise is that the Human is away, and nothing in loading a skill records the unattended hold the gate reads, so
delivering it would invite the operator to leave a session the gate then classifies as attended, which skips merge
trust and leaves the machine switch writable. For `pr-auto-merge` and `pr-merge-when-green` a configured install
receives the shared steps
and the shared one-line description instead, headed by one notice of its own that says the gate's host row is answerable
here, that `aidrian pr auto-merge --check --json` is the only thing that permits a merge, and what configured merge does
and does not mean ([the host row](#the-merge-gates-host-row)). The installer keys that on the registration the bridge
hands back and never on the plugin option, so an install that asks for guards whose blocking hook or shell callback
OpenCode refused keeps every replacement below. `test/configured-merge.test.mjs` holds both deliveries.

- `pr-auto-merge`: offering it grants no authority. `aidrian pr auto-merge --check --json` refuses on OpenCode
  in every state but one, because this host declares no unconditional delivery of the merge guard
  (`capabilities.mergeGuard`) and its row is answered by a [guard receipt](#the-merge-gates-host-row) instead, so the
  notice settles nothing either way. What offering it changes is that a session reads that refusal and
  reports it, instead of improvising an answer or failing on a missing ID. The replaced body runs that one fixed
  command and nothing else. It reports `reason` as returned — which may be `team`, `local`, `paths` or another
  check that refuses before the host one — quotes `why` word for word, treats `others` as optional (absent
  establishes nothing about the other checks; present means `othersComplete` is `false`, so the list is never
  known to be complete), and takes no step from any of it or from `route`. It reads the outcome from the
  answer's own fields rather than translating an exit status, names no head reviewed, signed off or eligible,
  and does not read the pull request's state, draft status, labels or checks at all.
  A project `pr-auto-merge` wins over the plugin's, so it ships without these limits, without the replaced body
  and without `autoinvoke: false`: apply the limits above to the loaded body, or stop.
- `pr-merge-when-green`: on OpenCode this skill cannot do what it is for, and its body says so and runs nothing.
  It cannot merge, because the gate refuses here; it waits for nothing, because it runs no loop and no command,
  the loop staying out of it since a polling loop written as prose is a program nothing runs and no test checks,
  and review found a new defect in one every time it was written; and it judges nothing itself, because it runs
  and reads nothing. Since #1201, #1202 and #1336 the wait, the head tie and the draft reading are the command's:
  `aidrian pr checks --wait` polls while the verdict is pending and reports it as soon as it is not, so a
  failure elsewhere ends the wait at once, and reports `pending` once its budget has no more than
  one further interval left, which is a budget of one interval taking no poll at all; its
  verdict names the pull request and the head it was read
  for, refusing rather than answering for a head it could not read, and on a draft it answers `unproven`, exit 4,
  never `ready`, when no row passed on a required entry or a row one names was held back there. What no command
  closes is that this body reads nothing, so it hands over no verdict of its own. So the body leads with the
  person's next step — a merge needs a host that delivers the merge guard, Claude Code or Codex, so it happens
  in a session there — then gives those three facts as the reason, and stops. It names the condition rather than
  a session: for a pull request opened from OpenCode, where `issue-implement` can publish the draft itself, the
  opening session is the one forbidden to merge, so pointing at the opener would be wrong exactly where it
  matters. Where the body names a command a person may run, the caveats travel with it: a draft whose proving
  checks a workflow holds back answers `unproven`, exit 4, which is no pass and may not be reported as one, with the
  rows it held back there named as draft skips, while
  a `ready` verdict says every row it weighed passed, apart from the ones it
  names as skipped or as held back on the draft, and it weighs only the rows that still speak for the head, so a
  row a later run of the same workflow replaced is not among them, which in a project whose `requiredChecks` names no
  check is not evidence that any test, lint, type check or build ran at all; and what a skip means is the project's
  own `github` configuration — every `requiredChecks` entry must succeed, and whether any other skip counts as
  unexpected depends on that project's `conditionalChecks` — which a skill body does not read and must not
  assert. Run bare the command also performs its own selection through `gh`'s default repository, so its verdict
  may be about another pull request of the same branch name; it names the pull request and the head its verdict
  is about, which is what the reader checks against the pull request in hand.
  `pr-auto-merge` carries that same disclosure where it names the command, the draft verdict `unproven`, exit 4
  included. That clause is pinned as text nowhere: `test/opencode-merge-bodies.test.mjs` runs the held-back draft
  through `computeVerdict` and requires the verdict it answers, with the exit `EXIT_BY_VERDICT` gives that verdict,
  of every delivered body naming the command and of this section. A change to the function therefore fails every
  text still stating its old answer, which a digest over those texts cannot see.
  **Adrian settled whether to offer it at all: it stays offered.** The reason is narrower than "the body is the
  only merge-time text on a guardless host", which is false — `scripts/hook-session-start.mjs` already puts
  "Never merge a pull request on this host, even if a local merge skill is installed" into the system part of
  every OpenCode model step of a default install, named skill or not, and that prohibition reaches an improvising
  session a skill body never can. On a configured install that line names the gate as the decider instead, and what
  follows holds either way.
  The body's real contribution is narrower: it is the only person-facing text at the moment the
  ID is named, and the only text anywhere saying this body establishes no check verdict of its own.
  A clause saying so rode that start line for three rounds and was reverted. A merge prohibition belongs there;
  a claim about what the host can establish does not, because a session *can* run `aidrian pr checks`, and a
  session told in its own system prompt that nothing here establishes the checks is being taught to distrust an
  answer it can get. The cost of reverting is the coverage that justified it: the no-verdict point now reaches
  only a session that names one of these skills, not every session, and nothing else depended on the clause.
  A project `pr-merge-when-green` wins over the plugin's, so it ships without these limits, without the replaced
  body and without `autoinvoke: false`: apply the limits above to the loaded body, or stop.
- `lesson-triage`: a replaced body for the other reason one exists here. Its shared steps run no merge; what they
  run is the command line. The lesson inbox is one store every project on this machine writes into, so a lesson's
  `title`, `note`, `evidence` and stored `expect` are text from outside the session, and the shared steps put two
  to five words taken from them on a `git grep` and a `gh pr list --search` line, put a lesson's evidence on a
  `--link` argument, and in `references/recheck.md` **run the command a stored `expect` line names**. With tool
  guards off by default, that last one executes whatever an earlier session in any project wrote. Quoting is the
  shared steps' own mitigation, and a mitigation written as prose on a guardless shell is what #1197 learned not
  to rely on, so the body drops those steps rather than guarding them. What it keeps is the judging, which is the
  whole of triage and needs no command: it reads the batch with two fixed commands, decides an end per lesson, and
  records only the two ends that carry no written reason — a duplicate merge and a tier — substituting a lesson id
  and nothing else. The safety of that substitution is a property of the read path, not of the generator: the
  inbox is a file, and every id a session handles comes back out of it, so `safeId` in `lib/lesson-inbox.mjs` is
  enforced where rows are replayed (`fold`) and again where a command takes an id as an argument. A row whose id
  could carry shell syntax, a leading `-` or a path segment never becomes a lesson, so it can never be listed,
  dispatched or substituted, and the CLI refuses such an argument before opening any inbox, so its answer
  discloses nothing about which ids exist. An earlier version argued this from `newId` alone, which is true of
  generated ids and says nothing about stored ones.
  Failing closed is not the whole answer: this is the one store whose purpose is that a problem is not lost, so
  `fold` counts the rows it refuses and `aidrian lesson stats` and `aidrian lesson list` print that count, as
  `readRows` already does for lines it could not parse. A count, never a per-row error and never the row's own
  contents, since another project wrote them; nothing is printed when nothing was refused. A row carrying no id at
  all is skipped as before and not counted, because the line says an id was refused and that would be false of it.
  `--target` is not among the permitted commands, although it sits beside `--tier` in the shared steps: its value
  moves the lesson to another project's store, and that move only lands where it should when run from the checkout
  that owns it or told which folder that is. A permitted command carries no such condition, so a wrong target is
  reported with its id for the Human instead.
  The residual is deliberate and stated in the body: an `issue` or `rejected` end needs a written reason on
  `--link`, and the triage record needs a JSON object holding the lesson's own words, so both are reported with
  their ids for the Human instead of recorded. `Fix now` lessons are routed by dispatch, where the ids travel in a
  brief that no shell reads, and `harness-mechanic` and `harness-librarian` resolve what they fix from their own
  sessions. The permitted commands are an exact list in that test, as the merge bodies' are in theirs.
  A project `lesson-triage` wins over the plugin's, so it ships without these limits, without the replaced body
  and without `autoinvoke: false`: apply the limits above to the loaded body, or stop.
- `autopilot`: a replaced body for the merge skills' reason — its phase 4 merges and marks a pull request ready, and
  this host declares no unconditional delivery of the merge guard (`capabilities.mergeGuard`), so what its row reads
  instead is a [guard receipt](#the-merge-gates-host-row), one judged call at a time. That changes nothing about which
  phases this body runs: phase 4 stays out of it. What differs is that it has work to do on this
  host. Its phases 1 to 3 run through skills the catalog already offers: the entry through `issue-implement`,
  `plan-implement` or `orchestration`, the draft through `pr-write`, and the review rounds through
  `pr-review-loop` and `pr-review`. So the body keeps those three, stops at the draft, and reports; it runs no
  command of its own, because the work of each phase belongs to the skill that phase names.
  It was absent for one round on the reading that `capabilities.unguarded` ending "Never run unattended" removed
  its central job. That reading proved too much: attendance is the condition every offered skill here already
  runs under — `issue-implement` publishes a draft from this host — so it is a condition and not a missing
  capability, and the one flag genuinely absent is `mergeGuard`, which is `pr-merge-when-green`'s too. That skill
  is offered, so the precedent governs and this one is offered on the same basis. The honestly absent case is
  `project-autopilot`, where `capabilities.projectStart` is unavailable, every issue of a run needs a session of
  its own that nothing here can start, and there is no partial outcome to report.
  The body states that the Human attends every phase and answers what the shared steps would have settled for
  themselves, that the pull request stays a draft because marking it ready is a publication and the Human's step,
  and that a brief written in the session goes on by itself only by the handoff's own route, a fresh session on the
  background route or this one compacted in place on the compact route, so the report is what a resume reads. Who merges is
  stated as a condition on the host, never as a session: a merge needs a checkout on a host that delivers the
  merge guard, Claude Code or Codex, and because `issue-implement` can publish a draft from here, the session
  that opened the pull request may be the one forbidden to merge. `test/opencode-autopilot-body.test.mjs` pins
  that claim as the wrong form's absence across both texts a session receives, with the wrong sentence and the
  correction each checked against the pattern, which is the shape #1197 arrived at after a correction landed in
  one text while a fixture held the stale claim in the other.
  A project `autopilot` wins over the plugin's, so it ships without these limits, without the replaced body
  and without `autoinvoke: false`: apply the limits above to the loaded body, or stop.

**Neither merge body builds a command, and neither hands one over to fill in.** Four of this slice's high-severity
findings came from one construct: text telling someone to assemble a shell command around a value. Resolving
identity from `git remote -v` put a credential in the session's own tool result; substituting a supplied pull
request URL could pass `&`, or crafted syntax, straight to Bash; and handing the operator a command to fill in
moved the same vector to their terminal, where a copied URL with `&` backgrounds the invocation and leaves the
flags outside it. Guards over the construct were tried three times. There is no construct left to guard: the
permitted commands are an exact list in `test/opencode-merge-bodies.test.mjs` — one for `pr-auto-merge`, none
for `pr-merge-when-green` — and a command block holding anything else fails, whatever its shape. An exact list
replaced a pattern because a pattern missed command substitution and positional parameters.

**What that costs, and the residual it leaves.** Only `pr-auto-merge` queries the gate, so only it selects and
reports a pull request at all; `pr-merge-when-green` runs no command and reports no identity. `pr-auto-merge`
answers only for the pull request of the checkout it runs in, since its command takes no argument; asked about
another, the session says this checkout cannot answer and names running the skill from that branch's own
checkout, which needs no reference. The `pr`, `repo`, `head` and `base` it reports all come from the gate's own
answer, which requests `baseRefName` and returns `base`; the state, draft status, labels and mergeability are
read by nothing, and both reports say so — the `gh pr view` those came from was the last place a value was
interpolated. The residual, stated so it can be checked rather than discovered: with no reference, the lookup
falls to `gh`'s default repository, which the body cannot verify, so in a clone with a fork and an upstream the
answer may be about the upstream's pull request of the same branch name. The whole control is disclosure — the
body reports the `pr`, `repo` and `head` the answer named and stops when that is not the pull request asked
about — which discloses a wrong answer without being able to establish a right one.
**That is sufficient only because nothing acts on the identity:** the body reports it and stops, writes nothing,
publishes nothing, files nothing and hands nothing over, and the gate refuses on this host regardless. The
condition is the residual's trigger, not a restatement of it. If a step is ever added that files, comments,
marks, merges or hands over anything on the strength of that identity, disclosure stops being sufficient and the
unverified repository becomes a defect to fix. The sentence is pinned in the body under the `identity from the
answer` invariant, and what it asserts is pinned by the invariants that forbid each way of acting — `no
publication`, `no handover`, `no merge`, `no command construction`. Those are the acting paths that exist today;
a new one would need its own invariant, which is what the sentence tells a future editor to notice.
Verifying a reference needs a command the plugin ships, where an ampersand in a URL is a case rather than a
sentence; that is the next slice, named here rather than implied by a body that cannot do it safely.


**What a guard cannot see matters more than what it forbids.** Every gap review found in the last rounds of this
slice was in an extractor, not in a rule: the fence scanner missed tilde fences, then closed on an invalid fence;
the code-span reader split a double-backtick span and sees nothing outside a span at all. The rules themselves —
no command built from a value, no handover to fill in, the caveat travels with the command — have been right
since the bodies stopped constructing commands. So the question to ask of a new guard here is what it cannot
see. Two things it cannot, recorded rather than fixed, both checkable by reading the test:
`CONTRADICTED`'s pattern anchors on a literal substring, so it binds a family of phrasings rather than the claim
and would miss the same claim in the passive voice or in the project's own agreement wording; and the
prose-command case reads code spans only, so a command written in plain prose is outside it, though the
merge-command case scans whole lines and still catches the worst form. Where a guard over prose could not be
made right — "this description claims no merge", which three absence-shaped patterns each failed by rejecting
both shipping descriptions — the bytes are pinned instead.

**Nothing may leave either file unnoticed.** The required-phrase lists are indexed by invariant rather than kept
as a flat list: `INVARIANTS` in `test/opencode-merge-bodies.test.mjs` names each property the trust boundary
depends on, the file that must carry it, and the phrases that do, and a case fails by name when any invariant is
unmet in a file it governs. Three rounds had moved text between notice and body, each caught only because some
phrase happened to name the moved sentence, and two clauses left with no case failing at all. Because a list
still only names what someone thought of, `bodies[id].delivered` records the SHA-256 of everything the host
receives for the skill — its description, its notice and its body — and any edit to either fails until a person reads the diff against the invariants and
sets the new digest. The digest catches movement, not adequacy; the read it forces is the point. When an
invariant is superseded, as the interpolation guards were by the rule against building commands at all, the entry
that replaces it says which it replaces, so the index reads as a history rather than quietly shrinking.

The rule is not a list of two skills. `test/opencode-merge-bodies.test.mjs` derives which offered skills need a
replaced body — those running a merge from a command block in any of their packaged Markdown files, `references/`
and `steps/` included, and those whose packaged files tell a session to follow such a skill's steps — and fails
when one of them has none, so a future offered skill cannot ship an executable merge workflow to this host.
A link is followed to the file it names, in either form the catalog uses — `../<skill>/SKILL.md` and
`../<skill>/references/<file>.md` alike — since a link straight to another skill's reference reaches a fenced
merge command in one step, and a dotted name such as `merge.v2.md` counts. Every leading `../` is kept and the
target is resolved relative to the file the link sits in, so a link written in a nested reference reaches the
sibling it names rather than a path inside its own skill; a target outside the skills tree resolves to nothing.
What it does not cover, stated rather than implied: a merge reached through a second following link, one a skill
assembles at run time, and one given only in prose outside a command block. It is a check on packaged command
blocks, not a proof that no path exists; the delivered-body cases and the catalog proof are what bound the
consequence when one does.

#### Installed skill catalog

On macOS, `nice -n 19 node scripts/opencode-installed-catalog-proof.mjs` runs OpenCode 2 (verified on 2.6.7)
standalone with disposable plugin copies and a scripted loopback provider. It checks initial
IDs and descriptions against the bridge tests' independent classification and the skill sources,
checks that only 29 appear initially, loads all 39 offered skills by ID, checks the six notices and compares
shared bodies and base directories. For the two merge skills it compares the
[replaced body](#attended-skills) instead, found by its own file name rather than from the installer's map, so
the bytes the host returns are checked against the file on disk and not against the code that sent them.
**What this run does not establish, stated because an earlier version of this paragraph claimed it did:** it
does not verify a replaced description as rendered. Nothing the host returns here carries one — an attended
skill is absent from the initial listing, and a skill load returns a body and a base directory — so the run
checks the two things it can: that the listed descriptions match the files for every skill the host does list,
and that neither the replacement nor the shared text of an attended skill appears anywhere in the request. The
rendered form is read by [its own run](#a-replaced-description-as-rendered), and the installer's own delivery of
it is checked in process by `test/opencode-merge-bodies.test.mjs` through the real `install()`.
It reads the full code style reference and skill maintenance checklist, so a reference named inside a loaded skill is
read back whole from the base directory that skill's own load reported, not merely counted.
A second checkout overrides `knowledge` and all six restricted skills, seven in all, and checks that the one
unavailable ID fails to load.
Before the override calls, the CLI must report the same release as in the first checkout.
That checkout also gives its `knowledge` copy a `references/code-style.md` of its own, deliberately unlike the packaged
file at the same relative path, and reads it back through the host. This is what an override is verified to win: not
only the listed description and the body, but the directory those references resolve from, so a session following the
project's copy reads the project's references. Were the two files alike the read would prove nothing, which the proof
asserts before making it.

**A step that must ask.** The installed run calls the host's own `question` tool once. It is offered in the tool list
with no one attending, and the result is recorded rather than assumed: the step is not held and nothing reaches a
person, so a skill step whose purpose is a human decision gets an answer from no one — the outcome such a step has to
plan for on an unattended run here. What the model reads of it is the installed plugin's own replacement
([`sayUnanswered`](#limits)), not OpenCode's cancellation: the run pins the delivered bytes exactly and
fails if the host's licence to proceed — "cannot ask the user questions", "Continue without an answer", "make
reasonable assumptions" — survives anywhere in them. This run is the only place that replacement is read back from a
real host; until this was corrected the expectation still held OpenCode's own text, so the live run failed on 2.6.7
while every in-process case passed, which is what an expectation fed to itself cannot catch. This differs from the
`permission.rejected` an unattended project role receives, which is another path and is checked elsewhere.
The probe does not follow skill instructions or test model selection.

**A skill's required role.** The installed run now registers the packaged roles the documented way, as managed global
Markdown under its own disposable config directory (`setup` in `plugins/aidrian/scripts/opencode-agent-setup.mjs`),
before the first request. Every role of the catalog is installed except `aidrian-e2e-runner`, which is left out on
purpose. For each loaded skill whose delivered body names a packaged role, the request that carries that body back —
the turn in which that skill's own steps reach for the role — must offer every role it names in its `subagent` tool,
by the exact host ID. That turn is where the property is consumed, so that is where it is read; the catalog the roles
were written into is not asked. Three controls keep the read honest: the host's own `general` and `explore` must be
readable from the same tool, `aidrian-e2e-runner` must be absent from it although one loaded skill
(`issue-verify-ac`) names it, and a request with no `subagent` tool fails as unreadable rather than passing as an
absence. A skill whose turn never came leaves its roles unobserved, and the run fails rather than reporting them
verified. The earlier version of this run registered no plugin agent at all — its `subagent` list held only the host's
own `explore` and `general` — which is why this clause had no evidence before.

On OpenCode 2.6.7 the run printed `25 of those skills name a role: 18 roles offered by name in the turn that reaches
for one, aidrian-e2e-runner named but absent.` Of the 39 skills loaded, 25 name at least one packaged role and 14 name
none; the roles they name are 18 of the catalog's 31, each offered in every turn that reached for it.

What the probe still does not establish about a role: it reads the offer, not a dispatch. That a dispatch reaches the
role it names is checked separately, on the live path of
[a project role a packaged role could answer for](#project-specialists), and the model is never left to choose a
role here. A replaced description is read as rendered by the run below.

#### A replaced description as rendered

On macOS, `nice -n 19 node scripts/opencode-skill-description-proof.mjs` reads the description OpenCode *shows* for
each skill whose description this host replaces. It answers one failure and no more: a person running a skill whose
steps this host replaced, while the line that offered it still advertised the shared capability — `pr-auto-merge`
reading `Merge a pull request this run marked ready` where no merge is possible here.

The run opens the host's own Skills dialog with `/skills` in a disposable home, filters it to one skill at a time by
backspacing the last filter, and loads nothing: no skill is invoked, and the loopback provider records no request in
either pass. The first pass carries the installed plugin alone and expects the replacement from
`opencode/skill-bodies/<id>.description`, found by its own file name rather than through the installer's map. The
second gives the project its own copy of each of those skills under `.opencode/skills/`, with a line unlike anything
either packaged file carries, and expects that. Each pass also requires that no frame rendered the description it
replaced — for the override pass, neither the shared line nor this host's replacement. The expectation and the
delivery are independent: with `shownDescription` made to return nothing, the first pass failed with
`autopilot: no frame rendered the description it was delivered`, and with the project copies not written, the second
failed the same way.

**It reads cells, not the stream.** A terminal shows cells and this renderer repaints only those that changed, so a
line is often incomplete in the bytes although the screen was right: one frame of this very dialog carried
`reads the inbox, records adpicate ora ier, a` for a line that read `OpenCode: reads the inbox, records a duplicate
or a tier, and`. Searching accumulated output for a line is therefore no reading of it, in either direction. So
`scripts/terminal-screen.mjs` reads the frames themselves from a recording of everything the terminal received,
keeping a grid of cells and snapshotting it at each synchronized update, which is the renderer's own frame boundary.
It models the sequences that paint or move and **refuses by name** any other that would reach a cell, so a release
that paints differently fails the read instead of moving the text it carried. It does not model a scroll region or
scrolling, which it refuses, or character width, which it cannot see: every character takes one cell, so a
double-width glyph shifts the rest of its own run as far as the next cursor move. A frame reads as its lines joined,
because a box narrower than the window wraps its own prose.

This is the reader the hand readings elsewhere on this page ask for, where accumulated output could not tell a
section that did not return from one redrawn in part. Two of them are now read with it: the cockpit's sidebar
section leaving a narrow terminal and coming back, by `node scripts/opencode-sidebar-resize-proof.mjs`, and the
cockpit panel's `scrollbox` under the keys, by `node scripts/opencode-cockpit-scroll-proof.mjs`.

**A resize is not a scroll**, so reading one needs no extension of this reader. The repaint a `SIGWINCH` brings is
cursor moves, erases and text, every one of them already modelled: on OpenCode 2.6.7 a 140 → 100 → 140 recording
held no `CSI r`, no `CSI S` or `CSI T`, no `CSI L` or `CSI M`, and no `ESC M`. The driver resizes from the parent
with `termios.tcsetwinsize` as one step's callable, which it already accepts in place of keys.

What such a reading does need is **one read per width**, because the grid is fixed-size by contract. Read a
140 → 100 run on a single 140-wide grid and it reports the heading present whether or not the section returned: the
frames of both widths land in one list, and the cells the narrow repaint left untouched still hold it. That false
pass is reproduced against the reader in `test/opencode-sidebar-resize-proof.test.mjs`, and refusing it is the whole
reason the run is cut at each resize and read once per width. Per-width reads are also required for plain
correctness, since the grid wraps text at its own `columns`: a 100-column segment read on a 140-wide grid puts its
own text in other cells, and a column the narrow window does not have is clamped into the last one it does.

**A scroll needed no extension either, although it is the one paint here that could have.** The risk the scrollbox
recording was taken for was that the panel's scroll paints with sequences this reader refuses by name, and until the
panel answered a key there was nothing to find out: every key pressed on the open panel wrote no byte at all. Now that
it scrolls, the question is answered rather than deferred — OpenCode repaints the viewport's cells instead of asking
the terminal to move them, and the recording of a run that scrolls to the end of the panel holds no `CSI r`, no
`CSI S` or `CSI T`, no `CSI L` or `CSI M`, and no `ESC M` ([the reading](#context-meter-and-provider-usage)).

A key that no view takes is still a reading of what a person can do, which is why that run reads the palette opening
before the scroll keys and again after them, and the panel itself once those keys are done: a step that paints nothing
says nothing by itself. Two of its steps are still read for silence — ten keys the panel binds nothing to and the `h`
its own command declines — and such a step is read for **both** emptiness, no frame and no byte, because they are
different claims: this reader starts a frame only for a painted or erased cell, so a block of cursor moves or colour
changes alone would read as no frame from a program that was plainly answering the key.

Those two silent steps are in turn what lets the painting steps claim their paint, because **they are the run's
quiescence control**. A frame says a cell changed, not that this key changed it, and the cockpit's own clock ticks
every five seconds, so a periodic repaint could in principle hand a step a frame it did not earn. `letter` and `hkey`
sit among those steps under the same clock and are read for having written no byte, so a surface that ticked would
fail there first, before another step could borrow a tick for its own.

What makes the per-step cut necessary is **frame accumulation**: a recording read whole is one list of frames, and a
row is looked for in every frame of that list, so a row an earlier step painted answers for a later step as though
that step's key had brought it there. `test/opencode-cockpit-scroll-proof.test.mjs` reproduces that against the reader
with a fixture whose `pagedown` does move the view: read whole, the row the scroll took off screen still reads as on
screen, from a frame painted before the key; read per step, the scrolled segment holds the row the scroll brought in
and not the one it took away. The per-step read also sets how much each step can claim. A fifth of a viewport shifts
each row title by two rows and the renderer repaints only the digits that differ, so the `j` segment holds no row
title whole and claims only that it painted and left the first row off the cells it painted; `pagedown` and `end`
carry their rows in full and are what say the content moved. That test also fails a release whose scroll keys paint
nothing, and one that gives a panel key to the prompt instead, rather than letting a changed host pass as this one.

On OpenCode 2.6.7 the skill description run printed
`4 replaced descriptions and 4 project overrides read back as rendered.`

#### Workflow probes

- `node scripts/opencode-challenge-proof.mjs` verifies the complete skill and plan schema and a scripted
  local plan change from `ready` to `open-questions`. Interactive questioning remains unverified.
- `node scripts/opencode-persona-proof.mjs` verifies a scripted audit of a local guide. The report
  and sidecar passed `aidrian audits check` with an unavailable owner. Browser walks remain unverified.
- Optional macOS probe: `node scripts/opencode-audit-triage-proof.mjs` loads the installed `persona-audit-triage`
  from a disposable copy. It lists a synthetic report, checks the fingerprint before actions, verifies that
  no decision exists, reads both references, local tracker guidance and evidence, then scripts two separate deferrals
  in `confirm` mode. It checks the stored decisions and reruns `pending` and `list` outside OpenCode.
  Add `--duplicate` to search an inert local GitHub stand-in by title words, surface and update date,
  then by the clean source and tracker key from `pending`. The probe checks the exact searches exclude
  local keys, filenames and paths, records the matching issue against the original local audit key and
  defers the access gap. Use `--decline` instead to decline issue and fix routing without recording
  even a deferral. Both items stay pending, the checkout and audit files stay unchanged and the
  recorder sees no calls. `--drop` records a local reason for dropping the finding and separately
  defers the access gap, also without tracker calls. These scripted loopback trials cannot verify
  human confirmation or model judgment. Live tracker operations, owner dispatch and uploads remain
  manual checks outside the probe. Before seeding sidecars, `--decline` also checks that changing to `auto`
  stops the installed check without a write or tracker call. It does not run an import or automatic triage.
- `agent-issue-writer` makes the shared drafting **and creation** instructions available unless a definition already exists.
  Registration neither installs the named writer nor grants tracker access or enforces draft mode.
  For a draft, [export](#optional-agent-definitions) `aidrian-agent-issue-writer` and request `draft_only` without tracker access.
  On macOS, `node scripts/opencode-issue-draft-proof.mjs` uses committed HEAD, a disposable Git install and a scripted
  loopback provider. It checks the exported role against the install, skill and reference reads, tracked source inspection
  before sizing, and delivery of a GitHub draft to the parent without fixture changes or new commits.
  The draft, knowledge proposal and quorum probes allow a delayed dispatch receipt within the existing
  45-second CLI timeout. The receipt must start with the successful background dispatch message and
  contain only one session ID. Only a later completion from that session counts.
  For a supervised simulation, `node scripts/opencode-issue-draft-proof.mjs --create` requests one child of #7.
  An inert local `gh` records arguments and Markdown from stdin. The trial checks #8's labels for priority and effort,
  feature label, milestone, body and dependency, one parent task-list edit and readback, and delivery of #8's number
  and URL to the parent session. The provider scripts the content and calls. Neither trial verifies model judgment,
  tracker permissions or real creation and updates on either tracker.
- `node scripts/opencode-planning-proof.mjs` verifies local plan and initiative blueprint creation,
  a status update through `aidrian plan`, and a scripted stop when a required architect is unavailable.
  The provider supplies the decisions. The probe publishes nothing to a tracker.
- For `knowledge-update`, [export](#optional-agent-definitions) `aidrian-explorer` for local evidence
  and `aidrian-github-archaeologist` for pull requests and issues. `generate` needs both.
  In an attended session, approve the proposal before any write, then approve the commit separately.
  Neither approval requests a push. On macOS, `node scripts/opencode-knowledge-update-proof.mjs`
  checks a disposable Git install of HEAD: a scripted local `extend` reads the installed step and evidence
  guide, checks the offered explorer against the installed catalog (including permissions and instructions),
  then dispatches it and waits for its findings before proposing an edit without writing.
  The proof compares checkout status, fixture file contents, symlink targets and Git history, excluding
  OpenCode's runtime cache, data, state and temporary Bun libraries. npm caches outside the checkout.
  This tests transport, not autonomous judgment or approval enforcement. `generate`, `refresh`, remote sources,
  tracker access and post-approval actions remain unverified.
- For `design-import`, [export](#optional-agent-definitions) `aidrian-design-source-explorer` and
  `aidrian-planning-agent` before starting. If either is unavailable, the skill names the missing roles
  and stops before creating a worktree or dispatching the explorer. Otherwise it stops after one local commit for plan review.
  `node scripts/opencode-design-import-proof.mjs` uses a disposable Git install of HEAD on macOS and a
  scripted provider to check the missing-planner stop, reference delivery, both dispatches and the committed fixture files.
  It does not evaluate bundle classification, plan quality or autonomous tool selection.
- On macOS with OpenCode 2.6.6, `node scripts/opencode-plan-review-proof.mjs` loaded `plan-review` in
  isolated standalone sessions. With [the exported planning agent](#optional-agent-definitions),
  `aidrian-planning-agent` read the plan and review lens and returned a finding through a background result.
  The parent waited for that result before reporting findings. Separate runs reported a missing planning agent
  and unavailable `product-manager` and `security-engineer` gates. The loopback provider scripted the gate
  requirements, blockers and finding. Assessment left the plan unchanged. A separate scripted run
  approved a free-form plan in the same session, checked its hash and verified the planning agent's
  revision by reading the file back. A declined revision left the plan unchanged. An edit between
  proposal and approval survived intact. Neither control dispatched a revision, and none of the
  scenarios made a project commit. The approved plan
  required no specialist gates. Gate execution and independent model judgment remain unverified.
- `node scripts/opencode-specialist-review-proof.mjs` exercises an exported architect on a local branch.
  The scripted parent ignores an unverified saved id, dispatches a new reviewer and resumes that child
  after a commit changes the branch head. `--stop` forgets the entry without terminating the child.
  Reuse requires matching dispatch history in the same parent session.
  With both architects available, the script selects the project's `architect`, reads the installed
  scope, lens and rendering references, and checks that the project child receives its own instructions.
  Its unanswered question reaches the parent as `needs_input`. A request for an absent specialist
  lists available agents without dispatch or a state change. Routing, the question and the refusal
  are scripted; this checks OpenCode transport and discovery, not model judgment or a human answer.
- `node scripts/opencode-acceptance-proof.mjs` exercises `issue-verify-ac --against worktree --writeback never`
  with an exported explorer and a simulated tracker. The scripted parent and child check uncommitted
  evidence. A separate scripted approval produced one simulated checkbox edit after a fresh read.
  A denial or changed description produced no edit. Real tracker edits, independent judgment
  and implementation remain unverified.
- For attended coordination, install the required specialists first, including the integrator
  for parallel branches. Re-export the coordinator after updating to pick up the completion
  and merge instructions. Missing required feedback leaves a draft open. On a default install a person merges; with
  session guards on and a setup that registered them, the gate decides each merge. The
  [live cycle](#live-supervised-cycle) ran one coordinated assignment that way, unattended, to a merge at the reviewed
  head; its feedback read returned no choice, so no Human answer was recorded.
  For `issue-implement`, check tracker access first. The skill can update the issue and publish
  a draft. `plan-implement` uses the same implementation steps without tracker calls.
  Keep both workflows attended. On a default install the startup instructions leave every merge to a person even
  when a local skill offers merging; with the guards on and a setup that registered them, they name the gate as the
  decider. Guards asked for whose registration failed select the default wording, since the running setup supplied no
  identifier (`mergeGuardDelivery` in `lib/guard-receipt.mjs` answers `none`). That answer picks the text; it does not
  deliver it. The wording reaches ordinary model requests only through the startup `context` hook, so a failure that
  refused that hook itself leaves the setup unregistered with no startup instructions in them.
  Compaction requests carry the start lines the session's start supplied when the `compaction` hook, which the bridge
  registers on its own, registered (`test/opencode-bridge.test.mjs`, the lost `context` hook); with both hooks refused,
  neither request carries them.
  These instructions cannot enforce a direct forge call.
- For attended `pr-product-feedback`, [export](#optional-agent-definitions) the read-only `aidrian-product-manager`
  first. The plugin supplies `knowledge` and `persona-audit`. A missing required role stops the run.
  OpenCode cannot verify answers, even with session guards. Review a limited comment and run its `post`
  command in an independent shell. Run Human decisions there too, along with comment updates
  after a re-check that retained an older record head. For each decision, follow the skill's
  [post-and-ask procedure](../../plugins/aidrian/skills/pr-product-feedback/references/post-and-ask.md): with the question
  dialog, ask first, then hand over only the chosen command, filled in; with none, list each unanswered choice with the
  command template of every option in the item's `ask`, none filled in.
  Read in the 2.6.7 source on 2026-12-23, not checked live: the [question tool](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/tool/plugin/question.ts)
  asks through a session form and returns the chosen labels as its result, which `execute.after` gives the plugin. But any
  client with the server's password may answer that form (`POST /api/session/{sessionID}/form/{formID}/reply`), and neither
  the result nor the [`form.replied` event](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/schema/src/form.ts)
  says who did. The background service keeps its password in a file the session's shell may read, so a session could answer
  its own question. No answer is recorded from it, and the refusal stays. The CLI refuses these operations in
  OpenCode's shell and checks current authorship before posting an unrestricted comment. Shell markers
  help prevent mistakes; they cannot confine an arbitrary program or stop a direct forge call.
  On macOS, `node scripts/opencode-product-feedback-proof.mjs` uses a disposable Git install, a scripted
  loopback provider and a simulated outside pull request. It checks skill delivery and CLI refusals with
  guards off. It tests neither a real post nor an unscripted review. It was last read on OpenCode 2.7.0, where it
  passed ([the reading](#live-probe-readings)).
- Through `skill.transform`, the plugin offers the [OpenCode skills](../agents-and-skills.md) from
  the shared skill files. On 2.6.6 `node scripts/opencode-skill-precedence-proof.mjs` checked
  two synthetic skills. The project definition won even though `editor.get` missed it during
  registration. The plugin-only skill also loaded.
  On OpenCode 2.6.4, `node scripts/opencode-proof.mjs --knowledge` uses the isolated [live Bash probe](#live-bash-probe)
  setup to check the first six descriptions and bodies and read the code style, ADR template, brief template and reread checklist.
  This verifies delivery only. To resume manually, start a fresh session in the repository and ask it to run
  `session-continue` with the brief slug. The probe does not write a brief or start a fresh session.
  On macOS, `node scripts/opencode-brief-roundtrip-proof.mjs` checks that manual path on OpenCode 2.6.6
  with independent standalone sessions, a temporary project and a scripted loopback model. The first
  loads `session-handoff` and both references, writes a synthetic brief, runs `aidrian handoff check` and
  confirms `aidrian handoff continue --route clear` falls back to `continue: none`. The probe checks the
  stamped bytes and verifies no continuation is armed. The second loads `session-continue` and follows
  its slug rule. The provider receives the checked brief despite an older match and a newer unrelated file.
  Outside both sessions, the probe runs the installed `aidrian handoff prepare BRIEF` on the named brief.
  After the writer and again immediately after preparation, the probe checks for armed or ready
  continuations across all sessions in the disposable store. It checks that the instructions omit the
  private marker and no OpenCode launch is requested on PATH. It runs the installed `aidrian handoff verify COPY SHA256` locally and
  compares every brief byte before sending only `Run session-continue --checked SHA256` to a fresh reader.
  Both the named brief and the newer unrelated brief pass `handoff check` on different branch names
  with different pending file inspections. The scripted reader compares the checkout path, branch and HEAD
  with the verified older brief, then reads its named file from HEAD using a fixed `git show` command.
  After the copy
  changes, another session receives a refusal and no brief content, even with the original still present.
  Each session loads its skill from the same disposable Git installation. This verifies scripted retrieval
  and a read-only next step, not automatic replay or session launch by the plugin.
  It does not exercise automatic continuation
  or demonstrate that an unscripted model follows the instructions.
  Unlike the installed cockpit's local copy command, the test dialog can send a prompt.
  On macOS with Python 3.11 or later, `node scripts/opencode-attended-proof.mjs` exercises
  the OpenCode 2.6.6 terminal dialog in isolation. Scripted keys dismiss the dialog, choose
  to stay, then open a distinct root session. Only the last choice opens another session.
  The new root opens in the fixture directory. Its first prompt reaches a loopback model
  exactly once and the original session stays empty. This tests a fixed synthetic instruction.
  Add `--checked` to send a synthetic brief from the output of `aidrian handoff verify`
  with that instruction. The terminal history and loopback request must match the full prompt.
  A changed copy leaves the new root open but empty, with no model request. Scripted keys
  cannot establish human consent. This probe does not exercise the handoff's
  [automatic continuation](#automatic-continuation).
  `lesson-triage` is now offered, as a [replaced body](#attended-skills) that reads the inbox and records only the
  two ends needing no written reason, and so is `autopilot`, whose body stops at the draft. `project-autopilot`
  remains unavailable unless installed separately. [Startup reminders](../hooks.md) also give read-only commands:
  `aidrian lesson list`, `aidrian decisions list`, and `aidrian audits list`. Listing starts no triage or review.
- `worktree-new` shows the planned path and branch mode. Ask before creation unless the caller already approved
  that exact plan. An existing branch requires explicit reuse approval before adding `--reuse-existing`.
  On macOS with OpenCode 2.7.0, `node scripts/opencode-worktree-proof.mjs` checks discovery and delivery of
  those instructions. A scripted loopback model requests only `aidrian worktree new test/plan-probe --plan`
  through the shell in a disposable Git repository with no remote or bootstrap. The probe checks the returned
  path, new branch mode and local base commit, unchanged refs and worktree list, and absence of `.worktrees/`.
  It shares the health probe's sandbox. It stops before approval or creation. With `--ledger` it instead creates
  `test/ledger-probe` and opens a draft from it through a local `gh` recorder, with origin a GitHub URL that
  `insteadOf` points at a local bare repository; on 2.7.0 the Bash post-tool hook of the plugin loaded as installed
  wrote one `created` ledger row for that pull request and one worktree link for that worktree to the session folder.
- `worktree-cleanup` uses the shared cleanup plan. Each `confirm` row requires a separate decision.
  On OpenCode 2.6.4, `node scripts/opencode-worktree-proof.mjs --cleanup` verified that the model received
  the approval rules and the real plan skipped the main checkout. No removal or teardown ran.
- On macOS with OpenCode 2.6.4, `node scripts/opencode-health-proof.mjs` verifies the read step of `harness-health`.
  In a disposable project and home, the scripted loopback model loads the advertised skill, checks its command,
  requests `aidrian report health --json` through OpenCode's shell and receives the real report in the next request.
  It checks the temporary log path, 30-day window, nine repeats in ten synthetic dispatches and zero reviewed pull
  requests from a fake `gh`. The macOS sandbox restricts outbound connections to loopback and local sockets.
  This checks CLI execution and transport. No paid model chooses the skill, judges the findings or captures lessons.
- A compaction request carries the start lines the session's start supplied and the shared checklist as system parts
  when the checklist callback registered on `compaction` ([when the bridge tries it](#the-compaction-callback)),
  whether or not `context` did.
  A refused checklist callback delivers neither, the notice-only callback of a setup that never tries the checklist
  callback carries no checklist, and a routed `PreCompact` can supply none. The
  checklist's part comes after the start lines, so a provider whose prompt cache keys on the request's prefix reads none
  of the conversation from it for that request.
- At idle, `session.context` supplies the last message for announcement, hand-back and delivery
  checks. The [review step reminder](../hooks.md#review-loop-check) uses the same snapshot
  for an uninterrupted root turn with a direct `pr-review-loop` load, a final successful
  `aidrian pr review N` (optionally followed by `--with-bot`) and a normal assistant stop.
  That turn begins at the root's latest `user` or `synthetic` message, so a turn a dispatched child's result woke
  counts, while a `user` message between the steps is the Human's own and ends it. Child evidence keeps the stricter
  rule, where a reply is attributed to a prompt alone.
  Successful `knowledge` and `pr-product-feedback` preflight loads preserve the loop but
  cannot start it. Only the step kind (`dispatch` or `running`), pull request number
  and commit cross into the hook for this check.
  Merge hand-back reads the `call_actions` row the Bash hook writes for each root shell call, with the call's own exit
  ([merge hand-back check](../hooks.md#merge-hand-back-no-transcript)): verified live on 2.7.0 with a scripted model, a
  stub gate's path refusal left out of the report sent back once and its control not
  (`scripts/opencode-stop-proof.mjs --handback`).
  The draft half reads the `draft_opened` row that the Bash hook writes for a draft `gh pr create`, and a printed review
  result of that pull request closes it ([review-loop check](../hooks.md#review-loop-check)).
  This is verified by fixture through both hooks and has no live reading. Child task ownership and report-only handoff checks have
  [live coverage](#hooks) with optional session guards.
- With optional session guards, a Bash rule that needs an answer the Human gave through the question tool, such as the
  review sign-off rule, finds none in a transcript and refuses.
- The optional agent gates cannot lift a session's unattended mark when the Human types, since they read
  the Human's prompt from the transcript.
- A `tool-output` folder in OpenCode's data folder was seen on one machine that ran 2.6.7. The unattended write rule lets `cat`,
  a whole read, or a [slice with whole-number bounds](../hooks.md#agent-gates) of a file there pass, and refuses a write.
  With `sessionGuards`, the local service rule still refuses an unattended session every shell command that names the data
  folder, those reads included, but for the body of a quoted heredoc that `cat` or `tee` writes to a file
  ([Agent gates](../hooks.md#agent-gates)), so there only the file read tool reads such a file.
  Unknown, with no live check: whether
  OpenCode always saves long output there, whether its files can be told apart by session, and whether a session gets a scratch folder.
  So the adapter declares no [`sessionScratch`](adding-a-host.md#the-adapters-fields): an unattended session's scratch work
  goes in the temporary folder or its state folder's `tmp/`, which a refusal names.
- Child Stop requires session guards. Its evidence check reads foreground test records for the matching
  child and turn. Background notifications provide no test records, and a missing user message
  after compaction can leave a claim unsupported.
- Default server Stop reads the root's history from the running service for the cost reminder
  ([The usage read over the service](#the-usage-read-over-the-service)), and checks `maxTokens` against the idle's own
  reply's input, including cache reads and writes, when that read answers nothing, and the cost ratio from that sample
  when the first call's context is known. It writes no transcript-based cost rows.
  In the [SDK experiment](#private-history-proof), the application owns the 2.6.6 host and
  supplies usage at idle. The offline reader runs after shutdown. Neither supplies the default bridge.
- The [installed reminder probe](#hooks) reached `session-handoff` in `auto` mode, before this host listed a route.
  With both of its switches on, `session.handoff.continue` resolves to `background` here, and the gate starts the fresh
  session ([the background route](#the-background-route)); set to `compact`, a session the machine's managed service
  serves compacts in place instead ([Automatic continuation](#automatic-continuation)); with neither, a person starts a
  fresh session and runs `session-continue`, and the optional cockpit only prepares a checked local copy.
- The [adapter](adding-a-host.md#the-adapters-fields) reports `backgroundSessions` as unsupported
  (`byDesign: true` from `backgroundList` and `backgroundHeld`), so `aidrian sessions idle` and `prune` list no session
  here, a continuation the background route started included. This says nothing about native
  children or shell processes. In the [detached SDK trial](#private-history-proof) on macOS
  with 2.6.6, a descendant wrote a receipt after host exit. Retrying could duplicate work.
- The [OpenCode CLI](https://opencode.ai/docs/cli/) describes `--standalone` as a private server.
  The [standalone trial](#standalone-write-isolation-experiment) checks selected writes only.
  File and network access depend on the operating system. For `projectStart`,
  the harness needs an external sandbox covering the server, tools and descendants from startup,
  including the period before [plugin hooks](https://opencode.ai/docs/build/plugins/server/) register.
  Each attempt must verify its writable paths, protected state and network policy before work starts.
  The supervisor must identify the session, confirm shutdown of the server and its descendants, and
  retain ownership when termination is uncertain. Session guards alone cannot supply those guarantees.
- The bridge does not register generated agents automatically. [Managed global setup](#managed-global-setup)
  installs selected roles only on explicit request with `--apply`. A `subagent` call of OpenCode's own agents still writes
  a dispatch row.
  Its agent type is the agent the call named, or `general-purpose` when its input names none.
  Its dispatcher is `main` in a root session and the calling child's role when available, otherwise `general-purpose`.
  A valid `sessionID` in the input marks a resume. Each resume writes another row for the same child.
  The adapter records `agent_id` only when `result.output.sessionID` and `result.metadata.sessionID`
  name the same valid child, distinct from the root and caller, and match any requested `sessionID`.
  With that ID and both `result.output.status` and `result.metadata.status` set to `running`, the row
  records `background: true` and `status: "async_launched"`. Otherwise `background` is false and `status`
  is null. A false flag means the launch was not confirmed, not that the caller waited for the child.
  On 2.6.6 `node scripts/opencode-role-proof.mjs` matched `agent_id` to the independently observed
  child on fresh, resumed and nested dispatches. All three rows recorded `background: true` and `status: "async_launched"`.
- An MCP server whose namespace ends in `_`, holds `__`, or is `opencode`, `automation`, `machine`, or `browser`, or
  whose tool's effective name starts with `mcp__`, has no standard name: its calls run no route and are counted
  unguarded after execution. In tests the before-call hook refuses any unidentified tool with trace status `unknown`
  before route selection, including tools with missing MCP metadata. The same check applies with `sessionGuards`.
  Code Mode's outer `execute` is no unidentified tool: it runs no route and is traced `wrapper`. On OpenCode 2.7.0
  [the Code Mode probe](#workflow-probes) verified the refusal of `opencode_models` called inside a program, and
  `node scripts/opencode-direct-proof.mjs --ambiguous` the refusal of direct calls to ambiguous MCP namespaces. The [installation probe](#install) verifies that
    `read`, `glob`, `grep` and `skill` still work with the before-call hook enabled.
- `node scripts/opencode-mcp-proof.mjs` compared two calls to an inert local MCP server on OpenCode 2.6.4.
  Both reported `codemode: true`. The call inside Code Mode supplied `info` before execution. The top-level
  call that OpenCode repaired supplied `info` only after execution. The flag alone cannot establish identity.
  The default probe records metadata without running guards.
- `node scripts/opencode-codemode-proof.mjs` ran an unmodified install with `sessionGuards: true` and an inert local
  tracker server on OpenCode 2.7.0. The model made one `execute` call, whose program wrote before reading the
  workspace, read it, and wrote again. The outer `execute` ran no route (`skip`, `wrapper`). Each inner call reached
  `execute.before` with `codemode` true, its own name, `info`, and arguments, and ran the agent gate and the tracker
  guard as a direct call does: the first write was refused with exit 2 and never reached the server, the program
  caught the refusal as a thrown error, and the read and the retry ran. The program then called
  `tools.opencode.session.create` and `tools.opencode.worktree_list`, each refused by name as `reserved`, and
  `tools.opencode.models`, which nothing names, refused as `unknown`, all before any route ran (re-read on 2.7.0 on 2027-01-02).
  The server received the read and the retry alone. Two more runs of the same program set `OPENCODE_FLAGS` to
  `codemode_agents`, then `full_codemode`: each time the bridge refused the outer `execute` with status `codemode`
  and the flag's name, no inner call reached a hook, and the server received nothing. `test/fixtures/opencode-codemode-proof.json` records that run and `test/opencode-codemode-proof.test.mjs` holds
  the verifier to it. Until this probe, the bridge refused the outer wrapper as an unidentified tool and every
  identified call in code mode before any route ran, so a session with the guards on could run no Code Mode program.
  `node scripts/opencode-direct-proof.mjs --ambiguous` checked two direct MCP namespaces on 2.6.4:
  `linear_` and `linear__team`. Both calls reached the model as unidentified-tool refusals. Only the
  unambiguous `linear` control reached the inert server. An earlier plugin callback also renamed a call
  to `renamed_save_issue` while its metadata still identified `linear`. The bridge refused that mismatch.
  The name mapper checks the full namespace and tool even for a built-in spelling. It preserves valid
  MCP identities that share a resource tool's spelling and rejects unrelated metadata.
  This does not cover changes made by later callbacks.
- `aidrian check` reads the MCP servers OpenCode's own config files define here, from `mcp.servers` and from `mcp`'s
  own keys beside it, both of which its config schema, `https://opencode.ai/config.json`, takes as a server.
  It reads the file `OPENCODE_CONFIG` names, the global config, and each folder from the project's root up with its
  `.opencode` folder, as the setup probe walks them. A server whose `url` or command arguments reach a
  tracker adapter's endpoint, under a name no adapter lists, such as `linear-work` on `mcp.linear.app`, is named in a
  `tracker.servers:` warning with the write verbs no pattern of the loaded key covers, since a write through it passes
  unchecked ([tracker](../config.md#tracker)). The reader keeps the scheme, host and port of that `url` and of each
  argument of the command that is an HTTP URL, which is the whole of what finds an endpoint and the only part no
  credential hides in: a userinfo, path, query and fragment are dropped, as are the executable, every argument that is
  no HTTP URL, and `headers`, `environment`, `oauth` and `identity`. A local server has no `url`, so its command line
  is its only path to an endpoint, which is why those arguments are read at all. Only the server's name, spelled as
  OpenCode's registry spells it, reaches a warning. A server every file disables or turns off is read from none; one
  any file leaves running is named.
- Two answers of that check are not "no server here". A `{env:NAME}` reference, which this repository tells a team to
  write for a secret in an argument or a URL ([project folder](../project-folder.md)), is never resolved: where it
  stands for the whole value or for the host, the warning says the endpoint a variable reference leaves unresolved, and
  whether that server is the tracker's cannot be told, so its uncovered write verbs are named anyway, and the line asks
  for the reference to be resolved before the name is added to `tracker.servers`, since a server that is no tracker's
  would then have its own calls refused as tracker writes; where it stands for a part past the host, such as a query,
  the endpoint is known and the ordinary warning follows.
  A config file that exists and cannot be read whole gets a `host.config:` line of its own, a subject apart from
  `tracker.servers:`, naming the file and which read failed: it is no regular file, it is over 1 MiB, it could not be
  opened, it is no JSONC document, its `mcp` key holds no object, it defines more than 64 MCP servers, or it names one
  in over 64 characters. A path that cannot exist is no such failure: no entry of that name, a path through something
  that is no folder, such as an `.opencode` file where the walk expects the folder, and a name no filesystem can hold
  are each an absent config. The same read backs `capabilities.setUp`, so a file it could not read also leaves OpenCode
  counted as not set up here, and that line is what keeps its silence from reading as "OpenCode is not set up here".
  At most eight such lines, so one unreadable folder does not fill the screen; a ninth failed read is dropped unsaid.
  A connection outside those files, such as one a later plugin registers, is still invisible to this check.
- `node scripts/opencode-tracker-read-proof.mjs` tests direct calls with session guards on and explicit
  tool names and workspace field. Add `--linear` to set `tracker.provider` to `linear` and leave the
  tool patterns and `url` field to the adapter. Both modes require the first `save_issue` to be refused,
  `get_workspace` to record the expected workspace and only the retry to reach the server as a write.
  The local server returns synthetic data, so the probe establishes the route and not the connection: the real
  connection, its permissions, its writes and the Code Mode path are the bullet below. A failure prints the stage
  that failed in fixed words.
- A real Linear connection was read and written through Code Mode on 2.6.7, from a session of an ordinary install
  whose OpenCode config registers this plugin and one MCP server under the registry name `linear`, which
  `servers.any` of the Linear adapter lists. Every call below was made inside `execute`, so each ran wrapped, and
  each reached the server: that install asked for no session guards, so no blocking hook was registered (that
  release of the bridge also refused every code-mode call on a blocking route, a refusal since removed). **No tracker rule judged any of these calls**, for two
  independent reasons: that same missing `sessionGuards: true`, and a project that configures no tracker at all.
  Enforcement over a real connection therefore stays unverified, and verifying it needs `sessionGuards: true` in
  the install's own OpenCode config, which no probe can supply for itself.
  What the connection answered: 151 tools, named in PascalCase, with no `get_workspace` in any spelling, which is
  why `readTools` names `GetCurrentUser` beside it. `GetCurrentUser` with no selection answered the user's id,
  name, timezone and status and **no workspace at all**, so a bare call clears the workspace rule's read of
  nothing; the same tool selecting `organization` answered its `url`, at `user.organization.url`, the first path of
  `workspaceField`. Both shapes were already the recorded fixtures of `test/tracker-guard.test.mjs`; the live
  answers match them.
  The writes, each confirmed by reading the issue back, in a team the account owns and on issues this probe created
  and then deleted: create an issue; create a second naming the first as its `parent`, read back as `parentIssue`
  on the child and `subIssues` on the parent; a status change by `state: { type: 'started' }`, read back under
  `status` and `statusType`; an estimate, written as points and **read back as a size string**, since a team on a
  size scale maps one to the other; a description replaced to tick an acceptance box, read back ticked, with the
  marker normalized to upper case; a comment, read back under `comments`; a dependency through `issueRelations`,
  read back as `blockedBy` inbound on one issue and `blocks` outbound on the other; a link, read back under
  `attachments`; cancellation by `state: { type: 'canceled' }`, read back as `statusType: "canceled"`; and
  deletion, which answered `deleted: true` and read back as `trashed: true` rather than as an absent issue, since
  Linear's delete trashes. An update naming a well-formed UUID that is no issue of the workspace was refused, in
  words that name both absence and permission as possible causes, and wrote nothing; an update naming the issue and
  no changed field answered the issue and changed nothing.
  Two clauses this connection cannot close. A pull request's link, written through `links`, landed in `attachments`
  with `sourceType: "api"` and left `pullRequests` empty, which the GitHub integration and not a link write fills,
  so a linked pull request's draft state is read with `gh pr view` and never from the tracker. And the connection
  offers **no initiative write tool of any kind** — only the seven that act on initiative *labels* — while a search
  answered no initiative, so initiative relationships were neither written nor read. Linear's own tool list is
  gated on the workspace's plan and settings, so that is a missing capability of the connection, not of the plugin.
- `node scripts/opencode-direct-proof.mjs` sets `codemode: false` on a disposable local MCP server.
  On OpenCode 2.7.0 the model called the tool directly. The shared tracker hook refused a wrong workspace
  and allowed the configured workspace. Only the allowed call reached the server. `--capture` writes the two calls as
  the `tracker` pair. Run with `--child` to
  repeat both calls in a `general` child of `build`. The child received the refusal and the control result.
  A separate session read at each call confirmed that both hook inputs carried the dispatch root as
  `session_id` and the child as `agent_id`. These test bridge runs leave production tool guards off. Run with `--resumed` to repeat both calls after the first child turn finishes,
  or `--nested` to dispatch through an intermediate child. Both runs verified the original root and the
  calling agent on both hook inputs. Only the configured workspace reached the inert server.
- Other limits of a before-call route, from the 2.4.1 source:
  - The before-call hook, when enabled, refuses `automation_create` as `unknown`. That prevents scheduling through
    this tool. An existing job or one scheduled elsewhere can still run a command through `Shell.create`, which
    triggers only the shell hook `create.before`. No Bash rule checks that independently scheduled command.
  - A plugin loaded after this one may change the event's `tool` or `input` once the guards answered, since both are
    mutable on `execute.before`. The residual stays; the install that carries it is named. `aidrian check` prints a
    `host.plugins:` warning listing the plugin entries this host's config files order after this plugin's
    (`laterPlugins` in `lib/hosts/opencode-setup.mjs`), read in the order OpenCode applies those files: its global
    config, the file `OPENCODE_CONFIG` names, each folder from the topmost down to the project's, then the `.opencode`
    folder of each folder of that walk, the nearest last, and within one file the legacy `plugin` key before `plugins`.
    That order was read from the 2.6.7 binary as text, `Config.load` with `ConfigPluginSource.scan`, not from a run.
    It names entries only: reading configuration alone, it never says that one of those plugins registered a callback,
    ran, or changed a call. A plugin of a folder, `<folder>/plugin` or `<folder>/plugins`, is scanned before every entry
    a config file names, so it never loads after this one; a managed config, `OPENCODE_CONFIG_CONTENT`, and an
    integration document are no file that reader reads, and an entry of one of those is invisible to this check.
  - `node scripts/opencode-move-proof.mjs` ran a disposable standalone session on 2.6.4 with a loopback model
    and no tool guard. Inside `execute`, `execute.before` saw `opencode_session_move` (`move` in
    `opencode.session`) with `directory: "../target"` in the old folder. On the next call the same session's
    location, plugin location, bridge base and cwd, and `pwd -P` all named the destination. Replaying a relative
    write against the shared rule allowed it at the start and refused it in the destination main checkout.
    The observer passed both the move and its return through `sessionMove`, which checks the native identity
    and calling session, refuses unresolved or cross-session targets, and records the destination as a literal
    directory change. Replaying those records through `afterChanges` left the unguarded start alone and kept
    both possible folders for the return from main, as for a `cd` outside the repository. This proves translation
    only. With `--enforce`, on 2.7.0, the test bridge ran the outer `execute` as Code Mode's wrapper; the observer
    saw the inner `opencode_session_move` reach `execute.before` with `codemode` true, the bridge refused it with
    status `move`, the program received that refusal as a thrown error, and `pwd -P` in the same session returned
    the starting folder. Replaying the inner callback through the guarded bridge separately verified refusal for
    unresolved and cross-session moves. Even a verified self-move is refused with status
    `move`: translating the directory change supplies no permission verdict. This applies only when the
    before-call hook is registered. Moves through the API remain unverified.
  - A command in a child session's shell gets no session identity from the shell hook, since the shell's
    `create.before` event carries no session id: the hook cannot name the root session or mark the command a
    subagent's, so the command reads the child as its own session ([Session ids](#session-ids)).
  - `read` of a path that does not exist opens the one file of that folder whose name differs only in Unicode
    normalization, no-break spaces, or curly single quotes, so a gate reads the path as written, not the file opened.
    On macOS, `node scripts/opencode-file-compatibility-proof.mjs` verified that OpenCode 2.6.4 and 2.6.6
    read the same file with both Unicode spellings where the filesystem itself recognized both. The probe
    reports fallback as `null` in that case because a successful read cannot distinguish the two mechanisms. A single-word
    edit preserved the decomposed filename and mixed CRLF and LF endings. The probe did not establish
    fallback behavior on a filesystem that distinguishes the spellings or test multiline replacement.
  - `patch` reads as `Edit`. The shared agent gate also checks a `Write` denial when a patch adds a file.
    On OpenCode 2.7.0, `node scripts/opencode-agent-gates-proof.mjs --patch` verified that a disposable
    bridge refused a combined update and addition, then allowed the update alone. The installed bridge
    runs the agent gate only with `sessionGuards`.
  - In a machine's local settings file of mixed line endings, a `replaceAll` is replayed as written, while `edit` matches
    past the line endings.
  - `node scripts/opencode-agent-input-proof.mjs` checked native `subagent` delivery on OpenCode 2.6.4 in two
    isolated standalone projects with a scripted loopback provider. The tool schema offered to the root required
    `agent`, `description` and `prompt`, allowed `model` and `sessionID`, and rejected extra fields by schema.
    All five fields were strings. The control child received the original prompt and inherited `localprobe/probe`.
    A synthetic normalized `updatedInput` through the bridge's `execute.before` transformer changed both the prompt and the model (`localprobe/alternate`)
    in the child's first provider request. A fixed file read tied the `general` child to its `build` parent.
    After the child finished, the root sent a follow-up with the `sessionID` from the completion notice.
    A second file read confirmed the same child and parent. The control used `localprobe/probe` on both turns.
    With rewriting enabled, the follow-up reached that child with the new prompt and `localprobe/second`,
    switching away from `localprobe/alternate`. The schema declares neither `effort` nor `run_in_background`; either field
    in a replacement refuses the call, even when set to `false`.
  - `node scripts/opencode-agent-defaults-proof.mjs` ran the real `hook-agent-pre.mjs` through a test-only
    bridge route on OpenCode 2.6.4. Each standalone project copied the generated `aidrian-explorer` into
    `.opencode/agents/` and used a scripted loopback provider. The `build` parent ran on `localprobe/probe`.
    The child's first tool-capable request carried the generated instructions and the project default
    `localprobe/alternate` when the dispatch omitted a model. An explicit `localprobe/second` reached the
    provider unchanged in the control. Model-free follow-ups retained each initial model. An explicit
    `localprobe/second` on a follow-up replaced the configured default. Separate file reads confirmed the
    same explorer and parent across both turns. The real hook ran twice in each scenario and the child
    received its generated instructions on both turns. On 2.6.6 `node scripts/opencode-variant-proof.mjs`
    verified parent variant inheritance, configured agent selection, explicit dispatch and resume overrides
    and retention on resume through synthetic provider request fields. Paid providers remain unverified.
- On macOS, `node scripts/opencode-implementation-proof.mjs` exercised two exported agents on
  OpenCode 2.6.6 in a disposable linked worktree. The developer reproduced a failure and fixed
  it. A separate reviewer inspected the uncommitted change and ran the suite. The original
  developer resumed and made the only commit. The main checkout stayed unchanged. A loopback
  provider scripted the decisions. The plugin installs from a local Git snapshot of `HEAD`.
  The default run ends at the commit. In it the parent loads no skill, and each child loads
  `knowledge` only. Only the four options, `--plan`, `--issue`, `--delivery` and `--concurrent`,
  have the parent load `knowledge`, `orchestration`, `issue-implement`, its hard rules and
  shared phase files.
  With `--plan`, the parent also loads `plan-implement` and reads a synthetic ready plan
  under `aidrian state`. The installed `aidrian plan set` marks the slice `in_progress`
  before implementation and `complete` after approval, before the owner commits. The proof
  checks both readbacks and the final file. The recorder sees no tracker calls.
  With `--issue`, the parent reads a simulated issue and the developer pushes to a local
  bare repository. The parent verifies the remote head, loads `pr-write`, then creates
  and reads back a simulated draft. `--issue`, `--delivery` and `--concurrent` all require the exact draft
  body, including the observed OpenCode release and `localprobe/probe` in the final footer.
  Autonomous implementation, hosted publication and
  real tracker updates remain unverified.
  On OpenCode 2.7.0, `--delivery` continues from that same draft readback. The installed `aidrian pr review 7`
  returns `fix_required` after a fresh reviewer reports numeric strings concatenating.
  The original developer resumes, reproduces the failure with a regression test, fixes it,
  runs both tests and pushes once more to the file-only origin. A different reviewer reads
  the entire corrected diff, including the regression test. Each simulated draft view
  resolves the current head from origin and returns only supported fields requested,
  leaving the creation record intact. After a second-round `received` receipt for the exact
  head read from origin, the parent checks feedback status and reads the saved patch with
  `cat`. The scripted provider compares the parent’s shell result with the Git diff from
  the base to that head before supplying one choice for the parent to record locally.
  The installed command reports it unanswered on that head.
  The parent names the head and outstanding decision and leaves the draft blocked.
  It then reads the checks of that same head six times with the installed `aidrian pr checks 7`, against a
  fixture `gh` reporting one required check and one the project's `conditionalChecks` lets skip: `pending`
  while the required check runs (exit 2); `failing` once that check reports `FAILURE` (exit 1), twice,
  before and after the independent work below; a refusal for `--head` at the head the first round rejected
  (`the head moved while the checks were read`, exit 3); a refusal when the head read itself fails
  (`the head could not be read`, exit 3, worded apart from the first so a caller retries only the moving
  branch); and `ready` once the required check succeeds (exit 0). Each line names `#7` and the 40-character
  head.
  The failing line names the check that failed, `failing: suite=FAILURE`, so a reader can tell which check
  failed and on which head rather than only that the verdict is not ready, and `--json` names the same check
  under `failing` and the same head. The parent carries both into a brief and dispatches a sixth session, which
  is none of the five the assignment used: in the worktree it re-runs the committed suite, which passes, and
  makes no forge call and no commit, so the head read before and after that work is the same commit the
  failing verdict named. The failure is still `failing: suite=FAILURE` on that head when the parent reads it
  again. That is one session continuing work the failure has no hold over, read from one process tree.
  On OpenCode 2.7.0, `--concurrent` runs the same sequence to that first failing read and replaces the
  sixth session with a second root: a separate `opencode run` on the same home, in a second linked worktree
  on its own branch, which runs the committed suite, commits one unrelated file and pushes only its own
  branch. The scripted provider holds root A's next request from the failing read on, so root A still holds
  the failed check and the owed feedback; every request of root B, one offering no tools included, arrives
  inside that hold, and root A is released only after root B idles. OpenCode's own session export, read
  during the hold, gives root B no `parentID` and names root A as the parent of root A's child. Pull request 7's head reads the same on both sides of
  root B, and root A then reads the same owed feedback through the same gh calls and the same failed
  check on the same head before the ready read and handoff below; its final report also names root B's
  commit. That shows two roots in their own processes overlapping, in one home, with the overlap enforced at the
  provider, not two unscripted assignments. `--delivery` and `--concurrent` were both last read on OpenCode 2.7.0,
  where both passed ([the reading](#live-probe-readings)).
  Each checks read first asks gh, in one call, for the head, the draft state and whether the pull request ended.
  A read that refuses the head stops there; the others then read the rows, and only the ready read reads the head a second time.
  The final report names that one commit three times: the round-two review receipt, the recorded
  feedback item and the check verdict all answered for it, and it is the commit origin's `fixture` ref holds.
  Nothing merges, and nothing clears the one input this host cannot supply: the recorded product choice stays
  `owed`, and `status` prints the `--by human` answer command the report hands to the Human beside the commit.
  No product-manager judgment, readiness or merge is demonstrated.
- `node scripts/opencode-agent-registration-proof.mjs` registered the generated explorer via
  `ctx.agent.transform` in a disposable plugin on 2.6.4. The child received the generated instructions
  and read a local file. Appending restrictions to the default permissions denied shell, delegation and
  editing in permission checks. `node scripts/opencode-registration-matrix.mjs` checked all 31 generated
  agents, including exact permission order. Both probes explicitly exclude the fixture's project agent
  from registration. Without that exclusion, neither `editor.get` nor `ctx.agent.list` during setup
  prevented generated denials from surviving on a project agent with partial permission overrides.
  `node scripts/opencode-agent-precedence-proof.mjs` checked later discovery at prompt time on 2.6.6 and 2.6.7.
  It found partial JSON and Markdown overrides but omitted disabled IDs. Registering missing IDs then
  advertised a disabled agent. The installed plugin leaves registration off, and
  `test/opencode-registration-runtime.test.mjs` holds it off: no shipped module may name `registerAgents`
  but its own declaration, so wiring it into the bridge or the server entry fails there.

  **Permission order.** On 2.6.6 `node scripts/opencode-permission-order-proof.mjs` found no
  global or project markers in a fresh `agent.transform` target. A second transform saw the first
  append. At child read time `ctx.agent.list` showed both appends, then global rules, project rules
  and the same-ID project agent's rules, in that order. The project description won. Its exact
  `restricted.txt` deny overrode the transform's allow: the child read `sibling.txt` but received
  `Permission denied: read` for `restricted.txt`. In a second disposable home the child read both
  files. The proof compares the full ordered permissions on both reads: only the same-ID agent's
  exact deny may be absent from this control. This checks project-relative filenames, not glob
  equivalence. Transform input alone cannot establish effective permissions. The opt-in proof uses
  a disposable home and loopback model; it does not change project export or install agents.

  `node scripts/opencode-agent-opt-in-proof.mjs` verified that project JSON disables apply to global
  JSON definitions. Partial overrides inherit omitted fields and restrictions. Global Markdown could
  recreate an agent disabled in the same global layer. Check project disables before installing global Markdown roles.

  On 2.6.6 and 2.6.7 `node scripts/opencode-jsonc-visibility-proof.mjs` checked project `opencode.jsonc` over
  global JSON and Markdown without registration or reload. For both sources, changing only the description
  preserved subagent mode and instructions. Disabled roles appeared in neither the prompt-time
  `ctx.agent.list` result nor the observed `subagent` catalog. [Hidden roles](https://opencode.ai/docs/agents#hidden)
  remained in the list with `hidden: true` but not in the catalog. Like the opt-in probe, this checks
  the offer without independently establishing whether it came on the first primary request.
  Visibility alone grants no permission.

  On 2.6.6 the Git installation probe compared the registration helper, metadata and every prompt byte
  with the source package and saw no aidrian agent advertised. All four installation scenarios passed.
  The probe takes the expected hook version from the tested OpenCode 2.x CLI.
- The production bridge leaves `hook-agent-pre.mjs` disabled and start lines give no model defaults.
  A test-only route runs the shared hook through the bridge for fresh and resumed `subagent` calls. It reads
  [`models.opencode.agents`](../config.md#models) only for names in the generated OpenCode catalog.
  An explicit model or a `sessionID` leaves the call alone. The adapter accepts one `provider/model` pair:
  ASCII letters or digits first, then letters, digits, underscores or hyphens; the model also allows single dots.
  The limits are 64 and 128 characters respectively. This checks syntax only; provider availability and model
  access are unknown. No effort, variant or background flag is supplied.
- A shell call whose `workdir` names no folder here, such as one on another machine, records nothing, since its folder
  is not known here; so does one whose session's folder is gone or could not be read, unless an absolute or `~`
  `workdir` names its folder.
- With `tracker.enabled`, `aidrian check` warns because the default plugin configuration leaves tracker
  writes unchecked. The optional guard checks identified direct tools only.
- The command guards do not read a package runner's command-string option, such as `npx -c` or `npm exec -c`, nor the
  forms `bun x` and `pnpx`.
- Claude Code's confined sandbox hides Codex's `auth.json` only, not its `config.toml` or `history.jsonl`, and does not
  hide a config file `OPENCODE_CONFIG` names.
- Codex's own sandbox takes no list of credential stores, so a confined Codex session reads OpenCode's folders and
  Codex's own `auth.json` ([Codex residuals](codex.md#project-start)).
- OpenCode reads the `.opencode` folder and `opencode.json` of every folder above a session's start folder, so a
  session started in a worktree below a main checkout loads that checkout's, and one started below the home folder
  reads the home folder's `.opencode` whatever `HOME` says: on 2.4.0 a command started inside an isolated home below
  the real one listed the real `~/.opencode` among its config sources. Of the folders above a start folder, the rules
  above hold every host's files in each folder between a session's place and a checkout nested in it, and at any depth
  of the temporary folders, `TMPDIR` and `/tmp`; a folder above the session's own checkout lies outside its places,
  where the write guard refuses every write, and the home folder's dot entries are refused whole. What stays open is
  listed in [the residuals above](#rules-for-the-other-hosts-sessions): depth inside a worktree that is not a confined
  clone, a session a pending mark holds, and the writes the guard does not see.
- By the 2.4.0 source, the background service's API runs sessions and shell commands as the user, and only the
  password in OpenCode's `service.json`, in its state folder, guards it.
  So any process that can read that folder and reach the loopback address can drive OpenCode as the user.
  Claude Code's confined sandbox denies that read; Codex's sandbox does not ([Codex residuals](codex.md#project-start)).
  A Claude Code or Codex session no Human attends, confined or not, such as a background handoff session, may not run
  a shell command that names one of OpenCode's credential stores, by its path, `~`, `$HOME`, `$XDG_STATE_HOME`, or any
  variable the hook's environment gives, with `/./` and `//` normalized, or the service's port after a host, as
  `127.0.0.1:49374`, `localhost:49374`, `[::1]:49374`, or `/dev/tcp/<host>/49374` and `/dev/udp/<host>/49374`, with or
  without leading zeros (the adapter's `localService`, [Agent gates](../hooks.md#agent-gates)). The whole command's
  text counts: a heredoc body, a commit message, `echo` and `printf` arguments, and a `jq` filter, so a session
  writing data that names a store uses a file tool, a quoted heredoc to `cat` or `tee`, or returns the JSON as its
  final message, which the refusal names. That heredoc is the one exemption, under the conditions
  [Agent gates](../hooks.md#agent-gates) lists: one lexed segment, the literal `cat` or `tee`, quoted delimiters,
  bodies on standard input, and plain file targets outside `/dev` and `/proc`, none with a leading `~`, `=`, or `!`
  (zsh's `>!` and `>>!` force-write operators). A file written through the exemption,
  or by a file tool, can be run by a later call; the text guard cannot see that.
  The exemption trusts that the literal cat or tee is the copy utility. A replacement the session installed earlier,
  through a shell startup file, a function, an alias or an executable on PATH, receives the body unread; installing
  one is code a later call runs, which the text guard already cannot see.
  A process the session started in an earlier call that reads the target, a FIFO or a regular file it follows, or a
  link the target resolves through, receives the body as written; the guard checks the spelling of the target, not
  what reads it later.
  Only Claude Code's sandbox denies the store read.
  What stays open: a path or port the command builds at run time or reads
  from a file, a relative path from a folder above the store, a glob, a host and port given to a program as separate
  values, as `nc localhost 49374` or a Python `('127.0.0.1', 49374)` tuple, a host or port `service set` moved, a read
  of a store by the file tools, as Read, Grep, or Glob, in a session no sandbox confines, and a program that reads the
  store or reaches the port by itself, with the reach of a program's own write. A store path holding a space, as
  under a home or XDG folder whose name has one, may not be normalized in full, since quoting is dropped before
  paths are split at spaces.
- The live probes cover root session names and [root Bash](#live-bash-probe) and [direct, resumed and nested child Bash and GitHub](#child-guard-probes) refusals and controls before execution.
  The [Git install probe](#verify-the-installed-scripts) confirmed execution from the installed package,
  the successful shell payload after execution and `PATH` delivery for a local standalone shell.
  Still unchecked: a `semver:` range against a release that holds the package, what `plugin update` does against the
  background service itself, where that service sends a plugin's console output, whether it loads a project's
  `.env`, and whether it answers a request with no credential.
