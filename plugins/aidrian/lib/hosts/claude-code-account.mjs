// Which Claude account a profile of Claude Code is signed in to, as a one-way key: the limits exchange files every
// Claude reading under it (subscription-cache.mjs), so a reader shows only the reading of its own account and never
// another's. The account is the `oauthAccount` of the profile's `.claude.json`, the record trustFile names; neither of
// its ids, nor the email beside them, is ever written or printed, only the key, which is a digest of the two.
//
// `.claude.json` may be a link, as a dotfile manager makes it: the link is resolved, and its target read without
// following another, and only when it is a regular file of this user's, of one link, and at most 8 MiB.
//
// The same profile's saved login is read here too, for the usage read of `aidrian limits refresh` alone
// (claude-code-usage.mjs): from the profile's keychain item, or its `.credentials.json` where no keychain is, and only
// from the store of the profile the key is read from. Four fields of it are kept and the token is never shown, in a
// dump, an inspection, an error or a file; it is never refreshed. loginOverride names the variables that put another
// login in its place.

import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { inspect } from 'node:util';

import { foreignFile, NO_FOLLOW, processUid, readOwnSmall } from '../fs.mjs';
import { configDir } from './claude-code-config.mjs';
import { trustFile } from './claude-code-trust.mjs';

const CAP = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
// The domain of the digest, so the key answers for this use and no other.
const DOMAIN = 'aidrian-limits-account-v1\0';

const unread = (why) => ({ problem: `The signed-in Claude account cannot be read: ${why}` });

// The last answer of this process, with the stat of the file it came from: a cockpit polls every two minutes, and
// parses its half-megabyte `.claude.json` again only once the file changed.
let cached = null;

// Every field is a BigInt of a `{ bigint: true }` stat: a Number holds no 64-bit inode whole, and two files of one device
// could round to one, and the nanosecond time tells apart two writes in one millisecond.
const sameFile = (a, b) => a.path === b.path && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;

// The key of a parsed `.claude.json`, or the problem with it.
function keyOf(record) {
  const account = record?.oauthAccount;
  if (account === null || typeof account !== 'object') return unread('.claude.json names no signed-in account');
  const { accountUuid, organizationUuid } = account;
  if (!UUID.test(accountUuid ?? '') || !UUID.test(organizationUuid ?? '')) return unread('.claude.json names no account and organization id');
  const digest = createHash('sha256').update(`${DOMAIN}${accountUuid.toLowerCase()}\0${organizationUuid.toLowerCase()}`).digest('hex');
  return { key: digest.slice(0, 16) };
}

// { key } for the account of the profile `env` names, or { problem } naming the read that failed. `home` stands in
// for the home folder as trustFile takes it; `parse` is the JSON parser, a seam for the test that counts its calls.
export function accountKey(env = process.env, { home, parse = JSON.parse } = {}) {
  let path;
  try {
    path = realpathSync(trustFile(env, home));
  } catch (error) {
    return unread(error.code === 'ENOENT' ? '.claude.json is missing' : '.claude.json cannot be resolved');
  }
  let fd;
  try {
    fd = openSync(path, NO_FOLLOW);
  } catch {
    return unread('.claude.json target cannot be opened');
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) return unread('.claude.json target is not a regular file');
    if (foreignFile({ uid: Number(stat.uid) }, processUid())) return unread('.claude.json target is another user\'s');
    if (stat.nlink !== 1n) return unread('.claude.json target has more than one link');
    if (stat.size > BigInt(CAP)) return unread('.claude.json target is over 8 MiB');
    const seen = { path, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs };
    if (cached && sameFile(cached.seen, seen)) return cached.answer;
    const bytes = Buffer.alloc(Number(stat.size));
    let read = 0;
    for (let n = 1; n > 0 && read < bytes.length; read += n) n = readSync(fd, bytes, read, bytes.length - read, read);
    let answer;
    try {
      answer = keyOf(parse(bytes.subarray(0, read).toString('utf8')));
    } catch {
      answer = unread('.claude.json is not JSON');
    }
    cached = { seen, answer };
    return answer;
  } catch {
    return unread('.claude.json target cannot be read');
  } finally {
    closeSync(fd);
  }
}

