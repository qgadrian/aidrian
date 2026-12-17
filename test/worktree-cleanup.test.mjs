import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { projectAt, stateDir } from '../plugins/aidrian/lib/project.mjs';
import { sweepDrafts } from '../plugins/aidrian/lib/review/drafts.mjs';
import { emptyState, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { executeCleanup, parseDuration, planCleanup, runTeardown, TEARDOWN_TIMEOUT_MS } from '../plugins/aidrian/lib/worktree.mjs';

const CLI = path.resolve(import.meta.dirname, '../plugins/aidrian/bin/aidrian');
const IDENTITY = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
const LATER = Date.now() + 2 * 24 * 3600 * 1000;

// A clone of a bare origin with worktrees in every state the cleanup knows:
//   pr       HEAD is a merged pull request's head          ff       merged into origin/main by fast-forward
//   squash   squash-merged into origin/main                open     one commit that is not merged
//   dirty    the pull request's head plus an uncommitted change      locked   locked
function fixture(t) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-clean-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...IDENTITY, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(base, 'origin.git')]);
  mkdirSync(path.join(repo, '.aidrian'));
  writeFileSync(path.join(repo, '.aidrian/config.json'), '{"version": 1}');
  writeFileSync(path.join(repo, '.gitignore'), '.worktrees/\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', path.join(base, 'origin.git'));
  git(repo, 'push', '-q', '-u', 'origin', 'main');

  const dirs = {};
  const add = (name, ...commits) => {
    dirs[name] = path.join(repo, '.worktrees', name);
    git(repo, 'worktree', 'add', '-q', '-b', `feat/${name}`, dirs[name], 'main');
    for (const file of commits) {
      writeFileSync(path.join(dirs[name], file), `${name} ${file}\n`);
      git(dirs[name], 'add', file);
      git(dirs[name], 'commit', '-q', '-m', `${name} ${file}`);
    }
  };
  add('pr', 'pr.txt');
  add('ff', 'ff.txt');
  add('squash', 's1.txt', 's2.txt');
  add('open', 'open.txt');
  add('dirty', 'dirty.txt');
  add('locked');
  writeFileSync(path.join(dirs.dirty, 'wip.txt'), 'work in progress\n');
  git(repo, 'worktree', 'lock', dirs.locked);
  git(repo, 'merge', '-q', '--ff-only', 'feat/ff');
  git(repo, 'merge', '-q', '--squash', 'feat/squash');
  git(repo, 'commit', '-q', '-m', 'squash');
  git(repo, 'push', '-q', 'origin', 'main');

  const merged = new Map([['feat/pr', [git(dirs.pr, 'rev-parse', 'HEAD')]], ['feat/dirty', [git(dirs.dirty, 'rev-parse', 'HEAD')]]]);
  const heads = () => merged;
  const plan = (options = {}, deps = {}) => planCleanup(options, { cwd: repo, heads, now: LATER, ...deps });
  const rowOf = (result, name) => [...result.auto, ...result.confirm, ...result.skip].find((row) => row.path === (dirs[name] ?? name));
  return { base, repo, git, dirs, heads, plan, rowOf };
}

test('only a merged pull request`s exact head, clean and old enough, is removed without asking', (t) => {
  const { repo, git, dirs, plan, rowOf } = fixture(t);
  const result = plan();
  assert.deepEqual([result.status, result.base, result.gh_available, result.min_age_sec], ['planned', 'origin/main', true, 86400]);
  assert.deepEqual(result.auto.map((row) => row.path), [dirs.pr]);
  assert.deepEqual(rowOf(result, 'pr'), {
    bucket: 'auto', path: dirs.pr, branch: 'feat/pr', head: git(dirs.pr, 'rev-parse', 'HEAD'), reasons: ['merged pull request'], dirty: false, ignored: [],
    disposable: [], unreachable: 0, branch_delete: 'unless-moved',
  });
  assert.deepEqual(rowOf(result, 'ff').reasons, ['already in origin/main; no merged pull request confirms it']);
  assert.deepEqual(rowOf(result, 'squash').reasons, ['its changes are in origin/main; no merged pull request confirms it']);
  assert.deepEqual(rowOf(result, 'open').reasons, ['not merged into origin/main']);
  assert.deepEqual(rowOf(result, 'dirty').reasons, ['merged pull request', '1 uncommitted change']);
  assert.deepEqual([rowOf(result, 'ff').branch_delete, rowOf(result, 'dirty').bucket], ['if-merged', 'confirm']);
  assert.deepEqual([rowOf(result, 'locked').reason, rowOf(result, repo).reason], ['locked', 'main checkout']);
});

test('a git-ignored file, such as a .env, moves a merged worktree to confirm and is listed; execute keeps it', async (t) => {
  const { repo, dirs, plan, rowOf, heads } = fixture(t);
  writeFileSync(path.join(repo, '.git/info/exclude'), '.env\nnode_modules/\n');
  writeFileSync(path.join(dirs.pr, '.env'), 'SECRET=1\n');
  mkdirSync(path.join(dirs.pr, 'node_modules'));
  writeFileSync(path.join(dirs.pr, 'node_modules/x.js'), '');
  const row = rowOf(plan(), 'pr');
  assert.deepEqual([row.bucket, row.dirty, row.ignored, row.disposable], ['confirm', false, ['.env'], ['node_modules/']]);
  assert.deepEqual(row.reasons, ['merged pull request', '1 git-ignored file, removed with it: .env']);
  const result = await executeCleanup({}, { cwd: repo, heads, now: LATER });
  assert.deepEqual([result.removed, result.kept.includes(dirs.pr)], [[], true]);
  assert.equal(existsSync(path.join(dirs.pr, '.env')), true);
});

test('ignored files only in worktrees.disposable folders, at any depth, leave a merged worktree automatic', async (t) => {
  const { repo, git, dirs, plan, rowOf, heads } = fixture(t);
  writeFileSync(path.join(repo, '.git/info/exclude'), 'node_modules/\n.next/\nbuild\n');
  for (const folder of ['node_modules/a', 'packages/web/node_modules', 'packages/web/.next/cache']) {
    mkdirSync(path.join(dirs.pr, folder), { recursive: true });
    writeFileSync(path.join(dirs.pr, folder, 'x.js'), '');
  }
  const result = plan();
  assert.equal(result.disposable.includes('node_modules'), true);
  const row = rowOf(result, 'pr');
  assert.deepEqual([row.bucket, row.ignored, row.disposable], ['auto', [], ['node_modules/', 'packages/web/.next/', 'packages/web/node_modules/']]);
  // A file named like a disposable folder is not one, and the list a project sets replaces the default.
  writeFileSync(path.join(dirs.pr, 'build'), '');
  assert.deepEqual(rowOf(plan(), 'pr').ignored, ['build']);
  rmSync(path.join(dirs.pr, 'build'));
  writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { disposable: ['.next'] } } }));
  assert.deepEqual(rowOf(plan(), 'pr').ignored, ['node_modules/', 'packages/web/node_modules/']);
  writeFileSync(path.join(repo, '.aidrian/config.json'), '{"version": 1}');

  // With no git.worktrees.teardown, no teardown runs and the rows carry nothing about one.
  const done = await executeCleanup({}, { cwd: repo, heads, now: LATER, teardown: () => assert.fail('no teardown is set') });
  assert.deepEqual(done.removed, [{ path: dirs.pr, branch: 'feat/pr', branch_deleted: true }]);
  assert.equal(existsSync(dirs.pr), false);
  assert.equal(git(repo, 'branch', '--list', 'feat/pr'), '');
});

