import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { agentSnippet, setupRoot } from '../plugins/aidrian/opencode/agent-export.mjs';
import { setup } from '../plugins/aidrian/scripts/opencode-agent-setup.mjs';
import { DEFAULTS } from '../plugins/aidrian/lib/config-defaults.mjs';
import { quorumRoles } from '../plugins/aidrian/lib/quorum.mjs';

test('only an unambiguous global config directory is eligible', () => {
  assert.equal(setupRoot({ XDG_CONFIG_HOME: '/fixture' }), '/fixture/opencode');
  for (const key of ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG_CONTENT', 'XDG_CONFIG_HOME']) {
    assert.throws(() => setupRoot({ [key]: 'custom' }), /Custom configuration/u);
  }
});

const id = 'aidrian-explorer';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'agent-setup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'agents', `${id}.md`);
  const run = (operation, apply = true) => setup(root, operation, [id], apply)[0].action;
  return { root, file, run };
}

test('review team matches explicit default product roles on preview, rerun and removal', t => {
  const { root } = fixture(t);
  const { roles, judge } = quorumRoles('product', DEFAULTS.quorum);
  const ids = new Set(['aidrian-coordinator']);
  for (const role of [...Object.values(roles), judge]) ids.add(`aidrian-${role.agent}`);
  const team = ['--review-team'];
  const preview = setup(root, 'install', team);
  assert.deepEqual(preview, setup(root, 'install', [...ids]));
  assert.deepEqual(readdirSync(root), []);
  assert.deepEqual(setup(root, 'install', team, true), preview);
  for (const operation of ['install', 'sync']) {
    assert.deepEqual(setup(root, operation, team, true), [...ids].map(id => ({ id, action: 'unchanged' })));
  }
  assert.deepEqual(setup(root, 'remove', team, true), [...ids].map(id => ({ id, action: 'remove' })));
  assert.deepEqual(readdirSync(join(root, 'agents')), []);
});

test('review team rejects mixed selections and preserves disabled and edited roles', t => {
  const { root } = fixture(t);
  const team = ['--review-team'];
  assert.throws(() => setup(root, 'install', [...team, id], true), /Usage/u);
  assert.deepEqual(readdirSync(root), []);
  const disabled = 'aidrian-coordinator';
  writeFileSync(join(root, 'opencode.json'), JSON.stringify({ agents: { [disabled]: { disabled: true } } }));
  const plan = setup(root, 'install', team, true);
  assert.equal(plan.find(item => item.id === disabled).action, 'preserve');
  assert.equal(fs.existsSync(join(root, 'agents', `${disabled}.md`)), false);
  const edited = plan.find(item => item.action === 'install').id;
  const file = join(root, 'agents', `${edited}.md`);
  writeFileSync(file, 'local edits');
  for (const operation of ['install', 'sync']) {
    assert.throws(() => setup(root, operation, team, true), /Unmanaged or edited/u);
  }
  assert.equal(setup(root, 'remove', team, true).find(item => item.id === edited).action, 'preserve');
  assert.equal(readFileSync(file, 'utf8'), 'local edits');
});

test('preview, install, upgrade and remove only the selected definition', t => {
  const { root, file, run } = fixture(t);
  assert.equal(run('install', false), 'install');
  assert.equal(run('sync'), 'missing');
  assert.deepEqual(readdirSync(root), []);
  run('install');
  const original = readFileSync(file, 'utf8');
  const role = agentSnippet([id]).agents[id];
  assert.ok(original.endsWith(`\n\n${role.system}\n`));
  assert.ok(original.includes(`permissions: ${JSON.stringify(role.permissions)}\n`));
  assert.doesNotMatch(original.split('\n---\n')[0], /model:/u);
  assert.equal(run('install'), 'unchanged');
  const body = original.split('\n').slice(2).join('\n').replace(role.system, () => 'Older prompt');
  const hash = createHash('sha256').update(body).digest('hex');
  writeFileSync(file, `---\n# aidrian-managed ${id} ${hash}\n${body}`);
  assert.equal(run('install'), 'preserve');
  assert.equal(run('sync'), 'sync');
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.equal(run('remove', false), 'remove');
  assert.equal(run('remove'), 'remove');
  assert.equal(run('remove'), 'unchanged');
});

