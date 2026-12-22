import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { linkedCheckout } from '../plugins/aidrian/lib/linked-checkout.mjs';

test('only canonical roots with reciprocal Git registrations match', t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'linked-checkout-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'main');
  const child = join(base, 'external tree');
  const nested = join(root, '.worktrees', 'nested');
  // process-proof: Git supplies the main checkout layout and local non-bare configuration.
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  // process-proof: both branch registrations need a real shared starting commit.
  execFileSync('git', ['-C', root, '-c', 'user.name=test', '-c', 'user.email=test@example.com',
    'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'initial']);
  // process-proof: the external checkout has a Git-selected admin name distinct from its branch.
  execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', 'outside', child]);
  // process-proof: a second genuine registration distinguishes nested membership from swapped pointers.
  execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', 'inside', nested]);
  assert.equal(linkedCheckout(root, child), true);
  assert.equal(linkedCheckout(root, nested), true);
  const alias = join(base, 'alias');
  symlinkSync(child, alias);
  const sub = join(child, 'sub');
  mkdirSync(sub);
  for (const candidate of [root, sub, alias, `${child}/.`, 'relative', null, base]) {
    assert.equal(linkedCheckout(root, candidate), false, String(candidate));
  }
  assert.equal(linkedCheckout(nested, child), false);
  const unrelated = join(base, 'unrelated');
  // process-proof: another valid main repository is not a linked checkout.
  execFileSync('git', ['init', '-q', '-b', 'main', unrelated]);
  assert.equal(linkedCheckout(root, unrelated), false);
  assert.equal(linkedCheckout(unrelated, child), false);
  const marker = join(child, '.git');
  const common = join(root, '.git');
  const admin = readFileSync(marker, 'utf8').trimEnd().slice('gitdir: '.length);
  for (const [file, value] of [
    [marker, readFileSync(join(nested, '.git'))],
    [marker, `gitdir: ${admin}\nextra\n`],
    [marker, 'x'.repeat(100000)],
    [join(admin, 'gitdir'), join(nested, '.git')],
    [join(admin, 'commondir'), root],
    [join(admin, 'HEAD'), 'a'.repeat(40)],
    [join(admin, 'HEAD'), 'ref: refs/heads/../bad'],
    [join(common, 'HEAD'), 'b'.repeat(40)],
    [join(common, 'config'), '[core]\n bare = true\n'],
    [join(common, 'config'), '[core]\n bare = false\n[include]\n path = override\n'],
    [join(common, 'config'), '[core]\n bare = false\n[extensions]\n worktreeConfig = true\n'],
  ]) {
    const saved = readFileSync(file);
    writeFileSync(file, value);
    assert.equal(linkedCheckout(root, child), false, file);
    writeFileSync(file, saved);
  }
  assert.equal(linkedCheckout(root, child), true);
  renameSync(marker, `${marker}.saved`);
  assert.equal(linkedCheckout(root, child), false);
  symlinkSync(`${marker}.saved`, marker);
  assert.equal(linkedCheckout(root, child), false);
  rmSync(marker);
  // process-proof: an actual pipe with no writer must be rejected without reading it.
  execFileSync('mkfifo', [marker]);
  assert.equal(linkedCheckout(root, child), false);
  rmSync(nested, { recursive: true });
  assert.equal(linkedCheckout(root, nested), false);
});
