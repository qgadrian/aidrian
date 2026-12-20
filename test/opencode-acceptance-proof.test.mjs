import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { completed, verifyReadOnly } from '../scripts/opencode-acceptance-proof.mjs';

const log = 'issue view 7 --json number,title,body,state,stateReason,labels,assignees,milestone,comments,url,updatedAt,parent,subIssues,blockedBy,closedByPullRequestsReferences\n';
const disk = '1: export const csv = true;';
const head = '1: export const text = true;';

test('only one issue read and matching worktree evidence from both sessions pass', () => {
  verifyReadOnly(log, disk, disk);
  for (const calls of ['', log.repeat(2), `${log}issue edit 7\n`]) {
    assert.throws(() => verifyReadOnly(calls, disk, disk));
  }
  assert.throws(() => verifyReadOnly(log, head, disk));
  assert.throws(() => verifyReadOnly(log, disk, head));
});

test('only the dispatched explorer can return the anchored verdict after its receipt', () => {
  const receipt = { role: 'tool', tool_call_id: 'call_8', content: 'Working in the background (sessionID: ses_ABC).' };
  const handoff = { status: 'done', role: 'aidrian-explorer', decision: 'format.mjs exports csv.',
    evidence: ['format.mjs:1'], loaded_docs: ['knowledge'], deferred_refs: [], blockers: [], risks: [],
    next_owner: null, artifacts: [], criteria: [{ ac_id: 'AC1', verdict: 'met', evidence_anchor: 'format.mjs:1',
      notes: 'export const csv = true;' }] };
  const result = { role: 'user', content: `<background-result kind="subagent" sessionID="ses_ABC" state="completed" description="Verify CSV export">
${JSON.stringify(handoff)}
</background-result>` };
  assert.equal(completed([receipt, result], 'call_8'), true);
  assert.equal(completed([result, receipt], 'call_8'), false);
  assert.throws(() => completed([receipt, result], 'call_9'));
  for (const word of ['ses_ABC', 'completed', 'format.mjs:1', 'met']) {
    assert.equal(completed([receipt, { ...result, content: result.content.replaceAll(word, 'other') }], 'call_8'), false);
  }
});
