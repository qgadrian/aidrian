// The leaf that maps OpenCode's tool names to the standard ones (lib/hosts/opencode-names.mjs): the one table the adapter
// and the bridge read them from. test/opencode-bridge.test.mjs holds it to node: imports alone.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CODEMODE_FLAG_TOOLS, codeModeFlags, codeModeWrapper, configCodeModeFlags, envCodeModeFlags, mcpToolName, NATIVE_NAMES, RAW_NAMES, STANDARD_NAMES, infoRead, standardToolName } from '../plugins/aidrian/lib/hosts/opencode-names.mjs';
import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { configExperimental } from '../plugins/aidrian/lib/hosts/opencode-setup.mjs';
import { SKIP_REQUIRES, SKIP_UNAVAILABLE } from '../scripts/run-failures.mjs';

const MCP = 'linear_save_issue';
// What infoRead gives for a Linear server's save_issue, which OpenCode registers as { name, options: { namespace } }.
const LINEAR = { name: 'save_issue', namespace: 'linear' };
const BUILT_IN = [
  ['shell', 'Bash'], ['read', 'Read'], ['edit', 'Edit'], ['write', 'Write'], ['patch', 'Edit'], ['glob', 'Glob'], ['grep', 'Grep'],
  ['webfetch', 'WebFetch'], ['websearch', 'WebSearch'], ['skill', 'Skill'], ['subagent', 'Agent'], ['question', 'AskUserQuestion'],
  ['todowrite', 'TodoWrite'], ['opencode_list_mcp_resources', 'ListMcpResourcesTool'], ['opencode_read_mcp_resource', 'ReadMcpResourceTool'],
];
const CASES = [
  ...BUILT_IN.map(([tool, standard]) => [tool, undefined, standard]),
  ['shell', LINEAR, null],
  ['read', LINEAR, null],
  ['opencode_read_mcp_resource', LINEAR, null],
  ['opencode_read_mcp_resource', { name: 'read_mcp_resource', namespace: 'opencode' }, 'ReadMcpResourceTool'],
  ['opencode_list_mcp_resources', { name: 'list_mcp_resources', namespace: 'opencode' }, 'ListMcpResourcesTool'],
  ['opencode_read_mcp_resource', { name: 'mcp_resource', namespace: 'opencode_read' }, 'mcp__opencode_read__mcp_resource'],
  ['opencode_list_mcp_resources', { name: 'mcp_resources', namespace: 'opencode_list' }, 'mcp__opencode_list__mcp_resources'],
  [MCP, LINEAR, 'mcp__linear__save_issue'],
  ['linear-server_get_workspace', { name: 'get_workspace', namespace: 'linear-server' }, 'mcp__linear-server__get_workspace'],
  ['my_srv_do_it', { name: 'do_it', namespace: 'my_srv' }, 'mcp__my_srv__do_it'],
  ['srv_a_b', { name: 'a.b', namespace: 'srv' }, 'mcp__srv__a_b'],
  [MCP, undefined, null],
  [MCP, {}, null],
  [MCP, { namespace: 'linear' }, null],
  [MCP, { name: 'save_issue' }, null],
  [MCP, { name: 'get_workspace', namespace: 'linear' }, null],
  ['linear_save_issue', { name: 'issue', namespace: 'linear_save' }, 'mcp__linear_save__issue'],
  ['opencode_worktree_create', { name: 'worktree_create', namespace: 'opencode' }, null],
  ['automation_create', { name: 'create', namespace: 'automation' }, null],
  ['machine_list', { name: 'list', namespace: 'machine' }, null],
  ['machine_copy', { name: 'copy', namespace: 'machine' }, null],
  ['console_watch_watch', { name: 'watch', namespace: 'console_watch' }, null],
  ['browser_click', { name: 'click', namespace: 'browser' }, null],
  ['browser_tabs_list', { name: 'list', namespace: 'browser.tabs' }, null],
  ['a__b_c', { name: 'c', namespace: 'a__b' }, null],
  ['a b_c', { name: 'c', namespace: 'a b' }, null],
  // A standard name another server's tool could carry is not given.
  ['mcp__github__merge_pull_request', { name: '_github__merge_pull_request', namespace: 'mcp' }, null],
  ['mcp__x', { name: '_x', namespace: 'mcp' }, null],
  ['github__x', { name: 'x', namespace: 'github_' }, null],
  ['mcp_x', { name: 'x', namespace: 'mcp' }, 'mcp__mcp__x'],
  ['x_', { name: '', namespace: 'x' }, null],
  ['mcp__linear__save_issue', LINEAR, null],
  ['execute', undefined, null],
  ['Bash', undefined, null],
  ['constructor', undefined, null],
  ['__proto__', undefined, null],
  ['toString', undefined, null],
  ['', undefined, null],
  [null, undefined, null],
  [undefined, undefined, null],
  [42, LINEAR, null],
  [{ name: 'shell' }, undefined, null],
];

