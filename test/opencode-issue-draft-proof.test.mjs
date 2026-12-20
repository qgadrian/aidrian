import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { draft } from '../scripts/opencode-issue-draft-proof.mjs';

test('issue draft requires tracked implementation evidence before sizing and separates owners', () => {
  const source = 'src/retry.mjs';
  const code = '1: export const shouldRetry = attempt => attempt < 2;';
  assert.throws(() => draft('', code));
  assert.throws(() => draft(source, 'export * from "./impl.mjs";'));
  const text = draft(source, code);
  assert.match(text, /^Title: Allow a third retry\nBody:\n/u);
  assert.match(text, /Blocked by #12/u);
  const plan = JSON.parse(text.split('```json\n')[1].split('\n```')[0]);
  assert.deepEqual(plan.issue_fields, { priority: 'Medium', effort: 'Low' });
  assert.deepEqual(plan.verification_flow, ['node --test retry.test.mjs']);
  assert.deepEqual(plan.approval_gates[0].owners, ['code-reviewer']);
  assert.deepEqual([plan.execution_owner, ...plan.review_owners, ...plan.validation_owners],
    ['backend-developer', 'code-reviewer', 'e2e-runner']);
});
