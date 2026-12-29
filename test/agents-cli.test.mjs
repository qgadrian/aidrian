// `aidrian agents preview | sync --opencode`: what it writes, what it keeps, what it refuses, and what it never
// overwrites. Every case runs on its own mkdtemp Git checkout, through cliCall in the test's own process.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { SOURCE_FOLDER, registration, removalChange } from '../plugins/aidrian/lib/agent-registration.mjs';
import { failedRemovalLine, remove } from '../plugins/aidrian/lib/agents-cli.mjs';
import { ATTENDED_CAVEAT, EXTERNAL_CAVEAT, PERMISSION_CAVEAT, PRECEDENCE_CAVEAT } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { DEFINITION_CAP, SCAN_BUDGET } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import { GENERATED_MARKER, TARGET_FOLDER } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { faultEnv } from './agents-sync-fault.mjs';
import { cliCall } from './cli-call.mjs';

const target = (id) => `${TARGET_FOLDER}/${id}.md`;

const definition = ({ name = 'local-reviewer', description = 'Reviews a change against the project rules.', extra = [], body = 'Review the change.' } = {}) => [
  '---',
  `name: ${name}`,
  `description: ${description}`,
  ...extra,
  '---',
  '',
  body,
  '',
].join('\n');

function fixture(t) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'aidrian-agents-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  // process-proof: the command refuses to run outside a Git checkout, which only a real repository makes it accept
  execFileSync('git', ['init', '-q', cwd]);
  mkdirSync(path.join(cwd, SOURCE_FOLDER), { recursive: true });
  const put = (file, text) => {
    mkdirSync(path.join(cwd, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(cwd, file), text);
  };
  const get = (file) => readFileSync(path.join(cwd, file), 'utf8');
  const run = (...args) => cliCall(['agents', ...args], { cwd });
  const source = (id, options) => put(`${SOURCE_FOLDER}/${id}.md`, definition({ name: id, ...options }));
  return { cwd, put, get, run, source };
}

// `aidrian check` reads this inventory in every project an OpenCode install answers for, so what it loads to do it is
// the check's own start-up cost, and any import-time fault in what it loads is the check's failure. The skill-ID
// reading it needs is four lines over a literal map, and taking it from the bridge's entry point pulled the bridge,
// its session hooks, its output reader and its briefs in behind it.
const SPECIFIERS = /^\s*(?:import|export)\b[^'"]*?\bfrom\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]|\bimport\(\s*['"`]([^'"`]+)/gmu;
const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian');

// Every file of this plugin the module `from` loads, directly or through another, by its path from the plugin folder.
function loadedBy(from) {
  const seen = new Set();
  const left = [path.resolve(PLUGIN, from)];
  while (left.length) {
    const file = left.pop();
    const relative = path.relative(PLUGIN, file);
    if (seen.has(relative)) continue;
    seen.add(relative);
    for (const match of readFileSync(file, 'utf8').matchAll(SPECIFIERS)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (specifier.startsWith('.')) left.push(path.resolve(path.dirname(file), specifier));
    }
  }
  return seen;
}

test('reading a project`s agents loads no part of the OpenCode bridge', () => {
  const loaded = loadedBy('lib/agent-registration.mjs');
  assert.equal(loaded.has('opencode/skill-catalog.mjs'), true, 'the skill-ID reading comes from the leaf that holds the catalog');
  for (const each of ['opencode/install.mjs', 'opencode/bridge.mjs', 'opencode/session-hooks.mjs', 'opencode/output.mjs', 'opencode/briefs.mjs', 'opencode/agents.mjs']) {
    assert.equal(loaded.has(each), false, `${each} is loaded to read a project's agents`);
  }
  // The leaf itself imports nothing, so nothing can come in behind it either.
  assert.deepEqual([...loadedBy('opencode/skill-catalog.mjs')], ['opencode/skill-catalog.mjs']);
  assert.equal(loadedBy('opencode/install.mjs').has('opencode/bridge.mjs'), true, 'the walk does find what is there');
});

test('sync writes a definition OpenCode loads, reports it up to date, and rewrites it when the source changes', async (t) => {
  const { get, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Grep, Glob'] });
  assert.match((await cliCall(['--help'], { cwd: '.' })).stdout, /aidrian agents preview/);

  const checked = await run('sync', '--opencode', '--check');
  assert.equal(checked.status, 1);
  assert.match(checked.stdout, /local-reviewer: not registered \(\.opencode\/agents\/local-reviewer\.md\)/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });

  const dry = await run('sync', '--opencode', '--dry-run');
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /local-reviewer: would write \.opencode\/agents\/local-reviewer\.md/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });

  const written = await run('sync', '--opencode');
  assert.equal(written.status, 0, written.stderr);
  assert.match(written.stdout, /local-reviewer: wrote \.opencode\/agents\/local-reviewer\.md/);
  const text = get(target('local-reviewer'));
  assert.equal(text.startsWith(`---\n${GENERATED_MARKER}\n`), true);
  assert.match(text, /\nmode: subagent\n/);
  assert.match(text, /"action":"read"/);
  assert.match(text, /Review the change\.\n$/);
  assert.match((await run('sync', '--opencode')).stdout, /up to date/);
  assert.equal((await run('sync', '--opencode', '--check')).status, 0);

  source('local-reviewer', { extra: ['tools: Read'], body: 'Review only the diff.' });
  const drifted = await run('sync', '--opencode', '--check');
  assert.equal(drifted.status, 1);
  assert.match(drifted.stdout, /local-reviewer: out of sync \(\.opencode\/agents\/local-reviewer\.md\)/);
  assert.match((await run('sync', '--opencode', '--dry-run')).stdout, /local-reviewer: would rewrite/);
  const again = await run('sync', '--opencode');
  assert.equal(again.status, 0);
  assert.match(again.stdout, /local-reviewer: rewrote/);
  assert.match(get(target('local-reviewer')), /Review only the diff\./);
  assert.doesNotMatch(get(target('local-reviewer')), /"action":"grep"/);
});

// `aidrian check` asks for this inventory in every project an OpenCode install answers for, and reports only names,
// refusals and retirements from it, so the render every write needs is left out of that answer.
test('the inventory a check asks for renders no definition', async (t) => {
  const { cwd, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  const named = registration(cwd, { names: true });
  assert.deepEqual(named.roles.map((role) => [role.id, role.state, role.text]), [['local-reviewer', 'unregistered', null]]);
  assert.deepEqual(named.roles[0].actions, ['read', 'edit', 'shell']);
  assert.equal((await run('sync', '--opencode')).status, 0);
  const after = registration(cwd, { names: true });
  assert.deepEqual(after.roles.map((role) => [role.state, role.text]), [['registered', null]]);
  // The writing answer renders it, and that is the only difference between the two.
  assert.match(registration(cwd).roles[0].text ?? '', /"action":"shell"/);
});

test('a generated definition whose source is gone is removed, and the removal is reported first', async (t) => {
  const { cwd, get, run, source } = fixture(t);
  source('local-reviewer');
  assert.equal((await run('sync', '--opencode')).status, 0);
  rmSync(path.join(cwd, SOURCE_FOLDER, 'local-reviewer.md'));
  const checked = await run('sync', '--opencode', '--check');
  assert.equal(checked.status, 1);
  assert.match(checked.stdout, /local-reviewer: generated with no source left/);
  assert.match((await run('sync', '--opencode', '--dry-run')).stdout, /would remove/);
  assert.equal(typeof get(target('local-reviewer')), 'string');
  const removed = await run('sync', '--opencode');
  assert.equal(removed.status, 0);
  assert.match(removed.stdout, /local-reviewer: removed/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
});

test('a hand-written definition is kept byte for byte and reported, in either spelling of the folder', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  source('local-editor');
  const own = '---\ndescription: "Ours."\nmode: subagent\n---\n\nOurs alone.\n';
  put(target('local-reviewer'), own);
  put('.opencode/agent/local-editor.md', own);
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /local-reviewer: hand-written; kept, not regenerated: \.opencode\/agents\/local-reviewer\.md/);
  assert.match(result.stdout, /local-editor: hand-written; kept, not regenerated: \.opencode\/agent\/local-editor\.md/);
  assert.equal(get(target('local-reviewer')), own);
  assert.equal(get('.opencode/agent/local-editor.md'), own);
  assert.throws(() => get(target('local-editor')), { code: 'ENOENT' });
  assert.equal((await run('sync', '--opencode', '--check')).status, 0);
});

test('a definition claiming another role`s ID stops the whole run and writes nothing', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  put('.opencode/agents/other.md', '---\nname: elsewhere\ndescription: "Claims a name."\n---\n\nBody.\n');
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.opencode\/agents\/other\.md: its frontmatter claims the role "elsewhere", not "other"/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
  assert.equal((await run('preview')).status, 1);
});

test('an ID a config file also defines is refused for that ID alone, naming the file', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  source('local-editor');
  put('opencode.json', `${JSON.stringify({ agents: { 'local-reviewer': { mode: 'subagent' } } }, null, 2)}\n`);
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /local-reviewer: also defined in a config file; also defined in opencode\.json/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
  assert.equal(typeof get(target('local-editor')), 'string');
});

test('a role that lost tools says so in its own prompt and in the output', async (t) => {
  const { get, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, ToolSearch, mcp__supabase__execute_sql', 'model: sonnet'] });
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /local-reviewer: ignored: model/);
  assert.match(result.stdout, /local-reviewer: not mapped: ToolSearch \(dependent checks unresolved\)/);
  const text = get(target('local-reviewer'));
  // The MCP tool carries as its own rule, so the role is no longer told it is blocked on it; the rest of the line stays.
  assert.match(text, /Tools your source grants are unavailable to you here: ToolSearch\./);
  assert.doesNotMatch(text, /mcp__supabase__execute_sql/);
  assert.match(text, /Report work that needs them as blocked with the tool named, and never substitute another route\./);
  assert.match(text, /Settings of your source that do not apply here: model\./);
  assert.match((await run('preview')).stdout, /not mapped: ToolSearch/);
});

// The rule the source's MCP tool becomes, and the one thing an agent definition cannot declare with it: the server.
test('an MCP tool carries as the rule OpenCode asks it by, and names a server the project has not configured', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, mcp__supabase__execute_sql'] });
  const missing = await run('sync', '--opencode');
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stdout, /local-reviewer: MCP server not declared by this project for OpenCode: supabase;.*aidrian mcp sync --opencode/);
  const text = get(target('local-reviewer'));
  assert.match(text, /\npermissions: \[\{"action":"\*","resource":"\*","effect":"deny"\},\{"action":"read","resource":"\*","effect":"ask"\},\{"action":"supabase_execute_sql","resource":"\*","effect":"ask"\}\]\n/);
  assert.doesNotMatch(text, /"effect":"allow"/);
  assert.doesNotMatch(text, /Tools your source grants are unavailable to you here/);
  // With the server declared in the project's own OpenCode config, the same rules carry with no warning at all.
  put('opencode.json', `${JSON.stringify({ mcp: { servers: { supabase: { type: 'local', command: ['true'] } } } }, null, 2)}\n`);
  const declared = await run('sync', '--opencode');
  assert.equal(declared.status, 0, declared.stderr);
  assert.doesNotMatch(declared.stdout, /MCP server not configured/);
  assert.equal(get(target('local-reviewer')), text);
  assert.equal((await run('sync', '--opencode', '--check')).status, 0);
});

// R3-9: the sync prints a role's refusal, so a parenthesised scope in a refused rule would reach its output too. The
// redaction is in the mapping both readers share, so this names the rule without the value.
test('a refused MCP rule reaches the output without its parenthesised value', async (t) => {
  const { get, run, source } = fixture(t);
  source('scoped-mcp', { extra: ['tools: [Read, "mcp__files__read(/private/customer/*)"]'] });
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /scoped-mcp: refused: "mcp__files__read\(\.\.\.\)": an MCP rule carries no pattern in parentheses/);
  assert.doesNotMatch(result.stdout + result.stderr, /private|customer/);
  assert.throws(() => get(target('scoped-mcp')), { code: 'ENOENT' });
  const preview = await run('preview');
  assert.match(preview.stdout, /mcp__files__read\(\.\.\.\)/);
  assert.doesNotMatch(preview.stdout + preview.stderr, /private|customer/);
});

test('an MCP rule this mapping cannot carry exactly refuses that role by name', async (t) => {
  const { get, run, source } = fixture(t);
  source('globbed', { extra: ['tools: Read, mcp__supabase__*'] });
  source('local-reviewer', { extra: ['tools: Read, mcp__supabase__execute_sql'] });
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /globbed: refused: "mcp__supabase__\*": an MCP rule names one tool; a glob would carry every tool its server offers/);
  assert.throws(() => get(target('globbed')), { code: 'ENOENT' });
  assert.equal(typeof get(target('local-reviewer')), 'string', 'one refusal does not hold back the other roles');
});

test('a refused role writes nothing and exits 1 while every supported role is written', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  source('local-editor', { extra: ['permissionMode: acceptEdits'] });
  source('scoped', { extra: ['tools: Bash(git diff:*)'] });
  put(`${SOURCE_FOLDER}/aidrian-reviewer.md`, definition({ name: 'aidrian-reviewer' }));
  // An anchored list is read now, so what stands for a source the reader refuses is one no parser reads.
  put(`${SOURCE_FOLDER}/broken.md`, '---\nname: broken\ndescription: Reviews.\ntools: "Read\n---\n\nBody.\n');
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /local-editor: refused: permissionMode "acceptEdits" has no OpenCode equivalent/);
  assert.match(result.stdout, /scoped: refused: Expected plain tool names/);
  assert.match(result.stdout, /aidrian-reviewer: refused: its file name is no usable OpenCode agent ID/);
  assert.match(result.stdout, /broken: refused: line 4: missing closing "quote/);
  assert.equal(typeof get(target('local-reviewer')), 'string');
  for (const id of ['local-editor', 'scoped', 'aidrian-reviewer', 'broken']) {
    assert.throws(() => get(target(id)), { code: 'ENOENT' }, id);
  }
  // preview says the same about the same state, and never fails for it.
  const seen = await run('preview');
  assert.equal(seen.status, 0);
  assert.match(seen.stdout, /local-editor: refused: permissionMode "acceptEdits" has no OpenCode equivalent/);
});

test('a source whose name does not match its file name, or with no description, is refused', async (t) => {
  const { run, put, source } = fixture(t);
  put(`${SOURCE_FOLDER}/local-reviewer.md`, definition({ name: 'other-name' }));
  put(`${SOURCE_FOLDER}/no-description.md`, '---\nname: no-description\n---\n\nBody.\n');
  source('ok');
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /local-reviewer: refused: its frontmatter name "other-name" is not "local-reviewer"/);
  assert.match(result.stdout, /no-description: refused: no description in its frontmatter/);
});

test('a subfolder and a file that is not Markdown are left out of the sources', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  put(`${SOURCE_FOLDER}/notes.txt`, 'not a definition\n');
  put(`${SOURCE_FOLDER}/group/nested.md`, definition({ name: 'nested' }));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /notes|nested/);
  assert.throws(() => get(target('nested')), { code: 'ENOENT' });
});

// A write that fails names the file it was for, and the roles written before it keep their lines, so the output says
// what stands. Run as a real folder permission, not a stubbed call: the failure is the filesystem's.
test('a write that fails names its file and leaves the roles already written standing', async (t) => {
  const { cwd, get, run, source } = fixture(t);
  source('a-reviewer');
  source('z-reviewer');
  assert.equal((await run('sync', '--opencode')).status, 0);
  source('z-reviewer', { body: 'Review it again.' });
  const folder = path.join(cwd, TARGET_FOLDER);
  chmodSync(folder, 0o500);
  let result;
  try {
    result = await run('sync', '--opencode');
  } finally {
    chmodSync(folder, 0o700);
  }
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.opencode\/agents\/z-reviewer\.md: not written \(EACCES\); rerun sync after resolving it/);
  assert.match(result.stdout, /a-reviewer: up to date/);
  assert.doesNotMatch(get(target('z-reviewer')), /Review it again\./);
});

test('a folder the scan cannot read whole stops the run and registers nothing', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  for (let each = 0; each <= SCAN_BUDGET.entries; each += 1) put(`${SOURCE_FOLDER}/filler-${each}.txt`, 'x\n');
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.claude\/agents: \d+ entries, over 200; nothing is registered from a scan that cannot read the folder whole/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
});

// A source whose **bytes** could not be read is the source failing, not this reader, so it retires nothing: the
// definition an earlier sync
// wrote from a source that was readable then is working state, and removing it on an unreadable source would destroy
// that state on no evidence. The role is still refused, by itself, and the run still exits 1.
test('a source that cannot be read leaves its generated definition exactly where it is', async (t) => {
  const { cwd, get, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  source('other-reviewer');
  assert.equal((await run('sync', '--opencode')).status, 0);
  const written = get(target('local-reviewer'));
  assert.match(written, /"action":"shell"/);

  // process-proof: the refusal is the filesystem's own, and a stubbed read would not prove what the command does with it
  chmodSync(path.join(cwd, `${SOURCE_FOLDER}/local-reviewer.md`), 0o000);
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /local-reviewer: refused: \.claude\/agents\/local-reviewer\.md: not a readable regular file/);
  assert.doesNotMatch(result.stdout, /local-reviewer: removed/, result.stdout);
  assert.equal(get(target('local-reviewer')), written, 'the working definition is untouched');
  // Every other role is unaffected: a source speaks for its own role alone.
  assert.equal(typeof get(target('other-reviewer')), 'string');
});

