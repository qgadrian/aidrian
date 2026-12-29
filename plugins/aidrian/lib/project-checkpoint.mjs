// Checkpoint preparation; hooks never load the driver's result ingestion or run gate.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { attemptOf, systemReal } from './attempt-clone.mjs';
import { loadConfig } from './config.mjs';
import { withinDeadline } from './deadline.mjs';
import { forgeFor } from './forges/index.mjs';
import { readOwnFile } from './fs.mjs';
import { withGitReadOptions } from './git.mjs';
import { SESSION_ID } from './handoff-markers.mjs';
import { projectAt } from './project.mjs';
import { pinnedFolders } from './project-kept.mjs';
import { pauses } from './project-pause.mjs';
import { readRun, runPlace } from './project-run.mjs';
import { latestStart } from './project-run-guard.mjs';
import { attemptTiming, possibleCheckpoint, settlePolicy, teamPolicy, warningWindow } from './project-run-policy.mjs';
import { boundedReads } from './review/in-force.mjs';
import { budgetedForge } from './review/waiver.mjs';
import { readUnattendedMark } from './unattended-mark.mjs';

const REFRESH_MS = 30_000;
const REFRESH_CAP = 4096;

// Only negative timing evidence survives an invocation. No stored limit or decision can authorize a warning.
function refreshKey(identity, held, now) {
  const phases = pauses(held.found).map(span => {
    if (now < span.begin) return 'before';
    return now < span.end ? 'during' : 'after';
  });
  return createHash('sha256').update(JSON.stringify([identity, held.found.init, held.start, held.found.rows, phases])).digest('hex');
}

function refreshHit(file, key, now, time) {
  try {
    time();
    const read = readOwnFile(file, { cap: REFRESH_CAP });
    time();
    if (!read || read.stat.nlink !== 1) return false;
    const value = JSON.parse(read.text);
    if (!value || Object.keys(value).sort().join(',') !== 'key,nextProbeAt,observedAt,version') return false;
    return value.version === 1 && value.key === key && Number.isSafeInteger(now)
      && Number.isSafeInteger(value.observedAt) && Number.isSafeInteger(value.nextProbeAt)
      && value.observedAt >= 0 && value.observedAt <= now && now < value.nextProbeAt
      && value.nextProbeAt <= value.observedAt + REFRESH_MS;
  } catch { return false; }
}

function saveRefresh(file, value, valid, time) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  let made = false;
  try {
    time();
    if (!valid(false)) return;
    writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    made = true;
    time();
    if (!valid(true)) return;
    renameSync(temporary, file);
    made = false;
  } catch {
    // Disposable advisory state never changes the original hook's result.
  } finally {
    if (made) { try { unlinkSync(temporary); } catch { /* No retry or lock wait. */ } }
  }
}

// Root identity comes from the driver-owned mark, configured state and latest start, never the hook's cwd alone.
// The current policy uses exactly wait's refusal/outage semantics; a read failure delivers no advisory.
export function checkpointAttempt(input, { env = process.env, home, forge = null, clock = Date.now, cutoff, monotonic = () => performance.now() } = {}) {
  const time = () => {
    if (!Number.isFinite(cutoff) || !Number.isFinite(monotonic()) || Math.floor(cutoff - monotonic()) <= 0) throw new Error('checkpoint deadline exhausted');
  };
  try {
    time();
    return withinDeadline(cutoff, () => withGitReadOptions(boundedReads(cutoff, monotonic), () =>
      prepareCheckpoint(input, { env, home, forge, clock, cutoff, monotonic, time })));
  } catch {
    return null;
  }
}

