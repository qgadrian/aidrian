import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextCall } from '../scripts/opencode-manual-skill-proof.mjs';

const request = (...results) => ({
  messages: [{ role: 'system', content: 'probe-visible Visible control description' },
    ...results.map(content => ({ role: 'tool', content }))],
});

test('manual skill proof requires a visible control and no initial manual skill disclosure', () => {
  assert.deepEqual(nextCall(request(), 0), ['skill', { id: 'probe-visible' }]);
  assert.throws(() => nextCall({ messages: [] }, 0));
  for (const text of ['probe-manual', 'Manual control description', 'MANUAL_BODY']) {
    assert.throws(() => nextCall({ ...request(), tools: [text] }, 0));
  }
});

test('manual skill proof requires both bodies from separate direct model calls', () => {
  assert.deepEqual(nextCall(request('VISIBLE_BODY'), 1), ['skill', { id: 'probe-manual' }]);
  assert.equal(nextCall(request('VISIBLE_BODY', 'MANUAL_BODY'), 2), null);
  assert.throws(() => nextCall(request('denied'), 1));
  assert.throws(() => nextCall(request('VISIBLE_BODY', 'denied'), 2));
  assert.throws(() => nextCall(request('VISIBLE_BODY MANUAL_BODY'), 1));
});