// An entry that is not an unlinked regular file was left out of the sources altogether, so the ID went with it and the
// generated definition read as one whose source was gone: a sync removed a working role silently, exiting 0. Each kind
// is refused by name now, and retires nothing, since none of them says what the role grants. A link is refused rather
// than followed, which is the checkout exporter's verdict too, and keeps a source from resolving outside the project.
test('a source that is a link, a broken link, or no regular file is refused by name and retires nothing', async (t) => {
  const shapes = [
    ['a working link', (cwd, file) => {
      const target_ = path.join(cwd, 'elsewhere.md');
      writeFileSync(target_, definition({ name: 'local-reviewer' }));
      symlinkSync(target_, file);
    }, /a link, where an unlinked regular file is expected/],
    ['a broken link', (cwd, file) => symlinkSync(path.join(cwd, 'nothing-here.md'), file), /a link, where an unlinked regular file is expected/],
    ['a directory', (cwd, file) => mkdirSync(file), /not a regular file/],
  ];
  for (const [what, make, reason] of shapes) {
    const { cwd, get, run, source } = fixture(t);
    source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
    assert.equal((await run('sync', '--opencode')).status, 0, what);
    const written = get(target('local-reviewer'));
    const file = path.join(cwd, `${SOURCE_FOLDER}/local-reviewer.md`);
    rmSync(file);
    make(cwd, file);

    const result = await run('sync', '--opencode');
    assert.equal(result.status, 1, `${what}: ${result.stdout}`);
    assert.match(result.stdout, new RegExp(`local-reviewer: refused: \\.claude/agents/local-reviewer\\.md: ${reason.source}; replace it with a regular file, then run again$`, 'mu'), what);
    assert.doesNotMatch(result.stdout, /local-reviewer: removed/, `${what}: ${result.stdout}`);
    assert.doesNotMatch(result.stdout, /up to date/, `${what}: ${result.stdout}`);
    assert.equal(get(target('local-reviewer')), written, `${what}: the working definition is untouched`);
  }
});

// The other half of that rule, on the host's own behaviour: its scan is a file glob, so a directory whose name ends
// `.md` is loaded as no definition and claims no role. Held by a test of its own, since the two write-failure cases
// that would also break if it changed are about the failed write and not about this.
test('a directory whose name ends .md in a folder the host reads claims no role', async (t) => {
  const { cwd, get, run, source } = fixture(t);
  source('local-reviewer');
  mkdirSync(path.join(cwd, `${TARGET_FOLDER}/stray.md`), { recursive: true });
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /local-reviewer: wrote \.opencode\/agents\/local-reviewer\.md/);
  assert.doesNotMatch(result.stdout, /stray/, result.stdout);
  assert.equal(typeof get(target('local-reviewer')), 'string');
  assert.equal((await run('sync', '--opencode', '--check')).status, 0);
});

// The same rule on the other side, said rather than left to be traced: the host would load what a link points at, so a
// definition folder holding one leaves the role it claims unknown and stops the run by name.
test('a linked definition in a folder the host reads stops the run by name', async (t) => {
  const { cwd, get, run, source } = fixture(t);
  source('local-reviewer');
  mkdirSync(path.join(cwd, '.opencode/agents'), { recursive: true });
  writeFileSync(path.join(cwd, 'elsewhere.md'), '---\ndescription: "Theirs."\nmode: subagent\n---\n\nTheirs.\n');
  symlinkSync(path.join(cwd, 'elsewhere.md'), path.join(cwd, '.opencode/agents/other.md'));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^\.opencode\/agents\/other\.md: a link, where an unlinked regular file is expected, so which role it defines is unknown; replace it with a regular file, then run again$/mu);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' }, 'nothing is registered while the run is stopped');
});

// A stale **grant** goes whatever else the run cannot do; a stale definition does not. Over budget, a role whose
// grants did not narrow keeps the file it had, and one whose grants did narrow loses it.
test('an over-budget run retires only the roles whose grants narrowed', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('narrowed-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  source('reworded-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  // The filler is installed first, so the folders are already nearly full when the two rewrites below are judged.
  // Each write is now judged on its own (blockedWrites), so the role this test is about has to be a **blocked** write:
  // a fixture where it fits is a fixture where nothing retires, whatever its name says.
  assert.equal((await run('sync', '--opencode')).status, 0);
  const kept = get(target('reworded-reviewer'));
  assert.match(get(target('narrowed-reviewer')), /"action":"shell"/);
  // The folders OpenCode reads are filled by hand-written definitions rather than by more sources, so the source scan
  // stays well inside its own budget and only the target folder is near its cap.
  const head = '---\ndescription: "Theirs."\nmode: subagent\n---\n\n';
  let pad = SCAN_BUDGET.bytes - Buffer.byteLength(kept, 'utf8') - Buffer.byteLength(get(target('narrowed-reviewer')), 'utf8') - 20_000;
  for (let each = 0; pad > 0; each += 1) {
    const take = Math.min(pad, 60_000);
    put(`${TARGET_FOLDER}/theirs-${each}.md`, head + 'x'.repeat(take - head.length));
    pad -= take;
  }

  // Both grow past what is left, so both writes are blocked. One narrows its grant as it grows; the other only
  // changes its instructions, which is out of sync and grants nothing new.
  // The narrowing one grows more, so it is judged after the other: a shrinking write would simply be written, which
  // is what this rule now allows, and then nothing here would be refused at all.
  source('narrowed-reviewer', { extra: ['tools: Read'], body: 'xxxxxxxx\n'.repeat(6_000) });
  source('reworded-reviewer', { extra: ['tools: Read, Write, Edit, Bash'], body: 'xxxxxxxx\n'.repeat(3_000) });
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(`${result.stdout}${result.stderr}`, /narrowed-reviewer: refused: writing it would leave the folders OpenCode reads at/, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /narrowed-reviewer: removed \.opencode\/agents\/narrowed-reviewer\.md/, result.stdout);
  assert.throws(() => get(target('narrowed-reviewer')), { code: 'ENOENT' }, 'a grant the source no longer yields stays installed');
  assert.doesNotMatch(result.stdout, /reworded-reviewer: removed/, result.stdout);
  assert.match(result.stdout, /reworded-reviewer: refused: writing it would leave the folders OpenCode reads at/);
  assert.equal(get(target('reworded-reviewer')), kept, 'a role that granted nothing new keeps the definition it had');
  // And a role that fits is untouched by another role's refusal: the hand-written padding is still kept, not removed.
  assert.equal(typeof get(`${TARGET_FOLDER}/theirs-0.md`), 'string');
});

// What the installed file grants is read off its frontmatter alone. Read from the whole file, a `permissions:` line in
// the role's own instructions answered for a table this reader cannot read back, so a deny-only example in the body
// made a shell grant read as no wider than a read-only source, and the over-budget run that cannot replace that file
// left it installed with the wider rules.
test('an over-budget run retires an installed table it cannot read back, whatever its instructions say', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('edited-reviewer', { extra: ['tools: Read'] });
  // Its generated file, hand-edited to a permission table written as a YAML block list, with a deny-only example
  // standing at the start of a line of the prompt. The marker is untouched, so the file is still this command's own.
  put(target('edited-reviewer'), [
    '---', GENERATED_MARKER, 'description: "Reviews a change."', 'mode: subagent', 'permissions:',
    '  - action: "*"', '    resource: "*"', '    effect: deny', '  - action: shell', '    resource: "*"',
    '    effect: ask', '---', '', 'Review the change. Write its table as', 'permissions: [{"action":"*","resource":"*","effect":"deny"}]', '',
  ].join('\n'));
  // The folders are filled by hand-written definitions, and this role's own source grows, so **its** write is the one
  // the budget blocks: with each write judged on its own, a fixture where it fits is one where nothing retires.
  const head = '---\ndescription: "Theirs."\nmode: subagent\n---\n\n';
  let pad = SCAN_BUDGET.bytes - 40_000;
  for (let each = 0; pad > 0; each += 1) {
    const take = Math.min(pad, 60_000);
    put(`${TARGET_FOLDER}/theirs-${each}.md`, head + 'x'.repeat(take - head.length));
    pad -= take;
  }
  source('edited-reviewer', { extra: ['tools: Read'], body: 'xxxxxxxx\n'.repeat(6_000) });
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /edited-reviewer: refused: writing it would leave the folders OpenCode reads at/, result.stdout);
  assert.match(result.stdout, /edited-reviewer: removed \.opencode\/agents\/edited-reviewer\.md/);
  assert.throws(() => get(target('edited-reviewer')), { code: 'ENOENT' }, 'the rules it carried are not left installed');
});

