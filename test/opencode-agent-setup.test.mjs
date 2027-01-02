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
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { setup } from '../plugins/aidrian/scripts/opencode-agent-setup.mjs';
import { DEFAULTS } from '../plugins/aidrian/lib/config-defaults.mjs';
import { quorumRoles } from '../plugins/aidrian/lib/quorum.mjs';
import { roundingInodes } from './rounding-inodes.mjs';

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

function revision(root, role, edit) {
  const file = join(root, 'agents', `${role}.md`);
  const original = readFileSync(file, 'utf8');
  const body = edit(original.split('\n').slice(2).join('\n'));
  const checksum = createHash('sha256').update(body).digest('hex');
  writeFileSync(file, `---\n# aidrian-managed ${role} ${checksum}\n${body}`);
  return original;
}

test('managed sync previews only the installed custom subset and converges after approval', t => {
  const { root } = fixture(t);
  const sync = apply => setup(root, 'sync', ['--managed'], apply);
  assert.deepEqual(sync(true), []);
  assert.deepEqual(readdirSync(root), []);
  setup(root, 'install', ['aidrian-coordinator', ...Object.keys(readCatalog()).slice(0, 15)], true);
  // The subset the install wrote, which includes the roles the coordinator dispatches.
  const ids = readdirSync(join(root, 'agents')).map(name => name.slice(0, -3)).sort();
  assert.ok(ids.length <= Object.keys(readCatalog()).length, 'the install wrote every role, so no subset is left to hold');
  const originals = ids.map(role => revision(root, role, body => body.split('\n---\n')[0] + '\n---\n\nOld prompt\n'));
  const read = () => ids.map(role => readFileSync(join(root, 'agents', `${role}.md`), 'utf8'));
  const before = read();
  const preview = sync();
  assert.deepEqual(preview, ids.map(id => ({ id, action: 'sync' })));
  assert.deepEqual(read(), before);
  assert.deepEqual(sync(true), preview);
  assert.deepEqual(read(), originals);
  assert.deepEqual(sync(true), ids.map(id => ({ id, action: 'unchanged' })));
  assert.equal(readdirSync(join(root, 'agents')).length, ids.length);
});

test('managed sync preserves non-instruction changes, disabled and retired roles and refuses ambiguous files', t => {
  const { root, file } = fixture(t);
  const ids = [id, 'aidrian-coordinator', 'aidrian-architect', 'aidrian-orchestrator', 'aidrian-designer'];
  setup(root, 'install', ids, true);
  const folder = join(root, 'agents');
  revision(root, id, body => body.replace(/^permissions: .*$/mu, 'permissions: [{"action":"shell","resource":"*","effect":"deny"}]'));
  revision(root, ids[1], body => body.replace('mode: primary', 'mode: subagent'));
  revision(root, ids[2], body => `model: local/test\n${body}`);
  revision(root, ids[3], body => body.replace(/^description: .*$/mu, 'description: old'));
  writeFileSync(join(root, 'opencode.json'), JSON.stringify({ agents: { [ids[4]]: { disabled: true } } }));
  revision(root, ids[4], body => `${body}old\n`);
  writeFileSync(join(folder, 'aidrian-retired.md'), readFileSync(file, 'utf8').replace(`managed ${id}`, 'managed aidrian-retired'));
  const read = () => readdirSync(folder).map(name => readFileSync(join(folder, name), 'utf8'));
  const before = read();
  const sync = () => setup(root, 'sync', ['--managed'], true);
  const reasons = { 'aidrian-retired': 'retired', [ids[4]]: 'config' };
  // The roles these dispatch were installed with them and left as written, so they are unchanged.
  const installed = readdirSync(folder).map(name => name.slice(0, -3)).sort();
  assert.ok(ids.every(role => installed.includes(role)));
  assert.deepEqual(sync(), installed.map(id => ids.includes(id) || reasons[id]
    ? { id, action: 'preserve', reason: reasons[id] ?? 'metadata' } : { id, action: 'unchanged' }));
  assert.deepEqual(read(), before);
  fs.appendFileSync(file, 'local edit');
  assert.deepEqual(sync().find(item => item.id === id), { id, action: 'preserve', reason: 'edited', path: file });
  assert.ok(readFileSync(file, 'utf8').endsWith('local edit'));
  const foreign = ['operator.md', 'zz-notes.md'].map(name => join(folder, name));
  for (const path of foreign) writeFileSync(path, 'notes');
  const blocked = read();
  assert.throws(sync, error => error.message.endsWith(`: ${foreign.join(', ')}`) && /every role/u.test(error.message));
  assert.deepEqual(read(), blocked);
});

