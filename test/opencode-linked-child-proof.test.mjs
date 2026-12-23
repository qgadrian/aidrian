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
const REFUSAL = 'Cannot verify the original direct child in a linked worktree. Check checkout, profile and role identity.';

// The rows OpenCode 2.6.7 wrote in the live trial, in their recorded order and shape. `created` hands the child its
// location and profile at creation; `dispatched` lets the coordinator's own subagent call make it, so the child's
// first turn is recorded before the move.
function recorded(name, changes = {}) {
  const call = (tool, input, session, directory) => ({ tool, input, sessionID: session,
    parentID: session === child ? root : null, at: at(directory), metadata: profile, version: '2.6.7' });
  const moved = { move: { value: null }, child, after: at(linked), metadata: profile };
  const resumed = { dispatch: child, resume: { id: child, at: at(linked), metadata: profile },
    checks: [{ valid: true }, { valid: true }], accepted: true };
  const dispatched = [call('subagent', { agent: 'aidrian-explorer' }, root, main),
    { dispatch: 'fresh', resume: null, checks: [], accepted: true },
    call('read', { path: 'marker.txt' }, child, main), call('read', { path: 'start.txt' }, root, main),
    moved, call('subagent', { agent: 'aidrian-explorer', sessionID: child }, root, main)];
  // A refused correction records the refusal and stops: the child takes no turn of its own after it.
  const refused = { dispatch: child, resume: { id: child, at: at(linked), metadata: profile },
    checks: [{ valid: true }], refused: REFUSAL };
  // The host's own terminal evidence, which the trial appends once both agents have stopped running.
  const idle = { settled: { root: 'idle', child: 'idle', again: 'idle' } };
  const rows = { dispatched: [...dispatched, resumed, call('read', { path: 'marker.txt' }, child, linked)],
    refused: [...dispatched, refused, idle],
    created: [{ created: at(main), metadata: profile }, call('read', { path: 'start.txt' }, root, main), moved,
      call('subagent', { agent: 'aidrian-explorer', sessionID: child }, root, main), resumed,
      call('read', { path: 'marker.txt' }, child, linked)] }[name];
  return rows.map((row, index) => ({ ...row, ...changes[index] }));
}

const answers = { created: [answer('linked')], dispatched: [answer('main'), answer('linked')], refused: [answer('main')] };
const context = name => ({ main, linked, marker, turns: name === 'dispatched' ? 2 : 1, answers: answers[name] });

const seenFor = (name, changes, extra = {}) => observations(recorded(name, changes), { ...context(name), ...extra });

test('each scenario reads the answers the guide states out of its recorded rows', () => {
  const common = { version: '2.6.7', created: 'main', childMetadata: 'profile', move: 'accepted', relocated: 'linked',
    correction: 'linked', sameChild: true, continuedAfterRefusal: false };
  const expected = { created: { ...common, verdict: 'accepted', terminal: false, followUp: 'linked', marker: 'linked' },
    dispatched: { ...common, verdict: 'accepted', terminal: false, followUp: 'linked', marker: 'linked' },
    refused: { ...common, verdict: REFUSAL, terminal: true, followUp: 'main', marker: 'main' } };
  for (const name of SCENARIOS) {
    assert.deepEqual(seenFor(name), expected[name], name);
    check(name, seenFor(name));
  }
  assert.equal(report('dispatched', seenFor('dispatched')), 'OpenCode 2.6.7, dispatched: the child ran in the main ' +
    'checkout; carrying the profile; session move accepted; child then in the linked checkout; the correction reached ' +
    'the linked checkout and the check returned accepted; the same session continued; its next turn ran in the linked ' +
    'checkout and read the linked marker');
  assert.equal(report('refused', seenFor('refused')), 'OpenCode 2.6.7, refused: the child ran in the main checkout; ' +
    `carrying the profile; session move accepted; child then in the linked checkout; the correction reached the ` +
    `linked checkout and the check returned ${REFUSAL}; the child took no further turn`);
});

