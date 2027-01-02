// The Claude account a profile is signed in to, as the one-way key the limits exchange files every Claude reading under
// (plugins/aidrian/lib/hosts/claude-code-account.mjs). A cockpit shows only its own account's reading by this key, so a
// key that two accounts share, or one read from a file that is not this user's own, would show another account's numbers.
import '../scripts/test-state.mjs';
import { refused } from './claude-usage-guard.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, realpath, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { inspect } from 'node:util';

import { accountKey, credentialStore, DEFAULT_SERVICE, loginOverride, managedSources, readCredential } from '../plugins/aidrian/lib/hosts/claude-code-account.mjs';
import { keychainPassword } from '../plugins/aidrian/lib/project-token.mjs';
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

// A saved login as Claude Code keeps it, with fake values throughout. TOKEN and REFRESH must never come back out.
const TOKEN = 'fake-token-not-real-0001';
const REFRESH = 'fake-refresh-not-real-0002';
const login = (fields = {}) => JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: Date.now() + 3600000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max', ...fields } });
// The keychain item name Claude Code gives a profile's folder, computed here from its own formula.
const hashed = (folder) => `Claude Code-credentials-${createHash('sha256').update(folder.normalize('NFC')).digest('hex').slice(0, 8)}`;
// A keychain that records every item it is asked for, and answers from `items` by service name.
function keychain(items = {}) {
  const asked = [];
  const read = async ({ service, account }) => {
    asked.push(service);
    assert.equal(typeof account, 'string');
    return service in items ? { password: items[service] } : { missing: true };
  };
  return { read, asked };
}
const folder = async (t, name) => {
  const dir = await mkdtemp(join(tmpdir(), `claude-${name}-`));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return realpath(dir);
};
// Every text a returned value or an error could show: its JSON, its inspection with everything shown, and that
// inspection again without the custom inspector.
const shows = (value) => [JSON.stringify(value) ?? '', inspect(value, { showHidden: true, depth: null }), inspect(value, { showHidden: true, depth: null, customInspect: false })].join('\n');

test('the keychain item follows the profile`s variables, CLAUDE_SECURESTORAGE_CONFIG_DIR first', async (t) => {
  const home = await folder(t, 'home');
  const p = await folder(t, 'p');
  assert.equal(hashed('/p'), 'Claude Code-credentials-00d74baf', 'the formula for one folder, pinned');
  assert.deepEqual(credentialStore({ HOME: home }).services, [DEFAULT_SERVICE], 'no variable: the default item');
  assert.equal(DEFAULT_SERVICE, 'Claude Code-credentials');
  assert.deepEqual(credentialStore({ HOME: home, CLAUDE_CONFIG_DIR: p }).services, [hashed(p)], 'a profile folder: its hashed item');
  assert.deepEqual(credentialStore({ HOME: home, CLAUDE_SECURESTORAGE_CONFIG_DIR: '' }).services, [DEFAULT_SERVICE], 'defined and empty: the default item');
  const viaLink = join(home, 'store-link');
  await symlink(p, viaLink);
  assert.deepEqual(credentialStore({ HOME: home, CLAUDE_CONFIG_DIR: p, CLAUDE_SECURESTORAGE_CONFIG_DIR: viaLink }).services, [hashed(viaLink)],
    'the secure-storage folder outranks the config folder, hashed as it is given');
});

