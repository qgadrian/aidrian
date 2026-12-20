import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-role-proof.mjs';

const root = 'ses_root';
const child = 'ses_child';
const leaf = 'ses_leaf';
const row = (id, agent, fields) => ({ version: '2.6.6', sessionID: id, id, agent, role: agent, ...fields });
const dispatch = row(root, 'build', { tool: 'subagent', target: 'general' });
const events = [dispatch, row(child, 'general', { parentID: root, tool: 'read' }), { ...dispatch, resume: child },
  row(child, 'general', { parentID: root, tool: 'subagent', target: 'explore' }),
  row(leaf, 'explore', { parentID: child, tool: 'read' })];

test('session roles match callers independently of dispatch targets', () => {
  assert.deepEqual(verify(events), { version: '2.6.6', rootRole: 'build' });
  const observed = events.map(({ role, ...event }) => event.id === root ? event : { ...event, role });
  assert.deepEqual(verify(observed), { version: '2.6.6', rootRole: 'absent' });
  assert.throws(() => verify(observed.with(0, dispatch)));
  for (const [index, change] of [[0, { role: 'general' }], [1, { role: undefined }], [2, { resume: leaf }],
    [3, { id: root }], [3, { sessionID: leaf }], [3, { role: 'explore' }], [3, { agent: 'explore' }],
    [3, { target: 'general' }], [4, { parentID: root }], [4, { id: child, sessionID: child }]]) {
    assert.throws(() => verify(events.with(index, { ...events[index], ...change })));
  }
  assert.throws(() => verify(events.slice(0, 4)));
});

test('unavailable session roles are reported without printing session ids', () => {
  assert.throws(() => verify(events.map(({ role, ...event }) => event)), {
    message: /^OpenCode 2\.6\.6: IDs and event callers verified; session\.agent .*: absent, absent, absent, absent, absent$/u,
  });
});
