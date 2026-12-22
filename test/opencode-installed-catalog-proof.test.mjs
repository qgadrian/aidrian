import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { catalog, guidance, loaded, verifyReference } from '../scripts/opencode-installed-catalog-proof.mjs';

const entries = catalog('/copy');
const offered = entries.filter(entry => entry.base);
const missing = entries.find(entry => !entry.base);
const item = ({ id, description }) =>
  `<skill><id>${id}</id><name>${id}</name><description>${description}</description></skill>`;

test('installed guidance distinguishes shipped IDs from host skills and rejects omissions, duplicates and leaks', () => {
  const list = offered.map(item);
  guidance([...list, item({ id: 'host-only', description: 'Builtin' })], entries);
  for (const bad of [list.slice(1), [...list, list[0]], [...list, item(missing)],
    [item({ ...offered[0], description: 'stale' }), ...list.slice(1)]]) {
    assert.throws(() => guidance(bad, entries));
  }
});

test('a load needs the exact body and base of the winning definition', () => {
  const skill = offered[0];
  const { id, content, base } = skill;
  const result = `<skill_content name="${id}">\n# Skill: ${id}\n\n${content}\n\nBase directory for this skill: ${base}\n`;
  loaded(result, skill);
  for (const bad of [result.replace(content, 'truncated'), result.replace(base, `${base}-other`),
    result.replace(id, 'other'), result.replace(content, `${content}\nshadow`)]) {
    assert.throws(() => loaded(bad, skill));
  }
  assert.throws(() => loaded(result, missing));
});

test('hidden guidance alone or an unrelated tool failure cannot prove an unavailable ID', () => {
  const error = { type: 'tool.execution', message: `Unable to load skill ${missing.id}` };
  const result = JSON.stringify({ error, content: [] });
  loaded(result, missing);
  assert.throws(() => loaded(result, offered[0]));
  assert.throws(() => loaded(result.replace(missing.id, 'different'), missing));
  assert.throws(() => loaded(result.replace(error.message, 'permission denied'), missing));
});

test('a reference path or partial read is not the reference content', () => {
  const source = 'heading\n\nbody\n';
  verifyReference('1: heading\n2: \n3: body', source);
  for (const bad of ['references/code-style.md', '1: heading', '1: heading\n2: \n3: stale']) {
    assert.throws(() => verifyReference(bad, source));
  }
});
