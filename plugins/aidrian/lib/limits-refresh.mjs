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
// This takes a reading from outside such a session: a short `claude -p` run whose reply carries the account's windows,
// which the mod publishes as it does for any session. That run costs tokens, so one that is not needed is not made:
// with a reading younger than `--max-age` nothing is run and nothing is spent. That is what makes a short schedule
// affordable, and why the schedule belongs outside this command rather than in it.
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
import { closeSync, constants, lstatSync, openSync, rmSync, writeSync } from 'node:fs';
import { access, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';

import { ownOnlyFolder, pidRuns, readOwnJson, readOwnSmall, readSmallJson } from './fs.mjs';
import { configDir } from './hosts/claude-code-config.mjs';
import { accountKey, file, usageFile, windows } from './subscription-cache.mjs';
import { usageLines } from './usage.mjs';

const DEFAULT_MAX_AGE = '10m';
const DEFAULT_MODEL = 'haiku';
const PROMPT = 'Reply with: ok';
const TIMEOUT_MS = 120000;
// A lock older than this is past any run its holder could still be making, the run's own timeout included.
const LOCK_STALE_MS = 180000;
// How long every caller on the machine stays quiet after a reply that wrote nothing: the cockpit's own per-process
// wait (QUIET_AFTER_NOTHING_MS in the OpenCode mod), held machine-wide.
const FALLBACK_QUIET_MS = 1800000;
// The furthest ahead a value of the state file may lie; one further is no value this code wrote, and reads as none.
const STATE_HORIZON_MS = 86400000;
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

const OK = new Set(['refreshed', 'fresh', 'read', 'none', 'busy', 'quiet']);

const print = (value) => {
  console.log(JSON.stringify(value));
  return OK.has(value.status) ? 0 : 1;
};

// A key that bills the API answers no subscription window, and in print mode it is preferred to a saved subscription
// login, so a run under one spends on every invocation and leaves the reading exactly as stale as it was.
const BILLED_BY_KEY = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

// The run loads the user settings, so a key they name is a key it bills: `apiKeyHelper` runs a command for a Console key
// and outranks a saved subscription login. Only the settings this reads are checked; Claude Code's own precedence has
// more in it, which is why a run that bills anyway answers that nothing newer was published rather than nothing at all.
async function billedBySettings(env = process.env) {
  try {
    const settings = JSON.parse(await readFile(path.join(configDir(env), 'settings.json'), 'utf8'));
    if (typeof settings?.apiKeyHelper === 'string' && settings.apiKeyHelper !== '') return 'apiKeyHelper in the user settings';
    const named = BILLED_BY_KEY.find((name) => typeof settings?.env?.[name] === 'string' && settings.env[name] !== '');
    return named ? `${named} in the user settings` : null;
  } catch {
    return null;
  }
}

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

// The state the refresh keeps for one account beside its reading, anthropic-usage.<key>.json: numbers only, so the
// quiet after a reply that wrote nothing holds for every caller on the machine signed in to that account, and for no
// other account. A value that is no finite number, or lies further ahead than any this code writes, reads as none.
export function readState(home, key, now) {
  const value = readOwnJson(usageFile(key, home))?.fallbackUntil;
  return { fallbackUntil: Number.isFinite(value) && value <= now + STATE_HORIZON_MS ? value : 0 };
}

// Written whole under the lock and renamed into place, as the reading is, so no reader sees half of it. What could not
// be written is said in the answer: a quiet that was never recorded is one the next caller will not keep.
async function quietAfter(home, key, now) {
  const target = usageFile(key, home);
  const staged = `${target}.${randomUUID()}`;
  try {
    await writeFile(staged, JSON.stringify({ fallbackUntil: now + FALLBACK_QUIET_MS }), { mode: 0o600, flag: 'wx' });
    await rename(staged, target);
    return {};
  } catch (error) {
    return { quiet: `the quiet after it could not be recorded: ${error.code ?? error.message}` };
  } finally {
    await rm(staged, { force: true });
  }
}

// The one fixed folder every run happens in, per user, since on some systems the temporary folder is shared by all.
// A link there, or another user's folder, would lead the run, and the projects entry Claude Code keeps for it,
// somewhere else, so ownOnlyFolder refuses both.
export const runFolderPath = () => path.join(tmpdir(), `aidrian-limits-run-${process.getuid?.() ?? userInfo().username}`);

// A reason, with what kept the quiet after it from being recorded when something did.
const withQuiet = (reason, { quiet }) => (quiet ? `${reason}; ${quiet}` : reason);

async function run(args, { exec = promisify(execFile), clock = Date.now } = {}) {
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
    if (!readable) return print({ status: 'unreadable', spent: false, reason, ...shown(null, now) });
    return print({ status: reading ? 'read' : 'none', spent: false, ...shown(reading, now) });
  }

  // One refresh per machine at a time: every caller, every cockpit and schedule of every host, decides under one lock
  // in the cache folder, and one that finds it held answers `busy` and spends nothing. The lock is taken before the
  // reading is read, so a reading the holder published is what the next caller decides on. A reply that wrote nothing
  // records a quiet in the signed-in account's state file, and until it ends every caller of that account answers `quiet`.
  const cache = cacheDir(home);
  if (!ownOnlyFolder(cache)) return print({ status: 'unavailable', spent: false, reason: 'the cache folder is not this user\'s plain folder', ...shown(null, clock()) });
  const lock = path.join(cache, 'anthropic-refresh.lock');
  const held = takeLock(lock, clock());
  if (!held.token) return print({ status: held.status, spent: false, reason: held.reason, ...shown(null, clock()) });
  try {
    return await refreshHeld({ home, values, maxAgeMs, exec, clock });
  } finally {
    releaseLock(lock, held.token);
  }
}