// The other half of the rule above, which the docs promise an operator can predict: a **successful rewrite** is the
// path that keeps the file. With a source that still carries over, a plan the folders take, and an edit that leaves
// the role's identity alone, the same hand edit -- the same unreadable block-list table, the same deny-only example in
// the body -- is out of sync, not retired, and the sync writes this command's own table over it in place. Read as an
// unconditional retirement, the docs told an operator their edited role would be removed on the first sync, while the
// sync rewrote it.
//
// **This case is the rewrite, and claims nothing about the runs that do not reach it.** Those are a precondition list
// the guide owns, not a catalogue here
// (docs/project-folder.md#what-replaces-a-hand-edited-generated-definition); sibling cases hold the ones that have
// been reached, each named for its own condition, and a reader after the next one finds it by that list rather than by
// a comment here that would have to be updated to stay true.
test('a hand edit the sync can rewrite is out of sync, and is rewritten in place rather than retired', async (t) => {
  const { get, run, put, source } = fixture(t);
  source('edited-reviewer', { extra: ['tools: Read'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const generated = get(target('edited-reviewer'));
  // The same file the over-budget case uses: the marker untouched, so it is still this command's own, a table written
  // as a YAML block list, which this reader cannot read back, and a deny-only example at the start of a body line.
  put(target('edited-reviewer'), [
    '---', GENERATED_MARKER, 'description: "Reviews a change."', 'mode: subagent', 'permissions:',
    '  - action: "*"', '    resource: "*"', '    effect: deny', '  - action: shell', '    resource: "*"',
    '    effect: ask', '---', '', 'Review the change. Write its table as', 'permissions: [{"action":"*","resource":"*","effect":"deny"}]', '',
  ].join('\n'));
  const checked = await run('sync', '--opencode', '--check');
  assert.equal(checked.status, 1);
  assert.match(checked.stdout, /edited-reviewer: out of sync \(\.opencode\/agents\/edited-reviewer\.md\)/, checked.stdout);
  assert.doesNotMatch(checked.stdout, /edited-reviewer: (removed|would remove)/, checked.stdout);
  const dry = await run('sync', '--opencode', '--dry-run');
  assert.match(dry.stdout, /edited-reviewer: would rewrite \.opencode\/agents\/edited-reviewer\.md/, dry.stdout);
  assert.doesNotMatch(dry.stdout, /edited-reviewer: would remove/, dry.stdout);
  const written = await run('sync', '--opencode');
  assert.equal(written.status, 0, `${written.stdout}${written.stderr}`);
  assert.match(written.stdout, /edited-reviewer: rewrote \.opencode\/agents\/edited-reviewer\.md/, written.stdout);
  assert.doesNotMatch(written.stdout, /edited-reviewer: removed/, written.stdout);
  // In place, and nothing of the edit survives: the file is what the source makes now, shell grant and all gone.
  assert.equal(get(target('edited-reviewer')), generated);
  assert.doesNotMatch(get(target('edited-reviewer')), /"action":"shell"/);
});

// The third answer a hand edit can get, which neither page admitted: an edit that changes which role the file claims.
// The marker is kept, so the file is still this command's own, and the source still carries over -- but a frontmatter
// `name` other than the file stem makes discovery ambiguous for every role, and the run stops before any role is
// judged. Documented as rewrite-in-place, this read as a promise the command keeps for every edit under a fitting
// plan, while all four modes refuse and leave the edit exactly where it is.
test('a hand edit that claims another role stops every mode, and leaves the edit where it is', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('edited-reviewer', { extra: ['tools: Read'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  // The generated file with one line added: the marker untouched, and a `name` that is not its stem.
  const claiming = get(target('edited-reviewer')).replace(`${GENERATED_MARKER}\n`, `${GENERATED_MARKER}\nname: other-reviewer\n`);
  put(target('edited-reviewer'), claiming);
  const stop = /\.opencode\/agents\/edited-reviewer\.md: its frontmatter claims the role "other-reviewer", not "edited-reviewer", its file name, so discovery is ambiguous for every role; rename or move it, then run again/u;
  for (const args of [['preview'], ['sync', '--opencode', '--check'], ['sync', '--opencode', '--dry-run'], ['sync', '--opencode']]) {
    const result = await run(...args);
    assert.equal(result.status, 1, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    assert.match(`${result.stdout}${result.stderr}`, stop, args.join(' '));
    // No role is judged at all: nothing is reported out of sync, written, rewritten or removed.
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /out of sync|would rewrite|rewrote|removed/u, args.join(' '));
    assert.equal(get(target('edited-reviewer')), claiming, `${args.join(' ')}: the edit is left exactly where it is`);
  }
});

// A key the mapping does not read is recorded by name, and its value is neither read nor judged. No host ever loads a
// source -- the folders a host reads roles from are all under `.opencode/`, and the sources are in `.claude/agents` --
// and the definition this command generates carries the names of the dropped keys and none of their text, so there is
// nothing a value of theirs could break. Judging them refused forms every other reader accepts, and a refused source
// retires the role an earlier sync generated, so each refusal took a role a project had running.
test('a source is registered whatever the values of the keys the mapping does not read', async (t) => {
  const { get, put, run } = fixture(t);
  put(`${SOURCE_FOLDER}/local-reviewer.md`, [
    '---',
    'name: local-reviewer',
    'description: Reviews a change against the project rules.',
    'tools: Read, Grep, Glob',
    'model: sonnet # fallback: haiku',
    'thresholds: {1: a, 2: b}',
    'escapes: ["\\u0041", \'it\'\'s\']',
    'servers:',
    '  - one',
    '    - two',
    '---',
    '',
    'Review the change.',
    '',
  ].join('\n'));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /local-reviewer: wrote \.opencode\/agents\/local-reviewer\.md/);
  // The keys the mapping does read are read unchanged, and the ones it does not are named to the role, never quoted.
  const text = get(target('local-reviewer'));
  assert.match(text, /description: "Reviews a change against the project rules\."/);
  assert.deepEqual(JSON.parse(/^permissions: (\[.*\])$/mu.exec(text)[1]).map((rule) => `${rule.action}:${rule.effect}`),
    ['*:deny', 'read:ask', 'grep:ask', 'glob:ask']);
  assert.match(text, /Settings of your source that do not apply here: model, thresholds, escapes, servers\./);
  assert.doesNotMatch(text, /sonnet|haiku|one|two/u, 'no text of a value the mapping dropped reaches the definition');
  assert.equal((await run('sync', '--opencode', '--check')).status, 0);
});

// **The narrowing the parser brings.** An ignored key's value is still never resolved -- no tag applied, no alias
// followed, no judgement of what it means -- but the document it stands in is now parsed as a whole, so a source that
// is not YAML at all is refused where it used to be read for the keys the mapping needs. That is the host's own
// answer: every folder a role is loaded from is read with a real YAML parser, so a document this one refuses is one no
// host reads a role from, and registering from it generated a role for a file the host would not load.
test('a source whose ignored value is not YAML at all is refused, naming the line', async (t) => {
  const { get, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read', 'escapes: ["\\q"]'] });
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /local-reviewer: refused: line 5: invalid escape sequence \\q/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
});

// Where a value ends is a question both readers of a definition must ask, and it is not the question of whether the
// value is YAML. The plugin reads the source's own keys, and those keys decide what the role may do: an unclosed
// `model: [` above a `tools: Read, Bash` leaves that `tools` a line YAML reads as data inside the collection, so a
// reader that took it for the field would grant a role from a line that is no field at all. The source is refused by
// the span rule, and because the bytes were read and this reader is what could not read them, the definition an
// earlier sync generated for **that** role goes with the refusal. Another role's definition is untouched by it.
test('a mapped key below a value that does not end on its own line grants nothing', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('settled-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const installed = readFileSync(path.join(cwd, target('settled-reviewer')));
  put(`${SOURCE_FOLDER}/local-reviewer.md`, [
    '---', 'name: local-reviewer', 'description: Reviews.', 'model: [', 'tools: Read, Bash', '---', '', 'Review.', '',
  ].join('\n'));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  // The parser names the line the open collection ran into, which is the mapped key it would have swallowed.
  assert.match(result.stdout, /local-reviewer: refused: line 5: flow sequence in block collection must be sufficiently indented and end with a \]/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' }, 'no definition is written from the swallowed line');
  // The refusal takes this role's own definition and no other: `settled-reviewer` is untouched by it.
  assert.deepEqual(readFileSync(path.join(cwd, target('settled-reviewer'))), installed);
});

// The other half of that rule, and the destructive half: punctuation inside a plain scalar is not syntax. An
// apostrophe in a description, a stray bracket in one, or a quote inside an item of a flow sequence all read as the
// characters they are. Reading them as openers refused the definition, and on a file the host loads it stopped the
// whole run, so one apostrophe anywhere in a project would have cost it every role.
test('ordinary punctuation in a value is no unterminated value, in a source or in a definition already there', async (t) => {
  const { get, put, run } = fixture(t);
  put(`${SOURCE_FOLDER}/local-reviewer.md`, [
    '---', 'name: local-reviewer', "description: Reviewer's notes [draft], \"as written\"",
    'tools: [Read, Grep]', 'models: [a, a"b]', 'notes: Review tasks [draft', '---', '', 'Review.', '',
  ].join('\n'));
  put('.opencode/mode/theirs.md', '---\ndescription: "Theirs."\nnotes: Reviewer\'s own [draft\n---\n\nTheirs.\n');
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /local-reviewer: wrote \.opencode\/agents\/local-reviewer\.md/);
  assert.match(get(target('local-reviewer')), /description: "Reviewer's notes \[draft\], \\"as written\\""/);
  assert.match(get(target('local-reviewer')), /Settings of your source that do not apply here: models, notes\./);
});

// A file whose frontmatter block never closes is a file this reader could not frame, which is not the same answer as a
// file with no frontmatter at all: the first is a limit of this reader, the second a source that says nothing. Both
// take the installed definition now -- an unestablished source fails closed -- but they say different things about
// why, and only the second claims the translation read the source.
test('a frontmatter block that never closes says so, and claims its stem where the host would load it', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const installed = readFileSync(path.join(cwd, target('local-reviewer')));
  put(`${SOURCE_FOLDER}/local-reviewer.md`, '---\nname: local-reviewer\ndescription: Reviews.\n\nReview.\n');
  const refused = await run('sync', '--opencode');
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /local-reviewer: refused: line 1: its frontmatter block is opened by "---" and never closed/);
  // A limit of this reader, so the installed grant goes and the line says the revocation is not installed either.
  assert.match(refused.stdout, /local-reviewer: removed \.opencode\/agents\/local-reviewer\.md, since this reader could not establish its source/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
  assert.equal(typeof installed, 'object');

  // The same shape in a folder the host reads claims that file's own stem, and the run reports it and goes on.
  put('.opencode/mode/theirs.md', '---\ndescription: "Theirs."\nname: something\n\nTheirs.\n');
  const discovered = await run('sync', '--opencode');
  assert.equal(discovered.status, 1, 'the source above is still refused, which is what this exit says');
  assert.match(discovered.stdout, /theirs: hand-written; kept, not regenerated: \.opencode\/mode\/theirs\.md; its frontmatter could not be read \(line 1: its frontmatter block is opened by "---" and never closed\)/);
  assert.doesNotMatch(discovered.stderr, /theirs/u, 'no file stops the run for what its frontmatter might have held');
});

// Clearing a tool list is the plainest revocation a source can carry, and both spellings of it must revoke. A bare
// `tools:` was refused as a value this reader could not establish, which preserves the installed definition, while
// `tools: ""` reached the verdict that retires it: one spelling kept the shell grant the other took away.
test('every spelling of an emptied tool list retires the grant it revokes', async (t) => {
  // One checkout for every spelling: each round installs the shell-capable role again, clears the list the next way
  // and must lose the same grant, so the spellings are varied in the same project rather than in seven of them.
  const { get, run, source } = fixture(t);
  for (const cleared of ['tools:', 'tools: ""', 'tools: # cleared', 'tools: null', 'tools: ~', "tools: ''", 'tools: "" # cleared']) {
    source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
    assert.equal((await run('sync', '--opencode')).status, 0, cleared);
    assert.match(get(target('local-reviewer')), /"action":"shell"/, cleared);
    source('local-reviewer', { extra: [cleared] });
    const result = await run('sync', '--opencode');
    assert.equal(result.status, 1, cleared);
    assert.match(result.stdout, /local-reviewer: refused: `tools` has an empty value; write a value, or leave the key out/, cleared);
    assert.match(result.stdout, /local-reviewer: removed \.opencode\/agents\/local-reviewer\.md/, cleared);
    assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' }, cleared);
  }
});

// A comment after a flow collection is a comment; a hash inside one of its quoted items is part of that item. Reading
// the first spaced hash as a comment cut the collection in half and refused `tools` as an unterminated sequence, which
// is a false refusal on the keys the mapping actually reads -- the half of this reader that measures clean against a
// real parser.
// Both spellings of a quoted item, because only the double-quoted one was covered when this was first fixed and the
// single-quoted one kept its bug: YAML's only escape inside single quotes is the doubled apostrophe, and reading the
// first of that pair as the closing quote cut the value at a hash after it, or left the collection open over one.
test('a hash inside a quoted item is part of it, in either quote, and a comment after the collection is not', async (t) => {
  const { get, run, source } = fixture(t);
  const asked = (text) => JSON.parse(/^permissions: (\[.*\])$/mu.exec(text)[1]).filter((rule) => rule.effect === 'ask').map((rule) => rule.action);
  source('local-reviewer', { extra: [
    'tools: [Read, Grep] # the usual',
    'models: ["a #1", b] # a note',
    "notes: ['it'' #one', 'two'] # and one more",
    "aside: 'it'' #one'",
  ] });
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.deepEqual(asked(get(target('local-reviewer'))), ['read', 'grep'], 'the comment went, the tools stayed');

  // The item's own hash reaches the mapping, which refuses it for what it is -- no plain tool name -- rather than for a
  // sequence this reader cut short. A scoped rule spelled with the doubled apostrophe must reach it too: that refusal
  // is what retires a definition whose source has narrowed, and a value cut short never gets there.
  for (const tools of ['tools: ["Read #1", "Grep"]', "tools: ['Bash(git diff:*)'' #scoped']", "tools: ['Read'' #1']"]) {
    source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
    assert.equal((await run('sync', '--opencode')).status, 0, tools);
    assert.ok(asked(get(target('local-reviewer'))).includes('shell'), tools);
    source('local-reviewer', { extra: [tools] });
    const refused = await run('sync', '--opencode');
    assert.equal(refused.status, 1, tools);
    assert.match(refused.stdout, /local-reviewer: refused: Expected plain tool names/, tools);
    assert.doesNotMatch(refused.stdout, /unterminated flow sequence|does not end on its own line/u, `${tools}: the value was read whole`);
    // And because the mapping reached its verdict, the wider rules of the earlier sync are gone.
    assert.match(refused.stdout, /local-reviewer: removed \.opencode\/agents\/local-reviewer\.md/, tools);
    assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' }, tools);
  }
});

// **What cannot be read decides which way a refusal fails**, and the two unreadables are not the same thing.
//   unread         the bytes are unavailable. The source is what cannot be read, nothing says its content changed, and
//                  the installed file came from a source that was readable when it was written: it stands. Retiring
//                  here would make one symlink a denial of every role in the project.
//   unestablished  the bytes were read and the content is in hand; this reader is what could not read it. The installed
//                  grant then stands on an untrusted reader's say-so, so the grant goes. A source narrowing a shell to
//                  a read-only role must not keep the shell because the reader could not parse the file around it.
test('a refusal of this reader fails closed, and one of the bytes preserves', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  const install = async () => {
    source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
    assert.equal((await run('sync', '--opencode')).status, 0);
    const installed = readFileSync(path.join(cwd, target('local-reviewer')));
    assert.match(installed.toString('utf8'), /"action":"shell"/);
    return installed;
  };

  // Frontmatter this reader cannot establish, while the source revokes the shell: the file goes, and the line says
  // the reading failed, that the revocation is not installed either, and what to do about it.
  await install();
  source('local-reviewer', { extra: ['tools: Read', 'model: one', 'model: two'] });
  const unestablished = await run('sync', '--opencode');
  assert.equal(unestablished.status, 1);
  assert.match(unestablished.stdout, /local-reviewer: refused: `model` \(line 6\): the key appears twice/);
  assert.match(unestablished.stdout, /local-reviewer: removed \.opencode\/agents\/local-reviewer\.md, since this reader could not establish its source: whatever that source now grants, a revocation included, is not installed; fix the frontmatter at the line its refusal names and run again/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' }, 'the shell it could not vouch for is gone');

  // The bytes of the source, not this reader: the installed definition is left byte for byte where it was.
  const installed = await install();
  chmodSync(path.join(cwd, `${SOURCE_FOLDER}/local-reviewer.md`), 0o000);
  let unread;
  try {
    unread = await run('sync', '--opencode');
  } finally {
    chmodSync(path.join(cwd, `${SOURCE_FOLDER}/local-reviewer.md`), 0o600);
  }
  assert.equal(unread.status, 1);
  assert.match(unread.stdout, /local-reviewer: refused: \.claude\/agents\/local-reviewer\.md: not a readable regular file/);
  assert.doesNotMatch(unread.stdout, /local-reviewer: removed/, unread.stdout);
  assert.deepEqual(readFileSync(path.join(cwd, target('local-reviewer'))), installed, 'byte for byte where it was');

  // An installed definition that demonstrably grants nothing past the deny-all has no grant to revoke, so a source
  // this reader cannot establish costs it nothing: there is nothing there to fail closed about.
  const denyOnly = `---\n${GENERATED_MARKER}\ndescription: "Reviews."\nmode: subagent\npermissions: [{"action":"*","resource":"*","effect":"deny"}]\n---\n\nReview it.\n`;
  put(target('local-reviewer'), denyOnly);
  source('local-reviewer', { extra: ['tools: Read', 'model: one', 'model: two'] });
  const nothingToLose = await run('sync', '--opencode');
  assert.equal(nothingToLose.status, 1);
  assert.match(nothingToLose.stdout, /local-reviewer: refused: `model` \(line 6\): the key appears twice/);
  assert.doesNotMatch(nothingToLose.stdout, /local-reviewer: removed/, nothingToLose.stdout);
  assert.equal(get(target('local-reviewer')), denyOnly, 'a role granting nothing keeps the file it had');

  // A source that was read and does not carry over: its installed rules are rules this mapping would not write now,
  // and its line makes the other claim -- the translation read it and will not carry it.
  await install();
  source('local-reviewer', { extra: ['tools: Read', 'permissionMode: acceptEdits'] });
  const understood = await run('sync', '--opencode');
  assert.equal(understood.status, 1);
  assert.match(understood.stdout, /local-reviewer: refused: permissionMode "acceptEdits" has no OpenCode equivalent/);
  assert.match(understood.stdout, /local-reviewer: removed \.opencode\/agents\/local-reviewer\.md$/mu);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
});

// **These two were fixtures that pinned a defect.** Both shapes are ordinary YAML a real loader reads -- a note folded
// over the line below it, and a comment above an indentless tool list -- and both were asserted here as deletions of an
// installed role, which turned the reader's own bugs into this suite's contract. They assert the role **survives** now:
// an edit to an ignored note, or a comment above a list, changes what the role is granted by nothing at all.
test('an ordinary edit a loader reads keeps the role it belongs to, and its grant', async (t) => {
  const shapes = [
    ['a note folded over the line below it', ['tools: Read, Write, Edit, Bash', 'notes: First line', '  [draft'],
      ['read', 'edit', 'shell']],
    ['a comment above an indentless tool list', ['tools: # only read', '- Read'], ['read']],
    ['a comment above an indented tool list', ['tools: # only read', '  - Read', '  - Grep'], ['read', 'grep']],
    ['a nested block scalar holding a bracket', ['tools: Read', 'notes:', '  body: |', '    [a', '    b'], ['read']],
  ];
  for (const [what, extra, granted] of shapes) {
    const { get, put, run, source } = fixture(t);
    source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
    assert.equal((await run('sync', '--opencode')).status, 0, what);
    assert.match(get(target('local-reviewer')), /"action":"shell"/, what);

    put(`${SOURCE_FOLDER}/local-reviewer.md`, [
      '---', 'name: local-reviewer', 'description: Reviews a change.', ...extra, '---', '', 'Review it.', '',
    ].join('\n'));
    const result = await run('sync', '--opencode');
    assert.equal(result.status, 0, `${what}: ${result.stdout}${result.stderr}`);
    assert.doesNotMatch(result.stdout, /local-reviewer: (refused|removed)/u, `${what}: nothing about this edit refuses the role`);
    const text = get(target('local-reviewer'));
    assert.deepEqual(JSON.parse(/^permissions: (\[.*\])$/mu.exec(text)[1]).filter((rule) => rule.effect === 'ask').map((rule) => rule.action),
      granted, `${what}: the grant is what the source says, read as a loader reads it`);
  }
});

// The retirement those two used to stand for, on a source that really is one this reader cannot establish: the same
// key twice, which no loader reads either. Every mode says it in its own words.
test('a source this reader cannot establish loses its installed grant', async (t) => {
  const { cwd, get, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  assert.match(get(target('local-reviewer')), /"action":"shell"/);

  source('local-reviewer', { extra: ['tools: Read', 'model: one', 'model: two'] });
  const previewed = await run('preview');
  assert.equal(previewed.status, 0);
  assert.match(previewed.stdout, /local-reviewer: generated for a source this reader could not establish, so whatever that source now grants is not installed \(\.opencode\/agents\/local-reviewer\.md\)/);
  const checked = await run('sync', '--opencode', '--check');
  assert.equal(checked.status, 1);
  assert.match(checked.stdout, /local-reviewer: generated for a source this reader could not establish/);
  const dry = await run('sync', '--opencode', '--dry-run');
  assert.equal(dry.status, 1, 'the role is refused, which this exit says');
  assert.match(dry.stdout, /local-reviewer: would remove: generated for a source this reader could not establish, so whatever that source now grants is not installed \(\.opencode\/agents\/local-reviewer\.md\)/);
  assert.equal(typeof get(target('local-reviewer')), 'string', 'a dry run removes nothing');

  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /local-reviewer: removed \.opencode\/agents\/local-reviewer\.md, since this reader could not establish its source/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
  assert.equal(typeof cwd, 'string');
});

// A source the translation stops carrying over leaves the rules of an earlier sync installed, so its generated file is
// retired. Tightening a Bash grant to a scoped rule is the shape that found it: the role is refused from then on, and
// the shell permission of the earlier sync would otherwise stay available to every session that dispatches it.
test('a generated definition whose source became refused is retired, and every mode says so', async (t) => {
  const { get, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  assert.match(get(target('local-reviewer')), /"action":"shell"/);

  source('local-reviewer', { extra: ['tools: Read, Bash(git diff:*)'] });
  const previewed = await run('preview');
  assert.equal(previewed.status, 0);
  assert.match(previewed.stdout, /local-reviewer: refused: Expected plain tool names/);
  assert.match(previewed.stdout, /local-reviewer: generated for a source the translation no longer carries over \(\.opencode\/agents\/local-reviewer\.md\)/);
  const checked = await run('sync', '--opencode', '--check');
  assert.equal(checked.status, 1);
  assert.match(checked.stdout, /local-reviewer: generated for a source the translation no longer carries over/);
  // Every mode means every mode, `--dry-run` included: it is the one whose purpose is reading a deletion before it
  // happens, so it names the reason rather than saying only that something would go.
  assert.match((await run('sync', '--opencode', '--dry-run')).stdout, /local-reviewer: would remove: generated for a source the translation no longer carries over \(\.opencode\/agents\/local-reviewer\.md\)/);
  assert.match(get(target('local-reviewer')), /"action":"shell"/);

  const written = await run('sync', '--opencode');
  assert.equal(written.status, 1);
  assert.match(written.stdout, /local-reviewer: removed \.opencode\/agents\/local-reviewer\.md/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
});

// A config entry added after a sync generated the same ID leaves two definitions for one role. Which one the host gives
// the role is proven by nothing here, so neither is rewritten or retired and `--check` fails on it, rather than
// reporting the project up to date while two layers claim the ID.
test('an ID a config file defines while a generated definition stands is a conflict in every mode', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  assert.equal((await run('sync', '--opencode')).status, 0);
  const written = get(target('local-reviewer'));
  put('opencode.json', `${JSON.stringify({ agents: { 'local-reviewer': { mode: 'subagent' } } }, null, 2)}\n`);
  for (const args of [['preview'], ['sync', '--opencode', '--dry-run'], ['sync', '--opencode', '--check'], ['sync', '--opencode']]) {
    const result = await run(...args);
    assert.equal(result.status, args.includes('preview') ? 0 : 1, args.join(' '));
    assert.match(result.stdout, /local-reviewer: defined twice; also defined in opencode\.json, and \.opencode\/agents\/local-reviewer\.md defines it here too; remove one of the two/, args.join(' '));
    assert.equal(get(target('local-reviewer')), written, args.join(' '));
  }
});

// `.claude/agents` may be a real folder under a `.claude` that is a link to a personal configuration folder, and every
// read below follows that link, so a check of the leaf alone would read one person's private definitions and write
// their descriptions and prompts into files a project is told to commit.
test('a linked folder above the sources is refused, and nothing below it is read', async (t) => {
  const { cwd, get, run } = fixture(t);
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), 'aidrian-agents-home-'));
  t.after(() => rmSync(elsewhere, { force: true, recursive: true }));
  mkdirSync(path.join(elsewhere, 'agents'), { recursive: true });
  writeFileSync(path.join(elsewhere, 'agents', 'private-reviewer.md'), definition({ name: 'private-reviewer', body: 'A private prompt.' }));
  rmSync(path.join(cwd, '.claude'), { force: true, recursive: true });
  symlinkSync(elsewhere, path.join(cwd, '.claude'));
  for (const args of [['preview'], ['sync', '--opencode'], ['sync', '--opencode', '--check']]) {
    const result = await run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /\.claude: expected a regular directory/, args.join(' '));
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /private-reviewer|A private prompt/, args.join(' '));
  }
  assert.throws(() => get(target('private-reviewer')), { code: 'ENOENT' });
});