function prepareCheckpoint(input, { env, home, forge, clock, cutoff, monotonic, time }) {
  try {
    if (input.agent_id || typeof input.session_id !== 'string' || !SESSION_ID.test(input.session_id)) return null;
    const mark = readUnattendedMark(input.session_id, { env, home, cwd: input.cwd });
    if (!mark?.root || !mark.issue || !mark.project || mark.pending) return null;
    const project = projectAt(mark.root);
    if (!project) return null;
    const { config, errors } = loadConfig(project);
    if (errors?.length) return null;
    const place = runPlace(project, config, { env, home });
    if (place.problem) return null;
    const at = attemptOf(input.cwd);
    if (!at || at.state !== systemReal(place.state) || at.run !== mark.project || at.key !== mark.issue) return null;
    const pins = pinnedFolders();
    const chain = [];
    for (let dir = at.folder; ; dir = path.dirname(dir)) {
      chain.push(dir);
      if (dir === at.state) break;
    }
    if (!pins.pin(chain)) return null;
    const folderIdentity = lstatSync(at.folder, { bigint: true });
    const read = (ownWrite = false) => {
      time();
      // Creating our private temporary file changes only this directory's ctime. During that
      // publication alone, retain its device/inode and every ancestor's original full pin.
      if (ownWrite) {
        const folder = lstatSync(at.folder, { bigint: true });
        if (!folder.isDirectory() || folder.dev !== folderIdentity.dev || folder.ino !== folderIdentity.ino
          || !pins.whole(chain.filter(dir => dir !== at.folder))) return null;
      } else if (!pins.whole()) return null;
      const currentMark = readUnattendedMark(input.session_id, { env, home, cwd: input.cwd });
      if (JSON.stringify(currentMark) !== JSON.stringify(mark)) return null;
      const found = readRun(place.state, mark.project);
      if (found.problem || found.states.get(mark.issue)?.state !== 'running' || systemReal(found.init.main) !== systemReal(mark.root)) return null;
      const start = latestStart(found, mark.issue);
      if (!start || start.attempt !== at.attempt || start.child !== input.session_id || systemReal(start.cwd) !== at.work) return null;
      return { found, start };
    };
    const held = read();
    if (!held) return null;
    const marker = path.join(at.folder, 'checkpoint-warning.sent');
    if (existsSync(marker)) return null;
    time();
    if (!possibleCheckpoint(held.start, held.found, clock(), Math.max(0, cutoff - monotonic()))) return null;
    const refreshFile = path.join(at.folder, 'checkpoint-warning.refresh.json');
    const refreshIdentity = [mark, systemReal(place.state), systemReal(mark.root), at, input.session_id];
    const keyOf = (value, now) => refreshKey(refreshIdentity, value, now);
    const observed = clock();
    const key = keyOf(held, observed);
    time();
    if (refreshHit(refreshFile, key, observed, time)) {
      const current = read();
      const now = clock();
      time();
      if (current && keyOf(current, now) === key && refreshHit(refreshFile, key, now, time)) return null;
    }
    let timedOut = false;
    const bounded = budgetedForge((options) => {
      const source = forge ? forge(options) : forgeFor(project.root, options);
      return Object.fromEntries(['repository', 'contents'].map((name) => [name, (...args) => {
        const began = monotonic();
        try {
          return source[name](...args);
        } catch (error) {
          if (error?.code === 'ETIMEDOUT' || error?.cause?.code === 'ETIMEDOUT') timedOut = true;
          throw error;
        } finally {
          if (monotonic() - began >= options.timeoutMs) timedOut = true;
        }
      }]));
    }, cutoff, monotonic);
    const team = teamPolicy(project, held.found.init.repository, bounded, { requireReadable: true });
    const { policy } = settlePolicy(project, team, { requireReadable: true });
    time();
    if (timedOut) return null;
    const identity = JSON.stringify([held.found.init, held.start]);
    const current = () => {
      const next = read();
      if (!next || JSON.stringify([next.found.init, next.start]) !== identity) return false;
      const { limit, remaining } = attemptTiming(policy, next.start, next.found, clock());
      time();
      return Number.isFinite(limit) && limit > 0 && remaining > 0 && remaining <= warningWindow(limit);
    };
    if (current()) return { folder: at.folder, current };
    if (!team.problem) {
      const next = read();
      const observedAt = clock();
      if (!next || JSON.stringify([next.found.init, next.start]) !== identity) return null;
      const { limit, remaining } = attemptTiming(policy, next.start, next.found, observedAt);
      const interval = Math.min(REFRESH_MS, remaining - warningWindow(limit));
      const nextProbeAt = Math.floor(observedAt + interval);
      time();
      if (Number.isFinite(limit) && limit > 0 && Number.isFinite(remaining) && interval > 0
        && Number.isSafeInteger(observedAt) && observedAt >= 0 && Number.isSafeInteger(nextProbeAt) && nextProbeAt > observedAt) {
        const key = keyOf(next, observedAt);
        saveRefresh(refreshFile, { version: 1, key, observedAt, nextProbeAt }, ownWrite => {
          const latest = read(ownWrite);
          const now = clock();
          const valid = latest && now >= observedAt && now < nextProbeAt && keyOf(latest, now) === key;
          time();
          return valid;
        }, time);
      }
    }
    return null;
  } catch {
    return null;
  }
}
