import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyBackground } from '../scripts/opencode-child-background-proof.mjs';

const root = 'ses_root';
const worker = 'ses_worker';
const leaf = 'ses_leaf';

function trace() {
  const nested = { kind: 'subagent', sessionID: worker, childSessionID: leaf };
  const events = [
    { sessionID: root, role: 'ROOT', users: ['ROOT'] },
    { sessionID: worker, role: 'WORKER', users: ['WORKER'] },
    { sessionID: root, background: [{ kind: 'subagent', sessionID: root, childSessionID: worker }] },
    { sessionID: worker, parentID: root, background: [nested] },
    { sessionID: leaf, role: 'LEAF', users: ['LEAF'] },
    { sessionID: root, role: 'ROOT', users: [`<background-result kind="subagent" sessionID="ses_worker" state="running" description="Run WORKER">
WORKER_DONE

Background work still running:
- subagent (General, sessionID: ses_leaf): Run LEAF
</background-result>`] },
    { sessionID: root, background: [{ ...nested }] },
    { sessionID: leaf, parentID: worker, background: [] },
    { sessionID: worker, role: 'WORKER', users: [`<background-result kind="subagent" sessionID="ses_leaf" state="completed" description="Run LEAF">
LEAF_DONE
</background-result>`] },
    { sessionID: worker, parentID: root, background: [] },
    { sessionID: root, role: 'ROOT', users: [`<background-result kind="subagent" sessionID="ses_worker" state="completed" description="Run WORKER">
WORKER_DONE
</background-result>`] },
    { sessionID: root, background: [] },
  ];
  events[10].users.unshift(events[5].users[0]);
  return events;
}

test('root and worker see the same worker-owned task before completion wakes the worker', () => {
  verifyBackground(trace());
});

test('rejects root ownership or missing membership in either snapshot', () => {
  for (const index of [3, 6]) {
    const events = trace();
    events[index].background[0].sessionID = root;
    assert.throws(() => verifyBackground(events), assert.AssertionError);
    events[index].background = [];
    assert.throws(() => verifyBackground(events), assert.AssertionError);
  }
});

test('rejects a missing wake or leaf completion delivered directly to root', () => {
  const events = trace();
  events[10].users.splice(1, 0, events[8].users[0]);
  assert.throws(() => verifyBackground(events), assert.AssertionError);
  events[10].users.splice(1, 1);
  events[8].sessionID = root;
  assert.throws(() => verifyBackground(events), assert.AssertionError);
  events.splice(8, 1);
  assert.throws(() => verifyBackground(events), assert.AssertionError);
});