test('a detached HEAD with commits on no branch is never removed without the delete decision and --force', async (t) => {
  const { repo, git, dirs, plan, rowOf, heads } = fixture(t);
  const detached = path.join(repo, '.worktrees', 'detached');
  git(repo, 'worktree', 'add', '-q', '--detach', detached, 'feat/pr');
  git(detached, 'commit', '-q', '--allow-empty', '-m', 'only here');
  dirs.detached = detached;
  // gh reports the detached commit as a merged pull request's head: it still is not automatic, having no branch.
  const merged = new Map([...heads(), ['feat/pr', [...heads().get('feat/pr'), git(detached, 'rev-parse', 'HEAD')]]]);
  const row = rowOf(plan({}, { heads: () => merged }), 'detached');
  assert.deepEqual([row.bucket, row.branch, row.unreachable, row.branch_delete], ['confirm', null, 1, null]);
  assert.deepEqual(row.reasons, ['not merged into origin/main', 'detached HEAD: 1 commit on no branch, lost when it is removed']);
  const onBase = path.join(repo, '.worktrees', 'on-base');
  git(repo, 'worktree', 'add', '-q', '--detach', onBase, 'main');
  dirs.onBase = onBase;
  assert.equal(rowOf(plan(), 'onBase').unreachable, 0, 'a detached HEAD that a branch holds loses nothing');

  const decisions = { [detached]: 'delete' };
  const refused = await executeCleanup({ decisions }, { cwd: repo, heads, now: LATER });
  assert.deepEqual(refused.refused, [{ path: detached, reason: 'commits on no branch: needs --force as well as the delete decision' }]);
  assert.equal(existsSync(detached), true);
  const forced = await executeCleanup({ decisions, force: true }, { cwd: repo, heads, now: LATER });
  assert.deepEqual(forced.removed.filter((entry) => entry.path === detached), [{ path: detached, branch: null, branch_deleted: false }]);
});

test('cleanup plan writes no object to the repository, and still finds a squash merge', (t) => {
  const { repo, git, plan, rowOf } = fixture(t);
  const objects = () => git(repo, 'count-objects', '-v').split('\n').filter((line) => /^(count|in-pack):/.test(line));
  const before = objects();
  const result = plan();
  assert.deepEqual(objects(), before);
  assert.deepEqual(rowOf(result, 'squash').reasons, ['its changes are in origin/main; no merged pull request confirms it']);
  assert.deepEqual(rowOf(result, 'open').reasons, ['not merged into origin/main']);
});

test('without gh nothing is automatic, and a worktree younger than --min-age is skipped', (t) => {
  const { dirs, plan, rowOf } = fixture(t);
  const offline = plan({}, { heads: () => null });
  assert.deepEqual([offline.gh_available, offline.auto], [false, []]);
  assert.deepEqual([rowOf(offline, 'pr').bucket, rowOf(offline, 'pr').reasons], ['confirm', ['not merged into origin/main']]);

  const fresh = plan({}, { now: Date.now() });
  assert.deepEqual(fresh.auto, []);
  assert.match(rowOf(fresh, 'pr').reason, /^too new: 0h old/);
  assert.equal(plan({ minAgeSec: 0 }, { now: Date.now() }).auto[0].path, dirs.pr);
});

test('--only sorts one named worktree and leaves every other alone; with --min-age 0 a fresh merged one is removed', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  dirs.second = path.join(repo, '.worktrees', 'second');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/second', dirs.second, 'main');
  git(dirs.second, 'commit', '-q', '--allow-empty', '-m', 'second');
  const merged = new Map([...heads(), ['feat/second', [git(dirs.second, 'rev-parse', 'HEAD')]]]);
  const deps = { cwd: repo, heads: () => merged, now: Date.now() };
  assert.deepEqual(planCleanup({ minAgeSec: 0 }, deps).auto.map((row) => row.path), [dirs.pr, dirs.second], 'both are eligible');

  const plan = planCleanup({ minAgeSec: 0, only: dirs.pr }, deps);
  assert.deepEqual([plan.only, plan.auto.map((row) => row.path), plan.confirm, plan.skip], [dirs.pr, [dirs.pr], [], []]);
  const result = await executeCleanup({ minAgeSec: 0, only: path.relative(repo, dirs.pr) }, deps);
  assert.deepEqual(result.removed, [{ path: dirs.pr, branch: 'feat/pr', branch_deleted: true }]);
  assert.deepEqual([existsSync(dirs.pr), existsSync(dirs.second), existsSync(dirs.open)], [false, true, true]);
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'feat/second'), 'feat/second', 'the other branch stays');

  // The worktree the session runs in is still skipped when it is the one named.
  const current = planCleanup({ minAgeSec: 0, only: dirs.second }, { ...deps, cwd: dirs.second });
  assert.deepEqual([current.auto, current.skip.map((row) => row.reason)], [[], ['current worktree']]);
});

test('--only with a path that names no worktree stops with nothing removed', async (t) => {
  const { base, repo, dirs, heads } = fixture(t);
  let asked = false;
  const deps = { cwd: repo, heads: () => { asked = true; return heads(); }, now: LATER };
  for (const only of [path.join(base, 'gone'), path.join(dirs.pr, 'pr.txt'), path.join(repo, '.worktrees')]) {
    await assert.rejects(async () => executeCleanup({ only }, deps), (error) => error.phase === 'validate' && /names no worktree/.test(error.message), only);
  }
  assert.deepEqual([asked, existsSync(dirs.pr)], [false, true]);
  const cli = spawnSync(CLI, ['worktree', 'cleanup', 'execute', '--only', path.join(base, 'gone')], { cwd: repo, input: '{}', encoding: 'utf8' });
  assert.equal(cli.status, 1, cli.stderr);
  assert.deepEqual([JSON.parse(cli.stdout).phase, existsSync(dirs.pr)], ['validate', true]);
  const planned = spawnSync(CLI, ['worktree', 'cleanup', '--only', dirs.open, '--min-age', '0'], { cwd: repo, encoding: 'utf8' });
  assert.equal(planned.status, 0, planned.stderr);
  const rows = JSON.parse(planned.stdout);
  assert.deepEqual([...rows.auto, ...rows.confirm, ...rows.skip].map((row) => row.path), [dirs.open]);
});

