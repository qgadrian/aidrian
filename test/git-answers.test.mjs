// lib/git-answers.mjs: an answer of git's is given again only while it is still what git would say. One repository goes
// through every kind of change the kept questions depend on, and after each, every kept answer is held against a git
// started for it.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { parseOnce, readRegular } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { forgetGitAnswers, keptAnswer } from '../plugins/aidrian/lib/git-answers.mjs';
import { resetGitStall, runGit, stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { recordBlock } from '../plugins/aidrian/lib/hook-deny.mjs';
import { noteDenial } from '../plugins/aidrian/lib/lesson-signals.mjs';
import { fileAt } from '../plugins/aidrian/lib/review/diff.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const POSIX = { skip: process.platform === 'win32' && `${SKIP_REQUIRES}a POSIX platform` };
// process-proof: the one place this file starts git, past everything lib/git.mjs keeps
const real = (args, cwd, env = process.env) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
const shown = ({ status, stdout, stderr }) => ({ status, stdout, stderr });

// `git <args>` through keptAnswer: { ran, answer }, whether git was started for it, and what it gave.
function ask(args, cwd, { env = process.env, form = 'utf8', system = () => [] } = {}) {
  let ran = 0;
  const answer = keptAnswer({ args, cwd, env, form }, () => {
    ran += 1;
    // process-proof: a question no kept answer fits must reach a real git, whose answer is then kept
    return real(args, cwd, env);
  }, system);
  assert.ok(ran <= 1, 'git runs once at most for a question');
  return { ran: ran === 1, answer: shown(answer) };
}

// A new repository folder with the subfolder `sub`, a user config of its own, and `run(steps)`, which takes each step in
// order: the arguments of a git command that must pass, or a function that changes files itself.
function folder(t, ...steps) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-git-answers-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  t.after(forgetGitAnswers);
  forgetGitAnswers();
  // The language too, beside the preload's own pin of it (scripts/test-state.mjs): the cases below read git's report of
  // a folder in no repository, which it writes in the language of the shell it ran in.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(base, 'global'), LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C' };
  writeFileSync(env.GIT_CONFIG_GLOBAL, readFileSync(process.env.GIT_CONFIG_GLOBAL));
  const dir = path.join(base, 'repo');
  mkdirSync(path.join(dir, 'sub'), { recursive: true });
  const run = (list) => list.map((step) => {
    if (typeof step === 'function') return step();
    // process-proof: only git's own writes show which files a change touches, so none is imitated
    const done = real(step, dir, env);
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.trim();
  }).at(-1);
  run(steps);
  return { base, dir, env, run, write: (file, text) => writeFileSync(path.join(dir, file), text) };
}
const INIT = ['init', '-q', '-b', 'main'];
const EMPTY_COMMIT = ['commit', '-q', '--allow-empty', '-m', 'one'];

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
  ['show', `${first}:./a.txt`, '--'],
  ['show', `${first}:missing.txt`, '--'],
  ['show', 'HEAD:b.txt', '--'],
  ['cat-file', '-e', `${first}:a.txt`],
  ['ls-tree', '-r', '--name-only', 'HEAD'],
  ['merge-base', '--is-ancestor', first, first],
  ['ls-files', '--error-unmatch', '--', ':(icase)B.txt'],
];

// The ones whose answer depends on the folder below the top.
const below = (first) => [questions(first)[0], ['rev-parse', '--show-prefix'], ['show', `${first}:./a.txt`, '--']];

