import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { check, metadataState, observations, report, SCENARIOS } from '../scripts/opencode-linked-child-proof.mjs';

const main = '/probe/main';
const linked = '/probe/linked';
const marker = '0f2d4c6a';
const child = 'ses_child';
const root = 'ses_root';
const profile = { coordinatorProfile: 'fixture', aidrianModels: { 'aidrian-explorer': { model: 'localprobe/probe' } } };
const at = directory => ({ directory });
const answer = text => `Read file\n1: ${text} ${marker}`;

// The rows OpenCode 2.6.7 wrote in the live trial, in their recorded order and shape. `created` hands the child its
// location and profile at creation; `dispatched` lets the coordinator's own subagent call make it, so the child's
// first turn is recorded before the move.
function recorded(name, changes = {}) {
  const call = (tool, input, session, directory) => ({ tool, input, sessionID: session,
    parentID: session === child ? root : null, at: at(directory), metadata: profile, version: '2.6.7' });
  const moved = { move: { value: null }, child, after: at(linked), metadata: profile };
  const resumed = { dispatch: child, resume: { id: child, at: at(linked), metadata: profile },
    checks: [{ valid: true }, { valid: true }], accepted: true };
  const rows = name === 'dispatched'
    ? [call('subagent', { agent: 'aidrian-explorer' }, root, main), { dispatch: 'fresh', resume: null, checks: [], accepted: true },
      call('read', { path: 'marker.txt' }, child, main), call('read', { path: 'start.txt' }, root, main),
      moved, call('subagent', { agent: 'aidrian-explorer', sessionID: child }, root, main), resumed,
      call('read', { path: 'marker.txt' }, child, linked)]
    : [{ created: at(main), metadata: profile }, call('read', { path: 'start.txt' }, root, main), moved,
      call('subagent', { agent: 'aidrian-explorer', sessionID: child }, root, main), resumed,
      call('read', { path: 'marker.txt' }, child, linked)];
  return rows.map((row, index) => ({ ...row, ...changes[index] }));
}

const context = name => ({ main, linked, marker, turns: name === 'dispatched' ? 2 : 1,
  answers: name === 'dispatched' ? [answer('main'), answer('linked')] : [answer('linked')] });

const seenFor = (name, changes, extra = {}) => observations(recorded(name, changes), { ...context(name), ...extra });

test('each scenario reads the answers the guide states out of its recorded rows', () => {
  for (const name of SCENARIOS) {
    assert.deepEqual(seenFor(name), { version: '2.6.7', created: 'main', childMetadata: 'profile', move: 'accepted',
      relocated: 'linked', correction: 'linked', verdict: 'accepted', sameChild: true, followUp: 'linked', marker: 'linked' },
    name);
    check(name, seenFor(name));
  }
  assert.equal(report('dispatched', seenFor('dispatched')), 'OpenCode 2.6.7, dispatched: the child ran in the main ' +
    'checkout; carrying the profile; session move accepted; child then in the linked checkout; the correction reached ' +
    'the linked checkout and the check returned accepted; the same session continued; its next turn ran in the linked ' +
    'checkout and read the linked marker');
});

// R1-2: applyChoices returns without error on paths that validate nothing, so a bare return cannot read as acceptance.
test('a correction that returned without running both registration checks is not an acceptance', () => {
  const index = { created: 4, dispatched: 6 };
  for (const name of SCENARIOS) {
    for (const checks of [[], [{ valid: true }], [{ valid: true }, { valid: false }], [{ valid: false }, { valid: true }]]) {
      const seen = seenFor(name, { [index[name]]: { checks } });
      assert.equal(seen.verdict, 'skipped validation', `${name}: ${JSON.stringify(checks)}`);
      assert.throws(() => check(name, seen), /the check returned skipped validation/u);
    }
  }
});

// R1-2: a replacement child in the right directory is the mistake this slice exists to catch.
test('a replacement child in the linked worktree never reads as the original continuing', () => {
  const other = 'ses_other';
  const cases = {
    created: [{ 2: { child: other } }, { 4: { dispatch: other } }, { 4: { resume: { id: other, at: at(linked), metadata: profile } } },
      { 5: { sessionID: other } }],
    dispatched: [{ 4: { child: other } }, { 6: { dispatch: other } },
      { 6: { resume: { id: other, at: at(linked), metadata: profile } } }, { 7: { sessionID: other } }],
  };
  for (const name of SCENARIOS) {
    for (const changes of cases[name]) {
      const seen = seenFor(name, changes);
      assert.equal(seen.sameChild, false, `${name}: ${JSON.stringify(changes)}`);
      assert.throws(() => check(name, seen), /are not the moved session|the check returned/u);
    }
  }
});

// R1-3: the live dispatched scenario answers whether a production child carries the profile at all.
test('a child without the coordinator profile must be refused, never reported as continuing', () => {
  assert.deepEqual(['absent', 'absent', 'partial', 'profile'].map((_, index) =>
    metadataState([null, { coordinatorProfile: 'other' }, { coordinatorProfile: 'fixture' },
      profile][index])), ['absent', 'absent', 'partial', 'profile']);
  const bare = seenFor('dispatched', { 2: { metadata: null } });
  assert.equal(bare.childMetadata, 'absent');
  // A refusal on such a child is the recorded answer; an acceptance for it fails the probe.
  assert.throws(() => check('dispatched', bare), /a child with absent profile metadata was not refused/u);
  const refused = seenFor('dispatched', { 2: { metadata: null },
    6: { dispatch: child, resume: { id: child, at: at(linked) }, checks: [{ valid: true }],
      refused: 'Cannot verify the original direct child in a linked worktree. Check checkout, profile and role identity.' } });
  assert.equal(refused.childMetadata, 'absent');
  check('dispatched', refused);
});

test('a trial that never reached a stage reports no answer rather than a passing one', () => {
  const seen = observations(recorded('created').slice(0, 2), context('created'));
  assert.deepEqual([seen.move, seen.relocated, seen.correction, seen.verdict, seen.sameChild, seen.followUp],
    ['none', 'other', 'other', 'none', false, 'other']);
  assert.throws(() => check('created', seen), /a session move no longer relocates an idle child/u);
  const extra = recorded('created').concat({ tool: 'read', input: { path: 'marker.txt' }, sessionID: child, at: at(main) });
  assert.equal(observations(extra, context('created')).followUp, 'other');
  const silent = observations(recorded('created'), { ...context('created'), answers: [] });
  assert.equal(silent.marker, 'none');
});
