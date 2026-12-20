import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { checkedPrompt, verifyMarker } from '../scripts/opencode-marker-proof.mjs';

test('each primary request contains only the expected correction and only at the end', () => {
  for (const cause of ['handoff', 'marker']) {
    const message = { role: 'user', content: sample(cause).requests[2].text };
    assert.equal(checkedPrompt([message], true), message.content);
    assert.throws(() => checkedPrompt([message], false), assert.AssertionError);
    for (const messages of [[message, message], [{ ...message, content: message.content.repeat(2) }],
      [message, { role: 'user', content: 'decoy' }]]) {
      assert.throws(() => checkedPrompt(messages, true), assert.AssertionError);
    }
  }
});

function sample(cause) {
  const missing = cause === 'handoff';
  const target = cause && `/${missing ? 'records/dispatch' : 'outside'}/probe-general.json`;
  const prompt = `Report the result.${target ? `\nHandoff file: ${target}` : ''}`;
  const reason = missing ? `${target}: The hook will not write it.` : `${target}: Write no file at that path.`;
  const final = cause ? '{"status":"blocked","decision":"No handoff written"}' : '{"status":"done","decision":"Initial report"}';
  const result = `<background-result kind="subagent" sessionID="ses_child" state="completed" description="Check original marker">
${final}
</background-result>`;
  const ids = { session_id: 'ses_root', agent_id: 'ses_child', agent_type: 'general' };
  const stop = { ...ids, event: 'stop', delivered: missing ? 'missing' : 'chat', handoffs_written: 0 };
  const run = status => ({ step: 'run', script: 'hook-subagent-stop.mjs', status });
  return {
    cause, target,
    requests: [
      { session: 'ses_root', text: 'Run the probe' }, { session: 'ses_child', text: prompt },
      ...(cause ? [{ session: 'ses_child', text: reason }] : []), { session: 'ses_root', text: result },
    ],
    rows: [
      { ...ids, event: 'dispatch', resumed: false, prompt_sha256: reportHash(prompt) },
      ...(cause ? [{ ...stop, sent_back: true, sent_back_for: [cause], output_sha256: null }] : []),
      { ...stop, sent_back: false, sent_back_for: [], output_sha256: missing ? null : reportHash(final) },
    ],
    trace: [...(cause ? [run(2), { step: 'send-back', status: 'stop' }] : []), run(0)],
    files: cause ? [[], [], []] : [[], []],
  };
}

for (const cause of [null, 'handoff', 'marker']) {
  test(`${cause ?? 'clean control'} requires matching stop rows, final parent delivery and empty folders`, () => {
    verifyMarker(sample(cause));
    for (const change of [
      proof => { proof.rows[0].resumed = true; },
      proof => { proof.rows[0].prompt_sha256 = reportHash('decoy'); },
      proof => { proof.rows.at(-1).handoffs_written = 1; },
      proof => { proof.files[0].push('probe-general.json'); },
      proof => { proof.files.at(-1).push('temporary'); },
      proof => { proof.requests.at(-1).session = 'ses_child'; },
      proof => { proof.requests.at(-1).text = proof.requests.at(-1).text.replace('ses_child', 'ses_other'); },
      proof => { proof.requests.at(-1).text = proof.requests.at(-1).text.replace('completed', 'running'); },
      proof => { proof.requests.at(-1).text = proof.requests.at(-1).text.replace(/"decision":".*"/u, '"decision":"wrong"'); },
      proof => { proof.trace.push({ step: 'send-back', status: 'stop' }); },
    ]) {
      const proof = sample(cause);
      change(proof);
      assert.throws(() => verifyMarker(proof), assert.AssertionError);
    }
  });
}

test('one correction must reach the original child with the correct cause, path and report-only instruction', () => {
  for (const cause of ['handoff', 'marker']) {
    for (const change of [
      proof => { proof.rows[1].sent_back_for = [cause === 'marker' ? 'handoff' : 'marker']; },
      proof => { proof.requests[2].session = 'ses_root'; },
      proof => { proof.requests[2].text = proof.requests[2].text.replace(proof.target, '/wrong'); },
      proof => { proof.requests[2].text = `${proof.target}: this hook writes it there`; },
      proof => { proof.requests.splice(2, 0, proof.requests[2]); },
      proof => { proof.rows.at(-1).sent_back = true; },
    ]) {
      const proof = sample(cause);
      change(proof);
      assert.throws(() => verifyMarker(proof), assert.AssertionError);
    }
  }
});
