// `aidrian limits`: the shared Claude subscription reading, and a refresh for a host whose sessions cannot take one.
//
// Only a Claude Code session running the aidrian mod publishes a reading: its `session.measure` hook holds what the
// account answered, and the mod's exchange writes it. A host that starts Claude Code with its hooks off, or without the
// user settings that enable the mod, publishes nothing however much of that account it spends. OpenCode's claude-agent
// provider does both ([its limits](../../../docs/providers/opencode.md#the-shared-claude-reading)), so a cockpit
// mirroring the exchange shows whatever reading another session last left, dated, while the account is spent elsewhere.
//
// This takes a reading from outside such a session: a short `claude -p` run whose reply carries the account's windows,
// which the mod publishes as it does for any session. That run costs tokens, so one that is not needed is not made:
// with a reading younger than `--max-age` nothing is run and nothing is spent. That is what makes a short schedule
// affordable, and why the schedule belongs outside this command rather than in it.

import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';

import { configDir } from './hosts/claude-code-config.mjs';
import { file, windows } from './subscription-cache.mjs';
import { usageLines } from './usage.mjs';

const DEFAULT_MAX_AGE = '10m';
const DEFAULT_MODEL = 'haiku';
const PROMPT = 'Reply with: ok';
const TIMEOUT_MS = 120000;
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
// through a shell; the reply is neither read nor printed.
export function refreshArgs({ model = DEFAULT_MODEL, prompt = PROMPT } = {}) {
  return ['-p', '--max-turns', '1', '--setting-sources', 'user', '--model', model, prompt];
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
// cockpit's Codex lookup makes. The folder the run happens in is not one of them: a temporary folder cannot vouch for
// an executable chosen before it existed.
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
// the mod inside the run looks up node against that PATH and judges the lookup against the run's own folder, a temporary
// one that vouches for nothing. The fence is by folder, not by resolved executable: a PATH of checked executables alone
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
// before: a reading published while this read was in flight is not one from the future.
async function readingOf(home = homedir()) {
  let text;
  let now = Date.now();
  try {
    text = await readFile(file('anthropic', home), 'utf8');
    now = Date.now();
  } catch (error) {
    now = Date.now();
    if (error.code === 'ENOENT') return { reading: null, readable: true, now };
    return { reading: null, readable: false, reason: `the reading cannot be read: ${error.code}`, now };
  }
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

const OK = new Set(['refreshed', 'fresh', 'read', 'none']);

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

async function run(args, { exec = promisify(execFile) } = {}) {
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

  const { reading: before, readable, reason, now } = await readingOf();
  if (!readable) return print({ status: 'unreadable', spent: false, reason, ...shown(null, now) });
  if (action === 'show') return print({ status: before ? 'read' : 'none', spent: false, ...shown(before, now) });
  if (decide({ reading: before, now, maxAgeMs }).action === 'skip') return print({ status: 'fresh', spent: false, ...shown(before, now) });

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

  // No lock stands between two runs started at once: the one this repository has releases as soon as its callback
  // returns a promise, which is before any of the work below, so it would promise what it cannot keep. Two runs
  // overlapping therefore make one reply each, which is the residual this change accepts rather than a new mechanism.
  const workspace = await mkdtemp(path.join(tmpdir(), 'aidrian-limits-'));
  try {
    await exec(binary, refreshArgs({ model: values.model }), {
      cwd: workspace,
      env: { ...process.env, PATH: runPath },
      timeout: TIMEOUT_MS,
      maxBuffer: 1048576,
    });
  } catch (error) {
    // The clock of this moment, not of before the run: a window that reset while it ran is no percentage to report.
    return print({ status: 'failed', spent: true, reason: error.killed ? `no reply within ${TIMEOUT_MS / 1000}s` : 'the run failed', ...shown(before, Date.now()) });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }

  const { reading: after, readable: stillReadable, reason: unreadable, now: done } = await readingOf();
  if (!stillReadable) return print({ status: 'unreadable', spent: true, reason: unreadable, ...shown(null, done) });
  const status = outcome({ before, after });
  return print({
    status,
    spent: true,
    ...shown(after ?? before, done),
    // What the shared file can establish, and no more. The file is shared, and a reading can be replaced or expire while
    // a run is in flight, so this says what was found and leaves the cause to the reader.
    ...(status === 'unwritten' ? { reason: 'no newer usable reading was found after the run' } : {}),
  });
}

export const commands = {
  limits: {
    usage: 'show | refresh [--max-age 10m] [--model haiku]',
    about: 'The shared Claude subscription reading, and a refresh that takes one when no session of this host can.',
    run,
  },
};