test('after every kind of change, each kept answer is what git says now, and a question asked again with no change starts no git', POSIX, (t) => {
  const { base, dir, env, run, write } = folder(t, INIT);
  run([() => write('a.txt', 'one\n'), ['add', '.'], ['commit', '-q', '-m', 'one']]);
  const first = run([['rev-parse', 'HEAD']]);
  const sub = path.join(dir, 'sub');
  const meta = (file) => path.join(dir, '.git', file);
  const edit = (file, change) => () => writeFileSync(file, change(readFileSync(file, 'utf8')));
  const head = () => run([['rev-parse', 'HEAD']]);
  const other = ['rev-parse', '--verify', '--quiet', 'refs/heads/other^{commit}'];
  const changes = {
    'nothing yet': [],
    'a file staged': [() => write('b.txt', 'b\n'), ['add', 'b.txt']],
    'a commit': [['commit', '-q', '-m', 'two']],
    'a file unstaged again': [['rm', '-q', '--cached', 'b.txt']],
    'a branch made': [['branch', 'other', first]],
    'a branch moved by a write to its file': [() => writeFileSync(meta('refs/heads/other'), `${head()}\n`)],
    'refs packed': [['pack-refs', '--all']],
    'a packed branch moved': [['update-ref', 'refs/heads/other', first]],
    'a branch removed': [['branch', '-D', 'other']],
    'a tag git takes for the branch': [['update-ref', 'refs/tags/refs/heads/other', first]],
    'that tag packed': [['pack-refs', '--all']],
    'a packed branch moved in its file': [
      ['update-ref', 'refs/heads/other', first], ['pack-refs', '--all'], () => ask(other, dir, { env }),
      () => edit(meta('packed-refs'), (text) => text.replace(`${first} refs/heads/other`, `${head()} refs/heads/other`))(),
    ],
    'a remote added': [['remote', 'add', 'origin', 'https://example.com/a.git']],
    'a remote moved': [['remote', 'set-url', 'origin', 'https://example.com/b.git']],
    'a remote head': [['update-ref', 'refs/remotes/origin/main', first], ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']],
    'the branch a remote head points at moved': [['update-ref', 'refs/remotes/origin/main', 'HEAD']],
    'another branch checked out': [['checkout', '-q', '-f', '-b', 'feat', first]],
    'a detached head': [['checkout', '-q', '--detach', first]],
    'the user`s config': [edit(env.GIT_CONFIG_GLOBAL, (text) => `${text}[commit]\n\tgpgsign = true\n`)],
    'the repository`s config': [['config', 'user.name', 'Someone else']],
    'a worktree`s own config': [['config', 'extensions.worktreeConfig', 'true'], ['config', '--worktree', 'user.name', 'Worktree']],
    'that config alone again': [['config', '--worktree', 'user.name', 'Worktree again']],
    'a rewritten address in the user`s config': [edit(env.GIT_CONFIG_GLOBAL, (text) => `${text}[url "https://mirror.example/"]\n\tinsteadOf = https://example.com/\n`)],
    'a shallow history': [() => writeFileSync(meta('shallow'), `${first}\n`)],
    'a config that includes another': [() => writeFileSync(path.join(base, 'more'), '[user]\n\tname = Included\n'), ['config', 'include.path', path.join(base, 'more')]],
    'a change in the included file alone': [() => writeFileSync(path.join(base, 'more'), '[user]\n\tname = Included again\n')],
    'a repository made in the subfolder': [['init', '-q', '-b', 'inner', sub]],
    'that repository gone': [() => rmSync(path.join(sub, '.git'), { recursive: true })],
    'the git folder gone': [() => renameSync(meta(''), path.join(base, 'away'))],
    'a file that points at it': [() => write('.git', `gitdir: ${path.join(base, 'away')}\n`)],
    'a link to it': [() => rmSync(path.join(dir, '.git')), () => symlinkSync(path.join(base, 'away'), path.join(dir, '.git'))],
  };
  for (const [name, steps] of Object.entries(changes)) {
    run(steps);
    for (const [cwd, args] of [...questions(first).map((each) => [dir, each]), ...below(first).map((each) => [sub, each])]) {
      const { ran, answer } = ask(args, cwd, { env });
      // An answer git just gave needs no second git to hold it against.
      if (ran) continue;
      // process-proof: an answer given without git is held against what a real git says at that moment
      const now = shown(real(args, cwd, env));
      assert.deepEqual(answer, now, `${name}: git ${args.join(' ')} in ${path.basename(cwd)}`);
    }
    // Git exits 2 for a remote that is not there and 128 for a path a commit lacks, and neither is a kept answer.
    const missing = `show ${first}:missing.txt --`;
    const starts = { 'nothing yet': ['remote get-url origin', missing, 'show HEAD:b.txt --'], 'a remote head': [missing] }[name];
    if (starts) assert.deepEqual(questions(first).filter((args) => ask(args, dir, { env }).ran).map((args) => args.join(' ')), starts, `${name}: only these start git again`);
  }
});

test('in no repository the answer is kept, and `git init` in the folder or above it ends it', POSIX, (t) => {
  const { base, dir, env, run } = folder(t);
  const roots = questions('0'.repeat(40))[0];
  assert.equal(ask(roots, dir, { env }).answer.status, 128);
  assert.equal(ask(roots, dir, { env }).ran, false, 'no folder above holds a repository, so git need not say so again');
  run([['init', '-q', base]]);
  assert.deepEqual(ask(roots, dir, { env }).answer, { status: 0, stdout: `${base}/.git\n${base}/.git\n${base}\n`, stderr: '' });
});

test('in no repository a folder above written while git runs costs no answer that found nothing', POSIX, (t) => {
  const { base, dir, env } = folder(t);
  // A sibling suite making a folder of its own in the folder this fixture's own sits in, as every test file's process does
  // in the machine's temporary folder: it is above the fixture, so git climbed through it, and holds none of its files.
  const sibling = () => {
    const made = mkdtempSync(path.join(path.dirname(base), 'aidrian-sibling-'));
    t.after(() => rmSync(made, { recursive: true, force: true }));
  };
  // `git rev-parse` in no repository, which exits 128, and a config key that is in none of the files git read, which exits 1.
  for (const [args, status, kept] of [[questions('0'.repeat(40))[0], 128, true], [['config', '--get', 'remote.origin.url'], 1, true]]) {
    forgetGitAnswers();
    const during = keptAnswer({ args, cwd: dir, env, form: 'utf8' }, () => {
      const { answer } = ask(args, dir, { env, form: null });
      sibling();
      return answer;
    }, () => []);
    assert.equal(during.status, status, args.join(' '));
    const again = ask(args, dir, { env });
    assert.equal(again.ran, !kept, `${args.join(' ')} through a write in the folder above`);
    // process-proof: an answer kept through such a write must still be the one a fresh git gives, text and all
    assert.deepEqual(again.answer, shown(real(args, dir, env)), `${args.join(' ')} is still what git answers`);
  }
  // A machine whose temporary folder is a mount of its own: git stops the climb at that mount and reports it, which is
  // the same report of a climb that found no repository and must be kept the same way. The suite's own folders all
  // share one filesystem, so this is the text git 2.98.0 gave on a volume of its own, handed to the keep as git's answer.
  forgetGitAnswers();
  const stopped = { status: 128, stdout: '', stderr: 'fatal: not a git repository (or any parent up to mount point /Volumes)\nStopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).\n' };
  const boundary = (ask) => shown(keptAnswer({ args: questions('0'.repeat(40))[0], cwd: dir, env, form: 'utf8' }, ask, () => []));
  assert.deepEqual(boundary(() => (sibling(), { ...stopped })), stopped, 'the climb stopped at a mount point');
  assert.deepEqual(boundary(() => assert.fail('that answer was not kept')), stopped, 'and it is kept through a write in the folder above');
  // Which folder each one git climbed through is stays evidence for that answer as for any other, so another folder put
  // in one's place ends it, as a filesystem mounted over one would: a write in a folder is not the folder being another.
  forgetGitAnswers();
  const roots = questions('0'.repeat(40))[0];
  assert.deepEqual([ask(roots, dir, { env }).ran, ask(roots, dir, { env }).ran], [true, false]);
  renameSync(dir, path.join(base, 'away'));
  mkdirSync(dir, { recursive: true });
  assert.equal(ask(roots, dir, { env }).ran, true, 'another folder in the place of one git climbed through');
});

test('in no repository an answer a repository above for a moment could have given is not kept', POSIX, (t) => {
  const { dir, env, run } = folder(t);
  const sub = path.join(dir, 'sub');
  const own = path.join(dir, '.git');
  const held = ({ status, stdout }) => ({ status, stdout });
  // Each row is what git answers from `sub` while a repository stands in `dir`, which holds no file any answer is read
  // from, so only the marks of the folders git climbed through can say that one stood in them. Afterwards each must
  // read as the folder with no repository that `sub` is before and after, wording and all, which is why a real git is
  // asked for that one rather than its message written out here.
  //
  // The exit 1 of rows two to four is a repository's answer: git refuses each of those reads outside one, where it
  // exits 128 instead, and the harness reads that very difference as whether a machine may follow a team default
  // (`mayFollowTeamDefault` in lib/project.mjs). The last two carry a repository of the moment in what git said beside
  // the answer: a format git will not read warns and still exits 1 for a key that is nowhere, and a `.git` file naming
  // no repository exits 128 with that file's path.
  const unreadable = () => writeFileSync(path.join(own, 'config'), '[core]\n\trepositoryformatversion = 99\n');
  const gitfile = () => (rmSync(own, { recursive: true }), writeFileSync(own, `gitdir: ${path.join(dir, 'nowhere')}\n`));
  // `says` is what git must name of that moment, where naming it at all is the point of the row, whatever the wording.
  for (const [args, steps, moment, says] of [
    [['config', '--get', 'user.name'], [['config', 'user.name', 'For a moment']], { status: 0, stdout: 'For a moment\n' }],
    [['config', '--local', '--get', 'user.name'], [], { status: 1, stdout: '' }],
    [['ls-files', '--error-unmatch', '--', ':(icase)b.txt'], [], { status: 1, stdout: '' }],
    [['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], [], { status: 1, stdout: '' }],
    [['config', '--get', 'user.nothing'], [unreadable], { status: 1, stdout: '' }, ['99']],
    // Which path git names of the two is its own to choose, and it has chosen differently across the versions this
    // repository supports: the `.git` file itself, or the folder that file points at and that is not there.
    [questions('0'.repeat(40))[0], [gitfile], { status: 128, stdout: '' }, [own, path.join(dir, 'nowhere')]],
  ]) {
    forgetGitAnswers();
    const during = keptAnswer({ args, cwd: sub, env, form: 'utf8' }, () => {
      run([['init', '-q', dir], ...steps]);
      const { answer } = ask(args, sub, { env, form: null });
      rmSync(own, { recursive: true, force: true });
      return answer;
    }, () => []);
    assert.deepEqual(held(during), moment, `${args.join(' ')} with a repository above`);
    if (says) assert.ok(says.some((each) => during.stderr.includes(each)), `${args.join(' ')} must name one of ${says.join(' or ')} of that moment, and says: ${during.stderr}`);
    // process-proof: what a folder with no repository answers is git's to say, and the kept answer must be it word for word
    assert.deepEqual(ask(args, sub, { env }).answer, shown(real(args, sub, env)), `${args.join(' ')} once that repository is gone`);
  }
  // What the rule trusts instead: git's own `not a git repository` is its report of the climb it just made, so a
  // repository that stood above after it said so leaves that answer kept.
  forgetGitAnswers();
  const roots = questions('0'.repeat(40))[0];
  const nothing = keptAnswer({ args: roots, cwd: sub, env, form: 'utf8' }, () => {
    const { answer } = ask(roots, sub, { env, form: null });
    run([['init', '-q', dir]]);
    rmSync(own, { recursive: true });
    return answer;
  }, () => []);
  assert.equal(nothing.status, 128);
  const again = ask(roots, sub, { env });
  assert.equal(again.ran, false, 'git said it found no repository');
  // process-proof: a kept report of a climb that found none must be a fresh git's every byte, or NO_REPOSITORY has gone stale
  assert.deepEqual(again.answer, shown(real(roots, sub, env)), 'word for word what a folder with no repository answers');
});

test('each folder, environment, and option has its own answer', POSIX, (t) => {
  const { base, dir, env } = folder(t, INIT);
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
  const { dir, env, run, write } = folder(t, INIT);
  run([() => write('a.txt', 'a\n'), ['add', '.'], ['commit', '-q', '-m', 'one']]);
  const twice = (args, options) => (ask(args, dir, options), ask(args, dir, options).ran);
  const folders = ['rev-parse', '--show-toplevel'];
  assert.equal(twice(folders, { env }), false);
  for (const more of [{ GIT_DIR: path.join(dir, '.git') }, { GIT_CEILING_DIRECTORIES: dir }, { GIT_CONFIG_PARAMETERS: "'user.name=x'" }, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'include.path', GIT_CONFIG_VALUE_0: '/x' }, ...['core.worktree', 'Core.Bare', 'extensions.refStorage', 'core.repositoryFormatVersion'].map((key) => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: key, GIT_CONFIG_VALUE_0: 'false' })), { GIT_CONFIG_GLOBAL: 'relative' }]) {
    assert.equal(twice(folders, { env: { ...env, ...more } }), true, Object.values(more).join());
  }
  assert.equal(twice(folders, { env, form: null }), true, 'a call whose options are not known');
  for (const args of [
    ['rev-parse', 'main'], ['rev-parse', 'HEAD~0'], ['rev-parse', '--verify', 'HEAD@{0}'], ['rev-parse', '--all'], ['rev-parse', 'refs/heads/main'], ['show', 'HEAD'], ['show', 'HEAD:a.txt'], ['show', ':a.txt', '--'], ['status', '--porcelain'],
    ['ls-files'], ['diff', '--name-only'], ['log', '-1', '--format=%H'], ['worktree', 'list'], ['config', 'user.name', 'X'], ['config', '--file', 'x', '--list'], ['-C', dir, ...folders], ['rev-parse', '--verify', '--quiet', 'refs/heads/../../HEAD'],
  ]) assert.equal(twice(args, { env }), true, args.join(' '));
});