// The profile a publisher names by its config folder: null for the default profile, else the folder, which the caller
// has checked is an absolute path. As an environment accountKey reads, so the rule of which file that is stays one.
export const profileEnv = (folder) => (folder === null ? {} : { CLAUDE_CONFIG_DIR: folder });

// The variables that put another login in place of the saved one: a run under one bills that key and answers no
// subscription window, and the saved login's token answers for an account the run would not use. One meaning for all
// of them, in the environment and in settings.json alike: a non-empty string.
const OVERRIDES = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
const SETTINGS_CAP = 1024 * 1024;
const given = (value) => typeof value === 'string' && value !== '';

// The profile's settings.json, followed through a link as a dotfile manager makes it, a regular file of at most 1 MiB:
// { settings }, { settings: null } when there is none, or { unreadable: true } for one there that cannot be used. It is
// opened once, without waiting, so a FIFO cannot hang the refresh, and what is judged is what is read: the open file's
// own stat, and at most one byte past the cap of it.
export const readSettings = (env) => readSettingsFile(join(configDir(env), 'settings.json'));

function readSettingsFile(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    return error?.code === 'ENOENT' ? { settings: null } : { unreadable: true };
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.size > BigInt(SETTINGS_CAP)) return { unreadable: true };
    const bytes = Buffer.alloc(SETTINGS_CAP + 1);
    let read = 0;
    for (let n = 1; n > 0 && read < bytes.length; read += n) n = readSync(fd, bytes, read, bytes.length - read, read);
    if (read > SETTINGS_CAP) return { unreadable: true };
    const settings = JSON.parse(bytes.subarray(0, read).toString('utf8'));
    return settings !== null && typeof settings === 'object' && !Array.isArray(settings) ? { settings } : { unreadable: true };
  } catch {
    return { unreadable: true };
  } finally {
    closeSync(fd);
  }
}

// Whether a login other than the saved one would answer for this environment: { override } naming the variable and
// where it was found, never its value; { settingsUnreadable: true } when settings.json is there and cannot be read,
// which blocks a run of Claude Code, since that run loads it, and the direct read, whose proxy it may set; or {}.
// `read` is readSettings' answer, taken once by a caller that also needs claudeEnv.
export function loginOverride(env = process.env, read = readSettings(env)) {
  const named = OVERRIDES.find((name) => given(env[name]));
  if (named) return { override: `${named} is set in the environment` };
  const { settings, unreadable } = read;
  if (unreadable) return { settingsUnreadable: true };
  const inSettings = settingsLogin(settings, 'settings.json');
  return inSettings ? { override: inSettings } : {};
}

// The login a settings document puts in place of the saved one, named with `where` it was found, or undefined.
function settingsLogin(settings, where) {
  if (given(settings?.apiKeyHelper)) return `apiKeyHelper is set in ${where}`;
  const named = OVERRIDES.find((name) => given(settings?.env?.[name]));
  return named ? `${named} is set in ${where}'s env` : undefined;
}

// Where Claude Code's managed settings are kept on this machine (code.claude.com/docs/en/managed-settings, where each
// mechanism stores the policy): the system folder of `managed-settings.json` and `managed-settings.d/`, and on macOS
// the device's and the user's managed preferences of the `com.anthropic.claudecode` domain.
const MANAGED_DIRS = Object.freeze({ darwin: '/Library/Application Support/ClaudeCode', linux: '/etc/claude-code', win32: 'C:\\Program Files\\ClaudeCode' });
const PLIST = 'com.anthropic.claudecode.plist';
export const managedSources = (platform = process.platform, user = process.env.USER || userInfo().username) => ({
  dir: MANAGED_DIRS[platform],
  plists: platform === 'darwin' ? [`/Library/Managed Preferences/${PLIST}`, `/Library/Managed Preferences/${user}/${PLIST}`] : [],
});

