// The leaf that maps OpenCode's tool names to the standard ones (lib/hosts/opencode-names.mjs): the one table the adapter
// and the bridge read them from. test/opencode-bridge.test.mjs holds it to node: imports alone.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { mcpToolName, NATIVE_NAMES, RAW_NAMES, STANDARD_NAMES, infoRead, standardToolName } from '../plugins/aidrian/lib/hosts/opencode-names.mjs';
import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { SKIP_UNAVAILABLE } from '../scripts/run-failures.mjs';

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
  tools: Object.entries(REGISTERED).flatMap(([namespace, names]) => names.map((name) => effectiveName(name, namespace))).sort(),
};
const RECORDED = READING.tools;
// A name the leaf maps that this reading no longer found: 2.7.0 replaced the standalone `webfetch` tool with `fetch()`
// inside Code Mode, and the mapping stays for the releases that still register it.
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

function registeredTools(executable) {
  const text = readFileSync(executable, 'latin1');
  const strings = assigned(text, /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*=\s*"([^"]*)"/gu, (value) => NAME.test(value));
  // A name the bundle passes on through one more constant, such as the tool a Code Mode script's agent returns through.
  const aliases = assigned(text, /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)(?=[,;)}])/gu, () => true);
  const value = (token) => (token.startsWith('"') ? token.slice(1, -1) : strings.get(token) ?? strings.get(aliases.get(token) ?? '') ?? null);
  const names = new Set();
  const unresolved = [];
  const add = /\.add\(\{\s*name:\s*("[^"]+"|[A-Za-z_$][\w$]*(?:\.[\w$]+)*)/gu;
  let match;
  while ((match = add.exec(text)) !== null) {
    const back = text.slice(Math.max(0, match.index - 20_000), match.index);
    if (back.lastIndexOf('tool.transform(') <= back.lastIndexOf('command.transform(')) continue;
    if (!match[1].startsWith('"') && match[1].includes('.')) continue;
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
      if (row[1] === 'lighthouse') break;
    }
  }
  if (/\{\s*name:\s*"execute",\s*description:/u.test(text)) names.add('execute');
  return { tools: [...names].sort(), unresolved };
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
    if (version === undefined) return t.skip(`${SKIP_UNAVAILABLE}opencode --version printed no version`);
    if (Number(version.split('.')[0]) < 2) return t.skip(`${SKIP_UNAVAILABLE}opencode ${version} is older than 2.0`);
    const { tools, unresolved } = registeredTools(INSTALLED);
    if (tools.length === 0) return t.skip(`${SKIP_UNAVAILABLE}opencode ${version} carries no bundle this reads`);
    assert.deepEqual(unresolved, [], `a registration whose name this could not read, so ${READ} by hand`);
    assert.deepEqual({ version, tools }, READING, `the installed OpenCode is not the release this record was read on, or registers other tools, so ${READ}`);
  });
