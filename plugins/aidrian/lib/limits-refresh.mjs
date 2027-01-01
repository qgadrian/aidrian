// `aidrian limits`: the shared Claude subscription reading, and a refresh for a host whose sessions cannot take one.
//
// Only a Claude Code session running the aidrian mod publishes a reading: its `session.measure` hook holds what the
// account answered, and the mod's exchange writes it. A host that starts Claude Code with its hooks off, or without the
// user settings that enable the mod, publishes nothing however much of that account it spends. OpenCode's claude-agent
// provider does both ([its limits](../../../docs/providers/opencode.md#the-shared-claude-reading)), so a cockpit
// mirroring the exchange shows whatever reading another session last left, dated, while the account is spent elsewhere.
// Every reading, and this command's own state, is the signed-in account's, filed under a one-way key of it
// (subscription-cache.mjs), so this reads and refreshes only the account the caller's environment is signed in to.
//
// This takes a reading from outside such a session. First it reads the account's usage directly, with Claude Code's own
// saved login (hosts/claude-code-usage.mjs), which is free and asked at most once per stale line by every caller
// together. Only when that cannot answer does it take the fallback: a short `claude -p` run whose reply carries the
// account's windows, which the mod publishes as it does for any session. That run costs tokens, so one that is not
// needed is not made: with a reading younger than `--max-age` nothing is read, run or spent. That is what makes a short
// schedule affordable, and why the schedule belongs outside this command rather than in it. The saved login never
// leaves this process except in the one request's header, and is never refreshed.
//
// The run happens in one fixed folder, `<temporary folder>/aidrian-limits-run-<uid>`, with `--no-session-persistence`:
// Claude Code keeps a `projects/` entry for every folder it runs in, so a new temporary folder for each run left one
// more entry each time, where a fixed one leaves at most one. The machine-wide lock below is what makes one folder safe to share.
// It stays in the temporary folder rather than under the home folder: the mod inside the run fences the node it
// publishes with against the session's folder and the repository root above it, so under a home folder that is a git
// repository, as a dotfiles checkout makes it, every node installed under it would be fenced out, and each run would
// spend a reply and publish nothing.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, lstatSync, openSync, rmSync, writeSync } from 'node:fs';
import { access, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';

import { ownOnlyFolder, pidRuns, readOwnSmall, readSmallJson } from './fs.mjs';
import { loginOverride, readCredential } from './hosts/claude-code-account.mjs';
import { usageRequest } from './hosts/claude-code-usage.mjs';
import { accountKey, file, publish, usageFile, usageState, windows } from './subscription-cache.mjs';
import { usageLines } from './usage.mjs';

const DEFAULT_MAX_AGE = '10m';
const DEFAULT_MODEL = 'haiku';
const PROMPT = 'Reply with: ok';
const TIMEOUT_MS = 120000;
// A lock older than this is past any run its holder could still be making, the run's own timeout included.
const LOCK_STALE_MS = 180000;
// How long every caller on the machine stays quiet after a reply that wrote nothing. It holds the reply alone, never the
// direct read, and it is the only such wait: the OpenCode cockpit keeps none of its own and asks again on its next due poll.
const FALLBACK_QUIET_MS = 1800000;
// The direct read's budget: no account is asked more often than the stale line, by any caller, so at most six times
// an hour from every source together, beside whatever else on the machine reads the same endpoint.
const DIRECT_FLOOR_MS = 600000;
// How long the direct read is left alone after an answer it could not use, or another refusal.
const DIRECT_WAIT_MS = 1800000;
// How long the keychain is left alone after it failed for any reason but no item: a prompt nobody answered is a
// timeout, and asking again every ten minutes would raise it again every ten minutes.
const KEYCHAIN_WAIT_MS = 86400000;
// After a 429: the Retry-After in seconds, or this when it gives none or zero, plus a margin, at most the cap.
const RETRY_DEFAULT_S = 300;
const RETRY_MARGIN_S = 900;
const RETRY_CAP_S = 4500;
// After a refusal that names the organization's plan: a plan changes rarely, and a day is what a renewal waits.
const NO_PLAN_WAIT_MS = 86400000;
// Why a saved login the direct read cannot use sends the refresh to the reply.
const UNUSABLE = {
  expired: 'the saved login has expired, and this never refreshes it',
  'setup-token': 'the saved login is a setup-token, which the usage endpoint does not answer',
  'no OAuth login': 'no OAuth login is saved',
};
const UNITS = { '': 1000, s: 1000, m: 60000, h: 3600000, d: 86400000 };
// A window the exchange would have kept when the reading was taken: its own validation, asked at the measurement time,
// which is the instant the publisher judged it against. So a record holding something it would have refused then cannot
// be read, while one whose windows have reset since is simply no reading any more, and neither question drifts from the
// exchange's own rules.
const isWindow = (item, at) => item !== null && typeof item === 'object' && !Array.isArray(item) && windows([item], at).length === 1;

export function parseAge(text, flag = '--max-age') {
  const match = /^(\d+)([smhd]?)$/u.exec(String(text).trim());
  if (!match) throw new Error(`invalid ${flag}: ${text} (use seconds, or 30m, 2h, 1d)`);
  return Number(match[1]) * UNITS[match[2]];
}

// The argv of the run this makes. `--setting-sources user` is the whole point: without the user settings the mod is not
// enabled, and the run publishes nothing, which is the state this command exists to repair. `--max-turns 1` is what keeps
// it short: print mode runs as many turns as it is asked for, and a `Stop` hook of this machine's own can ask for
// another, so without the cap a reading could cost any number of replies. The model is the cheapest one that answers,
// since the windows it reports are the account's and not the model's. A fixed argv, run by absolute path and never
// through a shell; the reply is neither read nor printed. `--no-session-persistence` keeps the run's session off disk.
export function refreshArgs({ model = DEFAULT_MODEL, prompt = PROMPT } = {}) {
  return ['-p', '--max-turns', '1', '--setting-sources', 'user', '--no-session-persistence', '--model', model, prompt];
}

// What to do with the reading on disk. One younger than the age asked for is left alone: another run would cost tokens
// to say the same thing. No reading at all, or an older one, is refreshed.
export function decide({ reading, now, maxAgeMs }) {
  if (reading === null || reading === undefined) return { action: 'refresh', ageMs: null };
  const ageMs = now - reading.at;
  return { action: ageMs < maxAgeMs ? 'skip' : 'refresh', ageMs };
}

// What the exchange holds afterwards, which is all this can establish: the file is shared, so a session of this account
// can write it, or remove it, while a run is in flight. `refreshed` says a newer reading is there, not who took it, and
// anything else says only that no newer usable reading was found. Why is not a question the file answers.
export function outcome({ before, after }) {
  if (after === null || after === undefined) return 'unwritten';
  if (before !== null && before !== undefined && !(after.at > before.at)) return 'unwritten';
  return 'refreshed';
}

// The folder a project's own files are under, so an executable inside it is not run: the first ancestor with a `.git`,
// or the folder itself when none has one and it is not the home folder.
async function projectOf(directory) {
  for (let dir = directory; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    try {
      await stat(path.join(dir, '.git'));
      return dir;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return directory === await realpath(homedir()) ? null : directory;
}

const within = (directory, target) => {
  if (!directory) return false;
  const rel = path.relative(directory, target);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

// The `claude` a bare `claude` would run, once the ones this must not run are left out: an entry that is not an absolute
// path, one inside the checkout this is called from, or a file anyone else can write. A checkout can put its own
// `claude` on PATH, and this hands the caller's credentials to whatever it runs, so the checks are the same ones the
// cockpit's Codex lookup makes. The folder the run happens in is not one of them: the fixed run folder holds nothing of
// its own, so it cannot vouch for an executable found on PATH.
export async function findChecked(name, pathValue = process.env.PATH ?? '', directory = process.cwd()) {
  const project = await projectOf(await realpath(directory).catch(() => directory));
  for (const dir of pathValue.split(path.delimiter).filter((entry) => entry && path.isAbsolute(entry))) {
    const binary = path.join(dir, name);
    try {
      const target = await realpath(binary);
      if (within(project, await realpath(dir)) || within(project, target)) continue;
      const info = await stat(target);
      if (!info.isFile() || (info.mode & 0o022) !== 0 || ![0, process.getuid?.()].includes(info.uid)) continue;
      await access(target, constants.X_OK);
      return target;
    } catch {
      // Keep going through PATH in the shell's own search order.
    }
  }
  return null;
}

export const findClaude = (pathValue, directory) => findChecked('claude', pathValue, directory);

// The PATH the run is given: the caller's, with every folder inside the checkout this is called from taken out, since
// the mod inside the run looks up node against that PATH and judges the lookup against the run's own folder, the fixed
// run folder, which holds nothing and so vouches for nothing. The fence is by folder, not by resolved executable: a PATH of checked executables alone
// cannot authenticate at all, because Claude Code reads its credentials through tools of the system's own — on macOS
// `/usr/bin/security` for the keychain — and a run without them answers `Not logged in` and measures nothing. A folder
// outside the checkout holding a link into it is therefore still passed, which the pull request states as a residual.
export async function safePath(pathValue = process.env.PATH ?? '', directory = process.cwd()) {
  const project = await projectOf(await realpath(directory).catch(() => directory));
  const kept = [];
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    if (!path.isAbsolute(dir)) continue;
    const real = await realpath(dir).catch(() => null);
    if (real === null || within(project, real)) continue;
    kept.push(dir);
  }
  return kept.join(path.delimiter);
}

// One read of the file, and everything said about it comes from that read: a reading, nothing there, or a file that is
// there and cannot be used. The last is not the same as nothing there, and a schedule that cannot tell them apart keeps
// buying runs that can never land. The windows are judged by the exchange's own validation, so a window that has reset
// since the reading was taken is gone and an expired reading reads as none, while a record that is not a reading at all,
// or holds something that is not a window, is unreadable. The clock comes back with it, read after the file rather than
// before: a reading published while this read was in flight is not one from the future. The reading is the signed-in
// account's own, under its key, and read by the rule the cockpit reads it by (fs.mjs readOwnSmall): this user's own
// regular file of one link, without following a link, so a file the cockpit shows as none is never fresh here.
export async function readingOf(home, key, clock = Date.now) {
  const { text, missing, refused } = readOwnSmall(file('anthropic', home, key));
  const now = clock();
  if (missing) return { reading: null, readable: true, now };
  if (text === undefined) return { reading: null, readable: false, reason: `the reading cannot be read: ${refused}`, now };
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    return { reading: null, readable: false, reason: 'the reading cannot be read: invalid JSON', now };
  }
  if (record === null || typeof record !== 'object' || !Number.isSafeInteger(record.at) || !Array.isArray(record.limits)) {
    return { reading: null, readable: false, reason: 'the reading cannot be read: not a reading', now };
  }
  if (!record.limits.every((item) => isWindow(item, record.at))) return { reading: null, readable: false, reason: 'the reading cannot be read: not a window', now };
  if (record.at > now) return { reading: null, readable: false, reason: 'the reading cannot be read: taken in the future', now };
  const live = windows(record.limits, now);
  return { reading: live.length ? { at: record.at, windows: live } : null, readable: true, now };
}

// A reading is shown with the windows that still stand at the moment of showing: one that reset while a run was in
// flight is no longer a percentage of anything, and the fallback to the reading from before a failed run would otherwise
// print it as though it were.
const shown = (found, now) => (found
  ? {
    at: found.at,
    age_sec: Math.max(0, Math.round((now - found.at) / 1000)),
    windows: windows(found.windows, now).map(({ kind, percent }) => ({ kind, percent })),
  }
  : { at: null, age_sec: null, windows: [] });

// The answers that exit 0: a reading, or a state in which asking again later is all there is to do.
const OK = new Set(['refreshed', 'fresh', 'read', 'none', 'busy', 'backoff', 'floor', 'quiet']);

const print = (value) => {
  console.log(JSON.stringify(value));
  return OK.has(value.status) ? 0 : 1;
};

// The folder this command keeps its lock, its state and its run folder in, beside the reading it refreshes.
const cacheDir = (home) => path.join(home, '.cache', 'aidrian');

// Whether the lock at `lock` holds nothing any more. A holder of this host whose process is gone holds nothing, and no
// lock holds past LOCK_STALE_MS, on any host: a home shared between machines can carry another's. The lock is read
// without following a link (readSmallJson), and its own `at` counts only when it is a number no later than now; a lock
// dated in the future, with no usable date, or that cannot be read at all is judged by its own lstat mtime instead, so
// none of them holds for ever. A lock gone since the create that found it is nothing to take over, and taking it again
// is what the caller does next.
function lockStale(lock, now) {
  let info;
  try {
    info = lstatSync(lock);
  } catch (error) {
    return error.code === 'ENOENT';
  }
  const holder = readSmallJson(lock);
  if (holder?.host === hostname() && Number.isSafeInteger(holder.pid) && holder.pid > 0 && !pidRuns(holder.pid)) return true;
  const at = Number.isFinite(holder?.at) && holder.at <= now ? holder.at : info.mtimeMs;
  return now - at >= LOCK_STALE_MS;
}

// The lock, made directly rather than through openOwnFile, which answers null for every failure alike: only EEXIST is
// another holder. { token } once it is this process's, or { status, reason } for the answer when it is not. A stale
// lock is removed and the create tried once more; two callers taking over the same stale lock at once can both get
// one, which is the residual this accepts rather than a second mechanism.
function takeLock(lock, now) {
  const token = randomUUID();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let fd;
    try {
      fd = openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') return { status: 'unavailable', reason: `the lock cannot be made: ${error.code ?? error.message}` };
      if (attempt === 0 && lockStale(lock, now)) {
        try {
          rmSync(lock, { force: true });
        } catch (removal) {
          return { status: 'unavailable', reason: `a stale lock cannot be removed: ${removal.code ?? removal.message}` };
        }
        continue;
      }
      return { status: 'busy', reason: 'another refresh on this machine holds the lock' };
    }
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), token, at: now }));
    } catch (error) {
      closeSync(fd);
      rmSync(lock, { force: true });
      return { status: 'unavailable', reason: `the lock cannot be written: ${error.code ?? error.message}` };
    }
    closeSync(fd);
    return { token };
  }
  return { status: 'busy', reason: 'another refresh on this machine holds the lock' };
}

