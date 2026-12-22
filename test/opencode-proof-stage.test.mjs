import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { run } from '../scripts/opencode-identity-proof.mjs';
import { failedStage, runStage, stage } from '../scripts/opencode-proof-stage.mjs';
import { trackerFailure, verify } from '../scripts/opencode-tracker-read-proof.mjs';
import { historyFailure } from '../scripts/opencode-tui-history-proof.mjs';

const secret = 'prompt text /private/path ses_secret';
const caught = async work => {
  try {
    await work();
  } catch (error) {
    return error;
  }
  return assert.fail('Expected a failure');
};

test('a stage gives back its result and names a sync or async failure once, the innermost first', async () => {
  assert.equal(stage('sync', () => 1), 1);
  assert.equal(await stage('async', async () => 2), 2);
  const error = new Error(secret);
  for (const work of [() => { throw error; }, async () => { throw error; }]) {
    assert.equal(await caught(() => stage('outer', () => stage('inner', work))), error);
    assert.equal(failedStage(error), 'inner');
  }
  assert.equal(failedStage(Object.assign(new Error(secret), { stage: secret })), null);
  assert.equal(failedStage(undefined), null);
});

test('proof reports print the stage and never the message', async () => {
  const error = await caught(() => stage('the history text', () => { throw new Error(secret); }));
  assert.equal(historyFailure(error), 'OpenCode terminal history proof failed at the history text.');
  assert.match(trackerFailure(error), /^Tracker read proof failed at the history text\./u);
  assert.match(trackerFailure(new Error(secret)), /^Tracker read proof failed at an unnamed stage\./u);
  assert.doesNotMatch(trackerFailure(new Error(secret)), /secret|private\/path/u);
  const calls = await caught(() => verify({ events: [{ sessionID: secret }] }));
  assert.match(trackerFailure(calls), /failed at the tool calls\./u);
  const invalid = await caught(() => verify({ events: [{ sessionID: 'ses_probe', version: secret }] }));
  assert.equal(trackerFailure(invalid),
    'Tracker read proof failed at the tool calls. Check stable OpenCode 2.x and the private temporary directory.');
});

test('run timing separates startup, an unanswered request and the time after the last answer', () => {
  const times = { started: 1000, ended: 46000, timedOut: true };
  assert.equal(runStage({ ...times, arrivals: [], answered: 0 }), 'startup: timed out at 45.0 s, before any model request');
  const arrivals = [3000, 9500];
  const seen = 'model requests: 2, the first at 2.0 s, the last at 8.5 s';
  assert.equal(runStage({ ...times, arrivals, answered: 1 }), `a model request: timed out at 45.0 s; ${seen}`);
  assert.equal(runStage({ ...times, arrivals, answered: 2, timedOut: false }),
    `work or shutdown after the last answer: exited at 45.0 s; ${seen}`);
});

test('a standalone run that fails says whether OpenCode had reached the model, within its bounded wait', async () => {
  const probe = { configure() {}, turn: () => null, verify: () => assert.fail('A failed launch is never verified') };
  const failing = (requests, killed) => async (_command, _args, { cwd, timeout }) => {
    assert.equal(timeout, 45000);
    const { provider } = JSON.parse(readFileSync(join(cwd, 'opencode.json'), 'utf8'));
    for (let i = 0; i < requests; i++) {
      const body = JSON.stringify({ model: 'probe', messages: [] });
      await (await fetch(`${provider.localprobe.options.baseURL}/chat/completions`, { method: 'POST', body })).text();
    }
    throw Object.assign(new Error(secret), { killed });
  };
  const at = async (...args) => failedStage(await caught(() => run(probe, { launch: failing(...args), checkBase() {} })));
  assert.match(await at(0, true), /^startup: timed out at \d+\.\d s, before any model request$/u);
  assert.match(await at(2, false), /^work or shutdown after the last answer: exited at .*; model requests: 2,/u);
});