test('each OpenCode tool reads as its standard name: a built-in by its name, an MCP tool by its info, and null when neither says', () => {
  for (const [tool, info, expected] of CASES) assert.equal(standardToolName(tool, info), expected, JSON.stringify([tool, info]));
});

test('Code Mode`s execute reads as the wrapper from its own raw info, with no standard name, and nothing else does', () => {
  // What OpenCode 2.7.0 hands the hooks for the wrapper (scripts/opencode-codemode-proof.mjs,
  // test/fixtures/opencode-codemode-proof.json): an info named `execute` with no namespace.
  const outer = { name: 'execute', description: 'Run JavaScript', options: {} };
  for (const [info, codemode] of [[outer, false], [outer, undefined], [{ name: 'execute' }, false]]) {
    assert.equal(codeModeWrapper('execute', info, codemode), true, JSON.stringify([info, codemode]));
    assert.equal(standardToolName('execute', infoRead(info)), null, 'the wrapper does no job a standard name could guard');
  }
  const throwing = Object.defineProperty({ name: 'execute' }, 'options', { get() { throw new Error('a getter that throws'); } });
  // No info, another tool's (a native call renamed `execute`), infoRead's projection, a call inside a program, a
  // namespaced tool, and any other name are no wrapper.
  for (const [tool, info, codemode] of [['execute', undefined, false], ['execute', null, false], ['execute', {}, false],
    ['execute', infoRead(outer), false], ['execute', { name: 'shell', options: {} }, false], ['execute', { name: 'Execute' }, false],
    ['execute', outer, true], ['execute', { name: 'execute', options: { namespace: 'srv' } }, false], ['execute', throwing, false],
    ['srv_execute', { name: 'execute', options: { namespace: 'srv' } }, false], ['shell', outer, false], ['Execute', outer, false],
    [null, outer, false], [undefined, undefined, undefined]]) {
    assert.equal(codeModeWrapper(tool, info, codemode), false, JSON.stringify([tool, info, codemode]));
  }
});

test('the Code Mode flags read from the registry`s tool list: each flag tool with no namespace, and null for a list it cannot read', () => {
  assert.deepEqual(CODEMODE_FLAG_TOOLS, { structured_output: 'codemode_agents', cancel: 'full_codemode' });
  assert.ok(Object.isFrozen(CODEMODE_FLAG_TOOLS));
  const base = [{ name: 'shell' }, { name: 'execute' }, { name: 'interrupt', options: { namespace: 'opencode.session' } }];
  assert.deepEqual(codeModeFlags(base), []);
  assert.deepEqual(codeModeFlags([...base, { name: 'structured_output', options: { codemode: false } }]), ['codemode_agents']);
  assert.deepEqual(codeModeFlags([...base, { name: 'cancel' }]), ['full_codemode']);
  assert.deepEqual(codeModeFlags([{ name: 'structured_output' }, ...base, { name: 'cancel' }]), ['codemode_agents', 'full_codemode']);
  assert.deepEqual(codeModeFlags([...base, { name: 'structured_output', options: { namespace: 'srv' } }]), [], 'an MCP tool of the same name is no flag');
  assert.deepEqual(codeModeFlags([...base, { name: 'constructor' }, { name: '__proto__' }]), []);
  const throwing = Object.defineProperty({ name: 'cancel' }, 'options', { get() { throw new Error('a getter that throws'); } });
  for (const list of [undefined, null, {}, 'shell', [null], [{}], [{ name: 7 }], [throwing]]) {
    assert.equal(codeModeFlags(list), null, JSON.stringify(list));
  }
});