// Removes the lock only while it is still this process's own: one taken over meanwhile is its new holder's.
function releaseLock(lock, token) {
  try {
    if (readSmallJson(lock)?.token === token) rmSync(lock, { force: true });
  } catch {
    // Left for the next caller to judge stale.
  }
}

// The state the refresh keeps for one account beside its reading, anthropic-usage.<key>.json (subscription-cache.mjs
// usageState): numbers only, so a backoff, a floor or a quiet holds for every caller on the machine signed in to that
// account, and for no other account. `patch` is merged over what is there and the whole is written under the lock and
// renamed into place, as the reading is, so no reader sees half of it. What could not be written is said in the answer:
// a wait that was never recorded is one the next caller will not keep.
async function recordState(home, key, now, patch) {
  const { unreadable, ...state } = usageState(key, now, home);
  const target = usageFile(key, home);
  const staged = `${target}.${randomUUID()}`;
  try {
    await writeFile(staged, JSON.stringify({ ...state, ...patch }), { mode: 0o600, flag: 'wx' });
    await rename(staged, target);
    return {};
  } catch (error) {
    return { unsaved: `the state after it could not be recorded: ${error.code ?? error.message}` };
  } finally {
    await rm(staged, { force: true });
  }
}

const quietAfter = (home, key, now) => recordState(home, key, now, { fallbackUntil: now + FALLBACK_QUIET_MS });

