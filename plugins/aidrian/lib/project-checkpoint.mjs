// Read-only checkpoint preparation; hooks never load the driver's result ingestion or run gate.
import { existsSync } from 'node:fs';
import path from 'node:path';

import { attemptOf, systemReal } from './attempt-clone.mjs';
import { loadConfig } from './config.mjs';
import { withinDeadline } from './deadline.mjs';
import { forgeFor } from './forges/index.mjs';
import { withGitReadOptions } from './git.mjs';
import { SESSION_ID } from './handoff-markers.mjs';
import { projectAt } from './project.mjs';
import { pinnedFolders } from './project-kept.mjs';
import { readRun, runPlace } from './project-run.mjs';
import { latestStart } from './project-run-guard.mjs';
import { attemptTiming, possibleCheckpoint, settlePolicy, teamPolicy, warningWindow } from './project-run-policy.mjs';
import { boundedReads } from './review/in-force.mjs';
import { budgetedForge } from './review/waiver.mjs';
import { readUnattendedMark } from './unattended-mark.mjs';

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
    const read = () => {
      time();
      if (!pins.whole()) return null;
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
    const { policy } = settlePolicy(project, teamPolicy(project, held.found.init.repository, bounded, { requireReadable: true }), { requireReadable: true });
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
    return current() ? { folder: at.folder, current } : null;
  } catch {
    return null;
  }
}