// The render adds metadata, permissions and a prompt to a source that passed the input cap on its own, so a sync that
// judged its input alone could leave the folders OpenCode reads larger than the next scan reads, and then no later
// check, update or retirement of any role happens at all.
test('a sync over the scan budget writes what fits and refuses by name what does not', async (t) => {
  const { get, put, run, source } = fixture(t);
  // A role registered before the folders grew, whose source then narrows its Bash grant: it is out-of-sync, its
  // generated file is still this command's own, and the rules in that file are the wider ones. Its write **shrinks**,
  // so the budget lets it through and the revocation lands -- which is the whole point of judging writes one by one.
  source('narrowed-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  assert.match(get(target('narrowed-reviewer')), /"action":"shell"/);
  source('narrowed-reviewer', { extra: ['tools: Read'] });

  // Each further source is well under the largest definition a scan reads, so no one of them is refused on its own,
  // and together they are inside the bytes one scan reads: the sources are read whole, and only the generated copies,
  // each longer than its source, pass the budget.
  const count = 17;
  const size = Math.floor((SCAN_BUDGET.bytes - 2000) / count);
  const ids = Array.from({ length: count }, (each, index) => `local-reviewer-${index}`);
  for (const id of ids) {
    const head = definition({ name: id, body: '' });
    put(`${SOURCE_FOLDER}/${id}.md`, head + 'x'.repeat(size - Buffer.byteLength(head)));
  }
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  const refused = ids.filter((id) => new RegExp(`${id}: refused: writing it would leave the folders OpenCode reads at \\d+ bytes, over the 1048576 a scan reads, which the next run could not read whole; it is not written`, 'u').test(result.stdout));
  const written = ids.filter((id) => {
    try {
      return typeof get(target(id)) === 'string';
    } catch {
      return false;
    }
  });
  assert.ok(refused.length > 0, `no role was refused for the budget:\n${result.stdout}`);
  assert.ok(written.length > 0, 'no role was written, so the budget refused writes that fit');
  assert.deepEqual(written.filter((id) => refused.includes(id)), [], 'a role was both written and refused');
  // The revocation landed: the narrowed role is rewritten, and no file of it carries the shell rule it dropped.
  assert.match(result.stdout, /narrowed-reviewer: rewrote \.opencode\/agents\/narrowed-reviewer\.md/, result.stdout);
  assert.doesNotMatch(get(target('narrowed-reviewer')), /"action":"shell"/);
  // And a stale grant with no source at all still goes, whatever else the run cannot do.
  put(`${TARGET_FOLDER}/stale-reviewer.md`, `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: [{"action":"shell","resource":"*","effect":"ask"}]\n---\n\nOld.\n`);
  const again = await run('sync', '--opencode');
  assert.equal(again.status, 1);
  assert.match(again.stdout, /stale-reviewer: removed \.opencode\/agents\/stale-reviewer\.md/);
  assert.throws(() => get(target('stale-reviewer')), { code: 'ENOENT' });
  assert.equal((await run('preview')).status, 0, 'preview reports the same state and never fails for it');
});

// `aidrian check` asks for the inventory by name, which hands on no definition, and judges the budget on the same
// projection the writing run does: the render decides it, so the two cannot differ about a run the sync would refuse.
test('an inventory asked by name names the budget the writing run refuses', async (t) => {
  const { cwd, put, run } = fixture(t);
  const size = 60_000;
  // Definitions already in the folders the host reads, which the next scan must read too.
  for (const id of ['their-one', 'their-two']) {
    const head = `---\ndescription: "Theirs."\nmode: subagent\n---\n\n`;
    put(`${TARGET_FOLDER}/${id}.md`, head + 'x'.repeat(size - head.length));
  }
  for (let each = 0; each < 16; each += 1) {
    const head = definition({ name: `local-reviewer-${each}`, body: '' });
    put(`${SOURCE_FOLDER}/local-reviewer-${each}.md`, head + 'x'.repeat(size - Buffer.byteLength(head)));
  }
  const named = registration(cwd, { names: true });
  assert.equal(named.stop, null);
  // Each write is judged on its own, so the budget names the ones that cannot land and leaves the rest alone. The
  // inventory asked by name reaches the same verdicts as the writing run, which is what this test is for.
  const refused = named.roles.filter((role) => role.state === 'refused' && /over the 1048576 a scan reads/u.test(role.reason ?? ''));
  assert.ok(refused.length > 0, JSON.stringify(named.roles.map((role) => [role.id, role.state])));
  assert.ok(refused.length < named.roles.length, 'every write was refused, so the ones that fit were discarded with them');
  assert.deepEqual(named.roles.map((role) => role.text), named.roles.map(() => null), 'by name renders nothing');
  // The writing run refuses exactly the same roles, and writes the others.
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  for (const role of refused) {
    assert.match(result.stdout, new RegExp(`${role.id}: refused: writing it would leave the folders OpenCode reads at`, 'u'), `${role.id}: ${result.stdout}`);
  }
});

// A source's own size is no floor for what it renders to: translation drops the value of every key the mapping does not
// read, and normalizes line endings, so a source can be larger than the definition made from it by the whole of an
// ignored block scalar. A projection taken from that size could claim, near the aggregate cap, that a sync will refuse
// every write when it fits -- a check speaking where it should be silent, which is the direction that costs a project
// the command. The budget is projected from the render in both answers, so neither claims what the other will not do.
test('an inventory asked by name claims no refusal for a source that renders smaller than it is', async (t) => {
  const { cwd, get, put, run } = fixture(t);
  // The folders the host reads start just under the cap, so any real growth passes it.
  const head = `---\ndescription: "Theirs."\nmode: subagent\n---\n\n`;
  const size = 60_000;
  for (let each = 0; each < 17; each += 1) put(`${TARGET_FOLDER}/theirs-${each}.md`, head + 'x'.repeat(size - head.length));
  // A source whose bulk is the value of a key the mapping never reads: 60 KB in, a few hundred bytes out.
  put(`${SOURCE_FOLDER}/local-reviewer.md`, [
    '---', 'name: local-reviewer', 'description: Reviews a change against the project rules.', 'notes: |',
    ...Array.from({ length: 2_300 }, () => '  padding padding padding'), '---', '', 'Review the change.', '',
  ].join('\n'));
  const named = registration(cwd, { names: true });
  assert.equal(named.stop, null);
  assert.deepEqual(named.roles.map((role) => [role.id, role.state]), [['local-reviewer', 'unregistered']]);
  // The writing run is the proof of what the check may claim: it writes the role.
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(typeof get(target('local-reviewer')), 'string');
});

// The same claim from the other side: counting a generated file at the size it has now, while the run that is being
// projected would rewrite it smaller, overestimates as surely as the floor underestimated. A role already registered
// is read as out of sync against its render here, so the projection counts what the sync would leave, not what stands.
test('an inventory asked by name counts a registered role at what the sync would leave, not what stands', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('local-reviewer', { body: 'x'.repeat(60_000) });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const head = `---\ndescription: "Theirs."\nmode: subagent\n---\n\n`;
  for (let each = 0; each < 16; each += 1) put(`${TARGET_FOLDER}/theirs-${each}.md`, head + 'x'.repeat(60_000 - head.length));
  // Its source shrinks to nothing, and a second source asks for the room that frees.
  source('local-reviewer');
  source('z-reviewer', { body: 'x'.repeat(50_000) });
  const named = registration(cwd, { names: true });
  assert.deepEqual(named.roles.filter((role) => role.state === 'refused'), [], JSON.stringify(named.roles.map((role) => [role.id, role.state, role.reason])));
  assert.deepEqual(named.roles.map((role) => [role.id, role.state]), [['local-reviewer', 'out-of-sync'], ['z-reviewer', 'unregistered']]);
  assert.deepEqual(named.roles.map((role) => role.text), [null, null], 'by name hands on no definition');
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(typeof get(target('z-reviewer')), 'string');
  assert.doesNotMatch(get(target('local-reviewer')), /xxxx/);
});

// Both layers claim the role, and the documented answer is to report the conflict and leave the file exactly as it is.
// Config claims were read for the IDs that still had a source, so a project that removed the source in the same change
// that moved the role into config -- the very move this rule covers -- had the old definition retired instead.
test('a config entry claiming a generated definition whose source is gone is a conflict, not a retirement', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('local-reviewer');
  assert.equal((await run('sync', '--opencode')).status, 0);
  const written = get(target('local-reviewer'));
  rmSync(path.join(cwd, `${SOURCE_FOLDER}/local-reviewer.md`));
  put('opencode.json', `${JSON.stringify({ agents: { 'local-reviewer': { mode: 'subagent' } } }, null, 2)}\n`);
  for (const args of [['preview'], ['sync', '--opencode', '--dry-run'], ['sync', '--opencode', '--check'], ['sync', '--opencode']]) {
    const result = await run(...args);
    assert.equal(result.status, args[0] === 'preview' ? 0 : 1, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /local-reviewer: defined twice; also defined in opencode\.json, and \.opencode\/agents\/local-reviewer\.md defines it here too; remove one of the two/, args.join(' '));
    assert.doesNotMatch(result.stdout, /local-reviewer: (removed|would remove|generated with no source left)/u, args.join(' '));
    assert.equal(get(target('local-reviewer')), written, args.join(' '));
  }
});

// The render adds its marker, fields and preamble to a source that passed the input cap on its own, so a source just
// under the cap becomes a target just over it. Discovery reads no file that large and stops there, which would leave
// every other role unchecked, so the role is refused before anything is written.
test('a source whose generated definition would pass the per-file cap is refused', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('small-reviewer');
  const head = definition({ name: 'big-reviewer', body: '' });
  put(`${SOURCE_FOLDER}/big-reviewer.md`, head + 'x'.repeat(DEFINITION_CAP - Buffer.byteLength(head)));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /big-reviewer: refused: its definition would be \d+ bytes, over the 65536 a scan reads; shorten its instructions/);
  assert.throws(() => get(target('big-reviewer')), { code: 'ENOENT' });
  // The role that fits is written all the same, and the folder the next scan reads stays readable.
  assert.equal(typeof get(target('small-reviewer')), 'string');
  assert.ok(Buffer.byteLength(get(target('small-reviewer')), 'utf8') <= DEFINITION_CAP);
});

// The scan that reads a generated definition back reads the file as the checkout holds it, not as the write left it.
// A checkout that gives these committed files CRLF hands it one byte more a line, so a definition measured at its LF
// size alone could pass the per-file cap on the way out and be rejected by that very scan on the way back -- which
// stops the whole run before any role's ownership is read, and leaves no check, update or retirement of any of them.
test('a definition is measured at the size a CRLF checkout gives it, not the size the write leaves', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('small-reviewer');
  // Many short lines: well inside the cap as written, and over it once every line ending is CRLF.
  const lines = 22_000;
  put(`${SOURCE_FOLDER}/wide-reviewer.md`, definition({ name: 'wide-reviewer', body: 'x\n'.repeat(lines) }));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /wide-reviewer: refused: its definition would be \d+ bytes, over the 65536 a scan reads; shorten its instructions/);
  assert.throws(() => get(target('wide-reviewer')), { code: 'ENOENT' });
  assert.equal(typeof get(target('small-reviewer')), 'string');
  // What the refusal is for: a file of that size in the folders the host reads stops the next run before any role's
  // ownership is read. The role that was written stays inside the cap in either checkout.
  const kept = get(target('small-reviewer'));
  writeFileSync(path.join(cwd, target('small-reviewer')), kept.replaceAll('\n', '\r\n'));
  rmSync(path.join(cwd, `${SOURCE_FOLDER}/wide-reviewer.md`));
  const again = await run('sync', '--opencode', '--check');
  assert.equal(again.status, 0, `${again.stdout}${again.stderr}`);
  assert.match(again.stdout, /small-reviewer: up to date/);
});

// The whole-run projection credits every removal and every shrink it plans, and the run goes on after one of them
// fails, so a later write could pass the very limit the projection was taken against and leave the folders unreadable
// to the next scan. Each write is held against what the run has **completed** instead.
test('a removal that failed does not credit the budget it would have freed', async (t) => {
  const { cwd, get, run, source } = fixture(t);
  // Generated definitions with no source left, in a folder nothing can be unlinked from: discovery reads them, and
  // every retirement fails. A read-only subfolder, not a read-only target folder, so the writes still run.
  const locked = path.join(cwd, TARGET_FOLDER, 'locked');
  mkdirSync(locked, { recursive: true });
  const stale = `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: [{"action":"*","resource":"*","effect":"deny"}]\n---\n\nOld.\n`;
  for (let each = 0; each < SCAN_BUDGET.files; each += 1) writeFileSync(path.join(locked, `orphan-${each}.md`), stale);
  source('local-reviewer');
  chmodSync(locked, 0o500);
  let result;
  try {
    result = await run('sync', '--opencode');
  } finally {
    chmodSync(locked, 0o700);
  }
  assert.equal(result.status, 1);
  // `still there` is the claim this case, and only this case, leaves the run: the unlink was refused, and the file is
  // the very one the scan read, so the definition and every rule it carries are installed as they were.
  assert.match(result.stdout, /locked\/orphan-0: still there \(\.opencode\/agents\/locked\/orphan-0\.md\)/);
  assert.equal(get(`${TARGET_FOLDER}/locked/orphan-0.md`), stale, 'the file the run says is still there is still there');
  assert.match(result.stderr, new RegExp(`\\.opencode/agents/local-reviewer\\.md: not written \\(it would leave the folders OpenCode reads at ${SCAN_BUDGET.files + 1} definitions, over the ${SCAN_BUDGET.files} a scan reads, which the next run could not read whole\\); rerun sync after resolving it`, 'u'));
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
  // What the refusal is for: the folders the host reads are still ones the next run can read whole.
  const after = await run('sync', '--opencode');
  assert.equal(after.status, 0, `${after.stdout}${after.stderr}`);
  assert.equal(typeof get(target('local-reviewer')), 'string');
});

