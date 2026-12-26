# Adding a host, a tracker, or a forge

The adapter covers the differences behind the hook contract: how a host names its tools, what its payload holds, and who it says is calling.
It does not get the plugin into a host: how a host's hooks are delivered, installed, and put on its PATH is separate work, which depends on the host.
So a host that reads `hooks.json` as it is, as Claude Code and Codex do, is close to one adapter file.
A host that does not needs that delivery built first: OpenCode's bridge is the one built so far, running the hooks that
cannot block a call, with no live call recorded ([OpenCode](opencode.md)).

Shared code calls `lib/hosts/index.mjs`, `lib/trackers/index.mjs`, and `lib/forges/index.mjs`, and never reads a host's variables or names a host's own tools.
`test/adapters.test.mjs` iterates the host and tracker registries, so an adapter added to one is checked by that alone,
and `test/host-coupling.test.mjs` fails when shared code reads a host variable or branches on a host's tool or name.
For forges, `test/forge-github.test.mjs` holds the facade's method names and the gh command behind each,
and `test/forge-coupling.test.mjs` fails when shared code reaches a forge other than through `lib/forges/index.mjs`.

## Adding a host

### Delivery comes first

The adapter's required `delivery` field names which of these three the host is:

| `delivery` | The host | What it takes |
| --- | --- | --- |
| `hooks-json` | Reads `hooks/hooks.json` as it is, as Claude Code and Codex do | Its raw names fire each matcher, or it adds them to the matchers; the conformance suite holds that |
| `installer` | Runs command hooks from a config of its own, as Kimi Code is reported to | An installer that writes that config from `hooks.json`, as `codex/install-agents.mjs` writes roles |
| `bridge` | Runs hooks in process, as OpenCode does | A bridge plugin that maps each call it has a route for, runs the matching `scripts/hook-*.mjs`, and, for a blocking route, turns exit 2 into a throw |

