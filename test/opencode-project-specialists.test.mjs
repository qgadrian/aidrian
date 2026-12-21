import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function fixture(t, fields) {
  const project = mkdtempSync(join(tmpdir(), 'specialists-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const dir = join(project, '.claude', 'agents');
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
  return spawnSync(process.execPath, ['scripts/opencode-project-specialists.mjs', project, 'local'], { encoding: 'utf8' });
}

test('exclusions also close shell and delegation; unsupported tools are reported', t => {
  const result = fixture(t, 'tools: Read, Edit, Write, Bash, Agent, Unknown\ndisallowedTools: [Edit]');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /not mapped: Unknown/);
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