test('a linked worktree has its own head, and a broken one ends every answer', POSIX, (t) => {
  const { base, dir, env, run } = folder(t, INIT, EMPTY_COMMIT);
  const linked = path.join(base, 'linked');
  run([['worktree', 'add', '-q', '-b', 'task', linked]]);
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
  const { dir, env } = folder(t, INIT);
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
  const { dir, env, run } = folder(t, INIT);
  const args = ['config', 'user.name'];
  run([['config', 'user.name', 'Before']]);
  const during = keptAnswer({ args, cwd: dir, env, form: 'utf8' }, () => {
    run([['config', 'user.name', 'For a moment']]);
    return ask(args, dir, { env, form: null }).answer;
  }, () => []);
  assert.equal(during.stdout, 'For a moment\n');
  run([['config', 'user.name', 'Before']]);
  assert.equal(ask(args, dir, { env }).answer.stdout, 'Before\n', 'the files are again as they were before that answer');
  forgetGitAnswers();
  const swapped = keptAnswer({ args, cwd: dir, env, form: 'utf8' }, () => {
    run([['config', 'user.name', 'For a moment']]);
    const { answer } = ask(args, dir, { env, form: null });
    run([['config', 'user.name', 'Before']]);
    return answer;
  }, () => []);
  assert.equal(swapped.stdout, 'For a moment\n');
  assert.equal(ask(args, dir, { env }).answer.stdout, 'Before\n', 'nor is one kept when the same text is back before git is done');
  // What was not there before git ran, and is gone again once it is done.
  const none = { ...env, GIT_CONFIG_GLOBAL: path.join(dir, '../none') };
  const key = ['config', 'alias.moment'];
  const brief = keptAnswer({ args: key, cwd: dir, env: none, form: 'utf8' }, () => {
    writeFileSync(none.GIT_CONFIG_GLOBAL, '[alias]\n\tmoment = x\n');
    const { answer } = ask(key, dir, { env: none, form: null });
    rmSync(none.GIT_CONFIG_GLOBAL);
    return answer;
  }, () => []);
  assert.equal(brief.stdout, 'x\n');
  assert.equal(ask(key, dir, { env: none }).answer.status, 1, 'a user config of a moment');
  // Files that stay as they are, in a folder that is another one for a moment.
  const [first] = [run([EMPTY_COMMIT, ['rev-parse', 'HEAD']]), run([['commit', '-q', '--allow-empty', '-m', 'two']])];
  const main = ['rev-parse', '--verify', '--quiet', 'refs/heads/main^{commit}'];
  const [heads, away] = [path.join(dir, '.git/refs/heads'), path.join(dir, '.git/refs/away')];
  const other = keptAnswer({ args: main, cwd: dir, env, form: 'utf8' }, () => {
    renameSync(heads, away);
    mkdirSync(heads);
    writeFileSync(path.join(heads, 'main'), `${first}\n`);
    const { answer } = ask(main, dir, { env, form: null });
    rmSync(heads, { recursive: true });
    renameSync(away, heads);
    return answer;
  }, () => []);
  assert.equal(other.stdout, `${first}\n`);
  assert.equal(ask(main, dir, { env }).answer.stdout, `${run([['rev-parse', 'HEAD']])}\n`, 'another refs folder, for a moment');
  // A folder further up a branch's name, and a file written over in place, then back.
  run([['branch', 'a/b/c']]);
  const deep = ['rev-parse', '--verify', '--quiet', 'refs/heads/a/b/c^{commit}'];
  const [file, text] = [path.join(heads, 'a/b/c'), `${run([['rev-parse', 'HEAD']])}\n`];
  const swap = () => (renameSync(path.join(heads, 'a'), away), mkdirSync(path.dirname(file), { recursive: true }), writeFileSync(file, `${first}\n`));
  const back = () => (rmSync(path.join(heads, 'a'), { recursive: true }), renameSync(away, path.join(heads, 'a')));
  for (const [name, change, undo] of [['a folder above', swap, back], ['a file written in place', () => writeFileSync(file, `${first}\n`), () => writeFileSync(file, text)]]) {
    forgetGitAnswers();
    const given = keptAnswer({ args: deep, cwd: dir, env, form: 'utf8' }, () => {
      change();
      const { answer } = ask(deep, dir, { env, form: null });
      undo();
      return answer;
    }, () => []);
    assert.equal(given.stdout, `${first}\n`);
    assert.equal(ask(deep, dir, { env }).answer.stdout, text, name);
  }
  const top = ['rev-parse', '--show-toplevel'];
  const [sub, moved] = [path.join(dir, 'sub'), path.join(dir, 'moved')];
  const moment = keptAnswer({ args: top, cwd: sub, env, form: 'utf8' }, () => {
    run([['init', '-q', sub]]);
    const { answer } = ask(top, sub, { env, form: null });
    rmSync(path.join(sub, '.git'), { recursive: true });
    return answer;
  }, () => []);
  assert.equal(moment.stdout, `${sub}\n`);
  assert.equal(ask(top, sub, { env }).answer.stdout, `${dir}\n`, 'a repository of a moment');
  forgetGitAnswers();
  const own = path.join(dir, '.git');
  const without = keptAnswer({ args, cwd: dir, env, form: 'utf8' }, () => {
    renameSync(own, moved);
    run([INIT, ['config', 'user.name', 'For a moment']]);
    const { answer } = ask(args, dir, { env, form: null });
    rmSync(own, { recursive: true });
    renameSync(moved, own);
    return answer;
  }, () => []);
  assert.equal(without.stdout, 'For a moment\n');
  assert.equal(ask(args, dir, { env }).answer.stdout, 'Before\n', 'another git folder, for a moment');
});

