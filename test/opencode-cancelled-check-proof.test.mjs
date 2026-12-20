import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { target, verify } from '../scripts/opencode-cancelled-check-proof.mjs';
import { command } from '../scripts/opencode-shell-evidence-proof.mjs';

const root = 'ses_root';
const child = 'ses_child';
const shellID = 'sh_fixture';
const cwd = '/fixture';
const scope = { root, child, shellID, cwd };
const launch = { root, agent: child, shellID, cwd, command, callID: 'fixture_shell' };
const job = { kind: 'shell', id: shellID, sessionID: child, shellID, command, status: 'running' };
const receipt = 'fixture started\n';

test('only the single exact running fixture job can be targeted', () => {
  assert.deepEqual(target(scope, launch, [job], receipt), job);
  for (const change of [{ id: 'sh_other' }, { kind: 'subagent' }, { sessionID: root },
    { command: 'other' }, { shellID: 'sh_other' }, { status: 'completed' }]) {
    assert.throws(() => target(scope, launch, [{ ...job, ...change }], receipt));
  }
  for (const key of Object.keys(launch)) {
    assert.throws(() => target(scope, { ...launch, [key]: 'other' }, [job], receipt));
  }
  for (const jobs of [[], [job, job]]) assert.throws(() => target(scope, launch, jobs, receipt));
  assert.throws(() => target(scope, launch, [job], ''));
});

test('ack, cancelled job and killed shell are independent requirements, not inferred from zero rows', () => {
  const killed = { id: shellID, status: 'killed' };
  const normal = { id: shellID, status: 'exited', exit: 0 };
  const cancelled = { ...job, status: 'cancelled' };
  const completed = { ...job, status: 'completed' };
  const events = [{ type: 'launch', root, child, turn: 'msg_turn', inProject: true }];
  const trial = { job, ack: true, updates: [job, cancelled], exits: [killed], events };
  verify(trial, true, []);
  verify({ ...trial, exits: [{ ...killed, exit: 0 }] }, true, []);
  for (const change of [{ ack: false }, { updates: [job] }, { updates: [completed, cancelled] },
    { updates: [{ ...cancelled, sessionID: root }] }, { exits: [] }, { exits: [normal] },
    { exits: [normal, killed] }, { exits: [killed, normal] }, { exits: [{ ...killed, id: 'sh_other' }] },
    { events: [...events, { type: 'subscription.error' }] }]) {
    assert.throws(() => verify({ ...trial, ...change }, true, []));
  }
  const rows = [{ name: `sessions/${root}/checks.jsonl`, agentId: child, turnId: 'msg_turn', command, status: 'passed' }];
  assert.throws(() => verify(trial, true, rows));
  const control = { job, ack: false, updates: [completed], exits: [normal],
    events: [...events, { type: 'delivery', shellID, exit: 0 }] };
  verify(control, false, rows);
  assert.throws(() => verify(control, false, []));
});
