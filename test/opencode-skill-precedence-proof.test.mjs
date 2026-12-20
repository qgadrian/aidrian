import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextCall } from '../scripts/opencode-skill-precedence-proof.mjs';

const request = (...results) => ({
  messages: [{ role: 'system', content: 'Project probe description; Fallback probe description' },
    ...results.map(content => ({ role: 'tool', content }))],
});

test('skill precedence requires project and fallback guidance without the shadow or any bodies', () => {
  assert.deepEqual(nextCall(request(), 0), ['skill', { id: 'probe-shared' }]);
  for (const content of ['Project probe description', 'Fallback probe description']) {
    assert.throws(() => nextCall({ messages: [{ role: 'system', content }] }, 0));
  }
  for (const text of ['Shadow probe description', 'PROJECT_BODY', 'SHADOW_BODY', 'FALLBACK_BODY']) {
    assert.throws(() => nextCall({ ...request(), tools: [text] }, 0));
  }
});

test('skill precedence requires distinct project and plugin results in order', () => {
  assert.deepEqual(nextCall(request('PROJECT_BODY'), 1), ['skill', { id: 'probe-fallback' }]);
  assert.equal(nextCall(request('PROJECT_BODY', 'FALLBACK_BODY'), 2), null);
  for (const result of ['denied', 'SHADOW_BODY', 'PROJECT_BODY SHADOW_BODY', 'FALLBACK_BODY']) {
    assert.throws(() => nextCall(request(result), 1));
  }
  for (const result of ['denied', 'PROJECT_BODY', 'FALLBACK_BODY SHADOW_BODY']) {
    assert.throws(() => nextCall(request('PROJECT_BODY', result), 2));
  }
  assert.throws(() => nextCall(request('PROJECT_BODY'), 2));
});