test('the info the leaf reads is the tool`s own name and its namespace, as plain JSON, and {} for anything else', () => {
  assert.deepEqual(infoRead({ name: 'save_issue', description: 'x', options: { namespace: 'linear', codemode: true }, execute() {} }), LINEAR);
  const throwing = Object.defineProperty({ name: 'x' }, 'options', { enumerable: true, get() { throw new Error('a getter that throws'); } });
  for (const info of [{ namespace: 'linear', title: 'x' }, { name: 'x' }, { name: 'x', options: { namespace: 7 } }, { name: 7, options: { namespace: 'x' } },
    { name: 'x', options: null }, null, undefined, 'text', 3, [], throwing, Object.create(null)]) {
    assert.deepEqual(infoRead(info), {}, String(info?.name));
  }
  const read = infoRead({ name: 'save_issue', options: { namespace: 'linear', secret: 'hush' }, secret: 'hush' });
  assert.deepEqual(JSON.parse(JSON.stringify(read)), read, 'what it returns is plain JSON');
  assert.deepEqual(Object.keys(read).sort(), ['name', 'namespace'], 'and holds nothing else of the info');
  assert.equal(standardToolName(MCP, infoRead({ name: 'save_issue', options: { namespace: 'linear' } })), 'mcp__linear__save_issue');
});

test('STANDARD_NAMES is every built-in name the leaf can return, and nothing else', () => {
  assert.ok(Object.isFrozen(STANDARD_NAMES));
  const returned = new Set(CASES.map(([tool, info]) => standardToolName(tool, info)).filter((name) => name !== null && !name.startsWith('mcp__')));
  assert.deepEqual([...STANDARD_NAMES].sort(), [...returned].sort());
  assert.equal(new Set(STANDARD_NAMES).size, STANDARD_NAMES.length);
});

test('RAW_NAMES and NATIVE_NAMES give each standard name OpenCode`s own, the first where two share one, frozen and with no prototype', () => {
  const expected = Object.fromEntries(BUILT_IN.filter(([tool]) => tool !== 'patch').map(([tool, standard]) => [standard, tool]));
  assert.deepEqual({ ...RAW_NAMES }, expected);
  assert.equal(RAW_NAMES.Edit, 'edit', 'Edit is the edit tool`s, not patch`s');
  assert.deepEqual({ ...NATIVE_NAMES }, expected, 'a hook receives each standard name, so the model calls the same tool');
  for (const map of [RAW_NAMES, NATIVE_NAMES]) {
    assert.ok(Object.isFrozen(map));
    assert.equal(Object.getPrototypeOf(map), null, 'no name of Object.prototype is a mapped tool');
  }
  for (const [standard, raw] of Object.entries(RAW_NAMES)) assert.equal(standardToolName(raw), standard);
});

test('an MCP tool`s standard name gives OpenCode`s own, as its registry spells it, and any other name none', () => {
  assert.equal(mcpToolName('mcp__linear__save_issue'), MCP);
  assert.equal(mcpToolName('mcp__linear-server__get_workspace'), 'linear-server_get_workspace');
  assert.equal(mcpToolName('mcp__my server__a.b'), 'my_server_a_b');
  for (const name of ['Bash', 'linear_save_issue', 'mcp__', 'mcp__x', null, 7]) assert.equal(mcpToolName(name), null, String(name));
  for (const [tool, info, standard] of CASES) if (standard?.startsWith('mcp__')) assert.equal(mcpToolName(standard), tool, `${standard} round-trips`);
});

test('the adapter reads names through the leaf: a marked call is its standard name, with OpenCode`s kept, and an unmarked one is unchanged', () => {
  const marked = { hook_event_name: 'PostToolUse', opencode: { version: '2.4.1', info: {} }, tool_name: 'shell', tool_input: { command: 'ls' } };
  assert.deepEqual(opencode.hookInput(marked), { ...marked, tool_name: 'Bash', raw_tool_name: 'shell' });
  const { opencode: _mark, ...unmarked } = marked;
  assert.equal(opencode.hookInput(unmarked), unmarked);
  for (const [tool, standard] of BUILT_IN) assert.deepEqual(opencode.hookInput({ ...marked, tool_name: tool }), { ...marked, tool_name: standard, raw_tool_name: tool }, tool);
  const mcp = { ...marked, tool_name: MCP, opencode: { info: LINEAR } };
  assert.deepEqual(opencode.hookInput(mcp), { ...mcp, tool_name: 'mcp__linear__save_issue', raw_tool_name: MCP });
  for (const call of [{ ...marked, tool_name: MCP }, { ...marked, tool_name: 'constructor' }, { ...mcp, opencode: { info: { name: 'x', namespace: 'linear' } } }]) {
    assert.equal(opencode.hookInput(call), call, call.tool_name);
  }
  assert.deepEqual(['shell', 'edit', 'subagent', MCP, 'mcp__linear__save_issue', 'constructor'].map(opencode.toolName),
    ['Bash', 'Edit', 'Agent', MCP, 'mcp__linear__save_issue', 'constructor']);
  assert.deepEqual(['Edit', 'AskUserQuestion', 'mcp__linear__save_issue', 'NotebookEdit'].map(opencode.nativeToolName), ['edit', 'question', MCP, 'NotebookEdit']);
  assert.deepEqual(['Edit', 'mcp__linear__save_issue'].map(opencode.rawToolName), ['edit', 'mcp__linear__save_issue'], 'a name alone cannot be read back, so an MCP tool keeps its standard name');
});

