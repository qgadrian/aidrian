import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { completedReview as checkReview, verifyReport } from '../scripts/opencode-plan-review-proof.mjs';

const completedReview = messages => checkReview(messages, 'call_5');

const finding = 'Important: line 1 omits the CSV quoting rule.';
const receipt = { role: 'tool', tool_call_id: 'call_5', content: 'Working in the background (sessionID: ses_ABC123).' };
const result = { role: 'user', content: `<background-result kind="subagent" sessionID="ses_ABC123" state="completed" description="Review CSV export plan">
${finding}
</background-result>` };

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
