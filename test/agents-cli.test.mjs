// `aidrian agents preview | sync --opencode`: what it writes, what it keeps, what it refuses, and what it never
// overwrites. Every case runs on its own mkdtemp Git checkout, through cliCall in the test's own process.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { SOURCE_FOLDER, registration, syncLedger } from '../plugins/aidrian/lib/agent-registration.mjs';
import { ATTENDED_CAVEAT, PERMISSION_CAVEAT, PRECEDENCE_CAVEAT } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { DEFINITION_CAP, SCAN_BUDGET } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import { GENERATED_MARKER, TARGET_FOLDER } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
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

// A read that failed is not a verdict on what a source grants, so it retires nothing: the definition an earlier sync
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
  assert.equal((await run('sync', '--opencode')).status, 0);
  const kept = get(target('reworded-reviewer'));
  // One narrows its grant; the other only changes its instructions, which is out of sync and grants nothing new.
  source('narrowed-reviewer', { extra: ['tools: Read'] });
  source('reworded-reviewer', { extra: ['tools: Read, Write, Edit, Bash'], body: 'Review only the diff.' });
  const count = 17;
  const size = Math.floor((SCAN_BUDGET.bytes - 4000) / count);
  for (let each = 0; each < count; each += 1) {
    const head = definition({ name: `filler-${each}`, body: '' });
    put(`${SOURCE_FOLDER}/filler-${each}.md`, head + 'x'.repeat(size - Buffer.byteLength(head)));
  }
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /narrowed-reviewer: removed \.opencode\/agents\/narrowed-reviewer\.md/);
  assert.throws(() => get(target('narrowed-reviewer')), { code: 'ENOENT' });
  assert.doesNotMatch(result.stdout, /reworded-reviewer: removed/, result.stdout);
  assert.match(result.stdout, /reworded-reviewer: refused: writing them would leave the folders OpenCode reads at/);
  assert.equal(get(target('reworded-reviewer')), kept, 'a role that granted nothing new keeps the definition it had');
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
  assert.match((await run('sync', '--opencode', '--dry-run')).stdout, /local-reviewer: would remove \(\.opencode\/agents\/local-reviewer\.md\)/);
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
test('a sync that would leave the agents folders over the scan budget writes nothing', async (t) => {
  const { get, put, run, source } = fixture(t);
  // A role registered before the folders grew, whose source then narrows its Bash grant to a scoped rule: it is
  // out-of-sync, its generated file is still this command's own, and the rules in that file are the wider ones.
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
  assert.equal(result.status, 1);
  assert.match(result.stdout, /local-reviewer-0: refused: writing them would leave the folders OpenCode reads at \d+ bytes, over the 1048576 a scan reads, which the next run could not read whole; nothing is written/);
  for (const id of ids) assert.throws(() => get(target(id)), { code: 'ENOENT' }, id);
  // The narrowed role is refused like the rest, and the file carrying its earlier, wider rules is retired all the
  // same: a stale grant goes whatever else the run cannot do, in the one state that also refuses to replace it.
  assert.match(result.stdout, /narrowed-reviewer: refused: writing them would leave the folders OpenCode reads at/);
  assert.match(result.stdout, /narrowed-reviewer: removed \.opencode\/agents\/narrowed-reviewer\.md/);
  assert.throws(() => get(target('narrowed-reviewer')), { code: 'ENOENT' });
  // A budget that refuses unrelated additions does not keep a stale grant installed: the retirement still runs.
  put(`${TARGET_FOLDER}/stale-reviewer.md`, `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: [{"action":"shell","resource":"*","effect":"ask"}]\n---\n\nOld.\n`);
  const again = await run('sync', '--opencode');
  assert.equal(again.status, 1);
  assert.match(again.stdout, /stale-reviewer: removed \.opencode\/agents\/stale-reviewer\.md/);
  assert.throws(() => get(target('stale-reviewer')), { code: 'ENOENT' });
  assert.equal((await run('preview')).status, 0, 'preview reports the same state and never fails for it');
});

