// `aidrian limits`: the shared Claude subscription reading, and a refresh for a host whose sessions cannot take one.
//
// Only a Claude Code session running the aidrian mod publishes a reading: its `session.measure` hook holds what the
// account answered, and the mod's exchange writes it. A host that starts Claude Code with its hooks off, or without the
// user settings that enable the mod, publishes nothing however much of that account it spends. OpenCode's claude-agent
// provider does both ([its limits](../../../docs/providers/opencode.md#the-shared-claude-reading)), so a cockpit
// mirroring the exchange shows whatever reading another session last left, dated, while the account is spent elsewhere.
//
// This takes a reading from outside such a session: one short `claude -p` turn, whose reply carries the account's
// windows, which the mod publishes as it does for any session. That turn costs tokens, so a refresh that is not needed
// is not made: with a reading younger than `--max-age` nothing is run and nothing is spent. That is what makes a short
// schedule affordable, and why the schedule belongs outside this command rather than in it.

import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';

import { firstOnPath } from './bin-command.mjs';
import { last } from './subscription-cache.mjs';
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

// The argv of the one turn this takes. `--setting-sources user` is the whole point: without the user settings the mod is
// not enabled, and the turn publishes nothing, which is the state this command exists to repair. The model is the
// cheapest one that still answers, since the windows it reports are the account's and not the model's. Fixed argv, run
// by absolute path and never through a shell; the reply is neither read nor printed.
export function refreshArgs({ model = DEFAULT_MODEL, prompt = PROMPT } = {}) {
  return ['-p', '--setting-sources', 'user', '--model', model, prompt];
}

// What to do with the reading on disk. One younger than the age asked for is left alone: another turn would cost tokens
// to say the same thing. No reading at all, or an older one, is refreshed.
export function decide({ reading, now, maxAgeMs }) {
  if (reading === null || reading === undefined) return { action: 'refresh', ageMs: null };
  const ageMs = now - reading.at;
  return { action: ageMs < maxAgeMs ? 'skip' : 'refresh', ageMs };
}

// What a refresh came to. A reading the turn did not replace means the turn ran and the mod was not there to write:
// hooks off, the plugin not enabled, or `shareLimits` not set for it. That is a failure to report, not a refresh.
export function outcome({ before, after }) {
  if (after === null || after === undefined) return 'unwritten';
  if (before !== null && before !== undefined && after.at === before.at) return 'unwritten';
  return 'refreshed';
}

// Every window of the reading, so one that carries both says so; `last` drops a window that has already reset.
const readingOf = async (now) => {
  const windows = await last('anthropic', now);
  return windows.length ? { at: windows[0].at, windows } : null;
};

const shown = (found, now) => (found
  ? { at: found.at, age_sec: Math.max(0, Math.round((now - found.at) / 1000)), windows: found.windows.map(({ kind, percent }) => ({ kind, percent })) }
  : { at: null, age_sec: null, windows: [] });

const print = (value) => {
  console.log(JSON.stringify(value));
  return value.status === 'refreshed' || value.status === 'fresh' || value.status === 'read' || value.status === 'none' ? 0 : 1;
};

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
  const before = await readingOf(now);
  if (action === 'show') return print({ status: before ? 'read' : 'none', spent: false, ...shown(before, now) });

  const decision = decide({ reading: before, now, maxAgeMs });
  if (decision.action === 'skip') return print({ status: 'fresh', spent: false, ...shown(before, now) });

  const found = firstOnPath('claude');
  if (!found) return print({ status: 'unavailable', spent: false, reason: 'no claude on PATH', ...shown(before, now) });

  // An empty folder of its own, not the home folder and not a project. The mod publishes through a runner that refuses
  // any PATH entry inside the session's own folder, so a turn run in the home folder cannot see a node installed under
  // it, as a version manager installs one, and publishes nothing. This folder is above nothing, and goes afterwards.
  const workspace = await mkdtemp(path.join(tmpdir(), 'aidrian-limits-'));
  try {
    await exec(path.join(found.dir, 'claude'), refreshArgs({ model: values.model }), { cwd: workspace, timeout: TIMEOUT_MS, maxBuffer: 1048576 });
  } catch (error) {
    return print({ status: 'failed', spent: true, reason: error.killed ? `no reply within ${TIMEOUT_MS / 1000}s` : 'the turn failed', ...shown(before, now) });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }

  const at = Date.now();
  const after = await readingOf(at);
  const status = outcome({ before, after });
  return print({
    status,
    spent: true,
    ...shown(after ?? before, at),
    ...(status === 'unwritten' ? { reason: 'the turn published nothing: the mod is not enabled for it, or shareLimits is off' } : {}),
  });
}

export const commands = {
  limits: {
    usage: 'show | refresh [--max-age 10m] [--model haiku]',
    about: 'The shared Claude subscription reading, and a refresh that takes one when no session of this host can.',
    run,
  },
};