// The name the registry gives a tool, and so the name a hook receives (lib/hosts/opencode-names.mjs).
const effectiveName = (name, namespace) => (namespace ? `${namespace.replaceAll('.', '_')}_${name}` : name).replace(/[^a-zA-Z0-9_-]/gu, '_');

// The tools the installed OpenCode registers, by the namespace each registers under, where `''` is no namespace: the
// reading `registeredTools` below takes of the host's own executable, recorded here with the version it was read on.
// A tool a flag, the config, or an available model adds is in it too, since the reading does not run the host.
const REGISTERED = {
  '': ['shell', 'read', 'edit', 'write', 'patch', 'glob', 'grep', 'question', 'skill', 'subagent', 'websearch', 'todowrite',
    'execute', 'cd', 'classify', 'handoff', 'cancel', 'structured_output', 'generate_image', 'generate_video'],
  opencode: ['models', 'list_mcp_events', 'list_mcp_resources', 'read_mcp_resource', 'worktree_create', 'worktree_list', 'worktree_remove',
    'artifact_create', 'artifact_read', 'artifact_update', 'artifact_delete'],
  'opencode.session': ['create', 'rename', 'move', 'prompt', 'read', 'search', 'interrupt'],
  automation: ['create', 'update', 'list', 'pause', 'resume', 'delete'],
  machine: ['list', 'copy', 'move', 'forward', 'unforward'],
  console_watch: ['watch', 'unwatch', 'watches', 'events'],
  browser: ['navigate', 'back', 'forward', 'reload', 'stop', 'frames', 'snapshot', 'find', 'evaluate', 'click', 'hover', 'drag', 'fill',
    'fill_form', 'select', 'check', 'press', 'scroll', 'wait', 'screenshot', 'dialog', 'console', 'lighthouse'],
  'browser.tabs': ['list', 'open', 'focus', 'close'],
  'browser.files': ['upload', 'drop', 'list', 'get'],
  'browser.network': ['list', 'get'],
  'browser.trace': ['start', 'stop', 'analyze'],
  'browser.cpu': ['start', 'stop', 'analyze'],
  'browser.heap': ['snapshot', 'summary', 'query', 'object', 'compare'],
};
const READING = {
  version: '2.7.0',
  // What the bridge's Code Mode wrapper rests on (codeModeFacts): one `execute`, inner calls in code mode through the
  // tool executor, and the tools the two Code Mode flags register, the ones codeModeFlags reads.
  codemode: { wrappers: 1, inner: true, flagTools: { structured_output: 'codemode_agents', cancel: 'full_codemode' } },
  tools: Object.entries(REGISTERED).flatMap(([namespace, names]) => names.map((name) => effectiveName(name, namespace))).sort(),
};
const RECORDED = READING.tools;
// A name the leaf maps that this reading no longer found: 2.7.0 replaced the standalone `webfetch` tool with `fetch()`
// inside Code Mode, and the mapping stays for the releases that still register it. Nothing here checks that a retired
// name is really absent; what catches its return is the record's version, since a release that registers it again is
// another release than the one read, and the derived set it is then compared with holds it.
const RETIRED = ['webfetch'];

