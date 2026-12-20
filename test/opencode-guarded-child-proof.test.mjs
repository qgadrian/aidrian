import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyGuards } from '../scripts/opencode-guarded-child-proof.mjs';

const setup = { step: 'setup', status: 6 };
const gate = { step: 'run', script: 'hook-agent-gates.mjs', status: 0 };
const blocked = { step: 'run', script: 'hook-write.mjs', status: 2 };
const refusal = { step: 'refuse', status: 'hook' };
const allowed = { ...blocked, status: 0 };
const pair = [gate, blocked, refusal, allowed, gate];

test('child proof accepts either gate completion order and checks every file pair', () => {
  const writes = [blocked, refusal, allowed];
  assert.deepEqual(verifyGuards([setup, ...pair], 2), writes);
  assert.deepEqual(verifyGuards([setup, ...pair, ...pair], 4), [...writes, ...writes]);
});

test('child proof rejects the test bridge, missing gates, gate failures and missing refusals', () => {
  for (const trace of [
    [{ ...setup, status: 2 }, ...pair],
    [setup, blocked, refusal, allowed],
    [setup, ...pair, { ...gate, status: 2 }],
    [setup, gate, blocked, gate, allowed],
    [setup, gate, allowed, refusal, gate, blocked],
  ]) assert.throws(() => verifyGuards(trace, 2), assert.AssertionError);
});
