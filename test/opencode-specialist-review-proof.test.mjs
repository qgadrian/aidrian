import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { offeredRoles } from '../scripts/opencode-design-import-proof.mjs';
import { completion, review, reviewer, route } from '../scripts/opencode-specialist-review-proof.mjs';

const catalog = (...names) => [{ function: { name: 'subagent',
  description: names.map(name => `- ${name}: Review with architect`).join('\n') } }];

test('project architect takes precedence regardless of order; descriptions and partial names do not qualify', () => {
  for (const names of [['architect', 'aidrian-architect'], ['aidrian-architect', 'architect']]) {
    assert.equal(reviewer(offeredRoles(catalog(...names)), 'architect'), 'architect');
  }
  assert.equal(reviewer(offeredRoles(catalog('aidrian-architect')), 'architect'), 'aidrian-architect');
  assert.equal(reviewer(offeredRoles(catalog('architect-helper', 'other-architect')), 'architect'), undefined);
});

test('an absent specialist ends the turn after loading the skill, listing available owners without dispatch', () => {
  const request = 'specialist-review fixture-auditor --base main';
  const probe = review({ mode: 'missing', request, saved: {}, skill: 'review body' });
  const messages = [{ role: 'user', content: request }];
  const tools = catalog('aidrian-architect', 'fixture-auditor-helper');
  assert.deepEqual(probe.next({ messages, tools }), ['skill', { id: 'specialist-review' }]);
  messages.push({ role: 'tool', content: 'review body' });
  assert.equal(probe.next({ messages, tools }),
    'Blocked: fixture-auditor unavailable. Available: aidrian-architect, fixture-auditor-helper');
  assert.throws(() => probe.next({ messages, tools: catalog('aidrian-architect', 'fixture-auditor') }));
});

const saved = { agent_id: 'ses_ABC', agent: 'architect', branch: 'fixture', head_sha: 'first', base_sha: 'base' };

test('only a verified architect on the same branch and base can receive the changed head', () => {
  assert.deepEqual(route(saved, undefined, 'second'), {});
  assert.deepEqual(route(undefined, saved, 'second'), {});
  assert.deepEqual(route(saved, saved, 'first'), {});
  assert.deepEqual(route({ ...saved }, saved, 'second'), { sessionID: 'ses_ABC' });
  for (const field of Object.keys(saved)) {
    assert.deepEqual(route({ ...saved, [field]: 'ses_other' }, saved, 'second'), {});
    assert.deepEqual(route(saved, { ...saved, [field]: 'ses_other' }, 'second'), {});
  }
});

test('stop skips dispatch even when the changed head qualifies for refresh', () => {
  assert.equal(route(saved, saved, 'second', true), null);
  assert.equal(route(saved, undefined, 'second', true), null);
});

test('completion requires the matching receipt, child, state, description and exact reply in order', () => {
  const receipt = { role: 'tool', tool_call_id: 'call_1', content: 'Working in the background (sessionID: ses_ABC).' };
  const result = { role: 'user', content: `<background-result kind="subagent" sessionID="ses_ABC" state="completed" description="Review fixture architecture">
Reviewed first
</background-result>` };
  const check = (messages, expected) => completion(messages, 'call_1', 'Reviewed first', expected);
  assert.equal(check([receipt, result]), 'ses_ABC');
  assert.equal(check([receipt, result], 'ses_ABC'), 'ses_ABC');
  assert.throws(() => check([receipt, result], 'ses_other'), /Refresh changed child/u);
  assert.throws(() => check([result]), /Missing dispatch receipt/u);
  assert.equal(check([result, receipt]), undefined);
  assert.equal(check([receipt, { ...result, role: 'assistant' }]), undefined);
  for (const text of ['ses_ABC', 'completed', 'Review fixture architecture', 'Reviewed first']) {
    assert.equal(check([receipt, { ...result, content: result.content.replace(text, 'other') }]), undefined);
  }
});