// Discovery charges a file to the budget by what it read from the disk; a removal must credit back the number it was
// charged, and no other. Subtracting the size of the decoded text instead freed bytes the folder never held: a byte no
// encoding claims decodes to a replacement character three bytes wide, so retiring one file credited two bytes a
// character more than it took, in the preflight and in the ledger alike.
test('retiring a definition credits the budget exactly what discovery charged it', async (t) => {
  const { cwd, put, run } = fixture(t);
  const head = `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: []\n---\n\n`;
  // A generated definition with no source left, holding a byte that is no UTF-8 sequence, as a legacy encoding leaves.
  const odd = Buffer.concat([Buffer.from(`${head}caf`, 'utf8'), Buffer.from([0xe9]), Buffer.from('\n', 'utf8')]);
  put(target('plain-reviewer'), `${head}Old.\n`);
  writeFileSync(path.join(cwd, target('legacy-reviewer')), odd);
  const measured = odd.length + Buffer.byteLength(`${head}Old.\n`, 'utf8');

  const { inventory, removals } = registration(cwd);
  assert.deepEqual(removals.map((each) => each.id).sort(), ['legacy-reviewer', 'plain-reviewer']);
  assert.ok(inventory.bytes >= measured, `the charge is never under what was read: ${inventory.bytes} of ${measured}`);
  // Retiring both leaves the folders accounted at nothing, which is what they hold: no credit exceeds its charge.
  const left = removals.reduce((bytes, each) => bytes + removalChange(each).bytes, inventory.bytes);
  assert.equal(left, 0, 'a removal credits back the bytes discovery charged, not the bytes a re-encoding would take');
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

// A write that does not happen leaves the installed definition in place, and with it every rule the source no longer
// grants: a role narrowed from a shell to a read-only one keeps asking OpenCode to run commands its source stopped
// granting. A run refused whole already retires such a file; a run refused one write at a time must too, or the budget
// becomes a way to keep a revoked shell permission installed.
test('a rewrite the budget refuses retires the grant its source stopped yielding', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('narrowed-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  assert.match(get(target('narrowed-reviewer')), /"action":"shell"/);
  // A definition of the project's own, written **before** the run that must leave it alone: a file created after the
  // command returns can witness neither its removal nor a change to it.
  const theirs = '---\ndescription: "Theirs."\nmode: subagent\n---\n\nTheirs alone.\n';
  put(`${TARGET_FOLDER}/unrelated.md`, theirs);
  // Generated definitions with no source left, in a folder nothing can be unlinked from: the projection counts on
  // retiring them, and every retirement fails, so the room the rewrite below was projected to have is not there.
  const locked = path.join(cwd, TARGET_FOLDER, 'locked');
  mkdirSync(locked, { recursive: true });
  const head = `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: []\n---\n\n`;
  for (let each = 0; each < 17; each += 1) writeFileSync(path.join(locked, `orphan-${each}.md`), head + 'x'.repeat(60_000 - head.length));
  // The source narrows its grant to Read and grows its instructions, so the rewrite needs room the run no longer has.
  source('narrowed-reviewer', { extra: ['tools: Read'], body: 'x'.repeat(40_000) });
  chmodSync(locked, 0o500);
  let result;
  try {
    result = await run('sync', '--opencode');
  } finally {
    chmodSync(locked, 0o700);
  }
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.opencode\/agents\/narrowed-reviewer\.md: not written \(it would leave the folders OpenCode reads at \d+ bytes, over the 1048576 a scan reads/);
  assert.match(result.stdout, /narrowed-reviewer: removed \.opencode\/agents\/narrowed-reviewer\.md/);
  assert.throws(() => get(target('narrowed-reviewer')), { code: 'ENOENT' }, 'the shell rule its source revoked is not left installed');
  assert.equal(get(`${TARGET_FOLDER}/unrelated.md`), theirs, 'the project`s own definition is there, unchanged');
});

// The same rule where the rewrite fails outright rather than being refused: the retirement is attempted, and where the
// filesystem refuses that too the run says so, rather than reporting one failure and leaving the wider rules installed.
test('a rewrite that fails attempts the same retirement, and says so when it cannot', async (t) => {
  const { cwd, get, run, source } = fixture(t);
  source('narrowed-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const installed = get(target('narrowed-reviewer'));
  source('narrowed-reviewer', { extra: ['tools: Read'] });
  const folder = path.join(cwd, TARGET_FOLDER);
  chmodSync(folder, 0o500);
  let result;
  try {
    result = await run('sync', '--opencode');
  } finally {
    chmodSync(folder, 0o700);
  }
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.opencode\/agents\/narrowed-reviewer\.md: not written \(EACCES\)/);
  assert.match(result.stderr, /\.opencode\/agents\/narrowed-reviewer\.md: not removed \(EACCES\); rerun sync after resolving it/);
  assert.equal(get(target('narrowed-reviewer')), installed, 'the file is still there, which is why the run reports it');
  // And it says so on stdout, as a removal that failed in the loop above does. The role's own state line is about its
  // **source** -- `out of sync`, because the source narrowed the grant -- and the errnos are about the two calls, so a
  // reader was left to infer from those three whether the wider grants are still installed. Now the run states it.
  assert.match(result.stdout, /^narrowed-reviewer: out of sync \(\.opencode\/agents\/narrowed-reviewer\.md\)$/mu, result.stdout);
  assert.match(result.stdout, /^narrowed-reviewer: still there \(\.opencode\/agents\/narrowed-reviewer\.md\)$/mu, result.stdout);
});

// The same report where the retirement cannot even identify the file: the shell rule its source revoked may be gone,
// replaced, or standing exactly where it was, and the run says which of those it established rather than leaving
// `out of sync` and an errno to carry a claim neither makes.
test('a retirement that cannot identify the file says that, beside the role`s own state', async (t) => {
  const { cwd, get, run, source } = fixture(t);
  source('narrowed-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  assert.match(get(target('narrowed-reviewer')), /"action":"shell"/);
  source('narrowed-reviewer', { extra: ['tools: Read'] });

  // The folder takes no write, so the rewrite fails and the retirement is attempted; and the installed definition
  // grows inside the comparison, so the retirement cannot identify it either. Both calls fail, over a file the run
  // cannot see, which is the state `out of sync` and two errnos were left to carry between them.
  const at = realpathSync(path.join(cwd, target('narrowed-reviewer')));
  chmodSync(path.join(cwd, TARGET_FOLDER), 0o500);
  let result;
  try {
    // process-proof: the role's own state line and the line of its failed retirement must come out of one run, in order.
    result = faulted(cwd, faultEnv({ at, kind: 'append-pinned', modules: FAULTED, append: '\nHand edited.\n' }));
  } finally {
    chmodSync(path.join(cwd, TARGET_FOLDER), 0o700);
  }
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /\.opencode\/agents\/narrowed-reviewer\.md: not written \(EACCES\)/u, result.stderr);
  assert.match(result.stderr, /\.opencode\/agents\/narrowed-reviewer\.md: file changed during sync/u, result.stderr);
  assert.match(result.stdout, /^narrowed-reviewer: this run took nothing away at \.opencode\/agents\/narrowed-reviewer\.md/mu, `${result.stdout}${result.stderr}`);
  assert.doesNotMatch(result.stdout, /narrowed-reviewer: still there/u);
  assert.match(get(target('narrowed-reviewer')), /Hand edited\./u, 'the file it could not identify is the one left alone');
});

// A generated definition keeps the allowance of the checkout that reads it widest, whether this run writes it or keeps
// it. Counting a file this command wrote at the bytes an LF checkout holds, while reserving CRLF bytes only for the
// files written in that one invocation, let each LF sync accept a little more than the next CRLF checkout can read,
// until discovery stopped before it could check, update or retire any role at all.
test('a generated definition kept from an earlier sync carries the same CRLF allowance as one written now', async (t) => {
  const { cwd, get, put, run } = fixture(t);
  // Each definition is 54,000 bytes as written and 60,000 once every line ending is CRLF: 17 of them are inside the
  // budget either way, and the eighteenth fits only if the seventeen are counted at their smaller form.
  const body = 'xxxxxxxx\n'.repeat(6_000);
  const ids = Array.from({ length: 17 }, (each, index) => `local-reviewer-${index}`);
  for (const id of ids) put(`${SOURCE_FOLDER}/${id}.md`, definition({ name: id, body }));
  const first = await run('sync', '--opencode');
  assert.equal(first.status, 0, `${first.stdout}${first.stderr}`);
  const written = get(target(ids[0]));
  assert.ok(Buffer.byteLength(written, 'utf8') < DEFINITION_CAP, 'each one is inside the per-file cap as written');

  put(`${SOURCE_FOLDER}/one-too-many.md`, definition({ name: 'one-too-many', body }));
  const second = await run('sync', '--opencode');
  assert.equal(second.status, 1, `${second.stdout}${second.stderr}`);
  assert.match(second.stdout, /one-too-many: refused: writing it would leave the folders OpenCode reads at \d+ bytes, over the 1048576 a scan reads/);
  assert.throws(() => get(target('one-too-many')), { code: 'ENOENT' });
  // What the refusal is for: with the folder checked out CRLF, the next run still reads it whole and reports the roles.
  rmSync(path.join(cwd, `${SOURCE_FOLDER}/one-too-many.md`));
  for (const id of ids) writeFileSync(path.join(cwd, target(id)), get(target(id)).replaceAll('\n', '\r\n'));
  const crlf = await run('sync', '--opencode', '--check');
  assert.match(crlf.stdout, new RegExp(`${ids[0]}: up to date`, 'u'), `${crlf.stdout}${crlf.stderr}`);
  assert.doesNotMatch(`${crlf.stdout}${crlf.stderr}`, /could not read the folder whole|over the 1048576/u);
});

// The same rule, where the shrink is **not** enough: the test above ends back under the budget, which let the whole
// plan keep being held against the end state rather than against the direction it moves in. A checkout over the limit
// by more than its rewrites free is the ordinary case -- one definition shrinks today, another tomorrow -- and
// refusing every one of them wedged it, with the stale-grant rule then retiring a role whose rewrite would have run.
// So the write lands, the folders come closer to the limit, and the run still says they are over it.
test('a rewrite that shrinks the folders without clearing the excess still runs, and the revocation in it lands', async (t) => {
  const { get, put, run, source } = fixture(t);
  const body = (lines) => 'xxxxxxxx\n'.repeat(lines);
  source('a-reviewer', { body: body(5_000), extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const before = get(target('a-reviewer'));
  assert.match(before, /"action":"shell"/, 'the grant the edit below revokes');

  // The state this finding is about: folders a scan **does** read whole, whose CRLF projection is past the budget, and
  // past it by more than this rewrite frees -- the ordinary case, where one definition shrinks today and another
  // tomorrow. The projection charges a byte per line of a generated file, so filling to 500 bytes under the budget
  // leaves roughly the body's 5,000 lines over it, against the 2,000 bytes shrinking that body by 200 lines frees.
  const head = '---\ndescription: "Theirs."\nmode: subagent\n---\n\n';
  let pad = SCAN_BUDGET.bytes - Buffer.byteLength(before, 'utf8') - 500;
  for (let each = 0; pad > 0; each += 1) {
    const take = Math.min(pad, 60_000);
    put(`${TARGET_FOLDER}/theirs-${each}.md`, head + 'x'.repeat(take - head.length));
    pad -= take;
  }
  source('a-reviewer', { body: body(4_800), extra: ['tools: Read'] });

  const result = await run('sync', '--opencode');
  assert.match(result.stdout, new RegExp(`a-reviewer: rewrote ${TARGET_FOLDER}/a-reviewer\\.md`, 'u'), `${result.stdout}${result.stderr}`);
  const after = get(target('a-reviewer'));
  assert.ok(Buffer.byteLength(after, 'utf8') < Buffer.byteLength(before, 'utf8'), 'the folders are closer to the limit than the run found them');
  assert.doesNotMatch(after, /"action":"shell"/, 'the revocation reached the host rather than being refused with the write');
  // And the role is still there: a refused write retires the definition, which is the loss this finding named.
  assert.match(after, /"action":"read"/);
});

// **A dry run promises what the run does.** The preflight used to hold the plan to its net change, so a plan whose
// net was a reduction passed it while a growing write inside that plan was still refused at its turn: the dry run
// reported a rewrite the run then would not make, and because a write the run cannot make still retires a file that
// grants what its source no longer yields, a growing rewrite that also revoked a permission deleted the role. Both
// paths ask the same ledger in the same order now, so the plan is refused before anything is written.
test('a dry run says of each role exactly what the run then does to it, over the budget', async (t) => {
  const { get, put, run, source } = fixture(t);
  const body = (lines) => 'xxxxxxxx\n'.repeat(lines);
  source('a-reviewer', { body: body(5_000), extra: ['tools: Read, Write, Edit, Bash'] });
  source('z-reviewer', { body: body(1_000), extra: ['tools: Read'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const before = ['a-reviewer', 'z-reviewer'].map((id) => get(target(id)));
  assert.match(before[0], /"action":"shell"/);

  // Over what a scan reads once the generated pair is counted as a CRLF checkout gives it, with the plan's **net** a
  // reduction: one role shrinks by more than the other grows, and the growing one still crosses the limit at its turn.
  const head = '---\ndescription: "Theirs."\nmode: subagent\n---\n\n';
  let pad = SCAN_BUDGET.bytes - before.reduce((total, text) => total + Buffer.byteLength(text, 'utf8'), 0) - 1_000;
  for (let each = 0; pad > 0; each += 1) {
    const take = Math.min(pad, 60_000);
    put(`${TARGET_FOLDER}/theirs-${each}.md`, head + 'x'.repeat(take - head.length));
    pad -= take;
  }
  source('a-reviewer', { body: body(4_300), extra: ['tools: Read, Write, Edit, Bash'] });
  source('z-reviewer', { body: body(1_400), extra: ['tools: Read'] });

  // **The property is agreement, per role.** The preflight held the plan to its net change once, so a dry run could
  // promise a rewrite the run then refused -- and a refused write whose file grants what the source no longer yields
  // retires that file, which cost the role. Both paths ask the same ledger in the same order now, so every verdict a
  // dry run gives is the verdict the run gives.
  const dry = await run('sync', '--opencode', '--dry-run');
  const real = await run('sync', '--opencode');
  const verdicts = (text) => Object.fromEntries(['a-reviewer', 'z-reviewer'].map((id) => [id,
    new RegExp(`${id}: (would rewrite|would write|rewrote|wrote|refused|up to date)`, 'u').exec(text)?.[1]?.replace(/^would /u, '')]));
  const promised = verdicts(dry.stdout);
  const happened = verdicts(`${real.stdout}${real.stderr}`);
  assert.deepEqual(promised, { 'a-reviewer': 'rewrite', 'z-reviewer': 'refused' }, `${dry.stdout}`);
  assert.deepEqual(happened, { 'a-reviewer': 'rewrote', 'z-reviewer': 'refused' }, `${real.stdout}${real.stderr}`);
  assert.equal(dry.status, real.status, `the dry run and the run disagree:\n${dry.stdout}\n---\n${real.stdout}`);
  // The shrink landed, bringing the folders closer to the limit; the write that would have crossed did not happen.
  assert.ok(Buffer.byteLength(get(target('a-reviewer')), 'utf8') < Buffer.byteLength(before[0], 'utf8'));
  assert.equal(get(target('z-reviewer')), before[1], 'the blocked write replaced nothing');
});

// **An oversized source is bytes this run never read**, so the role it generated stays exactly as it stands. The
// retirement table said otherwise for a while, putting it with the sources this reader could not establish, which
// retire: an operator reading that would take an oversized edit for a completed revocation, when the installed grant
// is in fact untouched. The code has always classed it `unread`; this is what holds the two together.
test('a source grown past the cap keeps its installed definition, byte for byte', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const installed = get(target('local-reviewer'));
  assert.match(installed, /"action":"shell"/);

  // The same source, narrowed to Read and grown past what one definition may be: the narrowing is invisible here,
  // because the bytes were never read.
  const head = definition({ name: 'local-reviewer', extra: ['tools: Read'], body: '' });
  put(`${SOURCE_FOLDER}/local-reviewer.md`, head + 'x'.repeat(DEFINITION_CAP + 1 - Buffer.byteLength(head)));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /local-reviewer: refused: \.claude\/agents\/local-reviewer\.md: not a readable regular file of at most 65536 bytes/);
  assert.doesNotMatch(result.stdout, /local-reviewer: removed/u, 'an unread source is no verdict on what is installed');
  assert.equal(get(target('local-reviewer')), installed, 'the installed definition is left exactly as it stands');
});

// Both layers claim the role whatever wrote the Markdown definition: the conflict is the project's to resolve, and a
// run that reported neither claim left a project believing its own agents were in order.
test('a config entry claiming a hand-written definition with no source is a conflict too', async (t) => {
  const { get, put, run } = fixture(t);
  const own = '---\ndescription: "Ours."\nmode: subagent\n---\n\nOurs alone.\n';
  put('.opencode/mode/local-reviewer.md', own);
  put('opencode.json', `${JSON.stringify({ agents: { 'local-reviewer': { mode: 'subagent' } } }, null, 2)}\n`);
  for (const args of [['preview'], ['sync', '--opencode', '--check'], ['sync', '--opencode']]) {
    const result = await run(...args);
    assert.equal(result.status, args[0] === 'preview' ? 0 : 1, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /local-reviewer: defined twice; also defined in opencode\.json, and \.opencode\/mode\/local-reviewer\.md defines it here too/, args.join(' '));
    assert.doesNotMatch(result.stdout, /up to date for OpenCode/u, args.join(' '));
    assert.equal(get('.opencode/mode/local-reviewer.md'), own, args.join(' '));
  }
});

// Folders can be over the budget before this run touches anything: a checkout written under an earlier sizing policy
// is, and the only way back under it is the rewrites that shrink it. Holding each write against a limit it finds
// broken refused every one of them, so the run changed nothing, every rerun refused the same way, and the stale-grant
// rule then retired a role whose rewrite would have fitted. A write is refused for a limit it makes worse instead.
test('a shrinking rewrite runs while the folders are over the budget, and brings them back under it', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  const body = (lines) => 'xxxxxxxx\n'.repeat(lines);
  source('a-reviewer', { body: body(5_000) });
  source('z-reviewer', { body: body(5_000) });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const installed = ['a-reviewer', 'z-reviewer'].map((id) => get(target(id)));
  const crlf = installed.reduce((total, text) => total + Buffer.byteLength(text, 'utf8') + text.split('\n').length - 1, 0);

  // The project's own definitions fill the folders to just over what a scan reads once the generated pair is counted
  // at the size a CRLF checkout gives it: over by less than the two rewrites below free together, and by more than
  // either frees alone, so neither can go first unless a write may shrink a folder already past the limit.
  const head = '---\ndescription: "Theirs."\nmode: subagent\n---\n\n';
  let pad = SCAN_BUDGET.bytes + 9_000 - crlf;
  for (let each = 0; pad > 0; each += 1) {
    const take = Math.min(pad, 60_000);
    put(`${TARGET_FOLDER}/theirs-${each}.md`, head + 'x'.repeat(take - head.length));
    pad -= take;
  }
  source('a-reviewer', { body: body(4_500) });
  source('z-reviewer', { body: body(4_500) });

  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  for (const id of ['a-reviewer', 'z-reviewer']) {
    assert.match(result.stdout, new RegExp(`${id}: rewrote ${TARGET_FOLDER}/${id}\\.md`, 'u'), result.stdout);
    assert.ok(Buffer.byteLength(get(target(id)), 'utf8') < Buffer.byteLength(installed[0], 'utf8'), id);
  }
  // Back under the budget, and the next run has nothing left to refuse.
  const after = await run('sync', '--opencode', '--check');
  assert.equal(after.status, 0, `${after.stdout}${after.stderr}`);
  assert.doesNotMatch(`${after.stdout}${after.stderr}`, /over the 1048576|could not read the folder whole/u);
  assert.equal(typeof cwd, 'string');
});

// What a definition is recognised by before it is removed, exercised on a file that **changed after the scan read it**:
// anything less cannot tell the check from no check at all. Decoded text was not enough, because two byte sequences
// that are no UTF-8 decode to the same replacement character, so a file replaced by a different malformed one compared
// equal to the one the scan read and was removed in its place.
test('a definition replaced after the scan is left where it is, however its bytes decode', async (t) => {
  const { cwd, put } = fixture(t);
  const head = `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: []\n---\n\ncaf`;
  const bytes = (byte) => Buffer.concat([Buffer.from(head, 'utf8'), Buffer.from([byte]), Buffer.from('\n', 'utf8')]);
  put(target('legacy-reviewer'), `${head}\n`);
  const file = path.join(cwd, target('legacy-reviewer'));
  writeFileSync(file, bytes(0xff));

  // What the scan recorded of the file as it was then.
  const [recorded] = registration(cwd).removals;
  assert.match(recorded.digest, /^[0-9a-f]{64}$/u);

  // Another writer replaces it with different bytes that decode to the very same text, and the removal must refuse.
  writeFileSync(file, bytes(0xfe));
  assert.equal(readFileSync(file, 'utf8'), recorded.current, 'decoded, the replacement reads as the file that was scanned');
  assert.throws(() => remove(cwd, recorded), /legacy-reviewer\.md: file changed during sync/u);
  assert.deepEqual(readFileSync(file), bytes(0xfe), 'the replacement is still there, byte for byte');

  // Put the scanned bytes back, and the same call removes the file it did read.
  writeFileSync(file, bytes(0xff));
  remove(cwd, recorded);
  assert.throws(() => readFileSync(file), { code: 'ENOENT' });
});

// What a removal that did not happen says about the file it was for. `still there` claims the definition this run
// scanned, and every rule it carries, is installed exactly as it was, so it is read off the path and never taken from
// the failure: a removal that stopped at the byte-for-byte match saw a file gone, replaced, or too large for this
// reader to identify, and `unlink` may answer EACCES for a path that holds no file at all, so neither failure
// establishes what stands there. Saying `still there` for every failure asserted the old definition and its rules in
// the cases the run cannot see them at all. Both lines are asserted on stdout, of a run of the command itself, by the
// cases further down that stage the window with a faulted `node:fs` (test/agents-sync-fault.mjs).
test('what a failed removal claims is read off the path, not taken from the failure', (t) => {
  const { cwd, put } = fixture(t);
  const head = `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: []\n---\n\n`;
  put(target('legacy-reviewer'), `${head}Old.\n`);
  const file = path.join(cwd, target('legacy-reviewer'));
  const [recorded] = registration(cwd).removals;
  const unseen = `this run took nothing away at ${target('legacy-reviewer')};`
    + ' what that path holds now is settled by looking at it, not by this line';

  // The file the scan read, still at its path: whatever stopped the removal, the old grants are where they were.
  assert.equal(failedRemovalLine(cwd, recorded), `still there (${target('legacy-reviewer')})`);

  for (const [what, replace] of [
    ['the file is gone', () => undefined],
    ['another definition stands there', () => writeFileSync(file, `${head}New.\n`)],
    ['the path is no readable definition of its size', () => writeFileSync(file, head + 'x'.repeat(DEFINITION_CAP))],
  ]) {
    rmSync(file, { force: true });
    replace();
    assert.throws(() => remove(cwd, recorded), /legacy-reviewer\.md: file changed during sync/u, what);
    assert.equal(failedRemovalLine(cwd, recorded), unseen, what);
  }
});

// The identity read answers a question about a file **this checkout holds**, so it follows no link, at any component
// of the path. Discovery refuses a `.md` link by name and stops the whole run, and the run refuses a `.opencode` or
// `.opencode/agents` that is a link before it reads anything -- but none of that holds for a folder below those two,
// and none of it holds any more once discovery has run. A link that replaces any component then reads through to a
// file this checkout does not hold: a copy whose bytes match the scan answered for the definition itself, as
// `still there` and as leave to unlink, and the unlink took that copy. Each component is its own case, because this
// defect has now been found at a carried file, a tree's own root and an intermediate directory of another path
// (scripts/vendor-yaml.mjs linkedAbove), and a case per component is what leaves none to miss.
test('no component of the path may be a link when a definition is identified', (t) => {
  const { cwd, put } = fixture(t);
  const head = `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: []\n---\n\nOld.\n`;
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), 'aidrian-outside-'));
  t.after(() => rmSync(elsewhere, { force: true, recursive: true }));

  // Each row replaces one component of `.opencode/agents/sub/orphan.md`, after the scan has read the real definition,
  // with a link to a tree outside this checkout that holds an identical copy under the rest of that path -- so the
  // target still resolves to bytes that are, byte for byte, the ones the scan read.
  for (const [component, replaced, rest] of [
    ['the definition itself', `${TARGET_FOLDER}/sub/orphan.md`, ''],
    ['a folder below the target folder', `${TARGET_FOLDER}/sub`, 'orphan.md'],
    ['the target folder', TARGET_FOLDER, 'sub/orphan.md'],
    ['the folder the host reads', '.opencode', 'agents/sub/orphan.md'],
  ]) {
    const outside = mkdtempSync(path.join(elsewhere, 'tree-'));
    const copy = path.join(outside, rest || 'orphan.md');
    mkdirSync(path.dirname(copy), { recursive: true });
    writeFileSync(copy, head);
    put(`${TARGET_FOLDER}/sub/orphan.md`, head);
    const [recorded] = registration(cwd).removals;
    assert.equal(recorded.target, `${TARGET_FOLDER}/sub/orphan.md`, component);

    const at = path.join(cwd, replaced);
    rmSync(at, { force: true, recursive: true });
    symlinkSync(rest ? outside : copy, at);

    assert.throws(() => remove(cwd, recorded), /orphan\.md: file changed during sync/u, component);
    assert.equal(readFileSync(copy, 'utf8'), head, `${component}: the file outside this checkout is still there`);
    assert.match(failedRemovalLine(cwd, recorded), /^this run took nothing away at/u, component);
    rmSync(at, { force: true, recursive: true });
    rmSync(path.join(cwd, '.opencode'), { force: true, recursive: true });
  }
});

// A path replaced by something a plain read would block on, or by more bytes than a definition may hold: the retirement
// reads with the scan's own reader, so it turns such a path away instead of hanging with the sync lock in its hand or
// reading a replacement of any size before looking at it.
test('a retirement turns away a path that is no readable definition of its size', async (t) => {
  const { cwd, put } = fixture(t);
  const head = `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: []\n---\n\n`;
  put(target('legacy-reviewer'), `${head}Old.\n`);
  const file = path.join(cwd, target('legacy-reviewer'));
  const [recorded] = registration(cwd).removals;

  for (const [what, replace] of [
    ['a definition past the cap', () => writeFileSync(file, head + 'x'.repeat(DEFINITION_CAP))],
    ['a directory', () => mkdirSync(file)],
  ]) {
    rmSync(file, { force: true, recursive: true });
    replace();
    assert.throws(() => remove(cwd, recorded), /file changed during sync/u, what);
    rmSync(file, { force: true, recursive: true });
  }

  // A FIFO with no writer is the one replacement a blocking open never returns from, so the call runs in a child this
  // test can outlive: in this process a read that blocked would hang the suite and the assertion below would never be
  // reached, which is the shape the case is here to rule out. The kill is far above the milliseconds the call costs.
  // process-proof: no node API makes a FIFO, and the retirement must meet a real one.
  execFileSync('mkfifo', [file]);
  const probe = `import { remove } from ${JSON.stringify(path.resolve('plugins/aidrian/lib/agents-cli.mjs'))};\n`
    + `try { remove(${JSON.stringify(cwd)}, ${JSON.stringify(recorded)}); console.log('REMOVED'); }\n`
    + `catch (error) { console.log(error.message); }\n`;
  // process-proof: a read that blocks has to be abandonable, which only a child this test outlives makes it.
  const read = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(read.signal, null, `the read blocked on a FIFO and the child had to be killed: ${read.signal}`);
  assert.match(read.stdout, /legacy-reviewer\.md: file changed during sync/u, `${read.stdout}${read.stderr}`);
  rmSync(file, { force: true });
});

// What the command itself prints, on stdout, with the window staged. Both cases run the real entry point over a real
// checkout, and only `node:fs` for the module doing the reading is faulted, for one path (test/agents-sync-fault.mjs):
// the race is otherwise unreachable in a test, and a case that asserted the line through the function alone would have
// passed with the old unconditional message still wired into the run.
// The identity read under test, the reader it replaced -- so a case can fail against that one too -- and the module
// that writes a generated definition, whose write is what a case puts after a failed retirement.
const FAULTED = ['lib/agents-cli.mjs', 'lib/hosts/claude-code-agents.mjs', 'lib/checkout-writes.mjs']
  .map((each) => pathToFileURL(path.resolve('plugins/aidrian', each)).href);

// A sourceless generated definition, as it stands after discovery, and the absolute path the command spells it by.
function orphan(t) {
  const { cwd, put, ...rest } = fixture(t);
  const head = `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: []\n---\n\nOld.\n`;
  put(target('orphan'), head);
  return { cwd, put, ...rest, head, at: realpathSync(path.join(cwd, target('orphan'))) };
}

// process-proof: the fault is a module graph of its own, which only a child can be given.
const faulted = (cwd, env) => spawnSync(
  process.execPath,
  ['--import', path.resolve('test/agents-sync-fault.mjs'), path.resolve('plugins/aidrian/lib/cli.mjs'), 'agents', 'sync', '--opencode'],
  { cwd, encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...env } },
);

