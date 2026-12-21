import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { verifyBusy } from '../scripts/opencode-busy-resume-proof.mjs';

test('busy resume needs acknowledgement before release and execution before delivery', () => {
  const child = 'ses_child', root = 'ses_root';
  const turns = ['initial', 'first', 'second'];
  const identity = { session_id: root, agent_id: child, agent_type: 'general' };
  const rows = turns.map(id => ({
    ...identity, event: 'dispatch', resumed: id !== 'initial',
    prompt_sha256: reportHash(`Check ${id}.\nHandoff file: /records/${id}-general.json`),
  }));
  for (const sent_back of [true, false, true, false]) {
    rows.push({ ...identity, event: 'stop', sent_back, sent_back_for: sent_back ? ['handoff'] : [],
      delivered: 'missing', handoffs_written: 0 });
  }
  const events = ['initial', 'correct-initial', 'received-initial', 'hold', 'send-second',
    'ack-second', 'release', 'second', 'correct-second', 'received-second'];
  const user = content => ({ role: 'user', content });
  const result = turn => `<background-result kind="subagent" sessionID="ses_child" state="completed" description="Check marker">
answer-${turn}
</background-result>`;
  const history = [user('Run the probe'), user(result('initial')), user(result('second'))];
  const data = { root, child, folder: '/records', events, tools: turns.map(id => [id, child]), rows, files: Array(12).fill([]), history };
  verifyBusy(data);
  assert.throws(() => verifyBusy({ ...data, history: history.toSpliced(2, 0, user(result('first'))) }));
  const extra = { role: 'tool', content: result('first') };
  assert.throws(() => verifyBusy({ ...data, history: history.toSpliced(2, 0, extra) }));
  assert.throws(() => verifyBusy({ ...data, history: history.with(1, user(result('initial') + result('first'))) }));
  assert.throws(() => verifyBusy({ ...data, history: history.slice(-1) }));
  for (const invalid of [events.with(5, 'deadline'), events.toSpliced(7, 1), events.toSpliced(5, 2, 'release', 'ack-second')]) {
    assert.throws(() => verifyBusy({ ...data, events: invalid }));
  }
  assert.throws(() => verifyBusy({ ...data, tools: data.tools.with(2, ['second', 'ses_other']) }));
  assert.throws(() => verifyBusy({ ...data, files: data.files.with(4, ['initial-general.json']) }));
});
