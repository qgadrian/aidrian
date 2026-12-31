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
  // The sanctioned route: a rebase first, after which the base is an ancestor.
  allow('git rebase base && git reset --soft base');
  allow('echo git reset --soft base');
  assert.equal(check('git reset --soft base', { cwd: REPO, env: { [OVERRIDE]: '1' }, git }), null);
  assert.deepEqual(calls, [], 'a reset that keeps no files, names no commit, or follows a HEAD move reads no ancestry');
});

test('a fetch earlier on the line refuses the reset, and a reset or checkout of paths does not stand for a HEAD move', () => {
  const { calls, git } = movedBase();
  const run = (command) => check(command, { cwd: REPO, env: {}, git });
  // Read before the fetch, `old` is an ancestor; the fetch can move it past HEAD before the reset runs.
  assert.match(run('git fetch origin && git reset --soft old') ?? '', /^Blocked: `git reset --soft old` runs after a `git fetch` on the same line/u);
  assert.match(run('git fetch && git reset base') ?? '', /Split the reset into its own call/u);
  // Whatever runs between them: a commit after the fetch leaves the fetched tip outside HEAD's ancestry, and even a
  // rebase is refused, since only the reset in its own call is checked against the fetched commit.
  // A pull runs a fetch, so it refuses the reset as a fetch does, even when the reset names its own upstream.
  for (const fetch of ['fetch', 'pull']) {
    for (const between of ['git commit -m work', 'git checkout README.md', 'git rebase base']) {
      assert.match(run(`git ${fetch} origin && ${between} && git reset --soft old`) ?? '', new RegExp(`^Blocked: \`git reset --soft old\` runs after a \`git ${fetch}\` on the same line`, 'u'), `${fetch} ${between}`);
    }
    assert.match(run(`git ${fetch} && git reset --soft old`) ?? '', new RegExp(`Split the reset into its own call, after the ${fetch}`, 'u'), fetch);
  }
  assert.equal(run('git fetch && git reset --hard base'), null);
  calls.length = 0;
  for (const before of ['git reset -- a', 'git reset base a', 'git reset', 'git checkout -- a']) {
    assert.match(run(`${before} && git reset --soft base`) ?? '', /^Blocked: `git reset --soft base` moves the branch/u, before);
  }
  assert.equal(calls.length, 4, 'each reset after a path form read its ancestry');
  assert.equal(run('git checkout main && git reset --soft base'), null, 'a checkout of a branch moves HEAD');
});

test('a fetch after a HEAD move refuses the reset, and a move in another checkout or of paths moves none here', () => {
  const { calls, git } = movedBase();
  const run = (command) => check(command, { cwd: REPO, env: {}, git });
  const fetchRefused = /^Blocked: `git reset --soft base` runs after a `git fetch` on the same line/u;
  assert.match(run('git rebase base && git fetch origin && git reset --soft base') ?? '', fetchRefused);
  // Worktrees share refs, so a fetch from another checkout moves this one's too.
  assert.match(run('git -C /work/other fetch && git reset --soft base') ?? '', fetchRefused);
  calls.length = 0;
  const moved = /^Blocked: `git reset --soft base` moves the branch/u;
  for (const before of ['git -C /work/other rebase base', 'git checkout -p', 'git checkout --patch main',
    'git reset -p base', 'git reset --patch base', 'git reset --pathspec-from-file=paths.txt base',
    'git reset --pathspec-from-file paths.txt']) {
    assert.match(run(`${before} && git reset --soft base`) ?? '', moved, before);
  }
  assert.equal(calls.length, 7, 'each reset after a move elsewhere or of paths read its ancestry');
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
