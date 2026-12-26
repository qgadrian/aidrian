// A specialist brief replaced by resuming the child it was already given to (#587 criterion 9). The bridge keeps the
// root's own dispatches for the Stop payload (plugins/aidrian/opencode/briefs.mjs noteLaunch), and a replacement brief
// is delivered by resuming that child, so a map that kept only first launches left the root's newest brief out of its
// own record. What the child may write is a separate rule, and it does not change: rememberBrief still refuses a
// resume, because a resume replaces no original request (docs/hooks.md#the-dispatch-record).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { LAUNCH_CAP, launchOf, noteLaunch, rememberBrief } from '../plugins/aidrian/opencode/briefs.mjs';

const ROOT = 'ses_root';
const CHILD = 'ses_child';
const FIRST = '/state/dispatch/initial-architect.json';
const REPLACEMENT = '/state/dispatch/replacement-architect.json';

const running = (child) => ({ output: { sessionID: child, status: 'running' },
  metadata: { sessionID: child, status: 'running' } });

// One `subagent` call as the bridge sees it in `execute.after`: a launch with no `sessionID`, a resume with one.
function dispatch(runner, child, marker, { resume = false, result = running(child), agent = 'aidrian-architect' } = {}) {
  const input = { agent, prompt: `Check the fixture.\nHandoff file: ${marker}`, ...(resume ? { sessionID: child } : {}) };
  noteLaunch(runner, { event: { sessionID: ROOT, input, result }, root: ROOT, agent: null }, 64);
  return launchOf(runner, ROOT) ?? [];
}

const fresh = () => ({ launched: new Map(), briefs: new Map() });

test('a brief replaced by resuming the same child reaches the root payload beside the one it superseded', () => {
  const runner = fresh();
  assert.deepEqual(dispatch(runner, CHILD, FIRST), [{ child: CHILD, marker: FIRST }]);
  // The replacement brief goes to the child that is already running, so the call carries its session id. It is a
  // dispatch of this root all the same: the superseded file is the work the root has to retire, and the newer file is
  // the obligation that remains, so a payload naming neither leaves the parent nothing to reconcile after compaction.
  assert.deepEqual(dispatch(runner, CHILD, REPLACEMENT, { resume: true }),
    [{ child: CHILD, marker: FIRST }, { child: CHILD, marker: REPLACEMENT }]);
  // The same brief sent to the same child twice is one entry, at its last mention, resumed or not.
  assert.deepEqual(dispatch(runner, CHILD, FIRST, { resume: true }),
    [{ child: CHILD, marker: REPLACEMENT }, { child: CHILD, marker: FIRST }]);
});

test('a resume the bridge cannot tie to a running child of this root records no brief', () => {
  for (const [why, child, options] of [
    ['the tool reports no running child', CHILD, { resume: true, result: { output: { sessionID: CHILD, status: 'completed' }, metadata: { sessionID: CHILD, status: 'completed' } } }],
    ['the two result fields name different children', CHILD, { resume: true, result: { output: { sessionID: CHILD, status: 'running' }, metadata: { sessionID: 'ses_other', status: 'running' } } }],
    ['the resumed child is the root itself', ROOT, { resume: true }],
  ]) {
    const runner = fresh();
    assert.deepEqual(dispatch(runner, child, REPLACEMENT, options), [], why);
  }
  // A resume whose result names a child other than the one the call resumed is no dispatch of either.
  const crossed = fresh();
  noteLaunch(crossed, { event: { sessionID: ROOT, result: running('ses_other'),
    input: { agent: 'aidrian-architect', prompt: `Handoff file: ${REPLACEMENT}`, sessionID: CHILD } },
  root: ROOT, agent: null }, 64);
  assert.equal(launchOf(crossed, ROOT), null);
  // A resume that names no handoff file replaces no brief, so it records none.
  const bare = fresh();
  noteLaunch(bare, { event: { sessionID: ROOT, result: running(CHILD),
    input: { agent: 'aidrian-architect', prompt: 'Carry on.', sessionID: CHILD } }, root: ROOT, agent: null }, 64);
  assert.equal(launchOf(bare, ROOT), null);
});

test('a replacement brief still grants the child no new handoff file of its own', async () => {
  const runner = fresh();
  const event = (marker, resume) => ({ sessionID: ROOT, result: running(CHILD),
    input: { agent: 'aidrian-architect', prompt: `Handoff file: ${marker}`, ...(resume ? { sessionID: CHILD } : {}) } });
  await rememberBrief(runner, { event: event(REPLACEMENT, true), root: ROOT, agent: null });
  // The root's record and the child's write permission are two rules. A resume adds to the first and nothing to the
  // second: the child's own launch marker is the only file it may report to, which is why replacement work needs a
  // fresh child rather than the resumed one.
  assert.equal(runner.briefs.has(CHILD), false);
  assert.deepEqual(dispatch(runner, CHILD, REPLACEMENT, { resume: true }), [{ child: CHILD, marker: REPLACEMENT }]);
});

test('resumed briefs cannot push the root map past the cap the record holds', () => {
  const runner = fresh();
  for (let at = 0; at <= LAUNCH_CAP; at += 1) dispatch(runner, CHILD, `/state/dispatch/${at}.json`, { resume: at > 0 });
  const kept = launchOf(runner, ROOT);
  assert.equal(kept.length, LAUNCH_CAP);
  assert.deepEqual(kept.at(-1), { child: CHILD, marker: `/state/dispatch/${LAUNCH_CAP}.json` });
});
