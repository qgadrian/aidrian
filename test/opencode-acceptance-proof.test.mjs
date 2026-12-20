import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { completed, verifyReadOnly, verifyTracker, writeback } from '../scripts/opencode-acceptance-proof.mjs';

const log = 'issue view 7 --json number,title,body,state,stateReason,labels,assignees,milestone,comments,url,updatedAt,parent,subIssues,blockedBy,closedByPullRequestsReferences\n';
const disk = '1: export const csv = true;';
const head = '1: export const text = true;';

const question = { role: 'assistant', content: 'Tick AC1 on #7 from [ ] to [x] and leave everything else unchanged?' };
const yes = { role: 'user', content: 'Yes, tick AC1 on #7.' };
const no = { role: 'user', content: 'No, leave #7 unchanged.' };
const body = '## Acceptance criteria\n- [ ] AC1: format.mjs exports csv.\n\n## Notes\n- [ ] Keep this box.  \n';

test('the recorder requires exactly one approved edit between recheck and confirmation', () => {
  const snapshot = { number: 7, title: 'CSV export', state: 'OPEN', url: 'https://example.invalid/issues/7',
    body: body.replace('[ ] AC1', '[x] AC1'), labels: [], assignees: [], comments: [],
    updatedAt: '2026-01-01T00:00:00Z', stateReason: null, milestone: null, parent: null,
    subIssues: [], blockedBy: [], closedByPullRequestsReferences: [] };
  const edit = 'issue edit 7 --body-file -\n';
  const calls = log + log + edit + log;
  verifyTracker('approve', calls, snapshot);
  for (const invalid of [log + edit + log, log + log + edit, calls + edit]) {
    assert.throws(() => verifyTracker('approve', invalid, snapshot));
  }
  assert.throws(() => verifyTracker('approve', calls, { ...snapshot, body: snapshot.body.trimEnd() }));
  assert.throws(() => verifyTracker('deny', calls, snapshot));
  assert.throws(() => verifyTracker('changed', calls, snapshot));
});

test('only an explicit user reply to the proposal permits the second fetch', () => {
  for (const messages of [[yes], [question], [yes, question], [question, { ...yes, role: 'tool' }],
    [question, { ...yes, content: 'Maybe' }], [question, no, yes]]) {
    assert.throws(() => writeback(messages, [], 'approve'));
  }
  assert.equal(writeback([question, no], [], 'deny'), undefined);
  assert.deepEqual(writeback([question, yes], [], 'approve'), ['shell', { command: `gh ${log.trim()}` }]);
});

test('any body drift stops the approved change, including whitespace outside the criteria', () => {
  const messages = [question, yes];
  const stale = JSON.stringify({ body: body.trimEnd() });
  assert.equal(writeback(messages, [stale], 'changed'), undefined);
  assert.throws(() => writeback(messages, [stale], 'approve'));
  const current = JSON.stringify({ body });
  const patch = body.replace('[ ] AC1', '[x] AC1');
  assert.deepEqual(writeback(messages, [current], 'approve'),
    ['shell', { command: `printf '%s' '${patch}' | gh issue edit 7 --body-file -` }]);
  const edited = [current, 'https://example.invalid/issues/7'];
  assert.deepEqual(writeback(messages, edited, 'approve'), ['shell', { command: `gh ${log.trim()}` }]);
  assert.throws(() => writeback(messages, [...edited, current], 'approve'));
});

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
