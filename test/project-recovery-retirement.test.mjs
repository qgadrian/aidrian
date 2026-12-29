import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { appendToRun } from '../plugins/aidrian/lib/project-run.mjs';
import { attemptFolder } from '../plugins/aidrian/lib/project-start.mjs';
import { recoveryState, recoveryConsumption, recoveryRequest } from '../plugins/aidrian/lib/project-recovery-choice.mjs';
import { withGitFacts } from '../plugins/aidrian/lib/git.mjs';
import { chooseRecovery, runFixture, STARTED } from './project-start-fixture.mjs';

const branch = 'feat/eng-1-export';
for (const action of ['recover', 'start-over']) test(`an answered ${action} opportunity is retired permanently when its retry parks`, t => {
  const issues = [
    { key: 'ENG-1', branch, status: 'unstarted', priority: 1 },
    { key: 'ENG-4', branch: 'fix/eng-4-typo', status: 'unstarted', priority: 3 },
  ];
  // process-proof: real start, retained timeout and authenticated answer establish authority before the terminal ledger transition.
  const made = withGitFacts(() => runFixture(t, { issues, files: { 'docs/rules.md': 'base rules\n' } }));
  const fx = { ...made, cmd: (...args) => withGitFacts(() => made.cmd(...args)) };
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const old = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  fs.writeFileSync(path.join(old, 'work', 'unfinished.txt'), 'retained\n');
  fx.claude.states[STARTED[0].session] = 'done';
  const at = new Date().toISOString();
  appendToRun(fx.state, 'launch', () => ({ rows: [
    { event: 'ended', key: 'ENG-1', attempt: 1, reason: 'timeout', at },
    { event: 'issue', key: 'ENG-1', state: 'open', at },
  ] }));
  assert.equal(fx.cmd(['wait', 'launch', '--max-wait', '0']).exitCode, 0);
  const request = chooseRecovery(fx, { action });
  const answered = fx.run();
  // Isolate parkUnreconciled's authoritative row, without forging any request, answer or consuming start.
  appendToRun(fx.state, 'launch', () => ({ rows: [
    { event: 'issue', key: 'ENG-1', state: 'parked', decision: 'unreconciled', branch, head: null, pr: null, at: new Date().toISOString() },
  ] }));
  const terminal = fx.run();
  if (action === 'start-over') {
    const unavailable = { ...terminal, rows: terminal.rows.map(row => {
      if (row.event === 'recovery-request') return { ...row, version: 2, offer: 'unavailable', needsExclusionPolicy: false };
      if (row.event === 'recovery-choice') return { ...row, version: 2 };
      return row;
    }) };
    assert.equal(recoveryState(unavailable).request, null, 'unavailable start-over retirement never downgrades or revives authority');
    assert.ok(recoveryState(unavailable).retired.has(request.requestId));
  }
  assert.equal(terminal.states.get('ENG-1').state, 'parked');
  assert.equal(recoveryState(terminal).request, null, 'terminal opportunity no longer blocks unrelated work');
  assert.equal(terminal.rows.some(row => row.event === 'start' && row.recoveryRequestId === request.requestId), false);
  assert.ok(fs.existsSync(old), 'retained source remains intact');
  assert.equal(fx.cmd(['next', 'launch']).exitCode, 0);
  const next = fx.cmd(['start', 'launch', 'ENG-4']);
  assert.equal(next.exitCode, 0, next.err.join('\n'));
  const started = fx.rows().findLast(row => row.event === 'start' && row.key === 'ENG-4');
  assert.ok(started);
  assert.equal(started.recoveryRequestId, undefined);
  assert.equal(started.recoveryPolicy, undefined);
  appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'issue', key: 'ENG-1', state: 'open', at: new Date().toISOString() }] }));
  assert.equal(recoveryState(fx.run()).request, null, 'replay and reopen cannot revive consent');
  assert.ok(recoveryConsumption(fx.run(), 'ENG-1', branch, 2, request.requestId));
  assert.notEqual(fx.cmd(['resume', 'launch', '--recovery-request', request.requestId, '--recovery-action', action], { session: null }).exitCode, 0);
  const park = terminal.rows.findLast(row => row.event === 'issue' && row.state === 'parked');
  for (const change of [{ key: 'ENG-4' }, { branch: 'foreign' }, { decision: 'blocked' }, { at: 'invalid' }, { head: 5 }]) {
    const state = recoveryState({ ...answered, rows: [...answered.rows, { ...park, ...change }] });
    assert.equal(state.request?.requestId, request.requestId, JSON.stringify(change));
  }
  const unanswered = { ...answered, rows: answered.rows.filter(row => row.event !== 'recovery-choice') };
  assert.equal(recoveryState({ ...unanswered, rows: [...unanswered.rows, park] }).request?.requestId, request.requestId);
  const choice = answered.rows.findLast(row => row.event === 'recovery-choice');
  const earlier = answered.rows.filter(row => !['recovery-request', 'recovery-choice'].includes(row.event));
  assert.equal(recoveryState({ ...answered, rows: [...earlier, park, request, choice] }).request?.requestId, request.requestId, 'older park cannot retire later answer');
  for (const row of [
    { event: 'issue', key: 'ENG-1', state: 'open', at: park.at },
    { event: 'halt', reason: 'unrelated', at: park.at },
  ]) assert.equal(recoveryState({ ...answered, rows: [...answered.rows, row] }).request?.requestId, request.requestId);
  const fresh = recoveryRequest(request.binding, Date.now(), request.observedBranch, request.needsExclusionPolicy);
  const renewed = recoveryState({ ...terminal, rows: [...terminal.rows, fresh] });
  assert.equal(renewed.request.requestId, fresh.requestId);
  assert.equal(renewed.choice, null, 'fresh opportunity never inherits retired policy or attendance');
});
