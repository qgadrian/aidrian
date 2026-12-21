import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { linear, verify } from '../scripts/opencode-tracker-read-proof.mjs';
import { expandTracker, trackerById } from '../plugins/aidrian/lib/trackers/index.mjs';

const run = (script, status = 0) => ({ step: 'run', script: `hook-${script}.mjs`, status });
const allowed = [run('agent-gates'), run('tracker-pre'), run('tracker-post')];
const proof = {
  events: ['linear_save_issue', 'linear_get_workspace', 'linear_save_issue'].map(tool =>
    ({ tool, sessionID: 'ses_probe', version: '2.6.6', codemode: false })),
  record: { tool: 'mcp__linear__get_workspace', value: 'probe', unreadable: false, at: '2026-01-01T00:00:00.000Z' },
  received: ['get_workspace', 'save_issue'],
  trace: [
    { step: 'setup', status: 6 }, run('session-start'), run('agent-gates'), run('tracker-pre', 2),
    { step: 'refuse', status: 'hook' }, ...allowed, ...allowed, run('stop'),
  ],
  results: [
    '{"error":{"message":"this session has not read the connected workspace"}}',
    '{"workspace":"probe"}', 'inert-probe-complete',
  ].map((content, i) => ({ content, tool_call_id: `call_root_${i}` })),
};

test('Linear defaults select both direct tools and record the synthetic workspace URL', () => {
  const value = 'https://linear.app/probe';
  assert.deepEqual(linear.tracker, { enabled: true, provider: 'linear', workspace: { expect: value } });
  const tracker = expandTracker(linear.tracker, trackerById(linear.tracker.provider));
  assert.ok(tracker.readTools.includes(proof.record.tool));
  assert.ok(tracker.writeTools.includes('mcp__linear__save_*'));
  assert.equal(tracker.workspace.field, 'url');
  assert.equal(JSON.parse(linear.workspace).url, value);
  const results = proof.results.with(1, { ...proof.results[1], content: linear.workspace });
  const retry = { ...proof, results, record: { ...proof.record, value } };
  verify(retry, linear);
  assert.throws(() => verify({ ...retry, record: proof.record }, linear), assert.AssertionError);
  assert.throws(() => verify({ ...retry, received: ['save_issue', ...proof.received] }, linear), assert.AssertionError);
});

test('only the two parallel checks within each call may finish in either order', () => {
  for (const index of [2, 5, 8]) {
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
    { trace: proof.trace.toSpliced(7, 1) }, { trace: proof.trace.with(9, run('tracker-pre', 2)) },
    ...proof.results.map((row, i) => ({
      results: proof.results.with(i, { ...row, content: '{"error":{"message":"unrelated"}}' }),
    })),
  ]) assert.throws(() => verify({ ...proof, ...change }), assert.AssertionError);
});
