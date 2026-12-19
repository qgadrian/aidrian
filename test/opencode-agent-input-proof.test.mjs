import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-agent-input-proof.mjs';

// Synthetic projection of the two loopback runs. No session data from the host.
const events = [
  { version: '2.6.4', sessionID: 'ses_root', id: 'ses_root', tool: 'subagent', agent: 'build',
    input: { agent: 'general', description: 'Check input', prompt: 'Original child marker' } },
  { version: '2.6.4', sessionID: 'ses_child', id: 'ses_child', parentID: 'ses_root', tool: 'read', agent: 'general',
    input: { path: 'marker.txt' } },
];
const required = ['agent', 'description', 'prompt'];
const properties = Object.fromEntries([...required, 'model', 'sessionID'].map(key => [key, { type: 'string' }]));
const schema = { required, properties, additionalProperties: false };
const before = { prompt: 'Original child marker', model: 'probe' };
const after = { prompt: 'Updated child marker', model: 'alternate' };

test('native subagent input is closed and model and sessionID are optional strings', () => {
  const requests = [after];
  for (const change of [
    { additionalProperties: true }, { required: [...required, 'model'] },
    { properties: { ...properties, subagent_type: { type: 'string' } } },
    { properties: { ...properties, model: { type: 'object' } } }, { properties: { ...properties, sessionID: {} } },
  ]) assert.throws(() => verify({ schema: { ...schema, ...change }, requests }, events, true));
});

test('the child must receive both changes and the control must receive neither', () => {
  verify({ schema, requests: [before] }, events, false);
  verify({ schema, requests: [after] }, events, true);
  for (const rewrite of [false, true]) {
    for (const requests of [[], [before, after], [rewrite ? before : after],
      [{ ...before, model: after.model }], [{ ...after, model: before.model }],
      [{ model: rewrite ? after.model : before.model, prompt: `${before.prompt} ${after.prompt}` }],
    ]) assert.throws(() => verify({ schema, requests }, events, rewrite));
  }
});

test('a different caller or a dispatch already rewritten cannot establish delivery', () => {
  const evidence = { schema, requests: [after] };
  for (const change of [{ parentID: 'ses_other' }, { id: 'ses_root' }, { agent: 'build' }]) {
    assert.throws(() => verify(evidence, events.with(1, { ...events[1], ...change }), true));
  }
  const input = { ...events[0].input, prompt: after.prompt };
  assert.throws(() => verify(evidence, events.with(0, { ...events[0], input }), true));
});
