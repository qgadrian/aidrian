# Agents

Each plugin agent is written once, for every host, and `npm run build` generates what each host loads.
This page is for editing the plugin's own agents.
A project keeps its own agents in `.claude/agents/`, whichever host it dispatches them on, and none of this applies to
them: `aidrian agents sync --opencode` generates a project's OpenCode roles from that folder
([A project's own agents](project-folder.md#a-projects-own-agents)).

| Path | What it holds | Edit it |
| --- | --- | --- |
| `plugins/aidrian/agents-src/<group>/<name>.md` | The agent: neutral frontmatter and the body every host gets | yes |
| `plugins/aidrian/providers/<provider>.json` | What one host decides per agent, such as model, effort, and tools | yes |
| `plugins/aidrian/agent-addons/<name>.<provider>.md` | Optional text only one host gets, after the body | yes |
| `plugins/aidrian/agents/<name>.md` | The Claude Code agent | no, generated |
| `plugins/aidrian/codex/agents/aidrian-<name>.toml` | The Codex role | no, generated |
| `plugins/aidrian/opencode/agents/aidrian-<name>.md` | OpenCode V2 subagent, built only | no, generated |
| `plugins/aidrian/opencode/agents.generated.json` | OpenCode registration fields from the generated Markdown | no, generated |

OpenCode's catalog stays outside `.opencode/agents/`. The plugin does not register it while guards and handoff await verification.
That folder is a project's own: `aidrian agents sync --opencode` generates a project's roles into it, and never the plugin's.
The build parses each generated agent's YAML once and checks the resulting JSON for drift.
The registration helper reads the prompt from Markdown and the fields from JSON without a YAML dependency.
It skips agents visible in the editor or supplied as explicit exclusions and appends generated permissions
after native defaults. Project agents can load after the transform, so the editor alone cannot detect every override.
With a temporary project on OpenCode 2.6.4, `GET /api/agent` listed all 31 subagents and their expected permissions
once discovery finished. That check did not run any agent.

After an edit, run `npm run build`, and commit the sources and the generated files together.
`npm run check` fails while a generated file is missing, stale, extra, or edited by hand.

## Groups

Each agent source sits in one group folder, such as `agents-src/build/`.
The folders are `GROUPS` in `scripts/build.mjs`, and each has one agents table in [Agents and skills](agents-and-skills.md), in the same order.
A test fails when a table and its folder list different agents.

- A group only sorts the sources. An agent's name stays its file name, unique across all groups.
- The generated agents stay in flat folders.
  Claude Code makes a subfolder of a plugin's `agents/` part of the agent's name, so `agents/build/x.md` would load as `aidrian:build:x`.
- `providers/<provider>.json` and `agent-addons/` name an agent without its group.

To add a group, add its folder to `GROUPS` and its table to [Agents and skills](agents-and-skills.md).
The build fails on a source outside a group folder, on a folder not in `GROUPS`, and on one name in two groups.

## Neutral fields

An agent source may set only these fields:

| Field | Value |
| --- | --- |
| `name` | The file name without `.md` |
| `description` | When to use the agent, in at most 160 characters |
| `access` | `read-only` or `write`: whether the agent may create or edit files itself |
| `deny` | Optional list of capabilities to withhold: `commands`, `delegation`, or both, each once |
| `skills` | Plugin skills to preload, by folder name, such as `[knowledge]` |

The body follows the frontmatter unchanged.
The build fails on any other field, on a skill the plugin does not ship,
and on a provider's model or tool name in a neutral field, such as `opus` or `Bash`.
A tool name that is also an English word, such as `Read`, counts only as a whole value or in backticks.

Use `deny: [commands, delegation]` for an agent that should neither run shell commands nor launch another agent.
Direct file edits are separate: `access: read-only` alone still permits commands, which can change files.

| Source | Claude Code denies | OpenCode V2 denies for every resource |
| --- | --- | --- |
| `access: read-only` | `Write`, `Edit`, `NotebookEdit` | `edit` |
| `deny: [commands]` | `Bash` | `shell` |
| `deny: [delegation]` | `Agent` | `subagent` |

Codex roles inherit the spawning session's tools and sandbox. The generator cannot enforce either `deny` value there.
The read-only preamble asks the role to avoid direct edits. Each agent denying commands also needs a Codex add-on with
the line `You are read-only: do not create or edit files, and run only commands that change nothing.`
This still permits commands that change nothing. No corresponding per-role restriction prevents delegation.

## Named agents in the body

A body that names another plugin agent in backticks, such as `` `explorer` ``, gets a generated line on the hosts that
rename them: Codex maps each to `aidrian-<name>`, OpenCode to its agent ID, and both say that any other agent the body
names is the project's own, kept under its own name. The same line carries `NO_SUBSTITUTE` from `scripts/build.mjs`:
a named agent the host does not offer is a blocker to report, never a reason to dispatch another in its place.
Claude Code gets no such line, because it renames nothing and so lists no ID beside a project role's name;
there the `knowledge` skill's agent rule states it alone. `test/project-first-specialists.test.mjs` holds the rule
against the prompt each host loads, the OpenCode catalog and the Codex roles' `developer_instructions`.

## Provider files

Each `providers/<provider>.json` maps an agent name to that host's fields.
An optional `"*"` entry holds defaults for every agent:

```json
{
  "*": { "model": "sonnet", "effort": "medium", "disallowedTools": ["CronCreate", "CronDelete", "..."] },
  "explorer": { "color": "yellow" }
}
```

The fields an entry may set, per provider:

- `claude`: `model`, `effort`, `color`, `tools`, `disallowedTools`, `maxTurns`, `autoCompactWindow`, `memory`, `background`,
  `omitClaudeMd`, `isolation`, `experimental`.
- `codex`: `model`, `model_reasoning_effort`, `model_reasoning_summary`, `model_verbosity`, `features`, `skills`.
- `opencode`: `model`, `permissions`. An empty provider file (`{}`) leaves the parent model in effect.
  The filename supplies the agent ID, the mode is `subagent`, and the prompt asks the agent to load its listed skills.

Each value passes through to the generated agent as it is.
The build fails on an entry for an agent that has no source, and on any other field.
Claude Code ignores `hooks`, `mcpServers`, `permissionMode`, and `initialPrompt` in a plugin agent,
and a Codex role cannot set `sandbox_mode`, `approval_policy`, or `mcp_servers`, so neither list has them.
The fields the build writes from the source, such as `name` and `description`, are refused too.

## Merge order

Each field merges on its own, and the most specific value wins:

1. The provider's `"*"` defaults.
2. The `access` shortcut.
   For `read-only`, Claude Code gets `disallowedTools: [Write, Edit, NotebookEdit]`,
   and the Codex role gets a preamble line telling it not to create or edit files directly.
   Codex has no field for this: a role keeps the sandbox of the session that spawns it.
3. The agent's own provider entry.
   It replaces the shortcut's value for the same field. Claude Code's `disallowedTools` combines the resulting list,
   the source's `deny` tools, then the `"*"` defaults, each once ([Claude Code tools](#claude-code-tools)).
   OpenCode appends the source's `deny` and read-only rules after provider permissions because the last matching rule wins.
4. Project [model settings](config.md#models), overridden by `.aidrian.local.json`, apply to new Claude Code
   sessions and to Codex roles after reinstallation. OpenCode's installed agents take neither file: `scripts/opencode-project-agents.mjs`
   prints the team's `models.opencode.agents` choices into definitions a person copies into OpenCode's settings
   ([project model defaults](providers/opencode.md#project-model-defaults)), and with the `orchestration: true` plugin option the
   cockpit reads both files to assign a role's model and effort at a coordinated launch
   ([coordinated sessions](providers/opencode.md#coordinated-sessions-and-personal-settings)).

The build fails when a Claude Code entry undoes `access`:
a `read-only` agent that can still use `Write`, `Edit`, or `NotebookEdit`, or a `write` agent that can use neither `Write` nor `Edit`.

## Claude Code tools

A plugin agent gets every built-in tool its `disallowedTools` does not name, apart from those Claude Code withholds from
subagents, and every tool's definition goes with every request it makes, cached or not. So `providers/claude.json`
takes away the tools a dispatched agent would otherwise get and never uses:

- The `"*"` entry's `disallowedTools` lists `CronCreate`, `CronDelete`, `CronList`, `RemoteTrigger`,
  `PushNotification`, and `SendUserFile`. No plugin agent called them in 16,278 recorded subagent runs, and a foreground
  subagent gets them otherwise. Every agent carries them. `NotebookEdit` stays: Claude Code edits a notebook only
  through it, so a write agent in a project with notebooks needs it, and a read-only agent denies it anyway.
- An agent whose instructions never tell it to dispatch another agent also denies `Agent`, the largest built-in (about
  5.5K tokens in the main-thread measurement below). Claude Code gives `Agent` to a subagent, foreground or background,
  below its spawn-depth limit, so this rule removes it wherever the agent would otherwise have it; the saving on a
  dispatch is not measured. Review and specialist agents such as `code-reviewer`, `security-engineer`, and
  `critic` deny it. Agents that coordinate or dispatch keep it, and so does `architect`, whose instructions send it to
  `explorer`.

The default never lists `AskUserQuestion`, `EnterPlanMode`, `ExitPlanMode`, `ScheduleWakeup`, or `Workflow`. Claude
Code withholds them from an ordinary named dispatch with the plugin's agent settings
([Claude Code's subagent docs](https://code.claude.com/docs/en/sub-agents#available-tools); `ExitPlanMode` stays for a
subagent in plan mode, and a conversation fork inherits its parent's tools). So denying them saves such a dispatch
nothing, and it breaks an agent run as the main thread, such as `claude --agent aidrian:orchestrator`, which asks the
Human through `AskUserQuestion`.

The figures are main-thread turns, not dispatches: a one-line agent run with `claude -p --max-turns 1
--output-format json` and the same tool servers. A request carried 48,984 tokens with every tool, 46,409 without twelve
unused built-ins (the default's six, `NotebookEdit`, and the five tools above), and 40,949 without `Agent` too. What
the shipped lists save a dispatched agent is not measured.

Two things never go in, and a test in `test/build.test.mjs` fails on either:

- A `tools` allowlist. It cuts more, to about 21K tokens in that setup, but it also drops every MCP tool the agent does
  not name, and agents use tracker, error, and database servers whose names differ per user.
- `ToolSearch` on the deny list. Deferred MCP tools load through it; without it they load in full, about 600K tokens a
  request in the same setup. `Skill`, `LSP`, `SendMessage`, `TaskStop`, `Monitor`, `WebFetch`, and `WebSearch` stay
  too: agents call them. So do the main-thread tools above.

The six default denials apply only to Claude Code.

## Adding a provider

This is the agents' part of a new host; [Adding a host](providers/adding-a-host.md#adding-a-host) lists the rest.
A host such as OpenCode needs two things here:

1. `plugins/aidrian/providers/opencode.json`, with the agents' OpenCode settings.
2. An `opencode` entry in `GENERATORS` in `scripts/build.mjs`:
   the folder its agents go in, the file name per agent, the fields an entry may set, what `access` sets,
   and a function that writes one agent from its source and its merged settings.

The build fails on a provider file without a generator, and on a generator without its provider file.
Once the generator exists, `<name>.opencode.md` add-ons work too.