test('a failed write leaves no partial role or staging file and install can retry', t => {
  const { root, run } = fixture(t);
  const write = fs.writeFileSync;
  const mock = t.mock.method(fs, 'writeFileSync', (file, text, options) => {
    write(file, text.slice(0, 10), options);
    throw new Error('partial write');
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => run('install'), /partial write/u);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(readdirSync(root), ['agents']);
  assert.deepEqual(readdirSync(join(root, 'agents')), []);
  assert.equal(run('install'), 'install');
});

test('publication stays on the destination filesystem and survives interrupted cleanup', t => {
  const { root, run, file } = fixture(t);
  const link = fs.linkSync;
  let staged;
  const mock = t.mock.method(fs, 'linkSync', (source, destination) => {
    staged = source;
    link(source, destination);
    link(source, join(root, 'agents', '.agent-stage-99999999-12345678-1234-1234-1234-123456789abc.tmp'));
  });
  syncBuiltinESMExports();
  try {
    run('install');
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(join(staged, '..'), join(root, 'agents'));
  const orphan = join(root, 'agents', '.agent-stage-99999999-12345678-1234-1234-1234-123456789abd.tmp');
  fs.copyFileSync(file, orphan);
  run('sync', false);
  assert.equal(fs.existsSync(orphan), true);
  assert.equal(run('sync'), 'unchanged');
  assert.deepEqual(readdirSync(join(root, 'agents')), [`${id}.md`]);
  assert.equal(run('remove'), 'remove');
  assert.deepEqual(readdirSync(join(root, 'agents')), []);
  assert.equal(run('install'), 'install');
  link(file, join(root, 'external'));
  assert.equal(run('remove'), 'preserve');
});

test('coordinator keeps orchestrator instructions and restrictions as a separate primary', t => {
  const { root } = fixture(t);
  const primary = 'aidrian-coordinator';
  const child = 'aidrian-orchestrator';
  const role = agentSnippet([child]).agents[child];
  const read = name => readFileSync(join(root, 'agents', `${name}.md`), 'utf8');
  setup(root, 'install', [child], true);
  const original = read(child);
  setup(root, 'install', [primary, child, id], true);
  const text = read(primary);
  assert.match(text, /^mode: primary$/mu);
  assert.ok(text.includes(`permissions: ${JSON.stringify(role.permissions)}\n`));
  assert.ok(text.endsWith(`\n\n${role.system}\n`));
  assert.doesNotMatch(text.split('\n---\n')[0], /model:/u);
  assert.equal(setup(root, 'sync', [primary], true)[0].action, 'unchanged');
  setup(root, 'remove', [primary], true);
  assert.equal(read(child), original);
  assert.match(read(id), /^mode: subagent$/mu);
});

test('native roles, disables and permissions survive unchanged', t => {
  const { root, run } = fixture(t);
  const path = join(root, 'opencode.json');
  const text = '{"agents":{"aidrian-\\u0065xplorer":{"disabled":true},"aidrian-architect":{"permissions":[]}}}';
  writeFileSync(path, text);
  assert.deepEqual(setup(root, 'install', [id, 'aidrian-architect'], true).map(row => row.action),
    ['preserve', 'preserve']);
  assert.equal(readFileSync(path, 'utf8'), text);
  writeFileSync(join(root, 'opencode.jsonc'), '{}');
  assert.throws(() => run('install'), /jsonc/u);
});

test('edited files lose management and links are refused', t => {
  const { root, file, run } = fixture(t);
  run('install');
  const edited = readFileSync(file, 'utf8').replace('mode:', 'disabled: true\nmode:');
  writeFileSync(file, edited);
  assert.throws(() => run('sync'), /edited/u);
  assert.equal(run('remove'), 'preserve');
  assert.equal(readFileSync(file, 'utf8'), edited);
  rmSync(join(root, 'agents'), { recursive: true });
  symlinkSync(root, join(root, 'agents'));
  assert.throws(() => run('install'), /real directory/u);
});
