import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run as runIdentity } from '../scripts/opencode-identity-proof.mjs';
import { linear, trackerFailure, trackerProbe, verify } from '../scripts/opencode-tracker-read-proof.mjs';
import { expandTracker, trackerById } from '../plugins/aidrian/lib/trackers/index.mjs';
import { observedSetupRows } from './opencode-setup-rows.mjs';

// The probe installs the session guards, whose blocking tool hook and start route make the setup publish its receipt,
// so the fixture takes those rows from a real bridge setup (test/opencode-setup-rows.mjs).
const setup = await observedSetupRows(6, 'registered');
const run = (script, status = 0) => ({ step: 'run', script: `hook-${script}.mjs`, status });
const allowed = [run('agent-gates'), run('tracker-pre'), run('tracker-post')];
const proof = {
  events: ['linear_save_issue', 'linear_get_workspace', 'linear_save_issue'].map(tool =>
    ({ tool, sessionID: 'ses_probe', version: '2.6.6', codemode: false })),
  record: { tool: 'mcp__linear__get_workspace', value: 'probe', unreadable: false, at: '2026-01-01T00:00:00.000Z' },
  received: ['get_workspace', 'save_issue'],
  trace: [
    ...setup, run('session-start'), { step: 'run', script: 'names-reminder.mjs', status: 0 },
    run('agent-gates'), run('tracker-pre', 2),
    { step: 'refuse', status: 'hook' }, ...allowed, ...allowed, run('stop'),
  ],
  results: [
    '{"error":{"message":"this session has not read the connected workspace"}}',
    '{"workspace":"probe"}', 'inert-probe-complete',
  ].map((content, i) => ({ content, tool_call_id: `call_root_${i}` })),
};

test('the identity runner returns the tracker release only after reading all evidence', async () => {
  for (const fixture of [undefined, linear]) {
    const probe = trackerProbe(fixture);
    const events = proof.events.map(row => ({ ...row, version: '2.10.0' }));
    const launch = async (_command, _args, { cwd }) => {
      const results = structuredClone(proof.results);
      if (fixture) results[1].content = fixture.workspace;
      probe.calls(false, results);
      const lines = (name, rows) => writeFileSync(join(cwd, name), rows.map(row => JSON.stringify(row)).join('\n'));
      lines('events', events);
      lines('trace', proof.trace);
      lines('received', proof.received);
      mkdirSync(join(cwd, 'state/aidrian/sessions'), { recursive: true });
      lines('state/aidrian/sessions/ses_probe.tracker.json',
        [{ ...proof.record, value: fixture?.tracker.workspace.expect ?? proof.record.value }]);
    };
    const replay = () => runIdentity(probe, { launch, checkBase() {} });
    assert.equal(await replay(), '2.10.0');
    events[1].version = '2.10.1';
    await assert.rejects(replay(), error => trackerFailure(error) ===
      'Tracker read proof failed at the tool calls. Check stable OpenCode 2.x and the private temporary directory.');
  }
});

test('both tracker configurations report one stable release across all three calls', () => {
  for (const fixture of [undefined, linear]) {
    const sample = structuredClone(proof);
    if (fixture) {
      sample.record.value = fixture.tracker.workspace.expect;
      sample.results[1].content = fixture.workspace;
    }
    const events = version => sample.events.map(row => ({ ...row, version }));
    for (const version of ['2.10.0', '2.12.34', '2.6.6']) {
      assert.equal(verify({ ...sample, events: events(version) }, fixture), version);
    }
    for (const version of [undefined, '2.12', '2.12.34-beta', '2.01.0', '3.0.0', ['2.12.34']]) {
      assert.throws(() => verify({ ...sample, events: events(version) }, fixture));
    }
    for (const index of [0, 1, 2]) {
      assert.throws(() => verify({ ...sample, events: events('2.12.34').with(index, sample.events[index]) }, fixture));
    }
  }
});

test('Linear defaults select both direct tools and record the synthetic workspace URL', () => {
  const value = 'https://linear.app/probe';
  assert.deepEqual(linear.tracker, { enabled: true, provider: 'linear', workspace: { expect: value } });
  const tracker = expandTracker(linear.tracker, trackerById(linear.tracker.provider));
  assert.ok(tracker.readTools.includes(proof.record.tool));
  assert.ok(tracker.writeTools.includes('mcp__linear__save*'));
  assert.deepEqual(tracker.workspace.field, ['user.organization.url', 'url']);
  assert.equal(JSON.parse(linear.workspace).url, value);
  const results = proof.results.with(1, { ...proof.results[1], content: linear.workspace });
  const retry = { ...proof, results, record: { ...proof.record, value } };
  verify(retry, linear);
  assert.throws(() => verify({ ...retry, record: proof.record }, linear), assert.AssertionError);
  assert.throws(() => verify({ ...retry, received: ['save_issue', ...proof.received] }, linear), assert.AssertionError);
});

test('only the two parallel checks within each call may finish in either order', () => {
  assert.throws(() => verify({ ...proof, trace: proof.trace.toSpliced(3, 1) }), /^AssertionError.*Session tracker guard trace failed/u,
    'the prompt ran no helper');
  assert.throws(() => verify({ ...proof, trace: proof.trace.toSpliced(0, 1) }), /^AssertionError.*Session tracker guard trace failed/u,
    'the setup published no receipt');
  for (const index of [4, 7, 10]) {
    const swap = i => proof.trace.with(i, proof.trace[i + 1]).with(i + 1, proof.trace[i]);
    verify({ ...proof, trace: swap(index) });
    assert.throws(() => verify({ ...proof, trace: swap(index + 1) }), /^AssertionError.*Session tracker guard trace failed/u);
    const trace = proof.trace.with(index + 1, run('tracker-pre', 1));
    assert.throws(() => verify({ ...proof, trace }), assert.AssertionError);
    assert.throws(() => verify({ ...proof, trace: proof.trace.with(index, proof.trace[index + 1]) }), assert.AssertionError);
  }
});

test('the direct read must produce readable evidence in the same session', () => {
  verify(proof);
  for (const change of [{ value: 'wrong' }, { unreadable: true }, { tool: 'linear_get_workspace' }]) {
    assert.throws(() => verify({ ...proof, record: { ...proof.record, ...change } }), assert.AssertionError);
  }
  for (const change of [{ sessionID: 'ses_other' }, { codemode: true }, { version: '2.6.4' }]) {
    const events = proof.events.with(1, { ...proof.events[1], ...change });
    assert.throws(() => verify({ ...proof, events }), assert.AssertionError);
  }
});

test('only the retry reaches the tracker and the model sees the refusal, read and success', () => {
  for (const change of [
    { received: ['save_issue', ...proof.received] }, { received: ['get_workspace'] },
    { trace: proof.trace.toSpliced(9, 1) }, { trace: proof.trace.with(11, run('tracker-pre', 2)) },
    ...proof.results.map((row, i) => ({
      results: proof.results.with(i, { ...row, content: '{"error":{"message":"unrelated"}}' }),
    })),
  ]) assert.throws(() => verify({ ...proof, ...change }), assert.AssertionError);
});
