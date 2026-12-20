import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sidecarProblems } from '../plugins/aidrian/lib/audits.mjs';
import { guide, outputs, persona, sequence } from '../scripts/opencode-persona-proof.mjs';

const date = '2026-12-20';
const base = '/plugin/skills/persona-audit';
const source = name => readFileSync(new URL(`../plugins/aidrian/skills/persona-audit/${name}`, import.meta.url), 'utf8');
const [, description, content] = source('SKILL.md').match(/description: (.+)\n---\n\n([\s\S]+)/u);
const next = sequence(base, '/project', '/audits', date);
const tools = [{ function: { name: 'subagent', description: 'explore, general' } }];
const call = replies => next({ description, tools, messages: replies.map(content => ({ role: 'tool', content })) }, replies.length);

test('requires discovery, an advertised agent list without the owner, and the packaged skill body', () => {
  assert.deepEqual(call([]), ['skill', { id: 'persona-audit' }]);
  assert.throws(() => next({ tools, messages: [] }, 0));
  assert.throws(() => next({ description, tools: [], messages: [] }, 0));
  const available = [{ function: { name: 'subagent', description: 'explore, aidrian-backend-developer' } }];
  assert.throws(() => next({ description, tools: available, messages: [] }, 0));
  assert.throws(() => call([content]));
  assert.throws(() => call([`Base directory for this skill: ${base}`]));
});

test('reads both references and the guide before writing only two audit files and requiring CLI confirmation', () => {
  const replies = [`${content}\nBase directory for this skill: ${base}`];
  for (const path of ['/project/personas/integrator.md', `${base}/references/reaching-the-product.md`,
    `${base}/references/report-format.md`, '/project/guide.md']) {
    assert.deepEqual(call(replies), ['read', { path }]);
    assert.throws(() => call([...replies, '1: incomplete']));
    const fixture = { '/project/personas/integrator.md': persona, '/project/guide.md': guide };
    const text = fixture[path] ?? source(path.slice(base.length + 1));
    replies.push(text.trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n'));
  }
  for (const [name, content] of Object.entries(outputs(date))) {
    assert.deepEqual(call(replies), ['write', { path: `/audits/${name}`, content }]);
    assert.throws(() => call([...replies, 'denied']));
    replies.push(`Created file successfully: /audits/${name}`);
  }
  assert.deepEqual(call(replies), ['shell', { command: `aidrian audits check integrator-${date}.md` }]);
  assert.throws(() => call([...replies, 'bad sidecar']));
  assert.equal(call([...replies, `ok: the sidecar of the integrator read-only run on ${date}: 1 findings, 1 not reached, 0 doc gaps`]), null);
});

test('read evidence keeps the unavailable owner and never claims a walk', () => {
  const files = outputs(date);
  const report = `integrator-${date}.md`;
  const data = JSON.parse(files[`integrator-${date}.json`]);
  assert.deepEqual(sidecarProblems(data, { report }), []);
  assert.match(files[report], /\| read \| not walked \|/u);
  assert.match(files[report], /backend-developer owner is unavailable/u);
  assert.equal(data.findings[0].owner, 'backend-developer');
  assert.equal(data.findings[0].evidence_level, 'read');
  data.findings[0].cited = [];
  assert.ok(sidecarProblems(data).length);
});
