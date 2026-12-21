import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { checkedPrompt, verifyEvidence } from '../scripts/opencode-child-evidence-proof.mjs';
import { verifyPackageChild } from '../scripts/opencode-package-child-proof.mjs';

test('only one correction in the final user message is accepted', () => {
  const correction = { role: 'user', content: 'Correct the report' };
  assert.equal(checkedPrompt([correction], false), correction.content);
  for (const messages of [[correction, correction], [{ ...correction, content: correction.content.repeat(2) }],
    [correction, { role: 'user', content: 'RESUME_CHILD' }], [correction, { role: 'tool' }]]) {
    assert.throws(() => checkedPrompt(messages, false), assert.AssertionError);
  }
  assert.throws(() => checkedPrompt([correction], true), assert.AssertionError);
});

function fixture(rerun) {
  const root = 'ses_root';
  const child = 'ses_child';
  const command = 'node --test tiny.test.mjs';
  const claim = `\`${command}\` passed.`;
  const final = rerun ? claim : 'No test run on resume.';
  const idle = turn => ({ sessionID: child, parentID: root, turn });
  const events = [idle('msg_start'), idle('msg_resume')];
  const checks = events.slice(0, rerun ? 2 : 1).map(({ turn }) =>
    ({ agentId: child, turnId: turn, command, status: 'passed', pass: 1, fail: 0 }));
  const identity = { session_id: root, agent_id: child, agent_type: 'general' };
  const dispatch = (prompt, resumed) => ({ ...identity, event: 'dispatch', resumed, prompt_sha256: reportHash(prompt) });
  const accepted = text => ({ ...identity, event: 'stop', sent_back: false, sent_back_for: [], output_sha256: reportHash(text) });
  const rows = [dispatch('START_CHILD', false), accepted(claim), dispatch('RESUME_CHILD', true)];
  const run = status => ({ step: 'run', script: 'hook-subagent-stop.mjs', status });
  const trace = [run(0)];
  const result = text => [root, `<background-result kind="subagent" sessionID="${child}" state="completed" description="Check turn evidence">
${text}
</background-result>`];
  const requests = [[root, 'Run the probe'], [child, 'START_CHILD'], result(claim), [child, 'RESUME_CHILD']];
  if (!rerun) {
    events.push(idle('msg_resume'));
    rows.push({ ...identity, event: 'stop', sent_back: true, sent_back_for: ['evidence'], output_sha256: null });
    trace.push(run(2), { step: 'send-back', status: 'stop' });
    requests.push([child, `Correct the report: ${command}`]);
  }
  rows.push(accepted(final));
  trace.push(run(0));
  requests.push(result(final));
  return { events, checks, rows, requests, trace, verify: () => verifyEvidence(rerun, events, checks, rows, trace, requests) };
}

for (const rerun of [false, true]) {
  test(`Git package requires root Stop and resumed child evidence (rerun: ${rerun})`, () => {
    const proof = { ...fixture(rerun), guarded: true, rerun };
    proof.events.push({ sessionID: 'ses_root' });
    const verify = () => verifyPackageChild(proof);
    assert.throws(verify, assert.AssertionError);
    proof.trace.push({ script: 'hook-stop.mjs', step: 'run', status: 0 });
    verify();
    if (rerun) proof.checks.pop();
    else proof.requests.splice(-2, 1);
    assert.throws(verify, assert.AssertionError);
  });
}

test('a resumed pass needs a separate successful check owned by the resumed child turn', () => {
  const { checks, verify } = fixture(true);
  verify();
  checks[1].turnId = checks[0].turnId;
  assert.throws(verify, assert.AssertionError);
  delete checks[1].turnId;
  assert.throws(verify, assert.AssertionError);
});

test('the evidence correction reaches the child once before the revised result reaches the parent', () => {
  const { requests, rows, trace, verify } = fixture(false);
  verify();
  requests.push(requests[2]);
  assert.throws(verify, assert.AssertionError);
  requests.pop();
  trace.push(trace[2]);
  assert.throws(verify, assert.AssertionError);
  trace.pop();
  rows[3].sent_back_for = ['missing_file'];
  assert.throws(verify, assert.AssertionError);
});
