// The one table of OpenCode's tool names and the standard names they stand for, which the adapter (opencode.mjs) reads,
// and the bridge (plugins/aidrian/opencode/bridge.mjs) too, to pick a call's routes by the standard name. It imports
// nothing, not even another lib file, so the bridge loads it in OpenCode's Bun. The name a hook receives is the
// effective name the tool registry gives a tool, `<namespace with "." as "_">_<name>` with each character outside
// [a-zA-Z0-9_-] as `_` (core/src/tool/runtime.ts), where a built-in tool's own name is its `name` constant.
// Which tools a host registers is a reading rather than a rule, so test/opencode-names.test.mjs records the reading it
// was taken from, the version it was read on beside it, and re-reads the installed host against that record.

// Each built-in tool, by the name a hook receives, and the standard tool of the same job. `patch` edits, adds, moves, and
// deletes files, all of which Edit's permission rules govern on Claude Code. `subagent` reads as Agent, the name
// Claude Code gives its subagent tool today; hooks.json matches its older name, Task, beside it. A built-in tool with
// no standard tool of the same job is listed in docs/providers/opencode.md, and test/opencode-names.test.mjs holds the
// two lists to the tools the installed OpenCode registers. `webfetch` is kept for the releases that register it:
// the reading on 2.7.0 found no such tool, since 2.7.0 replaced it with `fetch()` inside Code Mode.
const TABLE = new Map([
  ['shell', 'Bash'], ['read', 'Read'], ['edit', 'Edit'], ['write', 'Write'], ['patch', 'Edit'], ['glob', 'Glob'],
  ['grep', 'Grep'], ['webfetch', 'WebFetch'], ['websearch', 'WebSearch'], ['skill', 'Skill'], ['subagent', 'Agent'],
  ['question', 'AskUserQuestion'], ['todowrite', 'TodoWrite'],
  ['opencode_list_mcp_resources', 'ListMcpResourcesTool'], ['opencode_read_mcp_resource', 'ReadMcpResourceTool'],
]);

// The namespaces OpenCode's own tools register under, a tool of a plugin it ships included, such as `browser` and
// `console_watch`: none of them is an MCP server's, though a server may be named so. An MCP server's namespace is its
// name with each character outside [a-zA-Z0-9_-] as `_` (core/src/tool/mcp.ts), so it holds no `.`, and a namespace
// past this list, one a plugin the project installs registers under included, reads as a server.
const OWN_NAMESPACES = new Set(['opencode', 'automation', 'machine', 'browser', 'console_watch']);
const SERVER = /^[A-Za-z0-9_-]+$/u;

const normalized = (name) => name.replace(/[^a-zA-Z0-9_-]/gu, '_');

// The namespace OpenCode's tool registry gives the MCP server a project configured under `name`: its name with each
// character outside [a-zA-Z0-9_-] as `_`. A config key and the server in a standard tool name are comparable only in
// this form, so a server configured as `team.docs` is the `team_docs` a rule names
// (lib/agent-registration.mjs reads the project's config keys through here).
export const mcpNamespace = (name) => (typeof name === 'string' ? normalized(name) : null);

// The standard name of OpenCode's tool `tool`, whose `info` is what infoRead read of the event's info, or null when the
// name says nothing this table can read. A built-in tool is read by its name. Any other is an MCP tool only when `info`
// names its namespace and its own name, and `tool` is the effective name those give: mcp__<server>__<tool>, from the
// namespace and the tool's own name, never from a split of `tool` on `_`, since a server's name may hold one. A server
// that shares a namespace of OpenCode's own tools, or whose name holds `__` or ends in `_`, which the standard name
// cannot carry apart from another server's, stays null, as does a tool OpenCode itself calls `mcp__...`, which would
// read as the standard name of another tool, and a call a plugin renamed to another tool than its info describes.
export function standardToolName(tool, info) {
  if (typeof tool !== 'string') return null;
  const { name, namespace } = info ?? {};
  // An MCP name can share a resource tool's spelling. Validate its registry
  // identity below, even when the effective name also appears in the table.
  if (TABLE.has(tool) && (!namespace || (namespace === 'opencode' && tool === `opencode_${name}`))) return TABLE.get(tool);
  if (typeof name !== 'string' || name === '' || typeof namespace !== 'string' || !SERVER.test(namespace)) return null;
  if (OWN_NAMESPACES.has(namespace) || namespace.includes('__') || namespace.endsWith('_') || tool.startsWith('mcp__')) return null;
  if (tool !== `${namespace}_${normalized(name)}`) return null;
  return `mcp__${namespace}__${normalized(name)}`;
}

