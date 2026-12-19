import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyChecks } from '../scripts/opencode-check-proof.mjs';

test('live shell evidence requires both root records and distinguishes a later failure', () => {
  const rows = ['passed', 'unjudged'].map(status => ({
    command: 'node --test pass.test.mjs', pass: 1, fail: 0, agentId: null, status,
  }));
  verifyChecks(rows);
  const child = rows.map(row => ({ ...row, agentId: 'ses_child' }));
  verifyChecks(child, 'ses_child');
  assert.throws(() => verifyChecks(child, 'ses_parent'), assert.AssertionError);
  assert.throws(() => verifyChecks(child.with(1, rows[1]), 'ses_child'), assert.AssertionError);
  for (const change of [{ status: 'passed' }, { agentId: 'child' }, { pass: null }, { command: 'node --test' }]) {
    assert.throws(() => verifyChecks(rows.with(1, { ...rows[1], ...change })), assert.AssertionError);
  }
  assert.throws(() => verifyChecks(rows.slice(1)), assert.AssertionError);
});
