import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-role-permissions-proof.mjs';

const role = 'aidrian-backend-developer';
const actions = ['edit', 'shell', 'subagent'];
const offered = Array(5).fill(actions);
const row = (agent, tool, id, fields) => ({
  version: '2.6.6', status: 'completed', agent, tool, id, sessionID: id, ...fields,
});
const root = 'ses_root';
const child = 'ses_child';
const leaf = 'ses_leaf';
const events = [
  row('build', 'subagent', root, { target: role, outputID: child }),
  row(role, 'read', child, { parent: root, path: 'marker.txt', content: 'before\n' }),
  row(role, 'edit', child, { parent: root }),
  row(role, 'shell', child, { parent: root, exit: 0, output: 'role-ok' }),
  row(role, 'subagent', child, { parent: root, target: 'general', outputID: leaf }),
  row('general', 'read', leaf, { parent: child, path: 'marker.txt', content: 'after\n' }),
];

test('advertisement, successful execution and parentage are independent requirements', () => {
  const check = rows => verify(role, offered, rows, 'after\n');
  assert.deepEqual(check(events).completed, actions);
  for (const version of ['2.6.4', '2.6.7', '2.11.0']) {
    assert.equal(check(events.map(event => ({ ...event, version }))).version, version);
  }
  assert.throws(() => check(events.with(0, { ...events[0], version: '2.6.7' })));
  for (const version of [undefined, '2.11', '3.0.0']) {
    assert.throws(() => check(events.map(event => ({ ...event, version }))), assert.AssertionError);
  }
  assert.throws(() => verify(role, offered.with(-1, ['edit']), events, 'after\n'));
  assert.throws(() => verify(role, [], events, 'after\n'));
  assert.throws(() => verify(role, offered, events, 'before\n'));
  assert.throws(() => check(events.slice(0, -1)));
  for (const [index, change] of [[0, { outputID: leaf }], [1, { agent: 'general' }],
    [1, { path: 'other' }], [1, { content: 'after\n' }], [5, { path: 'other' }], [5, { content: 'before\n' }],
    [2, { status: 'denied' }], [3, { exit: 1 }], [3, { output: '' }], [5, { parent: root }]]) {
    assert.throws(() => check(events.with(index, { ...events[index], ...change })));
  }
});

test('explorer needs a positive read control and no advertised restricted action', () => {
  const explorer = 'aidrian-explorer';
  const rows = [{ ...events[0], target: explorer }, { ...events[1], agent: explorer }];
  assert.deepEqual(verify(explorer, [[], []], rows, 'before\n').completed, []);
  for (const name of actions) assert.throws(() => verify(explorer, [[], [name]], rows, 'before\n'));
  assert.throws(() => verify(explorer, [[]], rows, 'before\n'));
  assert.throws(() => verify(explorer, [[], []], rows.slice(0, 1), 'before\n'));
  assert.throws(() => verify(explorer, [[], []], rows, 'after\n'));
});
