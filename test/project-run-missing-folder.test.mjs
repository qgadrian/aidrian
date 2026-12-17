// A project run's driver whose run's folder does not exist at all, as behind a link into a volume that is not mounted:
// the tracker guard names the way out, `aidrian project end RUN` releases that session's own driver mark and records
// nothing, and every other case, a folder that cannot be read or a ledger that names another driver, refuses as before
// (lib/run-driver.mjs missingRunFolder, lib/project-run-gate.mjs endRun, lib/project-report.mjs runWriter).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { baseReader } from '../plugins/aidrian/lib/handoff-guard.mjs';
import { runWriter } from '../plugins/aidrian/lib/project-report.mjs';
import { droveRun, drivesRun, missingRunFolder } from '../plugins/aidrian/lib/run-driver.mjs';
import { markDriver, markFolder, markUnattended, readDriverMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { hookCall } from './hook-call.mjs';
import { DRIVER, OTHER, runFixture } from './project-start-fixture.mjs';

const PRE = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-tracker-pre.mjs');
// Another session that holds a driver mark of the same run, as a continuation does before its first wait.
const CONT = 'abcd1234-0000-4000-8000-00000000c001';
// A session no Human attends whose driver mark names a run that was never made.
const LOOSE = 'abcd1234-0000-4000-8000-00000000c002';
const WRITE = ['mcp__linear__save_comment', { issueId: 'ENG-1', body: 'x' }];

const failing = (code) => () => {
  throw Object.assign(new Error(code), { code });
};

test('missingRunFolder finds a run folder that is not there, and the link that dangles on its way', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-missing-')));
  try {
    const state = path.join(root, 'state');
    mkdirSync(path.join(state, 'runs', 'here'), { recursive: true });
    assert.equal(missingRunFolder(state, 'here'), null, 'a folder that is there');
    assert.deepEqual(missingRunFolder(state, 'gone'), { folder: path.join(state, 'runs', 'gone'), target: null, link: null });
    rmSync(path.join(state, 'runs'), { recursive: true });
    symlinkSync(path.join(root, 'unmounted', 'runs'), path.join(state, 'runs'));
    assert.deepEqual(missingRunFolder(state, 'here'), { folder: path.join(state, 'runs', 'here'), target: path.join(root, 'unmounted', 'runs'), link: path.join(state, 'runs') });
    for (const code of ['EACCES', 'EIO', 'ENOTDIR', 'ELOOP']) assert.equal(missingRunFolder(state, 'here', { stat: failing(code) }), null, code);
    assert.equal(missingRunFolder('relative', 'here'), null);
    assert.equal(missingRunFolder(state, '../here'), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a driver whose run\'s folder does not exist releases its own mark with end, and only then writes the tracker', async (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  const base = baseReader(fx.project);
  const as = (session) => runWriter({ session, env: fx.env, home: fx.home, base });
  const hook = (session, [tool, input]) => hookCall(PRE, { input: JSON.stringify({ cwd: fx.dir, session_id: session, tool_name: tool, tool_input: input }), cwd: fx.dir, env: { ...fx.env, HOME: fx.home } });
  const marks = markFolder(fx.env);
  const bytes = (name) => readFileSync(path.join(marks, name), 'utf8');
  const markFiles = () => readdirSync(marks).filter((name) => !name.startsWith('.')).sort();
  markDriver(CONT, { run: 'launch', root: fx.dir, state: fx.state, env: fx.env });
  assert.equal(as(DRIVER).role, 'driver', 'the ledger names the driver while its folder is there');

  // The runs folder becomes a link into a volume that is not mounted.
  const away = path.join(fx.root, 'runs-away');
  const unmounted = path.join(fx.root, 'unmounted', 'runs');
  renameSync(path.join(fx.state, 'runs'), away);
  symlinkSync(unmounted, path.join(fx.state, 'runs'));
  const held = as(DRIVER);
  assert.equal(held.role, 'held');
  assert.match(held.why, /the run's folder \S+ does not exist: \S+ links to \S+unmounted\/runs, which does not exist/u);
  const refused = await hook(DRIVER, WRITE);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /does not exist: .* Release this session's own driver mark with `aidrian project end launch`, which records nothing in the missing ledger/u);

  // A folder that cannot be read is not a missing one: the end refuses, and the mark stays as it was.
  const before = bytes(`driver.${DRIVER}.json`);
  const unread = fx.cmd(['end', 'launch'], { probe: { stat: failing('EACCES') } });
  assert.equal(unread.exitCode, 1, unread.out.join('\n'));
  assert.equal(bytes(`driver.${DRIVER}.json`), before, 'an unreadable folder releases nothing');

  const others = bytes(`driver.${CONT}.json`);
  const files = markFiles();
  const ended = fx.cmd(['end', 'launch']);
  assert.equal(ended.exitCode, 0, ended.err.join('\n'));
  assert.deepEqual(ended.out, [`end: the run's folder ${path.join(fx.state, 'runs', 'launch')} does not exist: ${path.join(fx.state, 'runs')} links to ${unmounted}, which does not exist; this session's driver mark for the run launch is released, and the run's ledger records nothing`]);
  assert.equal(readDriverMark(DRIVER, { env: fx.env, home: fx.home }).released, true);
  assert.deepEqual(markFiles(), files, 'no mark is added or removed');
  assert.equal(bytes(`driver.${CONT}.json`), others, 'another session\'s mark is untouched');
  assert.equal(as(DRIVER), null, 'the released driver writes as an attended session');
  assert.equal((await hook(DRIVER, WRITE)).status, 0, 'and the tracker guard lets its write through');
  assert.equal((await hook(OTHER, WRITE)).status, 0);
  assert.equal(drivesRun(DRIVER, { env: fx.env, home: fx.home }), false);
  assert.equal(droveRun(DRIVER, { env: fx.env, home: fx.home }), true, 'it is still a session that drove a run, for the sign-off hold');
  assert.equal(as(CONT).role, 'held', 'another session\'s driver mark still holds it');
  assert.equal((await hook(CONT, WRITE)).status, 2);

  // The volume comes back: the ledger decides again, and the run's driver is held to its run once more.
  unlinkSync(path.join(fx.state, 'runs'));
  renameSync(away, path.join(fx.state, 'runs'));
  assert.equal(as(DRIVER).role, 'driver');
  assert.equal((await hook(DRIVER, WRITE)).status, 2);
  // A ledger that names another driver refuses the end as before, and releases nothing.
  const cont = bytes(`driver.${CONT}.json`);
  const notDriver = fx.cmd(['end', 'launch'], { session: CONT });
  assert.equal(notDriver.exitCode, 1);
  assert.doesNotMatch(notDriver.err.join('\n'), /released/u);
  assert.equal(bytes(`driver.${CONT}.json`), cont);
  assert.equal(fx.rows().some((row) => row.event === 'end'), false, 'no end row');
});

test('a run folder never made releases the driver mark of a session no Human attends, and leaves its unattended mark', async (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  const marks = markFolder(fx.env);
  markUnattended(LOOSE, { root: fx.dir, env: fx.env });
  markDriver(LOOSE, { run: 'gone', root: fx.dir, state: fx.state, env: fx.env });
  const unattended = readFileSync(path.join(marks, `${LOOSE}.json`), 'utf8');
  const as = () => runWriter({ session: LOOSE, env: fx.env, home: fx.home, base: baseReader(fx.project) });
  assert.match(as().why, /the run's folder \S+gone does not exist, so no/u);
  // Another run's name is not the mark's run: nothing is released.
  assert.equal(fx.cmd(['end', 'launch'], { session: LOOSE }).exitCode, 1);
  assert.equal(readDriverMark(LOOSE, { env: fx.env, home: fx.home }).released, undefined);
  const ended = fx.cmd(['end', 'gone'], { session: LOOSE });
  assert.equal(ended.exitCode, 0, ended.err.join('\n'));
  assert.match(ended.out[0], /^end: the run's folder \S+gone does not exist; this session's driver mark for the run gone is released/u);
  assert.equal(readFileSync(path.join(marks, `${LOOSE}.json`), 'utf8'), unattended, 'its unattended mark is untouched');
  assert.equal(as().role, 'unattended', 'held as a session no Human attends, as before the run');
  assert.equal(fx.run().problem, undefined, 'the run in the state folder is untouched');
});