test('the system`s config is looked for only when a question comes back, and a change in it ends the answer', POSIX, (t) => {
  const { base, dir, env: { GIT_CONFIG_NOSYSTEM, ...env } } = folder(t, INIT);
  const file = path.join(base, 'system');
  let looked = 0;
  const system = () => (looked += 1, [file]);
  const args = ['config', '--get', 'remote.origin.url'];
  assert.deepEqual([ask(args, dir, { env, system }).ran, looked], [true, 0], 'one question costs no second git call');
  for (const time of ['once', 'twice']) assert.deepEqual([ask(args, dir, { env, system }).ran, looked], [true, 0], `nor does one that comes back ${time}`);
  assert.deepEqual([ask(args, dir, { env, system }).ran, looked], [true, 1]);
  assert.deepEqual([ask(args, dir, { env, system }).ran, looked], [false, 1]);
  writeFileSync(file, '[core]\n\tpager = cat\n');
  assert.equal(ask(args, dir, { env, system }).ran, true);
  assert.equal(ask(args, dir, { env, system: () => assert.fail('its place is known') }).ran, false);
  forgetGitAnswers();
  for (let i = 0; i < 5; i += 1) assert.equal(ask(args, dir, { env, system: () => null }).ran, true, 'a git that cannot name it');
});

test('runGit keeps answers, and a test`s own spawn sees every call', POSIX, (t) => {
  const { base, dir } = folder(t, INIT);
  const PATH = gitNoting(base, 'exec "$REAL" "$@"');
  const before = process.env.PATH;
  t.after(() => (process.env.PATH = before));
  process.env.PATH = PATH;
  const log = path.join(base, 'log');
  // process-proof: runGit itself must reach git once and give that answer again, which only a real call shows
  const answers = [1, 2, 3].map(() => shown(runGit(['rev-parse', '--show-toplevel'], dir)));
  assert.deepEqual(answers, Array(3).fill({ status: 0, stdout: `${dir}\n`, stderr: '' }));
  assert.equal(readFileSync(log, 'utf8').split('\n').filter((line) => line.includes('rev-parse')).length, 1, 'git ran once for the three');
  t.after(() => stubGitSpawn());
  stubGitSpawn(() => ({ status: 0, stdout: 'faked', stderr: '' }));
  // process-proof: a stand-in spawn answers this one, so no git starts
  const faked = runGit(['rev-parse', '--show-toplevel'], dir);
  assert.equal(faked.stdout, 'faked');
});

