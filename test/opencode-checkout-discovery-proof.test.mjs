import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyFirst } from '../scripts/opencode-checkout-discovery-proof.mjs';

const request = name => [{ role: 'system', content: `Read now: docs/${name}-only.md.` },
  { role: 'user', content: 'Run the probe' }];

test('only the first request can prove checkout-specific knowledge delivery', () => {
  for (const name of ['main', 'linked', 'unrelated']) {
    const correct = request(name);
    verifyFirst(name, [correct]);
    assert.throws(() => verifyFirst(name, []), /missing first/);
    assert.throws(() => verifyFirst(name, [[correct[0]]]), /missing first/);
    assert.throws(() => verifyFirst(name, [[correct[1]], correct]), /missing knowledge/);
    for (const other of ['main', 'linked', 'unrelated']) {
      if (other === name) continue;
      assert.throws(() => verifyFirst(name, [request(other)]), /missing knowledge/);
      assert.throws(() => verifyFirst(name, [[...correct, request(other)[0]]]), /received/);
    }
  }
});