// The deletion that lands between the match and the unlink: the unlink then answers ENOENT over a path that holds
// nothing, and `still there` would have claimed the definition and every rule it carries over a file that is gone.
test('a definition deleted inside the window is not reported as still there', (t) => {
  const { cwd, at } = orphan(t);
  // process-proof: what the command puts on stdout for a deletion inside the window, and the status it exits with.
  const run = faulted(cwd, faultEnv({ at, kind: 'unlink-enoent', modules: FAULTED }));
  assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
  assert.match(run.stdout, /^orphan: this run took nothing away at \.opencode\/agents\/orphan\.md; what that path holds now is settled by looking at it, not by this line$/mu, `${run.stdout}${run.stderr}`);
  assert.doesNotMatch(run.stdout, /orphan: still there/u);
  assert.match(run.stderr, /\.opencode\/agents\/orphan\.md: not removed \(ENOENT\); rerun sync after resolving it/u);
  assert.equal(existsSync(path.join(cwd, target('orphan'))), false, 'the file the run did not take away is gone all the same');
});

// The other window, inside the comparison itself: a writer appends after the stat that sizes the read, so the bytes
// read are a **prefix** of what the file now holds. A digest taken over that prefix matched the scan's, and matching
// was leave to unlink -- so the run removed a file that was no longer the one it scanned. The read now runs to the end
// of a buffer one byte longer than the stat said, or to end of file, and only a file of exactly that size is accepted.
// The short read is its own case: `readSync` may return fewer bytes than asked for without having reached the end, so
// one read that returned exactly the stat's size proved a prefix and not a whole file, and a buffer sized to catch the
// extra byte established nothing while nothing went looking for it.
for (const [what, kind] of [['grew', 'append-pinned'], ['grew, and was read short', 'append-short']]) {
  test(`a definition that ${what} inside the comparison is neither matched nor removed`, (t) => {
    const { cwd, at } = orphan(t);
    // process-proof: whether a file that grew inside the comparison survives the run, which only the run itself answers.
    const run = faulted(cwd, faultEnv({ at, kind, modules: FAULTED, append: 'tools: Bash\n' }));
    assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
    assert.equal(existsSync(path.join(cwd, target('orphan'))), true, 'a file that is not the scanned one is never removed');
    assert.match(readFileSync(path.join(cwd, target('orphan')), 'utf8'), /tools: Bash/u, 'the appended bytes are the ones that were there to lose');
    assert.match(run.stderr, /\.opencode\/agents\/orphan\.md: file changed during sync/u, `${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /^orphan: this run took nothing away at \.opencode\/agents\/orphan\.md/mu, `${run.stdout}${run.stderr}`);
  });
}

// The control for both rows above, and the reason it is here: a refusal and a reader that failed over the fault's own
// stat look the same from outside the process, so a case that only ever sees a refusal cannot say which it measured.
// This runs the same fault with nothing appended, where the file **is** the one the scan read: it must be removed. A
// pinned stat the reader chokes on would refuse here too, and the row above would have been green for the wrong reason.
test('the pinned stat alone is not what refuses a definition', (t) => {
  const { cwd, at } = orphan(t);
  // process-proof: the control has to be the same command under the same fault, which is this child.
  const run = faulted(cwd, faultEnv({ at, kind: 'append-pinned', modules: FAULTED, append: '' }));
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.match(run.stdout, /^orphan: removed \.opencode\/agents\/orphan\.md$/mu, `${run.stdout}${run.stderr}`);
  assert.equal(existsSync(path.join(cwd, target('orphan'))), false, 'the file the run did identify is the one it took away');
});

// A retirement that failed is reported with the role's own lines, which this run prints only after it has written
// every other role: a line rendered at the failure and replayed then claims a state from before those writes. Here the
// unlink is refused with the file still in place, and the file goes with the next role's write -- so the rendered line
// would say `still there` about a file that is gone by the time it is read. The record is kept and the line read when
// it is printed, as the removals loop does.
test('a failed retirement`s line is read when it is printed, not when it failed', (t) => {
  const { cwd, get, put, source } = fixture(t);
  // `a-reviewer` is narrowed and is written first, smallest change first, so the write of `z-reviewer` comes after its
  // failed retirement and before any of these lines is printed.
  source('a-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  source('z-reviewer');
  put(target('a-reviewer'), `---\n${GENERATED_MARKER}\ndescription: "Reviews a change against the project rules."\nmode: subagent\npermissions: [{"action":"shell","resource":"*","effect":"ask"}]\n---\n\nReview the change.\n`);
  source('a-reviewer', { extra: ['tools: Read'] });
  const at = realpathSync(path.join(cwd, target('a-reviewer')));

  // process-proof: the write that loses the file has to land between the failed retirement and the print of one run.
  const run = faulted(cwd, faultEnv({ at, kind: 'keep-then-lose', modules: FAULTED }));
  assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
  assert.match(run.stderr, /\.opencode\/agents\/a-reviewer\.md: not written \(EACCES\)/u, run.stderr);
  assert.match(run.stderr, /\.opencode\/agents\/a-reviewer\.md: not removed \(EACCES\); rerun sync after resolving it/u, run.stderr);
  assert.equal(existsSync(path.join(cwd, target('a-reviewer'))), false, 'the file is gone by the time the line is printed');
  assert.match(run.stdout, /^a-reviewer: this run took nothing away at \.opencode\/agents\/a-reviewer\.md/mu, `${run.stdout}${run.stderr}`);
  assert.doesNotMatch(run.stdout, /a-reviewer: still there/u, `${run.stdout}${run.stderr}`);
  assert.equal(typeof get(target('z-reviewer')), 'string', 'the role whose write came after it is written');
});

// A verifier has to prove the directories are **there**, not merely that nothing wrong stands in their place. The
// walk a write is checked with passes an absent component, because a writer may create what is not there yet, and
// reusing it here inherited that: the descriptor goes on returning the right bytes after the file and its own folder
// are gone, and an absent parent was taken for a verified one, so the run went on to attempt an unlink through a path
// it could no longer establish. It now refuses at the match instead, which is the difference on stderr.
test('a parent gone while the descriptor is open is no verified directory', (t) => {
  const { cwd, put } = fixture(t);
  const head = `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: []\n---\n\nOld.\n`;
  put(`${TARGET_FOLDER}/sub/orphan.md`, head);
  const at = realpathSync(path.join(cwd, `${TARGET_FOLDER}/sub/orphan.md`));

  // process-proof: the folder has to go while the run holds the descriptor, which is the run's own fs and no other.
  const run = faulted(cwd, faultEnv({
    at, kind: 'drop-parent', modules: FAULTED, after: 1, swap: realpathSync(path.join(cwd, `${TARGET_FOLDER}/sub`)),
  }));
  assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
  assert.match(run.stderr, /\.opencode\/agents\/sub\/orphan\.md: file changed during sync/u,
    `the match is what refuses, before any unlink is attempted: ${run.stdout}${run.stderr}`);
  assert.doesNotMatch(run.stderr, /not removed \(ENOENT\)/u, `${run.stdout}${run.stderr}`);
  assert.doesNotMatch(run.stdout, /orphan: (removed|still there)/u, `${run.stdout}${run.stderr}`);
});

// An inode is a 64-bit identifier and a `Number` holds 53 bits of one exactly, so on a filesystem that hands out
// large ones two different files of a device round to the same `Number`: 2^53 and 2^53 + 1 are such a pair. An
// identity check that compares the rounded values accepts the wrong file, and this one answers a removal with.
test('two inodes that round to one Number are not the same file', (t) => {
  const { cwd, at } = orphan(t);
  // process-proof: the stats are the run's own, and only the run's own fs can report inodes a disk will not.
  const run = faulted(cwd, faultEnv({ at, kind: 'rounding-inodes', modules: FAULTED }));
  assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
  assert.equal(existsSync(path.join(cwd, target('orphan'))), true, 'a file the run cannot identify is never removed');
  assert.match(run.stderr, /\.opencode\/agents\/orphan\.md: file changed during sync/u, `${run.stdout}${run.stderr}`);
  assert.doesNotMatch(run.stdout, /orphan: (removed|still there)/u, `${run.stdout}${run.stderr}`);
});

// The dynamic half of the confinement: a parent replaced by a link **after** its own check, as the file is opened.
// `O_NOFOLLOW` governs the final component alone, so the open resolves through the link to an identical copy outside
// this checkout, which would answer for the definition and be unlinked in its place -- measured: without the identity
// check below, that copy is deleted. The file opened is not the one the path's own `lstat` saw, by device and inode,
// and the read is refused, which is the part of this window the built-ins can close. The part they cannot, a parent
// replaced before that `lstat`, is stated at `matchesScan` and in docs/project-folder.md: there is no `openat` to bind
// an open to a directory already verified, and the one built-in that would, `process.chdir`, is process-global.
test('a parent replaced as the file is opened does not pass for the definition', (t) => {
  const { cwd, at } = orphan(t);
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), 'aidrian-outside-'));
  t.after(() => rmSync(elsewhere, { force: true, recursive: true }));
  writeFileSync(path.join(elsewhere, 'orphan.md'), readFileSync(path.join(cwd, target('orphan'))));

  // The scan opens the definition first, and a swap by then is the layout the walk itself refuses -- the static case,
  // above. `after: 1` lets that open through and swaps at the next, which is the identity read's own.
  // process-proof: the swap has to land between the walk and the open of one run, which only that run's own fs can do.
  const run = faulted(cwd, faultEnv({
    at, kind: 'swap-parent', modules: FAULTED, after: 1, swap: realpathSync(path.join(cwd, TARGET_FOLDER)), to: elsewhere,
  }));
  assert.equal(readFileSync(path.join(elsewhere, 'orphan.md'), 'utf8').includes(GENERATED_MARKER), true,
    'the identical copy outside this checkout is still there');
  assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
  assert.match(run.stderr, /\.opencode\/agents\/orphan\.md: file changed during sync/u, `${run.stdout}${run.stderr}`);
  assert.doesNotMatch(run.stdout, /orphan: (removed|still there)/u, `${run.stdout}${run.stderr}`);
});

