// The answer every main-checkout guard entry point gives in a project run's attempt clone, linked or unlinked (#1365).
// Three readers of the checkout roots judge a write, and each treats an attempt clone apart (checkout.mjs guardedMain,
// judged, holdsMainDenial); a fourth compares the roots with no exemption (main-commits.mjs commitProblems). A linked
// clone's `roots.main` is the run's main checkout and an unlinked one's is the clone itself, so the same exemption is a
// no-op in one reader and changes the answer in another: at #1196's review head holdsMainDenial exempted a linked clone
// too, and `rm -rf <the run's main checkout>` from inside the clone was no longer refused. Only running the readers tells
// the two clones apart, so this file holds the answers, not the source: it never names the key the exemption reads.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { anchorClones, attemptClone } from '../plugins/aidrian/lib/attempt-clone.mjs';
import { checkoutRoots } from '../plugins/aidrian/lib/git.mjs';
import { commitProblems } from '../plugins/aidrian/lib/main-commits.mjs';
import { attemptFolder } from '../plugins/aidrian/lib/project-start.mjs';
import { bashTargets, canonical, check, checkTool } from '../plugins/aidrian/lib/rules/main-checkout.mjs';
import { guardedMain, holdsMainDenial } from '../plugins/aidrian/lib/rules/main-checkout/checkout.mjs';
import { mainsOf } from '../plugins/aidrian/lib/rules/main-checkout/directory-change.mjs';
import { runFixture, STARTED } from './project-start-fixture.mjs';

const ENV = {};
const GUARD = { mainCheckout: { guard: true } };
const VERB = 'this command removes or moves';
const MAIN_CHECKOUT = /this is the main checkout, which sessions share/u;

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
// whose mark names the run, the issue, and the run's main checkout. The guard is turned on in the clone and in the main
// checkout, so a refusal that reaches either comes from the guard and not from a project with it off.
function linkedClone(t) {
  // process-proof: a real start makes the clone as every issue session gets it, git folder, hooks folder, and config alike
  const fx = runFixture(t);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0, 'the start made the attempt clone');
  const folder = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  const work = path.join(folder, 'work');
  guardOn(fx.dir);
  guardOn(work);
  anchorClones({ session: STARTED[0].session, env: fx.as(STARTED[0].session), home: fx.home });
  t.after(() => anchorClones(null));
  return { fx, folder, work, main: fx.dir };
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
    bash: [[`rm -rf ${work}`, false], ['rm -rf .', false], ['rm -rf ..', false], [`rm -rf ${folder}`, false]],
    edits: [[path.join(work, 'README.md'), false]],
  });
});

test('a linked attempt clone is its own to edit and clear, and never removes the run`s main checkout', (t) => {
  const { folder, work, main } = linkedClone(t);
  // The precondition: the link is confirmed, so the clone's main checkout is the run's and not the clone itself.
  const roots = checkoutRoots(work);
  assert.deepEqual([canonical(roots.main), roots.attempt?.main, roots.unlinked], [canonical(main), realpathSync(main), undefined], JSON.stringify(roots));
  assert.equal(attemptClone(work)?.unlinked, undefined);
  assertAnswers('linked', work, {
    bash: [
      [`rm -rf ${main}`, true], [`rm -rf ${path.dirname(main)}`, true],
      [`rm -rf ${work}`, false], ['rm -rf .', false], ['rm -rf ..', false], [`rm -rf ${folder}`, false],
    ],
    edits: [[path.join(work, 'README.md'), false], [path.join(main, 'README.md'), true]],
  });
});

// The commit guard is a git hook (aidrian pre-commit), so it judges only a commit whose git runs the project's hook.
// An attempt clone runs none: the start clones with no template and makes the clone's hooks folder empty, the clone does
// not take the main checkout's local config, and a `core.hooksPath` in the clone's own config stops every plugin git call
// there (attempt-clone.mjs PROGRAM_KEYS). Only a user-level `core.hooksPath` reaches it, which hooks.md's install does not
// name. So the guard's answer below is what it gives in that case alone: none for a linked clone, whose main checkout is
// the run's; and a commit in the main checkout for an unlinked one, whose main checkout git reports as itself. That second
// answer is the wrong one, as the edit check's was before #1196, and is reported for an issue of its own rather than
// changed here; change this row when that issue lands.
test('a commit in an attempt clone runs no project git hook, and the commit guard`s answer where a user-level one reaches it', (t) => {
  const { fx, work, main } = linkedClone(t);
  const marker = path.join(fx.root, 'hook-ran');
  const hooks = path.join(fx.root, 'hooks');
  mkdirSync(hooks);
  const hook = `#!/bin/sh\nprintf '%s\\n' "$PWD" >> '${marker}'\n`;
  for (const at of [path.join(main, '.git/hooks'), hooks]) writeFileSync(path.join(at, 'pre-commit'), hook, { mode: 0o755 });
  // process-proof: only a real git commit shows whether git starts a pre-commit hook from the folder it is run in
  const commit = (cwd, env = fx.env) => spawnSync('git', ['-C', cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'x'], { encoding: 'utf8', env });
  const ran = () => (existsSync(marker) ? readFileSync(marker, 'utf8').split('\n').filter(Boolean) : []);
  // process-proof: the control: the hook installed in the main checkout runs for a commit there, so its absence below is the clone's
  assert.equal(commit(main).status, 0);
  assert.deepEqual(ran(), [realpathSync(main)], 'the hook runs in the main checkout');
  // process-proof: a commit in the clone, with the hook in the main checkout's own hooks folder, starts no hook
  assert.equal(commit(work).status, 0);
  // process-proof: the main checkout's local config names the hooks folder by absolute path, as hooks.md installs it
  execFileSync('git', ['-C', main, 'config', 'core.hooksPath', hooks]);
  // process-proof: a commit in the clone still starts no hook, since a clone does not take that config
  assert.equal(commit(work).status, 0);
  assert.deepEqual(ran(), [realpathSync(main)], 'neither install reaches the attempt clone');
  const global = path.join(fx.root, 'user.gitconfig');
  writeFileSync(global, `[core]\n\thooksPath = ${hooks}\n`);
  // process-proof: a user-level core.hooksPath is the one install git reads in the clone, which is when the guard's answer matters
  assert.equal(commit(work, { ...fx.env, GIT_CONFIG_GLOBAL: global }).status, 0);
  assert.deepEqual(ran().slice(1).map((at) => realpathSync(at)), [realpathSync(work)], 'a user-level hooksPath reaches the clone');
  // The guard's answer there: the link confirmed, no commit in the main checkout.
  assert.doesNotMatch(commitProblems(work).problems.join('\n'), MAIN_CHECKOUT, 'linked');
  // The same clone with its link unconfirmed, as a confined session's sandbox reads it: a commit in the main checkout.
  anchorClones({ session: STARTED[1].session, env: fx.as(STARTED[1].session), home: fx.home });
  assert.equal(checkoutRoots(work)?.unlinked, true, 'the precondition: this anchor leaves the clone unlinked');
  assert.match(commitProblems(work).problems.join('\n'), MAIN_CHECKOUT, 'unlinked: the wrong answer, reported for its own issue');
});
