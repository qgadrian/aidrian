import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { proofMode } from '../scripts/opencode-compaction-proof.mjs';
import { projectStep, verifySteps } from '../scripts/opencode-step-usage.mjs';

test('step usage cannot replace routed or automatic compaction checks', () => {
  for (const flags of [['--steps', '--routed'], ['--routed', '--steps'], ['--steps', '--automatic']]) {
    assert.throws(() => proofMode(flags), /--steps must run alone/);
  }
  assert.throws(() => proofMode(['--steps'], {}), /--steps must run alone/);
  assert.deepEqual(proofMode(['--steps']), { stepsOnly: true, routed: false });
  assert.deepEqual(proofMode(['--routed'], {}), { stepsOnly: false, routed: true });
});

const idle = ['assistant', 'compaction', 'assistant'].map((type, id) => ({ type, id: String(id), sessionID: 's' }));
const steps = [0, 2].flatMap(i => {
  const identity = { sessionID: 's', assistantMessageID: String(i) };
  return [
    { ...identity, type: 'session.step.started', model: 'localprobe/probe' },
    { ...identity, type: 'session.step.ended', input: i ? 11 : 30, output: i ? 5 : 3,
      reasoning: 0, read: i ? 6 : 12, write: 0, cost: 0 },
  ];
});

test('one pair per primary, no summary pair or mismatched usage', () => {
  verifySteps(steps, idle);
  for (const bad of [steps.slice(1), [...steps, ...steps.slice(2)], steps.slice().reverse(),
    ...[{ sessionID: 'other' }, { assistantMessageID: '1' }, { cost: undefined }, { read: 0 },
      { input: 42 }, { reasoning: 1 }].map(change => steps.with(1, { ...steps[1], ...change })),
    steps.with(0, { ...steps[0], model: 'wrong' })]) {
    assert.throws(() => verifySteps(bad, idle), assert.AssertionError);
  }
});

test('step projection drops unrelated and nested data', () => {
  const data = { sessionID: 's', assistantMessageID: '0', extra: true,
    model: { providerID: 'localprobe', id: 'probe', extra: true }, cost: 0,
    tokens: { input: 30, output: 3, reasoning: 0, cache: { read: 12, write: 0, extra: true } } };
  for (const row of steps.slice(0, 2)) assert.deepEqual(projectStep({ type: row.type, data }), row);
  assert.equal(projectStep({ type: 'other', data }), undefined);
});