// A PATH whose git writes its arguments to `base`/log and then runs `script`, with git's own place in $REAL.
function gitNoting(base, script) {
  const bin = path.join(base, 'bin');
  mkdirSync(bin);
  const found = process.env.PATH.split(path.delimiter).map((each) => path.join(each, 'git')).find((file) => existsSync(file));
  writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nREAL='${found}'\necho "$*" >> '${path.join(base, 'log')}'\n${script}\n`, { mode: 0o755 });
  return `${bin}${path.delimiter}${process.env.PATH}`;
}

test('a git that never names the system`s config holds back no other call', POSIX, (t) => {
  const { base, dir } = folder(t, INIT);
  const { GIT_CONFIG_NOSYSTEM, ...env } = process.env;
  env.PATH = gitNoting(base, 'case "$*" in *" var "*) exec sleep 20 ;; esac\nexec "$REAL" "$@"');
  t.after(resetGitStall);
  // process-proof: only a git that does not end shows what its timeout leaves behind, and the calls after it must run
  const answers = Array.from({ length: 6 }, () => runGit(['rev-parse', '--show-toplevel'], dir, { env }).stdout);
  assert.deepEqual(answers, Array(6).fill(`${dir}\n`));
  assert.match(readFileSync(path.join(base, 'log'), 'utf8'), / var GIT_CONFIG_SYSTEM/u, 'it was asked');
});

test('once a git was stopped, no later call waits for the lookup of the system`s config', POSIX, (t) => {
  const { base, dir } = folder(t, INIT);
  const { GIT_CONFIG_NOSYSTEM, ...env } = process.env;
  env.PATH = gitNoting(base, 'case "$*" in *" status"*) exec sleep 20 ;; esac\nexec "$REAL" "$@"');
  t.after(resetGitStall);
  const looked = () => {
    // process-proof: the log of a real git says whether the lookup ran after another call was stopped
    for (let i = 0; i < 6; i += 1) assert.equal(runGit(['rev-parse', '--show-toplevel'], dir, { env }).stdout, `${dir}\n`);
    return / var GIT_CONFIG_SYSTEM/u.test(readFileSync(path.join(base, 'log'), 'utf8'));
  };
  // process-proof: only a git that does not end is stopped by the limit of its own call
  assert.equal(runGit(['status'], dir, { env, timeout: 300 }).error?.code, 'ETIMEDOUT');
  assert.equal(looked(), false);
  resetGitStall();
  assert.equal(looked(), true);
});

test('a refusal is recorded with no lookup, and not at all once a git was stopped', POSIX, (t) => {
  const { base, dir } = folder(t, INIT);
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const saved = ['PATH', 'GIT_CONFIG_NOSYSTEM', 'XDG_STATE_HOME'].map((key) => [key, process.env[key]]);
  t.after(() => saved.forEach(([key, value]) => (value === undefined ? delete process.env[key] : Object.assign(process.env, { [key]: value }))));
  t.after(resetGitStall);
  delete process.env.GIT_CONFIG_NOSYSTEM;
  process.env.XDG_STATE_HOME = path.join(base, 'state');
  process.env.PATH = gitNoting(base, 'case "$*" in *" status"*) exec sleep 20 ;; esac\nexec "$REAL" "$@"');
  const calls = () => (existsSync(path.join(base, 'log')) ? readFileSync(path.join(base, 'log'), 'utf8').split('\n').filter(Boolean) : []);
  const rows = () => (existsSync(process.env.XDG_STATE_HOME) ? readdirSync(process.env.XDG_STATE_HOME, { recursive: true }) : []).filter((name) => name.endsWith('dispatch-log.jsonl'))
    .flatMap((name) => readFileSync(path.join(process.env.XDG_STATE_HOME, name), 'utf8').split('\n').filter(Boolean));
  // The bytes of each denial count toward a lesson.
  const counts = () => (existsSync(process.env.XDG_STATE_HOME) ? readdirSync(process.env.XDG_STATE_HOME, { recursive: true, withFileTypes: true }) : []).filter((entry) => entry.isFile() && entry.parentPath.includes('aidrian-denials-'))
    .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'utf8'));
  const refuse = () => recordBlock({ cwd: dir, session_id: 's1' }, 'a-rule', 'Blocked: a test.');
  // process-proof: only a git that does not end is stopped by the limit of the guard's own read
  assert.equal(runGit(['status'], dir, { timeout: 300 }).error?.code, 'ETIMEDOUT');
  const before = calls().length;
  refuse();
  assert.deepEqual([calls().length, rows(), counts()], [before, [], []], 'no git, no row, and no count after a stopped one');
  resetGitStall();
  refuse();
  assert.ok(calls().length > before, 'the project is read through git');
  refuse();
  assert.deepEqual([rows().length, counts()], [2, ['..']], 'a second refusal of one process, on a healthy git, is recorded too');
  // process-proof: a question that comes back often enough to be looked up for, had the refusal not ended that
  for (let i = 0; i < 6; i += 1) runGit(['rev-parse', '--show-toplevel'], dir);
  assert.equal(calls().some((line) => line.includes(' var GIT_CONFIG_SYSTEM')), false);
});