// The refresh itself, run only while this process holds the lock, for the account the caller is signed in to: its
// reading and its state are that account's own, and one that cannot be read has neither, so nothing is run.
async function refreshHeld({ home, values, maxAgeMs, exec, clock }) {
  const { key, problem } = await accountKey();
  if (!key) return print({ status: 'unavailable', spent: false, reason: problem, ...shown(null, clock()) });
  const { reading: before, readable, reason, now } = await readingOf(home, key, clock);
  if (!readable) return print({ status: 'unreadable', spent: false, reason, ...shown(null, now) });
  if (decide({ reading: before, now, maxAgeMs }).action === 'skip') return print({ status: 'fresh', spent: false, ...shown(before, now) });
  const { fallbackUntil } = readState(home, key, now);
  if (fallbackUntil > now) {
    return print({ status: 'quiet', spent: false, reason: `a run in the last half hour wrote no reading; the next may run from ${new Date(fallbackUntil).toISOString()}`, ...shown(before, now) });
  }

  const billed = BILLED_BY_KEY.find((name) => (process.env[name] ?? '') !== '') ?? await billedBySettings();
  if (billed) {
    const named = BILLED_BY_KEY.includes(billed) ? `${billed} is set` : billed;
    return print({ status: 'unavailable', spent: false, reason: `${named}: the run would bill that key, which reports no subscription window`, ...shown(before, now) });
  }

  const binary = await findChecked('claude');
  if (!binary) return print({ status: 'unavailable', spent: false, reason: 'no claude on PATH outside this checkout', ...shown(before, now) });

  // The mod publishes by running node, so a run without one spends a reply and writes nothing. The node checked here is
  // the one the run will resolve: the same PATH it is given, not the caller's, which can hold another ahead of it.
  const runPath = await safePath();
  if (await findChecked('node', runPath) === null) {
    return print({ status: 'unavailable', spent: false, reason: 'no node on the PATH the run is given: it could not publish what it measures', ...shown(before, now) });
  }

  const workspace = runFolderPath();
  if (!ownOnlyFolder(workspace)) return print({ status: 'unavailable', spent: false, reason: `the run folder ${workspace} is not this user's plain folder`, ...shown(before, now) });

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
    // so it buys no quiet, and repairing what stopped it and asking again works at once.
    if (typeof error.code === 'string' && !error.killed) {
      return print({ status: 'failed', spent: false, reason: `the run did not start: ${error.code}`, ...shown(before, ended) });
    }
    const why = error.killed ? `no reply within ${TIMEOUT_MS / 1000}s` : 'the run failed';
    return print({ status: 'failed', spent: true, reason: withQuiet(why, await quietAfter(home, key, ended)), ...shown(before, ended) });
  }

  const { reading: after, readable: stillReadable, reason: unreadable, now: done } = await readingOf(home, key, clock);
  if (!stillReadable) return print({ status: 'unreadable', spent: true, reason: withQuiet(unreadable, await quietAfter(home, key, done)), ...shown(null, done) });
  const status = outcome({ before, after });
  if (status !== 'unwritten') return print({ status, spent: true, ...shown(after ?? before, done) });
  // What the shared file can establish, and no more. The file is shared, and a reading can be replaced or expire while
  // a run is in flight, so this says what was found and leaves the cause to the reader.
  const found = withQuiet('no newer usable reading was found after the run', await quietAfter(home, key, done));
  return print({ status, spent: true, ...shown(after ?? before, done), reason: found });
}

export const commands = {
  limits: {
    usage: 'show | refresh [--max-age 10m] [--model haiku]',
    about: 'The shared Claude subscription reading, and a refresh that takes one when no session of this host can.',
    run,
  },
};
