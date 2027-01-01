// Optional local exchange between terminal clients. No provider responses, tokens, emails or account UUIDs on disk; a
// reading is filed under a one-way key of the account it answers for.
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { lstat, rename, writeFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { ownOnlyFolder, readOwnJson, readOwnSmall, releaseLock, takeLock } from './fs.mjs';

// The host module that reads the account, loaded on first use: the OpenCode cockpit imports this file when the terminal
// starts, and OpenCode hashes every file of that graph before it is usable (plugins/aidrian-opencode-mod/load.mjs), while
// the account is first asked for at the cockpit's first poll. The computed specifier keeps it out of that graph.
const accountHost = () => import(new URL('./hosts/claude-code-account.mjs', import.meta.url).href);

// The Claude account a reader or publisher answers for: { key } or { problem }. Here so the OpenCode mod asks through the
// exchange it reads rather than reaching into the host layer itself.
export async function accountKey(env = process.env, options) {
  return (await accountHost()).accountKey(env, options);
}

// The only shape a key may have in a file name: what accountKey makes, and nothing a caller could steer elsewhere.
const KEY = /^[0-9a-f]{16}$/u;
const keyed = (key) => {
  if (typeof key !== 'string' || !KEY.test(key)) throw new Error('Invalid account key');
  return key;
};
// How old the legacy file may be and still count as written by an older aidrian that is running now.
const LEGACY_RECENT_MS = 600000;

export function windows(values, now) {
  const result = [];
  if (!Array.isArray(values)) return result;
  for (const item of values) {
    const { kind, percent, resetsAt } = item ?? {};
    if (!['five_hour', 'seven_day'].includes(kind) || result.some(w => w.kind === kind)) continue;
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) continue;
    if (!Number.isSafeInteger(resetsAt) || resetsAt <= now || resetsAt > now + 8 * 86400000) continue;
    result.push({ kind, percent, resetsAt });
  }
  return result;
}

// Where a source's reading is kept. Exported so a reader that must tell a file it could not read from a file that is
// not there can look at the file itself: `last` answers nothing for either. A Claude reading is kept per account, under
// its key; the Codex reading is one file.
export function file(source, home = homedir(), key) {
  if (!['openai', 'anthropic'].includes(source)) throw new Error('Unknown limit source');
  const name = source === 'anthropic' ? `anthropic-limits.${keyed(key)}.json` : `${source}-limits.json`;
  return join(home, '.cache', 'aidrian', name);
}

// Where `aidrian limits refresh` keeps the state of one account's refreshes, beside its reading: numbers only.
export const usageFile = (key, home = homedir()) => join(home, '.cache', 'aidrian', `anthropic-usage.${keyed(key)}.json`);

// The fields of that state, each a time in milliseconds: the last direct read sent, the backoff after a 429, a no-plan
// refusal or another refusal, the no-plan refusal alone (which the cockpit names under the row), the wait on the direct
// read after an answer it could not use, the wait on the keychain after it failed, and the quiet after a reply that
// wrote nothing.
export const USAGE_FIELDS = Object.freeze(['lastDirectAt', 'until', 'noPlanUntil', 'directUntil', 'keychainUntil', 'fallbackUntil']);
// The furthest ahead a value may lie; one further is no value the refresh wrote, and reads as none.
const STATE_HORIZON_MS = 86400000;

// One account's state as numbers, each 0 unless it is a finite number no further than a day past `now`, read as the
// reading is read: this user's own regular file of one link, no link followed. `unreadable` says the file is there and
// something in it was not what the refresh writes, so a reader can name it rather than pass it off as no state.
export function usageState(key, now, home = homedir()) {
  const { text, missing } = readOwnSmall(usageFile(key, home));
  let record = null;
  try {
    record = text === undefined ? null : JSON.parse(text);
  } catch {
    record = null;
  }
  const usable = record !== null && typeof record === 'object' && !Array.isArray(record);
  let unreadable = !missing && !usable;
  const state = {};
  for (const field of USAGE_FIELDS) {
    const value = usable ? record[field] : undefined;
    const kept = Number.isFinite(value) && value <= now + STATE_HORIZON_MS;
    if (value !== undefined && !kept) unreadable = true;
    state[field] = kept ? value : 0;
  }
  return { ...state, unreadable };
}

// The one Claude reading an older aidrian wrote for every account alike. Nothing reads it as a reading any more, and
// nothing removes it: an older plugin in another Claude Code profile may still write it.
const legacyFile = (home) => join(home, '.cache', 'aidrian', 'anthropic-limits.json');

// Whether an older aidrian wrote the legacy Claude reading in the last ten minutes, which is a publisher that the keyed
// reader never hears from. Its lstat alone says so: the file is never opened, let alone read.
export async function legacyRecent(now, home = homedir()) {
  try {
    const { mtimeMs } = await lstat(legacyFile(home));
    return now - mtimeMs < LEGACY_RECENT_MS;
  } catch {
    return false;
  }
}