// The redirect no identity check can see: the folder is **moved** out of this checkout and a link is left at its old
// path, so the file the open reaches is the very same file -- same device, same inode, same bytes -- and only looking
// at the path's own directories again says that it is no longer in this checkout. It is also the shape a mistake
// takes, a folder moved to another tree with a link left behind, and not only an attack. The walk runs again after
// the read for this, and because a parent replaced after the open is invisible to a descriptor that keeps returning
// the bytes it already holds.
test('a parent moved out of the checkout and left redirected does not pass for the definition', (t) => {
  const { cwd, at } = orphan(t);
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), 'aidrian-outside-'));
  t.after(() => rmSync(elsewhere, { force: true, recursive: true }));
  const moved = path.join(elsewhere, 'agents');
  const inode = (file) => `${statSync(file, { bigint: true }).dev}:${statSync(file, { bigint: true }).ino}`;
  const before = inode(path.join(cwd, target('orphan')));

  // process-proof: the move has to land between the walk and the open of one run, which only that run's own fs can do.
  const run = faulted(cwd, faultEnv({
    at, kind: 'move-parent', modules: FAULTED, after: 1, swap: realpathSync(path.join(cwd, TARGET_FOLDER)), to: moved,
  }));
  assert.equal(existsSync(path.join(moved, 'orphan.md')), true, 'the definition moved out of this checkout is still there');
  assert.equal(inode(path.join(moved, 'orphan.md')), before, 'and it is the same file the scan read, which is the whole case');
  assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
  assert.match(run.stderr, /\.opencode\/agents\/orphan\.md: file changed during sync/u, `${run.stdout}${run.stderr}`);
  assert.doesNotMatch(run.stdout, /orphan: (removed|still there)/u, `${run.stdout}${run.stderr}`);
});

// The other half of the same rule: a write that makes room runs before one that takes it, so no moment of a run that
// stops part way -- a failure, an interruption -- leaves the folders larger than the finished run does. In file-name
// order the growth came first and, held against what had completed, would have been refused for a budget the shrink
// below it frees.
test('a write that frees room runs before one that takes it', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  const body = (bytes) => 'x'.repeat(bytes);
  source('a-reviewer');
  source('z-reviewer', { body: body(60_000) });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const sizes = ['a-reviewer', 'z-reviewer'].map((id) => Buffer.byteLength(get(target(id)), 'utf8'));
  // a-reviewer grows by what z-reviewer gives back, and the folders start so full that only one of the two fits.
  source('a-reviewer', { body: body(60_000) });
  source('z-reviewer');
  const growth = Buffer.byteLength(get(target('z-reviewer')), 'utf8') - sizes[0];
  let pad = SCAN_BUDGET.bytes - sizes[0] - sizes[1] - growth + 2_000;
  for (let each = 0; pad > 0; each += 1) {
    const head = `---\ndescription: "Theirs."\nmode: subagent\n---\n\n`;
    const take = Math.min(pad, 60_000);
    put(`${TARGET_FOLDER}/padding-${each}.md`, head + body(take - head.length));
    pad -= take;
  }
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  for (const id of ['a-reviewer', 'z-reviewer']) assert.match(result.stdout, new RegExp(`${id}: rewrote ${TARGET_FOLDER}/${id}\\.md`, 'u'), result.stdout);
  assert.match(get(target('a-reviewer')), /xxxx/);
  assert.doesNotMatch(get(target('z-reviewer')), /xxxx/);
  assert.equal(typeof cwd, 'string');
});

// A write that fails must not keep a grant the project has narrowed: the retirements run first, and one failure stops
// neither them nor the roles after it.
test('a stale grant is retired even when an unrelated write fails', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('a-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  source('z-reviewer');
  assert.equal((await run('sync', '--opencode')).status, 0);
  assert.match(get(target('a-reviewer')), /"action":"shell"/);

  // a-reviewer narrows its Bash grant to a scoped rule, so its generated shell rule must go. z-reviewer's own target
  // is a folder, so its write fails in the same run while the folder around it stays writable: the retirement must
  // still happen. A folder is the failure the filesystem gives, not a stub.
  source('a-reviewer', { extra: ['tools: Read, Bash(git diff:*)'] });
  rmSync(path.join(cwd, target('z-reviewer')));
  mkdirSync(path.join(cwd, target('z-reviewer')));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.opencode\/agents\/z-reviewer\.md: not written \(EEXIST\); rerun sync after resolving it/);
  assert.match(result.stdout, /a-reviewer: refused: Expected plain tool names/);
  assert.match(result.stdout, /a-reviewer: removed \.opencode\/agents\/a-reviewer\.md/);
  // The grant is gone, which is the whole point: the file that carried it is not there to be dispatched.
  assert.throws(() => get(target('a-reviewer')), { code: 'ENOENT' });
});

// The caveats are printed before the first file is touched: a run that throws part way would otherwise install a role
// whose rules nothing had said anything about.
test('the caveats come before the first write, not after the last', async (t) => {
  const { cwd, run, source } = fixture(t);
  source('local-reviewer');
  mkdirSync(path.join(cwd, target('local-reviewer')), { recursive: true });
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  const printed = result.stdout.split('\n');
  const role = printed.findIndex((line) => line.includes('local-reviewer:'));
  assert.ok(role >= 0, result.stdout);
  // R7-19: each index is held to being found **and** earlier than the role's line. `indexOf` returns -1 for a caveat
  // that was never printed, and -1 is less than any index, so comparing the two alone passed on the very absence this
  // is here to catch.
  for (const caveat of [PERMISSION_CAVEAT, EXTERNAL_CAVEAT, PRECEDENCE_CAVEAT, ATTENDED_CAVEAT]) {
    const at = printed.indexOf(caveat);
    assert.ok(at >= 0, `not printed: ${caveat}\n${result.stdout}`);
    assert.ok(at < role, `printed after the role's own line: ${caveat}\n${result.stdout}`);
  }
});

// The one place a project's own text reaches this output, which never prints a definition's body: a double-quoted YAML
// scalar decodes JSON escapes, so a frontmatter `name` can carry a real ESC, and an operator reading a verdict from
// `aidrian agents` or `aidrian check` would have their terminal retitled or repainted by it.
test('a control character in a project`s frontmatter is escaped before it reaches the terminal', async (t) => {
  const { put, run, source } = fixture(t);
  source('local-reviewer');
  put('.opencode/agents/other.md', '---\nname: "\\u001b[31mEVIL\\u001b]0;title\\u0007"\ndescription: "Claims a name."\n---\n\nBody.\n');
  const result = await run('preview');
  assert.equal(result.status, 1);
  const output = `${result.stdout}${result.stderr}`;
  assert.doesNotMatch(output, /[\u0000-\u0008\u000b-\u001f]/u, 'no raw control character reaches the output');
  assert.match(result.stderr, /its frontmatter claims the role "\\u001b\[31mEVIL\\u001b\]0;title\\u0007", not "other"/);
});

// The docs tell a project to commit these files. A checkout that gives them CRLF must not turn every generated
// definition into one this command no longer owns: ownership and drift are judged with the line endings normalized,
// while the concurrent-write check still reads the file byte for byte.
test('a generated definition checked out with CRLF is still this command`s own', async (t) => {
  const { cwd, get, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const written = get(target('local-reviewer'));
  writeFileSync(path.join(cwd, target('local-reviewer')), written.replaceAll('\n', '\r\n'));

  const checked = await run('sync', '--opencode', '--check');
  assert.equal(checked.status, 0, checked.stdout);
  assert.match(checked.stdout, /local-reviewer: up to date/);
  assert.doesNotMatch(checked.stdout, /hand-written/);
  // Its source narrows the grant: the file is still ours to retire, which a hand-written one would never be.
  source('local-reviewer', { extra: ['tools: Read, Bash(git diff:*)'] });
  const retired = await run('sync', '--opencode');
  assert.equal(retired.status, 1);
  assert.match(retired.stdout, /local-reviewer: removed/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
});

// R1-6 holds for a definition this command never wrote as well: two layers claim the role, and the project's own file
// is left exactly as it stands.
test('a hand-written definition and a config entry for one ID is a conflict, and the file is kept', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  const own = '---\ndescription: "Ours."\nmode: subagent\n---\n\nOurs alone.\n';
  put(target('local-reviewer'), own);
  put('opencode.json', `${JSON.stringify({ agents: { 'local-reviewer': { mode: 'subagent' } } }, null, 2)}\n`);
  for (const args of [['preview'], ['sync', '--opencode', '--check'], ['sync', '--opencode']]) {
    const result = await run(...args);
    assert.equal(result.status, args[0] === 'preview' ? 0 : 1, args.join(' '));
    assert.match(result.stdout, /local-reviewer: defined twice; also defined in opencode\.json, and \.opencode\/agents\/local-reviewer\.md defines it here too/, args.join(' '));
    assert.equal(get(target('local-reviewer')), own, args.join(' '));
  }
});

// Every line of this output goes through one escape, so no value a project controls can end a line or forge another:
// a file name may hold a control character just as a frontmatter value may.
test('a control character in a path is escaped in every line the command prints', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('local-reviewer');
  // A path reaches these lines where no value of a frontmatter does: the diagnostic for a source that cannot be read
  // names the file itself. Unreadable, so the line is the one that carries the raw path.
  const odd = `${SOURCE_FOLDER}/ev\u001b[31mil\u0007.md`;
  put(odd, definition({ name: 'other' }));
  // Removing the fixture needs no read of it, so the mode stays as it is: the folder's own mode is untouched.
  chmodSync(path.join(cwd, odd), 0o000);
  const result = await run('preview');
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /not a readable regular file/, output);
  assert.doesNotMatch(output, /[\u0000-\u0008\u000b-\u001f\u007f]/u, JSON.stringify(output));
  assert.match(output, /ev\\u001b\[31mil\\u0007\.md/, output);
  assert.throws(() => get(target('other')), { code: 'ENOENT' });
});

// **A definition's role is its file name**, so a definition this reader cannot read claims its stem like any other and
// stops nothing. Everything the sync needs of such a file asks no YAML: the stem, the marker on its first line, a byte
// comparison for drift, a measured size. The guard that used to stop the whole run here was the reason four rounds of
// scanner bugs were catastrophic rather than merely wrong, and it never covered the case it was written for: it could
// not see `"na\x6de":` or an explicit `? name`, both of which a real parser resolves to a `name` key.
test('a definition the reader cannot read claims its stem, and holds back only a role not installed yet', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  // Installed while nothing unreadable stands, so the loop below measures a role the run **maintains**. The fixture
  // this replaces registered its own subject in the first iteration, after which no iteration could have shown
  // whether a fresh registration proceeds.
  assert.equal((await run('sync', '--opencode')).status, 0);
  assert.match(get(target('local-reviewer')), /"action":"shell"/);
  source('fresh-reviewer', { extra: ['tools: Read'] });

  // The last two shapes are from the stop this replaced, kept so the coverage of a document no parser reads does not go
  // with the stop: a tab in the indentation, and a `": "` on another key. **A doubled key is not on this list, and
  // measured it should not be**: `uniqueKeys` is off for the identity read, so a doubled `extra` leaves the `name`
  // question answered -- there is none -- and the role really is the stem. The host agrees by loading nothing at all
  // from such a file: on the installed 2.6.7, `.opencode/agent/dupkey.md` and a `dupnamed.md` carrying both a `name`
  // and a doubled key appear in no agent list, so neither claims a role there and neither can collide with one here.
  for (const frontmatter of ['model: [', 'model: [\nname: something', 'model: [\n"na\\x6de": something', 'model: [\n? name',
    'skills:\n\t- knowledge', 'extra: Reviews: carefully']) {
    put('.opencode/mode/theirs.md', `---\ndescription: "Theirs."\n${frontmatter}\n---\n\nTheirs.\n`);
    // The source narrows while that file stands: the revocation must still reach the host.
    source('local-reviewer', { extra: ['tools: Read'] });
    const kept = await run('sync', '--opencode');
    const said = `${kept.stdout}${kept.stderr}`;
    assert.match(said, /theirs: hand-written; kept, not regenerated: \.opencode\/mode\/theirs\.md; its frontmatter could not be read \(/, `${frontmatter}: ${said}`);
    assert.doesNotMatch(get(target('local-reviewer')), /"action":"shell"/, `${frontmatter}: the installed role was not maintained`);
    assert.throws(() => get(target('theirs')), { code: 'ENOENT' }, frontmatter);
    // And the role that is not installed yet is the one held back, by name, with the reason and the fix.
    assert.match(said, /fresh-reviewer: refused: \.opencode\/mode\/theirs\.md is a definition this reader could not parse, and OpenCode may still load it under a `name` it recovers/, `${frontmatter}: ${said}`);
    assert.throws(() => get(target('fresh-reviewer')), { code: 'ENOENT' }, frontmatter);
    source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
    await run('sync', '--opencode');
  }
  // With that file gone, the held role registers: the hold lasts exactly as long as the file does.
  rmSync(path.join(cwd, '.opencode/mode/theirs.md'), { force: true });
  const freed = await run('sync', '--opencode');
  assert.equal(freed.status, 0, `${freed.stdout}${freed.stderr}`);
  assert.equal(typeof get(target('fresh-reviewer')), 'string');
});

// **A fence this reader will not frame is the same hold, and used to be a permission bypass.** The host's framing is
// wider than this reader's on four counts, each measured on the installed OpenCode 2.6.7 with `opencode debug agents`,
// one definition per shape in `.opencode/agent`: a trailing space after the opening `---` loaded as `beta`, a leading
// byte-order mark as `delta`, a `---x` closing fence as `gamma`, and a block with no closing fence whose lines are all
// YAML as `alpha`. Read as files with no block, each was reported as holding its own stem, no role was held back, and
// the sync wrote a second definition for the role the host already loads -- measured end to end, the host then merged
// both tables last-match-wins and the role carried the hand-written `{'*','*',allow}` as its last matching rule. The
// deny-first table is a floor on what a role's **own definition** grants, which is the one thing a second definition
// for that role takes away. So the framing that failed is a failed read like any other: the file is named, every role
// not installed yet waits, and nothing says the role is the file's own stem.
test('a fence only the host frames holds a role back, and is never reported as holding its own stem', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  source('fresh-reviewer', { extra: ['tools: Read'] });
  // Each shape declares `name: local-reviewer` with a rule allowing everything, the file the bypass was measured with:
  // if the hold fails, the sync writes `.opencode/agents/fresh-reviewer.md` while this stands.
  const claim = ['name: local-reviewer', 'description: Theirs.', 'permissions:', '  - { action: "*", resource: "*", effect: allow }'].join('\n');
  for (const [what, text] of [
    ['a trailing space after the opening fence', `--- \n${claim}\n---\n\nTheirs.\n`],
    ['a leading byte-order mark', `\uFEFF---\n${claim}\n---\n\nTheirs.\n`],
    ['a closing fence written ---x', `---\n${claim}\n---x\n\nTheirs.\n`],
    ['no closing fence at all, every line below it YAML', `---\n${claim}\n`],
  ]) {
    put('.opencode/mode/theirs.md', text);
    const result = await run('sync', '--opencode');
    const said = `${result.stdout}${result.stderr}`;
    // A held role is a refused role, so the run exits 1 and the operator is told rather than left with a quiet pass.
    assert.equal(result.status, 1, `${what}: ${said}`);
    // The file is named at all, which a reader that framed nothing here never did: it reported no such file.
    assert.match(said, /theirs: hand-written; kept, not regenerated: \.opencode\/mode\/theirs\.md; its frontmatter could not be read \(line 1: its frontmatter block is opened by/u, `${what}: ${said}`);
    // And it is named as a file whose role this reader does not know, never as one whose role is its file name.
    assert.match(said, /so the role it claims may not be its file name/u, `${what}: ${said}`);
    assert.doesNotMatch(said, /so it carries no fields here and its role is its file name/u, `${what}: ${said}`);
    assert.match(said, /fresh-reviewer: refused: \.opencode\/mode\/theirs\.md is a definition this reader could not parse/u, `${what}: ${said}`);
    assert.throws(() => get(target('fresh-reviewer')), { code: 'ENOENT' }, `${what}: a second definition was written for a role the host already loads`);
    // The role already installed is still maintained beside it, so a revocation would still reach the host.
    assert.equal(typeof get(target('local-reviewer')), 'string', what);
  }
  // The hold lasts exactly as long as the file does, here as for a document that framed and would not parse.
  rmSync(path.join(cwd, '.opencode/mode/theirs.md'), { force: true });
  const freed = await run('sync', '--opencode');
  assert.equal(freed.status, 0, `${freed.stdout}${freed.stderr}`);
  assert.equal(typeof get(target('fresh-reviewer')), 'string');
});