test('the login is read only from the account file`s own profile, and the default item only for the default profile', async (t) => {
  const home = await folder(t, 'home');
  const p = await folder(t, 'p');
  const s = await folder(t, 's');
  for (const env of [{ HOME: home, CLAUDE_CONFIG_DIR: p, CLAUDE_SECURESTORAGE_CONFIG_DIR: s }, { HOME: home, CLAUDE_CONFIG_DIR: p, CLAUDE_SECURESTORAGE_CONFIG_DIR: '' }]) {
    const store = keychain({ [DEFAULT_SERVICE]: login(), [hashed(s)]: login() });
    assert.deepEqual(await readCredential(env, { keychain: store.read }), { refused: 'credential store differs from account file' }, JSON.stringify(env));
    assert.deepEqual(store.asked, [], 'no keychain read');
  }
  const viaLink = join(home, 'store-link');
  await symlink(p, viaLink);
  const same = keychain({ [hashed(viaLink)]: login() });
  assert.ok((await readCredential({ HOME: home, CLAUDE_CONFIG_DIR: p, CLAUDE_SECURESTORAGE_CONFIG_DIR: viaLink }, { keychain: same.read })).credential, 'the same folder through a link');
  assert.deepEqual(same.asked, [hashed(viaLink)]);

  // A relative folder names another profile from every folder it is read in, the same one included.
  const here = relative(process.cwd(), p);
  for (const [name, env] of [['CLAUDE_CONFIG_DIR', { HOME: home, CLAUDE_CONFIG_DIR: here }], ['CLAUDE_SECURESTORAGE_CONFIG_DIR', { HOME: home, CLAUDE_CONFIG_DIR: p, CLAUDE_SECURESTORAGE_CONFIG_DIR: here }]]) {
    const store = keychain({ [hashed(here)]: login(), [DEFAULT_SERVICE]: login() });
    assert.deepEqual(await readCredential(env, { keychain: store.read }), { refused: `${name} is not an absolute path` }, name);
    assert.deepEqual(store.asked, [], `${name}: no keychain read`);
  }

  const missing = keychain({ [DEFAULT_SERVICE]: login() });
  assert.deepEqual(await readCredential({ HOME: home, CLAUDE_CONFIG_DIR: p }, { keychain: missing.read }), { missing: true });
  assert.deepEqual(missing.asked, [hashed(p)], 'another profile never borrows the default login');

  await writeFile(join(home, '.claude.json'), '{}');
  const defaultProfile = await folder(t, 'default-profile');
  await symlink(join(home, '.claude.json'), join(defaultProfile, '.claude.json'));
  const fallback = keychain({ [DEFAULT_SERVICE]: login() });
  assert.ok((await readCredential({ HOME: home, CLAUDE_CONFIG_DIR: defaultProfile }, { keychain: fallback.read })).credential);
  assert.deepEqual(fallback.asked, [hashed(defaultProfile), DEFAULT_SERVICE], 'a key file that is the default profile`s own may use the default item');
});

test('keychainPassword runs /usr/bin/security by path, with the password on stdout and never in argv', () => {
  const calls = [];
  const exec = (file, args, options) => { calls.push({ file, args, options }); return '{"claudeAiOauth":{}}\n'; };
  assert.deepEqual(keychainPassword({ service: 'Claude Code-credentials', account: 'someone' }, { exec }), { password: '{"claudeAiOauth":{}}' }, 'no shape check: the caller reads the password');
  assert.equal(calls[0].file, '/usr/bin/security');
  assert.deepEqual(calls[0].args, ['find-generic-password', '-a', 'someone', '-w', '-s', 'Claude Code-credentials']);
  assert.equal(calls[0].options.maxBuffer, 65536);
  assert.equal(calls[0].options.timeout, 5000);
  const failing = (fields) => () => { throw Object.assign(new Error(`Command failed\n${TOKEN}`), { stdout: TOKEN, stderr: TOKEN, ...fields }); };
  assert.deepEqual(keychainPassword({ service: 's', account: 'a' }, { exec: failing({ status: 44 }) }), { missing: true });
  assert.deepEqual(keychainPassword({ service: 's', account: 'a' }, { exec: failing({ status: 51 }) }), { problem: 'keychain read failed (exit 51)' });
  assert.deepEqual(keychainPassword({ service: 's', account: 'a' }, { exec: failing({ code: 'ETIMEDOUT' }) }), { problem: 'keychain read timed out' });
});

