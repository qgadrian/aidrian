import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { atLaunchDirectory, localTarget, snapshotRefresh } from '../plugins/aidrian-opencode-mod/snapshot.mjs';
import { limitRefresh } from '../plugins/aidrian-opencode-mod/subscriptions.mjs';

const settled = () => new Promise(resolve => setImmediate(resolve));

const target = (directory, workspaceID) => localTarget(process.execPath, directory, 'ses_Test', workspaceID);

test('provider limits and snapshots require an accessible local launch directory', t => {
  const here = process.cwd();
  assert.equal(atLaunchDirectory(here), true);
  assert.equal(atLaunchDirectory(here, 'wrk_other'), false);
  assert.equal(atLaunchDirectory(undefined), false);
  t.mock.method(process, 'cwd', () => { throw new Error('removed'); });
  assert.equal(atLaunchDirectory(here), false);
});

test('polling drops cached rows before another read when cwd disappears', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let data;
  const read = t.mock.fn(async () => 'local');
  const start = snapshotRefresh(value => { data = value; }, read);
  t.after(start(target(process.cwd()), { seconds: 60 }));
  await Promise.resolve();
  assert.equal(data, 'local');
  t.mock.method(process, 'cwd', () => { throw new Error('removed'); });
  t.mock.timers.tick(60000);
  assert.equal(data, undefined);
  assert.equal(read.mock.callCount(), 1);
});

test('only the launched checkout or subdirectory qualifies, even with linked worktrees', t => {
  const cwd = process.cwd();
  const base = mkdtempSync(join(tmpdir(), 'cockpit-location-'));
  t.after(() => {
    process.chdir(cwd);
    rmSync(base, { recursive: true, force: true });
  });
  const metadata = join(base, '.git', 'worktrees', 'linked');
  mkdirSync(metadata, { recursive: true });
  mkdirSync(join(base, 'linked'));
  writeFileSync(join(base, 'linked', '.git'), `gitdir: ${metadata}\n`);
  mkdirSync(join(base, 'sub'));
  for (const folder of ['sub', 'linked']) {
    process.chdir(join(base, folder));
    const here = process.cwd();
    assert.ok(target(here));
    assert.equal(target(cwd), undefined);
    assert.equal(target(base), undefined);
    assert.equal(target(here, 'wrk_other'), undefined);
    renameSync(here, `${here}-old`);
    mkdirSync(here);
    assert.equal(target(here), undefined);
  }
});

test('mounted refresh clears rows across same-path workspace changes and ignores late reads', async t => {
  const here = process.cwd();
  let view, pending, stop;
  const start = snapshotRefresh((data, notice) => { view = { data, notice }; }, () => {
    pending = Promise.withResolvers();
    return pending.promise;
  });
  function refresh(workspaceID) {
    stop?.();
    stop = start(target(here, workspaceID), { seconds: 60 });
  }
  t.after(() => stop?.());
  refresh();
  pending.resolve('local');
  await Promise.resolve();
  refresh();
  assert.equal(view.data, 'local');
  const late = pending;
  refresh('wrk_other');
  assert.deepEqual(view, { data: undefined, notice: 'Local snapshot unavailable' });
  assert.equal(pending, late);
  refresh();
  late.resolve('old');
  await Promise.resolve();
  assert.equal(view.data, undefined);
  t.mock.method(process, 'cwd', () => { throw new Error('removed'); });
  pending.resolve('removed');
  await Promise.resolve();
  assert.deepEqual(view, { data: undefined, notice: 'Local snapshot unavailable' });
  assert.equal(target(here), undefined);
});

test('provider limit polling requires the displayed session in the launch directory', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const here = process.cwd();
  const views = [];
  const go = t.mock.fn(async () => ({}));
  const owner = limitRefresh((groups, loaded) => views.push({ groups, loaded }), go, {});
  t.after(owner.dispose);
  owner.update({}, 0, { directory: here }, []);
  await settled();
  assert.deepEqual(views.at(-1), { groups: [], loaded: true });
  assert.equal(go.mock.callCount(), 1);
  owner.update({}, 1, { directory: here, workspaceID: 'wrk_other' }, []);
  await settled();
  assert.deepEqual(views.at(-1), { groups: [], loaded: false });
  assert.equal(go.mock.callCount(), 1, 'a same-path workspace never reaches the account read');
  owner.update({}, 2, { directory: here }, []);
  await settled();
  assert.equal(go.mock.callCount(), 2);
  t.mock.method(process, 'cwd', () => { throw new Error('removed'); });
  t.mock.timers.tick(120000);
  await settled();
  assert.deepEqual(views.at(-1), { groups: [], loaded: false });
  assert.equal(go.mock.callCount(), 2, 'losing the directory clears the groups and stops polling');
});

test('a finished provider read is discarded when the launch directory goes while it is pending', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const here = process.cwd();
  const views = [];
  let pending;
  const go = t.mock.fn(() => {
    pending = Promise.withResolvers();
    return pending.promise;
  });
  const account = () => ({
    rolling: { percent: 42, resetsAt: Date.now() + 3600000 },
    weekly: { percent: 10, resetsAt: Date.now() + 86400000 },
  });
  const owner = limitRefresh((groups, loaded) => views.push({ groups, loaded }), go, {});
  t.after(owner.dispose);
  owner.update({}, 0, { directory: here }, []);
  await settled();
  pending.resolve(account());
  await settled();
  const shown = views.at(-1);
  assert.equal(shown.loaded, true);
  assert.deepEqual(shown.groups.map(group => [group.id, group.limits.map(item => item.percent)]),
    [['opencode-go', [42, 10]]], 'the same answer populates the view while the directory is there');
  t.mock.timers.tick(120000);
  await settled();
  assert.equal(go.mock.callCount(), 2);
  t.mock.method(process, 'cwd', () => { throw new Error('removed'); });
  pending.resolve(account());
  await settled();
  assert.deepEqual(views.at(-1), { groups: [], loaded: false }, 'the read that finished after the loss is discarded');
  t.mock.timers.tick(120000);
  await settled();
  assert.equal(go.mock.callCount(), 2, 'the discarded read schedules no further poll');
});