// The windows written, or false when nothing was. The windows are judged at the write as well as at their measurement,
// since a caller takes time to reach this point and one of them can reset on the way, the wait for the lock and the
// temporary file's write included, so they are judged again once the lock is held and last just before the rename: a
// reading with nothing left is not written at all, and the answer is what the file holds, not what was asked for. An
// empty reading on disk does not read as "no limits" but as "no reading", so writing one over a reading that still
// stands leaves a reader with none, rather than an older one it can date.
// Every publisher of one file, the mod's exchange and the refresh's direct read alike, writes under that file's own
// short lock, and compares with what is there only once it holds it: a reading taken no later than the one on disk is
// not written, so a publisher delayed between its decision and its rename cannot put an older reading over a newer one.
// `clock` and `step`, which hears 'locked' once the lock is held and 'written' once the temporary file is, are the test
// seams for a window that resets, or a lock let go, at a chosen moment.
export async function publish(source, values, at, home = homedir(), key, { clock = Date.now, step = () => {} } = {}) {
  const path = file(source, home, key);
  const limits = windows(windows(values, at), clock());
  if (limits.length === 0) return false;
  // The folder is this user's own, no link, and owner-only, so the rename below cannot land a reading anywhere else and
  // no other user can put one in its place.
  if (!ownOnlyFolder(dirname(path))) return false;
  const lock = `${path}.lock`;
  const held = await publishLock(lock, clock);
  if (!held.token) return false;
  try {
    step('locked');
    const locked = clock();
    const standing = windows(limits, locked);
    if (standing.length === 0) return false;
    const [current] = await last(source, locked, home, key);
    if (current && current.at >= at) return false;
    const tmp = `${path}.${randomUUID()}`;
    let written;
    // Accepted gap: a publisher paused past PUBLISH_STALE_MS while holding the lock has it taken over, and its late
    // rename can still put its reading over a newer one another publisher wrote meanwhile. No fencing is added for it.
    await writeFile(tmp, JSON.stringify({ at, limits: standing }), { mode: 0o600, flag: 'wx' });
    try {
      step('written');
      // The last moment: with no window left standing the temporary file is dropped and the reading on disk stays. A
      // window that reset among others that stand is renamed in with them, and every reader drops it.
      written = windows(standing, clock());
      if (written.length === 0) return false;
      // Accepted gap: a window can still reset while the rename is pending; readers drop it and the next reading replaces it.
      await rename(tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
    return written;
  } finally {
    releaseLock(lock, held.token);
  }
}

// A write takes milliseconds, so a publish lock older than this is a publisher that died holding it, and one held
// longer than the wait is given up on, which writes nothing.
const PUBLISH_STALE_MS = 10000;
const PUBLISH_WAIT_MS = 2000;
async function publishLock(lock, clock) {
  const started = clock();
  for (;;) {
    const held = takeLock(lock, clock(), { staleMs: PUBLISH_STALE_MS });
    if (held.token || held.status !== 'busy' || clock() - started >= PUBLISH_WAIT_MS) return held;
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}

// The reading on disk whatever its age, carrying the `at` it was taken at, for a reader that shows an
// old reading and says how old rather than showing nothing. An expired window is still dropped: a
// percentage for a window that has already reset describes nothing. Only this user's own regular file of one link is
// read, without following a link: `aidrian limits` reads it by the same rule (fs.mjs readOwnSmall).
export async function last(source, now, home = homedir(), key) {
  const record = readOwnJson(file(source, home, key));
  const { at, limits } = record ?? {};
  if (!Number.isSafeInteger(at) || at > now) return [];
  return windows(limits, now).map(limit => ({ ...limit, at }));
}

// Only a reading fresh enough to act on, which is what this exchange republishes and compares.
export async function recent(source, now, home = homedir(), key) {
  const limits = await last(source, now, home, key);
  return limits.length && now - limits[0].at < 600000 ? limits : [];
}

// The Claude profile a publication names, as the mod sends it: `configDir` absent names none, so nothing is filed for
// Claude; null names the default profile; a string names that profile's folder, only when it is an absolute path of at
// most 4096 characters with no NUL in it. { folder } for the profile, null for the default one, or null for nothing to file.
export function publisherProfile(input) {
  if (!Object.hasOwn(input, 'configDir')) return null;
  const { configDir } = input;
  if (configDir === null) return { folder: null };
  const usable = typeof configDir === 'string' && configDir.length <= 4096 && !configDir.includes('\0') && isAbsolute(configDir);
  return usable ? { folder: configDir } : null;
}

// One exchange with the mod: what it measured is filed under the key of the account of the profile it names, and a
// profile whose account cannot be read files nothing; the answer is the Codex reading, whatever was filed.
export async function exchange(input, now = Date.now(), home = homedir()) {
  const profile = input !== null && typeof input === 'object' ? publisherProfile(input) : null;
  const host = profile ? await accountHost() : null;
  // Accepted gap: the key is the account signed in now, so an account switch while the measurement was queued or the
  // mod's request was in flight files that measurement under the new account.
  const { key } = profile ? host.accountKey(host.profileEnv(profile.folder), { home }) : {};
  // `publish` judges the windows at the write itself, so one that reset while this ran writes nothing, and keeps a
  // newer reading on disk, compared under its lock.
  if (key && Number.isSafeInteger(input.at) && input.at <= now && now - input.at < 600000) await publish('anthropic', input.limits, input.at, home, key);
  return recent('openai', now, home);
}

// The sandboxed mod invokes this file via its checked Node runner on a terminal refresh.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await exchange(JSON.parse(process.argv[2]))));
}