// `aidrian check` asks for the inventory by name, which renders nothing, so it judges the budget on each source's own
// size: a floor for what its render would be, since the render only ever adds. Without that the check reported no
// budget at all and ended by offering a command that would refuse every write. The floor is sure of what it names and
// silent where it cannot be, so a check may say nothing of a projection a sync still refuses, and never the reverse.
test('an inventory asked by name still names a budget its sources alone pass', async (t) => {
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
  const refused = named.roles.filter((role) => role.state === 'refused' && /over the 1048576 a scan reads/u.test(role.reason));
  assert.equal(refused.length, named.roles.length, JSON.stringify(named.roles.map((role) => [role.id, role.state])));
  assert.deepEqual(named.roles.map((role) => role.text), named.roles.map(() => null), 'by name renders nothing');
  // The writing answer refuses the same run, and writes nothing.
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /local-reviewer-0: refused: writing them would leave the folders OpenCode reads at/);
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
  for (const caveat of [PERMISSION_CAVEAT, PRECEDENCE_CAVEAT, ATTENDED_CAVEAT]) {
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

// A definition already there whose frontmatter **no parser reads** stops the whole run: the `name:` in it was never
// established, so the role it claims is unknown, and an unknown claim leaves every role's state unknown. The line
// names the file and the line and ends with what clears it.
//
// Every value below is one the carried parser refuses, and none of them is a shape it reads: an anchor, an alias, a
// tag it resolves and a folded value were each on this list while a hand-rolled reader stood here, and each is
// ordinary YAML that stops nothing now. A row that the parser reads would assert the stop and never reach it.
test('a discovered definition whose frontmatter no parser reads stops the run, and says what clears it', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  for (const value of ['model: [', 'extra: "unterminated', 'extra: one\nextra: two', 'skills:\n\t- knowledge', 'extra: Reviews: carefully']) {
    put('.opencode/mode/other.md', `---\ndescription: "Theirs."\n${value}\n---\n\nTheirs.\n`);
    const result = await run('sync', '--opencode');
    assert.equal(result.status, 1, value);
    assert.match(result.stderr, /^\.opencode\/mode\/other\.md: (?:`[^`]+` \(line \d+\)|line \d+): .*, so which role it defines is unknown; fix its frontmatter at that line, then run again$/mu, value);
    assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' }, value);
  }
  // And a definition the parser **does** read stops nothing, which is what keeps the rows above a statement about
  // documents no parser reads rather than about a reader's own limits.
  put('.opencode/mode/other.md', '---\ndescription: "Theirs."\nnope: &anchor x\nalso: *anchor\n---\n\nTheirs.\n');
  const read = await run('sync', '--opencode');
  assert.equal(read.status, 0, read.stdout + read.stderr);
  assert.equal(typeof get(target('local-reviewer')), 'string', 'a definition the parser reads holds back no role');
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
    for (const caveat of [PERMISSION_CAVEAT, PRECEDENCE_CAVEAT, ATTENDED_CAVEAT]) {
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

// What an installed definition already grants is read off its frontmatter block alone, end to end: a hand edit spread
// the real table over several lines, which this reader cannot read, and the role's own instructions carry a deny-only
// example of one. Read over the whole file the example answered for the table -- a table asking for nothing, so
// narrower than anything a source yields -- and the run kept the file, leaving its real `shell` grant installed in the
// one state that also refuses to replace it. A table this reader cannot read is a table whose grants are unknown, and
// unknown counts as wider, so the file goes.
test('a permissions example in a role`s instructions cannot answer for the table its frontmatter carries', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('narrowed-reviewer', { extra: ['tools: Read'] });
  // Its generated file, hand-edited: the real table asks for `shell`, written over several lines, and the body shows
  // a deny-only table as an example. Both halves are needed -- without the spread table the frontmatter line answers,
  // and without the example the whole-file read found no line at all and reached the same verdict by luck.
  put(target('narrowed-reviewer'), [
    '---',
    GENERATED_MARKER,
    'description: "Reviews a change against the project rules."',
    'mode: subagent',
    'permissions: [',
    '  {"action":"*","resource":"*","effect":"deny"},',
    '  {"action":"shell","resource":"*","effect":"ask"}',
    ']',
    '---',
    '',
    'Your rules deny everything first, as in:',
    '',
    'permissions: [{"action":"*","resource":"*","effect":"deny"}]',
    '',
  ].join('\n'));
  // Over budget, so the run refuses to rewrite it and the retirement is the only thing that can take the grant away.
  const count = 17;
  const size = Math.floor((SCAN_BUDGET.bytes - 4000) / count);
  for (let each = 0; each < count; each += 1) {
    const head = definition({ name: `filler-${each}`, body: '' });
    put(`${SOURCE_FOLDER}/filler-${each}.md`, head + 'x'.repeat(size - Buffer.byteLength(head)));
  }
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /narrowed-reviewer: refused: writing them would leave the folders OpenCode reads at/);
  assert.match(result.stdout, /narrowed-reviewer: removed \.opencode\/agents\/narrowed-reviewer\.md/, result.stdout);
  assert.throws(() => get(target('narrowed-reviewer')), { code: 'ENOENT' }, 'the file carrying the shell grant is gone');
});

// Each write is held against what the run has **completed**, not against the plan it made. The retirements run first,
// because they are the writes that free room; a retirement that fails frees nothing, and the plan has already counted
// the space it would have freed. Every write after it then went ahead against a budget the run no longer had, and left
// the folders larger than the next scan reads -- which stops that scan, so no later check, update or retirement of any
// role happens at all.
test('a removal that failed cannot let a later write pass the budget it freed room for', async (t) => {
  const { cwd, get, put, run } = fixture(t);
  // Definitions already in the folder the host reads, which the next scan must read too.
  for (let each = 0; each < 15; each += 1) {
    const head = `---\ndescription: "Theirs."\nmode: subagent\n---\n\n`;
    put(`${TARGET_FOLDER}/their-${each}.md`, head + 'x'.repeat(64_000 - head.length));
  }
  // A generated definition with no source: the retirement whose 60,000 bytes the plan spends on the write below.
  const stale = `---\n${GENERATED_MARKER}\ndescription: "Stale."\nmode: subagent\npermissions: [{"action":"read","resource":"*","effect":"ask"}]\n---\n\n`;
  put(target('stale-reviewer'), stale + 'x'.repeat(60_000 - stale.length));
  // One new source, whose generated definition fits only once those 60,000 bytes are free.
  const head = definition({ name: 'newcomer', body: '' });
  put(`${SOURCE_FOLDER}/newcomer.md`, head + 'x'.repeat(40_000 - Buffer.byteLength(head)));
  // The plan passes: a dry run names no budget, and writes nothing.
  const dry = await run('sync', '--opencode', '--dry-run');
  assert.equal(dry.status, 0, dry.stdout);
  assert.match(dry.stdout, /newcomer: would write/);
  assert.doesNotMatch(dry.stdout, /over the 1048576 a scan reads/, dry.stdout);

  // The folder the removal and the write both need is read-only, so the removal fails as the filesystem fails it.
  // A folder permission, not a stub: the failure is the filesystem's. Every retirement targets this one folder
  // (`owned`), which is where every write goes too, so no fixture can fail a removal and leave the writes writable;
  // what this asserts is therefore the **reason** the write did not happen -- the room the run has, weighed before any
  // filesystem call -- and never an EACCES that would have stopped it anyway. The arithmetic behind that reason is
  // held on its own below, with no filesystem in it at all.
  chmodSync(path.join(cwd, TARGET_FOLDER), 0o555);
  const result = await run('sync', '--opencode');
  // Restored before the assertions, not in a t.after: the fixture's own cleanup is registered first and would run
  // before any hook added here, leaving a folder it cannot empty.
  chmodSync(path.join(cwd, TARGET_FOLDER), 0o755);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /stale-reviewer: still there \(\.opencode\/agents\/stale-reviewer\.md\)/, result.stdout);
  assert.equal(typeof get(target('stale-reviewer')), 'string', 'the retirement did not happen');
  // The write is refused by the room the run has, naming the budget -- not attempted and failed by the filesystem.
  assert.match(result.stderr, /\.opencode\/agents\/newcomer\.md: not written \(writing it would leave the folders OpenCode reads at \d+ bytes, over the 1048576 a scan reads, which the next run could not read whole\); rerun sync after resolving it/u, result.stderr);
  assert.doesNotMatch(result.stderr, /newcomer\.md: not written \(EACCES/u, result.stderr);
  assert.throws(() => get(target('newcomer')), { code: 'ENOENT' });
});

// The arithmetic the reason above rests on, with no filesystem in it: the run's own ledger admits the write exactly
// when the retirement before it has been credited. `remove` and `wrote` are called after the call that did the work
// returned, so a retirement that threw credits nothing and the write that its space was planned for is refused.
test('the run`s ledger admits a write only once the retirement before it has been credited', () => {
  const scan = { folders: new Map([[TARGET_FOLDER, { entries: 3 }]]), files: 3, bytes: SCAN_BUDGET.bytes - 10_000 };
  const retired = { target: target('stale-reviewer'), current: 'x'.repeat(20_000) };
  const write = { target: target('newcomer'), text: 'y'.repeat(25_000), current: undefined };

  // Uncredited: the write is 25,000 bytes into 10,000 of room, and the line names the budget it would pass.
  const uncredited = syncLedger(scan);
  assert.match(uncredited.roomFor(write) ?? '', /^1063576 bytes, over the 1048576 a scan reads$/u);

  // Credited by the retirement: 30,000 bytes of room, and the same write fits.
  const credited = syncLedger(scan);
  credited.remove(retired);
  assert.equal(credited.roomFor(write), null);
  // And once it has happened, the room is gone again: a second write of the same size is refused.
  credited.wrote(write);
  assert.match(credited.roomFor({ ...write, target: target('another') }) ?? '', /bytes, over the 1048576 a scan reads$/u);

  // A retirement that freed no file -- one whose text the run never held -- credits nothing.
  const nothing = syncLedger(scan);
  nothing.remove({ target: retired.target, current: undefined });
  assert.match(nothing.roomFor(write) ?? '', /^1063576 bytes, over the 1048576 a scan reads$/u);

  // A rewrite is weighed as its change, not as its whole size: replacing 25,000 bytes with 25,000 adds nothing, and
  // it takes no new file or folder entry either.
  const rewrite = syncLedger({ ...scan, bytes: SCAN_BUDGET.bytes - 1 });
  assert.equal(rewrite.roomFor({ ...write, current: 'y'.repeat(25_000) }), null);
  // Past the file count, a new definition is refused by that count and a rewrite of one still is not.
  const counted = syncLedger({ folders: new Map(), files: SCAN_BUDGET.files, bytes: 0 });
  assert.match(counted.roomFor(write) ?? '', new RegExp(`^${SCAN_BUDGET.files + 1} definitions, over the ${SCAN_BUDGET.files} a scan reads$`, 'u'));
  assert.equal(counted.roomFor({ ...write, current: 'y' }), null);
  // Past the entries one folder may hold, likewise, and only for a file that folder does not have yet.
  const full = syncLedger({ folders: new Map([[TARGET_FOLDER, { entries: SCAN_BUDGET.entries }]]), files: 0, bytes: 0 });
  assert.match(full.roomFor(write) ?? '', new RegExp(`^${SCAN_BUDGET.entries + 1} entries in ${TARGET_FOLDER}, over ${SCAN_BUDGET.entries}$`, 'u'));
  assert.equal(full.roomFor({ ...write, current: 'y' }), null);
});

// A config entry claiming the ID of a generated definition whose source is gone is the same conflict as one claiming a
// source's ID: two layers define the role. Retiring the file instead deleted it silently, exiting 0, in the one state
// where nothing said the entry was there -- `roles` carries no entry for a source that is gone, so the conflict had
// nowhere to be reported from.
test('a config entry claiming a generated definition whose source is gone is a conflict, and the file is kept', async (t) => {
  const { cwd, get, put, run, source } = fixture(t);
  source('local-reviewer');
  assert.equal((await run('sync', '--opencode')).status, 0);
  const written = get(target('local-reviewer'));
  rmSync(path.join(cwd, SOURCE_FOLDER, 'local-reviewer.md'));
  put('opencode.json', `${JSON.stringify({ agents: { 'local-reviewer': { mode: 'subagent' } } }, null, 2)}\n`);
  for (const args of [['preview'], ['sync', '--opencode', '--dry-run'], ['sync', '--opencode', '--check'], ['sync', '--opencode']]) {
    const result = await run(...args);
    assert.equal(result.status, args[0] === 'preview' ? 0 : 1, args.join(' '));
    assert.match(result.stdout, /local-reviewer: defined twice; also defined in opencode\.json, and \.opencode\/agents\/local-reviewer\.md defines it here too, generated for a source that is gone; remove one of the two, then run again/, args.join(' '));
    assert.doesNotMatch(result.stdout, /local-reviewer: (removed|would remove|generated with no source left)/, args.join(' '));
    assert.equal(get(target('local-reviewer')), written, args.join(' '));
  }
  // The check reports it as a role defined in two layers, and never as a definition with no source left.
  const named = registration(cwd, { names: true });
  assert.deepEqual(named.removals, []);
  assert.deepEqual(named.roles.map((role) => [role.id, role.state]), [['local-reviewer', 'conflict']]);
  // Remove the entry and the definition is retired again, which is what proves the conflict is the only thing keeping it.
  rmSync(path.join(cwd, 'opencode.json'));
  assert.match((await run('sync', '--opencode')).stdout, /local-reviewer: removed/);
  assert.throws(() => get(target('local-reviewer')), { code: 'ENOENT' });
});

// Every size this feature compares against the per-file cap is the size a checkout gives the file: the render is
// written with `\n`, and a checkout that gives these committed files CRLF stores one byte more per line. Sized by its
// own line endings, this definition passed the cap at 60,388 bytes and was then 90,397 on disk -- over the 65,536 a
// scan reads, for the very scan it was sized for, which stops there and leaves every other role unchecked.
test('a generated definition whose CRLF size passes the per-file cap is refused, though its own bytes do not', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('small-reviewer');
  // 30,000 lines of one character: the source is inside the input cap, the render is 60,388 bytes by its own line
  // endings and 90,397 as a CRLF checkout stores it.
  const head = definition({ name: 'crlf-reviewer', body: '' });
  put(`${SOURCE_FOLDER}/crlf-reviewer.md`, head + Array.from({ length: 30_000 }, () => 'x').join('\n') + '\n');
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /crlf-reviewer: refused: its definition would be 90397 bytes, over the 65536 a scan reads; shorten its instructions/, result.stdout);
  assert.throws(() => get(target('crlf-reviewer')), { code: 'ENOENT' });
  // The role that fits is written all the same, and it fits as a CRLF checkout would store it.
  const fits = get(target('small-reviewer'));
  assert.ok(Buffer.byteLength(fits.replaceAll('\n', '\r\n'), 'utf8') <= DEFINITION_CAP);
});
