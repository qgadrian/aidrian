// A project run's driver whose run's folder does not exist at all, as behind a link into a volume that is not mounted:
// the tracker guard names the way out, `aidrian project release-mark RUN` releases that session's own driver mark and
// records nothing, `aidrian project end RUN` never releases one, and every other case, a folder that cannot be read or a
// ledger that names another driver, refuses as before (lib/run-driver.mjs missingRunFolder, lib/project-run-gate.mjs
// releaseMark and endRun, lib/project-report.mjs runWriter).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs, { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CONFIG_ERROR } from '../plugins/aidrian/lib/config.mjs';
import { baseReader, continueStoreWriteDenial, projectRunWriteDenial } from '../plugins/aidrian/lib/handoff-guard.mjs';
import { runWriter } from '../plugins/aidrian/lib/project-report.mjs';
import { driverHold, droveRun, drivesRun, missingRunFolder, trackerReleased } from '../plugins/aidrian/lib/run-driver.mjs';
import { markDriver, markFolder, markUnattended, readDriverMark } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { hookCall } from './hook-call.mjs';
import { DRIVER, OTHER, runFixture } from './project-start-fixture.mjs';

const PRE = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-tracker-pre.mjs');
// Another session that holds a driver mark of the same run, as a continuation does before its first wait.
const CONT = 'abcd1234-0000-4000-8000-00000000c001';
// A session no Human attends whose driver mark names a run that was never made.
const LOOSE = 'abcd1234-0000-4000-8000-00000000c002';
// A session whose driver mark names a run of the same name, `launch`, in another project's state folder.
const ELSEWHERE = 'abcd1234-0000-4000-8000-00000000c003';
const WRITE = ['mcp__linear__save_comment', { issueId: 'ENG-1', body: 'x' }];

const failing = (code) => () => {
  throw Object.assign(new Error(code), { code });
};
const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
// A stat whose first read finds nothing, after `then()` runs, and whose later reads are the real ones: a volume that
// mounts again, or a file that changes, between the first read and the next.
const missedOnce = (then = () => {}) => {
  let first = true;
  return (at) => {
    if (!first) return statSync(at);
    first = false;
    then(at);
    throw enoent();
  };
};

