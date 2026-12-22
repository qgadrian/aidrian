import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFINITION_CAP, PROJECT_AGENTS } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import { nativeRoles } from '../plugins/aidrian/opencode/orchestration.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';

function setup(t, fields = '', skills = 'sample:guide') {
  const project = mkdtempSync(join(tmpdir(), 'specialists-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const dir = join(project, PROJECT_AGENTS);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'local.md'), `---
name: local
description: "Check: examples"
skills: [${skills}]
${fields}
---
Keep this.
---
And this.`);
  const run = (...ids) => spawnSync(process.execPath, ['scripts/opencode-project-specialists.mjs', project, ...ids], { encoding: 'utf8' });
  return { project, dir, run };
}

function fixture(t, fields) {
  return setup(t, fields).run('local');
}

function rejected(result, reason) {
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, reason);
}

test('exportable project names survive native inspection without admitting packaged aliases', t => {
  const { dir, run } = setup(t);
  const ids = ['2nd-reader', 'reader-'.padEnd(81, 'a')];
  for (const id of ids) {
    writeFileSync(join(dir, `${id}.md`), `---\nname: ${id}\ndescription: Check\n---\nInstructions`);
  }
  const result = run(...ids);
  assert.equal(result.status, 0, result.stderr);
  const { agents } = JSON.parse(result.stdout);
  const live = [...ids, 'local_role', 'architect', 'aidrian-architect', 'constructor', 'build']
    .map(id => ({ ...(agents[id] ?? agents[ids[0]]), hidden: false, id }));
  assert.deepEqual(nativeRoles(live, readCatalog()).map(role => role.id), [...ids, 'local_role']);
});

test('rejects invalid and reserved IDs before lookup', t => {
  const { run } = setup(t);
  for (const id of ['local_role', 'Local', 'aidrian-local', 'build', 'plan', 'general', 'explore', 'compaction', 'title', 'summary',
    'main', 'aidrian', 'coordinator', 'orchestrator', 'constructor']) {
    rejected(run(id), /Invalid or reserved/);
  }
});

test('duplicate, missing, mismatched and oversized selections never emit partial JSON', t => {
  const { dir, run } = setup(t);
  rejected(run('local', 'local'), /distinct/);
  rejected(run('local', 'other'), /missing other.md/);
  const file = join(dir, 'other.md');
  const text = '---\nname: other\ndescription: Check\n---\nInstructions';
  writeFileSync(file, text.replace('other', 'different'));
  rejected(run('local', 'other'), /matching name/);
  writeFileSync(file, text.padEnd(DEFINITION_CAP + 1));
  rejected(run('local', 'other'), /larger than/);
});

test('rejects linked directories and files even when their targets are valid', t => {
  for (const part of ['.claude', PROJECT_AGENTS, `${PROJECT_AGENTS}/local.md`]) {
    const { project, run } = setup(t);
    const path = join(project, part);
    const target = `${path}-target`;
    renameSync(path, target);
    symlinkSync(target, path);
    rejected(run('local'), /unlinked/);
  }
  const { dir, run } = setup(t);
  linkSync(join(dir, 'local.md'), join(dir, 'alias.md'));
  rejected(run('local'), /unlinked/);
});

test('exclusions also close shell and delegation; unsupported tools are reported', t => {
  const result = fixture(t, 'tools: Read, Edit, Write, Bash, Agent, Unknown\ndisallowedTools: [Edit]');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /not mapped: Unknown/);
  assert.match(result.stderr, /Review permissions before installation: agent ask rules can override global denials\./);
  const { agents } = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(agents), ['local']);
  assert.equal(agents.local.mode, 'subagent');
  assert.match(agents.local.system, /sample:guide.*\n\nKeep this\.\n---\nAnd this\.$/);
  assert.deepEqual(agents.local.permissions, [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'ask' },
  ]);
});

test('editing does not imply delegation and missing tools narrow to discovery', t => {
  for (const [fields, expected] of [
    ['tools: [Edit, Write, Bash, Agent]\ndisallowedTools: Agent', ['edit', 'shell']],
    ['disallowedTools: [Read]', ['glob', 'grep']],
  ]) {
    const result = fixture(t, fields);
    assert.equal(result.status, 0, result.stderr);
    const { permissions } = JSON.parse(result.stdout).agents.local;
    assert.deepEqual(permissions.map(rule => rule.action), ['*', ...expected]);
    assert.ok(permissions.every(rule => rule.effect !== 'allow'));
  }
});

test('scoped exclusions fail without a snippet', t => {
  const result = fixture(t, 'tools: [Read]\ndisallowedTools: Read(private/**)');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /scoped/);
});

test('every prompt requires reporting unresolved work independently of skill loading', t => {
  for (const [skills, fields, load] of [
    ['', 'tools: Read', false],
    ['sample:guide', 'tools: Read', false],
    ['aidrian:knowledge', 'disallowedTools: Skill', false],
    ['aidrian:knowledge', 'tools: Read', true],
  ]) {
    const result = setup(t, fields, skills).run('local');
    assert.equal(result.status, 0, result.stderr);
    const { system } = JSON.parse(result.stdout).agents.local;
    assert.match(system, /Report unavailable skills and unsupported checks as unresolved\./);
    assert.equal(system.includes('Load these skills by ID'), load);
    assert.ok(system.endsWith('\n\nKeep this.\n---\nAnd this.'));
  }
});

test('reviewer asks only for exact declared skills, not shell, delegation or editing', t => {
  const result = setup(t, 'tools: [Read, Bash, Agent, LSP]\ndisallowedTools: [Edit, Write]',
    'aidrian:knowledge, knowledge, local-guide, sample:guide, aidrian:unknown').run('local');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /unresolved skill: sample:guide/);
  assert.match(result.stderr, /unresolved skill: aidrian:unknown/);
  assert.match(result.stderr, /Bash \(dependent checks unresolved\)/);
  const { permissions, system } = JSON.parse(result.stdout).agents.local;
  assert.match(system, /Load these skills by ID before starting: knowledge, local-guide/);
  assert.deepEqual(permissions, [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'ask' },
    { action: 'skill', resource: 'knowledge', effect: 'ask' },
    { action: 'skill', resource: 'local-guide', effect: 'ask' },
  ]);
});

test('explicit Skill exclusion wins and an editor keeps its existing Skill scope', t => {
  for (const fields of ['tools: [Read, Skill]\ndisallowedTools: Skill', 'disallowedTools: [Skill]']) {
    const result = setup(t, fields, 'aidrian:knowledge').run('local');
    assert.match(result.stderr, /Skill excluded/);
    const { permissions, system } = JSON.parse(result.stdout).agents.local;
    assert.ok(!permissions.some(rule => rule.action === 'skill'));
    assert.doesNotMatch(system, /Load these skills/);
  }
  const result = setup(t, 'tools: [Edit, Write, Skill]', 'aidrian:knowledge').run('local');
  assert.deepEqual(JSON.parse(result.stdout).agents.local.permissions, [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'edit', resource: '*', effect: 'ask' },
    { action: 'skill', resource: '*', effect: 'ask' },
  ]);
  rejected(setup(t, 'tools: Read', '"local-*"').run('local'), /skill IDs/);
});
