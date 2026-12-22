import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { localTarget, snapshotRefresh } from '../plugins/aidrian-opencode-mod/snapshot.mjs';

const target = (directory, workspaceID) => localTarget(process.execPath, directory, 'ses_Test', workspaceID);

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
  const git = (...args) => execFileSync('git', args, { cwd: base });
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'initial', '--allow-empty');
  git('worktree', 'add', '-q', '--detach', 'linked');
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