// OpenCode's own session and worktree tools, by namespace and name, each with the decision the blocking hook gives it
// where session guards are on. None maps to a standard name, so no gate of this plugin reads one, and none is judged by
// whether a Human attends: a session a Code Mode `tools.opencode.session.create` starts has no mark of its own, so the
// guards would read it as one a Human attends however it came to run. Each is refused by name, with the guarded way
// to do the same job, rather than as a tool the bridge cannot identify. `move` is not here: the bridge translates a
// session move on its own path (refuseMove). docs/providers/opencode.md, § Optional session guards, holds the table.
const OWN_TOOLS = Object.freeze({
  'opencode.session': Object.freeze({
    create: 'starting a session is reserved for the Human, who opens it in OpenCode, or for `aidrian handoff continue`, whose gate holds every session it starts',
    prompt: 'prompting another session is reserved for the Human, who types the message into that session',
    interrupt: 'interrupting another session is reserved for the Human',
    rename: 'renaming a session is reserved for the Human',
    read: 'reading another session\'s transcript is reserved for the Human',
    search: 'searching other sessions\' transcripts is reserved for the Human',
  }),
  opencode: Object.freeze({
    worktree_create: 'create a task worktree with `aidrian worktree new`, which the guards check',
    worktree_list: 'list worktrees with `git worktree list` in the shell, which the guards check',
    worktree_remove: 'remove one task worktree with `aidrian worktree cleanup plan --only <path>`, then `aidrian worktree cleanup execute --only <path>` with its decisions as JSON on stdin, which it requires: `{}` for a row the plan marks `auto`, which goes only when its pull request merged and its tree is clean, and `{"<path>": "delete"}` for a `confirm` row, written only on the Human\'s decision, plus `--force`, which only the Human authorizes, when that row has uncommitted changes or a detached HEAD with commits on no branch; `--only` keeps every other worktree and the state folder\'s drafts out of the run',
  }),
});

// The refusal { status: 'reserved', reason } of OpenCode's own session or worktree tool `tool`, whose raw `info` the
// event carries, or null for any other tool: the effective name must be the one its info gives, as standardToolName
// requires, so an MCP server that shares a spelling is not read as one.
export function ownToolRefusal(tool, info) {
  const { name, namespace } = infoRead(info);
  const reasons = typeof namespace === 'string' && Object.hasOwn(OWN_TOOLS, namespace) ? OWN_TOOLS[namespace] : null;
  if (!reasons || !Object.hasOwn(reasons, name) || tool !== `${normalized(namespace)}_${normalized(name)}`) return null;
  return { status: 'reserved', reason: `Blocked: aidrian refuses OpenCode's \`${tool}\` where session guards are on: ${reasons[name]}.` };
}

// Whether the call is Code Mode's own `execute`, the wrapper that runs a program of other tools, from the event's own
// `tool`, its raw `info` (never infoRead's, which drops a name that has no namespace) and its `codemode` flag. It has no
// standard name, since it does no job of its own: each tool its program calls reaches the hooks itself, under that
// tool's own name and info with `codemode` true, and is judged there like a direct call
// (scripts/opencode-codemode-proof.mjs). OpenCode 2.7.0 gives the wrapper an info named `execute` with no namespace,
// and the reading in test/opencode-names.test.mjs holds it to the one registration of that name. A call with no info,
// with another tool's info, in code mode, or under a namespace is no wrapper, so it stays an unidentified tool.
export function codeModeWrapper(tool, info, codemode) {
  if (tool !== 'execute' || codemode === true) return false;
  try {
    return info?.name === 'execute' && info.options?.namespace === undefined;
  } catch {
    return false;
  }
}

// The tools OpenCode 2.7.0 registers only while one of its Code Mode flags is on, each with that flag: with
// `codemode_agents` a program can start subagents with agent() and agent.start() and make model calls with llm(), and
// `full_codemode` turns on the rest of Code Mode's unfinished runtime. Neither makes a tool call, so no hook sees them,
// and the registry's tool list is the one place a plugin can read either flag from, whatever set it: OPENCODE_FLAGS,
// a config's `experimental`, `all_flags`, or the build channel. test/opencode-names.test.mjs holds each registration
// to its flag in the host's bundle.
export const CODEMODE_FLAG_TOOLS = Object.freeze({ structured_output: 'codemode_agents', cancel: 'full_codemode' });

