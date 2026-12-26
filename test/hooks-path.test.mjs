import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { hooksPathProblem } from '../plugins/aidrian/lib/hooks-path.mjs';
import { cliCall } from './cli-call.mjs';

const XDG = path.join(tmpdir(), 'aidrian-hooks-path-state');
const NAMED = /^core\.hooksPath is set to /u;

// A main checkout with one commit and a linked worktree, as the repository a session works in: { main, tree, git }, with
// `git` running in the main checkout. realpath: git prints real paths, and on macOS the temp folder is behind a symlink.
function repository(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-hooks-path-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = path.join(dir, 'main');
  const tree = path.join(dir, 'tree');
  // process-proof: which scope a hooks path is read from, and what a relative one resolves to, are git's own answers.
  const git = (...args) => execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  // process-proof: a real repository, since the check reads the config through git and resolves against the work tree git prints.
  execFileSync('git', ['init', '-q', '-b', 'main', main]);
  // process-proof: git worktree add needs a commit; an unborn HEAD has no branch for it to link.
  git('commit', '-q', '--allow-empty', '-m', 'init');
  // process-proof: only a real linked worktree writes the `.git` file whose gitdir pointer git refuses to follow, which is the whole case.
  git('worktree', 'add', '-q', '-b', 'task', tree);
  return { main, tree, git };
}

// A hook that says it ran and refuses, in `dir`.
function refusingHook(dir, says) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'pre-commit'), `#!/bin/sh\necho ${says}\nexit 1\n`, { mode: 0o755 });
}

test('the hooks path a checkout is configured with is judged where a commit would read it', (t) => {
  const { main, tree, git } = repository(t);
  const sub = path.join(main, 'sub');
  mkdirSync(path.join(sub, 'team-hooks'), { recursive: true });
  mkdirSync(path.join(main, 'team-hooks'));
  const gone = path.join(homedir(), '.aidrian-hooks-path-test-gone');

  // Every read the plugin makes carries `-c core.hooksPath=/dev/null` (lib/git.mjs GATE_CONFIG), which a session's own
  // commit does not: the command-line scope is the read's, never the checkout's, so nothing is configured here yet.
  for (const from of [main, tree, sub]) assert.equal(hooksPathProblem(from), null, `nothing configured, read in ${from}`);

  // `value` as git would read it in each folder: the path it is refused by, or null for no claim.
  const rows = [
    // The demonstrated case (#1265): resolved against the top of the working tree, where a linked worktree's `.git` is a file.
    { value: '.git/hooks', at: { [main]: null, [tree]: path.join(tree, '.git/hooks') } },
    // An absolute folder that is there is the install the commit guard documents.
    { value: path.join(main, 'team-hooks'), at: { [main]: null, [tree]: null } },
    // Relative, and the folder below the top is the one that must not count: a commit in `sub` runs the top's hooks.
    { value: 'team-hooks', at: { [main]: null, [sub]: null, [tree]: path.join(tree, 'team-hooks') } },
    // `~` is git's to expand, so the path refused is the expanded one, never the `~` it was written as.
    { value: '~/.aidrian-hooks-path-test-gone', at: { [main]: gone, [tree]: gone } },
  ];
  for (const { value, at } of rows) {
    // process-proof: the value must sit in git's own config for the read to answer by git's scope order and path type.
    git('config', 'core.hooksPath', value);
    for (const [from, refused] of Object.entries(at)) {
      const problem = hooksPathProblem(from);
      if (refused === null) {
        assert.equal(problem, null, `${value} read in ${from}`);
        continue;
      }
      assert.match(problem, NAMED, `${value} read in ${from}`);
      assert.ok(problem.includes(refused), `${value} read in ${from}: ${problem}`);
      // A configured path that is absent is never reported as no path configured at all.
      assert.doesNotMatch(problem, /no hooks path|none is set|is not set/u, problem);
    }
  }
});

test('git starts no hook from a path that resolves to nothing, the commit lands, and check refuses by that path', async (t) => {
  const { main, tree, git } = repository(t);
  mkdirSync(path.join(tree, '.aidrian'), { recursive: true });
  writeFileSync(path.join(tree, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  writeFileSync(path.join(tree, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  const check = () => cliCall(['check'], { cwd: tree, env: { ...process.env, XDG_STATE_HOME: XDG } });
  const passing = await check();
  assert.equal(passing.status, 0, passing.stderr);

  // Both candidate folders at once, as #1265 demonstrated: the folder every worktree shares, and this worktree's own.
  refusingHook(path.join(main, '.git/hooks'), 'RAN-FROM-COMMON-GITDIR');
  refusingHook(path.join(main, '.git/worktrees/task/hooks'), 'RAN-FROM-WORKTREE-GITDIR');
  // process-proof: a hook is a program git starts, so only a real commit says whether either of these two ran.
  const commit = () => execFileSync('git', ['-C', tree, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'x'], { encoding: 'utf8', stdio: 'pipe' });
  assert.throws(commit, (error) => `${error.stdout}${error.stderr}`.includes('RAN-FROM-COMMON-GITDIR'), 'the control: a hook git finds refuses');

  // process-proof: the setting is git's to resolve, and the commit below is the silence it causes.
  git('config', 'core.hooksPath', '.git/hooks');
  // Both hooks refuse, so a commit that git completes at all is one where neither of them was started.
  assert.doesNotThrow(commit, 'neither hook started, and the commit landed');

  const refused = await check();
  assert.equal(refused.status, 1, refused.stdout);
  assert.ok(refused.stderr.includes(path.join(tree, '.git/hooks')), refused.stderr);
});
