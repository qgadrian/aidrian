// Optional local exchange between terminal clients. No provider responses or account identifiers on disk.
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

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
// not there can look at the file itself: `last` answers nothing for either.
export function file(source, home = homedir()) {
  if (!['openai', 'anthropic'].includes(source)) throw new Error('Unknown limit source');
  return join(home, '.cache', 'aidrian', `${source}-limits.json`);
}

// Whether a reading was written. The windows are judged at the write as well as at their measurement, since a caller
// takes time to reach this point and one of them can reset on the way: a reading with nothing left is not written at
// all. An empty reading on disk does not read as "no limits" but as "no reading", so writing one over a reading that
// still stands leaves a reader with none, rather than an older one it can date.
export async function publish(source, values, at, home = homedir()) {
  const path = file(source, home);
  const limits = windows(windows(values, at), Date.now());
  if (limits.length === 0) return false;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomUUID()}`;
  await writeFile(tmp, JSON.stringify({ at, limits }), { mode: 0o600, flag: 'wx' });
  try {
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
  return true;
}

// The reading on disk whatever its age, carrying the `at` it was taken at, for a reader that shows an
// old reading and says how old rather than showing nothing. An expired window is still dropped: a
// percentage for a window that has already reset describes nothing.
export async function last(source, now, home = homedir()) {
  try {
    const { at, limits } = JSON.parse(await readFile(file(source, home), 'utf8'));
    if (!Number.isSafeInteger(at) || at > now) return [];
    return windows(limits, now).map(limit => ({ ...limit, at }));
  } catch {
    return [];
  }
}

// Only a reading fresh enough to act on, which is what this exchange republishes and compares.
export async function recent(source, now, home = homedir()) {
  const limits = await last(source, now, home);
  return limits.length && now - limits[0].at < 600000 ? limits : [];
}

// The sandboxed mod invokes this file via its checked Node runner on a terminal refresh.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const now = Date.now();
  const input = JSON.parse(process.argv[2]);
  const previous = await recent('anthropic', now);
  if (input && Number.isSafeInteger(input.at) && input.at > (previous[0]?.at ?? 0) && input.at <= now && now - input.at < 600000) {
    // `publish` judges the windows at the write itself, so one that reset while this ran writes nothing.
    await publish('anthropic', input.limits, input.at);
  }
  console.log(JSON.stringify(await recent('openai', now)));
}