test('an empty --only never falls back to the full sweep: it stops before gh and every worktree stays', async (t) => {
  const { repo, dirs, heads } = fixture(t);
  let asked = false;
  const deps = { cwd: repo, heads: () => { asked = true; return heads(); }, now: LATER };
  for (const only of ['', '   ']) {
    await assert.rejects(async () => executeCleanup({ minAgeSec: 0, only }, deps), (error) => error.phase === 'validate' && /empty/.test(error.message), JSON.stringify(only));
    assert.throws(() => planCleanup({ minAgeSec: 0, only }, deps), (error) => error.phase === 'validate', JSON.stringify(only));
  }
  for (const args of [['--only', ''], ['--only='], ['--only', ' ']]) {
    const cli = spawnSync(CLI, ['worktree', 'cleanup', 'execute', '--min-age', '0', ...args], { cwd: repo, input: '{}', encoding: 'utf8' });
    assert.equal(cli.status, 1, `${args.join(' ')}: ${cli.stdout}${cli.stderr}`);
    assert.equal(JSON.parse(cli.stdout).phase, 'validate', args.join(' '));
  }
  assert.equal(asked, false);
  assert.deepEqual(Object.values(dirs).filter((dir) => !existsSync(dir)), []);
});

test('--only matches its worktree through a symlink, a symlinked parent, or a trailing slash, and the main checkout is skipped', async (t) => {
  const { base, repo, dirs, heads } = fixture(t);
  symlinkSync(dirs.pr, path.join(base, 'pr-link'));
  symlinkSync(repo, path.join(base, 'repo-link'));
  const deps = { cwd: repo, heads, now: LATER };
  for (const only of [path.join(base, 'pr-link'), path.join(base, 'repo-link', '.worktrees', 'pr'), `${dirs.pr}/`, '.worktrees/pr/']) {
    const plan = planCleanup({ only }, deps);
    assert.deepEqual([plan.only, plan.auto.map((row) => row.path), plan.confirm, plan.skip], [dirs.pr, [dirs.pr], [], []], only);
  }
  const main = planCleanup({ minAgeSec: 0, only: repo }, deps);
  assert.deepEqual([main.auto, main.confirm, main.skip.map((row) => [row.path, row.reason])], [[], [], [[repo, 'main checkout']]]);
  const result = await executeCleanup({ minAgeSec: 0, only: path.join(base, 'repo-link') }, deps);
  assert.deepEqual([result.removed, result.refused, result.failed], [[], [], []]);
  assert.deepEqual(Object.values(dirs).filter((dir) => !existsSync(dir)), []);
});

test('execute --only still prunes the record of another worktree whose folder is gone, and removes no other folder', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  dirs.second = path.join(repo, '.worktrees', 'second');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/second', dirs.second, 'main');
  git(dirs.second, 'commit', '-q', '--allow-empty', '-m', 'second');
  const merged = new Map([...heads(), ['feat/second', [git(dirs.second, 'rev-parse', 'HEAD')]]]);
  rmSync(dirs.ff, { recursive: true, force: true });
  assert.match(git(repo, 'worktree', 'list', '--porcelain'), /\.worktrees\/ff\n/);
  const result = await executeCleanup({ minAgeSec: 0, only: dirs.pr }, { cwd: repo, heads: () => merged, now: Date.now() });
  assert.deepEqual(result.removed.map((row) => row.path), [dirs.pr]);
  assert.doesNotMatch(git(repo, 'worktree', 'list', '--porcelain'), /\.worktrees\/ff\n/);
  assert.deepEqual([existsSync(dirs.pr), existsSync(dirs.second), existsSync(dirs.open)], [false, true, true]);
});

test('in a repository whose git folder is separate, the main checkout is skipped, though git lists the git folder', (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-clean-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  const meta = path.join(base, 'meta.git');
  execFileSync('git', ['init', '-q', '-b', 'main', '--separate-git-dir', meta, repo]);
  execFileSync('git', ['-C', repo, ...IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'init']);
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'feat/x', path.join(base, 'x')]);
  const result = planCleanup({}, { cwd: repo, heads: () => new Map(), now: LATER });
  assert.deepEqual(result.skip, [{ bucket: 'skip', path: meta, branch: 'main', reason: 'main checkout' }]);
  assert.deepEqual(result.confirm.map((row) => row.path), [path.join(base, 'x')]);
});

test('a session inside a worktree never removes that worktree', (t) => {
  const { dirs, heads } = fixture(t);
  const result = planCleanup({}, { cwd: dirs.pr, heads, now: LATER });
  assert.deepEqual(result.auto, []);
  assert.equal(result.skip.find((row) => row.path === dirs.pr).reason, 'current worktree');
});

test('execute removes auto rows and confirmed deletes, keeps the rest, and needs --force for uncommitted work', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  const decisions = { [dirs.ff]: 'delete', [dirs.open]: 'keep', [dirs.dirty]: 'delete', [dirs.squash]: 'delete' };
  git(repo, 'config', 'branch.feat/pr.remote', 'origin');
  const result = await executeCleanup({ decisions }, { cwd: repo, heads, now: LATER });
  assert.equal(result.status, 'done');
  assert.deepEqual(result.removed.map((row) => [path.basename(row.path), row.branch_deleted]), [['pr', true], ['ff', true], ['squash', false]]);
  assert.match(result.removed[2].branch_error, /not fully merged/, 'git -d keeps a squash-merged branch');
  assert.deepEqual(result.kept, [dirs.open]);
  assert.deepEqual(result.refused, [{ path: dirs.dirty, reason: 'uncommitted changes: needs --force as well as the delete decision' }]);
  assert.equal(existsSync(dirs.pr), false);
  assert.equal(git(repo, 'branch', '--list', 'feat/pr'), '');
  assert.throws(() => git(repo, 'config', '--get', 'branch.feat/pr.remote'), 'its config goes with it, as with git branch -D');

  const forced = await executeCleanup({ decisions, force: true }, { cwd: repo, heads, now: LATER });
  assert.deepEqual(forced.removed.map((row) => [path.basename(row.path), row.branch_deleted]), [['dirty', true]]);
  assert.equal(existsSync(dirs.dirty), false);
});

