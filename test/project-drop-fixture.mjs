// The persisted first attempt shared by stop-action and direct feedback. Neither needs a checkout or
// a host. Keep launch policy, permissions and lifecycle on runFixture's real project start.
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { isStartClaimId, readFrom, readStarted } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { appendToRun, issueBranch } from '../plugins/aidrian/lib/project-run.mjs';
import { guardedFeedback } from '../plugins/aidrian/lib/project-run-gate.mjs';
import { driverOf, isStartRow, issueChain, latestStart, timeOf } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { attemptFolder } from '../plugins/aidrian/lib/project-start.mjs';
import { startHeld } from '../plugins/aidrian/lib/session-start-gate.mjs';
import { readDriverMark, readUnattendedMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { DRIVER, OTHER, runFixture, STARTED } from './project-start-fixture.mjs';

const KEY = 'ENG-1';
const NAME = 'launch · ENG-1 · 1';
const BRANCH = 'feat/eng-1-export';

function paths(fx) {
  const folder = attemptFolder(fx.state, 'launch', KEY, 1);
  const guarded = [path.join(fx.state, 'product-feedback'), path.join(fx.state, 'audits'), path.join(fx.home, '.local/state/aidrian/feedback-folders')];
  return { folder, work: path.join(folder, 'work'), drop: path.join(folder, 'drop'), guarded };
}

function assertFolders(fx, { folder, work, drop, guarded }) {
  for (const dir of [fx.dir, fx.state, folder, work, drop, ...guarded]) {
    assert.ok(dir.startsWith(`${fx.root}${path.sep}`));
    assert.ok(lstatSync(dir).isDirectory(), dir);
    assert.equal(realpathSync(dir), dir);
  }
}

function observe(fx) {
  const found = fx.run();
  assert.ifError(found.problem);
  const { session } = STARTED[0];
  const { env, home, store } = fx;
  return {
    found,
    driver: readDriverMark(DRIVER, { env, home }),
    childDriver: readDriverMark(session, { env, home }),
    record: readStarted(store, DRIVER),
    floor: readFrom(store, session),
    mark: readUnattendedMark(session, { env, home }),
    chain: issueChain(store, found.rows[2]),
  };
}

// Check the raw sequence first: latestStart collapses both writes and issueBranch can use the snapshot.
function assertLedger(found, { work, drop }, claim) {
  const { rows, init } = found;
  assert.deepEqual([init.event, init.run, init.session], ['init', 'launch', DRIVER]);
  assert.deepEqual(init.repository, { host: 'github.com', owner: 'acme', name: 'widgets' }, 'pinned repository');
  assert.equal(driverOf(found).session, DRIVER);
  assert.equal(found.snapshot.issues.find((issue) => issue.key === KEY)?.branch, BRANCH);
  assert.deepEqual(rows.map((row) => row.event), ['start', 'issue', 'start'], 'running transition');
  const [ahead, issue, start] = rows;
  assert.deepEqual([issue.key, issue.state], [KEY, 'running']);
  assert.equal(found.states.get(KEY)?.state, 'running');
  assert.ok(Number.isFinite(timeOf(issue)));
  assert.ok(isStartClaimId(ahead.claimId), 'reservation claim');
  assert.equal(start.claimId, ahead.claimId, 'linked claim');
  if (claim !== undefined) assert.equal(ahead.claimId, claim, 'intent claim');
  for (const row of [ahead, start]) {
    assert.ok(isStartRow(row));
    assert.deepEqual([row.key, row.attempt, row.session, row.name], [KEY, 1, DRIVER, NAME]);
    assert.equal(row.branch, BRANCH, 'explicit branch');
    assert.equal(row.cwd, work, 'work path');
    assert.equal(row.drop, drop, 'drop path');
  }
  assert.deepEqual([ahead.outcome, ahead.pending], ['uncertain', true]);
  assert.equal(start.outcome, 'started');
  assert.ok(!Object.hasOwn(start, 'pending'));
  assert.deepEqual({ id: start.id, session: start.child }, STARTED[0], 'started child');
  assert.equal(latestStart(found, KEY), start);
  assert.equal(issueBranch(found, KEY), BRANCH);
}

function assertDrop({ found, driver, childDriver, record, floor, mark, chain }, fx, place, claim) {
  assertLedger(found, place, claim);
  assert.equal(found.init.main, fx.dir);
  assert.deepEqual(driver, { run: 'launch', root: fx.dir, state: fx.state }, 'driver mark');
  assert.equal(childDriver, null, 'child has no driver mark');
  assert.ok(record, 'start record');
  assert.deepEqual(record.project, { run: 'launch', issue: KEY, attempt: 1 }, 'record issue');
  assert.deepEqual([record.id, record.session, record.cwd, record.name], [STARTED[0].id, STARTED[0].session, place.work, NAME], 'recorded child');
  assert.deepEqual([record.slug, record.chain, record.brief, record.sha256, record.mode], ['project-launch', 0, null, null, 'acceptEdits']);
  assert.deepEqual(floor, { slug: 'project-launch', chain: 0, brief: null, route: 'background', at: record.at }, 'background floor');
  assert.ok(mark, 'unattended mark');
  assert.deepEqual([mark.root, mark.cwd, mark.project, mark.issue], [fx.dir, place.work, 'launch', KEY], 'marked issue');
  assert.deepEqual(chain, { complete: true, chain: [STARTED[0]] }, 'complete chain');
}

// Only copies of observations change. Each must fail for that fact, not a later consequence.
function controlsFor(seen, fx, place, claim) {
  const rejects = (message, change) => {
    const copy = structuredClone(seen);
    change(copy);
    assert.throws(() => assertDrop(copy, fx, place, claim), { code: 'ERR_ASSERTION', message });
  };
  rejects(/^reservation claim/u, ({ found }) => delete found.rows[0].claimId);
  const otherClaim = claim === '0'.repeat(32) ? '1'.repeat(32) : '0'.repeat(32);
  rejects(/^linked claim/u, ({ found }) => { found.rows[2].claimId = otherClaim; });
  rejects(/^running transition/u, ({ found }) => found.rows.splice(1, 1));
  for (const index of [0, 2]) rejects(/^explicit branch/u, ({ found }) => delete found.rows[index].branch);
  rejects(/^pinned repository/u, ({ found }) => { found.init.repository.owner = 'other'; });
  rejects(/^started child/u, ({ found }) => { found.rows[2].child = OTHER; });
  rejects(/^work path/u, ({ found }) => { found.rows[0].cwd = place.drop; });
  rejects(/^drop path/u, ({ found }) => { found.rows[2].drop = place.work; });
  rejects(/^driver mark/u, (copy) => { copy.driver = null; });
  rejects(/^child has no driver mark/u, (copy) => { copy.childDriver = copy.driver; });
  rejects(/^start record/u, (copy) => { copy.record = null; });
  rejects(/^recorded child/u, ({ record }) => { record.session = OTHER; });
  rejects(/^record issue/u, ({ record }) => { record.project.issue = 'ENG-2'; });
  rejects(/^background floor/u, (copy) => { copy.floor = null; });
  rejects(/^unattended mark/u, (copy) => { copy.mark = null; });
  rejects(/^marked issue/u, ({ mark }) => { mark.issue = 'ENG-2'; });
  rejects(/^complete chain/u, ({ chain }) => { chain.complete = false; });
}

export function assertFullDrop(fx) {
  const place = paths(fx);
  assertFolders(fx, place);
  const seen = observe(fx);
  assertDrop(seen, fx, place);
  assert.deepEqual(fx.claude.starts().map(({ cwd }) => cwd), [place.work]);
  assert.ok(lstatSync(path.join(place.folder, 'git')).isDirectory());
  assert.ok(lstatSync(path.join(place.work, '.git')).isFile());
  assert.equal(seen.mark.confine, 'passed');
}

function append(fx, before, rows) {
  const written = appendToRun(fx.state, 'launch', (fresh) => {
    assert.equal(driverOf(fresh).session, DRIVER);
    assert.deepEqual(fresh.rows, before, 'the reservation still belongs to this start');
    return { rows };
  });
  assert.ifError(written.problem);
  assert.deepEqual(written.rows, rows);
  return true;
}

function holdIssue(fx, { work, drop }) {
  const child = { ...STARTED[0] };
  const base = { event: 'start', key: KEY, attempt: 1, session: DRIVER, name: NAME, cwd: work, drop, branch: BRANCH };
  const calls = [];
  let reservation;
  const result = startHeld({
    session: DRIVER, store: fx.store, env: fx.env, root: fx.dir, now: Date.now(),
    floor: { slug: 'project-launch', chain: 0, brief: null, route: 'background' },
    record: { slug: 'project-launch', chain: 0, brief: null, sha256: null, project: { run: 'launch', issue: KEY, attempt: 1 } },
    tags: { project: 'launch', issue: KEY },
    intent: ({ claimId }) => {
      if (!isStartClaimId(claimId)) return false;
      base.claimId = claimId;
      const at = new Date().toISOString();
      reservation = [{ ...base, at, outcome: 'uncertain', pending: true }, { event: 'issue', key: KEY, state: 'running', at }];
      return append(fx, [], reservation);
    },
    launch: (hold, identify) => {
      const held = hold({ cwd: work, known: [DRIVER] });
      calls.push(['hold', held]);
      if (held !== true) return { problem: 'hold failed' };
      const identified = identify(child);
      calls.push(['identify', identified]);
      if (identified !== true) return { problem: 'identify failed' };
      return { ...child, name: NAME, cwd: work, mode: 'acceptEdits' };
    },
  });
  // The gate catches callback failures and can file markers even without identify.
  assert.deepEqual(calls, [['hold', true], ['identify', true]]);
  assert.equal(result.intended, true);
  assert.equal(result.outcome, 'started');
  assert.equal(result.cleanup, undefined);
  assert.ok(isStartClaimId(base.claimId));
  const { id, session } = result.marker;
  append(fx, reservation, [{ ...base, at: new Date().toISOString(), outcome: 'started', id, child: session }]);
  return base.claimId;
}

function runningDrop(t, controls) {
  const fx = runFixture(t);
  const place = paths(fx);
  for (const dir of [place.work, place.drop]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  assert.deepEqual(guardedFeedback(fx.state, { env: fx.env }), { folders: place.guarded });
  assertFolders(fx, place);
  const claim = holdIssue(fx, place);
  const seen = observe(fx);
  assertDrop(seen, fx, place, claim);
  if (controls) controlsFor(seen, fx, place, claim);
  const assertNoLaunch = () => {
    assert.deepEqual(fx.claude.calls, []);
    assert.deepEqual(fx.claude.starts(), []);
    assertFolders(fx, place);
    assert.deepEqual(readdirSync(place.folder).sort(), ['drop', 'work']);
    assert.deepEqual(readdirSync(place.work), []);
    const mark = readUnattendedMark(STARTED[0].session, { env: fx.env, home: fx.home });
    assert.deepEqual(mark, { root: fx.dir, cwd: place.work, project: 'launch', issue: KEY });
    assert.equal(readDriverMark(STARTED[0].session, { env: fx.env, home: fx.home }), null);
  };
  assertNoLaunch();
  return { fx, assertNoLaunch };
}

export function stopDrop(t, { controls = false } = {}) {
  const { fx, assertNoLaunch } = runningDrop(t, controls);
  const cmd = (args, options) => {
    const command = ['stop-action', 'launch', KEY];
    if (args.length === 4) command.push('--catch-up');
    assert.deepEqual(args, command, 'stop command');
    assert.deepEqual(Reflect.ownKeys(options).sort(), ['autoMerge', 'forge', 'session'], 'stop options');
    const { session, forge, autoMerge } = options;
    assert.equal(session, STARTED[0].session, 'stop session');
    assert.equal(typeof forge?.mergeState, 'function');
    assert.equal(typeof autoMerge, 'function');
    const result = fx.cmd(command, { session, forge, autoMerge });
    assertNoLaunch();
    return result;
  };
  return { root: fx.root, rows: fx.rows, forge: fx.forge, cmd };
}

export function feedbackDrop(t, { controls = false } = {}) {
  const { fx, assertNoLaunch } = runningDrop(t, controls);
  const { project, state, env, run, rows, forge, committed, serveConfig } = fx;
  return { project, state, env, run, rows, forge, committed, serveConfig, assertNoLaunch };
}
