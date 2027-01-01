import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createWorktree } from '../plugins/aidrian/lib/worktree.mjs';

const CLI = path.resolve(import.meta.dirname, '../plugins/aidrian/bin/aidrian');
const IDENTITY = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];

// A clone of a bare `origin` with one commit on main, a project folder, and .worktrees/ ignored.
// `name` is the repository folder's own name, for a path a shell would split. `at` is the project folder's place in
// the repository, for one that does not sit at its top; `project` is that folder, which every call runs from.
// `alsoAtTop` adds a second project at the repository's top, committed with the first, as `aidrian check` would find
// it in any checkout of the tree.
function fixture(t, config = { version: 1 }, { origin = true, name = 'repo', at = '', alsoAtTop = false } = {}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-wt-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, name);
  const git = (...args) => execFileSync('git', ['-C', repo, ...IDENTITY, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const project = path.join(repo, at);
  mkdirSync(path.join(project, '.aidrian'), { recursive: true });
  writeFileSync(path.join(project, '.aidrian/config.json'), JSON.stringify(config));
  if (alsoAtTop) {
    mkdirSync(path.join(repo, '.aidrian'), { recursive: true });
    writeFileSync(path.join(repo, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  }
  writeFileSync(path.join(repo, '.gitignore'), '.worktrees/\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  if (origin) {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(base, 'origin.git')]);
    git('remote', 'add', 'origin', path.join(base, 'origin.git'));
    git('push', '-q', '-u', 'origin', 'main');
  }
  const create = (options) => createWorktree(options, { cwd: project });
  const blocked = (options) => {
    try {
      create(options);
    } catch (error) {
      return { phase: error.phase, reason: error.message, next: error.nextStep };
    }
    assert.fail('expected the call to be blocked');
  };
  // The error a create called from `cwd`, a folder of this repository other than its root, is blocked with.
  const fromBelow = (cwd, options) => {
    try {
      createWorktree(options, { cwd });
    } catch (error) {
      return error;
    }
    return assert.fail('expected the call to be blocked');
  };
  return { base, repo, project, git, create, blocked, fromBelow };
}

test('in a repository whose git folder is separate, a plan finds the base branch and the folder from the main checkout', (t) => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-wt-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = path.join(base, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', '--separate-git-dir', path.join(base, 'meta.git'), repo]);
  writeFileSync(path.join(repo, '.gitignore'), '.worktrees/\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, ...IDENTITY, 'commit', '-q', '-m', 'init']);
  const plan = createWorktree({ branch: 'feat/x', plan: true }, { cwd: repo });
  assert.deepEqual([plan.status, plan.worktree_path, plan.base], ['planned', path.join(repo, '.worktrees/x'), 'main']);
});

test('a plan names the folder after the last part of the branch, starts at origin/<default>, and touches nothing', (t) => {
  const { repo, git, create } = fixture(t);
  const plan = create({ branch: 'feat/share-links', plan: true });
  assert.deepEqual(plan, {
    status: 'planned',
    worktree_path: path.join(repo, '.worktrees/share-links'),
    branch: 'feat/share-links',
    branch_mode: 'new',
    base: 'origin/main',
    base_sha: git('rev-parse', 'origin/main'),
    bootstrap: null,
  });
  assert.equal(existsSync(path.join(repo, '.worktrees')), false);
  assert.equal(create({ branch: 'fix/a', slug: 'other', plan: true }).worktree_path, path.join(repo, '.worktrees/other'));
});

test('create adds the branch with no upstream and runs the bootstrap inside the new worktree', (t) => {
  const { repo, git, create } = fixture(t, { version: 1, git: { worktrees: { bootstrap: 'pwd > booted.txt' } } });
  const result = create({ branch: 'feat/x' });
  const dir = path.join(repo, '.worktrees/x');
  assert.deepEqual([result.status, result.worktree_path, result.branch_mode, result.bootstrap], ['created', dir, 'new', 'pwd > booted.txt']);
  assert.equal(realpathSync(readFileSync(path.join(dir, 'booted.txt'), 'utf8').trim()), dir);
  assert.equal(git('-C', dir, 'branch', '--show-current'), 'feat/x');
  assert.equal(spawnSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', '@{u}']).status, 128, 'a bare git push cannot target main');
  assert.equal(git('status', '--porcelain'), '', 'the main checkout stays clean');
});

test('create runs the repository\'s post-checkout hook in the new worktree, as git worktree add by hand does', (t) => {
  const { repo, create } = fixture(t);
  const hook = path.join(repo, '.git/hooks/post-checkout');
  writeFileSync(hook, '#!/bin/sh\npwd > checked-out.txt\necho "$GIT_ICASE_PATHSPECS" > pathspecs.txt\n', { mode: 0o755 });
  const dir = path.join(repo, '.worktrees/x');
  // The hook runs as the person's own git would run it: with the caller's pathspec setting as it is.
  const inherited = process.env.GIT_ICASE_PATHSPECS;
  process.env.GIT_ICASE_PATHSPECS = '1';
  try {
    assert.equal(create({ branch: 'feat/x' }).status, 'created');
  } finally {
    if (inherited === undefined) delete process.env.GIT_ICASE_PATHSPECS;
    else process.env.GIT_ICASE_PATHSPECS = inherited;
  }
  assert.equal(realpathSync(readFileSync(path.join(dir, 'checked-out.txt'), 'utf8').trim()), dir, 'the hook ran, in the new worktree');
  assert.equal(readFileSync(path.join(dir, 'pathspecs.txt'), 'utf8').trim(), '1', 'the hook kept the caller\'s pathspec setting');
});

test('an existing local or remote branch is reused only after approval, and the remote one tracks origin', (t) => {
  const { repo, git, create, blocked } = fixture(t);
  git('branch', 'feat/local');
  assert.equal(create({ branch: 'feat/local', plan: true }).branch_mode, 'reuse-local');
  assert.equal(blocked({ branch: 'feat/local' }).phase, 'confirm-reuse');
  assert.equal(existsSync(path.join(repo, '.worktrees/local')), false);
  assert.equal(create({ branch: 'feat/local', reuseExisting: true }).status, 'created');

  git('push', '-q', 'origin', 'main:feat/remote');
  git('update-ref', '-d', 'refs/remotes/origin/feat/remote');
  assert.equal(create({ branch: 'feat/remote', plan: true }).branch_mode, 'reuse-remote');
  assert.equal(create({ branch: 'feat/remote', reuseExisting: true }).status, 'created');
  assert.equal(git('-C', path.join(repo, '.worktrees/remote'), 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/feat/remote');
});

test('create is blocked before it changes anything: bad names, a taken folder or branch, a missing base', (t) => {
  const { repo, git, create, blocked } = fixture(t);
  assert.equal(blocked({ branch: 'bad..name' }).phase, 'validate');
  assert.equal(blocked({ branch: 'feat/x', slug: '-x' }).phase, 'validate');
  assert.equal(blocked({ branch: 'feat/x', base: 'origin/nope' }).phase, 'resolve-base');
  mkdirSync(path.join(repo, '.worktrees/taken'), { recursive: true });
  assert.equal(blocked({ branch: 'feat/taken' }).phase, 'validate-path');
  create({ branch: 'feat/held' });
  const held = blocked({ branch: 'feat/held', slug: 'again', reuseExisting: true });
  assert.deepEqual([held.phase, held.reason], ['validate-branch', `feat/held is checked out in ${path.join(repo, '.worktrees/held')}`]);
  assert.equal(git('branch', '--list', 'feat/x'), '');
});

test('a worktrees folder inside the repository that git does not ignore blocks create', (t) => {
  const { repo, blocked } = fixture(t);
  writeFileSync(path.join(repo, '.gitignore'), '');
  const result = blocked({ branch: 'feat/x' });
  assert.equal(result.phase, 'preconditions');
  assert.match(result.next, /Add "\.worktrees\/" to \.gitignore/);
});

test('a worktrees folder of the repository named with two leading dots is held to the same ignore', (t) => {
  // `path.relative` answers `..trees` for it, which a `..` prefix reads as a folder outside the repository.
  const { repo, blocked } = fixture(t, { version: 1, git: { worktrees: { dir: '..trees' } } });
  writeFileSync(path.join(repo, '.gitignore'), '');
  const result = blocked({ branch: 'feat/x' });
  assert.equal(result.phase, 'preconditions', result.reason);
  assert.match(result.next, /Add "\.\.trees\/" to \.gitignore/);
});

test('a failing bootstrap keeps the worktree and reports the end of its output and the command to rerun', (t) => {
  const { repo, blocked } = fixture(t, { version: 1, git: { worktrees: { bootstrap: 'pwd > where.txt; for i in $(seq 1 30); do echo line $i; done; echo broke >&2; exit 3' } } });
  const result = blocked({ branch: 'feat/x' });
  const dir = path.join(repo, '.worktrees/x');
  assert.equal(result.phase, 'bootstrap');
  assert.match(result.reason, new RegExp(`^the worktree ${dir} was created, but its bootstrap failed:\\n`));
  assert.match(result.reason, /line 30\nbroke$/);
  assert.doesNotMatch(result.reason, /line 1\n/, 'only the end of the output');
  assert.match(result.next, /^sh -c 'command cd '\\''.*\/\.worktrees\/x'\\'' \|\| exit 1; pwd > where\.txt; for i/, 'the rerun names the worktree in a shell of its own');
  rmSync(path.join(dir, 'where.txt'));
  const rerun = spawnSync('sh', ['-c', result.next], { cwd: repo, encoding: 'utf8' });
  assert.deepEqual([rerun.status, rerun.stderr.trim()], [3, 'broke'], 'the rerun runs the whole bootstrap again, with its status');
  const after = spawnSync('sh', ['-c', `${result.next}; pwd`], { cwd: repo, encoding: 'utf8' });
  assert.equal(after.stdout.trim().split('\n').at(-1), realpathSync(repo), 'the rerun leaves the calling shell where it was');
  assert.equal(readFileSync(path.join(dir, 'where.txt'), 'utf8').trim(), realpathSync(dir), 'the bootstrap reruns in the worktree');
  assert.equal(existsSync(path.join(repo, 'where.txt')), false);
  assert.equal(existsSync(dir), true);
});

test('a new worktree no git hook can run in is refused by that path, and the worktree is kept for the fix', (t) => {
  const { repo, git, create, blocked, fromBelow } = fixture(t);
  // husky's folder, as the lesson met it: its install builds `.husky/_` and git ignores it, so it is in the main
  // checkout and in no worktree that never ran that install, where git then starts no hook and says nothing.
  mkdirSync(path.join(repo, '.husky/_'), { recursive: true });
  // process-proof: git resolves a relative hooks path against each checkout's own top, and only its config says so.
  git('config', 'core.hooksPath', '.husky/_');
  const dir = path.join(repo, '.worktrees/x');
  const result = blocked({ branch: 'feat/x' });
  assert.equal(result.phase, 'hooks');
  assert.ok(result.reason.startsWith(`the worktree ${dir} was created, but no git hook can run in it: `), result.reason);
  assert.ok(result.reason.includes(path.join(dir, '.husky/_')), 'the path git looks at is named');
  assert.ok(result.next.includes(`git.worktrees.bootstrap in ${path.join(repo, '.aidrian/config.json')}`), 'the file by its own path');
  assert.ok(result.next.includes(`run it inside ${dir}`), 'the fix runs inside the worktree this run left');
  // The whole line, not a substring: prose on either side of a command joins its last argument.
  assert.deepEqual(result.next.split('\n').slice(1), [`aidrian check --project '${dir}'`], 'the repair ends at the command that judges it, alone on its line');
  assert.ok(!/remove|delete/u.test(result.next), 'removing it would leave the branch, and the next run at confirm-reuse');
  assert.equal(existsSync(dir), true, 'kept, as a failed bootstrap keeps it, so the fix can run in it');

  // A call from a folder below the project root names the same file, which a path relative to that root would not.
  mkdirSync(path.join(repo, 'sub'));
  const below = fromBelow(path.join(repo, 'sub'), { branch: 'feat/z' });
  assert.equal(below.phase, 'hooks');
  assert.ok(below.nextStep.includes(`git.worktrees.bootstrap in ${path.join(repo, '.aidrian/config.json')}`), below.nextStep);

  // process-proof: a project that configures no hooks path at all is git's own default, and the gate must pass it.
  git('config', '--unset', 'core.hooksPath');
  assert.equal(create({ branch: 'feat/y' }).status, 'created', 'nothing configured is nothing to refuse');
});

test('the hooks a bootstrap installs are judged after it ran, and one it leaves missing names its rerun', (t) => {
  const { repo, git, create, blocked } = fixture(t, { version: 1, git: { worktrees: { bootstrap: 'mkdir -p .husky/_' } } });
  mkdirSync(path.join(repo, '.husky/_'), { recursive: true });
  // process-proof: the same config both checkouts read, so only the bootstrap can make the worktree's folder appear.
  git('config', 'core.hooksPath', '.husky/_');
  assert.equal(create({ branch: 'feat/x' }).status, 'created', 'the bootstrap installed them before the check read them');
  assert.equal(existsSync(path.join(repo, '.worktrees/x/.husky/_')), true);

  mkdirSync(path.join(repo, '.hooks'));
  // process-proof: the hooks path the bootstrap does not install, read where a commit in the worktree would read it.
  git('config', 'core.hooksPath', '.hooks');
  const result = blocked({ branch: 'feat/y' });
  const dir = path.join(repo, '.worktrees/y');
  assert.equal(result.phase, 'hooks');
  assert.ok(result.reason.includes(path.join(dir, '.hooks')), result.reason);
  assert.ok(result.next.startsWith(`Make git.worktrees.bootstrap in ${path.join(repo, '.aidrian/config.json')} install this checkout's git hooks`), result.next);
  assert.ok(result.next.includes(`run its new value inside ${dir}`), 'the new value, since a fix to the key is not what the old one runs');
  const lines = result.next.split('\n');
  assert.equal(lines.length, 3, 'the prose, then one line a command');
  assert.ok(lines[1].startsWith('sh -c ') && lines[1].includes('mkdir -p .husky/_'), 'the value configured now, alone on its line');
  assert.equal(lines[2], `aidrian check --project '${dir}'`, 'a bootstrap can exit 0 and leave the folder missing');
});

test('the recovery command reaches its judge whole, from a repository path a shell would split', (t) => {
  const { base, repo, git, blocked } = fixture(t, { version: 1 }, { name: 'my repo' });
  mkdirSync(path.join(repo, '.husky/_'), { recursive: true });
  // process-proof: git refuses a hooks path no checkout of this repository holds only when its own config says so.
  git('config', 'core.hooksPath', '.husky/_');
  const dir = path.join(repo, '.worktrees/x');
  const result = blocked({ branch: 'feat/x' });
  assert.equal(result.phase, 'hooks');
  const line = result.next.split('\n').at(-1);
  // An `aidrian` that prints the arguments it is given, so the line runs as it is printed, command name and all.
  const bin = path.join(base, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'aidrian'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  // process-proof: a shell is what splits a command line, so only a shell running this line says what its judge gets.
  const run = spawnSync('sh', ['-c', line], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.deepEqual(run.stdout.split('\n').slice(0, -1), ['check', '--project', dir], 'the judge is given the whole path and nothing joined to it');
});

test('the judging check is given this project, not the top of a checkout that holds another', (t) => {
  // A repository whose project folder sits under a subdirectory, and a root project `aidrian check` would find
  // instead, both committed, so the new checkout holds the one the wrong argument would reach.
  const { repo, project, git, blocked } = fixture(t, { version: 1 }, { at: 'packages/app', alsoAtTop: true });
  mkdirSync(path.join(project, '.husky/_'), { recursive: true });
  // process-proof: the worktree is judged where a commit in it would read its hooks path, which only git resolves.
  git('config', 'core.hooksPath', 'packages/app/.husky/_');
  const result = blocked({ branch: 'feat/x' });
  assert.equal(result.phase, 'hooks', result.reason);
  // The worktrees folder of a project below the top is the repository's own, so the new checkout holds both projects.
  const dir = path.join(repo, '.worktrees/x');
  assert.equal(existsSync(path.join(dir, '.aidrian/config.json')), true, 'the top project is there to be reached by the wrong argument');
  assert.equal(result.next.split('\n').at(-1), `aidrian check --project '${path.join(dir, 'packages/app')}'`, 'this project in the new checkout, not its top');
});

test('a project of the repository whose folder name begins with two dots is still its own project', (t) => {
  // `path.relative` answers `..app` for it, which a `..` prefix reads as a folder outside the checkout.
  const { repo, project, git, blocked } = fixture(t, { version: 1 }, { at: '..app', alsoAtTop: true });
  mkdirSync(path.join(project, '.husky/_'), { recursive: true });
  // process-proof: the hooks path a commit in the new checkout would read, which only git resolves against its top.
  git('config', 'core.hooksPath', '..app/.husky/_');
  const result = blocked({ branch: 'feat/x' });
  assert.equal(result.phase, 'hooks', result.reason);
  const dir = path.join(repo, '.worktrees/x');
  assert.equal(result.next.split('\n').at(-1), `aidrian check --project '${path.join(dir, '..app')}'`, 'a folder named ..app is inside the checkout');
});

test('the bootstrap rerun line runs nothing when its worktree is gone', (t) => {
  const { repo, blocked } = fixture(t, { version: 1, git: { worktrees: { bootstrap: 'touch ran.txt; exit 3' } } });
  const result = blocked({ branch: 'feat/x' });
  rmSync(path.join(repo, '.worktrees/x'), { recursive: true, force: true });
  const rerun = spawnSync('sh', ['-c', result.next], { cwd: repo, encoding: 'utf8' });
  assert.equal(rerun.status, 1);
  assert.equal(existsSync(path.join(repo, 'ran.txt')), false, 'no step of the bootstrap ran in the caller');
  // An exported shell function named cd that does nothing is passed over.
  const shadowed = spawnSync('sh', ['-c', result.next], { cwd: repo, encoding: 'utf8', env: { ...process.env, 'BASH_FUNC_cd%%': '() { return 0; }' } });
  assert.notEqual(shadowed.status, 3);
  assert.equal(existsSync(path.join(repo, 'ran.txt')), false, 'a cd function does not run the bootstrap in the caller');
});

test('without an origin the base is the local default branch, and worktrees.dir moves the folder', (t) => {
  const { base, repo, create } = fixture(t, { version: 1, git: { defaultBranch: 'main', worktrees: { dir: '../trees' } } }, { origin: false });
  const result = create({ branch: 'feat/x' });
  assert.deepEqual([result.base, result.worktree_path], ['main', path.join(base, 'trees/x')]);
  assert.equal(existsSync(path.join(repo, '.worktrees')), false);
});

test('the command prints one JSON line, and a blocked run exits 1 with phase, reason, and next step', (t) => {
  const { repo } = fixture(t);
  const run = (args) => spawnSync(CLI, ['worktree', ...args], { cwd: repo, encoding: 'utf8' });
  const plan = run(['new', 'feat/x', '--plan']);
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(JSON.parse(plan.stdout).status, 'planned');
  const bad = run(['new', 'feat/x', '--base', 'nope']);
  assert.equal(bad.status, 1);
  assert.deepEqual(Object.keys(JSON.parse(bad.stdout)), ['status', 'phase', 'reason', 'next_step']);
  assert.match(run(['new']).stderr, /^usage: aidrian worktree new BRANCH/);
});