test('execute runs git.worktrees.teardown in each worktree before removing it; a failure or a timeout keeps it unless --force', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { teardown: 'bash scripts/dev.sh stop' } } }));
  const calls = [];
  const results = {
    pr: { exit: 0, timed_out: false, output: 'preview stopped' },
    ff: { exit: 3, timed_out: false, output: 'could not stop the preview' },
    squash: { exit: null, timed_out: true, output: 'waiting' },
  };
  const teardown = (command, dir) => {
    calls.push([command, path.basename(dir), existsSync(dir)]);
    return results[path.basename(dir)];
  };
  const decisions = { [dirs.ff]: 'delete', [dirs.squash]: 'delete', [dirs.open]: 'keep' };
  const deps = { cwd: repo, heads, now: LATER, teardown };
  assert.equal(planCleanup({}, deps).teardown, 'bash scripts/dev.sh stop', 'the plan names the command execute runs');

  const result = await executeCleanup({ decisions }, deps);
  assert.deepEqual(calls, [['bash scripts/dev.sh stop', 'pr', true], ['bash scripts/dev.sh stop', 'ff', true], ['bash scripts/dev.sh stop', 'squash', true]],
    'each removed row runs it in its own folder, while the folder is still there; a kept row runs nothing');
  assert.deepEqual(result.removed, [{ path: dirs.pr, branch: 'feat/pr', branch_deleted: true, teardown: results.pr }]);
  assert.deepEqual(result.refused, [
    { path: dirs.ff, reason: 'its teardown exited 3; kept with its branch. Fix what stops it, or remove with --force', teardown: results.ff },
    { path: dirs.squash, reason: `its teardown timed out after ${TEARDOWN_TIMEOUT_MS / 1000} s; kept with its branch. Fix what stops it, or remove with --force`, teardown: results.squash },
  ]);
  assert.deepEqual([existsSync(dirs.pr), existsSync(dirs.ff), existsSync(dirs.squash), existsSync(dirs.open)], [false, true, true, true]);
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)', 'feat/ff'), 'feat/ff', 'a refused row keeps its branch');

  calls.length = 0;
  const forced = await executeCleanup({ decisions: { [dirs.ff]: 'delete' }, force: true }, deps);
  assert.deepEqual(calls.map(([, name]) => name), ['ff']);
  assert.deepEqual(forced.removed, [{ path: dirs.ff, branch: 'feat/ff', branch_deleted: true, teardown: results.ff, teardown_error: 'its teardown exited 3; removed anyway with --force' }]);
  assert.equal(existsSync(dirs.ff), false);
});

test('a git-ignored file that appears while the teardown runs keeps the worktree, its file, and its branch, with the teardown result', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { teardown: 'printf SECRET=1 > .env' } } }));
  writeFileSync(path.join(repo, '.git/info/exclude'), '.env\n');
  const stopped = { exit: 0, timed_out: false, output: '' };
  const teardown = (command, dir) => {
    writeFileSync(path.join(dir, '.env'), 'SECRET=1');
    return stopped;
  };
  const result = await executeCleanup({}, { cwd: repo, heads, now: LATER, teardown });
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.refused, [{ path: dirs.pr, reason: 'changed while its teardown ran: git-ignored files appeared: .env; kept with its branch, run cleanup again', teardown: stopped }]);
  assert.equal(existsSync(path.join(dirs.pr, '.env')), true, 'the new file stays');
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)', 'feat/pr'), 'feat/pr', 'the branch stays');
});

test('a forced removal still keeps a worktree whose teardown added an untracked or git-ignored file, and the files', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { teardown: 'make stop' } } }));
  writeFileSync(path.join(repo, '.git/info/exclude'), '.env\n');
  const stopped = { exit: 0, timed_out: false, output: '' };
  const teardown = (command, dir) => {
    writeFileSync(path.join(dir, '.env'), 'SECRET=1');
    writeFileSync(path.join(dir, 'export.csv'), 'a,b\n');
    return stopped;
  };
  // The delete decision and --force covered the dirty worktree as it was inspected, not files the teardown wrote after.
  const result = await executeCleanup({ only: dirs.dirty, decisions: { [dirs.dirty]: 'delete' }, force: true }, { cwd: repo, heads, now: LATER, teardown });
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.refused, [{ path: dirs.dirty, reason: 'changed while its teardown ran: files appeared: export.csv, .env; kept with its branch, run cleanup again', teardown: stopped }]);
  assert.deepEqual(['.env', 'export.csv', 'wip.txt'].map((file) => existsSync(path.join(dirs.dirty, file))), [true, true, true], 'the new files and the old work stay');
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)', 'feat/dirty'), 'feat/dirty', 'the branch stays');
});

test('a file a teardown adds inside a folder git already listed whole keeps the worktree, even with --force', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { teardown: 'make stop' } } }));
  writeFileSync(path.join(repo, '.git/info/exclude'), 'cache/\nnode_modules/\n');
  // Before the teardown git lists `?? exports/` and `!! cache/` whole, and after it too.
  for (const file of ['exports/old.csv', 'cache/old.bin']) {
    mkdirSync(path.dirname(path.join(dirs.dirty, file)), { recursive: true });
    writeFileSync(path.join(dirs.dirty, file), 'old\n');
  }
  const stopped = { exit: 0, timed_out: false, output: '' };
  const run = (file) => executeCleanup({ only: dirs.dirty, decisions: { [dirs.dirty]: 'delete' }, force: true }, {
    cwd: repo, heads, now: LATER, teardown: (command, dir) => {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), 'new\n');
      return stopped;
    },
  });
  // `build/` is a disposable folder, but its exemption covers only git-ignored files, and this one is untracked.
  for (const file of ['exports/new.csv', 'cache/new.bin', 'build/out.txt']) {
    const result = await run(file);
    assert.deepEqual([result.removed, result.refused], [[], [{ path: dirs.dirty, reason: `changed while its teardown ran: files appeared: ${file}; kept with its branch, run cleanup again`, teardown: stopped }]], file);
    assert.equal(existsSync(path.join(dirs.dirty, file)), true, `${file} stays`);
  }
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)', 'feat/dirty'), 'feat/dirty', 'the branch stays');
  // A git-ignored file inside a disposable folder is the one exemption: the worktree goes.
  const result = await run('node_modules/pkg/index.js');
  assert.deepEqual([result.refused, result.removed.map((row) => row.path)], [[], [dirs.dirty]]);
});