// The Code Mode flags OPENCODE_FLAGS turns on, read as OpenCode 2.7.0 reads it (its flag resolver, `OQ` in the bundle):
// a comma list where `-<flag>` turns a flag off, `<flag>` on, and `all` every flag but the opt-in-only ones, which
// neither Code Mode flag is; a flag's own entry wins over `all`, the last entry of a name wins. The registry's list can
// lose a flag's tool to another plugin's transform while the flag stays on, so this is a second source, never the only one.
export function envCodeModeFlags(value) {
  if (typeof value !== 'string') return [];
  const entries = new Map(value.split(',').map((entry) => entry.trim()).filter(Boolean)
    .map((entry) => (entry.startsWith('-') ? [entry.slice(1), false] : [entry, true])));
  return [...new Set(Object.values(CODEMODE_FLAG_TOOLS))].filter((flag) => entries.get(flag) ?? entries.get('all') === true).sort();
}

// The Code Mode flags one config document's `experimental` turns on, read as OpenCode 2.7.0 reads it: `<flag>: true`,
// or `all_flags: true` where the document sets no `<flag>` of its own. Whether a later document turns one off again is
// not read: a flag any document turns on counts, which can only refuse more.
export function configCodeModeFlags(experimental) {
  if (typeof experimental !== 'object' || experimental === null) return [];
  return [...new Set(Object.values(CODEMODE_FLAG_TOOLS))]
    .filter((flag) => experimental[flag] === true || (experimental[flag] === undefined && experimental.all_flags === true)).sort();
}

// The Code Mode flags the registry's tool list `tools` (the plugin context's `tool.list()`) shows on, in a list, empty
// when none is, or null when the list, or an entry of it, cannot be read, which a caller reads as on.
export function codeModeFlags(tools) {
  try {
    if (!Array.isArray(tools)) return null;
    const on = new Set();
    for (const tool of tools) {
      // An entry with no name is no list this reads, so it reads as none.
      if (typeof tool?.name !== 'string') return null;
      const flag = Object.hasOwn(CODEMODE_FLAG_TOOLS, tool?.name) ? CODEMODE_FLAG_TOOLS[tool.name] : undefined;
      if (flag && tool.options?.namespace === undefined) on.add(flag);
    }
    return [...on].sort();
  } catch {
    return null;
  }
}

// The part of a tool's `info` that standardToolName reads, as plain JSON: its own `name` and its `options.namespace`,
// both strings, or {} when either is not. The bridge sends it in the payload as `opencode.info`, so the adapter reads
// the same name the bridge picked the routes by. An info that throws when read reads as {}.
export function infoRead(info) {
  try {
    const name = info?.name;
    const namespace = info?.options?.namespace;
    return typeof name === 'string' && typeof namespace === 'string' ? { name, namespace } : {};
  } catch {
    return {};
  }
}

// Every built-in name standardToolName can return; an MCP tool's is mcp__<server>__<tool>.
export const STANDARD_NAMES = Object.freeze([...new Set(TABLE.values())]);

// The standard name to the name OpenCode gives the tool of that job, the first in the table where two share one (Edit's
// is `edit`): what a hook receives as `raw_tool_name` and the model calls (the adapter's rawToolName and nativeToolName).
const pairs = [...TABLE].reverse().map(([raw, standard]) => [standard, raw]);
export const RAW_NAMES = Object.freeze(Object.assign(Object.create(null), Object.fromEntries(pairs)));
export const NATIVE_NAMES = RAW_NAMES;

// OpenCode's name for the standard MCP tool name `standard`, mcp__<server>__<tool>, as its registry gives it, or null for
// a name of no MCP tool: `<server>_<tool>`, each part with the characters outside [a-zA-Z0-9_-] as `_`.
export function mcpToolName(standard) {
  const match = typeof standard === 'string' ? /^mcp__(.+?)__(.+)$/u.exec(standard) : null;
  return match ? `${normalized(match[1])}_${normalized(match[2])}` : null;
}