// R4-5: run() prints the report before the check, so a trial the check rejects must not read as a confirmed stop.
test('a refusal the host never confirmed is reported as inconclusive, not as a stop', () => {
  const rows = recorded('refused');
  const upTo = rows.slice(0, -1);
  const read = extra => observations([...upTo, ...extra], context('refused'));
  const tail = seen => report('refused', seen).split('; ').at(-1);
  const confirmed = read([{ settled: { root: 'idle', child: 'idle', again: 'idle' } }]);
  assert.deepEqual([confirmed.terminal, confirmed.continuedAfterRefusal], [true, false]);
  assert.equal(tail(confirmed), 'the child took no further turn');
  // A wait that failed, one that could not name the child, and a trial with no settlement at all.
  for (const extra of [[{ settled: { root: 'idle', child: '404 /ses_child/wait', again: 'idle' } }],
    [{ settled: { root: 'timed out', child: 'idle', again: 'idle' } }],
    [{ settled: { root: 'idle', child: 'unknown', again: 'idle' } }], []]) {
    const seen = read(extra);
    assert.deepEqual([seen.terminal, seen.continuedAfterRefusal], [false, false], JSON.stringify(extra));
    assert.equal(tail(seen), 'no further turn was recorded, but neither session was observed to stop, so nothing follows',
      JSON.stringify(extra));
    assert.throws(() => check('refused', seen), /not observed to a terminal session state/u);
  }
  // A child that continued is still reported as having continued, confirmed or not.
  for (const settled of [{ root: 'idle', child: 'idle', again: 'idle' }, { root: 'idle', child: '404', again: 'idle' }]) {
    const seen = read([{ tool: 'read', input: { path: 'marker.txt' }, sessionID: child, at: at(linked) }, { settled }]);
    assert.equal(seen.continuedAfterRefusal, true, JSON.stringify(settled));
    assert.equal(tail(seen), 'the child still took another turn');
    assert.throws(() => check('refused', seen), /took another turn after the refusal|not observed to a terminal/u);
  }
});

// R1-2: applyChoices returns without error on paths that validate nothing, so a bare return cannot read as acceptance.
test('a correction that returned without running both registration checks is not an acceptance', () => {
  const index = { created: 4, dispatched: 6 };
  // `refused` records a refusal whatever the checks say, so only the accepting scenarios can read as one.
  for (const name of ['created', 'dispatched']) {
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
  for (const name of ['created', 'dispatched']) {
    for (const changes of cases[name]) {
      const seen = seenFor(name, changes);
      assert.equal(seen.sameChild, false, `${name}: ${JSON.stringify(changes)}`);
      assert.throws(() => check(name, seen), /are not the moved session|the check returned/u);
    }
  }
});

// R1-3: the live dispatched scenario answers whether a production child carries the profile at all.
// R2-1: a recorded refusal counts only when the child took no further turn, so the rows that keep its later
// linked-checkout read must fail, however the refusal reads.
test('a child without the coordinator profile must be refused, and the refusal must have stopped the turn', () => {
  assert.deepEqual([null, { coordinatorProfile: 'other' }, { coordinatorProfile: 'fixture' }, profile].map(metadataState),
    ['absent', 'absent', 'partial', 'profile']);
  const bare = seenFor('dispatched', { 2: { metadata: null } });
  assert.equal(bare.childMetadata, 'absent');
  assert.throws(() => check('dispatched', bare), /a child with absent profile metadata was not refused/u);
  const refusal = { dispatch: child, resume: { id: child, at: at(linked) }, checks: [{ valid: true }], refused: REFUSAL };
  // Even with the host reporting both agents stopped, these rows keep the child's later linked read.
  const permitted = observations([...recorded('dispatched', { 2: { metadata: null }, 6: refusal }),
    { settled: { root: 'idle', child: 'idle', again: 'idle' } }], context('dispatched'));
  assert.deepEqual([permitted.childMetadata, permitted.verdict, permitted.terminal, permitted.continuedAfterRefusal],
    ['absent', REFUSAL, true, true]);
  assert.throws(() => check('dispatched', permitted), /the child took another turn after the refusal/u);
  const quiet = recorded('dispatched', { 2: { metadata: null }, 6: refusal }).slice(0, 7);
  const read = rows => observations(rows, { ...context('dispatched'), answers: [answer('main')] });
  // R3-4: silence is only evidence once the host said both agents stopped. The same rows without that evidence,
  // or with a wait that did not reach idle, cannot report the refusal as having stopped the work.
  const unobserved = read(quiet);
  assert.deepEqual([unobserved.childMetadata, unobserved.continuedAfterRefusal, unobserved.terminal],
    ['absent', false, false]);
  assert.throws(() => check('dispatched', unobserved), /the refusal was not observed to a terminal session state/u);
  for (const settled of [{ root: 'idle', child: 'unknown', again: 'idle' }, { root: 'idle', child: 'idle', again: '404' },
    { root: 'timed out', child: 'idle', again: 'idle' }]) {
    const partial = read([...quiet, { settled }]);
    assert.equal(partial.terminal, false, JSON.stringify(settled));
    assert.throws(() => check('dispatched', partial), /not observed to a terminal session state/u);
  }
  const stopped = read([...quiet, { settled: { root: 'idle', child: 'idle', again: 'idle' } }]);
  assert.deepEqual([stopped.childMetadata, stopped.continuedAfterRefusal, stopped.terminal, stopped.marker],
    ['absent', false, true, 'main']);
  check('dispatched', stopped);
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
