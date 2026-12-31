import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { check, OVERRIDE } from '../plugins/aidrian/lib/rules/git-reset-revert.mjs';

// The rule's one git call, answered in process as a repository whose `base` gained a commit after the branch left it
// would: `base` is not an ancestor of HEAD (1), `old` and `HEAD~1` are (0), and an unknown ref is unreadable (128).
const REPO = '/work/repo';
const ANSWERS = { base: 1, old: 0, 'HEAD~1': 0 };
function movedBase() {
  const calls = [];
  const git = (args, where, options) => {
    calls.push({ args, where, options });
    assert.deepEqual(args.slice(0, 2), ['merge-base', '--is-ancestor']);
    assert.equal(args[3], 'HEAD');
    return { status: ANSWERS[args[2]] ?? 128, stdout: '', stderr: '' };
  };
  return { calls, git };
}

test('denies a soft or mixed reset to a base that moved past the branch, and allows one to an ancestor', () => {
  const { calls, git } = movedBase();
  const run = (command, cwd = REPO) => check(command, { cwd, env: {}, git });
  const deny = (command, cwd) => assert.match(run(command, cwd) ?? '', /^Blocked: `git reset --(?:soft|mixed) base`/u, command);
  const allow = (command) => assert.equal(run(command), null, command);
  deny('git reset --soft base');
  deny('git reset -q --soft base && git commit -m one');
  deny('git reset base');
  // The ancestry is read in the folder the reset runs in, not the session's.
  calls.length = 0;
  deny(`cd ${REPO} && git reset --soft base`, '/elsewhere');
  deny(`git -C ${REPO} reset --soft base`, '/elsewhere');
  assert.deepEqual(calls.map(({ where }) => where), [REPO, REPO]);
  allow('git reset --soft old');
  allow('git reset --soft HEAD~1');
  allow('git reset --soft no-such-ref');
  calls.length = 0;
  allow('git reset --hard base');
  allow('git reset');
  allow('git reset -- a');
  allow('git reset base -- a');
  // The sanctioned route: a rebase first, after which the base is an ancestor.
  allow('git rebase base && git reset --soft base');
  allow('echo git reset --soft base');
  assert.equal(check('git reset --soft base', { cwd: REPO, env: { [OVERRIDE]: '1' }, git }), null);
  assert.deepEqual(calls, [], 'a reset that keeps no files, names no commit, or follows a HEAD move reads no ancestry');
});

test('runs no git for a command with no reset', () => {
  const git = () => assert.fail('git ran');
  assert.equal(check('git status && npm test', { cwd: '/', env: {}, git }), null);
});