test('the saved login never shows: not in what the read returns, nor in any error, whatever the store held', async (t) => {
  const home = await folder(t, 'home');
  const env = { HOME: home };
  const secret = 'fake-secret-not-real-0003';
  const answers = [
    await readCredential(env, { keychain: async () => ({ password: `${secret} is not JSON` }) }),
    await readCredential(env, { keychain: async () => ({ password: login() }) }),
    await readCredential(env, { keychain: async () => ({ password: login({ accessToken: `${TOKEN} has a space` }) }) }),
    await readCredential(env, { keychain: async () => { throw Object.assign(new Error(TOKEN), { stdout: TOKEN }); } }),
    await readCredential(env, { keychain: (entry) => keychainPassword(entry, { exec: () => { throw Object.assign(new Error(`Command failed\n${TOKEN}`), { status: 51, stdout: TOKEN, stderr: REFRESH }); } }) }),
  ];
  assert.deepEqual(answers[0], { problem: 'credential unreadable' });
  assert.ok(answers[1].credential);
  assert.deepEqual(answers[2], { problem: 'credential unreadable' });
  assert.deepEqual(answers[3], { problem: 'keychain read failed (exit unknown)', keychain: true });
  assert.deepEqual(answers[4], { problem: 'keychain read failed (exit 51)', keychain: true });
  for (const answer of answers) {
    for (const hidden of [secret, TOKEN, REFRESH]) assert.equal(shows(answer).includes(hidden), false, `${hidden} in ${shows(answer)}`);
  }
  assert.equal(answers[1].credential.bearer(), `Bearer ${TOKEN}`, 'the token is there for the one header that needs it');
  assert.deepEqual(refused, []);
});

test('only the expiry, the scopes and whether a refresh token exists are kept of the login', async (t) => {
  const home = await folder(t, 'home');
  const { credential } = await readCredential({ HOME: home }, { keychain: async () => ({ password: login() }) });
  const everything = inspect(credential, { showHidden: true, depth: null, customInspect: false });
  assert.equal(everything.includes('refreshToken'), false);
  assert.equal(everything.includes(REFRESH), false);
  assert.equal(everything.includes('subscriptionType'), false);
  assert.deepEqual(Object.keys(credential).sort(), ['expiresAt', 'hasRefreshToken', 'scopes']);
  assert.equal(credential.hasRefreshToken, true);
  assert.deepEqual(JSON.parse(JSON.stringify(credential)), { token: '[redacted]' });
  assert.equal(inspect(credential), "{ token: '[redacted]' }");
});

test('a setup-token, an expired login and no OAuth login are unusable', async (t) => {
  const home = await folder(t, 'home');
  const read = (password) => readCredential({ HOME: home }, { keychain: async () => ({ password }) });
  assert.deepEqual(await read(login({ refreshToken: undefined, scopes: ['user:inference'] })), { unusable: 'setup-token' });
  assert.ok((await read(login({ refreshToken: undefined, scopes: ['user:inference', 'user:profile'] }))).credential, 'no refresh token alone is no setup-token');
  assert.deepEqual(await read(login({ expiresAt: Date.now() - 1000 })), { unusable: 'expired' });
  assert.deepEqual(await read(JSON.stringify({ other: {} })), { unusable: 'no OAuth login' });
});

test('with no keychain, the login is read from the store folder`s .credentials.json, this user`s regular file alone', async (t) => {
  const home = await folder(t, 'home');
  const env = { HOME: home };
  assert.deepEqual(await readCredential(env, { keychain: null }), { missing: true });
  await mkdir(join(home, '.claude'));
  await writeFile(join(home, '.claude', '.credentials.json'), login(), { mode: 0o600 });
  assert.ok((await readCredential(env, { keychain: null })).credential);
  const elsewhere = join(home, 'elsewhere.json');
  await writeFile(elsewhere, login());
  await rm(join(home, '.claude', '.credentials.json'));
  await symlink(elsewhere, join(home, '.claude', '.credentials.json'));
  assert.match((await readCredential(env, { keychain: null })).problem, /\.credentials\.json cannot be used/u, 'a link is not followed');
});

