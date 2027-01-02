import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repo } from './review-run-fixture.mjs';
import { recordsFolder, stateDir } from '../plugins/aidrian/lib/project.mjs';
import { recordPass } from '../plugins/aidrian/lib/review/run.mjs';
import { blocking, config, passFor, completed, received, verifyStale } from '../scripts/opencode-review-receipt-proof.mjs';

test('only the planned reviewer and original head can close the local pass', async t => {
  const r = repo(t, { baseConfig: config, change: write => write('src/app.js', 'export const app = 2;\n') });
  const { out } = await r.cli();
  const head = r.git('rev-parse', 'HEAD');
  const pass = passFor(out, head);
  assert.throws(() => passFor({ ...out, dispatch: [{ ...pass, agent: 'general' }] }, head));
  assert.throws(() => passFor(out, out.base));
  assert.throws(() => received(out, head));
  assert.throws(() => received({ ...out, status: 'received' }, out.base));
});

test('a different child or an early answer cannot supply findings', () => {
  const receipt = { role: 'tool', tool_call_id: 'call_3', content: '(sessionID: ses_one)' };
  const result = { role: 'user', content: '<background-result kind="subagent" sessionID="ses_one" state="completed" description="Review local change">\n{"findings":[]}\n</background-result>' };
  assert.equal(completed([receipt, result], 'call_3'), true);
  const finding = { ...result, content: result.content.replace('{"findings":[]}', blocking) };
  assert.equal(completed([receipt, finding], 'call_3', blocking), true);
  assert.equal(completed([receipt, result], 'call_3', blocking), false);
  assert.equal(completed([receipt, finding], 'call_3'), false);
  assert.equal(completed([result, receipt], 'call_3'), false);
  assert.equal(completed([receipt, { ...result, content: result.content.replace('ses_one', 'ses_two') }], 'call_3'), false);
  assert.equal(completed([receipt], 'call_3'), false);
  assert.equal(completed([receipt, { ...result, role: 'assistant' }], 'call_3'), false);
  for (const content of [result.content.replace('completed', 'pending'), result.content.replace('Review local change', 'Other'),
    `${result.content}\n`]) {
    assert.equal(completed([receipt, { ...result, content }], 'call_3'), false);
  }
});

test('review requires a valid child on the exact tool call even before a verdict', () => {
  const receipt = { role: 'tool', tool_call_id: 'call_3', content: '(sessionID: ses_one)' };
  for (const messages of [[], [{ ...receipt, role: 'user' }], [{ ...receipt, tool_call_id: 'call_30' }],
    [{ ...receipt, content: '' }], [{ ...receipt, content: '(sessionID: ses_bad-id)' }], [{ ...receipt, content: null }]]) {
    assert.throws(() => completed(messages, 'call_3'), assert.AssertionError);
  }
});

test('an approval stays on the commit it described when the branch moves', async t => {
  // process-proof: only real commits move the branch past the approved one, which is what the round turns on.
  const r = repo(t, { baseConfig: config, change: write => write('src/app.js', 'export const app = 2;\n') });
  const { out } = await r.cli();
  const approved = out.head;
  const pass = passFor(out, approved);
  recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: approved, reviewer: pass.agent, findings: 0, fixed: 0 });
  received((await r.cli()).out, approved);
  r.write('src/app.js', 'export const app = 3;\n');
  const moved = r.commit('after-approval');
  const outcome = (await r.cli()).out;
  const file = path.join(recordsFolder(stateDir(r.project)), 'pr-7-review-o--r.json');
  const record = JSON.parse(readFileSync(file, 'utf8'));
  assert.match(verifyStale({ outcome, approved, moved, record }), /opened round 2/u);
  // The approval of the earlier head is no receipt for this one, whichever way it is read.
  assert.throws(() => received(outcome, moved), assert.AssertionError);
  for (const change of [{ approved: moved, moved: approved }, { approved, moved: approved },
    { record: { ...record, passes: { 'agent:code-reviewer': { ...record.passes['agent:code-reviewer'], head: moved } } } },
    { record: { ...record, rounds: record.rounds.slice(0, 1) } },
    { record: { ...record, outcome: { ...record.outcome, head: approved } } },
    { outcome: { ...outcome, round: 1 } }, { outcome: { ...outcome, status: 'received' } },
    { outcome: { ...outcome, head: approved } },
    { outcome: { ...outcome, dispatch: [{ ...outcome.dispatch[0], priorFindings: [{ id: 'old' }] }] } },
    { outcome: { ...outcome, dispatch: [{ ...outcome.dispatch[0], record: outcome.dispatch[0].record.replace(moved, approved) }] } },
    { outcome: { ...outcome, dispatch: [{ ...outcome.dispatch[0], brief: `${outcome.dispatch[0].brief} Reuse the review of ${approved}.` }] } }]) {
    assert.throws(() => verifyStale({ outcome, approved, moved, record, ...change }), assert.AssertionError);
  }
});