OpenCode 2.0 and later ships as a `bridge` host with nonblocking hooks and a root Stop hook that can request another
model turn. Its tool guards are off until a project sets the plugin option `sessionGuards: true`
([OpenCode](opencode.md#optional-session-guards)), so a `bridge` host declares that default in `capabilities.unguarded`.
A declaration the host's guide answers for is held to that guide: `test/opencode-capability-guide.test.mjs` reads the
anchor `capabilities.unguarded.doc` names, the Guards row's link to the section that documents the option, and each
guide line that cites a declaration as `<name>: <value>`, so a renamed heading or a stale cited value fails rather than
waits for a reread. It compares identifiers, anchors, and values, never a sentence; the test says what it cannot see.
Kimi Code stays an example of the `installer` shape, as a review of this page reported
it: it was not run here, is not supported, and its case has no code yet. Check it against the host before relying on it.

### Files

| File | What it holds |
| --- | --- |
| `plugins/aidrian/lib/hosts/<id>.mjs` | The adapter, with the fields below |
| `plugins/aidrian/lib/hosts/index.mjs` | The adapter in `HOSTS`. `detectHost` runs in two passes: first every adapter's `payloadMark`, in `HOSTS` order, so a hook's payload names its host whatever variables the process inherited; then each `detect` in `HOSTS` order. So the host a shell can start inside another comes first, and a host whose only environment mark another host's process can inherit, as OpenCode's `OPENCODE_SESSION_ID`, comes last |
| `plugins/aidrian/<id>/routes.mjs` | For a `bridge` host: `EVENTS` maps standard events to host callbacks or stream events such as `session.deleted`. For a blocking event, `admits` also requires the exact script in `GUARDS`. Tool matchers run only on admitted routes. |
| `plugins/aidrian/<id>/routes.generated.json` | For a `bridge` host: the generated route list, every `hooks.json` hook in its order as `{ event, matcher, script, args, timeoutMs }`, which `npm run build` writes and `--check` fails when stale. Never edit it; change `hooks.json` |
| `plugins/aidrian/lib/hosts/<id>-names.mjs` | For a `bridge` host: the leaf that maps the host's tool names to the standard ones, importing nothing, read by both the adapter and the bridge, so both pick by the same name. `standardToolName` gives a call's standard name; `infoRead` the part of a tool's `info` it reads, which the bridge also sends in the payload's mark; `mcpToolName` the host's own name for a standard MCP tool name. `STANDARD_NAMES` is every built-in name it returns, beside the `mcp__<server>__<tool>` names; the conformance suite reads the routes a bridge host runs from it |
| `plugins/aidrian/<id>/route-select.mjs` | For a `bridge` host: the route list half of the bridge, importing `node:` built-ins alone. `readRoutes` reads the generated list and leaves out an entry the bridge cannot spawn as it is; `selectRoutes(routes, events, hook, name)` gives the routes of a host hook whose matcher fires on a standard name, in order |
| `plugins/aidrian/<id>/call.mjs` | For a `bridge` host: what a call sends, importing `node:` built-ins alone, as `test/opencode-bridge.test.mjs` holds: the folder the script is spawned in, the session's; the payload's `cwd`, the folder the call runs in; the root session as `session_id` and the calling one as `agent_id`; the cap on the session reads of one call; and the text of a session's last assistant message, read under that cap at idle. `callOf` gives that for a tool call, `sessionCall` the root, the calling session, and their folders for a start, stop, prompt, or compaction, and `endCall` a root session's id and last folder for its end, from what the bridge kept, with no read |
| `plugins/aidrian/<id>/bridge.mjs` | For a `bridge` host: the runner. It reads the generated list through `route-select.mjs`, registers one callback for each host hook of `EVENTS`, reads each event entry of `EVENTS` from the host's event stream, and on each call runs, in parallel, every route `selectRoutes` gives for the leaf's name, each under its own timeout through `output.mjs`. It does not change for a hook that runs after a call, and the bash-post fixture's `output_path` says where a call's output lies in `tool_response`. It keeps the host's per-session state a payload needs, such as `stop_hook_active` |
| `plugins/aidrian/<id>/output.mjs` | For a `bridge` host: the output transformer, importing `node:` built-ins and `lib/hook-result.mjs` alone. It runs each script, pinned to Node with the standard payload on stdin, and reads its answer, a bounded part of its stdout and stderr, through `readHookResult`, merges the answers of a call's or a start's routes with `combineHookResults`, and applies the verdict to the host's event: `appendContext` puts a context at the end of a completed call's result, every callback but a blocking route's resolves whatever fails inside it, and a blocking route, once one runs, refuses by a rejection and rewrites the input. It holds the byte bound of a script's output |
| `plugins/aidrian/<id>/session-hooks.mjs` | For a `bridge` host: the session hooks. `started` runs each session's start once, before the first callback's routes, and keeps its lines; the rest put the plugin's text where it reaches the model, as a system part of a request, its own part of a prompt, or a system part of the compaction request. It imports `node:` built-ins and its own folder alone |
| `plugins/aidrian/<id>/environment.mjs` | For a `bridge` host: the Node program the scripts run under, the trace writer, and the plugin's `bin/` first on a shell's PATH |
| `plugins/aidrian/hooks/hooks.json` | The host's raw names, where they miss a matcher. Matchers run on the raw name, before any mapping reaches a hook |
| `test/fixtures/hosts/<id>/tracker.json` | Recorded payloads, with `live` and `provenance` saying where they came from |
| `plugins/aidrian/providers/<id>.json` and a `GENERATORS` entry in `scripts/build.mjs` | The agents: [Adding a provider](../agent-sources.md#adding-a-provider) |
| A plugin manifest and marketplace file, and their entry in `scripts/version.mjs` | How the host installs the plugin, and the version it reads |
| An installer, when the host needs one | Whatever the plugin's install format leaves out, such as agents or hooks |
| The way `aidrian` gets on its PATH | The host's own, or the step its docs give, as [Running aidrian](codex.md#running-aidrian) does |
| `test/hosts.test.mjs` | A check against the real command, as each host has, with no model run |
| `lib/agent-models.mjs` | How `models.<key>` reaches a dispatched agent on this host: a call it rewrites and the start line that names the values, or a role it installs |
| `plugins/aidrian/lib/trackers/<tracker>.mjs` | An entry in each tracker's `servers` for this host, read from a live connection. The conformance suite fails without one |
| `docs/providers/<id>.md` and its index entry | How it installs, and what was verified on it |

A bridge host's blocking route takes four things of the host: a callback that runs before the call and that the host
awaits, so a script can finish first; a way for that callback to refuse the call with a message the model reads, as
OpenCode fails a call whose `execute.before` callback rejects; an input the callback can replace, for `updatedInput`;
and who made the call, which its payload names as the session and the agent a record belongs to. A call whose guard
script does not start fails closed whoever made it, a root session's own as much as a subagent's. Its kill time is no
sooner than 1 s past the longest guard budget a script gives itself, so the script's own refusal comes first.

### Before a bridge host routes a blocking event

A blocking event, one `canBlock` (`lib/hook-result.mjs`) says a hook can block on, joins a bridge host's `EVENTS`
only once each of these holds for every script that event routes. On OpenCode, register one
`{ event, script, fixture }` in `GUARDS` per script. If multiple matchers route the script, list the remaining
fixture names in `additionalFixtures`. The build requires one distinct pair per matcher. The two files in
`test/fixtures/hosts/opencode/`, `<fixture>-refusal.json` and `<fixture>-control.json`, must record that
script and event, with `live: true`, provenance, the matching `verdict` and the input in `pre`. A test must also
replay the verdicts: the build can check the labels and inputs alone.

- Live evidence: a recorded session on the host where that hook refused a call, and a control call it let run.
  It is earned for each script, never by editing the list of events `canBlock` reads.
- A call whose session the bridge cannot read is sent as a subagent's, with `agent_id` and no `agent_type`, so the
  agent gates hold it as the strictest subagent ([Agents](../config.md#agents)), never as the main session.
- A tool whose name the leaf cannot read runs no route, so it counts as unguarded: the adapter names it, in
  `unguardedRoutes` or `unguarded`, and `aidrian check` warns of it where the host is set up. Before such a route runs,
  a refusal also covers every call whose name the leaf cannot read. The [OpenCode limits](opencode.md#limits) that say
  "owed before" list what else that host owes.
- A change of a session's working folder, such as a tool that moves the session, reaches the
  [main-checkout guard](../hooks.md#main-checkout) as a directory change, as a `cd` does.
- A session's end never removes a root session's records while its children can still call tools.

### The adapter's fields

| Field | What it says |
| --- | --- |
| `id`, `name`, `ai` | Its id in the registries, what attribution records, and what the names line calls the AI |
| `capabilities.mergeGuard` | Set to `true` only when both shell and GitHub merge calls reach the shared merge guard before execution. Without it the auto-merge gate refuses a detected session. |
| `capabilities.promptReply` | Set to `true` to supply the preceding completed root reply as `last_assistant_message` for the names reminder when no transcript is available. |
| `attribution(input, transcript)`, `attributionHint` | Optional host identity fields (`provider`, `model`, `version`) from trusted metadata, and placeholders for a host that supplies the current model at each step |
| `delivery` | Which delivery case above it is |
| `detect({ env, input })` | Whether this process runs under it. It is false on an empty environment and a plain payload. Detection asks it after every adapter's `payloadMark`, in `HOSTS` order |
| `payloadMark(input)` | Optional: whether a hook payload carries this host's own mark, a top-level key only the host process writes, such as Codex's `turn_id` or the `opencode` object the OpenCode bridge sends. `detectHost` asks every adapter's first, before any environment is read |
| `identityVars`, `detectVars` | The variables a reviewer and a test run without, and those a test run also drops |
| `sessionId(env)`, `agentName(env)`, `effort(env)`, `runEnv(env)` | What its environment says, null where it says nothing |
| `subagentEffort({ input, checkouts, models, env })` | The effort a subagent starts at, from its SubagentStart payload `input`, the environment `env`, the project's config.json `models`, or its definition in `checkouts` (its own checkout, then the main one for a linked worktree alone), one of the host's efforts, or null; the start hook's `Agent-Effort:` hint only, never what the commit check reads |
| `pluginAgentPrefix`, `agentAliases(type)` | How it names this plugin's agents, and the short names a type answers to |
| `toolName(name)` | A tool's name in the standard `mcp__<server>__<tool>`. A standard name stays as it is |
| `rawToolName(standard)` | What a standard tool reaches a hook's matcher as, before any mapping |
| `nativeToolName(standard)` | What its model calls that tool, for a refusal to name |
| `serverSpelling(server)` | How it spells a server's name, such as a hyphen as an underscore |
| `githubTools` | Optional: a GitHub connector's merge, comment, and ready tools by standard name, each with `as`, the GitHub MCP server's tool it stands for, `repo`, its `owner/name` input, `fields`, and `fixed`, the inputs the tool implies without taking them, such as `draft: false`. `hooks.json` lists each by its raw name |
| `toolResponse(response)` | The objects a tool's response holds, the most direct first |
| `shellOutput(response)` | Optional: a shell call's response as `{ output, interrupted }`: `output` the text the command printed, or null when the response holds none it can read, and `interrupted` whether the host stopped the call. The [session ledger](../hooks.md#session-ledger) reads a created pull request's link from `output` alone, so no shared code reads a payload field. A host without it records no created pull request, and a process no adapter claims reads it through every adapter's, the first output one reads, interrupted when any says so |
| `hookInput(input)` | The hook payload in the standard field names, with `raw_tool_name` holding what it sent when that differs. A standard payload stays as it is. A call of a tool the host runs under another tool's permission rules may carry `permission_tool_name`, that tool's standard name, which a bare deny of it then covers (`deniedNames` in `lib/hosts/index.mjs`). A shell call that asks the host to run it outside its sandbox carries `sandbox_escape: true` (Claude Code's `dangerouslyDisableSandbox`), which the agent gate hook refuses to a session no Human attends |
| `humanAnswer(entry)` | Optional: whether an AskUserQuestion result entry of its session transcript carries its positive marks of an answer the Human gave in its terminal, never one a subagent, an app, or a hook gave. Shared code asks it through `humanAnswer` in `lib/hosts/index.mjs`, which is true when an adapter says so; a host without it never gives such an answer, so the [round limit delegation rule](../hooks.md#bash-rules) hands the command to the Human's own shell there. `test/host-coupling.test.mjs` fails on shared code that reads those marks itself |
| `humanPrompt(entry)`, `ownTranscript(file, { session })`, `transcriptFolders(home)`, `entryTime(entry)` | Optional, all or none, but `entryTime`: `transcriptFolders` names the folders under the account's home folder where the host keeps transcripts, which the write guard refuses to every unattended session; `ownTranscript` gives the real path of `file` when it is the transcript of `session` the host keeps where an unattended session cannot write, else null, and `humanPrompt` whether a transcript entry is a prompt the Human typed into the session after its start, never a peer session's message, a scheduled prompt, a hook's text, or the start prompt. Shared code asks them through `humanPrompts` in `lib/hosts/index.mjs`, of the host the call runs under only; on such an entry the agent gate hook records the session attended ([The background route](../handoff.md#the-background-route)). `entryTime` says when an entry was written, in epoch milliseconds, else NaN; the Stop hook reads it to tell a Human prompt after a request to end ([Replacing the terminal](../handoff.md#replacing-the-terminal)), and so does the last hop's helper right before its stop ([Ending the last hop](../handoff.md#ending-the-last-hop)), and without it every Human prompt counts as later than the request, which then ends nothing. A host without them keeps the mark for the session's life |
| `sessionScratch` | Optional: `{ under(home), folders({ session, home }), variable }`, where the host gives a session a scratch folder of its own. `under` is the folder all of them lie in, under the account's home folder `home`, and `folders` those of the session `session`, a hook payload's id, alone, whether or not they are there yet. They come from a record only the host writes and no unattended session can, never from an environment value, a moved config folder, or a file the session could make, and are none when that record does not name the session. The write guard of a session no Human attends passes them as it passes the temporary folder ([Agent gates](../hooks.md#agent-gates)), drops one reached through a link, and calls `folders` before the tool call runs, only for a write into `under`, so it stays cheap however many sessions the host keeps. `variable` is optional, `{ name, folder({ session, home }) }`, for a host whose shell holds the session's own folder in a variable: its `name`, and the folder the session's id alone tells, or null when it tells none, never the environment's value. The guard writes that folder out in a command before it reads it, and the folder grants nothing by itself: only `folders` does. Declare it only after a live check shows the folder and its tie to the session; a host without it gives none |
| `trustedTranscript({ session, cwd, env, home })` | Optional, with `ownTranscript`: the real path of the session's own transcript as `ownTranscript` vouches for it, found from a command's own environment, or null. `aidrian handoff end` notes no request when it is null, since the Stop hook could never confirm the end ([Ending the last hop](../handoff.md#ending-the-last-hop)); without it, the command ends no session |
| `shellRuns(entries)` | Optional, with `ownTranscript`: the shell commands the main session ran, from entries of its own transcript, as `[{ command, ok, output, at }]`, never a subagent's. The Stop hook ends the last hop of a chain only when it shows the main session ran `aidrian handoff end` ([Ending the last hop](../handoff.md#ending-the-last-hop)); without it, no request of that command ends a session |
| `opaqueShellTools` | Optional: its tools that run `tool_input.command` in a shell the shared lexer cannot read, such as PowerShell. They keep their own name, so no `Bash(<prefix>)` pattern admits them, and the guards read the command as opaque text, failing closed for a subagent (`opaqueShellCommand` in `lib/hosts/index.mjs`). Every `Bash` and `Bash(<prefix>)` deny covers them (`deniedNames`) |
| `sessionStart` | Optional: `{ programs, starts(args) }`, the host's own command that starts or resumes a session. `programs` are the command's names; `starts` takes the lexer's argument tokens after the name, each `{ text, dynamic }`, and says whether that command line starts or resumes one, failing closed on a word it does not know. A new host lists a word as no start only once the help of the word and of each of its subcommands was read, since a subcommand may start one. The agent gates hook refuses such a command to a subagent and to a session the background handoff route started, for every host's command whatever host runs the session (`hostSessionStartDenial` in `lib/handoff-guard.mjs`) |
| `fileEditTools`, `fileEdit(tool, input)` | Its file edit tools, and each call in a shape `fileEditOf` in `lib/hosts/index.mjs` lists. A host whose `hookInput` gives a file edit tool a standard name keeps the name it sent in `raw_tool_name`, which picks the reader only for a payload that carries the host's `payloadMark`, with a name this list holds that `toolName` maps to the call's `tool_name` |
| `filePath(path)` | Optional: a path its file tools name, as the host resolves it, such as Claude Code's expansion of a leading `~`: `fileEditOf` and `fileReadOf` in `lib/hosts/index.mjs` give every guard each path through it |
| `fileReadTools`, `fileRead(tool, input)` | Optional: its file tools that read outside its sandbox, and the paths each call names, a null one for the call's folder (`fileReadOf` in `lib/hosts/index.mjs`), which the agent gate hook holds to the sandbox proof's hidden stores; a host whose reads run in its shell lists none. A host whose `hookInput` gives a file read tool a standard name keeps the name it sent in `raw_tool_name`, which picks the reader only for a payload that carries the host's `payloadMark`, with a name this list holds that `toolName` maps to the call's `tool_name` |
| `projectFolders` | Where a project keeps its skills and agents for it, if the plugin's lint can read them |
| `protectedPaths` | The host files of a checkout, from its root, that a later session there loads, such as its settings, skills, agents, hooks, and MCP servers. A name ending `.json` or `.jsonc` is a file (`protectedFile` in `lib/hosts/index.mjs`), any other a folder. The agent gate hook refuses their writes, in the session's own worktree, each checkout nested in it, each folder strictly between the two, and its attempt's clone, to a session no Human attends, a Claude Code or Codex session alike (`protectedPaths()` in `lib/hosts/index.mjs` is their union). `[]` declares none |
| `nestedProtected` | Optional: `nestedProtected(segments)`, whether the path whose parts from a confined attempt clone's root are `segments` is a host file it loads from any depth, such as a nested `.claude` folder's skills or settings, or any `SKILL.md`. The agent gate hook refuses those writes, at any depth of the attempt's clone and of the temporary folders, `TMPDIR` and `/tmp`, to a session no Human attends (`nestedProtected()` in `lib/hosts/index.mjs` asks every host), since a host that reads the folders above its start folder loads them into every session started below. None declared, none refused |
| `nestedGlobs` | Optional: the same files as globs from a clone's root, in the `**` form git and a sandbox both read, such as `**/.opencode/**`. A confined start's sandbox denies their writes, the write guard lists the git index's links among them, and a start whose clone tracks a link there is refused (`nestedGlobs()` and `nestedPathspecs()` in `lib/hosts/index.mjs`). Claude Code keeps its own globs in its sandbox code and declares none |
| `packages` | Optional: `{ package: program }`, the npm packages that install its program, so a package runner's call of one, such as `npx @anthropic-ai/claude-code`, reads as that program to the config-command and session-start guards (`lib/package-runner.mjs`) |
| `credentialStores({ env, home })` | Optional: the absolute files and folders where it keeps its logins and its service's state, which Claude Code's confined sandbox denies reading and its sandbox proof tries (`credentialStores()` in `lib/hosts/index.mjs`, their union). Codex's sandbox takes no such list, so a confined Codex session reads them ([Codex](codex.md#project-start), its residuals) |
| `localService` | Optional: `{ ports }`, the fixed ports of a local service it runs that starts a session no guard holds, whose password its `credentialStores` keep. The agent gates hook refuses a session no Human attends a shell command that names one of those ports after a host or one of its credential stores (`localServices()` in `lib/hosts/index.mjs`, `hostServiceDenial` in `lib/handoff-guard.mjs`). None declared, none refused |
| `instructionFiles` | Optional: `{ files, folders, userFolder(env), globalNames }`, the instruction files and folders it loads from the folder a session starts in and from each folder above it, by their paths from that folder, its own user folder, which it reads for every session, and `globalNames`, the files in that folder it loads as the user's own instructions (Claude Code: `CLAUDE.md`; Codex: `AGENTS.md`, `AGENTS.override.md`). A project run refuses a start under such a file in a folder above its attempt's clone, skipping only a host's user folder itself and a file directly in it named one of that host's `globalNames`, each by its path or its real path, and a link only when its target bears such a name too, such as `.claude` and `.claude/CLAUDE.md` in the home folder; `.claude/CLAUDE.local.md`, `.codex/CLAUDE.md`, and any file deeper are checked, and `aidrian project preflight` names one above the runs folder (`ancestorProblem` in `lib/project-trust.mjs`) |
| `configCommands` | Optional: `{ programs, subcommands, valueOptions }`, the host's own command, the subcommands of it that write the host's user or project config, each a list of words, such as `['mcp', 'add']`, or a word alone, whole, when its subcommands' help was not read, and its global options that take the next word, which are skipped before the subcommand, as in `codex --profile p login`; a package runner, such as `npx`, is read through. The agent gates hook refuses them to a session no Human attends and its subagents (`unattendedWriteDenial` in `lib/unattended-write.mjs`, through `configCommands()` in `lib/hosts/index.mjs`). A host that names none adds none |
| `mainCheckoutPaths` | Optional: `{ folders, settings }`, what a session in a linked worktree reads from the main checkout wherever the worktree lies: folders from the checkout's root, and settings files, each `{ file }`. The agent gates hook refuses their writes to a session no Human attends, and to any subagent while the project has a project run under way (`mainCheckoutWriteDenial` in `lib/handoff-guard.mjs`); a project run's attempt clone is no shared main checkout, and its main checkout is the run's. A project run's session works in a fresh clone, which loads none of them, so they refuse no start ([Host files no review saw](../handoff.md#a-project-run)). `{ folders: [], settings: [] }` declares none |
| `modelsKey`, `modelChoices` | Its key under `models` in config.json, and what that key takes |
| `modelPrices` | Optional: `{ models, rows }` for transcript estimates. Use `exactIdentity: true` for a provider-qualified `match` and `cacheWrites: false` when write rates are unavailable or incompatible. Rows need not add model choices. [Model prices](../dispatch-log.md#model-prices) lists the fields; `test/model-prices.test.mjs` fails on a listed model with no row of its own |
| `capabilities.transcripts` | Whether `lib/transcript.mjs` reads its transcripts: cost rows and the names reminder need it. `true` also opts the host into the `review-rounds` rule's reading of the Human's answers and typed grants of review rounds; `false` makes that rule hand the raise to the Human's own shell |
| `capabilities.contextSample` | Only `true` admits `context_sample` on a settled Stop without a transcript or complete usage lines. Send `{ tokens, boundary }` for a completed primary call: `tokens` is the positive safe integer sum of input, cache reads and cache writes. `boundary` is the latest completed compaction's opaque ID (1–512 characters without whitespace or controls), or `null` when unavailable. Only the `maxTokens` reminder uses it. |
| `capabilities.workTools` | Optional, with `transcripts: true`: the tool names its transcripts give a file edit or a dispatch. A session resumed from a brief stops reading to resume at the first of them, and the Stop hook records what it read as a [resume tokens](../handoff.md#resume-tokens) sample. No field: no sample is recorded, and the cost model's `B` is the config value or 44,000 |
| `capabilities.envSettings` | The settings files whose `env` reaches every later session's hooks, given the project's checkouts, and the user's: the override guard refuses an `AIDRIAN_ALLOW_*` name written there (none: no file guarded) |
| `capabilities.prFooterSettings` | The settings files that say whether it asks for a generated-by footer, when it does |
| `capabilities.agentCallValues` | Optional: `agentCallValues({ env, models, name, toolInput })`, what the Agent hook would add to a main session's calls, of the fields the host's agent tool takes, as a list of `[name, { model, effort }]`. Dispatch passes normalized `toolInput` and the short `name` to avoid reading unrelated definitions and fills only missing fields. The [start line](../hooks.md#start-lines) omits `name` for the whole list. Both use `pluginAgentPrefix`; without a detected host, dispatch requires exactly one matching registered prefix. Omit the capability (Codex) or return `null` for the whole list (OpenCode) to suppress guidance, including on resume |
| `capabilities.foregroundFlag` | Optional: `foregroundFlag({ env })`, whether its agent tool takes `run_in_background` now. `true`: a subagent's [start line](../hooks.md#start-lines) asks for `run_in_background: false`, and the Agent hook adds it to a call that leaves it out; `false`: neither. No field: the hook adds it, and no line asks |
| `capabilities.taskOwnerCheck` | Optional `taskOwnerCheck(input)` returns a predicate for running tasks based on structured host ownership data. Only `true` counts. Without this method the shared hook checks launch results in the agent transcript. |
| `capabilities.sideAgentStop` | Optional: `sideAgentStop(input)`, whether a `SubagentStop` payload comes from an agent the host runs for itself, such as a compaction's, by a mark no dispatched agent's payload has. Only `true` counts: the stop hook then runs no check and logs a [`side_stop`](../dispatch-log.md#side_stop-when-an-agent-the-host-runs-for-itself-ends) row. A missing transcript alone is no such mark, since OpenCode sends a real child's stop without one. No field, or one that throws: every stop is checked |
| `capabilities.wakesOnChildReport` | When the host delivers a background task's result to the subagent that started it after that subagent ended its turn, and starts it again: `taskTypes`, the `background_tasks` types with this behavior. The stop hook's [background check](../hooks.md#background-check) leaves those tasks out. No field: every task counts |
| `capabilities.wakesOnTaskEnd` | When the host starts a subagent that ended its turn again once a background task of another kind it started ends, such as a shell's end notice: `taskTypes`, those `background_tasks` types. With `wakesOnChildReport`, it says which running tasks make a later stop sure, so the stop hook's [delivery check](../hooks.md#delivery-check) lets a handoff file wait for it. No field: no such task wakes it |
| `capabilities.foregroundLimit` | Optional: the seconds after which the host may move a subagent's foreground command to the background, whatever timeout the call asks for. The subagent start hook and the [background check](../hooks.md#background-check) name it ([Waiting for a long command](../hooks.md#waiting-for-a-long-command)). No field: no limit is named |
| `capabilities.resumeCost` | Optional: `({ input, now, dir })`, the refusal, as `{ reason, match }`, of a message call that would resume a large subagent idle past its prompt cache's life, or null; `dir` keeps when each refusal was made, so the same send within the retry window passes ([Resume cost](../hooks.md#resume-cost)). The agent gate hook asks it before every tool call. No field: no such refusal |
| `capabilities.waitCall` | Required with `foregroundLimit` or `taskOutput`: `seconds`, the longest one wait call may last, and `toolTimeout`, the tool timeout it asks for, in rising order under the limit; `test/adapters.test.mjs` holds them to it. The project run's longest wait, `WAIT_STEP`, is the shortest `seconds` of any host |
| `capabilities.taskOutput` | Optional: the output of a background shell, for `aidrian wait`: `taskTypes`, the `background_tasks` types it covers; `find({ id, env })`, the output file of task `id` of the session in `env`, or null, found only in the host's own folder for that session and through no link; and `read(file)`, `{ ended, killed, exitCode, output }` from the file's end alone, or null when it cannot be read. Neither throws nor waits. No field: `aidrian wait` exits 2, and the background check names no command |
| `capabilities.shellAliases` | Optional: `shellAliases({ env, names })`, the aliases among `names` in the shell its Bash tool runs commands in, as `[{ name, value }]`, read from a file that shell itself loads, with no process started. `[]` says the shell has none of them; null says the answer is not known. It never throws. The [interactive alias rule](../hooks.md#bash-rules) asks it, only for a command that calls such a name, and lets the command run on both. No field, as on Codex and OpenCode: not known |
| `capabilities.continuedIn` | Optional: `continuedIn({ session, cwd, env, home })`, `cwd` the run's main checkout, the folder the driver likely started in,, the session the host went on with `session`'s own conversation as under a new id, as `{ id, at }` with `at` the host's record time in milliseconds, or null; read only from a record the host writes itself about the old session, never from the new session's own word. It grants nothing: a project run whose driver it continued after the row that made that driver is stranded, so the session it names, when a person attends it, may take custody with `aidrian project resume` ([handoff.md](../handoff.md#a-project-run)); `hostContinued` in `lib/project-run-guard.mjs` reads it. No field: the host continues no session under a new id |
| `capabilities.sessionStartedAt` | Optional: `sessionStartedAt(input)`, when the root session of a hook's payload began, in epoch milliseconds, from the payload and the files it names, or null. A resumed session began when it first did. Without it, or with no time, a time to come, or a throw, the [stale body rule](../hooks.md#bash-rules) lets every post run (`sessionStartedAt` in `lib/hosts/index.mjs`) |
| `capabilities.trackerGuard` | `verified` (`live`, `source`, or `none`), `evidence`, `unguardedRoutes`, and, when its hooks wait on a person, `hookTrust`, `trustStep`, and `offStep` |
| `capabilities.setUp` | Optional: `setUp({ env, root })`, a boolean, whether the host is set up to run this plugin for the project at `root`, read from its config files alone; never throws. Only `aidrian check` reads it (`lib/tracker-check.mjs`), to count the host as set up here for the tracker's warnings, and for `capabilities.unguarded`. No field: only the host's `hookTrust`, or the check running under it, counts it so for the tracker |
| `capabilities.mcpServers` | Optional: `mcpServers({ env, root })`, what the host's own config files say of the MCP servers they define for the project at `root`: `{ servers, unread }`, where `servers` is `{ name: { url, args, unresolved } }` with `url` and each `args` entry the scheme, host and port of an HTTP endpoint and nothing else, never a header, environment, OAuth record, executable, userinfo, path or query, and `unresolved` whether a variable reference left an endpoint without a host; and `unread` is `[{ file, why }]`, each read it could not make, so a read that failed is never an empty success, while a path that cannot exist is an absent config and no entry. Never throws. Only `aidrian check` reads it (`lib/tracker-check.mjs`), to name a tracker connection configured under a name no adapter lists, by that name alone, in a `tracker.servers:` warning, and to print one `host.config:` line a failed read. No field: no such warning |
| `capabilities.unguarded` | Optional: `{ what, doc }`, for a host whose sessions no guard holds: `what`, a clause that names the guards that do not hold, and `doc`, the doc and anchor that say so. Where `setUp` finds the host set up, `aidrian check` warns "`<host>` is set up here, and `<what>`.`<clause>` Work there only in a task worktree, and never merge from it (`<doc>`)", whether a tracker is on or not, where `<clause>` is what `capabilities.sessionGuardsOption` says the install asks for, and nothing for a host without that reader. No field: no such warning |
| `capabilities.sessionGuardsOption` | Optional, for a host whose guards an install opts into: `sessionGuardsOption({ env, root })`, what the plugin entries of the host's own config files ask of them for the project at `root`: `{ sessionGuards, unread }`, where `sessionGuards` is `'on'` when an entry naming this plugin carries the option the plugin consumes, `'off'` when every entry read asks for none, and `'unknown'` when a read failed and none that was read asks, so no install state is reported off a config that could not be read; `unread` is `[{ file, why }]`, each such read, as `mcpServers` gives it. Never throws, and says nothing of whether a registration took effect, which is in no config file. Only `aidrian check` reads it (`lib/tracker-check.mjs`), for the clause of the `capabilities.unguarded` warning that tells a default install from an opted-in one. No field: that warning carries no such clause |
| `capabilities.pushPermission` | Optional: `pushPermission({ repository, session, cwd, env })`, whether the host would let a session push to the repository's remote, for a run no Human attends to ask before it starts work. `repository` is the remote as `host/owner/repo` in lower case, with a host holding at least one dot and no scheme, user name, password, port, or `.git`, so a credential in a remote URL never reaches the adapter; `session` is the id of the session whose permission mode the run will have: the running session at a launch, at a background start the handing-off session, whose mode the new session takes, and at a project run's start the driver session, whose mode the issue's session takes; or null, and with no session a host answers `unknown`, which `test/adapters.test.mjs` holds for every host; `cwd` is the folder the run will work in, whose project settings a host may read: at a launch the folder `aidrian push-preflight --cwd` names, else the one it runs in, at a background start the folder `handoffContinue.startFolder` returns, with no ask at all when it returns none, and at a project run's start the attempt's clone, which the start then passes `projectStart.start` as `cwd`; `env` is the caller's. It answers `{ answer: 'allowed' }`, `{ answer: 'unknown' }`, or `{ answer: 'denied', setting, file, why, fix }`, four non-empty strings on one line: the setting's name, the absolute settings file, a clause that follows "`<setting>` in `<file>`", and a clause that follows "the Human". It reads no network, starts no process, and never changes the host's settings. Shared code reads it only through `pushPermission(host, ask)` in `lib/hosts/index.mjs`, which never throws and answers `unknown` for a host without it, one that throws, an answer that is a promise or is outside `PUSH_ANSWERS`, a denial missing one of its strings or holding a control character, and a denial whose file is not absolute. A host that cannot tell answers `unknown`, as Codex does, and the run starts. A host's setting is named only in its adapter: `test/host-coupling.test.mjs` fails on `autoMode` anywhere in `lib/` outside `lib/hosts/`, or in `scripts/` or `bin/` |
| `capabilities.mergePermission` | Optional: `mergePermission({ session, cwd, env })`, whether the host blocks by default a merge no human approved, and the settings it can read hold no rule or entry that names a merge, for a note before a run no Human attends. `session`, `cwd`, and `env` are as for `pushPermission`, `cwd` being the run's main checkout; a host reads only the settings an issue's session loads. It answers `{ answer: 'unknown' }`, or `{ answer: 'uncovered', setting, file, why }`, three non-empty strings on one line: the setting that would hold an exception, the absolute settings file, and a clause that follows "`<host>` says", which states what it blocks and what was checked, never that nothing covers a merge. It reads no network, starts no process, never changes the host's settings, and allows nothing. Shared code reads it only through `mergePermission(host, ask)` in `lib/hosts/index.mjs`, which never throws and answers `unknown` for a host without it, one that throws, an answer that is a promise or is outside `MERGE_ANSWERS`, and an `uncovered` missing one of its strings, holding a control character, or whose file is not absolute. `aidrian project preflight` prints `note merge-permission` for `uncovered` and nothing for `unknown`, and its exit code is the same. A host that cannot tell leaves it out |
| `capabilities.backgroundSessions` | Optional: what the host says of the background sessions it holds, for a host on which the harness starts one. `list({ env, run })` answers `{ sessions: [{ id, session, name, cwd, startedAt, idle, waiting, finished }] }`, every session the host holds now from one read of its own listing: `id` the id its stop command takes, else the full one, `session` its full id, `name`, `cwd`, and `startedAt`, in milliseconds, as its listing gives them, `idle` true when the host says the session's turn ended or it waits on a response, and `waiting` true in the second case, so a session waiting on a response mid-task is idle and waiting, and `finished` true only when the host says the session runs no more turn, such as one done or stopped; `held({ sessions, env, run })` takes start records `[{ id, session }]` and answers `{ held: [true | false | null, ...] }` in the same order, null for a record that names no session it can read, or that no row names while a row of the listing cannot be read; `stopLine({ id })` is the project start's, or null for an id its stop command refuses, and the stop itself is `capabilities.projectStart.stop`; optionally `typed({ session, cwd, env, home })` answers whether a person typed a prompt into the session after its start, as its transcript shows, true or false, or null when it cannot tell, as for a transcript that is empty or holds a row it cannot read, for `aidrian sessions prune`, which lists no session `typed` does not answer false for, each with its `stopLine` for a person to run. Each call answers `{ problem }`, a one-line reason, when it cannot say now. A host that by design holds no session after its work, as one on which the harness starts none (OpenCode) or whose sessions exit once their turn ends (Codex), declares `{ unsupported }`, a one-line reason, and nothing else. Shared code reads `list` and `held` only through `backgroundList(host, ask)` and `backgroundHeld(host, ask)` in `lib/hosts/index.mjs`, `typed` only through `backgroundTyped(host, ask)`, and `stopLine` directly, through a guard that catches a throw. The two wrappers never throw: `{ unsupported, byDesign: true }` for a host that declares `unsupported`, and `{ problem }` for a host without the capability, a call that throws or answers a promise, a reason that is empty or holds a hidden character, rows that are no list of objects with a one-line `id`, and a `held` list of another length or with any other value. `backgroundList` keeps only `{ id, session, name, cwd, startedAt, idle, waiting, finished }` of a row, and reads a `session`, `name`, or `cwd` that is not one line of plain text, or any other field of the wrong type, as null or false, so no adapter cleans a row itself. A wrapper's own reason, like an adapter's, follows the host's name and never repeats it. Every call goes through `run`, spawnSync's shape, which `test/adapters.test.mjs` replaces, so no test starts a process |
| `capabilities.projectStart` | Optional: how `aidrian project start` starts the session of one issue of a project run (`lib/project-run-gate.mjs`): `start({ session, cwd, name, prompt, env, hold, identify, run, wait, log, beacon, confined, grants, git, domains, cacheVars, main, mainGit, tokens, guarded, hostFiles, hostStores, mcp, localBinding, home, platform })`, as `startBackground` but in the attempt's clone `cwd` under `name`, with no agent and the driver session's permission mode. `log` is the run log, `logs/<issue>.<attempt>.jsonl` in the run's folder, for a host that writes the session's events there; `identify({ id, session })` files the new session's floor and mark as soon as the adapter knows its id, before it waits on more; `beacon(id)` says whether the agent gate hook ran for session `id` since the start (`readBeacon` in `lib/unattended-mark.mjs`), for a host that must prove it runs the plugin's hooks; `confined(session)`, given only to a host that declares `confineProof: true`, says whether that session's sandbox proof passed (`true`, once the gate filed it in the session's mark), failed (`{ problem }`), or has no verdict yet (null), and a start holds the session only once it answers true; `grants` are the folders a confined session may write besides `cwd`, `git` the clone's git folder among them, `domains` the network hosts of the forge (`forgeDomains` in `lib/forges/index.mjs`) and of the registries the base branch's `projectRun.registries` lists (`registryHosts` in `lib/project-registries.mjs`), `cacheVars` the environment that puts each package manager's cache in the attempt's `cache` folder, which the session's sandboxed commands get and the host's own process, its hooks, and its MCP servers never do (`cacheVars` there; a host that takes it at the start, as Codex's shell policy does, passes it on, and a host that cannot declares `shellEnv` below), `main` the main checkout and `mainGit` its git folder, for a sandbox that hides the main checkout but the objects the clone borrows, `tokens` the forge CLI's token variables (`forgeTokenVars`), the one credential a sandbox keeps, `guarded` the folders no sandboxed command may write even where a user's setting would let it, `hostFiles`, `{ paths, globs }`, every host's `protectedPaths` and `nestedGlobs`, whose writes the sandbox denies too, `hostStores` every host's `credentialStores`, whose reads it denies, the [sign-off store](../review.md#merge-trust)'s, `mcp` the MCP servers the base branch's `projectRun.mcpServers` names, the only ones the session may load, `localBinding` the base branch's `projectRun.localBinding`, whether the session's sandbox lets it bind local ports, and `home` and `platform` the user's home folder and the operating system. A start that stopped a session for a failed proof returns `{ problem, uncertain: false, proof }`, which gives the attempt back and halts the run until an attended `aidrian project resume`, or, when the sandbox proof was not what failed, the driver's re-check lifts it once (`lib/project-recheck.mjs`); one whose stop failed returns `{ problem, uncertain: true, proof }`, which leaves the start for `wait` to settle and halts the run all the same. `stop({ id, started, env, run })`, where `started`, when given, is the id the start returned; `ended({ id, session, env, run })`, whether the host lists that session as one that runs no more, done, stopped, or failed alike: `true`, `false`, or `null`; `find({ cwd, name, env, run })`, the sessions in a folder under an exact name, as `[{ id, session, state }]`, or null; `limitOf({ id, session, cwd, log, env, home, now })`, optional, whether the session last met a usage or rate limit, read only from the host's own error record, as `{ kind: 'usage' | 'rate', until }` with `until` the reset time in milliseconds or null and `at` the record's own time, which the reset is read against, or null, with, where the host's record shows them, `after`, the time of the session's newest entry after the limit, and `changed`, the time of the host's own entry after it that says the signed-in account changed, which lifts the pause early and never comes from text a session, a tool, or a person wrote, else null, which `wait` turns into a pause of the run (`lib/project-limit.mjs`); `continuesAtLimit: true` when the host continues its own session once the limit resets, so `wait` keeps a limited session it still lists running instead of stopping it; `attachLine`, `stopLine`; `verified` (`live`, `fixtures`, or anything else, which counts as unverified: a run starts it only under the default branch's `projectRun.unverifiedHosts`, and names it in an `unverified:` line on each answer) and `evidence`. Every project start is confined: `confined: true` says the host's session runs in its sandbox, in a fresh clone made for each attempt with its git folder, a drop folder, and a cache folder granted (`lib/project-start.mjs`), and hands its result over there; a start on a host that does not declare it halts. Optionally: `hookTrust(env)` and `trustStep`, when the host runs the plugin's hooks only once a person trusts them, so a start halts unless it answers `trusted`; `access({ env, home, guarded, pushUrl, platform, allowed, helpers, localBinding })`, why a session it starts could not push, reach the forge, or run as confined as it is meant to, or would be let write one of the `guarded` folders, which halts the start: `pushUrl` is the URL the clone pushes to, origin's URL in the main checkout, which the start then holds the clone to, `helpers` the git credential helpers the main checkout's config names, `platform` the operating system, `allowed` the base branch's `projectRun.outsideSandbox`, and `localBinding` its `projectRun.localBinding`; `forgeTokenEnv: true`, when the host's sandbox keeps the session from the forge CLI's login, such as the system keyring, so a start halts without a forge token to hand the session, or with one the forge's `tokenCanPush` says may not push (`forgeToken` in `lib/project-token.mjs`: the project's macOS keychain entry, the machine's default one, then the forge's `authToken`); the start then gives `start` a `claimVars` object, the one variable the host passes the launched session's environment, and its hooks', and the SessionStart hook passes the token to `shellEnv` as the forge CLI's token variable only for a session that holds that claim, read again outside the sandbox from the one source the start checked and matched to the checked token's digest (`confinedTokenVars` in `lib/project-start.mjs`), and records whether it did, which the sandbox proof's check reads, so no file of the run and no argv carries it; `cloneProblem({ work, allowed })`, why the clone holds a file that would run a command outside the sandbox, which halts the start; `placeholders`, a list of `{ path, text }` files and `{ path, folder: true }` folders from the clone's root that the start makes where none is there, followed by a folder, or a file holding `{}`, for each root host file the other hosts protect that the host does not (`otherPlaceholders` in `lib/hosts/index.mjs`), while a host that declares no list gets none of either, before the launch, so a sandbox that denies writes only to a path there at launch holds each (`placeHolders` in `lib/project-start.mjs`, which also puts an empty `config.worktree` and a `commondir` of `.` and a newline in the clone's git folder, and writes none through a link below the clone); `sessionNote({ work, branch })`, a line the session's prompt adds; `confineProof: true`, when each start proves from inside the session that its sandbox holds, through `aidrian project confine` as the session's first call (`lib/project-confine.mjs`; [Claude Code](claude-code.md#the-sandbox-proof)), with `confineReads({ env, home })`, the credential stores the sandbox denies reading, which the proof tries to read and the agent gate hook keeps the file tools from, and `confineDomains({ env, home, platform })`, the allowed domains the user's or the organization's settings add, which the proof's unlisted host stays outside, and `confineLoopback({ env, home, platform, localBinding })`, `true` only when the team's `localBinding` reaches this machine's loopback on this host and `platform`, from the host's own rule and no settings read, so the proof runs no localhost listener; `localBindingRisk({ platform })`, the sentence `aidrian project preflight`'s `note local-binding` line gives for the host's risk under `projectRun.localBinding`; and `shellEnv({ env, vars })`, which the SessionStart hook calls in a confined attempt's session to hand its sandboxed commands `vars`, the gate's `cacheVars` read from the attempt's folder (`confinedShellVars` in `lib/project-start.mjs`), as Claude Code appends them to the file `CLAUDE_ENV_FILE` names. A host without it refuses every start |
| `capabilities.judgeDispatch` | `true` when its hook writes a `dispatch` row with the agent id the host returned for each subagent (`dispatchRow` in `lib/dispatch-rows.mjs`), so a waiver's judge can be confirmed in the dispatch log; without it, no judge's verdict stands for `aidrian pr auto-merge` and `aidrian pr waive --gate` exits 1 ([Unattended waiver](../config.md#unattended-waiver)) |
| `capabilities.handoffContinue` | The routes of `session.handoff.continue` it can do, as `routes`, never `none`; `[]` or no field means none, and `continueRoutes(host)` in `lib/hosts/index.mjs` reads it. Each listed route has `steps[route]`, what it takes from the Human, as a phrase. A host that lists `clear` declares `keepsArmed(prompt)`, whether a prompt is its own clear or compact command, and `hookHostPid()`, the id of the host process a hook runs under, the same before and after a clear, or null. A host that lists `background` declares `startBackground({ session, slug, chain, env, prompt, hold, run, wait, start, asked })`, which starts a new session in the folder of the handing-off session `session`, as the host itself places it, or in `start.cwd` when the gate passes `start`, whose first message is `prompt`, through `run` (spawnSync's shape, which tests replace), after calling `hold({ cwd, known })` with that folder and the ids of the sessions the host runs, and before the host starts anything; when `hold` returns false, it starts nothing and returns `{ problem }`. `hold` files the gate's pending mark, which holds every session not in `known` as unattended until the host lists the new id. It returns `{ id, session, name, cwd, mode }`: the id to name it by, its full id or null while the host has not listed it, its name when plain text no other session has, else null, its folder, and the permission mode it started in, the handing-off session's, never one that bypasses permission checks; when that mode cannot be read, it starts nothing and returns `{ problem }`, since the host's default may bypass them. It returns `{ problem, uncertain }` when none it can name started, with `uncertain` true when the host's start command ran and may have started a session anyway, which is every failure but a start command that never ran or a refusal the adapter knows came before the host took the start: the gate then keeps the pending mark and arms no fallback, and `findLine()` is the phrase that says how the Human finds and stops such a session. Optionally it declares `startFolder({ session, env, run })`, the folder `startBackground` would start the new session in, as `{ cwd }` with `cwd` an absolute path and any other fields the adapter's own, or null when it cannot tell, which never starts anything: the gate's [push preflight](../handoff.md#the-push-preflight) judges that folder's remote, then passes the same answer to `startBackground` as `start`, so the folder is looked up once, and answers `unknown` when the host declares none, answers null, or names a folder that is not there, never judging the gate's own folder in its place. Optionally, both or neither, it declares `startChoice({ session, env, start, team })` and `readAsked(asked)`, for a host whose start takes a model and an effort: `startChoice` answers what the start asks for, per field the handing-off session's, else `team`'s, the base branch's `session.handoff.models[modelsKey]`, which the adapter holds to its own `modelChoices` again, else null, as `{ model, modelFrom, effort, effortFrom }`, each `From` one of `session`, `team`, or `host`; it starts nothing, and the gate asks it once, before it builds the first message, then passes the answer to `startBackground` as `asked`, which passes it on and reads nothing again. `readAsked` reads such an answer back from a start record that may hold anything, each field with its `From` when it is one the adapter takes from that source, else both null; the line the gate prints and the first message carries is worded from it alone. A host that declares neither passes no model or effort on, and no line is printed. It also declares `stopBackground({ id, env, run })`, which stops a started session the gate cannot hold to a chain floor, `stopLine({ id })`, the phrase that says how the Human stops one when `stopBackground` could not, or null for an id its stop command refuses, `attachLine({ id, name })`, the phrase that says how the Human opens one, with `attachCommand({ id })`, that command alone; and `sessionEnded({ id, session, env, run })`, whether the host's own listing shows the session a start record names as ended: `true`, `false`, or `null` when the listing gives no answer. Only `true` lets the session that started it start another; a host without it starts one per session while the start record lives. A host that can end a session that handed off, so its terminal opens the new one ([Replacing the terminal](../handoff.md#replacing-the-terminal)), declares `replaceTerminal`: `program` and `attach`, plain words the shell function runs as `command <program> "$@"` and `command <program> <attach> <id>`; `hostProcess({ env, shell, run })`, the pid of the session's host process when the shell `shell` started it as `program` and a Human attends it, else null; `isHost({ pid, shell, run })`, whether `pid` is still such a process; `attended(env)`, whether a Human attends the session whose environment is `env`; optionally `updateCommand`, the command that updates the plugin, which the session start's line names; optionally `hasClient({ shell, run })`, whether the shell `shell` is alive and the parent of the host's client, read from pid, parent, and program name alone, which the next hops ask before a background session ends itself, and `endOwn({ id, session, env, run })`, which ends the background session `session` it runs in, listed under `id`, through the host, and nothing else, so the next hops chain too, and returns whether it did; optionally `nameMatcher({ session, skip, env, run })`, for a host whose attach command also takes a target that is no id, such as a session's name, which reads the host's whole listing once and returns a test, `(target) => boolean`, of whether a typed target can open the session `session` and no other: true only when it is that session's whole name, no other listed session's name holds it, and no listed session's id is it or starts with it, leaving out only the session whose full id is `skip`, the one the handoff just started, when given; or null when the listing cannot be read or a row cannot be checked, so a terminal attached by a name follows that session too; and `signal`, the signal name that ends it cleanly, with its transcript kept. `aidrian shell-init --install --wrap` works only while exactly one host declares `replaceTerminal`: a wrapped launcher runs that host's program, and the block does not record which host each launcher runs, so with two such hosts `--wrap` fails without writing a block. |

`unguardedRoutes` is how a host says what cannot be held: `[{ name, reason }]`, one per way a tracker write reaches no hook.
While `tracker.enabled` is true, `aidrian check` warns of each on a host set up here, of a `hookTrust` that answers
`untrusted` or `off`, and of `verified: 'none'` on a host set up here.
A host is set up here when the check runs under it, when its `hookTrust` answers anything but `absent`,
or when its optional `capabilities.setUp({ env, root })` answers true; `root` is the project's root.
That probe reads only the host's config files, found through the variables that locate them, and no host-detection
variable, so its answer does not depend on which host's shell runs the check; the check also counts that host as set up.
OpenCode's probe (`lib/hosts/opencode-setup.mjs`) reads `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME`,
and `HOME` alone, and answers true when one of its config files lists this plugin: the package `aidrian`, or a Git
specifier or path ending in `plugins/aidrian`. Those files are its global config, in `OPENCODE_CONFIG_DIR` or else in
`opencode` under `XDG_CONFIG_HOME` or `~/.config`; the file `OPENCODE_CONFIG` names by an absolute path; and
`opencode.json` and `opencode.jsonc`, in each folder and its `.opencode` folder, from the project's root up to `/`,
the folders above the home folder too, at most 64 folders, as OpenCode reads every folder above a session's start
folder ([OpenCode](opencode.md#limits)).
A file it cannot read or parse, one that is no regular file, and one over 1 MiB count as no setup.

The standard the shared code reads is what `hooks.json` matches: `Bash`, `Agent`, the events as Claude Code names them, and `mcp__<server>__<tool>`.
`test/host-coupling.test.mjs` lists each use of those tool names.
`apply_patch` is not one of them: it is one host's file edit, read through `fileEditOf`.
A host that differs maps to the standard in `hookInput` and `toolName`, as `test/fixtures/adapters/fake-host.mjs` does.
A project's pattern may name a tool either way, since the gates and the guard match `tool_name` and `raw_tool_name`,
and a block names the tool by `raw_tool_name`, the one the agent called.
Keep the adapter small and let it read no file when it loads: every hook loads it.

### What the fixtures do not prove

`fake-host.mjs` shows that the shared code takes a host with another payload through its registry functions.
It runs no host, so it proves nothing about a real host's payload, its matchers, its trust, or its delivery.
A recorded payload in `test/fixtures/hosts/<id>/` proves only that the hooks judge that payload as expected,
and its `live` field says whether a real host ever sent it.
Only a live session with the hooks running proves a guard holds.
[Where the tracker guard is verified](../hooks.md#where-the-tracker-guard-is-verified) says how far each host has come.

### Session links

The [snapshot](../handoff.md#across-a-handoff) shows the pull requests and the tickets of the sessions a handoff came
from, through the `parent` a chain floor names, and the [worktree](../handoff.md#the-worktree) a session created; its
[tickets](../handoff.md#the-tickets) also hold the keys those pull requests name, from the forge's one call. A
host gets the first only through its continue routes. The second is written by the ledger's PostToolUse Bash hook,
under the session id of the hook's payload ([Session ledger](../hooks.md#session-ledger)), on every host.

| Host | Writer of `links.jsonl` | Inheritance | Verified |
| --- | --- | --- | --- |
| Claude Code | The PostToolUse Bash hook, under the payload's `session_id` | The clear route and the background route write `parent` on the chain floor | By `node --test` on fixtures (`test/session-snapshot-links.test.mjs`, `test/handoff-continue-hooks.test.mjs`, `test/handoff-continue-background.test.mjs`, and the hook on `test/fixtures/hosts/claude-code/bash-post.json` in `test/adapters.test.mjs`); not live |
| Codex | The PostToolUse Bash hook, under the payload's `session_id` | None: Codex declares no continue route, so it has no floor and no parent | The hook on `test/fixtures/hosts/codex/bash-post.json`, built from Codex's source; fixture only, not live |
| OpenCode | The PostToolUse Bash hook the bridge runs, under the payload's `session_id`, the root session's | None: OpenCode declares no continue route | The hook on `test/fixtures/hosts/opencode/bash-post.json`, built from the 2.4.0 types and binary source; fixture only, not live |
| A host that names no session | None | None | `links` is null |

`test/adapters.test.mjs` feeds each host in `HOSTS` its `bash-post.json` with an `aidrian worktree new` command, and
the command's `status: "created"` result where the host's response holds the call's output, and a row must land under
the payload's session id; a host added without that fixture fails it. The hook reads that output only through the
host's `shellOutput`: a host whose adapter gives none records no worktree.

Two records, two writers. The PostToolUse hook writes the snapshot link in `links.jsonl`, the row this section
describes. `aidrian worktree new` itself writes a different record, the continuation-store record that worktree grants
read, under the session id its shell's environment names. The hook files the link under the payload's `session_id`
whatever the shell names, where the pull request ledger files its own, on Claude Code, Codex, and OpenCode alike, so
the link never depends on the shell's id. The grant record does: a host's adapter must make the shell's id the hook
payload's `session_id` in a subagent's shell too, or the record lands under an id the worktree grant hook never looks
up, and the subagent's worktree gets no grant. Codex gives a shell call `CODEX_THREAD_ID`, the thread's own id, which
differs in a subagent's thread, and `CODEX_SESSION_ID`, the root session's id its hooks carry as `session_id`
([Codex](codex.md#session-ids)): its adapter reads the second. A host whose shell names only a thread's own id would
file a subagent's grant record under that thread, where the grant hook does not read.

### What else a new host has to check by hand

- **The auto-merge guard.** `GUARDED_PATHS` in `lib/project.mjs` lists the folders that instruct a host, such as `.codex/`.
  A change to one keeps auto-merge off, unless `github.autoMerge.includeGuardedPaths` is true on both the default branch and the base;
  the policy files of [Auto-merge](../config.md#auto-merge) stay off even then.
  It takes the host's folder by hand, since it is one rule over every path. The conformance suite fails on a `projectFolders` entry it does not cover.
- **A separator that does not say where the server ends.** A host that joins server and tool with one underscore needs the known server names to find it,
  longest first. No shipped host does, so `toolName` takes only the name, and such a host adds that lookup with its adapter:
  the servers from `lib/trackers/`, passed through `normalizeHookInput` and, for `tracker.servers`, again once the config is loaded.
- **The agent names in skills.** The `knowledge` skill's sentence on `aidrian:<name>` and `aidrian-<name>` names each host's prefix.
  A new host adds its prefix to that sentence. It stays text, since a start line for it would change what every session reads.
- **Skills.** They are one text for every host, and some name a host's tool, such as `AskUserQuestion`.
- **Quorum.** `quorum.*.provider` takes `agent` or `codex`.
  That names a second-opinion command the plugin runs, whichever host is running, so a new host needs nothing there.

## Adding a tracker

| File | What it holds |
| --- | --- |
| `plugins/aidrian/lib/trackers/<id>.mjs` | The adapter, with the fields below |
| `plugins/aidrian/lib/trackers/index.mjs` | The adapter in `TRACKERS` |

| Field | What it says |
| --- | --- |
| `id`, `name` | What `tracker.provider` takes, and how a message names it |
| `servers` | The server names a connection shows: `any` on every host, then one list per host id, as written. Each host's `serverSpelling` gives its own spelling. The conformance suite needs an entry for every shipped host, even an empty one, so each is looked at on a live connection |
| `readTool`, `workspaceField` | The tool that reports the connected workspace, an exact name, and the field of its response that holds it |
| `workspaceInput` | Instead of those two: the input field each write names its workspace in, judged on the call with no session read, for a tracker whose one read lists every workspace |
| `writeVerbs` | Its write tools, as patterns after `mcp__<server>__` |
| `readVerbs` | Optional: tools that only read under names the plugin's first-word check does not know, so no lesson asks about them |
| `team` | `createFields`, the inputs that put a write in a team, and `keyFields`, the inputs that name an issue |
| `project` | Optional: `field`, the input that names a project |
| `idHint` | Optional: what a refused issue key tells the agent to do when the write is on something else |
| `unguardedRoutes` | `[{ name, reason }]`: each way a write reaches no judgment, such as a tool whose arguments nest the real one. `aidrian check` warns of each |
| `endpoints` | Optional: the hosts its MCP endpoints answer on, so a server `projectRun.mcpServers` names otherwise maps to it |
| `run` | Optional: what a [project run](../config.md#project-run)'s sessions write: `issue` `{ tool, key, status, label, started, done, fields, text }`, the tool that updates one issue by the input `key`, the status types an issue's session and the driver, once right after a start, may set (`started`) and a report sets (`done`); with no `started`, the driver sets none, the other `fields` an issue's session may set, and the `text` fields whose text the guard checks; `comment` `{ tool, key, body }`; `labelRead` and `statusRead`, the reads the driver's first turn checks labels and statuses with; `textRead` `{ tools, keys, lists, truncated, truncatedBy }`, the reads whose answers the run keeps issues' text from: the tools, the fields that name an issue's key, the fields that list issues, a pattern matching the whole marker that ends a description the tracker cut short, and the tools of `tools` that cut one, the only ones whose answers the pattern is checked on; the run records such a read, or one with no description field from any tool, as partial, never over a whole read, and `init` refuses it ([Project run](../config.md#project-run)). With none, the run's sessions write nothing on it |
| `mergeVerbs` | Optional: its tools that merge code, as patterns after `mcp__<server>__`. A name with no `*` matches with case and underscores ignored, since a host may respell it; a pattern that ends in `*` matches as written. No session calls one on its server, and no session no Human attends calls a tool of that name on any server |
| `readyCalls` | Optional: `[{ tool, field, values, unless }]`, the calls that mark a pull request ready for review, or have it marked later, with `tool` matched as a `mergeVerbs` name and `field` and `values` exactly, refused to every session, and to a session no Human attends on any server. The optional `unless`, `{ field, only }`, lets a call past this rule when that input field is a list of one or more values, all in `only`: name there the values that never mark a pull request ready, so any other value, or a list the guard cannot read, stays refused. A tool here or in `mergeVerbs` belongs in `writeVerbs` too, unless its connection has no read that clears the workspace rule: its other uses then pass unchecked |

A project then writes `"tracker": { "enabled": true, "provider": "<id>", ... }` ([Tracker](../config.md#tracker)) and asks a person for no tool name.
`test/fixtures/adapters/fake-tracker.mjs` and `fake-per-call-tracker.mjs` show both shapes,
and `test/adapters.test.mjs` runs them through the guard with no change to shared code.
Those fixtures name tools that do not exist, so a real tracker's names come from a live connection, and they prove nothing of its write tools.

An opaque id names no team: a UUID, or a bare number on a tracker that takes one, skips the team check, so a write by one to another team passes.
State that limit for the tracker in [How a write is judged](../config.md#how-a-write-is-judged), and in a comment on its `idHint`.

### The text a tracker such as Jira needs

An adapter makes the guard hold. The skills that act on a tracker are text, and name Linear and GitHub Issues today, so each of these needs its branch:

| Where | What it needs |
| --- | --- |
| `skills/knowledge/references/tracker.md` | A column: which tool each issue step uses, the key's form, and how a body closes one |
| `skills/harness-setup/SKILL.md`, its Q1 Tracker row | The tracker as a choice, and the answers a person knows for it |
| `skills/harness-setup/references/dispatches.md`, its tracker key section | The short key it writes, which is Linear's alone today |
| `skills/agent-issue-writer/`: `SKILL.md`, `references/linear.md`, `references/issue-body.md`, `references/examples.md` | How an issue is written and published on it |
| `skills/initiative-agent/`: `SKILL.md`, `references/initiative-contract.md` | How a group of issues is made on it |
| `skills/issue-implement/`: `SKILL.md`, `steps/phase-0-resolve.md`, `steps/phases-1-4-implement.md` | How an issue is read and moved on it |
| `skills/persona-audit-triage/references/issues.md`, `skills/planning-agent/references/plan-file.md`, `skills/pr-write/SKILL.md`, `skills/knowledge/SKILL.md` | The places that name Linear in passing |
| `agents-src/planning/agent-issue-writer.md`, `agents-src/planning/initiative-agent.md` | The agents' own wording of the above |

## Adding a forge

A forge is where a pull request lives: its checks, reviews, comments, and repository. GitHub is the one shipped, through gh.
The places a forge is mapped:

| File | What it holds |
| --- | --- |
| `plugins/aidrian/lib/forges/<id>.mjs` | The adapter: a function that takes `{ cwd, run, timeoutMs, killSignal }` and returns the frozen method object below. `run` is the test seam for the forge's command, and `killSignal` the signal that stops a call at `timeoutMs`, as the ready hold asks for SIGKILL |
| `plugins/aidrian/lib/forges/index.mjs` | `forgeFor(cwd, options)`, which returns GitHub's adapter for every checkout today, the facade's helper `repoIdentity(value)` from `identity.mjs`, the repository check `servedRepository(identity)`, which the active adapter answers, `isLogin(name)`, whether a name is shaped like the forge's login, as an invariant's `approvers` must be, `changeNotFound(error)`, whether an error is the forge's answer that it has no such change, such as GitHub's 404, which ends a dropped result at once, `diffTooLarge(error)`, whether a `diff` call failed because the forge refuses a diff that large (GitHub: gh's line `PullRequest.diff too_large`), which `aidrian pr product-feedback diff` replaces with a local diff, `forgeConfigCommands()`, the union of every forge adapter's CLI subcommands that write the user's own config, each `{ programs, subcommands, valueOptions, what }` (`gh config set`, `gh extension install`, `gh alias set`, `import`, and `delete`, `gh auth setup-git`, and `gh auth login`, `logout`, `switch`, and `refresh` on GitHub), which the agent gates hook refuses to a session no Human attends, what a project run's issue session never asks of any forge (`lib/issue-forge-guard.mjs`): `forgeRefCommands()`, the CLI subcommands that release, run or rerun a workflow, or change the repository's settings, secrets, variables, or keys, in the same shape, `forgeApiWrite(program, tokens)`, what a raw API call of the CLI writes outside the session's own pull request and issues (GitHub: a REST route other than its pulls and issues, or a GraphQL mutation other than those on reviews, comments, labels, and draft state), and `forgeWorkflowFolders()`, the folders whose files the forge runs with the repository's secrets on a push (`.github/workflows` and `.github/actions`), what a project run's runner check reads of the CI (`lib/project-runners.mjs`): `forgeCiFolder()`, the folder of the workflow files (`.github/workflows`), `forgeCiJobs(text)`, the jobs of one such file, each `{ id, name, matrix, labels, selfHosted, onChange }`, `matrix` whether the job declares one, `labels` null for a `runs-on` that holds an expression or names no label, and `onChange` whether the file runs for a change a pull request waits on (on GitHub `pull_request`, `pull_request_target`, `pull_request_review`, `push`, `merge_group`, `deployment`, or `deployment_status`), `forgeCiJobReports(job, entry)`, whether a check whose name contains `entry` may come from the job by the forge's naming of a job's checks (GitHub fills in a `${{ }}` expression, and names a job with no `name` by its id, with a matrix its id and the values in brackets), and `forgeReadFailure(error)`, `{ refused, reason }` for a read that threw, `refused` when the forge said this user may not read it (`lib/forges/github-runners.mjs` reads the YAML with no parser), what a project run needs to hand its issue session the forge token: `forgeTokenVar(host)`, the variable the forge's CLI and its git credential helper both read a token for that host from (`GH_TOKEN`, or `GH_ENTERPRISE_TOKEN` for a GitHub Enterprise Server host), `forgeLoginStep(host)`, the step that signs the CLI in, `forgeGitHelper(env)`, the `credential.helper` value that answers git with the token the CLI's variable holds (gh's own `auth git-credential`, by the absolute path of the gh on PATH), or null, and `forgeTokenNote(token)`, why a token reaches more than the run's repository, read from its prefix alone (GitHub: any token but a fine-grained `github_pat_` one), or null, and `MAX_BODY`, the longest body the forge takes for a comment or a review, which the adapter names (65,536 characters on GitHub) and an inline review checks its escaped length against. A second forge makes `forgeFor` choose, such as by the host `repoIdentity` reads from the remote, and maps the facade's own options to the adapter's. `strictJson` promises shared code one thing: an empty answer is null, not an empty list. The GitHub adapter keeps it by naming GitHub's JSON media type on every REST call, its `mediaType`, which shared code cannot pass |
| `test/forge-<id>.test.mjs` | The exact command or request behind each method, as `test/forge-github.test.mjs` holds gh's |
| `plugins/aidrian/lib/rules/<id>/session-calls.mjs` | The forge's reader of its own command for the session ledger, as `lib/rules/github/session-calls.mjs` reads gh's: its exports are listed under the ledger's members below |
| `plugins/aidrian/scripts/hook-bash-post.mjs` | The import of each forge's ledger reader, which the hook hands to `lib/session-prs.mjs`, today GitHub's alone, and `MAY_RECORD`, the words a command must hold before any reader sees it (`push`, `pr`, `worktree`): a forge whose command holds none of them, such as `glab mr create`, adds its word there |
| `plugins/aidrian-claude-mod/lib/format.mjs` | The [Claude mod](../claude-mod.md)'s forge table, `FORGES`, keyed by the adapter's `id`: the words for one change and several (`pull request`, `PR`, `PRs` on GitHub), and `isLink(row)`, whether a snapshot row's `url` is the forge's link to that row's own change. A forge with no entry shows its rows as a `change`, with no link |

The adapter implements the methods of `lib/forges/github.mjs`, each with the arguments it takes there:

- `id`, `cwd`, and the helper `isTrustedCommenter(comment)`.
- The session ledger's members ([Session ledger](../hooks.md#session-ledger)): `hosts`, the hosts the adapter serves,
  a constant in its own file (`FORGE_HOSTS`, `['github.com']` for GitHub), which no config, remote, ledger row, or cache
  adds to; and `changeRef({ host, path, number, branch })`, text only, which starts no process and answers the frozen
  ref `{ host, owner, name, number, branch }` when every field has the forge's shape, else null. GitHub's takes a host
  it declares, a path of exactly `owner/name` with an owner shaped as a login and a repository name, a positive whole
  number that GraphQL's `Int` holds (2,147,483,647 at most, so one number never fails a batched read), and a branch that passes git's ref-name rules within 255 bytes (`isRefName` in `lib/git.mjs`), with at least
  one of number and branch. The hook calls it before every ledger write, and the snapshot before every read.
  `changesState(refs)`, the one batched read of the snapshot's `prs`: given refs `{ host, path, number, branch }` as the
  ledger holds them, newest first, it answers, for each of the first 25, the forge-neutral row of its change request, or
  null when the ref fails `changeRef`, resolves to none, or the forge gives no answer for it. A number is its own change
  request; a branch is, among those whose head is that branch of the ref's repository, in that repository or the one
  it was forked from, with the ref's `rank` `open` (a `touched` row's), the open one first, then the newest, as the
  forge's own command looks a branch up, and otherwise the one the forge's signed-in user wrote first, as the change request itself says (GitHub's
  `viewerDidAuthor`), then one by a person who belongs to the repository (GitHub's `authorAssociation` of `OWNER`,
  `MEMBER`, or `COLLABORATOR`; any other is an outsider's), then an open one, then the newest, never one from a fork
  with a branch of the same name. The read names no field of the signed-in user at the query's root, which a token
  that cannot resolve it, such as an app's installation token, would turn into no answer at all. The row is
  `{ forge, host, repo, number, title, url, isDraft, state, mergeable, reviewDecision, unresolvedThreads, checks, closes }`:
  `forge` the adapter's `id`; `host` and `repo` the repository as `repoIdentity` reads it, `repo` its path; `state`
  `open`, `closed`, or `merged`; `isDraft` a boolean; `mergeable` true, false, or null while the forge has not worked it
  out; `reviewDecision` `approved`, `changes_requested`, `review_required`, or null; `unresolvedThreads` a count;
  `checks` `{ passed, failed, pending, skipped }`, counts of every check of the head, with no check-name rule; and `url`
  the change request's link, built by the adapter from the owner, name, and number the forge answered, or null; and
  `closes` the issue references the change request says it closes, at most 10 distinct, `[]` when none: first `#<n>`
  for each issue of the change request's own repository the forge itself links as closed by it, whoever wrote the
  change request (GitHub's `closingIssuesReferences`, which a token that may not read issues answers as null, giving
  none). GitHub links an issue a closing keyword names only for a pull request into the repository's default branch
  (an issue linked by hand in the pull request's sidebar has no branch rule), so `Fixes #12` in a pull request into a
  task branch gives no `#12`, while `Fixes ABC-12` there still gives `ABC-12`. Then, only when the forge's signed-in
  user wrote the change request or its author belongs to the repository (the ranking's `viewerDidAuthor` and
  `authorAssociation`, read in the same call), each tracker-shaped key
  (`[A-Za-z][A-Za-z0-9]{0,15}-[0-9]{1,9}`, as written) that follows one of the forge's closing keywords in the first
  65,536 characters of the body text (GitHub's `close`, `closes`, `closed`, `fix`, `fixes`, `fixed`, `resolve`,
  `resolves`, `resolved`, in any letter case, then an optional `:` and 1 to 8 spaces or tabs; each key needs its own
  keyword). Anyone can open a pull request and write its body, so an outsider's `Fixes ABC-1` gives no key. A key that
  ends where a longer body is cut may be the start of a longer one, and is dropped. GitHub's `bodyText` holds no HTML
  comment, so a template's commented placeholder never matches. The adapter knows no prefix list: it keeps any key of
  that shape, and shared code keeps the ones its project tracks. One call reads the body text of 30 pull requests at
  most (`MAX_BODY_NODES`), the newest refs first, a number counting 1 and a branch the 10 of its two pages, so the
  answer stays bounded before gh returns it; a ref past that gives its `#<n>` references and no body key.
  The body text never leaves the adapter: it is in no row, cache, or log. A row with no `closes`, as a cache an
  older plugin wrote, reads as none, and one whose `closes` has any other shape is no row (`isChangeRow` in
  `lib/session-prs.mjs`). The recorded answer in `test/fixtures/forges/github/` predates the `bodyText` and
  `closingIssuesReferences` fields, so its rows give `closes: []`; those fields were checked by a read-only call on
  github.com on 2026-11-19, and the tests replay hand-built nodes for them.
  One call for all the refs, which never holds a value in its text or its arguments: GitHub's sends one GraphQL query, its
  aliases built from indexes, every value a variable in a JSON body on gh's stdin, to the constant `--hostname
  github.com`. An answer that holds errors still gives the rows that resolved; one that does not parse throws. Shared
  code reads no field of the forge's answer, only this row.
  `changeUrl(row)`, text only: a change row's `url` when it is the link the adapter builds for the row's `forge`,
  `host`, `repo`, and `number` (GitHub's compares in printable ASCII, ignoring letter case), else null. The snapshot
  passes every row it shows through it, so a cached row never shows a link to another host.
  `pullUrl({ host, repo, number, url })`, text only: `url` when it is the link the adapter builds for pull request
  `number` of `repo` on `host`, the host a project run pins from origin, by the same rule, else null. A fresh project run
  attempt names an earlier pull request to its session only by a link this takes.
  A forge's reader of its own command for the ledger, such as GitHub's `gh pr` calls, `GH_REPO`, and the pull request
  URL in gh's output, sits under `lib/rules/<forge id>/`, as `lib/rules/github/session-calls.mjs` does. It runs nothing,
  exports `FORGE`, its adapter's `id`, `readCall`, `createdChanges`, and `variables`, the environment its command reads
  its repository and host from, and may export `checkedOutChange(merge)`, the change request a branch's
  `branch.<name>.merge` names (GitHub's `refs/pull/<n>/head`), and `headRepository(repo, owner)`, the repository an
  `owner:branch` target's head is in, and the hook hands it to the shared `lib/session-prs.mjs` in a table keyed by that id.
- Pull requests: `change`, `mergedChanges`, `openChanges`, `checks`, `pull`, `diff`, its diff as text,
  `changeEnds(ref, { repo })`, the two commits that diff spans as `{ base, head }`, each its text or null,
  which a local diff reads when the forge refuses one too large,
  where `mergedChanges` and `openChanges` take a `repo` option, the repository the check below names,
  `nodeChange`, the pull request a GraphQL node id names, `changeEdits(repo, n, { host })`, when its body was last edited
  and its title last renamed, `compareFiles(repo, base, head, { host })`, the changed files between two commits, a rename with its old path,
  which a forge may cut short (GitHub lists at most 300), so a caller checks the number against the pull request's own count, and
  `reviewTrail(repo, n, { host })`, what a merge no Human asks for confirms in one call: the head, the base, the first
  100 changed files, the newest 100 reviews, and the first 100 conversation comments, each author's login and whether it
  is a bot, and every editor of a comment ([Merge trust](../review.md#merge-trust)); and the head branch, title, body,
  and the first 100 commit messages, whole or not, for the closing-word check, with the first 100 issues the forge links
  to the pull request to close at the merge, a sidebar link included, whole or not (`closingIssues`, `closingIssuesComplete`).
- The repository: `repo`, `repository`, `branchHead`, the commit a branch points to, `hasCommit(repo, sha, { host })`,
  whether the forge holds a commit on any ref, false only once it confirms it has none (GitHub: a 404 of the commit
  while the same route reads the default branch's head commit), and a throw on any other answer, `contents`, `tree`, one folder of a
  commit's tree with each entry's mode, `visibility(repo, { host })`, `viewer`, `authToken({ host })`, the token the forge's CLI
  signs in to `host` with, from its own login wherever it keeps it, read with no network call (`gh auth token`), and
  `tokenCanPush(repo, { host, token })`, whether that token may push there, by a probe that writes nothing (GitHub: the
  receive-pack advertisement, which answers 200 with that content type only to a token that may write the contents):
  `{ may, why }`, or a throw when the answer says neither; and `tokenReads(repo, { host, token })`, the reads an issue
  session makes that the token may not, by reads that write nothing: `{ missing, unverified, unanswered }`, `missing`
  and `unverified` lists of `{ read, what, permission, why }` with `permission` the forge's own name for what to add
  (GitHub: the repository, its pull requests, the reactions on one, a commit's statuses, its workflow runs, and a pull
  request's check rollup, `unverified` with no pull request yet), and `unanswered` the names of the reads the forge
  could not answer, whatever the reason, which names no permission. It never throws: a probe that fails is unanswered.
- Conversation: `conversationComments`, the comments on the pull request rather than on its diff, each with its `id`, `html_url`, `body`, and author as `user.login` and `user.type` (`Bot` for a bot account), from which the review step finds the review bot's own receipt and status card ([Reviewers](../review.md)), `comment(repo, id, { host, pr })`,
  one of them by id, held to pull request `pr` when the option names it (null for a comment of any other, or one the forge
  does not find), `postComment`, `editComment`, `deleteComment(repo, id)`, and `reactions`.
  `issue(repo, n, { host })` reads one issue as `{ number, state: 'open' | 'closed', title, body, url, change, created, labels }`,
  with `change` true when the number is a pull request, a missing title or body `''`, `created` the ISO time it was
  opened, or null, and `labels` the names of its labels; it is null when the forge does not find the issue, and any other
  failure throws. `aidrian pr delegate` and `aidrian pr file-findings` read the follow-up issue through it.
  `addLabels(repo, n, labels, { host })` adds labels to an issue or pull request, making a label the repository lacks;
  `aidrian pr file-findings` labels the pull request and its follow-up issue through it, and a failure throws.
- Review: `reviews`, `reviewComments`, `reviewsWithComments`, and `reviewThreads`, and `changeEvidence(repo, n, url, { host, withBody })`, which says whether a URL on the pull request's host is one of its comments, reviews, or review comments, found by its id, and with `withBody` gives that item's text too, so the sign-off check refuses an engine post.
- Inline review: `postReview(repo, n, { commitId, body, comments })`, one review of the head with its inline comments
  (`{ path, line, side, body }`), always a plain comment: the adapter sets the event, and takes none. It answers
  `{ refused: false, id, login, comments }`, the review's id, the login the forge answered it with (null with none), and
  its inline comments with their ids, or `{ refused: true }` when the
  forge refuses the review, such as for a line outside the diff (GitHub: any 4xx answer), and throws any other failure:
  shared code reads no status code and no forge message. `reviewComment(repo, n, id)`, one review comment by its id, held
  to pull request `n`, and `deleteReviewComment(repo, id)`: the delete of the engine's own comment for a security finding
  reads it first.
- Replies: `findingThreads(repo, n, { roots })`, the review threads of the pull request, read once a step, up to the
  page that holds the last of `roots`, the root comment ids the caller looks for (every page without them, where a list
  the forge gave only in part throws), each as
  `{ resolved, complete, comments }`, its comments in order in the shape the other comment reads give (`id`, `body`,
  `user.login`, `author_association`), the first its root, `complete` false when the forge gave only part of them;
  `replyToReviewComment(repo, n, commentId, body)`, one reply in the thread review comment `commentId` starts, answering
  the reply with its `id`; `resolveThread(repo, n, commentId, { only })`, which resolves that thread, found by its
  root comment's id, so shared code handles no forge-side thread id (GitHub: a GraphQL node id); and
  `unresolveThread(repo, n, commentId)`, which opens it again, found the same way. With `only`, the ids
  of the comments the caller allows there, `resolveThread` reads the thread again first and resolves nothing when that
  read holds any other comment or is only part of the thread, answering `{ resolved: false, others: true }`. It answers
  `{ resolved: true }` for a resolved thread, `unresolveThread` answers `{ resolved: false }` for an open one, and each
  throws on any failure, so the step tries again. The engine replies once a finding with a thread closes, and opens the
  thread again when the finding opens again ([Replies](../review.md#replies)).
  Every write route, and every read of one comment, is built from a safe positive integer alone, and
  text from a pull request reaches a write as a literal string: on GitHub, JSON on gh's stdin or a raw `-f` field, never
  `-F`, which reads a leading `@` as a file.
- Commits: `commit`, `checkRuns`, `compare`, `deployments` of one commit and `deploymentStatuses` of one deployment,
  and `uploadImages` for a pull request's captures.
- Merge stops, which `aidrian project stop-action` reads and takes (`lib/project-stops.mjs`): `mergeState(repo, ref)`,
  where the pull request of a number or a head branch stands for a merge, with its mergeability and merge state;
  `workflowRun(repo, id, { host })`, one Actions run with its head commit, branch, repository, and attempt;
  `rerunFailedChecks(repo, runs, { host })`, which starts the failed jobs of each workflow run again;
  `branchAllowsForce(repo, branch, { host })`, false when the branch is protected or a ruleset forbids a push that is
  no fast-forward; and `updateBranch(repo, n, { host, expectedHead, method })`, which brings it up to date with its
  base on the forge, only while its head is `expectedHead`, by merging the base in or, with `method: 'rebase'`, by a
  rebase. `changeCommits(repo, n, { host })` lists its commits with their messages, for the auto-merge gate's
  closing-word check ([config.md](../config.md#when-it-is-on)).
- The auto-merge command's merge state (`lib/pr-auto-merge.mjs`): `mergeStatus(repo, n, { host })`, in one read,
  `{ state, merged, mergedAt, head, autoMerge, queued }`: whether the forge merged it, the merge method of an
  auto-merge request or null, and whether a merge queue holds it ([config.md](../config.md#when-it-is-on)).
  `changesOnto(repo, branch, { host })` gives the numbers of the open pull requests based on `branch`, and throws on any
  answer that does not tell, so the command keeps a branch another one needs.
- A project run's preflight (`lib/project-preflight.mjs`), and for the last two every start
  (`lib/project-forge-holds.mjs`): `reviewerSeen(repo, login, { host, limit, counts })`, whether
  the reviewer reviewed, or left a comment whose body `counts` accepts on, any of the repository's last `limit` pull
  requests, as `{ changes, seen }`, a bot's login compared with or without its `[bot]` suffix (preflight's `counts`
  skips a usage-limit notice and a status card that does not yet say the review completed, which show no finished review); `ciWorkflows(repo, { host })`, the names of its active CI workflows;
  `runners(repo, { host })`, the repository's own self-hosted runners as `{ name, online, labels }`, which the runner
  check of the preflight and every start reads (`lib/project-runners.mjs`; GitHub shows them to an administrator of the
  repository alone, lists no runner of its organization or enterprise there, and a read that fails is a note there,
  never a block);
  `refProtection(repo, { host, token })`, `{ branch, protected, why, tags, admin }`: the default branch's name, whether a rule that
  asks for a pull request there binds the signed-in user (true; false; null when the forge shows the rule's settings
  only to an administrator, which the preflight asks of the driver and a start halts on), why not, `admin` true and
  `protected` false for a user who administers the repository, whose token can turn any rule off, and each active tag rule as `{ name, all,
  creation, update, bypass }`: whether it names every tag and excludes none, whether it restricts creating and updating
  a tag, and whether the signed-in user may bypass it (`never` is the only answer the preflight accepts); and
  `workflowSecrets(repo, { host, token })`, `{ secrets, workflowPush }`: how many CI secrets the repository's workflows see,
  its own, those its organization shares, and those of each environment with no required reviewers rule that holds the
  signed-in user (one that prevents self-review, or names only other users; a team may hold that user), or those of
  every environment when the signed-in user is an admin of the repository, since an admin's token can edit an
  environment's protection rules, so no rule holds it (on GitHub `permissions.admin` on the repository's read; a value
  the forge does not give counts as an admin), whatever its deployment branch limit, since a deployment branch rule is no
  hold against code the run pushes. `projectRun.workflowSecretsAccepted` skips this read whole, accepting all current
  and future workflow secret exposure for project runs, so a team sets it only when that is acceptable. And whether the
  signed-in token may push a change to a workflow file (null when the token does not say), which the preflight's blocker only words: secrets block whatever the scope.
  With `token`, both make every read with that token, on `host` alone, so the signed-in user is the token's own
  account; GitHub's adapter puts it in each variable gh reads a token from, with `GH_HOST` unset.
- Links: `compareUrl(repo, from, to)`, the web link that shows the commits from `from` to `to`, which the review
  summary's findings table gives a finding's closing range. It is built only from two full-hex SHAs and the forge's own
  identity of the repository, never from pull request content: GitHub's adapter reads the repository's `html_url` once,
  so a GitHub Enterprise repository links to its own host. It returns null for anything else, and for a read that
  fails: the table then shows the two short SHAs as text.

- The repository check, exported from the adapter's file and given to shared code by `index.mjs` as
  `servedRepository(identity)`: given origin's identity as `repoIdentity` reads it, the repository as the adapter names
  it to its forge, or null when the adapter does not serve it. The hosts it serves are a constant in the adapter's own
  file, `FORGE_HOSTS` (`github.com` alone for GitHub); no config, remote, or cache adds one. GitHub's answers
  `github.com/<owner>/<name>` only for a path of exactly two segments, an owner shaped as a login and a repository name,
  never `.` or `..`. `aidrian session snapshot` asks it before the merged-heads read, and on null calls no forge.

`repoIdentity(value)` is no method: it reads a remote URL or a `-R` value to `{ host, path }` before any forge is chosen,
so it lives in `lib/forges/identity.mjs`, and an adapter neither implements nor carries it.
It reads a host that reaches the same repositories as another, such as `ssh.github.com`, as that one,
and a bare `owner/repo` as a repository on the default forge's host, github.com.
`remoteIdentity(url)`, beside it, reads a remote URL alone: it is null for a URL git reads as a folder on disk, a bare
`vendor/mirror.git` included, so a local path's parts never reach a forge as an owner and a name.
Both read any `file:` URL as a local path, one that names a host, such as `file://github.com/acme/notes`, included.
`aidrian session snapshot` reads origin with it, `aidrian pr checks` each remote it matches `-R` against,
and the [session ledger hook](../hooks.md#session-ledger) each remote's URL and push URL in the folder a command ran in,
so a local remote names no host there.

The payload each method returns is GitHub's, parsed, and its callers read GitHub's field names, but for `changesState`, which answers the forge-neutral row above.
The arguments are GitHub's too: the `fields` strings callers pass to `change`, `mergedChanges`, and `openChanges`
are gh's `--json` names, such as `number,headRefOid`, and the reaction contents, such as `+1`, are GitHub's.
That shape is provisional: it stays as it is until a second adapter shows which fields both forges share,
and that adapter reshapes the payloads, the `fields` and reaction names, and their callers together.

Shared code imports `lib/forges/index.mjs` alone. `test/forge-coupling.test.mjs` fails when code outside `lib/forges/`
imports an adapter module, runs `gh`, builds a `repos/${...}` route, or names `api.github.com`, past its list of what is left.
It fails too on a code block in a skill or an agent source that runs `gh pr checks`: sessions read checks with
`aidrian pr checks`, which applies the project's `github` policy. Prose that only names gh's behavior is not a command.
A rule in `lib/rules/github/` that compares a session's command to `'gh'` is not a coupling: it judges a command and runs none.
The rules' own reads, such as merge-review's and pr-body's, go through `forgeFor` like any shared code.

A second forge will be chosen by a config key, as a tracker is by `tracker.provider`, with a default read from
the remote's hostname for the public forges. `forgeFor` will memoize that choice per `cwd`, since the hooks that call it
answer within 3 s budgets.

### The text a forge such as GitLab needs

An adapter moves the calls. Some text and code still assume GitHub, so each of these needs its branch:

| Where | What it needs |
| --- | --- |
| Skills that run gh in code blocks: `pr-merge-when-green` (8 lines), `pr-screenshot` (7), `pr-review-loop` (3), `pr-write` (2), `knowledge` (1), `session-continue` (1) | The forge's command for each step, or an `aidrian` command that reads through `forgeFor`, as `aidrian pr checks` does. The counts are the fenced lines that run gh across each skill's folder, `references/` and `steps/` included, indented fences too: recount them before the work starts. `pr-review` names gh in prose alone, so it has none |
| `lib/review-gate.mjs`: `repoName`, and the review marker `markerFor` writes | Both keep only `owner/name`, the last two parts of a path, so a namespaced path such as `a/sub/project` loses its namespace and its host. They need the full `repoIdentity` |
| `lib/lesson-signals.mjs` | It builds `https://github.com/<owner>/<name>/pull/<n>` as a lesson's evidence; it needs the forge's own link to a pull request |
| `aidrian session snapshot`: the `PR` and `PRs` words of its `--line` summary (`changesSummary` in `lib/session-prs.mjs`) | GitHub's word for a change request, such as GitLab's `MR` |
| The snapshot's `prs` key, the ledger `prs.jsonl`, its cache `prs-cache.json`, and the module `lib/session-prs.mjs` | GitHub's word for a change request, kept for every forge: a rename moves the key, the files, and every reader of them together |
