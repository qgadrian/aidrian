import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyIdle } from '../scripts/opencode-child-idle-proof.mjs';

const root = { sessionID: 'ses_root', send: false };
const child = { sessionID: 'ses_child', parentID: root.sessionID, send: false };
const sent = { ...child, send: true };
const first = { sessionID: child.sessionID, users: ['CHILD_PROBE'] };
const second = { ...first, users: [...first.users, 'IDLE_RECHECK'] };
const result = text => ({ sessionID: root.sessionID, users: [
  `<background-result kind="subagent" sessionID="ses_child" state="completed" description="Check idle delivery">
${text}
</background-result>`,
] });
const revised = result('CHILD_REVISED');
const initial = result('CHILD_INITIAL');
const events = [root, sent, child];
const requests = [first, second, revised];

test('only the reminded child takes another turn before the parent receives completion', () => {
  verifyIdle(true, events, requests);
  verifyIdle(false, [root, child], [first, initial]);
  assert.throws(() => verifyIdle(false, [root, child], [first, second, initial]));
  assert.throws(() => verifyIdle(true, [root, sent, sent], requests));
  assert.throws(() => verifyIdle(true, [root, child], requests));
});

test('rejects leaked reminders, stale, missing, duplicate and misdirected completions', () => {
  for (const turns of [
    [...requests, { ...second, sessionID: root.sessionID }],
    [first, second, initial], [first, second], [...requests, revised],
    [first, second, { ...revised, sessionID: 'ses_other' }],
  ]) assert.throws(() => verifyIdle(true, events, turns));
});
