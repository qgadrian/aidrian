import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { command, payload, verifyEvidence } from '../scripts/opencode-shell-evidence-proof.mjs';

const root = 'ses_root';
const child = 'ses_child';
const turn = 'msg_start';
const shellID = 'sh_job';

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
