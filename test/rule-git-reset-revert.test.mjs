import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { check, OVERRIDE } from '../plugins/aidrian/lib/rules/git-reset-revert.mjs';

// A repository whose `base` branch gained a commit after `work` branched from it, as a moved origin/main does.
function movedBase() {
  const dir = mkdtempSync(path.join(tmpdir(), 'reset-revert-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: dir } });
  git('init', '-q', '-b', 'base');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  writeFileSync(path.join(dir, 'a'), '1');
  git('add', 'a');
  git('commit', '-q', '-m', 'root');
  git('branch', 'old');
  git('switch', '-q', '-c', 'work');
  writeFileSync(path.join(dir, 'b'), '1');
  git('add', 'b');
  git('commit', '-q', '-m', 'work');
  git('switch', '-q', 'base');
  writeFileSync(path.join(dir, 'c'), '1');
  git('add', 'c');
  git('commit', '-q', '-m', 'base moved');
  git('switch', '-q', 'work');
  return dir;
}

test('denies a soft or mixed reset to a base that moved past the branch, and allows one to an ancestor', (t) => {
  const dir = movedBase();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const deny = (command) => assert.match(check(command, { cwd: dir, env: {} }) ?? '', /^Blocked: `git reset --(?:soft|mixed) base`/u, command);
  const allow = (command) => assert.equal(check(command, { cwd: dir, env: {} }), null, command);
  deny('git reset --soft base');
  deny('git reset -q --soft base && git commit -m one');
  deny('git reset base');
  deny(`cd ${dir} && git reset --soft base`);
  deny(`git -C ${dir} reset --soft base`);
  allow('git reset --soft old');
  allow('git reset --soft HEAD~1');
  allow('git reset --hard base');
  allow('git reset');
  allow('git reset -- a');
  allow('git reset base -- a');
  allow('git reset --soft no-such-ref');
  // The sanctioned route: a rebase first, after which the base is an ancestor.
  allow('git rebase base && git reset --soft base');
  allow('echo git reset --soft base');
  assert.equal(check('git reset --soft base', { cwd: dir, env: { [OVERRIDE]: '1' } }), null);
});

test('runs no git for a command with no reset', () => {
  const git = () => assert.fail('git ran');
  assert.equal(check('git status && npm test', { cwd: '/', env: {}, git }), null);
});
