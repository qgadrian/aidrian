import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { probe, verify } from '../scripts/opencode-agent-defaults-proof.mjs';

const trace = Array(2).fill({ step: 'run', script: 'hook-agent-pre.mjs', status: 0 });
const events = [
  { version: '2.6.4', sessionID: 'ses_root', id: 'ses_root', tool: 'subagent', agent: 'build',
    input: { agent: 'aidrian-explorer', description: 'Check child identity', prompt: 'Run child identity probe' } },
  { version: '2.6.4', sessionID: 'ses_child', id: 'ses_child', parentID: 'ses_root', tool: 'read',
    agent: 'aidrian-explorer', input: { path: 'marker.txt' } },
];
events.push({ ...events[0], input: { ...events[0].input, sessionID: 'ses_child', prompt: 'Check resumed explorer' } },
  { ...events[1], input: { path: 'second.txt' } });
const requests = [
  { caller: 'root', model: 'probe', generated: false },
  { caller: 'child', model: 'alternate', generated: true, prompt: events[0].input.prompt },
  { caller: 'root', model: 'probe', generated: false },
  { caller: 'child', model: 'alternate', generated: true, prompt: events[2].input.prompt },
];

test('resume retains the default or explicit model unless the follow-up overrides it', () => {
  verify(false, events, requests, trace);
  const explicit = events.with(0, { ...events[0], input: { ...events[0].input, model: 'localprobe/second' } });
  const switched = requests.with(3, { ...requests[3], model: 'second' });
  const control = switched.with(1, { ...requests[1], model: 'second' });
  verify(true, explicit, control, trace);
  const override = events.with(2, { ...events[2], input: { ...events[2].input, model: 'localprobe/second' } });
  verify(false, override, switched, trace, true);
  assert.throws(() => verify(false, override, requests, trace, true));
  assert.throws(() => verify(true, explicit, control.with(3, requests[3]), trace));
  assert.throws(() => verify(true, explicit, requests, trace));
  assert.throws(() => verify(false, explicit, requests, trace));
  for (const change of [{ model: 'probe' }, { generated: false }, { caller: 'root' }, { prompt: 'wrong' }]) {
    for (const i of [1, 3]) assert.throws(() => verify(false, events, requests.with(i, { ...requests[i], ...change }), trace));
  }
  for (const rows of [[], [trace[0]], [...trace, ...trace], [trace[0], { ...trace[0], status: 2 }], [trace[0], { ...trace[0], script: 'other' }]]) {
    assert.throws(() => verify(false, events, requests, rows));
  }
});

test('a different child, parent or agent cannot establish delivery', () => {
  for (const change of [{ parentID: 'ses_other' }, { id: 'ses_other' }, { agent: 'general' }, { sessionID: 'ses_root', id: 'ses_root' }]) {
    for (const i of [1, 3]) assert.throws(() => verify(false, events.with(i, { ...events[i], ...change }), requests, trace));
  }
  const other = { ...events[2].input, sessionID: 'ses_other' };
  assert.throws(() => verify(false, events.with(2, { ...events[2], input: other }), requests, trace));
});

test('the observer ignores title requests and requires the generated body in the child system message', () => {
  const content = readFileSync(new URL('../plugins/aidrian/opencode/agents/aidrian-explorer.md', import.meta.url), 'utf8');
  for (const role of ['system', 'user']) {
    const proof = probe(false);
    const root = text => proof.turn({ model: 'probe', messages: [{ role: 'user', content: text }],
      tools: [{ function: { name: 'subagent' } }] }, 'start');
    const child = text => proof.turn({ model: 'alternate', messages: [{ role, content }, { role: 'user', content: text }],
      tools: [{ function: { name: 'read' } }] });
    proof.turn({ model: 'title', messages: [{ role: 'user', content: 'start' }] }, 'start');
    assert.deepEqual(root('start')[1], events[0].input);
    child(events[0].input.prompt);
    assert.equal(root('Spawned ses_child'), undefined);
    assert.deepEqual(root('<background-result sessionID="ses_child">done</background-result>')[1], events[2].input);
    child(events[2].input.prompt);
    const check = () => proof.verify(null, events, () => trace.map(row => JSON.stringify(row)).join('\n'));
    if (role === 'system') check();
    else assert.throws(check);
  }
});