// The one fixed folder every run happens in, per user, since on some systems the temporary folder is shared by all.
// A link there, or another user's folder, would lead the run, and the projects entry Claude Code keeps for it,
// somewhere else, so ownOnlyFolder refuses both.
export const runFolderPath = () => path.join(tmpdir(), `aidrian-limits-run-${process.getuid?.() ?? userInfo().username}`);

// A reason, with what kept the state after it from being recorded when something did.
const withQuiet = (reason, { unsaved }) => (unsaved ? `${reason}; ${unsaved}` : reason);

async function run(args, { exec = promisify(execFile), clock = Date.now, send, keychain, publishReading = publish } = {}) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({ args, options: { 'max-age': { type: 'string' }, model: { type: 'string' } }, allowPositionals: true }));
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  const action = positionals[0] ?? 'show';
  if (positionals.length > 1 || !['show', 'refresh'].includes(action)) {
    console.error(usageLines('limits', commands.limits.usage, 'usage: ').join('\n'));
    return 1;
  }
  let maxAgeMs;
  try {
    maxAgeMs = parseAge(values['max-age'] ?? DEFAULT_MAX_AGE);
  } catch (error) {
    console.error(error.message);
    return 1;
  }

  const home = homedir();
  if (action === 'show') {
    const account = await accountKey();
    if (!account.key) return print({ status: 'unavailable', spent: false, reason: account.problem, ...shown(null, clock()) });
    const { reading, readable, reason, now } = await readingOf(home, account.key, clock);
    // A state file that holds what the refresh never writes reads as no state, which is said rather than hidden.
    const state = usageState(account.key, now, home).unreadable ? { state: 'state unreadable' } : {};
    if (!readable) return print({ status: 'unreadable', spent: false, reason, ...state, ...shown(null, now) });
    return print({ status: reading ? 'read' : 'none', spent: false, ...state, ...shown(reading, now) });
  }

  // One refresh per machine at a time: every caller, every cockpit and schedule of every host, decides under one lock
  // in the cache folder, and one that finds it held answers `busy` and spends nothing. The lock is taken before the
  // reading is read, so a reading the holder published is what the next caller decides on. Every wait the refresh
  // buys is recorded in the signed-in account's state file, and holds every caller of that account until it ends.
  const cache = cacheDir(home);
  if (!ownOnlyFolder(cache)) return print({ status: 'unavailable', spent: false, reason: 'the cache folder is not this user\'s plain folder', ...shown(null, clock()) });
  const lock = path.join(cache, 'anthropic-refresh.lock');
  const held = takeLock(lock, clock());
  if (!held.token) return print({ status: held.status, spent: false, reason: held.reason, ...shown(null, clock()) });
  try {
    return await refreshHeld({ home, values, maxAgeMs, exec, clock, send, keychain, publishReading });
  } finally {
    releaseLock(lock, held.token);
  }
}

