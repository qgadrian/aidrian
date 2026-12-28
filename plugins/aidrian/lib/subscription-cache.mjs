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

function file(source, home) {
  if (!['openai', 'anthropic'].includes(source)) throw new Error('Unknown limit source');
  return join(home, '.cache', 'aidrian', `${source}-limits.json`);
}

export async function publish(source, values, at, home = homedir()) {
  const path = file(source, home);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomUUID()}`;
  const limits = windows(values, at);
  await writeFile(tmp, JSON.stringify({ at, limits }), { mode: 0o600, flag: 'wx' });
  try {
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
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
    // Judged at this write, not at the measurement alone: a window can reset while the client resolves and starts this
    // helper, and a reading left empty by that is still written over a good one, which leaves a sidebar mirroring this
    // file with no reading at all rather than an old one. Nothing is written unless a window survives both instants.
    const live = windows(input.limits, now);
    if (windows(live, input.at).length > 0) await publish('anthropic', live, input.at);
  }
  console.log(JSON.stringify(await recent('openai', now)));
}
