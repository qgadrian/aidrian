// `aidrian agents preview | sync --opencode`: what it writes, what it keeps, what it refuses, and what it never
// overwrites. Every case runs on its own mkdtemp Git checkout, through cliCall in the test's own process.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { SOURCE_FOLDER } from '../plugins/aidrian/lib/agent-registration.mjs';
import { PROJECT_AGENTS, SCAN_BUDGET } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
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

test('the neutral source folder is the folder the Claude Code adapter reads', () => {
  assert.equal(SOURCE_FOLDER, PROJECT_AGENTS);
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
  assert.match(result.stdout, /local-reviewer: not mapped: mcp__supabase__execute_sql/);
  const text = get(target('local-reviewer'));
  assert.match(text, /Tools your source grants are unavailable to you here: ToolSearch, mcp__supabase__execute_sql\./);
  assert.match(text, /Report work that needs them as blocked with the tool named, and never substitute another route\./);
  assert.match(text, /Settings of your source that do not apply here: model\./);
  assert.match((await run('preview')).stdout, /not mapped: ToolSearch/);
});

test('a refused role writes nothing and exits 1 while every supported role is written', async (t) => {
  const { get, put, run, source } = fixture(t);
  source('local-reviewer');
  source('local-editor', { extra: ['permissionMode: acceptEdits'] });
  source('scoped', { extra: ['tools: Bash(git diff:*)'] });
  put(`${SOURCE_FOLDER}/aidrian-reviewer.md`, definition({ name: 'aidrian-reviewer' }));
  put(`${SOURCE_FOLDER}/broken.md`, '---\nname: broken\ndescription: Reviews.\ntools: &shared [Read]\n---\n\nBody.\n');
  const result = await run('sync', '--opencode');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /local-editor: refused: permissionMode "acceptEdits" has no OpenCode equivalent/);
  assert.match(result.stdout, /scoped: refused: Expected plain tool names/);
  assert.match(result.stdout, /aidrian-reviewer: refused: its file name is no usable OpenCode agent ID/);
  assert.match(result.stdout, /broken: refused: `tools` \(line 4\): an anchor or an alias/);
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
  assert.match(result.stderr, /Run this command inside a Git checkout/);
  assert.equal(typeof cwd, 'string');
});
