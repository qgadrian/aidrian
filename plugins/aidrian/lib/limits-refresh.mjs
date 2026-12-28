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

import { withLocks } from './jsonl.mjs';
import { file, last } from './subscription-cache.mjs';
import { usageLines } from './usage.mjs';

const DEFAULT_MAX_AGE = '10m';
const DEFAULT_MODEL = 'haiku';
const PROMPT = 'Reply with: ok';
const TIMEOUT_MS = 120000;
const UNITS = { '': 1000, s: 1000, m: 60000, h: 3600000, d: 86400000 };

export function parseAge(text, flag = '--max-age') {
  const match = /^(\d+)([smhd]?)$/u.exec(String(text).trim());
  if (!match) throw new Error(`invalid ${flag}: ${text} (use seconds, or 30m, 2h, 1d)`);
  return Number(match[1]) * UNITS[match[2]];
}

// The argv of the run this makes. `--setting-sources user` is the whole point: without the user settings the mod is not
// enabled, and the run publishes nothing, which is the state this command exists to repair. The model is the cheapest
// one that answers, since the windows it reports are the account's and not the model's. A fixed argv, run by absolute
// path and never through a shell; the reply is neither read nor printed. The CLI offers no turn limit, so the timeout
// is what bounds the run: a Stop hook of the user's own can ask for another turn, and the wall clock ends it.
export function refreshArgs({ model = DEFAULT_MODEL, prompt = PROMPT } = {}) {
  return ['-p', '--setting-sources', 'user', '--model', model, prompt];
}

// What to do with the reading on disk. One younger than the age asked for is left alone: another run would cost tokens
// to say the same thing. No reading at all, or an older one, is refreshed.
export function decide({ reading, now, maxAgeMs }) {
  if (reading === null || reading === undefined) return { action: 'refresh', ageMs: null };
  const ageMs = now - reading.at;
  return { action: ageMs < maxAgeMs ? 'skip' : 'refresh', ageMs };
}

// What the exchange holds afterwards, which is all this can establish: the file is shared, so a session of this account
// can write it while the run is in flight. `refreshed` therefore says a newer reading is there, not who took it. A
// reading no newer than the one before means nothing landed: the run published nothing, or something replaced it with an
// older measurement, and either way what is on display is no fresher than it was.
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
export async function findClaude(pathValue = process.env.PATH ?? '', directory = process.cwd()) {
  const project = await projectOf(await realpath(directory).catch(() => directory));
  for (const dir of pathValue.split(path.delimiter).filter((entry) => entry && path.isAbsolute(entry))) {
    const binary = path.join(dir, 'claude');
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

// The reading, and whether the file could be read at all. A file that is there and cannot be read or parsed is not the
// same as no reading: a schedule that cannot tell them apart keeps buying runs that can never land.
async function readingOf(now, home = homedir()) {
  const windows = await last('anthropic', now, home);
  if (windows.length) return { reading: { at: windows[0].at, windows }, readable: true };
  try {
    JSON.parse(await readFile(file('anthropic', home), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') return { reading: null, readable: false, reason: `the reading cannot be read: ${error.code ?? 'invalid JSON'}` };
  }
  return { reading: null, readable: true };
}

const shown = (found, now) => (found
  ? { at: found.at, age_sec: Math.max(0, Math.round((now - found.at) / 1000)), windows: found.windows.map(({ kind, percent }) => ({ kind, percent })) }
  : { at: null, age_sec: null, windows: [] });

const OK = new Set(['refreshed', 'fresh', 'read', 'none']);

const print = (value) => {
  console.log(JSON.stringify(value));
  return OK.has(value.status) ? 0 : 1;
};

// A key that bills the API answers no subscription window, and in print mode it is preferred to a saved subscription
// login, so a run under one spends on every invocation and leaves the reading exactly as stale as it was.
const BILLED_BY_KEY = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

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

  const now = Date.now();
  const { reading: before, readable, reason } = await readingOf(now);
  if (!readable) return print({ status: 'unreadable', spent: false, reason, ...shown(null, now) });
  if (action === 'show') return print({ status: before ? 'read' : 'none', spent: false, ...shown(before, now) });
  if (decide({ reading: before, now, maxAgeMs }).action === 'skip') return print({ status: 'fresh', spent: false, ...shown(before, now) });

  const billed = BILLED_BY_KEY.find((name) => (process.env[name] ?? '') !== '');
  if (billed) return print({ status: 'unavailable', spent: false, reason: `${billed} is set: the run would bill that key, which reports no subscription window`, ...shown(before, now) });

  const binary = await findClaude();
  if (!binary) return print({ status: 'unavailable', spent: false, reason: 'no claude on PATH outside this checkout', ...shown(before, now) });

  // One refresh of this reading at a time, so a schedule and a person asking at once buy one run between them rather
  // than one each: both would have read the same stale reading. The lock is released as this returns.
  return withLocks([`${file('anthropic')}.refresh`], async () => {
    const at = Date.now();
    const { reading: fresh } = await readingOf(at);
    if (decide({ reading: fresh, now: at, maxAgeMs }).action === 'skip') return print({ status: 'fresh', spent: false, ...shown(fresh, at) });

    // An empty folder of its own, not the home folder and not a project. The mod publishes through a runner that refuses
    // any PATH entry inside the session's own folder, so a run in the home folder cannot see a node installed under it,
    // as a version manager installs one, and publishes nothing. This folder is above nothing, and goes afterwards.
    const workspace = await mkdtemp(path.join(tmpdir(), 'aidrian-limits-'));
    try {
      await exec(binary, refreshArgs({ model: values.model }), { cwd: workspace, timeout: TIMEOUT_MS, maxBuffer: 1048576 });
    } catch (error) {
      return print({ status: 'failed', spent: true, reason: error.killed ? `no reply within ${TIMEOUT_MS / 1000}s` : 'the run failed', ...shown(fresh, at) });
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }

    const done = Date.now();
    const { reading: after } = await readingOf(done);
    const status = outcome({ before: fresh, after });
    return print({
      status,
      spent: true,
      ...shown(after ?? fresh, done),
      ...(status === 'unwritten' ? { reason: 'nothing newer was published: the mod is not enabled for that run, or shareLimits is off' } : {}),
    });
  });
}

export const commands = {
  limits: {
    usage: 'show | refresh [--max-age 10m] [--model haiku]',
    about: 'The shared Claude subscription reading, and a refresh that takes one when no session of this host can.',
    run,
  },
};