test('a refusal whose own recording is the first to have git stopped leaves nothing under another project', POSIX, (t) => {
  const { base, dir, run } = folder(t, INIT);
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const tree = path.join(base, 'tree');
  // process-proof: only a linked worktree`s own path differs from the main checkout`s, which git alone can name
  run([['add', '-A'], EMPTY_COMMIT, ['worktree', 'add', '-q', tree]]);
  const { XDG_STATE_HOME } = process.env;
  t.after(() => (XDG_STATE_HOME === undefined ? delete process.env.XDG_STATE_HOME : Object.assign(process.env, { XDG_STATE_HOME })));
  t.after(() => stubGitSpawn());
  t.after(resetGitStall);
  // The third refusal of one cause, with its git call number `stop` stopped: how many calls it made, and each place a row
  // of it landed, with the project the row names.
  const refused = (stop) => {
    process.env.XDG_STATE_HOME = path.join(base, `state-${stop}`);
    const input = { cwd: tree, session_id: 's1' };
    noteDenial(input, 'a-rule', { cause: 'a test.' });
    noteDenial(input, 'a-rule', { cause: 'a test.' });
    resetGitStall();
    let made = 0;
    stubGitSpawn((...args) => {
      made += 1;
      // process-proof: every call but the stopped one needs git`s own answer on the worktree
      return made === stop ? { status: null, signal: 'SIGTERM', stdout: '', stderr: '', error: Object.assign(new Error('stopped'), { code: 'ETIMEDOUT' }) } : spawnSync(...args);
    });
    recordBlock(input, 'a-rule', 'Blocked: a test.');
    stubGitSpawn();
    const places = readdirSync(process.env.XDG_STATE_HOME, { recursive: true }).filter((name) => name.endsWith('.jsonl'))
      .flatMap((name) => readFileSync(path.join(process.env.XDG_STATE_HOME, name), 'utf8').split('\n').filter(Boolean).map((row) => `${name} ${JSON.parse(row).project ?? ''}`));
    return { made, places };
  };
  const healthy = refused(0);
  assert.equal(healthy.places.length, 2, 'the row and the lesson');
  for (let stop = 1; stop <= healthy.made; stop += 1) {
    const { places } = refused(stop);
    assert.deepEqual(places.filter((place) => !healthy.places.includes(place)), [], `git call ${stop} stopped`);
  }
});

