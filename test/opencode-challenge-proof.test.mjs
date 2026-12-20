import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nextCall, ready, revised } from '../scripts/opencode-challenge-proof.mjs';

const source = name => readFileSync(new URL(`../plugins/aidrian/skills/${name}`, import.meta.url), 'utf8');
const [, description, content] = source('challenge/SKILL.md').match(/description: (.+)\n---\n\n([\s\S]+)/u);
const schema = source('planning-agent/references/plan-file.md');
const base = '/fixture/skills/challenge';
const plan = '/fixture/state/plans/export-plan.md';
const numbered = text => text.trimEnd().split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n');
const replies = [`${content}\nBase directory for this skill: ${base}`, numbered(schema), numbered(ready),
  `Edited ${plan} (1 replacement)`, numbered(revised)];
function call(step, results = replies) {
  const messages = results.slice(0, step).map(content => ({ role: 'tool', content }));
  return nextCall({ messages, description }, step, base, plan);
}

test('challenge requires discovery, the full body and the complete sibling schema before changing a local plan', () => {
  assert.throws(() => nextCall({ messages: [] }, 0, base, plan));
  assert.deepEqual(call(0), ['skill', { id: 'challenge' }]);
  assert.deepEqual(call(1), ['read', { path: '/fixture/skills/planning-agent/references/plan-file.md' }]);
  assert.deepEqual(call(2), ['read', { path: plan }]);
  for (const [i, wrong] of [[0, content], [0, replies[0].replace('Doc drift', 'other')],
    [1, numbered(schema.replace('Body sections', 'Other sections'))], [1, numbered(schema.slice(0, -50))],
    [2, numbered(revised)]]) assert.throws(() => call(i + 1, replies.with(i, wrong)));
});

test('the only edit parks an owned question, keeps the slice pending and requires readback', () => {
  assert.deepEqual(call(3), ['edit', { path: plan, oldString: ready, newString: revised }]);
  assert.throws(() => call(4, replies.with(3, 'denied')));
  assert.match(revised, /^status: open-questions$/mu);
  assert.match(revised, /## Approach\n.*\n- /u);
  assert.match(revised, /## Open questions\n- Product owner: .+\?/u);
  assert.match(revised, /status: pending/u);
  assert.deepEqual(call(4), ['read', { path: plan }]);
  assert.throws(() => call(5, replies.with(4, numbered(ready))));
  assert.throws(() => call(5, replies.with(4, numbered(revised.replace('pending', 'complete')))));
  assert.equal(call(5), null);
});