test('a worktree holding a nested repository runs no teardown and is kept, with --force or without; one a teardown adds too', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { teardown: 'make stop' } } }));
  writeFileSync(path.join(repo, '.git/info/exclude'), 'vendor/\n');
  // git lists a nested repository as one entry, `?? exports/` or `!! vendor/`, even with --untracked-files=all, so a file
  // a teardown adds inside it changes neither snapshot.
  const nest = (dir, folder) => {
    const nested = path.join(dir, folder);
    execFileSync('git', ['init', '-q', nested]);
    writeFileSync(path.join(nested, 'old.csv'), 'old\n');
    git(nested, 'add', '.');
    git(nested, 'commit', '-q', '-m', 'old');
  };
  nest(dirs.dirty, 'exports');
  nest(dirs.pr, 'vendor');
  const calls = [];
  const teardown = (command, dir) => {
    calls.push(dir);
    writeFileSync(path.join(dir, dir === dirs.dirty ? 'exports' : 'vendor', 'new.csv'), 'new\n');
    return { exit: 0, timed_out: false, output: '' };
  };
  const kept = (folder) => `holds a nested repository or an unlisted folder, which git cannot list file by file: ${folder}/; kept with its branch. Move it out of the worktree or delete it, then run cleanup again`;
  // The dirty worktree with --force, and the clean one holding a git-ignored nested repository, which needs no --force.
  const forced = await executeCleanup({ only: dirs.dirty, decisions: { [dirs.dirty]: 'delete' }, force: true }, { cwd: repo, heads, now: LATER, teardown });
  const unforced = await executeCleanup({ only: dirs.pr, decisions: { [dirs.pr]: 'delete' } }, { cwd: repo, heads, now: LATER, teardown });
  assert.deepEqual([forced.removed, forced.refused], [[], [{ path: dirs.dirty, reason: kept('exports') }]]);
  assert.deepEqual([unforced.removed, unforced.refused], [[], [{ path: dirs.pr, reason: kept('vendor') }]]);
  // Without --force the dirty worktree is refused before any teardown, as it always was.
  const dirty = await executeCleanup({ only: dirs.dirty, decisions: { [dirs.dirty]: 'delete' } }, { cwd: repo, heads, now: LATER, teardown });
  assert.deepEqual([dirty.removed, dirty.refused.map((row) => row.path)], [[], [dirs.dirty]]);
  assert.deepEqual(calls, [], 'no teardown ran');
  assert.deepEqual(['exports/old.csv', 'wip.txt'].map((file) => existsSync(path.join(dirs.dirty, file))), [true, true], 'its work stays');
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)', 'feat/dirty'), 'feat/dirty', 'the branch stays');

  // A nested repository the teardown itself creates is caught the same way after it.
  rmSync(path.join(dirs.dirty, 'exports'), { recursive: true, force: true });
  const stopped = { exit: 0, timed_out: false, output: '' };
  const after = await executeCleanup({ only: dirs.dirty, decisions: { [dirs.dirty]: 'delete' }, force: true }, {
    cwd: repo, heads, now: LATER, teardown: (command, dir) => {
      nest(dir, 'exports');
      return stopped;
    },
  });
  assert.deepEqual([after.removed, after.refused], [[], [{ path: dirs.dirty, reason: 'changed while its teardown ran: a nested repository or an unlisted folder appeared, which git cannot list file by file: exports/; kept with its branch, run cleanup again', teardown: stopped }]]);
  assert.equal(existsSync(path.join(dirs.dirty, 'exports/old.csv')), true, 'its files stay');
});

test('a worktree whose index holds a nested repository as a gitlink runs no teardown and is kept, even forced and confirmed', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { teardown: 'make stop' } } }));
  // Committing a nested repository records only its commit, a gitlink of mode 160000: git status lists none of its files,
  // clean or not, so neither snapshot sees it, and `git worktree remove --force` deletes it, its own commits included.
  const nested = path.join(dirs.dirty, 'exports');
  execFileSync('git', ['init', '-q', nested]);
  writeFileSync(path.join(nested, 'old.csv'), 'old\n');
  git(nested, 'add', '.');
  git(nested, 'commit', '-q', '-m', 'unpushed');
  git(dirs.dirty, 'add', 'exports');
  git(dirs.dirty, 'commit', '-q', '-m', 'gitlink');
  const calls = [];
  const teardown = (command, dir) => {
    calls.push(dir);
    return { exit: 0, timed_out: false, output: '' };
  };
  const result = await executeCleanup({ only: dirs.dirty, decisions: { [dirs.dirty]: 'delete' }, force: true }, { cwd: repo, heads, now: LATER, teardown });
  assert.deepEqual([result.removed, result.refused], [[], [{ path: dirs.dirty, reason: 'holds a nested repository or an unlisted folder, which git cannot list file by file: exports/; kept with its branch. Move it out of the worktree or delete it, then run cleanup again' }]]);
  assert.deepEqual(calls, [], 'no teardown ran');
  assert.equal(existsSync(path.join(nested, 'old.csv')), true, 'its files stay');
  assert.equal(git(nested, 'log', '-1', '--format=%s'), 'unpushed', 'its commits stay');
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)', 'feat/dirty'), 'feat/dirty', 'the branch stays');
});

test('a forced removal keeps a worktree whose teardown staged a new file or restaged one, and the files', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { teardown: 'make stop' } } }));
  const stopped = { exit: 0, timed_out: false, output: '' };
  const run = (file) => executeCleanup({ only: dirs.dirty, decisions: { [dirs.dirty]: 'delete' }, force: true }, {
    cwd: repo, heads, now: LATER, teardown: (command, dir) => {
      writeFileSync(path.join(dir, file), 'staged\n');
      git(dir, 'add', file);
      return stopped;
    },
  });
  // A new file the teardown staged is `A `, not `??`; `wip.txt` was `??` before its teardown staged it.
  for (const [file, reason] of [['staged.txt', 'files appeared: staged.txt'], ['wip.txt', 'files changed: wip.txt']]) {
    const result = await run(file);
    assert.deepEqual([result.removed, result.refused], [[], [{ path: dirs.dirty, reason: `changed while its teardown ran: ${reason}; kept with its branch, run cleanup again`, teardown: stopped }]], file);
    assert.equal(existsSync(path.join(dirs.dirty, file)), true, `${file} stays`);
  }
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)', 'feat/dirty'), 'feat/dirty', 'the branch stays');
});

