import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyTurn } from '../scripts/opencode-restart-proof.mjs';

const prior = { root: 'ses_root', child: 'ses_child', version: '2.6.4' };
function evidence({ root, child } = prior) {
  const version = '2.6.4';
  const events = [
    { version, sessionID: root, id: root, tool: 'subagent', agent: 'build', resume: child },
    { version, sessionID: child, id: child, parentID: root, tool: 'read', agent: 'general' },
  ];
  const base = { hook_event_name: 'PreToolUse', session_id: root };
  const calls = [{ ...base, tool_name: 'subagent' },
    { ...base, tool_name: 'read', agent_id: child, tool_input: { path: 'marker.txt' } }];
  return [events, calls, true, prior];
}

test('restart compares both turns with the first dispatch and read', () => {
  const [events, calls] = evidence();
  delete events[0].resume;
  const ids = verifyTurn(events, calls, true);
  assert.deepEqual(verifyTurn(...evidence().slice(0, 3), ids), prior);
});

test('consistent fresh sessions cannot substitute for either original session', () => {
  for (const key of ['root', 'child']) {
    assert.throws(() => verifyTurn(...evidence({ ...prior, [key]: 'ses_new' })), assert.AssertionError);
  }
});

test('restart requires explicit resume, host parent, bridge identities and successful read', () => {
  for (const change of [
    ([events]) => { events[1].version = '2.6.6'; },
    ([events]) => { for (const event of events) event.version = '2.6.6'; },
    ([events]) => delete events[0].resume,
    ([events]) => delete events[1].parentID,
    ([, calls]) => delete calls[1].agent_id,
    ([, calls]) => { calls[1].session_id = prior.child; },
    ([, calls]) => { calls[1].agent_id = prior.root; },
    args => { args[2] = false; },
  ]) {
    const args = evidence();
    change(args);
    assert.throws(() => verifyTurn(...args), assert.AssertionError);
  }
});