const until = (at) => new Date(at).toISOString();

// The refresh itself, run only while this process holds the lock, for the account the caller is signed in to: its
// reading and its state are that account's own, and one that cannot be read has neither, so nothing is run. The rows
// are the rules table of docs/providers/opencode.md#the-shared-claude-reading, in its order: the first that matches
// decides. The direct read comes first and is free; the reply is the fallback.
async function refreshHeld({ home, values, maxAgeMs, exec, clock, send, keychain, publishReading }) {
  const { key, problem } = await accountKey();
  if (!key) return print({ status: 'unavailable', spent: false, reason: problem, ...shown(null, clock()) });
  const { reading: before, readable, reason, now } = await readingOf(home, key, clock);
  if (!readable) return print({ status: 'unreadable', spent: false, reason, ...shown(null, now) });
  if (decide({ reading: before, now, maxAgeMs }).action === 'skip') return print({ status: 'fresh', spent: false, ...shown(before, now) });
  // After `fresh`, so it guards only a request or a spend: another login in the environment or the settings answers for
  // an account the saved one may not be, and bills a run.
  const login = loginOverride(process.env);
  if (login.override) return print({ status: 'unavailable', spent: false, reason: `${login.override}: that login answers no subscription window`, ...shown(before, now) });
  const state = usageState(key, now, home);
  if (state.until > now) return print({ status: 'backoff', spent: false, reason: `the usage endpoint is not asked again until ${until(state.until)}`, ...shown(before, now) });
  // The stale line itself, for every caller alike, manual runs and schedules too: at most six direct reads an hour.
  if (state.lastDirectAt <= now && now - state.lastDirectAt < DIRECT_FLOOR_MS) {
    return print({ status: 'floor', spent: false, reason: `the usage endpoint was asked less than ${DIRECT_FLOOR_MS / 60000} minutes ago`, ...shown(before, now) });
  }

  let why;
  if (state.keychainUntil > now) why = `the keychain failed in the last day; it is read again from ${until(state.keychainUntil)}`;
  else if (state.directUntil > now) why = `the usage endpoint gave no usable answer in the last half hour; it is asked again from ${until(state.directUntil)}`;
  else {
    const direct = await directRead({ home, key, before, now, clock, send, keychain, publishReading });
    if (direct.answer) return print(direct.answer);
    why = direct.fallback;
  }
  return fallbackRun({ home, key, before, now, values, exec, clock, login, why });
}

