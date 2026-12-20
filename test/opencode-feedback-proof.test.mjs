import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { childChoice, choice, reads, recordReads, verifyFeedback, verifyRecord } from '../scripts/opencode-feedback-proof.mjs';

const head = 'a'.repeat(40);
const draft = JSON.stringify({ number: 7, isDraft: true, headRefOid: head });
const owed = { pr: 7, state: 'owed', reason: 'not_run', repo: 'probe/fixture', head };
const clear = { ...owed, state: 'clear', reason: 'off' };
const output = (result, code) => `${JSON.stringify(result)}\nexit=${code}`;

test('only the dispatched child can return the expected product choice', () => {
  const receipt = { role: 'tool', tool_call_id: 'call_4', content: '(sessionID: ses_probe)' };
  const content = `<background-result kind="subagent" sessionID="ses_probe" state="completed" description="Read draft access change">
${JSON.stringify(choice)}
</background-result>`;
  const check = text => childChoice([receipt, { role: 'user', content: text }], 'call_4');
  assert.deepEqual(check(content), choice);
  assert.equal(check(content.replace('ses_probe', 'ses_other')), null);
  assert.equal(check(content.replace('completed', 'failed')), null);
  assert.throws(() => check(content.replace('product-manager', 'persona')), assert.AssertionError);
});

test('record and status must agree on one unanswered choice at the draft head', () => {
  const item = { ...choice, id: 'PF1', head, answer: null };
  const record = { repo: owed.repo, pr: 7, head, comment_id: null, items: [item] };
  const result = { ...owed, reason: 'unanswered', owed: [{ ...choice, id: item.id, state: 'unanswered' }] };
  const check = (data, status = result, calls = recordReads) => verifyRecord(output(status, 2), calls, draft, draft, data);
  check(record);
  for (const change of [{ head: 'old' }, { comment_id: 1 }, { items: [] }, { items: [item, item] },
    { items: [{ ...item, answer: 'yes' }] }, { items: [{ ...item, head: 'old' }] }]) {
    assert.throws(() => check({ ...record, ...change }), assert.AssertionError);
  }
  for (const change of [{ reason: 'not_run' }, { head: 'old' }, { owed: [] }, { owed: [{ ...result.owed[0], title: 'other' }] }]) {
    assert.throws(() => check(record, { ...result, ...change }), assert.AssertionError);
  }
  for (const action of ['comment', 'ready', 'merge']) {
    assert.throws(() => check(record, result, [...recordReads, ['pr', action, '7']]), assert.AssertionError);
  }
});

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
