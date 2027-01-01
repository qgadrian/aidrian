// The answer every main-checkout guard entry point gives in a project run's attempt clone, linked or unlinked (#1365).
// Three readers of the checkout roots judge a write, and each treats an attempt clone apart (checkout.mjs guardedMain,
// judged, holdsMainDenial); the directory-change rule reads them through guardedMain (directory-change.mjs trustOf); and
// the commit guard compares them with no exemption (main-commits.mjs commitProblems). A linked clone's `roots.main` is
// the run's main checkout and an unlinked one's is the clone itself, so the same exemption is a no-op in one reader and
// changes the answer in another: at #1196's review head holdsMainDenial exempted a linked clone too, and
// `rm -rf <the run's main checkout>` from inside the clone was no longer refused. Only running the readers tells the two
// clones apart, so this file holds the answers, not the source: it never names the key the exemption reads.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { anchorClones, attemptClone } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { checkoutRoots } from '../plugins/aidrian/lib/git.mjs';
import { commitProblems } from '../plugins/aidrian/lib/main-commits.mjs';
import { attemptFolder } from '../plugins/aidrian/lib/project-start.mjs';
import { bashTargets, canonical, check, checkTool } from '../plugins/aidrian/lib/rules/main-checkout.mjs';
import { guardedMain, holdsMainDenial } from '../plugins/aidrian/lib/rules/main-checkout/checkout.mjs';
import { mainsOf, trustOf } from '../plugins/aidrian/lib/rules/main-checkout/directory-change.mjs';
import { shellWord } from '../plugins/aidrian/lib/shell-lex.mjs';
import { runFixture, STARTED } from './project-start-fixture.mjs';

const ENV = {};
const GUARD = { mainCheckout: { guard: true } };
const VERB = 'this command removes or moves';
const MAIN_CHECKOUT = /this is the main checkout, which sessions share/u;
const CLI = path.resolve(import.meta.dirname, '../plugins/aidrian/lib/cli.mjs');
// A path as one shell word, whatever the temporary folder's name holds.
const sh = (file) => shellWord({ text: file });