test('a worktree whose files cannot be listed before or after its teardown is kept; one unlisted before runs no teardown', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { teardown: 'make stop' } } }));
  const index = path.join(repo, '.git/worktrees/dirty/index');
  const stopped = { exit: 0, timed_out: false, output: '' };
  const calls = [];
  const options = { only: dirs.dirty, decisions: { [dirs.dirty]: 'delete' }, force: true };
  // A forced row skips the clean-tree recheck, so git status fails first in the snapshot taken before the teardown.
  writeFileSync(index, 'not an index');
  const before = await executeCleanup(options, { cwd: repo, heads, now: LATER, teardown: (command, dir) => calls.push(dir) && stopped });
  assert.deepEqual([before.removed, before.refused, calls], [[], [{ path: dirs.dirty, reason: 'could not list its files before its teardown: git status failed; kept with its branch, run cleanup again' }], []]);
  assert.equal(existsSync(path.join(dirs.dirty, 'wip.txt')), true, 'its work stays');

  rmSync(index);
  git(dirs.dirty, 'reset', '-q');
  const after = await executeCleanup(options, {
    cwd: repo, heads, now: LATER, teardown: () => {
      writeFileSync(index, 'not an index');
      return stopped;
    },
  });
  assert.deepEqual([after.removed, after.refused], [[], [{ path: dirs.dirty, reason: 'changed while its teardown ran: git status failed; kept with its branch, run cleanup again', teardown: stopped }]]);
  assert.equal(existsSync(path.join(dirs.dirty, 'wip.txt')), true, 'its work stays');
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)', 'feat/dirty'), 'feat/dirty', 'the branch stays');
});

test('a teardown that throws as it starts fails its own row, and the cleanup goes on to the next', async (t) => {
  const { repo, dirs, heads } = fixture(t);
  writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { worktrees: { teardown: 'make stop' } } }));
  const teardown = () => {
    throw new TypeError('The argument \'args[1]\' must be a string without null bytes');
  };
  const result = await executeCleanup({ decisions: { [dirs.ff]: 'delete' } }, { cwd: repo, heads, now: LATER, teardown });
  assert.equal(result.status, 'done');
  assert.deepEqual(result.refused.map((row) => [path.basename(row.path), row.reason, row.teardown.output]), [
    ['pr', 'its teardown did not exit; kept with its branch. Fix what stops it, or remove with --force', 'The argument \'args[1]\' must be a string without null bytes'],
    ['ff', 'its teardown did not exit; kept with its branch. Fix what stops it, or remove with --force', 'The argument \'args[1]\' must be a string without null bytes'],
  ]);
  const forced = await executeCleanup({ decisions: { [dirs.ff]: 'delete' }, force: true }, { cwd: repo, heads, now: LATER, teardown });
  assert.deepEqual(forced.removed.map((row) => path.basename(row.path)), ['pr', 'ff'], '--force still applies');
});

