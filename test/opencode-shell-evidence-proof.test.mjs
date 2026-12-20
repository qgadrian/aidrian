import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { command, payload, verifyChildStop, verifyEvidence, wakeTurn } from '../scripts/opencode-shell-evidence-proof.mjs';

const root = 'ses_root';
const child = 'ses_child';
const turn = 'msg_start';
const shellID = 'sh_job';

test('one shell wake must agree with the completed launch and original user turn', () => {
  const done = { shellID, turn, callID: 'call', messageID: 'msg_launch', exitCode: 0 };
  const metadata = { source: 'shell', shellID, jobID: shellID, state: 'completed', exit: 0 };
  const wake = { id: 'msg_wake', type: 'synthetic', metadata };
  const history = [{ type: 'user', id: turn }, { type: 'assistant', id: done.messageID,
    content: [{ type: 'tool', id: done.callID, name: 'shell' }] },
  { type: 'idle', id: 'msg_idle' }, wake, { type: 'assistant', id: 'msg_final' }];
  assert.equal(wakeTurn(history, done), turn);
  for (const change of [{ source: 'other' }, { jobID: 'sh_other' }, { shellID: 'sh_other' },
    { state: 'running' }, { exit: 1 }]) {
    assert.equal(wakeTurn(history.with(3, { ...wake, metadata: { ...metadata, ...change } }), done), null);
  }
  for (const change of [{ callID: 'other' }, { turn: 'msg_next' }, { messageID: 'msg_other' }, { exitCode: 1 }]) {
    assert.equal(wakeTurn(history, { ...done, ...change }), null);
  }
  for (const type of ['user', 'compaction', 'synthetic', 'idle']) {
    assert.equal(wakeTurn(history.toSpliced(2, 0, { type, id: 'msg_extra' }), done), null);
  }
  assert.equal(wakeTurn(history.with(3, { ...wake, id: turn }), done), null);
});

test('child Stop distinguishes delivery timing from a missing turn and requires one revision', () => {
  const wake = ['user', 'assistant', 'assistant', 'idle', 'synthetic', 'assistant'];
  const stop = { type: 'stop', child, root, active: false };
  for (const [mode, status] of [['success', 'passed'], ['nonzero', 'unjudged'], ['late', null], ['timeout', null]]) {
    const observations = [
      { type: 'launch', root, child, turn },
      { ...stop, report: 'running', turn },
      { type: 'stop', history: wake },
      { type: 'stop', delivered: Boolean(status), available: status ? [[child, turn, status]] : [] },
      { ...stop, report: 'claim', turn: null },
      { type: 'stop', history: [...wake, 'synthetic', 'assistant'] },
      { ...stop, report: 'revision', turn: null, active: true },
      { correction: child }, { final: root, revised: true },
    ];
    verifyChildStop(observations, mode);
    for (const [index, changes] of [
      [1, { turn: null }], [2, { history: ['user', 'assistant'] }], [3, { delivered: !status }],
      [3, { available: [[child, 'msg_other', 'passed']] }], [4, { turn }], [4, { active: true }],
      [6, { active: false }], [7, { correction: root }], [8, { revised: false }],
    ]) {
      const altered = observations.with(index, { ...observations[index], ...changes });
      assert.throws(() => verifyChildStop(altered, mode), assert.AssertionError);
    }
    assert.throws(() => verifyChildStop([...observations, { correction: child }], mode), assert.AssertionError);
  }
});

function trial(mode) {
  const exit = mode === 'success' ? 0 : 1;
  const events = [
    { role: 'ROOT', sessionID: root }, { role: 'CHILD', sessionID: child },
    { type: 'original', child, turn },
    { type: 'launch', root, child, turn, inProject: true },
    { type: 'shell.created', sessionID: child, shellID },
    { sessionID: child, tool: 'shell', status: 'completed', task: 'running', shellID, outputID: shellID, exit: null },
  ];
  const rows = [];
  if (mode === 'timeout') events.push({ type: 'shell.exited', shellID, status: 'timeout', exit: 1 });
  else {
    events.push({ type: 'delivery', shellID, exit }, { type: 'shell.exited', shellID, status: 'exited', exit });
    rows.push({ name: `sessions/${root}/checks.jsonl`, agentId: child, turnId: turn, command,
      status: exit === 0 ? 'passed' : 'unjudged', pass: null, fail: null });
  }
  events.push({ sessionID: root, background: [] });
  return { events, rows };
}

test('only the isolated test command can reach the real post hook, without output or forge actions', () => {
  const done = { root, agent: child, turn, cwd: '/fixture', command, exitCode: 0, output: 'private' };
  const input = payload(done, done.cwd);
  assert.deepEqual(input.tool_input, { command: 'node --test fixture.test.mjs' });
  assert.deepEqual(input.tool_response.output, { output: '', exitCode: 0 });
  for (const change of [{ command: `${command} && git push` }, { cwd: '/elsewhere' }, { exitCode: null }]) {
    assert.throws(() => payload({ ...done, ...change }, done.cwd), assert.AssertionError);
  }
});

test('evidence requires an acknowledged exit, original attribution and exactly one uncounted row', () => {
  for (const mode of ['success', 'nonzero', 'timeout']) {
    const { events, rows } = trial(mode);
    verifyEvidence(events, mode, rows);
    assert.throws(() => verifyEvidence(events.slice(0, -1), mode, rows));
    assert.throws(() => verifyEvidence(events, mode, [...rows, ...trial('success').rows]));
    events[3].turn = 'msg_resume';
    assert.throws(() => verifyEvidence(events, mode, rows));
  }
  for (const change of [
    { agentId: root }, { turnId: 'msg_next' }, { pass: 1 }, { name: 'sessions/ses_other/checks.jsonl' },
    { status: 'passed' }, { command: 'other' },
  ]) {
    const { events, rows } = trial('nonzero');
    assert.throws(() => verifyEvidence(events, 'nonzero', [{ ...rows[0], ...change }]));
  }
  const { events, rows } = trial('success');
  events.at(-2).exit = '0';
  assert.throws(() => verifyEvidence(events, 'success', rows));
});
