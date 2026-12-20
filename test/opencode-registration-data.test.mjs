import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';
import { OPENCODE_REGISTRATION, readAgents, renderAgents, renderRegistration } from '../scripts/build.mjs';

test('registration contains exactly the OpenCode frontmatter with a permissions array for every role', () => {
  const text = readFileSync(OPENCODE_REGISTRATION, 'utf8');
  assert.equal(text, renderRegistration());
  const data = JSON.parse(text);
  const files = renderAgents('opencode');
  assert.equal(Object.keys(data).length, files.size);
  for (const [file, markdown] of files) {
    const fields = parse(markdown.split('\n---\n')[0]);
    const entry = data[file.replace(/\.md$/, '')];
    assert.deepEqual(entry, { permissions: [], ...fields }, file);
    assert.ok(Array.isArray(entry.permissions), file);
  }
});

test('registration preserves model overrides and permission order and rejects malformed permissions', () => {
  const agent = readAgents().find(({ meta }) => meta.access === 'read-only');
  const defaults = { model: 'vendor/model', permissions: [{ action: '*', resource: '*', effect: 'allow' }] };
  const files = renderAgents('opencode', [agent], { defaults });
  const entry = JSON.parse(renderRegistration(files))[`aidrian-${agent.meta.name}`];
  assert.equal(entry.model, defaults.model);
  assert.deepEqual(entry.permissions[0], defaults.permissions[0]);
  assert.deepEqual(entry.permissions.at(-1), { action: 'edit', resource: '*', effect: 'deny' });
  assert.throws(() => renderAgents('opencode', [agent], { defaults: { permissions: {} } }), /permissions must be an array/);
});