// macOS's keychain tool, by the one path it has, or null where there is none and the login is kept in a file. The
// reader is loaded only when the direct read gets as far as a login.
const SECURITY = '/usr/bin/security';
function systemKeychain() {
  if (!existsSync(SECURITY)) return null;
  return async (entry) => (await import('./project-token.mjs')).keychainPassword(entry, { security: SECURITY });
}

// The direct read, rows 10 to 20: { answer } to print, or { fallback } with why the reply is taken instead. The key is
// read again after the login and after the answer: a switcher can write the keychain before `.claude.json`, and a login
// changed while the request was in flight answers for another account, so either is dropped and nothing of it is
// written. `publishReading` is the exchange's publish, the test seam for a write that fails.
async function directRead({ home, key, before, now, clock, send, keychain = systemKeychain(), publishReading = publish }) {
  const read = await readCredential(process.env, { now, keychain });
  const changed = { answer: { status: 'unavailable', spent: false, reason: 'account changed', ...shown(null, now) } };
  if (read.credential && (await accountKey()).key !== key) return changed;
  if (read.refused) return { answer: { status: 'unavailable', spent: false, reason: read.refused, ...shown(before, now) } };
  if (!read.credential) {
    if (!read.keychain) return { fallback: read.unusable ? UNUSABLE[read.unusable] : read.problem ?? 'no login is saved in the credential store' };
    const saved = await recordState(home, key, now, { keychainUntil: now + KEYCHAIN_WAIT_MS });
    return { fallback: withQuiet(`${read.problem}; the keychain is not read again for a day`, saved) };
  }
  const answer = await usageRequest(read.credential, { send });
  const done = clock();
  if ((await accountKey()).key !== key) return { answer: { status: 'unavailable', spent: false, reason: 'account changed', ...shown(null, done) } };
  const sent = { lastDirectAt: now };
  if (answer.kind === 'ok') {
    const usable = windows(answer.limits, done);
    let published = false;
    try {
      published = usable.length > 0 && await publishReading('anthropic', usable, done, home, key);
    } catch (error) {
      const saved = await recordState(home, key, now, sent);
      return { answer: { status: 'failed', spent: false, reason: withQuiet(`the reading could not be written: ${error?.code ?? 'unknown'}`, saved), ...shown(before, done) } };
    }
    if (published) {
      const saved = await recordState(home, key, now, sent);
      const printed = { status: 'refreshed', source: 'usage', spent: false, ...shown({ at: done, windows: usable }, done) };
      return { answer: saved.unsaved ? { ...printed, reason: saved.unsaved } : printed };
    }
    const saved = await recordState(home, key, now, sent);
    // Windows that stand and a publish that wrote nothing: the reading was refused, not absent, so this is no `none`.
    if (usable.length > 0) {
      return { answer: { status: 'failed', spent: false, reason: withQuiet('the reading was not written: the cache folder is not this user\'s plain folder, or a window reset before the write', saved), ...shown(before, done) } };
    }
    return { answer: { status: 'none', spent: false, reason: withQuiet('the usage endpoint answered no window that stands', saved), ...shown(before, done) } };
  }
  if (answer.kind === 'rate') {
    const wait = Math.min((answer.retryAfter || RETRY_DEFAULT_S) + RETRY_MARGIN_S, RETRY_CAP_S) * 1000;
    const saved = await recordState(home, key, now, { ...sent, until: now + wait });
    return { answer: { status: 'backoff', spent: false, reason: withQuiet(`the usage endpoint asked to wait (429); it is asked again from ${until(now + wait)}`, saved), ...shown(before, done) } };
  }
  if (answer.kind === 'no-plan') {
    const saved = await recordState(home, key, now, { ...sent, until: now + NO_PLAN_WAIT_MS, noPlanUntil: now + NO_PLAN_WAIT_MS });
    return { answer: { status: 'no-plan', spent: false, reason: withQuiet(`the organization's plan does not allow this read; it is asked again from ${until(now + NO_PLAN_WAIT_MS)}`, saved), ...shown(before, done) } };
  }
  if (answer.kind === 'client') {
    const saved = await recordState(home, key, now, { ...sent, until: now + DIRECT_WAIT_MS });
    return { answer: { status: 'failed', spent: false, reason: withQuiet(`the usage endpoint answered ${answer.status}; it is asked again from ${until(now + DIRECT_WAIT_MS)}`, saved), ...shown(before, done) } };
  }
  if (answer.kind === 'network') {
    const saved = await recordState(home, key, now, sent);
    return { answer: { status: 'failed', spent: false, reason: withQuiet('the usage endpoint could not be reached', saved), ...shown(before, done) } };
  }
  // A shape this cannot read, a refused login, a redirect or a server error: the reply is what reads the account now,
  // and the endpoint is left alone for half an hour.
  const saved = await recordState(home, key, now, { ...sent, directUntil: now + DIRECT_WAIT_MS });
  const said = answer.kind === 'shape' ? 'the usage endpoint answered in a shape this cannot read' : `the usage endpoint answered ${answer.status}`;
  return { fallback: withQuiet(said, saved) };
}

