// The Claude account a profile is signed in to, as the one-way key the limits exchange files every Claude reading under
// (plugins/aidrian/lib/hosts/claude-code-account.mjs). A cockpit shows only its own account's reading by this key, so a
// key that two accounts share, or one read from a file that is not this user's own, would show another account's numbers.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { accountKey } from '../plugins/aidrian/lib/hosts/claude-code-account.mjs';
import { ACCOUNT } from './claude-account-fixture.mjs';

const profile = async (t, record = { oauthAccount: ACCOUNT }) => {
  const dir = await mkdtemp(join(tmpdir(), 'claude-account-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, '.claude.json');
  if (record !== null) await writeFile(file, typeof record === 'string' ? record : JSON.stringify(record));
  return { dir, file, env: { CLAUDE_CONFIG_DIR: dir } };
};

test('one key per account and organization, whatever the case of the ids, and a different key for another', async (t) => {
  const { env } = await profile(t);
  const { key } = accountKey(env);
  assert.match(key, /^[0-9a-f]{16}$/u);
  const upper = await profile(t, { oauthAccount: { accountUuid: ACCOUNT.accountUuid.toUpperCase(), organizationUuid: ACCOUNT.organizationUuid.toUpperCase() } });
  assert.equal(accountKey(upper.env).key, key, 'the same pair in upper case');
  const otherAccount = await profile(t, { oauthAccount: { ...ACCOUNT, accountUuid: '11111111-2222-4333-8444-555555555555' } });
  const otherOrg = await profile(t, { oauthAccount: { ...ACCOUNT, organizationUuid: '11111111-2222-4333-8444-555555555555' } });
  assert.notEqual(accountKey(otherAccount.env).key, key, 'another account');
  assert.notEqual(accountKey(otherOrg.env).key, key, 'another organization');
  assert.notEqual(accountKey(otherAccount.env).key, accountKey(otherOrg.env).key);
  assert.equal(key.includes(ACCOUNT.accountUuid.slice(0, 8)), false, 'no part of an id shows through');
});

test('a file that cannot give a key answers a problem naming the read that failed', async (t) => {
  const missing = await profile(t, null);
  const cases = [
    ['a missing file', missing.env, /\.claude\.json is missing/u],
    ['invalid JSON', (await profile(t, '{ not json')).env, /not JSON/u],
    ['no oauthAccount', (await profile(t, { projects: {} })).env, /names no signed-in account/u],
    ['a non-UUID account id', (await profile(t, { oauthAccount: { ...ACCOUNT, accountUuid: 'not-a-uuid' } })).env, /no account and organization id/u],
    ['a missing organization id', (await profile(t, { oauthAccount: { accountUuid: ACCOUNT.accountUuid } })).env, /no account and organization id/u],
  ];
  for (const [name, env, problem] of cases) {
    const answer = accountKey(env);
    assert.equal(answer.key, undefined, name);
    assert.match(answer.problem, problem, name);
    assert.equal(answer.problem.includes(ACCOUNT.accountUuid), false, `${name}: no id in the problem`);
  }

  const big = await profile(t);
  await truncate(big.file, 8 * 1024 * 1024 + 1);
  assert.match(accountKey(big.env).problem, /over 8 MiB/u, 'a file over 8 MiB');
  const hard = await profile(t);
  await link(hard.file, join(hard.dir, 'second-name.json'));
  assert.match(accountKey(hard.env).problem, /more than one link/u, 'a file with a second name');
});

// A dotfile manager links .claude.json, so a link is followed once, to a target that must be a regular file of this
// user's own; a folder, or another user's file, at the end of the link gives no key.
test('the same key through a link to a regular file of this user`s, and none through a link to anything else', async (t) => {
  const real = await profile(t);
  const linked = await profile(t, null);
  await symlink(real.file, linked.file);
  assert.equal(accountKey(linked.env).key, accountKey(real.env).key);

  const folder = await profile(t, null);
  await mkdir(join(folder.dir, 'target'));
  await symlink(join(folder.dir, 'target'), folder.file);
  assert.match(accountKey(folder.env).problem, /not a regular file/u);

  // Another user's file: the files are this user's, so the process is made to run as someone else instead, which is the
  // same comparison from the other side.
  const foreign = await profile(t);
  const viaLink = await profile(t, null);
  await symlink(foreign.file, viaLink.file);
  const uid = process.getuid();
  t.mock.method(process, 'getuid', () => uid + 1);
  assert.match(accountKey(foreign.env).problem, /another user's/u, 'another owner');
  assert.match(accountKey(viaLink.env).problem, /another user's/u, 'a link to another user`s file');
  t.mock.restoreAll();
  assert.equal(accountKey(viaLink.env).key, accountKey(real.env).key, 'and the same file is this user`s again');
});

// The cockpit asks on every poll, and .claude.json runs to half a megabyte: one parse until the file changes.
test('the file is parsed once while its stat is unchanged, and again once it changes', async (t) => {
  const { env, file } = await profile(t);
  let parses = 0;
  const parse = (text) => { parses += 1; return JSON.parse(text); };
  const first = accountKey(env, { parse });
  const second = accountKey(env, { parse });
  assert.equal(parses, 1, 'the second call used the first answer');
  assert.deepEqual(second, first);

  await writeFile(file, JSON.stringify({ oauthAccount: { ...ACCOUNT, accountUuid: '11111111-2222-4333-8444-555555555555' } }));
  await utimes(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  const changed = accountKey(env, { parse });
  assert.equal(parses, 2, 'a changed file is parsed again');
  assert.notEqual(changed.key, first.key);
});

// The key is a stable formula, not whatever accountKey happens to answer: a reading filed by one release is found by the
// next only while the domain, the order of the two ids, their case and the length stay the same.
test('the key is the first 16 hex digits of the domain-prefixed digest of the lower-cased ids, account first', async (t) => {
  const { env } = await profile(t);
  const expected = createHash('sha256')
    .update(`aidrian-limits-account-v1\0${ACCOUNT.accountUuid.toLowerCase()}\0${ACCOUNT.organizationUuid.toLowerCase()}`)
    .digest('hex').slice(0, 16);
  assert.equal(expected, 'e7d267ef78c3d333', 'the formula itself, for the fixture account');
  assert.equal(accountKey(env).key, expected);
});
