import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { commitReviewed, pushReviewed, reviewTree } from '../scripts/supervised-locales/publication.mjs';

test('only the reviewed locale commit reaches the attended branch through normal hooks', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'publication-')));
  const cwd = join(root, 'work');
  const remote = join(root, 'remote');
  const branch = 'translations';
  const file = join(cwd, 'locale');
  // process-proof: the working checkout needs a real index and executable hooks.
  execFileSync('git', ['init', '-q', '-b', branch, cwd]);
  // process-proof: a separate receive-pack destination exposes unexpected ref updates.
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  // process-proof: exercise Git's local transport without network or developer configuration.
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  // process-proof: bind the origin push destination independently of the approval.
  git('remote', 'add', 'origin', remote);
  writeFileSync(file, 'original');
  // process-proof: seed a tracked regular file in the initial index.
  git('add', 'locale');
  // process-proof: create an actual parent object for the publication.
  git('commit', '-qm', 'base');
  // process-proof: establish the predecessor on the bare branch.
  git('push', '-q', 'origin', branch);
  // process-proof: distinguish the approved remote tip from the local parent.
  const earlier = git('rev-parse', 'HEAD');
  writeFileSync(file, 'local');
  // process-proof: reproduce an outgoing change invisible in the candidate diff.
  git('commit', '-qam', 'local');
  // process-proof: pin the approval to the checkout's exact starting object.
  const base = git('rev-parse', 'HEAD');
  const input = { cwd, remote, branch, base, paths: ['locale'] };
  writeFileSync(file, 'reviewed');
  assert.throws(() => reviewTree(input), /unpublished/);
  // process-proof: align the remote independently before approving a single new commit.
  git('push', '-q', 'origin', branch);
  const remoteHead = base;
  assert.throws(() => reviewTree({ ...input, branch: 'other' }));
  const calls = t.mock.method(childProcess, 'execFileSync');
  syncBuiltinESMExports();
  t.after(() => {
    calls.mock.restore();
    syncBuiltinESMExports();
  });
  const inspections = () => calls.mock.calls.filter(({ arguments: [program, args] }) =>
    program === 'git' && args.includes('ls-remote') && !args.includes('--get-url'));
  assert.throws(() => reviewTree({ ...input, remote: cwd }));
  for (const destination of [`file://${remote}`, '../remote']) {
    assert.throws(() => reviewTree({ ...input, remote: destination }), /absolute local receiver/);
  }
  // process-proof: Git resolves an explicit push URL independently of the fetch URL.
  git('config', 'remote.origin.pushurl', cwd);
  assert.throws(() => reviewTree(input), /origin destination changed/);
  assert.throws(() => reviewTree({ ...input, remote: cwd }), /local bare receiver root/);
  // process-proof: discovery from a subdirectory can report a bare parent.
  git('config', 'remote.origin.pushurl', join(remote, 'objects'));
  assert.throws(() => reviewTree({ ...input, remote: join(remote, 'objects') }), /local bare receiver root/);
  assert.equal(inspections().length, 0);
  // process-proof: restore the sole fixture destination for the attended publication.
  git('config', '--unset', 'remote.origin.pushurl');
  writeFileSync(join(cwd, 'extra'), 'unrelated');
  assert.throws(() => reviewTree(input));
  unlinkSync(join(cwd, 'extra'));
  process.env.GIT_INDEX_FILE = join(root, 'redirect');
  // Default Git cleanup would strip the approved leading blank line and trailing spaces.
  const approval = { ...input, ...reviewTree(input), message: '\nLocales  \n\nAgent-Tool: test\n' };
  assert.equal(inspections().length, 1);
  delete process.env.GIT_INDEX_FILE;
  assert.equal(approval.remoteHead, remoteHead);
  assert.throws(() => commitReviewed({ ...approval, message: 'Invalid\0message' }), /valid message required/);
  writeFileSync(file, 'drift');
  assert.throws(() => commitReviewed(approval));
  // process-proof: neither preview nor a stale approval may stage files.
  assert.equal(git('diff', '--cached', '--name-only'), '');
  writeFileSync(file, 'reviewed');
  const hook = join(cwd, '.git/hooks/pre-commit');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.throws(() => commitReviewed(approval));
  // process-proof: a hook veto must leave the attempted index for inspection.
  assert.equal(git('write-tree'), approval.tree);
  assert.throws(() => reviewTree(input));
  unlinkSync(hook);
  // process-proof: the fixture operator explicitly restores the index after inspection.
  git('restore', '--staged', 'locale');
  const ready = { ...approval, commit: commitReviewed(approval) };
  assert.throws(() => pushReviewed({ ...ready, commit: base }));
  assert.throws(() => pushReviewed({ ...ready, tree: base }));
  assert.throws(() => pushReviewed({ ...ready, remoteHead: earlier }));
  const veto = join(cwd, '.git/hooks/pre-push');
  writeFileSync(veto, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.throws(() => pushReviewed(ready));
  // process-proof: no failed attempt may advance the receiving branch.
  assert.equal(git('--git-dir', remote, 'rev-parse', branch), remoteHead);
  unlinkSync(veto);
  const rewrite = join(cwd, '.git/hooks/commit-msg');
  writeFileSync(rewrite, '#!/bin/sh\necho replacement > "$1"\n', { mode: 0o755 });
  // process-proof: reproduce a hook rewriting the message without changing the approved tree.
  git('commit', '--amend', '-qm', approval.message);
  // process-proof: verify the rewritten commit itself is refused before transport.
  const rewritten = git('rev-parse', 'HEAD');
  const before = inspections().length;
  assert.throws(() => pushReviewed({ ...ready, commit: rewritten }), /commit message changed/);
  assert.equal(inspections().length, before);
  unlinkSync(rewrite);
  // process-proof: restore the original reviewed commit in the disposable checkout.
  git('reset', '--soft', ready.commit);
  // process-proof: an annotated tag would hitch a ride with followTags enabled.
  git('tag', '-am', 'private', 'private');
  // process-proof: reproduce implicit tag publication from user defaults.
  git('config', 'push.followTags', 'true');
  assert.equal(pushReviewed(ready), 'pushed');
  assert.equal(pushReviewed(ready), 'already-pushed');
  // process-proof: verify the entire receiving namespace, not just the requested ref.
  assert.equal(git('--git-dir', remote, 'show-ref'), `${ready.commit} refs/heads/${branch}`);
});