// Rows F: the reply, which costs tokens, taken when the direct read could not answer. `why` says what the direct read
// met, and every answer of this path carries it as `fallback`.
async function fallbackRun({ home, key, before, now, values, exec, clock, login, why }) {
  const { fallbackUntil } = usageState(key, now, home);
  const answer = (printed) => print({ ...printed, fallback: why });
  if (fallbackUntil > now) {
    return answer({ status: 'quiet', spent: false, reason: `a run in the last half hour wrote no reading; the next may run from ${until(fallbackUntil)}`, ...shown(before, now) });
  }
  // The run loads settings.json, so one it cannot read is one whose login this cannot vouch for.
  if (login.settingsUnreadable) return answer({ status: 'unavailable', spent: false, reason: 'settings.json cannot be read', ...shown(before, now) });

  const binary = await findChecked('claude');
  if (!binary) return answer({ status: 'unavailable', spent: false, reason: 'no claude on PATH outside this checkout', ...shown(before, now) });

  // The mod publishes by running node, so a run without one spends a reply and writes nothing. The node checked here is
  // the one the run will resolve: the same PATH it is given, not the caller's, which can hold another ahead of it.
  const runPath = await safePath();
  if (await findChecked('node', runPath) === null) {
    return answer({ status: 'unavailable', spent: false, reason: 'no node on the PATH the run is given: it could not publish what it measures', ...shown(before, now) });
  }

  const workspace = runFolderPath();
  if (!ownOnlyFolder(workspace)) return answer({ status: 'unavailable', spent: false, reason: `the run folder ${workspace} is not this user's plain folder`, ...shown(before, now) });

  try {
    await exec(binary, refreshArgs({ model: values.model }), {
      cwd: workspace,
      env: { ...process.env, PATH: runPath },
      timeout: TIMEOUT_MS,
      maxBuffer: 1048576,
    });
  } catch (error) {
    // The clock of this moment, not of before the run: a window that reset while it ran is no percentage to report.
    const ended = clock();
    // A spawn error, such as ENOENT or EACCES, names its code as a string: no process started and no reply was spent,
    // so it buys no quiet, and repairing what stopped it and asking again works at once. Output past maxBuffer also
    // names a string code and no kill, yet the process ran and its reply was spent, so it takes the spent branch.
    const overflowed = error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
    if (typeof error.code === 'string' && !error.killed && !overflowed) {
      return answer({ status: 'failed', spent: false, reason: `the run did not start: ${error.code}`, ...shown(before, ended) });
    }
    let failedWhy = 'the run failed';
    if (error.killed) failedWhy = `no reply within ${TIMEOUT_MS / 1000}s`;
    else if (overflowed) failedWhy = 'the run wrote more output than its buffer holds';
    return answer({ status: 'failed', spent: true, reason: withQuiet(failedWhy, await quietAfter(home, key, ended)), ...shown(before, ended) });
  }

  const { reading: after, readable: stillReadable, reason: unreadable, now: done } = await readingOf(home, key, clock);
  if (!stillReadable) return answer({ status: 'unreadable', spent: true, reason: withQuiet(unreadable, await quietAfter(home, key, done)), ...shown(null, done) });
  const status = outcome({ before, after });
  if (status !== 'unwritten') return answer({ status, source: 'reply', spent: true, ...shown(after ?? before, done) });
  // What the shared file can establish, and no more. The file is shared, and a reading can be replaced or expire while
  // a run is in flight, so this says what was found and leaves the cause to the reader.
  const found = withQuiet('no newer usable reading was found after the run', await quietAfter(home, key, done));
  return answer({ status, spent: true, ...shown(after ?? before, done), reason: found });
}

export const commands = {
  limits: {
    usage: 'show | refresh [--max-age 10m] [--model haiku]',
    about: 'The shared Claude subscription reading, and a refresh that reads the account\'s usage directly, free, and spends one short reply of --model only as its fallback.',
    run,
  },
};