test('an edited managed role is named and preserved while every other role syncs', t => {
  const { root } = fixture(t);
  setup(root, 'install', [id, 'aidrian-coordinator', 'aidrian-architect'], true);
  const folder = join(root, 'agents');
  // Every installed role, the ones the coordinator and the architect dispatch included, with the explorer first.
  const ids = [id, ...readdirSync(folder).map(name => name.slice(0, -3)).filter(role => role !== id).sort()];
  assert.ok(ids.includes('aidrian-coordinator') && ids.includes('aidrian-architect'));
  const originals = ids.map(role => revision(root, role, body => `${body.split('\n---\n')[0]}\n---\n\nOld prompt\n`));
  const path = join(folder, `${id}.md`);
  const edited = `${readFileSync(path, 'utf8')}local edit`;
  writeFileSync(path, edited);
  assert.deepEqual(setup(root, 'sync', ['--managed'], true), [...ids].sort().map(role => role === id
    ? { id, action: 'preserve', reason: 'edited', path } : { id: role, action: 'sync' }));
  assert.equal(readFileSync(path, 'utf8'), edited);
  assert.deepEqual(ids.slice(1).map(role => readFileSync(join(folder, `${role}.md`), 'utf8')), originals.slice(1));
});

test('managed sync stops if a JSON disable appears during staging', t => {
  const { root, file, run } = fixture(t);
  run('install');
  revision(root, id, body => `${body}old\n`);
  const before = readFileSync(file, 'utf8');
  const write = fs.writeFileSync;
  const mock = t.mock.method(fs, 'writeFileSync', (...args) => {
    write(...args);
    write(join(root, 'opencode.json'), JSON.stringify({ agents: { [id]: { disabled: true } } }));
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => setup(root, 'sync', ['--managed'], true), /changed during sync/u);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(readdirSync(join(root, 'agents')), [`${id}.md`]);
});

test('managed selector is exclusive to sync and cannot mix with other selectors', t => {
  const { root } = fixture(t);
  for (const [verb, ...args] of [['install'], ['remove'], ['sync', id], ['sync', '--review-team'], ['sync', '--managed']]) {
    assert.throws(() => setup(root, verb, ['--managed', ...args], true), /Usage/u);
  }
  assert.deepEqual(readdirSync(root), []);
});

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
  // The team leads, and the roles it dispatches follow it.
  const written = preview.map(row => row.id);
  assert.deepEqual(written.slice(0, ids.size), [...ids]);
  for (const operation of ['install', 'sync']) {
    assert.deepEqual(setup(root, operation, team, true), written.map(id => ({ id, action: 'unchanged' })));
  }
  // Removal takes the team alone and leaves the roles it brought, which another selection may use.
  assert.deepEqual(setup(root, 'remove', team, true), [...ids].map(id => ({ id, action: 'remove' })));
  assert.deepEqual(readdirSync(join(root, 'agents')).sort(), written.slice(ids.size).map(id => `${id}.md`).sort());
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
    const rows = setup(root, operation, team, true);
    assert.deepEqual(rows.find(item => item.id === edited), { id: edited, action: 'preserve', reason: 'edited', path: file });
    assert.deepEqual(rows.filter(item => ![edited, disabled].includes(item.id)).map(item => item.action),
      rows.slice(2).map(() => 'unchanged'));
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

test('managed sync recovers interrupted writes only for eligible installed roles on apply', t => {
  const { root, file } = fixture(t);
  const folder = join(root, 'agents');
  const stage = suffix => join(folder, `.agent-stage-99999999-12345678-1234-1234-1234-123456789ab${suffix}.tmp`);
  const preserved = 'aidrian-architect';
  const absent = 'aidrian-designer';
  const stale = 'aidrian-coordinator';
  setup(root, 'install', [id, preserved, absent, stale], true);
  fs.renameSync(join(folder, `${absent}.md`), stage(1));
  writeFileSync(join(root, 'opencode.json'), JSON.stringify({ agents: { [preserved]: {} } }));
  fs.linkSync(join(folder, `${preserved}.md`), stage(2));
  writeFileSync(stage(3), readFileSync(file, 'utf8').slice(0, -10));
  fs.linkSync(file, stage(4));
  fs.copyFileSync(file, stage(5));
  fs.copyFileSync(join(folder, `${stale}.md`), stage(6));
  const original = revision(root, stale, body => `${body}old\n`);
  t.mock.method(process, 'kill', (pid, signal) => {
    assert.deepEqual([pid, signal], [99999999, 0]);
    throw Object.assign(new Error(), { code: 'ESRCH' });
  });
  const snapshot = () => readdirSync(folder).sort().map(name => [name, readFileSync(join(folder, name), 'utf8')]);
  const before = snapshot();
  const preview = setup(root, 'sync', ['--managed']);
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(setup(root, 'sync', ['--managed'], true), preview);
  for (const n of [4, 5, 6]) assert.equal(fs.existsSync(stage(n)), false);
  assert.equal(readFileSync(join(folder, `${stale}.md`), 'utf8'), original);
  const retained = ([name]) => name !== `${stale}.md` && !/ab[456]\.tmp$/u.test(name);
  assert.deepEqual(snapshot().filter(retained), before.filter(retained));
});

// An interrupted install leaves the staging name linked to the published file, and only the device and inode say which
// staging file that is: a hard link keeps its own path. An inode is a 64-bit identifier and a `Number` holds 53 bits of
// one exactly, so on a filesystem that hands out large ones two files of a device round to the same `Number`
// (test/rounding-inodes.mjs), and recovery would take another program's link for its own and unlink it.
test('a staging file whose inode rounds to the published file`s is not its link, and is not unlinked', t => {
  const { root, file } = fixture(t);
  const folder = join(root, 'agents');
  const staged = join(folder, '.agent-stage-99999999-12345678-1234-1234-1234-123456789abc.tmp');
  setup(root, 'install', [id], true);
  // The published file has a second link, which is no staging name: the folder holds no link of its own to reclaim.
  fs.linkSync(file, join(root, 'external'));
  // Another program's file, at a staging name, by a hard link that keeps its own path, as the real case does.
  writeFileSync(join(root, 'unrelated'), 'another program\n');
  fs.linkSync(join(root, 'unrelated'), staged);
  t.mock.method(process, 'kill', (pid, signal) => {
    assert.deepEqual([pid, signal], [99999999, 0]);
    throw Object.assign(new Error(), { code: 'ESRCH' });
  });
  // The two files exist at once, so every filesystem gives them two inodes and only the fault makes them one `Number`:
  // `files` is that pair, and a disk that answered with one file would fail here rather than pass.
  const run = roundingInodes((fault) => ({ plan: setup(root, 'sync', ['--managed'], true), files: fault.files() }), { first: [file, staged] });
  const plan = run.plan;
  assert.ok(run.files >= 2, `the published file and the staging file are two files, and the window saw ${run.files}`);
  assert.equal(fs.existsSync(staged), true, 'a staging file that is another file is never unlinked');
  assert.equal(readFileSync(staged, 'utf8'), 'another program\n');
  assert.equal(fs.statSync(staged).nlink, 2, 'and its other name still holds it');
  assert.deepEqual(plan, [{ id, action: 'preserve', reason: 'edited', path: file }],
    'a published file with a second link that no staging name holds is not this plugin\'s own');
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

// The list a role dispatches from, read from the generated Markdown the host loads rather than from the catalog the
// setup reads, so a change to either source fails here: the OpenCode ID line the build writes, and the deny rules.
const GENERATED = new URL('../plugins/aidrian/opencode/agents/', import.meta.url);
function generated(id) {
  const text = readFileSync(new URL(`${id === 'aidrian-coordinator' ? 'aidrian-orchestrator' : id}.md`, GENERATED), 'utf8');
  const line = /^Keep project agent IDs unchanged\. .*use its OpenCode ID: (.+?)\. A named agent/mu.exec(text);
  const permissions = /^permissions: (.*)$/mu.exec(text)?.[1] ?? '';
  return { names: line ? [...line[1].matchAll(/`(aidrian-[a-z0-9-]+)`/gu)].map(match => match[1]) : [],
    dispatches: !/action: subagent, resource: "\*", effect: deny/u.test(permissions) };
}

test('every role a dispatching role names is registered by the install that writes it', t => {
  const orchestrator = generated('aidrian-orchestrator');
  // The ids the lesson found missing: the list must name them, or this case reads a line that no longer holds them.
  for (const missing of ['aidrian-agent-issue-writer', 'aidrian-github-archaeologist', 'aidrian-initiative-agent',
    'aidrian-marketing-orchestrator', 'aidrian-support-agent']) {
    assert.ok(orchestrator.names.includes(missing), `the orchestrator no longer names ${missing}`);
  }
  assert.ok(orchestrator.dispatches, 'the orchestrator is denied delegation, so this case proves nothing');
  const selections = [['--review-team'], ['aidrian-coordinator'], ...Object.keys(readCatalog()).map(role => [role])];
  for (const selection of selections) {
    const root = mkdtempSync(join(tmpdir(), 'agent-closure-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    setup(root, 'install', selection, true);
    const registered = new Set(readdirSync(join(root, 'agents')).map(name => name.slice(0, -3)));
    for (const role of registered) {
      const { names, dispatches } = generated(role);
      if (!dispatches) continue;
      for (const name of names) {
        assert.ok(registered.has(name), `${selection.join(' ')} installs ${role}, which dispatches ${name}, and not ${name}`);
      }
    }
  }
  const root = mkdtempSync(join(tmpdir(), 'agent-closure-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  setup(root, 'install', ['aidrian-coordinator'], true);
  const writer = readFileSync(join(root, 'agents', 'aidrian-agent-issue-writer.md'), 'utf8');
  assert.match(writer, /^mode: subagent$/mu);
  // It publishes through the tracker tools and the shell its skill approves, and edits no file and dispatches no one.
  assert.match(writer, /^permissions: \[\{"action":"subagent","resource":"\*","effect":"deny"\},\{"action":"edit","resource":"\*","effect":"deny"\}\]$/mu);
});

test('a role denied delegation installs alone', t => {
  const { root } = fixture(t);
  assert.ok(!generated(id).dispatches && generated(id).names.length, 'the explorer dispatches or names no role');
  assert.deepEqual(setup(root, 'install', [id], true), [{ id, action: 'install' }]);
});

test('native roles, disables and permissions survive unchanged', t => {
  const { root, run } = fixture(t);
  const path = join(root, 'opencode.json');
  const text = '{"agents":{"aidrian-\\u0065xplorer":{"disabled":true},"aidrian-architect":{"permissions":[]}}}';
  writeFileSync(path, text);
  assert.deepEqual(setup(root, 'install', [id, 'aidrian-architect'], true).slice(0, 2).map(row => row.action),
    ['preserve', 'preserve']);
  assert.equal(fs.existsSync(join(root, 'agents', `${id}.md`)), false);
  assert.equal(fs.existsSync(join(root, 'agents', 'aidrian-architect.md')), false);
  assert.equal(readFileSync(path, 'utf8'), text);
  writeFileSync(join(root, 'opencode.jsonc'), '{}');
  assert.throws(() => run('install'), /jsonc/u);
});

test('edited files lose management and links are refused', t => {
  const { root, file, run } = fixture(t);
  run('install');
  const edited = readFileSync(file, 'utf8').replace('mode:', 'disabled: true\nmode:');
  writeFileSync(file, edited);
  assert.deepEqual(setup(root, 'sync', [id], true), [{ id, action: 'preserve', reason: 'edited', path: file }]);
  assert.equal(run('remove'), 'preserve');
  assert.equal(readFileSync(file, 'utf8'), edited);
  rmSync(join(root, 'agents'), { recursive: true });
  symlinkSync(root, join(root, 'agents'));
  assert.throws(() => run('install'), /real directory/u);
});
