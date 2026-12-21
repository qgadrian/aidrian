import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DEFINITION_CAP, PROJECT_AGENTS } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';

function setup(t, fields = '') {
  const project = mkdtempSync(join(tmpdir(), 'specialists-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const dir = join(project, PROJECT_AGENTS);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'local.md'), `---
name: local
description: "Check: examples"
skills: [sample:guide]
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

test('rejects invalid and reserved IDs before lookup', t => {
  const { run } = setup(t);
  for (const id of ['local_role', 'Local', 'aidrian-local', 'build', 'plan', 'general', 'explore', 'compaction', 'title', 'summary']) {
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
