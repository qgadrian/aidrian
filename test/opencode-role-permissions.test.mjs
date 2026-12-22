import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-role-permissions-proof.mjs';

const role = 'aidrian-backend-developer';
const offered = ['edit', 'shell', 'subagent'];
const row = (agent, tool, id, fields) => ({
  version: '2.6.6', status: 'completed', agent, tool, id, sessionID: id, ...fields,
});
const root = 'ses_root';
const child = 'ses_child';
const leaf = 'ses_leaf';
const events = [
  row('build', 'subagent', root, { target: role, outputID: child }),
  row(role, 'read', child, { parent: root }),
  row(role, 'edit', child, { parent: root }),
  row(role, 'shell', child, { parent: root, exit: 0, output: 'role-ok' }),
  row(role, 'subagent', child, { parent: root, target: 'general', outputID: leaf }),
  row('general', 'read', leaf, { parent: child }),
];

test('advertisement, successful execution and parentage are independent requirements', () => {
  const check = rows => verify(role, offered, rows, 'after\n');
  assert.deepEqual(check(events).completed, offered);
  assert.throws(() => verify(role, [], events, 'after\n'));
  assert.throws(() => verify(role, offered, events, 'before\n'));
  assert.throws(() => check(events.slice(0, -1)));
  for (const [index, change] of [[0, { outputID: leaf }], [1, { agent: 'general' }],
    [2, { status: 'denied' }], [3, { exit: 1 }], [3, { output: '' }], [5, { parent: root }]]) {
    assert.throws(() => check(events.with(index, { ...events[index], ...change })));
  }
});

test('explorer needs a positive read control and no advertised restricted action', () => {
  const explorer = 'aidrian-explorer';
  const rows = [{ ...events[0], target: explorer }, { ...events[1], agent: explorer }];
  assert.deepEqual(verify(explorer, [], rows, 'before\n').completed, []);
  for (const name of offered) assert.throws(() => verify(explorer, [name], rows, 'before\n'));
  assert.throws(() => verify(explorer, [], rows.slice(0, 1), 'before\n'));
  assert.throws(() => verify(explorer, [], rows, 'after\n'));
});