test('missingRunFolder finds a run folder that is not there, and the link that dangles on its way', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-missing-')));
  try {
    const state = path.join(root, 'state');
    mkdirSync(path.join(state, 'runs', 'here'), { recursive: true });
    assert.equal(missingRunFolder(state, 'here'), null, 'a folder that is there');
    // The first read misses the folder, and the walk then finds every part there, the folder too: it is not missing.
    assert.equal(missingRunFolder(state, 'here', { stat: missedOnce() }), null, 'a folder that appears during the probe');
    assert.deepEqual(missingRunFolder(state, 'gone'), { folder: path.join(state, 'runs', 'gone'), target: null, link: null });
    rmSync(path.join(state, 'runs'), { recursive: true });
    symlinkSync(path.join(root, 'unmounted', 'runs'), path.join(state, 'runs'));
    assert.deepEqual(missingRunFolder(state, 'here'), { folder: path.join(state, 'runs', 'here'), target: path.join(root, 'unmounted', 'runs'), link: path.join(state, 'runs') });
    // The link dangles when it is read, and its target mounts before the walk reads the link again: not missing.
    const mounting = (at) => {
      const target = readlinkSync(at);
      mkdirSync(path.join(root, 'unmounted', 'runs', 'here'), { recursive: true });
      return target;
    };
    assert.equal(missingRunFolder(state, 'here', { readlink: mounting }), null, 'a link whose target mounts while it is read');
    rmSync(path.join(root, 'unmounted'), { recursive: true });
    for (const code of ['EACCES', 'EIO', 'ENOTDIR', 'ELOOP']) assert.equal(missingRunFolder(state, 'here', { stat: failing(code) }), null, code);
    // The first read finds the folder absent, and a later read of the walk fails another way: not a missing folder.
    const then = (code) => {
      let calls = 0;
      return (at) => {
        calls += 1;
        throw Object.assign(new Error(calls === 1 ? 'ENOENT' : code), { code: calls === 1 ? 'ENOENT' : code, at });
      };
    };
    for (const code of ['EACCES', 'EIO']) {
      assert.equal(missingRunFolder(state, 'here', { stat: then(code) }), null, `the link's own read fails with ${code}`);
      assert.equal(missingRunFolder(state, 'here', { lstat: failing(code) }), null, `a part's read fails with ${code}`);
      assert.equal(missingRunFolder(state, 'here', { readlink: failing(code) }), null, `the link's target cannot be read: ${code}`);
    }
    assert.equal(missingRunFolder(state, 'here', { lstat: failing('ENOTDIR') }), null, 'a part that is no longer a folder');
    assert.equal(missingRunFolder('relative', 'here'), null);
    assert.equal(missingRunFolder(state, '../here'), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a driver whose run\'s folder does not exist releases its own mark with release-mark, and only then writes the tracker', async (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  const base = baseReader(fx.project);
  const as = (session) => runWriter({ session, env: fx.env, home: fx.home, base });
  const hook = (session, [tool, input]) => hookCall(PRE, { input: JSON.stringify({ cwd: fx.dir, session_id: session, tool_name: tool, tool_input: input }), cwd: fx.dir, env: { ...fx.env, HOME: fx.home } });
  const marks = markFolder(fx.env);
  const bytes = (name) => readFileSync(path.join(marks, name), 'utf8');
  const markFiles = () => readdirSync(marks).filter((name) => !name.startsWith('.')).sort();
  markDriver(CONT, { run: 'launch', root: fx.dir, state: fx.state, env: fx.env });
  assert.equal(as(DRIVER).role, 'driver', 'the ledger names the driver while its folder is there');
  // A folder the first read misses and the walk finds is there: no release, and the refusal says the ledger decides.
  const contMark = bytes(`driver.${CONT}.json`);
  const appeared = fx.cmd(['release-mark', 'launch'], { session: CONT, probe: { stat: missedOnce() } });
  assert.equal(appeared.exitCode, 1, appeared.out.join('\n'));
  assert.match(appeared.err.join('\n'), /^aidrian project release-mark: the run's folder \S+ is there or cannot be read, so its ledger decides/u);
  assert.equal(bytes(`driver.${CONT}.json`), contMark, 'a folder that is there releases nothing');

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
  // The runs folder and the continuation store stay guarded from the driver, during the outage and after its release:
  // they come back with the volume, and the harness trusts what it finds there.
  const guarded = (label) => {
    const drives = () => drivesRun(DRIVER, { env: fx.env, home: fx.home });
    const write = (file) => ({ session_id: DRIVER, cwd: fx.dir, tool_name: 'Write', tool_input: { file_path: file, content: '{}' } });
    const ledger = projectRunWriteDenial(write(path.join(fx.state, 'runs', 'launch', 'ledger.jsonl')), fx.project, fx.config, () => fx.state, { drives, base });
    assert.match(ledger?.reason ?? '', /the folder of the project runs/u, `${label}: the runs folder`);
    const store = continueStoreWriteDenial(write(path.join(fx.state, 'handoffs', '.continue', `started-${DRIVER}.json`)), fx.project, fx.config, () => fx.state, { drives, base });
    assert.match(store?.reason ?? '', /the handoff continuation store/u, `${label}: the continuation store`);
    assert.notEqual(driverHold(DRIVER, { env: fx.env, home: fx.home }), null, `${label}: the merge guard's hold`);
  };
  guarded('during the outage');
  assert.equal(trackerReleased(DRIVER, { env: fx.env, home: fx.home }), false, 'no release before the end');
  assert.match(refused.stderr, /does not exist: .* Release this session's own driver mark with `aidrian project release-mark launch`, which records nothing in the missing ledger/u);

  // `end` never releases the mark: it refuses, names the release, and changes nothing.
  const marked = bytes(`driver.${DRIVER}.json`);
  const endMissing = fx.cmd(['end', 'launch']);
  assert.equal(endMissing.exitCode, 1, endMissing.out.join('\n'));
  assert.match(endMissing.err.join('\n'), /^aidrian project end: .*; this session's driver mark names the run launch, whose folder \S+ does not exist: `aidrian project release-mark launch` releases that mark, and ends nothing/u);
  assert.equal(bytes(`driver.${DRIVER}.json`), marked, 'end releases nothing');

  // A folder that cannot be read is not a missing one: the release refuses, and the mark stays as it was.
  const before = bytes(`driver.${DRIVER}.json`);
  const unread = fx.cmd(['release-mark', 'launch'], { probe: { stat: failing('EACCES') } });
  assert.equal(unread.exitCode, 1, unread.out.join('\n'));
  assert.equal(bytes(`driver.${DRIVER}.json`), before, 'an unreadable folder releases nothing');

  const others = bytes(`driver.${CONT}.json`);
  const files = markFiles();
  const ended = fx.cmd(['release-mark', 'launch']);
  assert.equal(ended.exitCode, 0, ended.err.join('\n'));
  assert.deepEqual(ended.out, [`release-mark: the run's folder ${path.join(fx.state, 'runs', 'launch')} does not exist: ${path.join(fx.state, 'runs')} links to ${unmounted}, which does not exist; this session's driver mark for the run launch is released, and the run's ledger records nothing`]);
  assert.equal(readDriverMark(DRIVER, { env: fx.env, home: fx.home }).released, true);
  assert.deepEqual(markFiles(), files, 'no mark is added or removed');
  assert.equal(bytes(`driver.${CONT}.json`), others, 'another session\'s mark is untouched');
  assert.equal(as(DRIVER).role, 'unattended', 'the released driver writes as a session no Human attends, outside a run');
  assert.equal((await hook(DRIVER, WRITE)).status, 0, 'and the tracker guard lets its write through');
  assert.equal((await hook(OTHER, WRITE)).status, 0);
  assert.equal(trackerReleased(DRIVER, { env: fx.env, home: fx.home }), true);
  assert.equal(drivesRun(DRIVER, { env: fx.env, home: fx.home }), true, 'the release lifts the tracker hold alone');
  guarded('after the release');
  assert.equal(droveRun(DRIVER, { env: fx.env, home: fx.home }), true, 'it is still a session that drove a run, for the sign-off hold');
  assert.equal(as(CONT).role, 'held', 'another session\'s driver mark still holds it');
  assert.equal((await hook(CONT, WRITE)).status, 2);

  // The volume comes back: the ledger decides again, and the run's driver is held to its run once more.
  unlinkSync(path.join(fx.state, 'runs'));
  renameSync(away, path.join(fx.state, 'runs'));
  assert.equal(as(DRIVER).role, 'driver');
  assert.equal(trackerReleased(DRIVER, { env: fx.env, home: fx.home }), false, 'the release holds only while the folder is missing');
  assert.equal(trackerReleased(DRIVER, { env: fx.env, home: fx.home, probe: { stat: missedOnce() } }), false, 'nor when only the first read misses it');
  assert.equal((await hook(DRIVER, WRITE)).status, 2);
  // A ledger that names another driver refuses the end as before, and releases nothing; so does the release, whose
  // run's folder is there.
  const cont = bytes(`driver.${CONT}.json`);
  const notDriver = fx.cmd(['end', 'launch'], { session: CONT });
  assert.equal(notDriver.exitCode, 1);
  assert.match(notDriver.err.join('\n'), /this session is not the driver/u);
  assert.doesNotMatch(notDriver.err.join('\n'), /release-mark/u, 'a mark whose folder is there is not named for release');
  assert.equal(fx.cmd(['release-mark', 'launch'], { session: CONT }).exitCode, 1);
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
  const another = fx.cmd(['release-mark', 'launch'], { session: LOOSE });
  assert.equal(another.exitCode, 1);
  assert.match(another.err.join('\n'), /^aidrian project release-mark: this session's driver mark names the run gone, not launch; nothing is released/u);
  // `end` of the marked run refuses with its missing ledger, names the release, and releases nothing.
  const endGone = fx.cmd(['end', 'gone'], { session: LOOSE });
  assert.equal(endGone.exitCode, 1);
  assert.match(endGone.err.join('\n'), /`aidrian project release-mark gone` releases that mark, and ends nothing/u);
  assert.equal(readDriverMark(LOOSE, { env: fx.env, home: fx.home }).released, undefined);
  // A session with no driver mark, and a command with no session, have nothing to release.
  assert.match(fx.cmd(['release-mark', 'gone'], { session: CONT }).err.join('\n'), /this session holds no driver mark; nothing is released/u);
  const { CLAUDE_CODE_SESSION_ID: _, ...bare } = fx.env;
  assert.match(fx.cmd(['release-mark', 'gone'], { env: bare }).err.join('\n'), /names no session/u);
  assert.match(fx.cmd(['release-mark', 'gone', '--project', fx.dir], { session: LOOSE }).err.join('\n'), /takes no --project/u);
  const ended = fx.cmd(['release-mark', 'gone'], { session: LOOSE });
  assert.equal(ended.exitCode, 0, ended.err.join('\n'));
  assert.match(ended.out[0], /^release-mark: the run's folder \S+gone does not exist; this session's driver mark for the run gone is released/u);
  assert.equal(readFileSync(path.join(marks, `${LOOSE}.json`), 'utf8'), unattended, 'its unattended mark is untouched');
  assert.equal(as().role, 'unattended', 'held as a session no Human attends, as before the run');
  assert.equal(fx.run().problem, undefined, 'the run in the state folder is untouched');
});

test('release-mark routes a driver mark to its own state folder, and end of a readable run of the same name stays its driver\'s', (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  // Another project, whose state folder holds no run `launch`: its folder is missing there, while the command's project
  // has a readable run `launch` this session does not drive.
  const other = path.join(fx.root, 'other-project');
  const otherState = path.join(fx.root, 'other-state');
  mkdirSync(other, { recursive: true });
  mkdirSync(path.join(otherState, 'runs'), { recursive: true });
  markDriver(ELSEWHERE, { run: 'launch', root: other, state: otherState, env: fx.env });
  const rows = fx.rows().length;
  // The end runs on the command's own project, whose ledger names another driver: refused, and nothing changes.
  const notDriver = fx.cmd(['end', 'launch'], { session: ELSEWHERE });
  assert.equal(notDriver.exitCode, 1, notDriver.out.join('\n'));
  assert.match(notDriver.err.join('\n'), /this session is not the driver.*`aidrian project release-mark launch` releases that mark, and ends nothing/u);
  assert.equal(readDriverMark(ELSEWHERE, { env: fx.env, home: fx.home }).released, undefined);
  const ended = fx.cmd(['release-mark', 'launch'], { session: ELSEWHERE });
  assert.equal(ended.exitCode, 0, ended.err.join('\n'));
  assert.match(ended.out[0], new RegExp(`^release-mark: the run's folder ${path.join(otherState, 'runs', 'launch')} does not exist; this session's driver mark for the run launch is released`, 'u'));
  assert.equal(readDriverMark(ELSEWHERE, { env: fx.env, home: fx.home }).released, true);
  assert.equal(fx.rows().length, rows, 'the readable run of the same name records nothing');
  assert.equal(readDriverMark(DRIVER, { env: fx.env, home: fx.home }).released, undefined, 'its driver\'s mark is untouched');
});

test('release-mark releases the copy of the driver mark it checked, and never a copy in a later mark folder', { skip: process.getuid?.() === 0 && `${SKIP_REQUIRES}a non-root user, since root writes a folder of mode 0500` }, (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  // The environment's mark folder is read first; the user's own, under the home folder, second.
  const first = path.join(fx.root, 'xdg');
  const env = { ...fx.as(LOOSE), XDG_STATE_HOME: first };
  const effective = markFolder(env);
  const later = markFolder(fx.env);
  const name = `driver.${LOOSE}.json`;
  const mark = { role: 'driver', run: 'gone', root: fx.dir, state: fx.state, at: 1 };
  const put = (folder, value) => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(folder, name), `${JSON.stringify(value)}\n`, { mode: 0o600 });
  };
  const read = (folder) => JSON.parse(readFileSync(path.join(folder, name), 'utf8'));
  const release = () => fx.cmd(['release-mark', 'gone'], { session: LOOSE, env });

  // A later copy that names another state folder is not the mark that was checked: it stays as it was.
  put(effective, mark);
  put(later, { ...mark, state: path.join(fx.root, 'another-state') });
  assert.equal(release().exitCode, 0);
  assert.equal(read(effective).released?.why.includes('gone'), true);
  assert.equal(read(later).released, undefined, 'a copy of another state folder is not released');

  // A later copy that names the same run, project, and state, whose folder is missing too, is not the mark the hooks
  // read: it stays as it was.
  put(effective, mark);
  put(later, mark);
  assert.equal(release().exitCode, 0);
  assert.equal(read(effective).released?.why.includes('gone'), true);
  assert.deepEqual(read(later), mark, 'a later copy of the same run is not released');

  // The copy that was checked cannot be rewritten: the release refuses, and no later copy stands in for it.
  put(effective, mark);
  put(later, mark);
  chmodSync(effective, 0o500);
  let refused;
  try {
    refused = release();
  } finally {
    chmodSync(effective, 0o700);
  }
  assert.equal(refused.exitCode, 1, refused.out.join('\n'));
  assert.match(refused.err.join('\n'), /was not released: the driver mark \S+ could not be rewritten/u);
  assert.equal(read(effective).released, undefined);
  assert.equal(read(later).released, undefined, 'the later copy is untouched');

  // The checked copy changed to another run's state folder before the release: refused, and nothing written.
  put(effective, mark);
  put(later, mark);
  assert.equal(fx.cmd(['release-mark', 'gone'], { session: LOOSE, env, probe: { stat: (at) => {
    if (at.endsWith(path.join('runs', 'gone'))) put(effective, { ...mark, state: path.join(fx.root, 'moved') });
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  } } }).exitCode, 1);
  assert.equal(read(later).released, undefined, 'no copy is released once the checked one changed');

  // The checked copy's mark folder goes away while the run's folder is probed: the release refuses, and the copy in the
  // later folder never stands in for it.
  const gone = `${effective}-away`;
  put(effective, mark);
  put(later, mark);
  const vanished = fx.cmd(['release-mark', 'gone'], { session: LOOSE, env, probe: { stat: missedOnce(() => renameSync(effective, gone)) } });
  renameSync(gone, effective);
  assert.equal(vanished.exitCode, 1, vanished.out.join('\n'));
  assert.match(vanished.err.join('\n'), /was not released: the driver mark \S+ is no longer the copy that was checked/u);
  assert.equal(read(effective).released, undefined);
  assert.equal(read(later).released, undefined, 'the later copy is not promoted to the checked one');

  // The checked copy is replaced in place by a file of the same bytes, another file: the release refuses.
  put(effective, mark);
  put(later, mark);
  const file = path.join(effective, name);
  const replace = () => {
    const before = lstatSync(file).ino;
    writeFileSync(`${file}.new`, readFileSync(file), { mode: 0o600 });
    renameSync(`${file}.new`, file);
    assert.notEqual(lstatSync(file).ino, before, 'the replacement is another file');
  };
  const replaced = fx.cmd(['release-mark', 'gone'], { session: LOOSE, env, probe: { stat: missedOnce(replace) } });
  assert.equal(replaced.exitCode, 1, replaced.out.join('\n'));
  assert.match(replaced.err.join('\n'), /is no longer the copy that was checked/u);
  assert.equal(read(effective).released, undefined);
  assert.equal(read(later).released, undefined);

  // The run's folder appears between the probe and the release: the release asks again, and refuses.
  put(effective, mark);
  put(later, mark);
  const runFolder = path.join(fx.state, 'runs', 'gone');
  let made = false;
  const lstat = (at) => {
    try {
      return lstatSync(at);
    } catch (error) {
      if (at === runFolder && !made) {
        made = true;
        mkdirSync(runFolder);
      }
      throw error;
    }
  };
  let back;
  try {
    back = fx.cmd(['release-mark', 'gone'], { session: LOOSE, env, probe: { lstat } });
  } finally {
    rmSync(runFolder, { recursive: true, force: true });
  }
  assert.equal(made, true);
  assert.equal(back.exitCode, 1, back.out.join('\n'));
  assert.match(back.err.join('\n'), /was not released: the run's folder of the driver mark \S+ is there again/u);
  assert.equal(read(effective).released, undefined);
  assert.equal(read(later).released, undefined);
});

test('release-mark never overwrites a driver mark refreshed while the release asks for the run\'s folder again, nor leaves a file aside', (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  const env = { ...fx.as(LOOSE), XDG_STATE_HOME: path.join(fx.root, 'xdg') };
  const effective = markFolder(env);
  const later = markFolder(fx.env);
  const name = `driver.${LOOSE}.json`;
  const mark = { role: 'driver', run: 'gone', root: fx.dir, state: fx.state, at: 1 };
  // The session drives another run by now: a later command refreshed its mark.
  const refreshed = { ...mark, run: 'next', at: 2 };
  const put = (folder, value) => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(folder, name), `${JSON.stringify(value)}\n`, { mode: 0o600 });
  };
  const read = (folder) => JSON.parse(readFileSync(path.join(folder, name), 'utf8'));
  const runFolder = path.join(fx.state, 'runs', 'gone');
  // A stat of the run's folder that finds it missing each time, and on its read number `at` writes `value` as the mark in
  // `folder`: read 1 is the release's own check, read 2 the release's probe before it reads the checked copy again.
  const refreshOn = (at, folder, value = refreshed) => {
    let reads = 0;
    return (file) => {
      if (file !== runFolder) return statSync(file);
      reads += 1;
      if (reads === at) put(folder, value);
      throw enoent();
    };
  };

  put(effective, mark);
  put(later, mark);
  const checked = fx.cmd(['release-mark', 'gone'], { session: LOOSE, env, probe: { stat: refreshOn(2, effective) } });
  assert.equal(checked.exitCode, 1, checked.out.join('\n'));
  assert.match(checked.err.join('\n'), /was not released: the driver mark \S+ is no longer the copy that was checked/u);
  assert.deepEqual(read(effective), refreshed, 'the refreshed mark is intact');
  assert.equal(read(later).released, undefined, 'no copy is released once the checked one changed');

  // A start or wait refreshes the later copy for the same run, checkout, and state while the release probes: it is not
  // the checked copy, so it stays as the refresh wrote it, unreleased.
  const same = { ...mark, at: 3 };
  put(effective, mark);
  put(later, mark);
  const other = fx.cmd(['release-mark', 'gone'], { session: LOOSE, env, probe: { stat: refreshOn(2, later, same) } });
  assert.equal(other.exitCode, 0, other.err.join('\n'));
  assert.equal(read(effective).released?.why.includes('gone'), true, 'the checked copy is released');
  assert.deepEqual(read(later), same, 'the later copy, refreshed for the same run during the probe, is intact');
  assert.deepEqual(readdirSync(effective).concat(readdirSync(later)).filter((each) => each.endsWith('.tmp')), [], 'no file is left aside');

  // The file written aside for the rename is removed when its write fails midway, and never one already at its name.
  const aside = () => readdirSync(effective).filter((each) => each.endsWith('.tmp'));
  const restore = () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  };
  t.after(restore);
  // The state volume fills once the file aside is made: its first bytes land, and the rest fails.
  put(effective, mark);
  const realWrite = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (target, data, ...rest) => {
    if (typeof data !== 'string' || !data.includes('"released"')) return realWrite(target, data, ...rest);
    const fd = typeof target === 'number' ? target : fs.openSync(target, 'wx', 0o600);
    fs.writeSync(fd, data.slice(0, 5));
    if (typeof target !== 'number') fs.closeSync(fd);
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
  });
  syncBuiltinESMExports();
  const full = fx.cmd(['release-mark', 'gone'], { session: LOOSE, env });
  restore();
  assert.equal(full.exitCode, 1, full.out.join('\n'));
  assert.match(full.err.join('\n'), /was not released: the driver mark \S+ could not be rewritten/u);
  assert.deepEqual(aside(), [], 'the partial file aside is removed');
  assert.deepEqual(read(effective), mark, 'the mark is untouched');

  // A file already holds the name the release would write aside: the exclusive open refuses, and that file stays.
  const taken = path.join(effective, `.${name}.${process.pid}.${'ab'.repeat(6)}.tmp`);
  writeFileSync(taken, 'kept\n', { mode: 0o600 });
  t.mock.method(crypto, 'randomBytes', () => Buffer.alloc(6, 0xab));
  syncBuiltinESMExports();
  const collided = fx.cmd(['release-mark', 'gone'], { session: LOOSE, env });
  restore();
  assert.equal(collided.exitCode, 1, collided.out.join('\n'));
  assert.match(collided.err.join('\n'), /was not released: the driver mark \S+ could not be rewritten/u);
  assert.equal(readFileSync(taken, 'utf8'), 'kept\n', 'the file already there is not removed');
  assert.deepEqual(read(effective), mark, 'the mark is untouched');
});

test('release-mark releases a marked run whose folder does not exist even when the checkout\'s config does not load', (t) => {
  const fx = runFixture(t, { config: { tracker: { provider: 'linear' } } });
  markDriver(LOOSE, { run: 'gone', root: fx.dir, state: fx.state, env: fx.env });
  writeFileSync(path.join(fx.dir, '.aidrian', 'config.json'), '{ not json');
  const ended = fx.cmd(['release-mark', 'gone'], { session: LOOSE });
  assert.equal(ended.exitCode, 0, ended.err.join('\n'));
  assert.match(ended.out[0], /^release-mark: the run's folder \S+gone does not exist; this session's driver mark for the run gone is released/u);
  assert.equal(readDriverMark(LOOSE, { env: fx.env, home: fx.home }).released, true);
  // An end loads the config, and refuses one that does not load.
  assert.throws(() => fx.cmd(['end', 'launch']), (error) => error.code === CONFIG_ERROR);
  assert.equal(fx.rows().some((row) => row.event === 'end'), false, 'no end row');
});