test('a timed-out teardown is killed with its whole process group, its foreground and background children too', async () => {
  // The one real child process in this file's teardown tests: a stand-in spawn cannot show that the kill holds.
  // The shell ignores SIGTERM, starts one sleep in the background, and waits on another in the foreground.
  const script = `trap '' TERM; sleep 5 & echo "bg $!"; sh -c 'echo "fg $$"; exec sleep 5'`;
  const started = Date.now();
  const result = await runTeardown(script, tmpdir(), { timeoutMs: 500 });
  const pids = Object.fromEntries([...result.output.matchAll(/^(bg|fg) (\d+)$/gmu)].map(([, name, pid]) => [name, Number(pid)]));
  assert.deepEqual(Object.keys(pids).sort(), ['bg', 'fg'], result.output);
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // A killed process is gone once its new parent reaps it, a moment after the kill.
  for (let tries = 0; tries < 20 && (alive(pids.fg) || alive(pids.bg)); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual([alive(pids.fg), alive(pids.bg)], [false, false], 'no child outlives the timeout');
  assert.ok(Date.now() - started < 2000, `returned after ${Date.now() - started} ms`);
  assert.deepEqual([result.exit, result.timed_out], [null, true]);
});

// A stand-in for child_process.spawn: a child with pid 4242 that prints `stdout` and closes with `code`; with `code`
// undefined it never ends. `error` makes it fail to start, as a missing folder does. `escaped` makes the shell exit with
// `code` while a process it left behind holds both pipes open, so `close` never comes; `children` collects each child.
function fakeSpawn(seen, { stdout = '', code, error, escaped = false, children = [] } = {}) {
  return (command, args, options) => {
    const child = new EventEmitter();
    Object.assign(child, { pid: 4242, stdout: new PassThrough(), stderr: new PassThrough() });
    seen.push([command, args, options.cwd, options.detached]);
    children.push(child);
    setImmediate(() => {
      if (error) return child.emit('error', error);
      child.stdout.write(stdout);
      if (code === undefined) return;
      if (escaped) return child.emit('exit', code, null);
      Promise.all([once(child.stdout, 'end'), once(child.stderr, 'end')]).then(() => child.emit('close', code, null));
      child.stdout.end();
      child.stderr.end();
    });
    return child;
  };
}

test('runTeardown runs the command with sh in its own process group, kills the group at the timeout, and keeps the end of its output', async () => {
  const seen = [];
  const kills = [];
  const kill = (pid, signal) => kills.push([pid, signal]);
  const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join('\n');
  assert.deepEqual(await runTeardown('make stop', '/w/a', { spawn: fakeSpawn(seen, { stdout: 'stopped\n', code: 0 }), kill }), { exit: 0, timed_out: false, output: 'stopped' });
  assert.deepEqual(seen, [['sh', ['-c', 'make stop'], '/w/a', true]]);
  const failed = await runTeardown('make stop', '/w/a', { spawn: fakeSpawn(seen, { stdout: lines, code: 2 }), kill });
  assert.deepEqual([failed.exit, failed.timed_out, failed.output.split('\n').length, failed.output.split('\n').at(-1)], [2, false, 20, 'line 30']);
  assert.deepEqual(kills, [], 'a teardown that ends on its own is not killed');
  const slow = await runTeardown('sleep 100', '/w/a', { timeoutMs: 5, spawn: fakeSpawn(seen, { stdout: 'waiting\n' }), kill });
  assert.deepEqual([slow, kills], [{ exit: null, timed_out: true, output: 'waiting' }, [[-4242, 'SIGKILL']]], 'the kill goes to the whole group, with a signal it cannot trap');
  const missing = await runTeardown('x', '/gone', { spawn: fakeSpawn(seen, { error: new Error('spawn sh ENOENT') }), kill });
  assert.deepEqual(missing, { exit: null, timed_out: false, output: 'spawn sh ENOENT' });
  // Node refuses an argument with a NUL before it starts anything, by throwing: that is a failed teardown, not a crash.
  const nul = await runTeardown('make\u0000stop', tmpdir());
  assert.deepEqual([nul.exit, nul.timed_out], [null, false]);
  assert.match(nul.output, /null bytes/u);
});

test('a teardown whose shell exits while an escaped process holds its pipes reports that exit, not a timeout', async () => {
  const seen = [];
  const kills = [];
  const children = [];
  const started = Date.now();
  const result = await runTeardown('make stop', '/w/a', { timeoutMs: 5000, spawn: fakeSpawn(seen, { stdout: 'handed off\n', code: 0, escaped: true, children }), kill: (pid, signal) => kills.push([pid, signal]) });
  assert.deepEqual(result, { exit: 0, timed_out: false, output: 'handed off' });
  assert.ok(Date.now() - started < 2000, `returned after ${Date.now() - started} ms, not at the timeout`);
  assert.deepEqual(kills, [], 'a shell that exited on its own is not killed');
  assert.deepEqual([children[0].stdout.destroyed, children[0].stderr.destroyed], [true, true], 'the result no longer waits on the pipes');
  const failed = await runTeardown('make stop', '/w/a', { timeoutMs: 5000, spawn: fakeSpawn(seen, { code: 4, escaped: true }), kill: () => {} });
  assert.deepEqual([failed.exit, failed.timed_out], [4, false]);
});

test('interrupting cleanup kills the running teardown`s process group, then lets the signal end the command as before', async () => {
  const CANCEL = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  // A stand-in for `process`: no real signal reaches the test runner.
  const signals = () => Object.assign(new EventEmitter(), { pid: 999 });
  const handlers = (emitter) => CANCEL.map((signal) => emitter.listenerCount(signal));
  for (const signal of CANCEL) {
    const seen = [];
    const kills = [];
    const children = [];
    const emitter = signals();
    // The killed shell exits, by signal, a moment after its group is killed.
    const kill = (pid, name) => {
      kills.push([pid, name]);
      if (pid === -4242) setImmediate(() => children[0].emit('exit', null, name));
    };
    const running = runTeardown('sleep 100', '/w/a', { timeoutMs: 5000, spawn: fakeSpawn(seen, { children }), kill, signals: emitter });
    assert.deepEqual(handlers(emitter), [1, 1, 1], 'it listens while the teardown runs');
    emitter.emit(signal, signal);
    assert.deepEqual(kills, [[-4242, 'SIGKILL'], [999, signal]], `${signal}: the group dies, then the signal is raised again with no handler left`);
    assert.deepEqual(handlers(emitter), [0, 0, 0], `${signal}: its handlers are gone before the signal is raised again`);
    assert.deepEqual(await running, { exit: null, timed_out: false, output: '' });
  }

  // A handler the command had already set keeps the signal: the teardown's group still dies, and nothing is raised again.
  const kills = [];
  const children = [];
  const emitter = signals();
  emitter.on('SIGINT', () => {});
  const kill = (pid, name) => {
    kills.push([pid, name]);
    if (pid === -4242) setImmediate(() => children[0].emit('exit', null, name));
  };
  const running = runTeardown('sleep 100', '/w/a', { timeoutMs: 5000, spawn: fakeSpawn([], { children }), kill, signals: emitter });
  emitter.emit('SIGINT', 'SIGINT');
  assert.deepEqual([kills, handlers(emitter)], [[[-4242, 'SIGKILL']], [1, 0, 0]]);
  await running;

  // A teardown that ends on its own leaves no handler behind.
  const ended = signals();
  await runTeardown('make stop', '/w/a', { spawn: fakeSpawn([], { code: 0 }), kill: () => {}, signals: ended });
  assert.deepEqual(handlers(ended), [0, 0, 0]);
});

test('a commit or a change that lands after the rows were sorted keeps the worktree and its branch', async (t) => {
  const { repo, git, dirs, heads } = fixture(t);
  const inspected = git(dirs.pr, 'rev-parse', 'HEAD');
  // gh answers while each row is sorted, after its HEAD and status were read: another session commits in pr then.
  const racing = () => ({
    get(branch) {
      if (branch === 'feat/pr') git(dirs.pr, 'commit', '-q', '--allow-empty', '-m', 'late');
      if (branch === 'feat/ff') writeFileSync(path.join(dirs.ff, 'new.txt'), 'new\n');
      if (branch === 'feat/squash') writeFileSync(path.join(dirs.squash, '.env'), 'SECRET=1\n');
      return heads().get(branch);
    },
  });
  writeFileSync(path.join(repo, '.git/info/exclude'), '.env\n');
  const result = await executeCleanup({ decisions: { [dirs.ff]: 'delete', [dirs.squash]: 'delete' } }, { cwd: repo, heads: racing, now: LATER });
  const late = git(dirs.pr, 'rev-parse', 'HEAD');
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.refused, [
    { path: dirs.pr, reason: `changed after it was inspected: HEAD moved from ${inspected} to ${late}; kept with its branch, run cleanup again` },
    { path: dirs.ff, reason: 'changed after it was inspected: uncommitted changes appeared; kept with its branch, run cleanup again' },
    { path: dirs.squash, reason: 'changed after it was inspected: git-ignored files appeared: .env; kept with its branch, run cleanup again' },
  ]);
  assert.deepEqual([existsSync(dirs.pr), existsSync(dirs.ff), git(repo, 'rev-parse', 'feat/pr')], [true, true, late]);
});

test('a commit that lands as git removes the worktree keeps the branch: its delete expects the inspected commit', (t) => {
  const { base, repo, git, dirs } = fixture(t);
  const inspected = git(dirs.pr, 'rev-parse', 'HEAD');
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = path.join(base, 'bin');
  mkdirSync(bin);
  // gh reports pr merged at the inspected commit; git commits in pr just before it removes that worktree.
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho '${JSON.stringify([{ headRefName: 'feat/pr', headRefOid: inspected }])}'\n`, { mode: 0o755 });
  writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    `case "$*" in *"worktree remove ${dirs.pr}") "${realGit}" -C "${dirs.pr}" ${IDENTITY.join(' ')} commit -q --allow-empty -m late ;; esac`,
    `exec "${realGit}" "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const executed = spawnSync(CLI, ['worktree', 'cleanup', 'execute', '--min-age', '0'], { cwd: repo, input: '{}', encoding: 'utf8', env });
  assert.equal(executed.status, 0, executed.stderr);
  const row = JSON.parse(executed.stdout).removed.find((entry) => entry.path === dirs.pr);
  assert.deepEqual([row.branch_deleted, existsSync(dirs.pr)], [false, false]);
  assert.match(row.branch_error, new RegExp(inspected));
  assert.equal(git(repo, 'log', '-1', '--format=%s', 'feat/pr'), 'late', 'the late commit is still on its branch');
});

test('a decision matches its row with symlinks resolved, and one that names no worktree is reported', async (t) => {
  const { base, repo, dirs, heads } = fixture(t);
  const link = path.join(base, 'link');
  symlinkSync(repo, link);
  const decisions = { [path.join(link, '.worktrees/open')]: 'delete', [path.join(base, 'gone')]: 'delete', [dirs.pr]: 'keep' };
  const result = await executeCleanup({ decisions }, { cwd: repo, heads, now: LATER });
  assert.ok(result.removed.some((row) => row.path === dirs.open), JSON.stringify(result));
  assert.equal(existsSync(dirs.open), false);
  assert.deepEqual(result.unmatched, [path.join(base, 'gone')]);
});

