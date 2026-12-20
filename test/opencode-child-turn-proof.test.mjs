import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyTurns } from '../scripts/opencode-child-turn-proof.mjs';

function turns() {
  const start = { type: 'user', id: 'msg_start', time: { created: 100 } };
  const resume = { type: 'user', id: 'msg_resume', time: { created: 200 } };
  return [
    { sessionID: 'ses_child', answer: 'FIRST', users: [start], request: 110, idle: 120 },
    { sessionID: 'ses_child', answer: 'REVISED', users: [structuredClone(start)], request: 130, idle: 140 },
    { sessionID: 'ses_child', answer: 'FINAL', users: [start, resume], request: 210, idle: 220 },
  ];
}

test('a correction keeps the user boundary and a resume advances it in the same child', () => {
  verifyTurns(turns());
  for (const change of [
    events => { events[1].users[0].id = 'msg_other'; },
    events => { events[2].sessionID = 'ses_other'; },
    events => { events[2].users[1].id = 'msg_start'; },
    events => { events[2].users[1].time.created = events[1].idle; },
    events => { events[2].users[1].time.created = events[2].request + 1; },
  ]) {
    const events = turns();
    change(events);
    assert.throws(() => verifyTurns(events), assert.AssertionError);
  }
});
