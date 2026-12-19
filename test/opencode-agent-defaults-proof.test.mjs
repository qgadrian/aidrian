import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { probe, verify } from '../scripts/opencode-agent-defaults-proof.mjs';

const trace = [{ step: 'run', script: 'hook-agent-pre.mjs', status: 0 }];
const events = [
  { version: '2.6.4', sessionID: 'ses_root', id: 'ses_root', tool: 'subagent', agent: 'build',
    input: { agent: 'aidrian-explorer', description: 'Check child identity', prompt: 'Run child identity probe' } },
  { version: '2.6.4', sessionID: 'ses_child', id: 'ses_child', parentID: 'ses_root', tool: 'read',
    agent: 'aidrian-explorer', input: { path: 'marker.txt' } },
];
const requests = [
  { caller: 'root', model: 'probe', generated: false },
  { caller: 'child', model: 'alternate', generated: true },
];

test('both runs require the real hook, the generated instructions and the expected first model', () => {
  verify(false, events, requests, trace);
  const explicit = events.with(0, { ...events[0], input: { ...events[0].input, model: 'localprobe/second' } });
  const control = requests.with(1, { ...requests[1], model: 'second' });
  verify(true, explicit, control, trace);
  assert.throws(() => verify(true, explicit, requests, trace));
  assert.throws(() => verify(false, explicit, requests, trace));
  for (const change of [{ model: 'probe' }, { generated: false }, { caller: 'root' }]) {
    assert.throws(() => verify(false, events, requests.with(1, { ...requests[1], ...change }), trace));
  }
  for (const rows of [[], [...trace, ...trace], [{ ...trace[0], status: 2 }], [{ ...trace[0], script: 'other' }]]) {
    assert.throws(() => verify(false, events, requests, rows));
  }
});

test('a different child, parent or agent cannot establish delivery', () => {
  for (const change of [{ parentID: 'ses_other' }, { id: 'ses_other' }, { agent: 'general' }, { sessionID: 'ses_root', id: 'ses_root' }]) {
    assert.throws(() => verify(false, events.with(1, { ...events[1], ...change }), requests, trace));
  }
});

test('the observer ignores title requests and requires the generated body in the child system message', () => {
  const content = readFileSync(new URL('../plugins/aidrian/opencode/agents/aidrian-explorer.md', import.meta.url), 'utf8');
  for (const role of ['system', 'user']) {
    const proof = probe(false);
    proof.observe({ model: 'title', messages: [] }, { root: true, index: 0 });
    proof.observe({ model: 'probe', messages: [], tools: [{ function: { name: 'subagent' } }] }, { root: true, index: 0 });
    proof.observe({ model: 'alternate', messages: [{ role, content }], tools: [{ function: { name: 'read' } }] }, { child: true, index: 0 });
    const check = () => proof.verify(null, events, () => JSON.stringify(trace[0]));
    if (role === 'system') check();
    else assert.throws(check);
  }
});