// Whether Claude Code's managed settings are in use: { managed: false } when none of their sources is there, else
// { managed: true }, with `override` naming a login `managed-settings.json` or a drop-in of `managed-settings.d/` sets,
// or `unreadable` when one of them, or the folder, is there and cannot be used. Each file is read as settings.json is,
// and hidden and non-JSON drop-ins are skipped, as Claude Code skips them. A plist is only looked for, never read.
export function managedLogin({ dir, plists } = managedSources()) {
  const there = (file) => {
    try {
      lstatSync(file);
      return true;
    } catch (error) {
      return !['ENOENT', 'ENOTDIR'].includes(error?.code);
    }
  };
  let managed = plists.some(there);
  if (!dir) return { managed };
  const files = [join(dir, 'managed-settings.json')];
  const drops = join(dir, 'managed-settings.d');
  try {
    files.push(...readdirSync(drops).filter((name) => !name.startsWith('.') && name.endsWith('.json')).sort().map((name) => join(drops, name)));
    managed = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') return { managed: true, unreadable: true };
  }
  for (const file of files) {
    const { settings, unreadable } = readSettingsFile(file);
    if (unreadable) return { managed: true, unreadable: true };
    if (settings === null) continue;
    managed = true;
    const override = settingsLogin(settings, file.slice(dir.length + 1));
    if (override) return { managed, override };
  }
  return { managed };
}

// The environment Claude Code runs with: the process's, with each string of settings.json's `env` written over it, as
// Claude Code writes that block into its own environment over the shell's (code.claude.com/docs/en/env-vars#precedence,
// and settings-reference#how-env-values-interact-with-your-shell). An empty string there cancels a shell export.
export function claudeEnv(env, settings) {
  const block = settings?.env;
  if (block === null || typeof block !== 'object' || Array.isArray(block)) return env;
  return { ...env, ...Object.fromEntries(Object.entries(block).filter(([, value]) => typeof value === 'string')) };
}

export const DEFAULT_SERVICE = 'Claude Code-credentials';
// Claude Code's keychain item for a profile other than the default: the default name and the first eight hex digits
// of a digest of the folder as it was given, the string the variable holds.
export const hashedService = (folder) => `${DEFAULT_SERVICE}-${createHash('sha256').update(folder.normalize('NFC')).digest('hex').slice(0, 8)}`;

const real = (file) => {
  try {
    return realpathSync(file);
  } catch {
    return resolve(file);
  }
};
const homeOf = (env, home) => home || env.HOME || homedir();

// Where the login of the profile `env` names is kept, taken from the same profile as the account key, or { problem }.
// `services` are the keychain items to try in order, and `folder` holds `.credentials.json` where no keychain is.
// CLAUDE_SECURESTORAGE_CONFIG_DIR, when defined, names the store, and it must be the config folder's own: a login
// read from another profile's store would be sent for this profile's account. The default item is tried after a
// profile's hashed one only when the account key is read from the default profile's `.claude.json` itself.
export function credentialStore(env = process.env, { home } = {}) {
  // A relative folder names a different profile in every folder it is read from, and a reply runs in a folder of its own.
  const relative = ['CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR'].find((name) => env[name] && !isAbsolute(env[name]));
  if (relative) return { problem: `${relative} is not an absolute path` };
  const base = homeOf(env, home);
  const secure = env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
  if (secure !== undefined) {
    const folder = secure || join(base, '.claude');
    if (real(folder) !== real(configDir({ ...env, HOME: base }))) return { problem: 'credential store differs from account file' };
    return { services: [secure ? hashedService(secure) : DEFAULT_SERVICE], folder };
  }
  if (env.CLAUDE_CONFIG_DIR) {
    const fallback = real(trustFile(env, base)) === real(join(base, '.claude.json')) ? [DEFAULT_SERVICE] : [];
    return { services: [hashedService(env.CLAUDE_CONFIG_DIR), ...fallback], folder: env.CLAUDE_CONFIG_DIR };
  }
  return { services: [DEFAULT_SERVICE], folder: join(base, '.claude') };
}

