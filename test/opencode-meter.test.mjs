import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { contextUsage, meter, tokenLabel } from '../plugins/aidrian-opencode-mod/meter.mjs';

const model = { providerID: 'provider', id: 'm', limit: { context: 10000 } };
const reply = { type: 'assistant', model, tokens: { input: 1, output: 20, reasoning: 3, cache: { read: 999, write: 0 } } };

test('context uses the reply model, all token categories and prompt-only cache hits', () => {
  const usage = contextUsage([reply], [{ ...model, providerID: 'other', limit: { context: 1 } }, model]);
  assert.deepEqual(usage, { tokens: 1023, capacity: 10000, percent: 10.23, cached: 99.9, cold: false });
  assert.equal(tokenLabel(usage), '1K / 10K tokens');
  assert.equal(contextUsage([reply], []).percent, undefined);
  const cold = { ...reply, tokens: { ...reply.tokens, cache: { read: 0, write: 0 } } };
  assert.equal(contextUsage([cold], []).cached, undefined);
  assert.equal(contextUsage([reply, cold], []).cold, true);
});

test('completed compaction and unknown revert boundaries suppress obsolete usage', () => {
  const messages = [reply, { type: 'compaction', id: 'cut', status: 'completed' }];
  assert.equal(contextUsage(messages, []), undefined);
  assert.equal(contextUsage(messages, [], 'missing'), undefined);
  assert.equal(contextUsage(messages, [], 'cut').tokens, 1023);
  assert.equal(contextUsage([...messages, reply], []).tokens, 1023);
});

test('context levels follow the Claude mod and keep a fixed width above capacity', () => {
  assert.deepEqual([0, 19.9, 20, 39.9, 40, 69.9, 70, 120].map(p => meter(p).level), [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.equal(meter(120).filled.length, 16);
  assert.equal(meter(120).label, '120%');
  assert.equal(meter(0).empty.length, 16);
});
