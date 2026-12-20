import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { completion, route } from '../scripts/opencode-specialist-review-proof.mjs';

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
