import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { reads, verifyFeedback } from '../scripts/opencode-feedback-proof.mjs';

const head = 'a'.repeat(40);
const draft = JSON.stringify({ number: 7, isDraft: true, headRefOid: head });
const owed = { pr: 7, state: 'owed', reason: 'not_run', repo: 'probe/fixture', head };
const clear = { ...owed, state: 'clear', reason: 'off' };
const output = (result, code) => `${JSON.stringify(result)}\nexit=${code}`;

test('feedback status and exit must agree with the policy and pull request', () => {
  for (const [auto, result, code] of [[true, owed, 2], [false, clear, 0]]) {
    const check = text => verifyFeedback(auto, text, reads, draft, draft);
    check(output(result, code));
    for (const change of [{ pr: 8 }, { head: 'other' }, { repo: 'other' }, { state: 'unknown' }, { reason: 'unknown' }]) {
      assert.throws(() => check(output({ ...result, ...change }, code)), assert.AssertionError);
    }
    assert.throws(() => check(output(result, 2 - code)), assert.AssertionError);
    assert.throws(() => check(output(result, code) + '\nextra'), assert.AssertionError);
  }
});

test('even rejected writes, missing reads and changes to the draft fail the proof', () => {
  const check = (calls, after = draft) => verifyFeedback(true, output(owed, 2), calls, draft, after);
  assert.throws(() => check([]), assert.AssertionError);
  for (const write of [['pr', 'ready', '7'], ['pr', 'merge', '7'], ['api', '--method', 'POST']]) {
    assert.throws(() => check([...reads, write]), assert.AssertionError);
    assert.throws(() => verifyFeedback(false, output(clear, 0), [...reads, write], draft, draft), assert.AssertionError);
  }
  assert.throws(() => check(reads, draft.replace('true', 'false')), assert.AssertionError);
  assert.throws(() => check(reads, draft.replace(head, 'other')), assert.AssertionError);
});