// One meaning for every variable that puts another login in place of the saved one: a non-empty string.
test('loginOverride names each login variable and where it was found, never its value, and treats an empty one as unset', async (t) => {
  const value = 'fake-override-not-real-0004';
  const cloud = ['BEDROCK', 'VERTEX', 'FOUNDRY', 'MANTLE', 'ANTHROPIC_AWS', 'ANTHROPIC_GOOGLE_CLOUD'].map((name) => `CLAUDE_CODE_USE_${name}`);
  for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', ...cloud]) {
    const dir = await folder(t, 'profile');
    assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir, [name]: value }), { override: `${name} is set in the environment` });
    assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir, [name]: '' }), {}, `${name} empty in the environment`);
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ env: { [name]: value } }));
    assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir }), { override: `${name} is set in settings.json's env` });
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ env: { [name]: '' } }));
    assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir }), {}, `${name} empty in settings.json`);
  }
  const dir = await folder(t, 'profile');
  await writeFile(join(dir, 'settings.json'), JSON.stringify({ apiKeyHelper: '/bin/echo key' }));
  assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir }), { override: 'apiKeyHelper is set in settings.json' });
  await writeFile(join(dir, 'settings.json'), JSON.stringify({ apiKeyHelper: '' }));
  assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir }), {});
});

test('the macOS per-user managed preferences are the OS user\'s, not $USER\'s', (t) => {
  const user = process.env.USER;
  t.after(() => { if (user === undefined) delete process.env.USER; else process.env.USER = user; });
  process.env.USER = 'someone-else';
  assert.equal(managedSources('darwin').plists[1], `/Library/Managed Preferences/${userInfo().username}/com.anthropic.claudecode.plist`);
  assert.deepEqual(managedSources('linux'), { dir: '/etc/claude-code', plists: [] });
});

test('settings.json is followed through a link, and one there that cannot be read says so', async (t) => {
  const dir = await folder(t, 'profile');
  assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir }), {}, 'no settings.json: no override');
  const target = join(await folder(t, 'dotfiles'), 'settings.json');
  await writeFile(target, JSON.stringify({ env: { ANTHROPIC_API_KEY: 'fake-key-not-real-0005' } }));
  await symlink(target, join(dir, 'settings.json'));
  assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir }), { override: 'ANTHROPIC_API_KEY is set in settings.json\'s env' });
  for (const text of ['{ not json', '[]', 'x'.repeat(1024 * 1024 + 1)]) {
    await writeFile(target, text);
    assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir }), { settingsUnreadable: true }, text.slice(0, 12));
  }
  assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir, ANTHROPIC_API_KEY: 'fake-key-not-real-0005' }), { override: 'ANTHROPIC_API_KEY is set in the environment' }, 'the environment decides first');
});

// settings.json is opened once and judged by the open file: a FIFO there cannot hang the refresh, and a file over the cap
// is refused whatever it holds.
test('settings.json that is a FIFO, or over 1 MiB, is unreadable, and the read does not wait', async (t) => {
  const dir = await folder(t, 'profile');
  const settings = join(dir, 'settings.json');
  // process-proof: a FIFO on disk is what a blocking open would wait on for ever; Node has no call that makes one.
  execFileSync('mkfifo', [settings]);
  assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir }), { settingsUnreadable: true }, 'a FIFO');
  await rm(settings);
  await writeFile(settings, `{"env":{}}${' '.repeat(1024 * 1024)}`);
  assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir }), { settingsUnreadable: true }, 'over 1 MiB, though it parses');
  await writeFile(settings, `{"env":{}}${' '.repeat(1024 * 1024 - 10)}`);
  assert.deepEqual(loginOverride({ CLAUDE_CONFIG_DIR: dir }), {}, 'exactly 1 MiB is read');
});