test('parseDuration reads seconds and one unit; the command reads decisions on stdin and prints JSON', (t) => {
  assert.deepEqual(['90', '30m', '2h', '1d', '0'].map(parseDuration), [90, 1800, 7200, 86400, 0]);
  assert.throws(() => parseDuration('2 days'), /invalid --min-age/);
  const { repo, dirs } = fixture(t);
  const run = (args, input = '') => spawnSync(CLI, ['worktree', 'cleanup', ...args], { cwd: repo, input, encoding: 'utf8' });
  const plan = run(['--min-age', '0']);
  assert.equal(plan.status, 0, plan.stderr);
  assert.ok(JSON.parse(plan.stdout).confirm.some((row) => row.path === dirs.open));
  const executed = run(['execute', '--min-age', '0'], JSON.stringify({ [dirs.open]: 'delete' }));
  assert.equal(executed.status, 0, executed.stderr);
  assert.ok(JSON.parse(executed.stdout).removed.some((row) => row.path === dirs.open));
  for (const [input, reason] of [
    ['', /execute reads its decisions as JSON on stdin/],
    ['delete', /decisions must be a JSON object/],
    ['["x"]', /decisions must be a JSON object/],
    [JSON.stringify({ [dirs.pr]: 'yes' }), /"yes" is not a decision: use "delete" or "keep"/],
  ]) {
    const refused = run(['execute', '--min-age', '0'], input);
    assert.equal(refused.status, 1, input);
    assert.match(JSON.parse(refused.stdout).reason, reason, input);
  }
  const bad = run(['--min-age', 'soon']);
  assert.deepEqual([bad.status, JSON.parse(bad.stdout).phase], [1, 'arguments']);
});

test('execute removes the state folder drafts of a merged or closed pull request, and keeps an open one`s or an unread one`s', async (t) => {
  const { repo, dirs, heads } = fixture(t);
  const project = projectAt(repo);
  const tmp = path.join(stateDir(project), 'tmp');
  const draft = (name) => {
    if (name.includes('.')) writeFileSync(path.join(tmp, name), 'full finding text\n');
    else {
      mkdirSync(path.join(tmp, name), { recursive: true });
      writeFileSync(path.join(tmp, name, 'agent-code-reviewer-1a2b3c4d.findings.json'), '[]');
    }
  };
  mkdirSync(tmp, { recursive: true });
  const names = ['review-1', 'pr-1-review.md', 'review-2', 'product-feedback-2.md', 'product-feedback-2-items.json', 'review-3', 'pr-3-review.md', 'review-4', 'review-5', 'pr-body-feat-x.md', 'notes'];
  for (const name of names) draft(name);
  // Pull request 5's review record files it under another repository: its state is read there.
  writeLocalState(project, emptyState(5, 'acme/other'));
  const states = { 1: 'MERGED', 2: 'CLOSED', 3: 'OPEN', 5: 'MERGED' };
  const asked = [];
  const forge = { change: (ref, fields, options) => {
    asked.push([ref, fields, options.repo ?? null]);
    if (!states[ref]) throw new Error('gh: could not read');
    return { state: states[ref] };
  } };
  const sweep = (each) => sweepDrafts(each, { forge });

  const scoped = await executeCleanup({ only: dirs.open }, { cwd: repo, heads, now: LATER, sweep });
  assert.deepEqual([scoped.drafts, asked], [undefined, []], 'a cleanup of one worktree reads no pull request and removes no draft');

  const result = await executeCleanup({}, { cwd: repo, heads, now: LATER, sweep });
  assert.deepEqual(result.drafts.removed, [
    { pr: 1, state: 'merged', files: ['pr-1-review.md', 'review-1'] },
    { pr: 2, state: 'closed', files: ['product-feedback-2-items.json', 'product-feedback-2.md', 'review-2'] },
    { pr: 5, state: 'merged', files: ['review-5'] },
  ]);
  assert.deepEqual(result.drafts.kept, [{ pr: 3, reason: 'open' }, { pr: 4, reason: 'its state could not be read' }]);
  assert.deepEqual(result.drafts.failed, []);
  assert.deepEqual(asked.map(([ref, , repoName]) => [ref, repoName]), [['1', null], ['2', null], ['3', null], ['4', null], ['5', 'acme/other']]);
  const left = ['review-3', 'pr-3-review.md', 'review-4', 'pr-body-feat-x.md', 'notes'];
  assert.deepEqual(names.filter((name) => existsSync(path.join(tmp, name))).sort(), left.sort());

  // At most `limit` pull requests are read in one sweep, the lowest numbers first; the rest wait for the next one.
  for (const name of ['review-6', 'review-7']) draft(name);
  Object.assign(states, { 6: 'MERGED', 7: 'MERGED' });
  const capped = sweepDrafts(project, { forge, limit: 3 });
  assert.deepEqual(capped.removed.map((row) => row.pr), [6]);
  assert.deepEqual(capped.kept.at(-1), { pr: 7, reason: 'past the 3 pull requests one cleanup reads' });
  assert.equal(existsSync(path.join(tmp, 'review-7')), true);
});

test('a findings folder of another remote`s repository is swept by that repository`s pull request state', (t) => {
  // #305: such a folder is `review-<n>-<owner>--<name>`, a different pull request from origin's `review-<n>`.
  const { repo } = fixture(t);
  const project = projectAt(repo);
  const tmp = path.join(stateDir(project), 'tmp');
  for (const name of ['review-8', 'review-8-up--notes']) {
    mkdirSync(path.join(tmp, name), { recursive: true });
    writeFileSync(path.join(tmp, name, 'agent-code-reviewer-1a2b3c4d.findings.json'), '[]');
  }
  const asked = [];
  const forge = { change: (ref, fields, options) => (asked.push([ref, options.repo ?? null]), { state: options.repo === 'up/notes' ? 'MERGED' : 'OPEN' }) };
  const swept = sweepDrafts(project, { forge });
  assert.deepEqual(swept.removed, [{ pr: 8, repo: 'up/notes', state: 'merged', files: ['review-8-up--notes'] }], 'the upstream`s merged pull request');
  assert.deepEqual(swept.kept, [{ pr: 8, reason: 'open' }], 'origin`s #8 is still open');
  assert.deepEqual(asked, [['8', null], ['8', 'up/notes']]);
  assert.equal(existsSync(path.join(tmp, 'review-8')), true);
});