test('a refusal in an attempt clone whose config check is stopped waits for it once, and leaves no row', POSIX, (t) => {
  const { base, run } = folder(t);
  const work = path.join(base, 'runs/r1/attempts/1.1/work');
  mkdirSync(work, { recursive: true });
  // process-proof: the check reads the config of a clone only git lays out, with its git folder beside it
  run([['init', '-q', '-b', 'main', '--separate-git-dir', path.join(work, '../git'), work]]);
  mkdirSync(path.join(work, '.aidrian'));
  writeFileSync(path.join(work, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const saved = ['PATH', 'XDG_STATE_HOME'].map((key) => [key, process.env[key]]);
  t.after(() => saved.forEach(([key, value]) => (value === undefined ? delete process.env[key] : Object.assign(process.env, { [key]: value }))));
  t.after(resetGitStall);
  process.env.XDG_STATE_HOME = path.join(base, 'state');
  process.env.PATH = gitNoting(base, 'exec sleep 20');
  const checks = () => readFileSync(path.join(base, 'log'), 'utf8').split('\n').filter((line) => line.startsWith('config --file -')).length;
  const refuse = () => recordBlock({ cwd: work, session_id: 's1' }, 'a-rule', 'Blocked: a test.');
  refuse();
  assert.equal(checks(), 1, 'the recording`s own stopped check is its last');
  refuse();
  assert.equal(checks(), 1, 'and a check stopped before the recording is the only one');
  const left = existsSync(process.env.XDG_STATE_HOME) ? readdirSync(process.env.XDG_STATE_HOME, { recursive: true }).filter((name) => name.endsWith('.jsonl')) : [];
  assert.deepEqual(left, []);
});

test('a call held to little time, or stopped by its own signal, never waits for the lookup of the system`s config', POSIX, (t) => {
  const { base, dir } = folder(t, INIT);
  const { GIT_CONFIG_NOSYSTEM, ...env } = process.env;
  env.PATH = gitNoting(base, 'exec "$REAL" "$@"');
  const asked = (options) => {
    // process-proof: the log of a real git says whether the lookup ran before the call it is for
    for (let i = 0; i < 6; i += 1) assert.equal(runGit(['rev-parse', '--show-toplevel'], dir, { env, ...options }).stdout, `${dir}\n`);
    return / var GIT_CONFIG_SYSTEM/u.test(readFileSync(path.join(base, 'log'), 'utf8'));
  };
  assert.equal(asked({ timeout: 1000, killSignal: 'SIGKILL' }), false, 'as a hook reads with little time left');
  assert.equal(asked({ timeout: 3999 }), false);
  assert.equal(asked({ killSignal: 'SIGKILL' }), false);
  assert.equal(asked({ timeout: 4000 }), true, 'a call with time for the lookup and for itself');
});

test('the lookup of the system`s config and the call it is for together keep the limit the caller set', POSIX, (t) => {
  const { base, dir } = folder(t, INIT);
  const { GIT_CONFIG_NOSYSTEM, ...env } = process.env;
  // Both hang once the lookup starts, so only their limits end them.
  env.PATH = gitNoting(base, `case "$*" in *" var "*) touch "${base}/hang"; exec sleep 9 ;; esac\n[ -e "${base}/hang" ] && exec sleep 9\nexec "$REAL" "$@"`);
  // process-proof: only a real git that hangs shows how long a caller waits for both
  const ask = () => runGit(['rev-parse', '--show-toplevel'], dir, { env, timeout: 4000 });
  for (let i = 0; i < 3; i += 1) assert.equal(ask().stdout, `${dir}\n`);
  const from = performance.now();
  assert.equal(ask().error?.code, 'ETIMEDOUT');
  const took = performance.now() - from;
  assert.ok(took > 3900 && took < 5000, `${Math.round(took)} ms`);
});


test('a call that asks for bytes gets bytes, whatever was kept', POSIX, (t) => {
  const { dir } = folder(t, INIT);
  // process-proof: the kept text must first come from a real git
  for (let i = 0; i < 4; i += 1) runGit(['rev-parse', '--show-toplevel'], dir);
  for (const encoding of [null, undefined, 'buffer']) {
    // process-proof: node gives bytes for each of these encodings, and so must a repeat of a kept question
    assert.ok(Buffer.isBuffer(runGit(['rev-parse', '--show-toplevel'], dir, { encoding }).stdout), String(encoding));
  }
});

for (const [what, lookup] of [
  ['names no full path for the system`s config', 'echo etc/gitconfig; exit 0'],
  ['is stopped as it names the system`s config, and ends as if it was not', 'trap "exit 0" TERM; echo /etc/gitconfig; sleep 6 >/dev/null 2>&1 & wait'],
]) {
  test(`a git that ${what} has no answer kept`, POSIX, (t) => {
    const { base, dir } = folder(t, INIT);
    const { GIT_CONFIG_NOSYSTEM, ...env } = process.env;
    env.PATH = gitNoting(base, `case "$*" in *" var "*) ${lookup} ;; esac\nexec "$REAL" "$@"`);
    // process-proof: only counting the starts of a real git shows that every question still reaches it
    const answers = Array.from({ length: 6 }, () => runGit(['rev-parse', '--show-toplevel'], dir, { env }).stdout);
    assert.deepEqual(answers, Array(6).fill(`${dir}\n`));
    assert.equal(readFileSync(path.join(base, 'log'), 'utf8').split('\n').filter((line) => line.includes('rev-parse')).length, 6);
  });
}

test('a config text too large to keep is parsed each time, and the kept ones stay within one limit', () => {
  let ran = 0;
  const parse = (text) => parseOnce(text, 'limit', () => (ran += 1, { status: 0, stdout: text }));
  const large = (name) => `${name}${'x'.repeat(1024 * 1024)}`;
  assert.deepEqual([parse(large('a')), parse(large('a')), ran].at(-1), 1);
  parse(large('b'));
  parse(large('a'));
  assert.equal(ran, 3, 'the second one passed the limit, so the first was dropped');
  const over = 'y'.repeat(3 * 1024 * 1024);
  parse(over);
  parse(over);
  assert.equal(ran, 5);
});

test('a file with a `[` in its name that a commit lacks is not there, not empty', POSIX, (t) => {
  const { dir, run, write } = folder(t, INIT);
  const file = 'app/[slug]/page.js';
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  run([() => write(file, 'x\n'), ['add', '.'], ['commit', '-q', '-m', 'one'], ['rm', '-q', file], ['commit', '-q', '-m', 'two']]);
  assert.deepEqual(['HEAD~1', 'HEAD'].map((commit) => fileAt(dir, commit, file)), ['x\n', null]);
});

test('a config text is parsed once, by git reading that very text', POSIX, (t) => {
  const { base } = folder(t);
  let ran = 0;
  const parse = (text) => parseOnce(text, process.env.PATH, (input) => {
    ran += 1;
    // process-proof: git's own parser decides what a config text means
    return spawnSync('git', ['config', '--file', '-', '--list'], { cwd: base, input, encoding: 'utf8' });
  });
  assert.deepEqual([parse('[a]\n\tb = 1\n').stdout, parse('[a]\n\tb = 1\n').stdout, ran], ['a.b=1\n', 'a.b=1\n', 1]);
  assert.deepEqual([parse('[core]\n\tsshCommand = x\n').stdout, ran], ['core.sshcommand=x\n', 2]);
  assert.deepEqual([parse('[broken\n').status !== 0, parse('[broken\n').status !== 0, ran], [true, true, 4], 'a failed parse is never kept');
});

// Layouts git reads in a way of its own: each `make`, then `asks` in `at`, then `change`, after which git's answer
// differs; `after` makes the folder removable again.
const LAYOUTS = {
  'a folder git passes over for the repository around it': ({ dir, meta }) => ({
    make: () => ['objects', 'refs'].forEach((name) => mkdirSync(path.join(dir, 'sub/.git', name), { recursive: true })),
    at: path.join(dir, 'sub'), asks: ['symbolic-ref', '--quiet', 'HEAD'], change: () => writeFileSync(meta('HEAD'), 'ref: refs/heads/feat\n'),
  }),
  'a folder with a HEAD git does not know': ({ dir, run }) => ({
    make: () => run([['init', '-q', path.join(dir, 'sub')], () => writeFileSync(path.join(dir, 'sub/.git/HEAD'), 'nothing git knows\n')]),
    at: path.join(dir, 'sub'), asks: ['rev-parse', '--verify', '--quiet', 'refs/heads/main^{commit}'], change: () => run([['commit', '-q', '--allow-empty', '-m', 'two']]),
  }),
  'a repository git could never enter': ({ dir, run }) => ({
    make: () => (run([['init', '-q', path.join(dir, 'sub')]]), chmodSync(path.join(dir, 'sub/.git/refs'), 0)),
    at: path.join(dir, 'sub'), asks: ['config', 'user.name'], change: () => run([['config', 'user.name', 'Outer']]),
    after: () => chmodSync(path.join(dir, 'sub/.git/refs'), 0o755), root: false,
  }),
  'a repository git can no longer enter': ({ dir, run }) => ({
    make: () => run([['init', '-q', '-b', 'inner', path.join(dir, 'sub')]]),
    at: path.join(dir, 'sub'), asks: ['rev-parse', '--show-toplevel'], change: () => chmodSync(path.join(dir, 'sub/.git/refs'), 0),
    after: () => chmodSync(path.join(dir, 'sub/.git/refs'), 0o755), root: false,
  }),
  'a commit whose tree comes later': ({ dir, meta, run }) => {
    const tree = run([['rev-parse', 'HEAD^{tree}']]);
    const [file, away] = [meta(`objects/${tree.slice(0, 2)}/${tree.slice(2)}`), path.join(dir, '..', 'tree')];
    return { make: () => renameSync(file, away), at: dir, asks: ['show', `${run([['rev-parse', 'HEAD']])}:./a.txt`, '--'], change: () => renameSync(away, file) };
  },
  'a branch named as git describes a commit that comes later': ({ base, meta, dir, run }) => {
    const [first, second] = [run([['rev-parse', 'HEAD']]), run([['commit', '-q', '--allow-empty', '-m', 'two'], ['rev-parse', 'HEAD']])];
    const [file, away] = [meta(`objects/${second.slice(0, 2)}/${second.slice(2)}`), path.join(base, 'commit')];
    return {
      make: () => (run([['update-ref', 'refs/heads/main', first]]), renameSync(file, away)), at: dir,
      asks: ['rev-parse', '--verify', '--quiet', `refs/heads/x-1-g${second.slice(0, 12)}^{commit}`], change: () => renameSync(away, file),
    };
  },
  'a git folder named with a line end of its own': ({ base, dir, meta }) => {
    const store = path.join(base, 'store');
    return {
      make: () => {
        cpSync(meta(''), `${store}\r`, { recursive: true });
        renameSync(meta(''), store);
        writeFileSync(path.join(dir, '.git'), `gitdir: ${store}\r\n`);
      },
      at: dir, asks: ['symbolic-ref', '--quiet', 'HEAD'], change: () => writeFileSync(path.join(store, 'HEAD'), 'ref: refs/heads/feat\n'),
    };
  },
  'a shared git folder named with a line end of its own': ({ base, dir, meta, run }) => {
    const linked = path.join(base, 'linked');
    return {
      make: () => {
        run([['branch', 'gone'], ['worktree', 'add', '-q', '-b', 'task', linked]]);
        cpSync(meta(''), `${path.join(dir, '.git')}\r`, { recursive: true });
        writeFileSync(meta('worktrees/linked/commondir'), `${path.join(dir, '.git')}\r\n`);
      },
      at: linked, asks: ['rev-parse', '--verify', '--quiet', 'refs/heads/gone^{commit}'], change: () => run([['branch', '-q', '-D', 'gone']]),
    };
  },
  'a git folder that moves behind a link': ({ base, dir, meta }) => {
    const [link, one, two] = ['link', 'one', 'two'].map((name) => path.join(base, name));
    const place = (at) => (rmSync(link, { force: true }), symlinkSync(at, link));
    return {
      make: () => (renameSync(meta(''), one), place(one), writeFileSync(path.join(dir, '.git'), `gitdir: ${link}\n`)),
      at: dir, asks: ['rev-parse', '--absolute-git-dir'], change: () => (renameSync(one, two), place(two)),
    };
  },
  'a tag with the branch`s own name': ({ dir, run }) => ({
    make: () => run([['tag', 'main']]), at: dir, asks: ['symbolic-ref', '--quiet', '--short', 'HEAD'], change: () => run([['tag', '-d', 'main']]),
  }),
  'a HEAD that is a link': ({ dir, meta, run }) => {
    const link = (branch) => (rmSync(meta('HEAD')), symlinkSync(`refs/heads/${branch}`, meta('HEAD')));
    return { make: () => (run([['branch', 'other']]), link('other')), at: dir, asks: ['symbolic-ref', '--quiet', 'HEAD'], change: () => link('main') };
  },
  'a git folder named through a link': ({ base, dir, meta }) => {
    const [store, decoy] = [path.join(base, 'real/store'), path.join(base, 'decoy')];
    return {
      make: () => {
        ['real/deep', 'decoy'].forEach((name) => mkdirSync(path.join(base, name), { recursive: true }));
        cpSync(meta(''), path.join(decoy, 'store'), { recursive: true });
        renameSync(meta(''), store);
        symlinkSync(path.join(base, 'real/deep'), path.join(decoy, 'link'));
        writeFileSync(path.join(dir, '.git'), `gitdir: ${decoy}/link/../store\n`);
      },
      at: dir, asks: ['symbolic-ref', '--quiet', 'HEAD'], change: () => writeFileSync(path.join(store, 'HEAD'), 'ref: refs/heads/feat\n'),
    };
  },
  'a tag git falls back to for an unborn branch': ({ dir, meta, run }) => {
    const first = run([['rev-parse', 'HEAD']]);
    return {
      make: () => writeFileSync(meta('HEAD'), 'ref: refs/heads/unborn\n'), at: dir, asks: ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
      change: () => (mkdirSync(meta('refs/tags'), { recursive: true }), writeFileSync(meta('refs/tags/HEAD'), `${first}\n`)),
    };
  },
  'a tag git falls back to for a missing branch': ({ dir, run }) => ({
    make: () => run([['update-ref', 'refs/tags/refs/heads/zz', 'HEAD']]), at: dir, asks: ['rev-parse', '--verify', '--quiet', 'refs/heads/zz^{commit}'],
    change: () => run([['commit', '-q', '--allow-empty', '-m', 'two'], ['update-ref', 'refs/tags/refs/heads/zz', 'HEAD']]),
  }),
  'a tag for a missing branch that points at another': ({ dir, run }) => ({
    make: () => run([['symbolic-ref', 'refs/tags/refs/heads/zz', 'refs/heads/main']]), at: dir, asks: ['rev-parse', '--verify', '--quiet', 'refs/heads/zz^{commit}'],
    change: () => run([['commit', '-q', '--allow-empty', '-m', 'two']]),
  }),
};

test('in a layout git reads in a way of its own, no answer outlives a change', POSIX, async (t) => {
  for (const [name, layout] of Object.entries(LAYOUTS)) {
    await t.test(name, (t) => {
      const made = folder(t, INIT);
      made.run([() => made.write('a.txt', 'a\n'), ['add', '.'], ['commit', '-q', '-m', 'one']]);
      const { make, at, asks, change, after, root = true } = layout({ ...made, meta: (file) => path.join(made.dir, '.git', file) });
      if (!root && process.getuid() === 0) return t.skip(`${SKIP_REQUIRES}a non-root user, since root enters every folder`);
      make();
      const before = ask(asks, at, { env: made.env }).answer;
      ask(asks, at, { env: made.env });
      change();
      const now = ask(asks, at, { env: made.env }).answer;
      // process-proof: git itself says what the changed layout means
      const fresh = shown(real(asks, at, made.env));
      after?.();
      assert.deepEqual(now, fresh);
      assert.notDeepEqual(now, before, 'the change is one git sees');
    });
  }
});

test('a file that never ends, or is too large, in the git folder makes git answer, and holds nothing up', POSIX, (t) => {
  const { dir, env } = folder(t, INIT);
  const file = path.join(dir, '.git/config.worktree');
  // process-proof: node has no call that makes a named pipe
  assert.equal(spawnSync('mkfifo', [file]).status, 0);
  const module = new URL('../plugins/aidrian/lib/git.mjs', import.meta.url).href;
  const code = `const { runGit } = await import(${JSON.stringify(module)}); for (let i = 0; i < 3; i += 1) process.stdout.write(runGit(['rev-parse', '--show-toplevel'], ${JSON.stringify(dir)}).stdout);`;
  // process-proof: a read that waits would hold this process for good, so another one with a limit makes it
  const done = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 20_000 });
  assert.deepEqual([done.signal, done.stdout], [null, `${dir}\n`.repeat(3)]);
  rmSync(file);
  writeFileSync(file, '');
  truncateSync(file, 5 * 1024 * 1024);
  assert.throws(() => readRegular(file), /usual size/u);
  assert.deepEqual([1, 2].map(() => ask(['rev-parse', '--show-toplevel'], dir, { env }).ran), [true, true]);
});