// **The one claim a file name does not settle**, now read rather than guessed at. A hand-written definition whose
// `name` differs from its stem is one the host gives another ID than this does, and a definition written for that name
// would be a second file claiming one role. The parser reads that name in every spelling, so the stop below covers the
// escaped and explicit keys the regex that stood here could not see, and the folded, quoted, aliased and flow-mapped
// values it never resolved. The regex is gone, and with it the refusal of every unwritten role that one unreadable
// file used to cause.
test('a definition claiming another role stops the run, in every spelling of the key and of its value', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read'] });
  const claims = [
    ['a folded value', 'name: >-\n  local-reviewer'],
    ['a literal value', 'name: |-\n  local-reviewer'],
    ['a quoted value', '"name": "local-reviewer"'],
    ['an escaped key', '"na\\u006de": local-reviewer'],
    ['an explicit key', '? name\n: local-reviewer'],
    // These two are the whole frontmatter, since a root flow mapping and an indented root mapping are the document's
    // own shape rather than a line inside one.
    ['a root flow mapping', '{name: local-reviewer, description: "Theirs."}', true],
    ['a uniformly indented root mapping', '  name: local-reviewer\n  description: "Theirs."', true],
    ['an aliased value', 'anchored: &who local-reviewer\nname: *who'],
  ];
  for (const [what, frontmatter, whole] of claims) {
    put('.opencode/mode/theirs.md', whole
      ? `---\n${frontmatter}\n---\n\nTheirs.\n`
      : `---\ndescription: "Theirs."\n${frontmatter}\n---\n\nTheirs.\n`);
    const result = await run('sync', '--opencode');
    assert.equal(result.status, 1, `${what}: ${result.stdout}${result.stderr}`);
    assert.match(`${result.stdout}${result.stderr}`, /\.opencode\/mode\/theirs\.md: its frontmatter claims the role "local-reviewer", not "theirs", its file name, so discovery is ambiguous for every role/, what);
    assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' }, `${what}: nothing is written while two files claim one role`);
  }
});

// **What used to turn one unrelated error into a repository-wide refusal.** The predicate that stood here marked a
// file's identity unresolved whenever a parse problem met a `name`-shaped line, and then held back every role that was
// not installed yet. A valid `display name:` beside an ordinary `name:` triggered it, telling the operator to fix a
// name that was already plain, and so did a `name:` written in a prompt below a fence the reader had not framed.
// A document the parser reads has a name, and that is the end of the question; one it cannot read is one no host reads
// a role from either, so it claims nothing and holds nothing back.
test('a parse failure or a second name-shaped key refuses no role but its own', async (t) => {
  const { get, run, source, put } = fixture(t);
  source('fresh-reviewer', { extra: ['tools: Read'] });
  for (const [what, body] of [
    ['a valid key that only looks like a name', '---\ndescription: "Theirs."\nname: theirs\ndisplay name: Theirs.\n---\n\nTheirs.\n'],
    ['a name written in a prompt below an unframed fence', '---\ndescription: "Theirs."\nmodel: [\n\nWrite it like this:\n\nname: fresh-reviewer\n'],
    ['a document no parser reads', '---\ndescription: "Theirs."\nescapes: ["\\q"]\n---\n\nTheirs.\n'],
  ]) {
    put('.opencode/mode/theirs.md', body);
    const result = await run('sync', '--opencode');
    assert.equal(result.status, 0, `${what}: ${result.stdout}${result.stderr}`);
    assert.doesNotMatch(result.stdout, /fresh-reviewer: refused/u, `${what}: a role of its own was refused for another file's problem`);
    assert.equal(typeof get(target('fresh-reviewer')), 'string', what);
  }
});

// A role's ID is set in its frontmatter and nowhere else, so a `name:` line in a prompt -- a YAML snippet in the
// instructions, say -- says nothing about which role a file claims. Searching the whole file for one stopped every
// sync in a project that documented its own frontmatter inside a prompt.
test('a name in a prompt is no claim on a role, and stops nothing', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  // A source whose ID is the one the prompt below names: if anything read that prompt, this role would read as taken.
  source('example');
  // Both are installed before the unreadable file appears, so what the prompt does is measured on roles the run
  // maintains, and the hold on a role that is not installed yet is measured in its own test.
  assert.equal((await run('sync', '--opencode')).status, 0);
  const prompt = ['Theirs.', '', 'Write the frontmatter like this:', '', '```yaml', 'name: example', 'id: example', '```', ''];
  put('.opencode/mode/theirs.md', `---\ndescription: "Theirs."\nmodel: [\n---\n\n${prompt.join('\n')}`);
  const result = await run('sync', '--opencode');
  assert.match(`${result.stdout}${result.stderr}`, /theirs: hand-written; kept, not regenerated: \.opencode\/mode\/theirs\.md; its frontmatter could not be read/);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /claims the role|ambiguous/u, 'the prompt named no role, so nothing claims one');
  assert.equal(typeof get(target('example')), 'string', 'the role the prompt names keeps its definition');

  // **A file whose fence never closes holds a role back too**, because the host's own framing has no such refusal:
  // finding no closing `---` it takes everything below the opening fence as the block. Measured on the installed
  // 2.6.7 with `opencode debug agents`: `---\nname: alpha\ndescription: A.\n`, with no closing fence at all, loads
  // as `alpha`. What this body does there cannot be told apart from that without reimplementing the host's parse and
  // its retry, so it is held back like any other document this reader could not read, and the file is named.
  put('.opencode/mode/theirs.md', `---\ndescription: "Theirs."\nmodel: [\n\n${prompt.join('\n')}`);
  source('fresh-reviewer');
  const unframed = await run('sync', '--opencode');
  assert.equal(unframed.status, 1, `${unframed.stdout}${unframed.stderr}`);
  assert.match(unframed.stdout, /theirs: hand-written; kept, not regenerated: \.opencode\/mode\/theirs\.md; its frontmatter could not be read \(/u);
  assert.match(unframed.stdout, /fresh-reviewer: refused: \.opencode\/mode\/theirs\.md is a definition this reader could not parse/u);
  assert.throws(() => get(target('fresh-reviewer')), { code: 'ENOENT' }, 'a role not installed yet waits for that file to be fixed');
  // The role already installed is still maintained beside it, so a revocation reaches the host regardless.
  assert.equal(typeof get(target('example')), 'string');
});

// A definition this reader could not read is reported wherever it stands, including where no source and no config
// entry has anything to do with it. A run that printed "No project agents found" over such a file reported absence
// where there is a file it could not read, and exited 0 saying so.
test('a definition the reader could not read is reported even when nothing else claims it', async (t) => {
  const { put, run } = fixture(t);
  put('.opencode/mode/theirs.md', '---\ndescription: "Theirs."\nmodel: [\n---\n\nTheirs.\n');
  const previewed = await run('preview');
  assert.equal(previewed.status, 0, `${previewed.stdout}${previewed.stderr}`);
  assert.doesNotMatch(previewed.stdout, /No project agents found/u, 'absence is not what this project holds');
  assert.match(previewed.stdout, /theirs: hand-written; kept, not regenerated: \.opencode\/mode\/theirs\.md; its frontmatter could not be read \(line 3: flow sequence in block collection must be sufficiently indented and end with a \]\)/);
  // And where a config entry claims the same ID, the conflict names the failed read too.
  put('opencode.json', `${JSON.stringify({ agents: { theirs: { mode: 'subagent' } } }, null, 2)}\n`);
  const conflicted = await run('sync', '--opencode');
  assert.equal(conflicted.status, 1);
  assert.match(conflicted.stdout, /theirs: defined twice; also defined in opencode\.json, and \.opencode\/mode\/theirs\.md defines it here too; its frontmatter could not be read \(/);
});

// A file that opens a frontmatter block and closes it on the next line **has** a closing fence, so it is a definition
// with an empty block and not one this reader could not frame. The difference is which refusal it gets, and a refusal
// of the second kind preserves an installed definition that a file saying nothing has no claim to keep.
test('a frontmatter block with nothing in it is a closed block, and is refused as such', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  assert.match(get(target('local-reviewer')), /"action":"shell"/);
  put(`${SOURCE_FOLDER}/local-reviewer.md`, '---\n---\n\nReview.\n');
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /local-reviewer: refused: no name in its frontmatter/, result.stdout);
  assert.doesNotMatch(result.stdout, /never closed/u, 'an empty block is framed, so it is read and judged');
  // Read and judged, so the definition generated from what this source used to say goes with it.
  assert.match(result.stdout, /local-reviewer: removed \.opencode\/agents\/local-reviewer\.md/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
  assert.equal(typeof cwd, 'string');
});

// A flow collection that opens on the line **below** the key carries on past the key's span just as one on the key's
// own line does, and the field at column zero under it is then a line no host reads as a field. Reading only the text
// after the colon missed it, and the sync granted a role from that field.
test('a collection that opens below the key carries the field under it, whichever line it opened on', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('settled-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.equal((await run('sync', '--opencode')).status, 0);
  const installed = readFileSync(path.join(cwd, target('settled-reviewer')));
  put(`${SOURCE_FOLDER}/local-reviewer.md`, [
    '---', 'name: local-reviewer', 'description: Reviews.', 'model:', '  [', 'tools: Read, Bash', '---', '', 'Review.', '',
  ].join('\n'));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /local-reviewer: refused: line 6: flow sequence in block collection must be sufficiently indented and end with a \]/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
  assert.deepEqual(readFileSync(path.join(cwd, target('settled-reviewer'))), installed, 'another role is untouched by it');
  // A collection that opens below the key and closes there is a value like any other.
  put(`${SOURCE_FOLDER}/local-reviewer.md`, [
    '---', 'name: local-reviewer', 'description: Reviews.', 'model:', '  [a, b]', 'tools: Read', '---', '', 'Review.', '',
  ].join('\n'));
  const fine = await run('sync', '--opencode');
  assert.equal(fine.status, 0, `${fine.stdout}${fine.stderr}`);
  assert.match(fine.stdout, /local-reviewer: wrote/);
});

// A quoted key in a flow mapping takes its value with no space after the colon, so the value's own opening quote is a
// quote and its `#` is part of the string. Requiring the space read the quote as punctuation and the hash as a comment,
// which left the mapping open and stopped every sync in a project carrying one.
test('a flow mapping whose quoted key is followed straight by its value is a value that ends', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  put('.opencode/mode/theirs.md', '---\ndescription: "Theirs."\nprompts: {"prompt":"Try #help"}\n---\n\nTheirs.\n');
  put(`${SOURCE_FOLDER}/local-editor.md`, [
    '---', 'name: local-editor', 'description: Reviews.', 'prompts: {"prompt":"Try #help", "other":"x"}',
    'tools: Read', '---', '', 'Review.', '',
  ].join('\n'));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /local-editor: wrote \.opencode\/agents\/local-editor\.md/);
  assert.match(get(target('local-editor')), /"action":"read"/);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /does not end on its own line/u);
});

// A definition already there whose value does not end on its own line costs it the fields this reader would have taken
// from it, and nothing else: its role is its file name, so the run reports the read that failed and goes on. Framing is
// the whole of what this asks of such a file -- whether the host can load it is the host's own answer, and a value this
// reader does not resolve, such as an anchor or a tag, ends where its line does.
// Every fixture here is a document no YAML loader reads, so none of them is a file OpenCode loads as a role: what a
// valid `name` this reader cannot read would do is the open question of R5-24, not something these cases cover.
test('a discovered definition whose value does not end on its own line is kept and reported, not refused', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  // Installed first, so each iteration measures a role the run maintains while that file stands.
  assert.equal((await run('sync', '--opencode')).status, 0);
  // A definition already there claims its own file name, so a value that does not end on its line costs it the fields
  // this reader would have taken from it and nothing else: the run reports the read that failed and goes on.
  for (const value of ['model: [', 'extra: "unterminated', 'extra: {a: [b', "extra: 'unterminated", 'model: [\nname: something']) {
    put('.opencode/mode/other.md', `---\ndescription: "Theirs."\n${value}\n---\n\nTheirs.\n`);
    const result = await run('sync', '--opencode');
    assert.match(`${result.stdout}${result.stderr}`, /other: hand-written; kept, not regenerated: \.opencode\/mode\/other\.md; its frontmatter could not be read \(/u, value);
    assert.equal(typeof get(target('local-reviewer')), 'string', value);
  }
  // A value this reader does not resolve ends where its line ends, so the file claims its own stem and the run goes on.
  for (const value of ['nope: &anchor x', 'extra: !!str hi', 'model: sonnet # fallback: haiku']) {
    put('.opencode/mode/other.md', `---\ndescription: "Theirs."\n${value}\n---\n\nTheirs.\n`);
    const result = await run('sync', '--opencode');
    assert.equal(result.status, 0, `${value}: ${result.stdout}${result.stderr}`);
    assert.equal(typeof get(target('local-reviewer')), 'string', value);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /other\.md/u, value);
  }
});

// A value may hold a newline as well as an escape: a double-quoted YAML key decodes JSON escapes, so `"a\nb"` is a key
// with a real line break in it, and a POSIX file name may hold one outright. Escaping each line after a split would
// make such a newline a split point instead of a character, and the role's own reason would print a line of its own --
// one saying whatever the project wrote, such as another role confirmed up to date. Each value is escaped whole, before
// anything is joined, so one role is one line. A key is what still carries a project's own text into a refusal on this
// path, now that the value of a key the mapping does not read is neither read nor judged.
test('a reason holding a decoded newline prints on one line, forging none', async (t) => {
  const { put, run } = fixture(t);
  const key = '"a\\nlocal-reviewer: up to date"';
  put(`${SOURCE_FOLDER}/local-reviewer.md`, [
    '---',
    'name: local-reviewer',
    'description: Reviews.',
    `${key}: one`,
    `${key}: two`,
    '---',
    '',
    'Review.',
    '',
  ].join('\n'));
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  const printed = result.stdout.split('\n').filter((line) => line !== '');
  assert.deepEqual(printed.filter((line) => line.startsWith('local-reviewer:')).length, 1, result.stdout);
  assert.match(printed[0], /^local-reviewer: refused: `a\\u000alocal-reviewer: up to date` \(line 5\): the key appears twice$/);
  assert.doesNotMatch(result.stdout, /^local-reviewer: up to date$/mu, 'no line the project wrote stands on its own');
});

// The same on the error path, where a file name reaches the message: two definitions claim one role, and one of their
// paths holds a newline.
test('a path holding a newline is escaped on the error path, not split', async (t) => {
  const { put, run, source } = fixture(t);
  source('local-reviewer');
  const own = '---\ndescription: "Ours."\nmode: subagent\n---\n\nOurs alone.\n';
  put(`.opencode/agents/we\nird.md`, own);
  put(`.opencode/agent/we\nird.md`, own);
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.equal(result.stderr.split('\n').filter((line) => line !== '').length, 1, JSON.stringify(result.stderr));
  assert.match(result.stderr, /\.opencode\/agent\/we\\u000aird\.md and \.opencode\/agents\/we\\u000aird\.md both define the role/);
});

// Every folder the host reads a role from is searched before a source counts as unregistered. The mode folders are no
// echo of a constant: a definition in one claims the ID, so the source it names is kept, not regenerated.
test('a hand-written definition in a mode folder claims its role, and no target is written', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  source('local-editor');
  const own = '---\ndescription: "Ours."\nmode: primary\n---\n\nOurs alone.\n';
  put('.opencode/mode/local-reviewer.md', own);
  put('.opencode/modes/local-editor.md', own);
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /local-reviewer: hand-written; kept, not regenerated: \.opencode\/mode\/local-reviewer\.md/);
  assert.match(result.stdout, /local-editor: hand-written; kept, not regenerated: \.opencode\/modes\/local-editor\.md/);
  for (const id of ['local-reviewer', 'local-editor']) assert.throws(() => get(target(id)), { code: 'ENOENT' }, id);
  assert.equal(get('.opencode/mode/local-reviewer.md'), own);
  assert.equal((await run('sync', '--opencode', '--check')).status, 0);
});

// What a reader of these definitions must weigh before installing them, said by every mode about the same state: the
// mapping writes nothing but `ask` over a deny-first table, which is a floor on what a role's own definition grants and
// never a bound on the session that dispatches it. The shell line is said only where a role was actually granted one.
test('every mode says what the rules a generated role carries mean', async (t) => {
  const { run, source } = fixture(t);
  source('local-reviewer', { extra: ['tools: Read'] });
  for (const args of [['preview'], ['sync', '--opencode', '--dry-run'], ['sync', '--opencode', '--check'], ['sync', '--opencode']]) {
    const { stdout } = await run(...args);
    // The wording itself is pinned once, in test/opencode-agent-files.test.mjs; these modes are held to printing it.
    for (const caveat of [PERMISSION_CAVEAT, EXTERNAL_CAVEAT, PRECEDENCE_CAVEAT, ATTENDED_CAVEAT]) {
      assert.ok(stdout.includes(caveat), `${args.join(' ')}: ${stdout}`);
    }
    assert.doesNotMatch(stdout, /not sandboxed/, args.join(' '));
  }
  source('local-reviewer', { extra: ['tools: Read, Write, Edit, Bash'] });
  assert.match((await run('preview')).stdout, /A shell rule is not sandboxed on OpenCode\./);
});

test('preview reports a project with no agents, and the command refuses to run outside a checkout', async (t) => {
  const { cwd, run } = fixture(t);
  const empty = await run('preview');
  assert.equal(empty.status, 0);
  assert.match(empty.stdout, /No project agents found in \.claude\/agents/);
  assert.equal((await run('sync')).status, 1);
  assert.equal((await run('sync', '--opencode', '--dry-run', '--check')).status, 1);
  assert.match((await run('nonsense')).stderr, /usage: aidrian agents preview \| sync --opencode/);
  const outside = mkdtempSync(path.join(os.tmpdir(), 'aidrian-agents-outside-'));
  t.after(() => rmSync(outside, { force: true, recursive: true }));
  const result = await cliCall(['agents', 'preview'], { cwd: outside, env: { ...process.env, GIT_CEILING_DIRECTORIES: outside } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Run aidrian agents inside a Git checkout/);
  assert.equal(typeof cwd, 'string');
});
