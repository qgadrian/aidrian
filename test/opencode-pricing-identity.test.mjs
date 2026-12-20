import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { priceFor, rowCostUsd } from '../plugins/aidrian/lib/model-prices.mjs';

test('qualified Claude IDs select their own version across providers and reasoning variants', () => {
  for (const [identity, version] of [
    ['opencode/claude-opus-4-6', 'opus-4-6'],
    ['openrouter/anthropic/claude-opus-4.6', 'opus-4-6'],
    ['anthropic/claude-opus-5-5#high', 'opus-5-5'],
    ['gateway/anthropic/claude-opus-5-5', 'opus-5-5'],
  ]) {
    const price = priceFor(identity);
    assert.equal(price?.match, version, identity);
    assert.equal(price.fallback, false, identity);
    assert.deepEqual(price, priceFor(`claude-${version}`), identity);
  }
});

test('provider and variant names cannot supply a price or change a model version', () => {
  for (const id of ['opus/local', 'local/probe#opus-4-1', 'opus-4-6/', 'local/probe#high/opus']) {
    assert.equal(priceFor(id), null, id);
  }
  assert.equal(priceFor('gateway/claude-opus-4.99').fallback, true);
  assert.equal(priceFor('gateway/claude-opus-4.6.1').fallback, true);
  assert.equal(priceFor('gateway/claude-opus-4.6#opus-4-1').match, 'opus-4-6');
});

test('repricing keeps qualified keys separate and omits unpriced models', () => {
  const first = 'opencode/claude-opus-4-6';
  const second = 'anthropic/claude-opus-4-6';
  const unknown = 'local/probe#high';
  assert.equal(priceFor(unknown), null);
  const { by_model, usd } = rowCostUsd({
    tokens_by_model: {
      [first]: { input: 1_000_000 },
      [second]: { output: 1_000_000 },
      [unknown]: { input: 1_000_000 },
    },
  });
  const { input, output } = priceFor('claude-opus-4-6');
  assert.deepEqual(by_model, { [first]: input, [second]: output });
  assert.equal(usd, input + output);
});
