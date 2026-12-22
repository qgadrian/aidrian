// lib/git-answers.mjs: an answer of git's is given again only while it is still what git would say. One repository goes
// through every kind of change the kept questions depend on, and after each, every kept answer is held against a git
// started for it.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { parseOnce } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { forgetGitAnswers, keptAnswer } from '../plugins/aidrian/lib/git-answers.mjs';
import { runGit, stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';

const POSIX = { skip: process.platform === 'win32' };
// process-proof: each kept answer is held against what a real git says at that moment
const real = (args, cwd, env = process.env) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
const shown = ({ status, stdout, stderr }) => ({ status, stdout, stderr });

// `git <args>` through keptAnswer: { ran, answer }, whether git was started for it, and what it gave.
function ask(args, cwd, { env = process.env, form = 'utf8', system = () => [] } = {}) {
  let ran = 0;
  const answer = keptAnswer({ args, cwd, env, form }, () => (ran += 1, real(args, cwd, env)), system);
  assert.ok(ran <= 1, 'git runs once at most for a question');
  return { ran: ran === 1, answer: shown(answer) };
}

function folder(t) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-git-answers-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  t.after(forgetGitAnswers);
  forgetGitAnswers();
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(base, 'global') };
  writeFileSync(env.GIT_CONFIG_GLOBAL, readFileSync(process.env.GIT_CONFIG_GLOBAL));
  const dir = path.join(base, 'repo');
  mkdirSync(path.join(dir, 'sub'), { recursive: true });
  const git = (...args) => {
    const done = real(args, dir, env);
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.trim();
  };
  return { base, dir, env, git, write: (file, text) => writeFileSync(path.join(dir, file), text) };
}

// The questions asked after each change, about the first commit `first` where one is named.
const questions = (first) => [
  ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', '--show-toplevel'],
  ['rev-parse', '--is-shallow-repository'],
  ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
  ['rev-parse', '--verify', '--quiet', 'refs/heads/main^{commit}'],
  ['rev-parse', '--verify', '--quiet', 'refs/heads/other^{commit}'],
  ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD^{commit}'],
  ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'],
  ['config', '--get', 'remote.origin.url'],
  ['config', 'user.name'],
  ['config', '--list', '--show-scope', '-z'],
  ['remote'],
  ['remote', 'get-url', 'origin'],
  ['show', `${first}:./a.txt`],
  ['show', `${first}:missing.txt`],
  ['show', 'HEAD:b.txt'],
  ['cat-file', '-e', `${first}:a.txt`],
  ['ls-tree', '-r', '--name-only', 'HEAD'],
  ['merge-base', '--is-ancestor', first, first],
  ['ls-files', '--error-unmatch', '--', ':(icase)B.txt'],
];

// The ones whose answer depends on the folder below the top.
const below = (first) => [questions(first)[0], ['rev-parse', '--show-prefix'], ['show', `${first}:./a.txt`]];

