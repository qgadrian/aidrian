import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-tracker-read-proof.mjs';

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