// Turns the guard on in the working copy of the project folder at `root`, keeping what the committed config holds.
function guardOn(root) {
  const file = path.join(root, '.aidrian/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...config, git: { ...config.git, ...GUARD } }));
}

// The unlinked clone, in the shape test/rule-main-checkout.test.mjs builds it: the attempt path, the git folder beside
// `work`, `work/.git` a file naming it, the gate's placeholders, and no ledger, so the run link cannot be confirmed.
function unlinkedClone(t) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-attempt-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const folder = path.join(base, 'state/runs/launch/attempts/ENG-1.1');
  const work = path.join(folder, 'work');
  const gitDir = path.join(folder, 'git');
  mkdirSync(path.join(work, '.aidrian'), { recursive: true });
  // process-proof: the readers ask git whether the clone's own folder is its main checkout, which only a real repository answers
  execFileSync('git', ['init', '-q', '-b', 'main', work]);
  renameSync(path.join(work, '.git'), gitDir);
  writeFileSync(path.join(work, '.git'), `gitdir: ${gitDir}\n`);
  writeFileSync(path.join(gitDir, 'commondir'), '.\n');
  writeFileSync(path.join(gitDir, 'config.worktree'), '');
  writeFileSync(path.join(work, '.aidrian/config.json'), JSON.stringify({ version: 1, git: GUARD }));
  writeFileSync(path.join(work, 'README.md'), '# widgets\n');
  // process-proof: git reaches the unlinked clone's separate git folder only through its pointer file, which no stand-in reads
  const git = (...args) => execFileSync('git', ['-C', work, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
  // process-proof: the edit check asks git whether README.md is tracked, and only a real index answers that
  git('add', '.');
  // process-proof: an unborn branch has no tracked file, so the edit check would have nothing to refuse without a commit
  git('commit', '-q', '-m', 'init');
  return { folder, work };
}

// The linked clone, as `aidrian project start` makes it for ENG-1's first attempt, anchored on the session it started,
// whose mark names the run, the issue, and the run's main checkout. `before(fx)` runs on the main checkout before the
// start clones it. The guard is turned on in the clone and in the main checkout, so a refusal that reaches either comes
// from the guard and not from a project with it off. `unlink()` anchors the same clone on a session with no mark, as a
// confined session's sandbox reads it: the link is then unconfirmed.
function linkedClone(t, { before = () => {} } = {}) {
  // process-proof: a real start makes the clone as every issue session gets it, git folder, hooks folder, and config alike
  const fx = runFixture(t);
  before(fx);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0, 'the start made the attempt clone');
  const folder = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  const work = path.join(folder, 'work');
  guardOn(fx.dir);
  guardOn(work);
  anchorClones({ session: STARTED[0].session, env: fx.as(STARTED[0].session), home: fx.home });
  t.after(() => anchorClones(null));
  const unlink = () => anchorClones({ session: STARTED[1].session, env: fx.as(STARTED[1].session), home: fx.home });
  return { fx, folder, work, main: fx.dir, unlink };
}

// The precondition of every linked row: the link is confirmed, so the clone's main checkout is the run's, not itself.
function assertLinked(work, main) {
  const roots = checkoutRoots(work);
  assert.deepEqual([canonical(roots?.main), roots?.attempt?.main, roots?.unlinked], [canonical(main), realpathSync(main), undefined], JSON.stringify(roots));
  assert.equal(attemptClone(work)?.unlinked, undefined);
}

// The answers of the write readers in the clone `work`: each Bash command and edit is denied (a match) or allowed (null),
// through the Bash check, the edit check, and the removal reader itself.
function assertAnswers(label, work, { bash, edits }) {
  for (const [command, denied] of bash) {
    const answer = check(command, { cwd: work, env: ENV });
    const direct = holdsMainDenial(bashTargets(command, work), work, VERB);
    if (denied) {
      assert.match(answer ?? '', /which holds the main checkout/u, `${label}, the Bash check: ${command}`);
      assert.match(direct ?? '', /which holds the main checkout/u, `${label}, holdsMainDenial: ${command}`);
    } else {
      assert.equal(answer, null, `${label}, the Bash check: ${command}`);
      assert.equal(direct, null, `${label}, holdsMainDenial: ${command}`);
    }
  }
  for (const [file, denied] of edits) {
    const answer = checkTool({ tool_name: 'Edit', tool_input: { file_path: file }, cwd: work }, { env: ENV });
    if (denied) assert.match(answer ?? '', /a tracked file in the main checkout/u, `${label}, the edit check: ${file}`);
    else assert.equal(answer, null, `${label}, the edit check: ${file}`);
  }
  // The clone is no guarded main checkout to the reader the directory-change rule is gated through.
  assert.equal(guardedMain(work), null, `${label}, guardedMain`);
  assert.equal(mainsOf([work]).size, 0, `${label}, mainsOf`);
}

test('an unlinked attempt clone is its own to edit and clear, through every write reader', (t) => {
  const { folder, work } = unlinkedClone(t);
  // The precondition: the clone reads as its own main checkout with an unconfirmed link, or this is another case.
  const roots = checkoutRoots(work);
  assert.deepEqual([canonical(roots.main) === canonical(roots.current), Boolean(roots.attempt), roots.unlinked], [true, true, true], JSON.stringify(roots));
  assertAnswers('unlinked', work, {
    bash: [[`rm -rf ${sh(work)}`, false], ['rm -rf .', false], ['rm -rf ..', false], [`rm -rf ${sh(folder)}`, false]],
    edits: [[path.join(work, 'README.md'), false]],
  });
});

test('a linked attempt clone is its own to edit and clear, and never removes the run`s main checkout', (t) => {
  const { folder, work, main } = linkedClone(t);
  assertLinked(work, main);
  assertAnswers('linked', work, {
    bash: [
      [`rm -rf ${sh(main)}`, true], [`rm -rf ${sh(path.dirname(main))}`, true],
      [`rm -rf ${sh(work)}`, false], ['rm -rf .', false], ['rm -rf ..', false], [`rm -rf ${sh(folder)}`, false],
    ],
    edits: [[path.join(work, 'README.md'), false], [path.join(main, 'README.md'), true]],
  });
});

// The directory-change rule, from the run's main checkout: a `cd` into its linked clone moves the shell into a checkout
// of that main checkout, as into a linked worktree, and what follows is judged in the clone. Unlinked, the clone belongs to
// no guarded main checkout the shell started in, so the cd is one this rule cannot trust, as one that leaves the
// repository, and a write after it is judged where the shell may still be, the main checkout.
// Each link state has a clone of its own: both readers keep a folder's roots for the process, so one clone asked in both
// states would answer the second from the first.
for (const linked of [true, false]) {
  test(`a cd from the run\`s main checkout into its ${linked ? 'linked' : 'unlinked'} attempt clone`, (t) => {
    const { work, main, unlink } = linkedClone(t);
    if (linked) assertLinked(work, main);
    else {
      unlink();
      assert.equal(checkoutRoots(work)?.unlinked, true, 'the precondition: this anchor leaves the clone unlinked');
    }
    const mains = mainsOf([main]);
    assert.deepEqual([...mains], [canonical(main)], 'the precondition: the main checkout is guarded');
    const kind = trustOf({ program: 'cd', to: { text: work } }, [main], mains).kind;
    const answer = check(`cd ${sh(work)} && rm README.md`, { cwd: main, env: ENV });
    if (linked) {
      assert.equal(kind, 'worktree', 'linked, trustOf');
      assert.equal(answer, null, 'linked: the write after the cd is judged in the clone');
    } else {
      assert.equal(kind, 'untrusted', 'unlinked, trustOf');
      assert.match(answer ?? '', /^Blocked: this command writes 'README\.md' after a cd that leaves the repository/u, 'unlinked: the write after the cd is judged in the main checkout');
    }
  });
}

// The commit guard is a git hook (aidrian pre-commit), so it judges only a commit whose git runs the project's hook.
// An attempt clone runs none: the start clones with no template and makes the clone's hooks folder empty, the clone does
// not take the main checkout's local config, and a `core.hooksPath` in the clone's own config stops every plugin git call
// there (attempt-clone.mjs PROGRAM_KEYS). Only a user-level `core.hooksPath` reaches it, which hooks.md's install does not
// name. So the guard's answer below is what it gives in that case alone: none for a linked clone, whose main checkout is
// the run's; and a commit in the main checkout for an unlinked one, whose main checkout git reports as itself. That second
// answer is the wrong one, as the edit check's was before #1196, and is reported for an issue of its own rather than
// changed here; change this row when that issue lands.
test('a commit in an attempt clone runs no project git hook, and the commit guard`s answer where a user-level one reaches it', (t) => {
  const at = {};
  const hookOf = (name) => `#!/bin/sh\nprintf '%s %s\\n' ${name} "$PWD" >> ${sh(at.marker)}\n`;
  // Both installs hooks.md names are in the main checkout before the start clones it, so a start that copied either
  // into the clone would show here.
  const { fx, work, main, unlink } = linkedClone(t, {
    before: (run) => {
      at.marker = path.join(run.root, 'hook-ran');
      at.hooks = path.join(run.root, 'hooks');
      mkdirSync(at.hooks);
      writeFileSync(path.join(run.dir, '.git/hooks/pre-commit'), hookOf('git-folder'), { mode: 0o755 });
      writeFileSync(path.join(at.hooks, 'pre-commit'), hookOf('hooks-path'), { mode: 0o755 });
      // process-proof: the main checkout's local config names the hooks folder by absolute path, as hooks.md installs it
      execFileSync('git', ['-C', run.dir, 'config', 'core.hooksPath', at.hooks]);
    },
  });
  // process-proof: only a real git commit shows whether git starts a pre-commit hook from the folder it is run in
  const commit = (cwd, env = fx.env) => spawnSync('git', ['-C', cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'x'], { encoding: 'utf8', env });
  const ran = () => (existsSync(at.marker) ? readFileSync(at.marker, 'utf8').split('\n').filter(Boolean) : [])
    .map((line) => [line.slice(0, line.indexOf(' ')), realpathSync(line.slice(line.indexOf(' ') + 1))]);
  // process-proof: a commit in the clone, with both installs in the main checkout since before the clone was made
  assert.equal(commit(work).status, 0);
  assert.deepEqual(ran(), [], 'no install of the main checkout reaches the attempt clone');
  // process-proof: the control: the absolute hooks path runs for a commit in the main checkout
  assert.equal(commit(main).status, 0);
  // process-proof: with the hooks path unset, the main checkout's own hooks folder is the install
  execFileSync('git', ['-C', main, 'config', '--unset', 'core.hooksPath']);
  // process-proof: a commit in the clone still starts no hook from its own hooks folder
  assert.equal(commit(work).status, 0);
  // process-proof: the control: the main checkout's own hooks folder runs for a commit there
  assert.equal(commit(main).status, 0);
  const real = realpathSync(main);
  assert.deepEqual(ran(), [['hooks-path', real], ['git-folder', real]], 'each install runs in the main checkout, and neither in the clone');
  // A user-level hooks folder whose hook is the commit guard itself, as a user would install it for every repository.
  // The guard looks for marks in the account's own home too (unattended-mark.mjs markFolders), which no environment
  // names, so the hook's node gives the fixture's home as the account's and reads no real state folder.
  const fixtureHome = path.join(fx.root, 'fixture-home.mjs');
  writeFileSync(fixtureHome, [
    "import os from 'node:os';", "import { syncBuiltinESMExports } from 'node:module';", 'const own = os.userInfo;',
    `os.userInfo = (options) => ({ ...own(options), homedir: ${JSON.stringify(fx.home)} });`, 'syncBuiltinESMExports();', '',
  ].join('\n'));
  const userHooks = path.join(fx.root, 'user-hooks');
  mkdirSync(userHooks);
  writeFileSync(path.join(userHooks, 'pre-commit'), `${hookOf('user')}exec ${sh(process.execPath)} --import ${sh(pathToFileURL(fixtureHome).href)} ${sh(CLI)} pre-commit\n`, { mode: 0o755 });
  const global = path.join(fx.root, 'user.gitconfig');
  writeFileSync(global, `[core]\n\thooksPath = "${userHooks.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"\n`);
  // The session git hands the hook is the one the host names in the environment, which anchors the clone's link there.
  const as = (session) => ({ ...fx.as(session), GIT_CONFIG_GLOBAL: global });
  // process-proof: the guard runs as git runs it, in the session the clone was started for, whose mark confirms the link
  const linked = commit(work, as(STARTED[0].session));
  assert.deepEqual(ran().slice(2), [['user', realpathSync(work)]], 'a user-level hooksPath reaches the clone');
  assert.deepEqual([linked.status, linked.stderr], [0, ''], 'linked: the commit guard lets the commit run and reads every input');
  // The guard still judges a linked clone's commit: a staged conflict marker there is refused, for that alone, so the
  // clean commit above passed the main-checkout check rather than skipping the guard.
  writeFileSync(path.join(work, 'conflict.txt'), '<<<<<<< ours\n');
  // process-proof: the conflict check reads the real index, so the line must be staged by git
  execFileSync('git', ['-C', work, 'add', 'conflict.txt']);
  // process-proof: the guard judges a linked clone's staged lines when git runs it there
  const marked = commit(work, as(STARTED[0].session));
  assert.equal(marked.status, 1, 'linked: a staged conflict marker is refused');
  assert.match(marked.stderr, /^aidrian pre-commit: conflict\.txt:1 adds a conflict marker/mu);
  assert.doesNotMatch(marked.stderr, MAIN_CHECKOUT, 'linked: for the marker alone');
  // process-proof: the marker leaves the index again, so the rows below judge a clean commit
  execFileSync('git', ['-C', work, 'rm', '-q', '--cached', 'conflict.txt']);
  rmSync(path.join(work, 'conflict.txt'));
  // process-proof: the same commit in a session with no mark, so the link is unconfirmed, as a confined sandbox reads it
  const unlinkedRun = commit(work, as(STARTED[1].session));
  assert.equal(ran().length, 5, 'the hook ran for each commit in the clone');
  assert.equal(unlinkedRun.status, 1, 'unlinked: the commit guard refuses the commit');
  assert.match(unlinkedRun.stderr, /^aidrian pre-commit: this is the main checkout, which sessions share/mu, 'unlinked: the wrong answer, reported for its own issue');
  // The reader behind it, in this process: the same two answers, each from a checkout it read.
  assertLinked(work, main);
  assert.deepEqual(commitProblems(work), { problems: [], unreadable: [] }, 'linked, commitProblems');
  unlink();
  assert.equal(checkoutRoots(work)?.unlinked, true, 'the precondition: this anchor leaves the clone unlinked');
  const unlinked = commitProblems(work);
  assert.deepEqual(unlinked.unreadable, [], 'unlinked, commitProblems: the checkout was read');
  assert.match(unlinked.problems.join('\n'), MAIN_CHECKOUT, 'unlinked, commitProblems: the wrong answer');
});