test('after every kind of change, each kept answer is what git says now, and a question asked again with no change starts no git', POSIX, (t) => {
  const { base, dir, env, git, write } = folder(t);
  git('init', '-q', '-b', 'main');
  write('a.txt', 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'one');
  const first = git('rev-parse', 'HEAD');
  const sub = path.join(dir, 'sub');
  const meta = (file) => path.join(dir, '.git', file);
  const changes = {
    'nothing yet': () => {},
    'a file staged': () => (write('b.txt', 'b\n'), git('add', 'b.txt')),
    'a commit': () => git('commit', '-q', '-m', 'two'),
    'a file unstaged again': () => git('rm', '-q', '--cached', 'b.txt'),
    'a branch made': () => git('branch', 'other', first),
    'a branch moved by a write to its file': () => writeFileSync(meta('refs/heads/other'), `${git('rev-parse', 'HEAD')}\n`),
    'refs packed': () => git('pack-refs', '--all'),
    'a packed branch moved': () => git('update-ref', 'refs/heads/other', first),
    'a branch removed': () => git('branch', '-D', 'other'),
    'a tag git takes for the branch': () => git('update-ref', 'refs/tags/refs/heads/other', first),
    'that tag packed': () => git('pack-refs', '--all'),
    'a packed branch moved in its file': () => (git('update-ref', 'refs/heads/other', first), git('pack-refs', '--all'), ask(['rev-parse', '--verify', '--quiet', 'refs/heads/other^{commit}'], dir, { env }), writeFileSync(meta('packed-refs'), readFileSync(meta('packed-refs'), 'utf8').replace(`${first} refs/heads/other`, `${git('rev-parse', 'HEAD')} refs/heads/other`))),
    'a remote added': () => git('remote', 'add', 'origin', 'https://example.com/a.git'),
    'a remote moved': () => git('remote', 'set-url', 'origin', 'https://example.com/b.git'),
    'a remote head': () => (git('update-ref', 'refs/remotes/origin/main', first), git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')),
    'the branch a remote head points at moved': () => git('update-ref', 'refs/remotes/origin/main', 'HEAD'),
    'another branch checked out': () => git('checkout', '-q', '-f', '-b', 'feat', first),
    'a detached head': () => git('checkout', '-q', '--detach', first),
    'the user`s config': () => appendFileSync(env.GIT_CONFIG_GLOBAL, '[commit]\n\tgpgsign = true\n'),
    'the repository`s config': () => git('config', 'user.name', 'Someone else'),
    'a worktree`s own config': () => (git('config', 'extensions.worktreeConfig', 'true'), git('config', '--worktree', 'user.name', 'Worktree')),
    'that config alone again': () => git('config', '--worktree', 'user.name', 'Worktree again'),
    'a rewritten address in the user`s config': () => appendFileSync(env.GIT_CONFIG_GLOBAL, '[url "https://mirror.example/"]\n\tinsteadOf = https://example.com/\n'),
    'a shallow history': () => writeFileSync(meta('shallow'), `${first}\n`),
    'a config that includes another': () => (writeFileSync(path.join(base, 'more'), '[user]\n\tname = Included\n'), git('config', 'include.path', path.join(base, 'more'))),
    'a change in the included file alone': () => writeFileSync(path.join(base, 'more'), '[user]\n\tname = Included again\n'),
    'a repository made in the subfolder': () => real(['init', '-q', '-b', 'inner', sub], base, env),
    'that repository gone': () => rmSync(path.join(sub, '.git'), { recursive: true }),
    'the git folder gone': () => renameSync(meta(''), path.join(base, 'away')),
    'a file that points at it': () => write('.git', `gitdir: ${path.join(base, 'away')}\n`),
    'a link to it': () => (rmSync(path.join(dir, '.git')), symlinkSync(path.join(base, 'away'), path.join(dir, '.git'))),
  };
  for (const [name, change] of Object.entries(changes)) {
    change();
    for (const [cwd, args] of [...questions(first).map((each) => [dir, each]), ...below(first).map((each) => [sub, each])]) {
      const { ran, answer } = ask(args, cwd, { env });
      // An answer git just gave needs no second git to hold it against.
      if (!ran) assert.deepEqual(answer, shown(real(args, cwd, env)), `${name}: git ${args.join(' ')} in ${path.basename(cwd)}`);
    }
    // `git remote get-url` of a remote that is not there exits 2, which is no kept answer.
    const starts = { 'nothing yet': ['remote get-url origin'], 'a remote head': [] }[name];
    if (starts) assert.deepEqual(questions(first).filter((args) => ask(args, dir, { env }).ran).map((args) => args.join(' ')), starts, `${name}: only these start git again`);
  }
});

test('in no repository the answer is kept, and `git init` in the folder or above it ends it', POSIX, (t) => {
  const { base, dir, env } = folder(t);
  const roots = questions('0'.repeat(40))[0];
  assert.equal(ask(roots, dir, { env }).answer.status, 128);
  assert.equal(ask(roots, dir, { env }).ran, false, 'no folder above holds a repository, so git need not say so again');
  // process-proof: a repository made above the folder must end the kept answer that there is none
  real(['init', '-q', base], base, env);
  assert.deepEqual(ask(roots, dir, { env }).answer, { status: 0, stdout: `${base}/.git\n${base}/.git\n${base}\n`, stderr: '' });
});

test('each folder, environment, and option has its own answer', POSIX, (t) => {
  const { base, dir, env, git } = folder(t);
  git('init', '-q', '-b', 'main');
  const name = ['config', 'user.name'];
  assert.equal(ask(name, dir, { env }).ran, true);
  const other = { ...env, GIT_CONFIG_GLOBAL: path.join(base, 'other') };
  writeFileSync(other.GIT_CONFIG_GLOBAL, '[user]\n\tname = Other\n');
  assert.equal(ask(name, dir, { env: other }).answer.stdout, 'Other\n');
  assert.equal(ask(name, dir, { env }).answer.stdout, 'aidrian tests\n');
  assert.equal(ask(name, dir, { env: { ...env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Set' } }).answer.stdout, 'Set\n');
  assert.equal(ask(name, dir, { env, form: 'other' }).ran, true, 'another form');
  assert.equal(ask(['rev-parse', '--show-prefix'], path.join(dir, 'sub'), { env }).answer.stdout, 'sub/\n');
  assert.equal(ask(['rev-parse', '--show-prefix'], dir, { env }).answer.stdout, '\n');
});

test('a call that can point git elsewhere, reads more than the kept files, or writes always starts git', POSIX, (t) => {
  const { dir, env, git, write } = folder(t);
  git('init', '-q', '-b', 'main');
  write('a.txt', 'a\n');
  git('add', '.');
  git('commit', '-q', '-m', 'one');
  const twice = (args, options) => (ask(args, dir, options), ask(args, dir, options).ran);
  const folders = ['rev-parse', '--show-toplevel'];
  assert.equal(twice(folders, { env }), false);
  for (const more of [{ GIT_DIR: path.join(dir, '.git') }, { GIT_CEILING_DIRECTORIES: dir }, { GIT_CONFIG_PARAMETERS: "'user.name=x'" }, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'include.path', GIT_CONFIG_VALUE_0: '/x' }, { GIT_CONFIG_GLOBAL: 'relative' }]) {
    assert.equal(twice(folders, { env: { ...env, ...more } }), true, Object.keys(more).join());
  }
  assert.equal(twice(folders, { env, form: null }), true, 'a call whose options are not known');
  for (const args of [
    ['rev-parse', 'main'], ['rev-parse', 'HEAD~0'], ['rev-parse', '--verify', 'HEAD@{0}'], ['rev-parse', '--all'], ['show', 'HEAD'], ['show', ':a.txt'], ['status', '--porcelain'],
    ['ls-files'], ['diff', '--name-only'], ['log', '-1', '--format=%H'], ['worktree', 'list'], ['config', 'user.name', 'X'], ['config', '--file', 'x', '--list'], ['-C', dir, ...folders], ['rev-parse', '--verify', '--quiet', 'refs/heads/../../HEAD'],
  ]) assert.equal(twice(args, { env }), true, args.join(' '));
});

test('a linked worktree has its own head, and a broken one ends every answer', POSIX, (t) => {
  const { base, dir, env, git } = folder(t);
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const linked = path.join(base, 'linked');
  git('worktree', 'add', '-q', '-b', 'task', linked);
  const [roots, head] = [questions('')[0], ['symbolic-ref', '--quiet', '--short', 'HEAD']];
  const own = path.join(dir, '.git/worktrees/linked/HEAD');
  assert.deepEqual([dir, linked].map((cwd) => ask(head, cwd, { env }).answer.stdout), ['main\n', 'task\n']);
  assert.equal(ask(roots, linked, { env }).answer.stdout, `${dir}/.git\n${path.dirname(own)}\n${linked}\n`);
  assert.equal(ask(roots, linked, { env }).ran, false);
  writeFileSync(own, 'ref: refs/heads/main\n');
  assert.deepEqual([dir, linked].map((cwd) => ask(head, cwd, { env }).answer.stdout), ['main\n', 'main\n']);
  ask(roots, linked, { env });
  writeFileSync(own, 'nothing git knows\n');
  assert.equal(ask(roots, linked, { env }).answer.status, 128, 'to git, this is no repository now');
});

test('a missing commit is asked for again, since a fetch can bring it with no ref changed', POSIX, (t) => {
  const { dir, env, git } = folder(t);
  git('init', '-q', '-b', 'main');
  const gone = ['rev-parse', '--verify', '--quiet', `${'1'.repeat(40)}^{commit}`];
  assert.equal(ask(gone, dir, { env }).answer.status, 1);
  assert.equal(ask(gone, dir, { env }).ran, true);
  // A branch that names a commit the repository does not hold.
  writeFileSync(path.join(dir, '.git/refs/heads/broken'), `${'1'.repeat(40)}\n`);
  const broken = ['rev-parse', '--verify', '--quiet', 'refs/heads/broken^{commit}'];
  assert.equal(ask(broken, dir, { env }).answer.status === 0, false);
  assert.equal(ask(broken, dir, { env }).ran, true);
});

test('a repository that changes while git answers keeps no answer', POSIX, (t) => {
  const { dir, env, git } = folder(t);
  git('init', '-q', '-b', 'main');
  const args = ['config', 'user.name'];
  git('config', 'user.name', 'Before');
  const during = keptAnswer({ args, cwd: dir, env, form: 'utf8' }, () => {
    git('config', 'user.name', 'For a moment');
    return real(args, dir, env);
  }, () => []);
  assert.equal(during.stdout, 'For a moment\n');
  git('config', 'user.name', 'Before');
  assert.equal(ask(args, dir, { env }).answer.stdout, 'Before\n', 'the files are again as they were before that answer');
});

test('the system`s config is looked for only when a question comes back, and a change in it ends the answer', POSIX, (t) => {
  const { base, dir, env: { GIT_CONFIG_NOSYSTEM, ...env }, git } = folder(t);
  git('init', '-q', '-b', 'main');
  const file = path.join(base, 'system');
  let looked = 0;
  const system = () => (looked += 1, [file]);
  const args = ['config', '--get', 'remote.origin.url'];
  assert.deepEqual([ask(args, dir, { env, system }).ran, looked], [true, 0], 'one question costs no second git call');
  assert.deepEqual([ask(args, dir, { env, system }).ran, looked], [true, 1]);
  assert.deepEqual([ask(args, dir, { env, system }).ran, looked], [false, 1]);
  writeFileSync(file, '[core]\n\tpager = cat\n');
  assert.equal(ask(args, dir, { env, system }).ran, true);
  assert.equal(ask(args, dir, { env, system: () => assert.fail('its place is known') }).ran, false);
  forgetGitAnswers();
  for (let i = 0; i < 3; i += 1) assert.equal(ask(args, dir, { env, system: () => null }).ran, true, 'a git that cannot name it');
});

test('runGit keeps answers, and a test`s own spawn sees every call', POSIX, (t) => {
  const { dir, git } = folder(t);
  git('init', '-q', '-b', 'main');
  const before = runGit(['rev-parse', '--show-toplevel'], dir);
  assert.deepEqual(shown(runGit(['rev-parse', '--show-toplevel'], dir)), shown(before));
  t.after(() => stubGitSpawn());
  stubGitSpawn(() => ({ status: 0, stdout: 'faked', stderr: '' }));
  assert.equal(runGit(['rev-parse', '--show-toplevel'], dir).stdout, 'faked');
});

test('a config file parsed alone is parsed again once its text changes', POSIX, (t) => {
  const { base } = folder(t);
  const file = path.join(base, 'config');
  writeFileSync(file, '[a]\n\tb = 1\n');
  let ran = 0;
  const parse = () => parseOnce(file, process.env.PATH, () => (ran += 1, real(['config', '--file', file, '--list'], base)));
  assert.deepEqual([parse().stdout, parse().stdout, ran], ['a.b=1\n', 'a.b=1\n', 1]);
  writeFileSync(file, '[core]\n\tsshCommand = x\n');
  assert.deepEqual([parse().stdout, ran], ['core.sshcommand=x\n', 2]);
  writeFileSync(file, '[broken\n');
  assert.deepEqual([parse().status !== 0, parse().status !== 0, ran], [true, true, 4], 'a failed parse is never kept');
});