const TOKEN = /^[\x21-\x7e]{1,4096}$/u;
const SETUP_SCOPES = ['user:inference'];
const CREDENTIALS_CAP = 64 * 1024;
const REDACTED = () => ({ token: '[redacted]' });

// The login as this keeps it: the four fields the read needs, the token inside a closure that only `bearer` reads, and
// a JSON dump or an inspection that shows it as redacted. No refresh token is kept, only whether there was one.
function credentialOf({ accessToken, expiresAt, scopes, refreshToken }) {
  const credential = { expiresAt, scopes: Array.isArray(scopes) ? [...scopes] : [], hasRefreshToken: Boolean(refreshToken) };
  Object.defineProperties(credential, {
    bearer: { value: () => `Bearer ${accessToken}` },
    toJSON: { value: REDACTED },
    [inspect.custom]: { value: REDACTED },
  });
  return credential;
}

// What the stored text of a login comes to: { credential }, { unusable } for a login this read cannot use, or the fixed
// { problem: 'credential unreadable' }, which says nothing of what the text held.
function parseLogin(text, now) {
  let oauth;
  try {
    oauth = JSON.parse(text)?.claudeAiOauth;
  } catch {
    return { problem: 'credential unreadable' };
  }
  if (oauth === null || typeof oauth !== 'object' || oauth.accessToken === undefined) return { unusable: 'no OAuth login' };
  if (typeof oauth.accessToken !== 'string' || !TOKEN.test(oauth.accessToken)) return { problem: 'credential unreadable' };
  const scopes = Array.isArray(oauth.scopes) ? oauth.scopes : [];
  if (!oauth.refreshToken && scopes.length === SETUP_SCOPES.length && scopes.every((scope, i) => scope === SETUP_SCOPES[i])) return { unusable: 'setup-token' };
  if (Number.isFinite(oauth.expiresAt) && oauth.expiresAt <= now) return { unusable: 'expired' };
  return { credential: credentialOf(oauth) };
}

// `.credentials.json` in the store's folder, where no keychain is: this user's own regular file, not a link, at most
// 64 KiB. { text }, { missing: true }, or { problem }.
function credentialsFile(folder) {
  const { text, missing, refused } = readOwnSmall(join(folder, '.credentials.json'), { cap: CREDENTIALS_CAP });
  if (missing) return { missing: true };
  return text === undefined ? { problem: `.credentials.json cannot be used: ${refused}` } : { text };
}

// The saved login of the profile `env` names, for the usage read alone, and never refreshed: { credential };
// { unusable: 'expired' | 'setup-token' | 'no OAuth login' }; { missing: true } when the store holds none; { problem },
// with `keychain: true` when the keychain itself failed, which the caller waits a day on; or { refused } when the store
// is not the account file's own. `keychain` reads one item, ({ service, account }) => { password } | { missing } |
// { problem }, as project-token.mjs keychainPassword does, or is null where no keychain is, so `.credentials.json` is
// read instead. The caller hands it in: this module imports nothing beyond lib/hosts/ but leaf modules.
export async function readCredential(env = process.env, { home, now = Date.now(), keychain = null } = {}) {
  const store = credentialStore(env, { home });
  if (store.problem) return { refused: store.problem };
  if (keychain === null) {
    const stored = credentialsFile(store.folder);
    return stored.text === undefined ? stored : parseLogin(stored.text, now);
  }
  const account = env.USER || userInfo().username;
  for (const service of store.services) {
    let read;
    try {
      read = await keychain({ service, account });
    } catch {
      read = { problem: 'keychain read failed (exit unknown)' };
    }
    if (read?.missing) continue;
    if (typeof read?.password !== 'string') return { problem: read?.problem ?? 'keychain read failed (exit unknown)', keychain: true };
    return parseLogin(read.password, now);
  }
  return { missing: true };
}