// The page's list of OpenCode's built-in tools no gate names by a standard name: each entry a tool's name, or a family
// as `<prefix>*`, with its reason.
const PAGE = readFileSync(path.join(import.meta.dirname, '../docs/providers/opencode.md'), 'utf8');
const UNNAMED = 'Built-in tools no gate names by a standard name';
function unnamedEntries(page) {
  const lines = page.split('\n');
  const start = lines.indexOf(`### ${UNNAMED}`);
  if (start === -1) return [];
  const end = lines.findIndex((line, at) => at > start && /^#{1,6} /u.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).map((line) => /^- `([^`]+)`: \S/u.exec(line)?.[1]).filter(Boolean);
}
const covers = (entry, tool) => (entry.endsWith('*') ? tool.startsWith(entry.slice(0, -1)) : tool === entry);
// What the leaf and the list leave out of the recorded tools, and what either holds that is no recorded tool or both hold.
function unaccounted(recorded, entries) {
  const mapped = (tool) => standardToolName(tool) !== null;
  const listed = (tool) => entries.some((entry) => covers(entry, tool));
  return {
    neither: recorded.filter((tool) => !mapped(tool) && !listed(tool)),
    both: recorded.filter((tool) => mapped(tool) && listed(tool)),
    emptyEntries: entries.filter((entry) => !recorded.some((tool) => covers(entry, tool))),
    unrecordedTools: Object.values(RAW_NAMES).filter((tool) => !recorded.includes(tool) && !RETIRED.includes(tool)),
  };
}

test('every tool the reading found is mapped by the leaf or on the page`s list, never both, and each holds only recorded tools', () => {
  assert.equal(new Set(RECORDED).size, RECORDED.length);
  const entries = unnamedEntries(PAGE);
  assert.ok(entries.length > 0, `the page has a "### ${UNNAMED}" list`);
  assert.deepEqual(unaccounted(RECORDED, entries), { neither: [], both: [], emptyEntries: [], unrecordedTools: [] });
});

test('the check fails on a recorded tool neither holds, one both hold, an entry that covers no tool, and a mapping of no recorded tool', () => {
  const entries = unnamedEntries(PAGE);
  assert.deepEqual(unaccounted([...RECORDED, 'frobnicate'], entries).neither, ['frobnicate']);
  assert.deepEqual(unaccounted(RECORDED, [...entries, 'shell']).both, ['shell']);
  assert.deepEqual(unaccounted(RECORDED, [...entries, 'frob*']).emptyEntries, ['frob*']);
  assert.deepEqual(unaccounted(RECORDED.filter((tool) => tool !== 'todowrite'), entries).unrecordedTools, ['todowrite']);
});

// Reading the installed host, so that a release that adds or retires a tool fails this file rather than leaving the
// record short. OpenCode ships as one executable with its JavaScript bundled in, which is the only place the whole
// registry is: a session's tool list is filtered by its agent and its flags, and no route gives the registry itself.
//
// In the bundle a tool is registered as `<registry>.add({ name: <name>, ..., options: { namespace: <namespace> } })`
// inside a `tool.transform(...)` callback, where the same shape inside `command.transform(...)` registers a slash
// command instead, and a built-in tool passes constants rather than literals. Two registrations take their name from a
// value, not a constant, and so are read apart: the browser plugin's, one a row of a list of `on("<dotted name>", ...)`
// definitions it maps onto `browser` and `browser.<prefix>`, and the ones an MCP server or an installed plugin brings,
// which are no part of this record. Code Mode's own `execute` is a plain definition, not a registration.
const NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/u;
// The one value of each identifier the bundle assigns a tool name or a namespace to, or none where two disagree.
function assigned(text, pattern, keep) {
  const found = new Map();
  let hit;
  while ((hit = pattern.exec(text)) !== null) {
    if (!keep(hit[2])) continue;
    found.set(hit[1], found.has(hit[1]) && found.get(hit[1]) !== hit[2] ? null : hit[2]);
  }
  return found;
}

function registeredTools(text) {
  const strings = assigned(text, /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*=\s*"([^"]*)"/gu, (value) => NAME.test(value));
  // A name the bundle passes on through one more constant, such as the tool a Code Mode script's agent returns through.
  const aliases = assigned(text, /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)(?=[,;)}])/gu, () => true);
  const value = (token) => (token.startsWith('"') ? token.slice(1, -1) : strings.get(token) ?? strings.get(aliases.get(token) ?? '') ?? null);
  const names = new Set();
  const unresolved = [];
  const shapes = { registrations: 0, browserRows: 0, codemode: 0 };
  const add = /\.add\(\{\s*name:\s*("[^"]+"|[A-Za-z_$][\w$]*(?:\.[\w$]+)*)/gu;
  let match;
  while ((match = add.exec(text)) !== null) {
    // Back as far as the furthest a registration sits from the transform it is in, 4,404 characters on 2.7.0 (the
    // console plugin's `events`), with room for a release that puts more between them. A transform this cannot see
    // leaves its tools out of the derived set, which the record below then disagrees with.
    const back = text.slice(Math.max(0, match.index - 20_000), match.index);
    if (back.lastIndexOf('tool.transform(') <= back.lastIndexOf('command.transform(')) continue;
    if (!match[1].startsWith('"') && match[1].includes('.')) continue;
    shapes.registrations += 1;
    // Forward as far as the furthest a registration's own `namespace:` sits from its `name:`, 2,151 characters on
    // 2.7.0 (the console plugin's `watch`), clipped at the next registration so it can never read another's.
    const tail = text.slice(match.index, match.index + 8000);
    const next = tail.slice(1).search(/\.add\(\{\s*name:\s*/u);
    const namespace = /namespace:\s*("[^"]+"|[A-Za-z_$][\w$]*)/u.exec(next === -1 ? tail : tail.slice(0, next + 1));
    const read = [value(match[1]), namespace === null ? null : value(namespace[1])];
    if (read[0] === null || (namespace !== null && read[1] === null)) unresolved.push([match[1], namespace?.[1] ?? null]);
    else names.add(effectiveName(read[0], read[1]));
  }
  const list = text.indexOf('on("tabs.list"');
  if (list !== -1) {
    const rows = /\bon\("([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)"/gu;
    rows.lastIndex = list;
    let row;
    while ((row = rows.exec(text)) !== null) {
      const dot = row[1].lastIndexOf('.');
      names.add(effectiveName(dot === -1 ? row[1] : row[1].slice(dot + 1), dot === -1 ? 'browser' : `browser.${row[1].slice(0, dot)}`));
      shapes.browserRows += 1;
      if (row[1] === 'lighthouse') break;
    }
  }
  const wrappers = text.match(/\{\s*name:\s*"execute",\s*description:/gu)?.length ?? 0;
  if (wrappers > 0) { names.add('execute'); shapes.codemode += 1; }
  return { tools: [...names].sort(), unresolved, shapes, codemode: codeModeFacts(text, value, wrappers) };
}

// The host facts the bridge's Code Mode wrapper rests on (lib/hosts/opencode-names.mjs codeModeWrapper and
// codeModeFlags), read from the bundle: `wrappers`, how many tools register under the reserved name `execute`, which
// must be one; `inner`, whether a call a program makes is handed to the tool executor with `codemode` true under the
// script's own context, the path on which it reaches execute.before; and `flagTools`, each tool a Code Mode flag's
// plugin registers only while that flag is on, with its flag. A release that renames these shapes fails the record.
function codeModeFacts(text, value, wrappers) {
  const inner = /\{\.\.\.([\w$]+)\.context,id:[\w$]+\.make\(`call_\$\{\1\.context\.messageID\}_\$\{[\w$]+\}`\),codemode:!0\};return yield\*[\w$]+\(/u.test(text);
  const flagTools = {};
  const gates = [
    // The agents plugin returns before it registers anything while its flag is off.
    [/id:"opencode\.tool\.codemode-agents",effect:.{0,200}?\(yield\*[\w$]+\("(codemode_agents)"\)\)\)return;[^]{0,4000}?\.add\(\{name:([\w$]+|"[^"]+")/u],
    // The cancel plugin registers its tool only from a transform that returns while its flag is off.
    [/id:"opencode\.tool\.cancel",[^]{0,4000}?\.current\(\)\.(full_codemode)\.enabled\)return;[\w$]+\.add\(\{name:([\w$]+|"[^"]+")/u],
  ];
  for (const [gate] of gates) {
    const match = gate.exec(text);
    if (match) flagTools[value(match[2]) ?? match[2]] = match[1];
  }
  return { wrappers, inner, flagTools };
}

// What says a file is the host's own executable with its bundle in it, neither of which any registration shape above
// reads: Bun's root for a single-file executable, and the name OpenCode gives its own config directory. A release that
// renames `tool.transform(` still carries both, so the reader fails on the shapes instead of reporting a missing host.
const MARKERS = ['/$bunfs/root/', 'OPENCODE_CONFIG_DIR'];

// The text of the host's own executable: `file`'s when it carries both markers, else, when `file` is a launcher script,
// that of the first absolute path it names which does, or null when neither is. One hop: a launcher of a launcher is no
// install this has met. A target a shim builds from its own directory is left unfollowed, and said to be unfollowed
// rather than absent, since which spelling such a shim uses is not known here and a scan covering one of them would
// trade a message its reader can act on for a mechanism that is right by luck.
// `latin1` keeps one byte one character, so an offset is a byte; past 0x1fffffe8 bytes, about 536
// million, node refuses the read with ERR_STRING_TOO_LONG, which this reports as its own failure rather than paging.
function bundleText(file) {
  const text = readFileSync(file, 'latin1');
  if (MARKERS.every((marker) => text.includes(marker))) return { file, text };
  if (!text.startsWith('#!')) return null;
  for (const token of text.match(/[~/][^\s"'`;:|&()<>]*/gu) ?? []) {
    const named = token.startsWith('~') ? path.join(homedir(), token.slice(1)) : token;
    try {
      const ran = readFileSync(named, 'latin1');
      if (MARKERS.every((marker) => ran.includes(marker))) return { file: named, text: ran };
    } catch { /* the next path the launcher names */ }
  }
  return null;
}

// The installed OpenCode, through any symlink to it, or null when PATH holds no such file.
function installedOpencode(env = process.env) {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (dir === '') continue;
    try {
      const file = realpathSync(path.join(dir, 'opencode'));
      if (statSync(file).isFile()) return file;
    } catch { /* the next entry of PATH */ }
  }
  return null;
}

const INSTALLED = installedOpencode();
const READ = `read ${path.relative(path.resolve(import.meta.dirname, '..'), import.meta.filename)}'s REGISTERED again`;

test('the record of what OpenCode registers is what the installed OpenCode registers, on the version it says it was read on',
  { skip: INSTALLED === null ? `${SKIP_UNAVAILABLE}opencode is not on PATH` : false }, (t) => {
    // process-proof: only the installed command says which release this machine would run the plugin on.
    const printed = execFileSync(INSTALLED, ['--version'], { encoding: 'utf8', timeout: 60_000 });
    const version = /(\d+\.\d+\.\d+)/u.exec(printed)?.[1];
    assert.ok(version, `${INSTALLED} printed no version, so which release this record is held against is unknown: ${JSON.stringify(printed)}`);
    if (Number(version.split('.')[0]) < 2) return t.skip(`${SKIP_REQUIRES}opencode ${version} is older than 2.0`);
    const bundle = bundleText(INSTALLED);
    assert.ok(bundle, `${INSTALLED} answers as opencode ${version}, carries neither ${MARKERS.join(' nor ')}, and names no absolute path`
      + ` this could follow, one hop, to an executable that carries both (${statSync(INSTALLED).size} bytes), so the record went unread`);
    const { tools, unresolved, shapes, codemode } = registeredTools(bundle.text);
    assert.deepEqual(Object.entries(shapes).filter(([, found]) => found === 0).map(([shape]) => shape), [],
      `these shapes of ${bundle.file} match nothing, so the reader above is what broke, not the record: ${READ} by hand`);
    assert.deepEqual(unresolved, [], `a registration whose name this could not read, so ${READ} by hand`);
    assert.deepEqual(READING.codemode.flagTools, CODEMODE_FLAG_TOOLS, 'the record and the leaf name the same flag tools');
    assert.deepEqual({ version, tools, codemode }, READING, `the installed OpenCode is not the release this record was read on, or registers other tools, so ${READ}`);
  });

test('the reader decides from the file whether it is the host: a launcher reads as the executable it runs, and a script that only prints a version is neither', (t) => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), 'aidrian-opencode-names-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const onPath = path.join(dir, 'opencode');
  // 0700 rather than 0755: a 0755 `#!/bin/sh` program of this name is written as a link to a shared script
  // (scripts/quick-scripts.mjs), and this case is about the bytes on PATH, not about starting them.
  writeFileSync(onPath, '#!/bin/sh\necho "opencode v2.7.0"\n', { mode: 0o700 });
  assert.equal(installedOpencode({ PATH: dir }), onPath, 'PATH finds it, so the case above runs on it rather than skipping as uninstalled');
  assert.equal(bundleText(onPath), null, 'and printing a version makes it no bundle, so that case fails instead of leaving the record unread');
  const host = path.join(dir, 'opencode-host');
  writeFileSync(host, `a bundle carries ${MARKERS.join(' and ')} wherever its tools are`);
  assert.equal(bundleText(host)?.file, host, 'the host`s own executable is read by its markers, not by what its tools look like');
  writeFileSync(onPath, `#!/bin/sh\nexec ${host} "$@"\n`, { mode: 0o700 });
  assert.equal(bundleText(onPath)?.file, host, 'and a launcher is read as the executable it runs');
  // A shim that starts the host through a target built from its own directory, as an npm install's does: unfollowed,
  // which is what the failure above says of it, rather than claimed to be no launcher.
  writeFileSync(onPath, '#!/usr/bin/env node\nrequire("child_process").spawnSync(require("path").join(__dirname, "../bin/opencode"));\n', { mode: 0o700 });
  assert.equal(bundleText(onPath), null, 'a target built from the shim`s own directory is not followed, so the reader claims only that it could not follow it');
  assert.deepEqual(registeredTools(readFileSync(host, 'latin1')).shapes, { registrations: 0, browserRows: 0, codemode: 0 },
    'a bundle whose shapes all stopped matching is the failure above, never a skip');
});

// The Code Mode facts the record pins, read from a bundle shaped as 2.7.0's: each changes the reading when the host
// stops doing what the wrapper rests on, so a release that changes one fails the record test instead of passing it.
test('the Code Mode facts change when the host registers a second execute, stops the code-mode dispatch, or ungates a flag tool', () => {
  const bundle = [
    'tool.transform((T)=>T.add({name:"execute",description:"Run JavaScript"}));',
    'oe={...ge.context,id:gA.make(`call_${ge.context.messageID}_${_}`),codemode:!0};return yield*se(Le,at,Ke,D,oe)',
    'Uo="structured_output";id:"opencode.tool.codemode-agents",effect:p("CodeModeAgentsPlugin")(function*(e){if(!(yield*Qm("codemode_agents")))return;let s=1;yield*e.tool.transform((qe)=>qe.add({name:Uo,options:{codemode:!1}}))',
    'b$="cancel";id:"opencode.tool.cancel",effect:p("CancelTool.Plugin")(function*(e){yield*e.tool.transform((T)=>{if(!l.current().full_codemode.enabled)return;T.add({name:b$,options:{codemode:!1}})})',
  ];
  const facts = (parts) => registeredTools(parts.join('\n')).codemode;
  assert.deepEqual(facts(bundle), READING.codemode);
  assert.equal(facts([...bundle, '{name:"execute",description:"x"}']).wrappers, 2, 'a second tool under the reserved name');
  assert.equal(facts(bundle.with(1, 'oe={...ge.context,id:gA.make(`call_${ge.context.messageID}_${_}`)};return yield*se(Le,at,Ke,D,oe)')).inner, false,
    'inner calls no longer marked as code mode');
  assert.deepEqual(facts(bundle.with(2, bundle[2].replace('if(!(yield*Qm("codemode_agents")))return;', ''))).flagTools, { cancel: 'full_codemode' },
    'structured_output registered whatever the flag');
  assert.deepEqual(facts(bundle.with(3, bundle[3].replace('if(!l.current().full_codemode.enabled)return;', ''))).flagTools,
    { structured_output: 'codemode_agents' }, 'cancel registered whatever the flag');
});

// OPENCODE_FLAGS and a config's `experimental` as OpenCode 2.7.0's flag resolver reads them (`OQ` in the bundle): the
// bridge's two sources beside the registry's list, which another plugin's transform can change.
test('the Code Mode flags OPENCODE_FLAGS and a config document turn on, read as OpenCode reads them', (t) => {
  for (const [value, expected] of [[undefined, []], ['', []], [7, []], ['codemode_agents', ['codemode_agents']], [' full_codemode ,', ['full_codemode']],
    ['all', ['codemode_agents', 'full_codemode']], ['all,-codemode_agents', ['full_codemode']], ['-codemode_agents,all', ['full_codemode']],
    ['codemode_agents,-codemode_agents', []], ['-codemode_agents,codemode_agents', ['codemode_agents']], ['todo,model_speeds,repl', []],
    ['all,-all', []], ['codemode_agents,-all', ['codemode_agents']]]) {
    assert.deepEqual(envCodeModeFlags(value), expected, JSON.stringify(value));
  }
  for (const [experimental, expected] of [[undefined, []], [null, []], ['x', []], [{}, []], [{ codemode_agents: true }, ['codemode_agents']],
    [{ codemode_agents: 'yes' }, []], [{ all_flags: true }, ['codemode_agents', 'full_codemode']], [{ all_flags: true, full_codemode: false }, ['codemode_agents']],
    [{ all_flags: false, full_codemode: true }, ['full_codemode']]]) {
    assert.deepEqual(configCodeModeFlags(experimental), expected, JSON.stringify(experimental));
  }
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-codemode-config-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project');
  for (const folder of [path.join(dir, 'home/.config/opencode'), path.join(project, '.opencode')]) mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(dir, 'home/.config/opencode/opencode.json'), JSON.stringify({ experimental: { codemode_agents: true } }));
  writeFileSync(path.join(project, '.opencode/opencode.jsonc'), '// a comment\n{ "experimental": { "all_flags": true, }, }');
  const env = { HOME: path.join(dir, 'home'), OPENCODE_CONFIG_CONTENT: '{"experimental":{"full_codemode":false}}' };
  assert.deepEqual(configExperimental({ env, root: project }),
    { experimental: [{ full_codemode: false }, { codemode_agents: true }, { all_flags: true }], unread: [] });
  writeFileSync(path.join(project, 'opencode.json'), '{ broken');
  assert.deepEqual(configExperimental({ env: { ...env, OPENCODE_CONFIG_CONTENT: '[1]' }, root: project }).unread.map(({ why }) => why),
    ['it is no JSONC document', 'it is no JSONC document']);
});
