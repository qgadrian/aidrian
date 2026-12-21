import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { approvalReply, checkApproval, completedDispatch, completedReview as checkReview, verifyReport } from '../scripts/opencode-plan-review-proof.mjs';

const completedReview = messages => checkReview(messages, 'call_5');

const finding = 'Important: line 1 omits the CSV quoting rule.';
const receipt = { role: 'tool', tool_call_id: 'call_5',
  content: 'The subagent is working in the background (sessionID: ses_ABC123).\nWait for the result.' };
const result = { role: 'user', content: `<background-result kind="subagent" sessionID="ses_ABC123" state="completed" description="Review CSV export plan">
${finding}
</background-result>` };

test('a delayed dispatch needs one valid receipt followed by the matching completion', () => {
  const check = messages => completedDispatch(messages, 'call_5', finding, 'Review CSV export plan');
  assert.equal(check([]), false);
  assert.equal(check([{ ...receipt, tool_call_id: 'call_4' }, result]), false);
  assert.equal(check([result, receipt]), false);
  assert.equal(check([receipt]), false);
  assert.equal(check([receipt, result]), true);
  assert.throws(() => check([{ ...receipt, content: 'Failed' }, result]), /Missing dispatched session/u);
  assert.throws(() => check([receipt, receipt, result]), /Duplicate tool receipt/u);
});

test('an interrupted or ambiguous dispatch cannot authenticate a matching completion', () => {
  const check = content => completedDispatch([{ ...receipt, content }, result], 'call_5', finding, 'Review CSV export plan');
  assert.throws(() => check('Interrupted (sessionID: ses_ABC123).'), /Missing dispatched session/u);
  assert.throws(() => check(`Failed: ${receipt.content}`), /Missing dispatched session/u);
  assert.throws(() => check(`${receipt.content}\n(sessionID: ses_other)`), /Extra session ID/u);
});

test('only the dispatched session can complete the review after its receipt', () => {
  assert.equal(completedReview([receipt, result]), true);
  assert.equal(completedReview([result, receipt]), false);
  assert.equal(completedReview([receipt, { ...result, content: result.content.replace('ses_ABC123', 'ses_other') }]), false);
  assert.throws(() => completedReview([{ ...receipt, tool_call_id: 'call_4' }, result]), /Missing dispatch receipt/u);
  assert.throws(() => completedReview([{ ...receipt, content: 'Failed' }, result]), /Missing dispatched session/u);
});

test('running notices and child replies cannot complete the review', () => {
  assert.equal(completedReview([receipt, { ...result, content: result.content.replace('completed', 'running') }]), false);
  assert.equal(completedReview([receipt, { ...result, role: 'assistant' }]), false);
  assert.equal(completedReview([receipt, { role: 'assistant', content: finding }]), false);
});

test('stdout must include the distinct parent report', () => {
  verifyReport(`${finding}\nFindings only: ${finding}\n`);
  assert.throws(() => verifyReport(`${finding}\n`), /Missing parent/u);
  assert.throws(() => verifyReport(`Findings only:\n${finding}`), /Missing parent/u);
});

test('only an explicit reply after the hashed proposal approves the unchanged plan', () => {
  const hash = { role: 'tool', content: 'abc\n' };
  const proposal = { role: 'assistant', content: 'proposed diff' };
  const apply = { role: 'user', content: 'apply' };
  const check = (messages, current = 'abc') => checkApproval(messages, proposal.content, 'abc', current);
  check([hash, proposal, apply]);
  for (const history of [[proposal, apply], [hash, apply], [hash, apply, proposal], [hash, proposal],
    [hash, proposal, { ...apply, role: 'assistant' }], [hash, proposal, { ...apply, content: 'skip' }]]) {
    assert.throws(() => check(history));
  }
  assert.throws(() => check([hash, proposal, apply], 'def'), /Plan changed/u);
});

test('a decline must be the sole user reply to the proposal', () => {
  const history = [{ role: 'tool', content: 'abc' }, { role: 'assistant', content: 'diff' }];
  const reply = (...answers) => approvalReply([...history, ...answers.map(content => ({ role: 'user', content }))],
    'diff', 'abc');
  assert.equal(reply('skip'), 'skip');
  assert.throws(() => reply('skip', 'apply'));
  assert.throws(() => reply('apply', 'skip'));
  assert.throws(() => reply('maybe'));
});

test('a critique cannot stand in for the revision receipt', () => {
  const check = messages => checkReview(messages, 'call_5', 'Saved.', 'Revise CSV export plan');
  assert.equal(check([receipt, result]), false);
  const saved = { ...result, content: result.content.replace('Review CSV', 'Revise CSV').replace(finding, 'Saved.') };
  assert.equal(check([receipt, saved]), true);
});
