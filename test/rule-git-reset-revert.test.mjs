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
  allow('git reset -p base');
  allow('git reset --pathspec-from-file=paths.txt base');
  allow('echo git reset --soft base');
  assert.equal(check('git reset --soft base', { cwd: REPO, env: { [OVERRIDE]: '1' }, git }), null);
  assert.deepEqual(calls, [], 'a reset that keeps no files or names no commit reads no ancestry');
});

test('any git command earlier on the line refuses a soft or mixed reset, without reading ancestry', () => {
  const { calls, git } = movedBase();
  const run = (command) => check(command, { cwd: REPO, env: {}, git });
  const chained = /^Blocked: `git reset --(?:soft|mixed) old` runs after another git command on the same line/u;
  // Alone, `old` is an ancestor and the reset runs; each command before it can move HEAD or `old` first. A commit with
  // no fetch, and the rebase route, are refused too: the reset runs as its own call, checked against the refs as they are.
  assert.equal(run('git reset --soft old'), null);
  calls.length = 0;
  for (const before of ['git fetch origin', 'git pull', 'git remote update origin', 'git commit -m work',
    'git rebase base', 'git fetch && git commit -m work', 'git -C /work/other fetch', 'git checkout -- a', 'git status']) {
    assert.match(run(`${before} && git reset --soft old`) ?? '', chained, before);
    assert.match(run(`${before}; git reset old`) ?? '', /then the reset as its own call/u, before);
  }
  // The advice keeps the chain's order and its conditions: what came after the reset runs after it, and a failure branch
  // such as `|| printf recovery` still runs only on failure.
  for (const line of ['git rebase base && git reset --soft old && git commit -m squash', 'git fetch origin && git reset --soft old || printf recovery']) {
    const split = run(line) ?? '';
    assert.match(split, /keeping its order and its conditions: run what came before it, then the reset as its own call, .*then what came after it only as the line's own `&&`, `\|\|`, or `;` would have run it/u, line);
    assert.doesNotMatch(split, /after the rest|once the reset succeeded/u, line);
  }
  // Every command the advice names is bare, so each of them, the ones after the reset included, runs where the line ran it.
  const where = /Run every one of these calls in the folder and with the git options the line gave the reset \(a `cd` or `git -C` before it included\)/u;
  assert.match(run('cd /work/other && git fetch && git reset --soft old && git commit -m squash') ?? '', where);
  // The standalone refusal suggests a rebase, which must run in that checkout too.
  assert.match(check('git -C /work/other reset --soft base', { cwd: REPO, env: {}, git: () => ({ status: 1, stdout: '', stderr: '' }) }) ?? '', where);
  assert.deepEqual(calls, [], 'a chained reset is refused before any git runs');
  // A reset that keeps no files, or names no commit, still runs after another git command.
  for (const reset of ['git reset --hard base', 'git reset -- a', 'git reset']) assert.equal(run(`git fetch && ${reset}`), null, reset);
  assert.equal(run('npm test && git reset --soft old'), null, 'a command that is not git chains nothing');
});

test('the refusal quotes a ref the shell would read, in every command it suggests', () => {
  const git = () => ({ status: 1, stdout: '', stderr: '' });
  const message = check("git reset --soft 'origin/a;b$(x)'", { cwd: REPO, env: {}, git }) ?? '';
  const quoted = "'origin/a;b$(x)'";
  assert.ok(message.includes(`\`git reset --soft ${quoted}\``) && message.includes(`\`git rebase ${quoted}\``), message);
  assert.doesNotMatch(message.replaceAll(quoted, ''), /a;b/u);
  assert.match(check('git reset --soft origin/main', { cwd: REPO, env: {}, git }) ?? '', /`git rebase origin\/main`/u);
  // zsh's extended glob reads `^` and `~` as pattern syntax.
  for (const ref of ['origin/main^', 'origin/main~2']) {
    assert.ok((check(`git reset --soft ${ref}`, { cwd: REPO, env: {}, git }) ?? '').includes(`\`git rebase '${ref}'\``), ref);
  }
});

test('runs no git for a command with no reset', () => {
  const git = () => assert.fail('git ran');
  assert.equal(check('git status && npm test', { cwd: '/', env: {}, git }), null);
});
