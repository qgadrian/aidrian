// One retained-source opportunity, not a generic approval store. Identifiers bind data; attendance authorizes it.
import { createHash, randomUUID } from 'node:crypto';
import { isStartRow } from './project-start-row.mjs';

export const RECOVERY_REQUEST = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
export const recoveryAction = action => ['recover', 'start-over'].includes(action);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity = (found, row) => ({ index: found.rows.indexOf(row), sha256: digest(row) });
// Raw ledger identities deliberately include unsettled/void starts for consumption. Source selection keeps
// the last row of each attempt, matching the gate's write-ahead/settlement ordering without importing it.
const startsOf = (found, key) => {
  const starts = new Map();
  for (const row of found.rows) if (row.event === 'start' && row.key === key) starts.set(row.attempt, row);
  return [...starts.values()];
};
const nextAttempt = (found, key) => startsOf(found, key).filter(row => row.outcome !== 'void').length + 1;
// Select authority before validation. Only a valid void can give back an attempt; a malformed
// replacement must stay visible to every recovery reader, never reveal an older valid source.
export const recoverySource = (found, key) => startsOf(found, key).filter(row => row.outcome !== 'void' || !isStartRow(row)).at(-1);

export function recoveryBinding(found, key, branch, target = nextAttempt(found, key)) {
  const start = recoverySource(found, key);
  if (!isStartRow(start) || start.branch !== branch || !['started', 'uncertain', 'unheld'].includes(start.outcome)) return null;
  const end = found.rows.findLast(row => row.event === 'ended' && row.key === key && row.attempt === start.attempt);
  const kept = found.rows.findLast(row => row.event === 'kept' && row.key === key && row.attempt === start.attempt);
  if (!kept || !['timeout', 'limit'].includes(end?.reason)) return null;
  return {
    run: found.init.run, repository: digest(found.init), key, branch,
    sourceAttempt: start.attempt, targetAttempt: target,
    start: identity(found, start), end: identity(found, end), kept: identity(found, kept),
  };
}

export const sameRecovery = (one, other) => one !== null && other !== null && digest(one) === digest(other);
export const recoveryInstructions = request => {
  const prefix = `aidrian project resume ${request.binding.run} --recovery-request ${request.requestId} --recovery-action`;
  if (request.version === 2) return `unfinished-file offer unavailable for ${request.binding.key}; retained source stays intact. Only an attended start-over is available: ${prefix} start-over`;
  const policy = request.needsExclusionPolicy ? ' --recovery-exclusions-stdin < PATTERN_FILE' : '';
  return `recovery of ${request.binding.key} attempt ${request.binding.sourceAttempt} waits for an attended choice; retained files stay intact. Run ${prefix} recover${policy} or ${prefix} start-over (skip unfinished-file offer)`;
};

export function recoveryRequest(binding, now, observedBranch, needsExclusionPolicy, unavailableIndex = false) {
  return { event: 'recovery-request', version: unavailableIndex ? 2 : 1, ...(unavailableIndex ? { offer: 'unavailable' } : {}),
    requestId: randomUUID(), binding, observedBranch, needsExclusionPolicy, at: new Date(now).toISOString() };
}
export const sameObservation = (one, other) => one?.kind === other?.kind && one?.head === other?.head;

// Self-contained request acts as its halt; self-contained attended choice acts as its matching resume.
// Thus a torn multi-row append cannot leave a valid answer without its transition. A malformed line is
// reported by readRun, not silently turned into absence. Any raw start consumes, even a later voided start.
export function recoveryState(found) {
  if (found.ledgerIntegrity === false) return { problem: 'recovery cannot use an incomplete or malformed run ledger' };
  const requests = new Map(), choices = new Map(), invalid = new Set(), consumed = new Set(), retired = new Set();
  for (const [index, row] of found.rows.entries()) {
    if (row.event === 'start' && row.recoveryRequestId !== undefined) consumed.add(row.recoveryRequestId);
    // Only the canonical unreconciled park after an answer retires its exact opportunity. Derive this
    // from ordered history, not current issue state: reopening must never revive the old consent.
    if (row.event === 'issue' && row.state === 'parked' && row.decision === 'unreconciled'
      && Number.isFinite(Date.parse(row.at))
      && (row.head === null || /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(row.head ?? ''))
      && (row.pr === null || (Number.isSafeInteger(row.pr) && row.pr > 0))) {
      for (const request of requests.values()) {
        if (choices.has(request.requestId) && !invalid.has(request.requestId) && !consumed.has(request.requestId)
          && row.key === request.binding.key && row.branch === request.binding.branch
          && sameRecovery(request.binding, recoveryBinding({ ...found, rows: found.rows.slice(0, index) }, row.key, row.branch))) {
          retired.add(request.requestId);
        }
      }
    }
    if (!String(row.event).startsWith('recovery-')) continue;
    if (![1, 2].includes(row.version) || !RECOVERY_REQUEST.test(row.requestId ?? '') || !Number.isFinite(Date.parse(row.at))) {
      return { problem: 'recovery authorization record is malformed or unsupported' };
    }
    if (row.event === 'recovery-request') {
      const b = row.binding;
      if (row.version === 2 ? row.offer !== 'unavailable' || row.needsExclusionPolicy !== false
        || row.observedBranch?.kind !== 'absent' || row.observedBranch.head !== undefined
        : row.offer !== undefined) return { problem: 'unsupported recovery offer variant' };
      if (requests.has(row.requestId) || !b || b.run !== found.init.run
        || typeof row.needsExclusionPolicy !== 'boolean'
        || !['absent', 'present'].includes(row.observedBranch?.kind)
        || (row.observedBranch.kind === 'present' ? !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(row.observedBranch.head ?? '') : row.observedBranch.head !== undefined)
        || typeof b.key !== 'string' || typeof b.branch !== 'string' || b.branch.length > 1024
        || !Number.isSafeInteger(b.sourceAttempt) || b.sourceAttempt < 1
        || !Number.isSafeInteger(b.targetAttempt) || b.targetAttempt < 2
        || !/^[0-9a-f]{64}$/u.test(b.repository ?? '')
        || !['start', 'end', 'kept'].every(name => Number.isSafeInteger(b[name]?.index) && b[name].index >= 0
          && /^[0-9a-f]{64}$/u.test(b[name]?.sha256 ?? ''))) return { problem: 'recovery request binding is malformed' };
      requests.set(row.requestId, row);
    } else if (row.event === 'recovery-choice') {
      if (!requests.has(row.requestId) || row.version !== requests.get(row.requestId).version || choices.has(row.requestId) || invalid.has(row.requestId)
        || consumed.has(row.requestId) || retired.has(row.requestId) || !recoveryAction(row.action)
        || !(row.actor === null || (typeof row.actor === 'string' && row.actor.length > 0 && row.actor.length <= 128))) {
        return { problem: 'recovery answer has no unique valid request' };
      }
      if (row.version === 2 && (row.action !== 'start-over' || row.policy !== undefined)) return { problem: 'unavailable recovery permits only start-over without policy' };
      if (row.policy !== undefined && (row.action !== 'recover' || !row.policy || row.policy.version !== 1 || !Number.isSafeInteger(row.policy.bytes)
        || row.policy.bytes < 0 || row.policy.bytes > 8 * 1024 * 1024 || !/^[0-9a-f]{64}$/u.test(row.policy.sha256 ?? ''))) return { problem: 'invalid recovery policy answer' };
      if (row.action === 'recover' && requests.get(row.requestId).needsExclusionPolicy && !row.policy) return { problem: 'required recovery policy is missing from answer' };
      choices.set(row.requestId, row);
    } else if (row.event === 'recovery-invalidate') {
      if (!requests.has(row.requestId) || row.version !== requests.get(row.requestId).version || !['remote-changed', 'policy-needed'].includes(row.reason)) return { problem: 'recovery invalidation is malformed' };
      invalid.add(row.requestId);
    } else return { problem: 'unsupported recovery record' };
  }
  const active = [...requests.values()].filter(request => !invalid.has(request.requestId) && !consumed.has(request.requestId) && !retired.has(request.requestId)
    && sameRecovery(request.binding, recoveryBinding(found, request.binding.key, request.binding.branch)));
  if (active.length > 1) return { problem: 'multiple recovery opportunities require reconciliation' };
  const request = active[0] ?? null;
  return { request, choice: request ? choices.get(request.requestId) ?? null : null, requests, invalid, consumed, retired };
}

export function pendingRecovery(found) {
  const state = recoveryState(found);
  return state.problem ?? (state.request && !state.choice ? recoveryInstructions(state.request) : null);
}

export function recoveryConsumption(found, key, branch, attempt, requestId) {
  const state = recoveryState(found);
  if (state.problem) return state.problem;
  if (!requestId) return state.request ? 'a recovery request must be settled for its exact start' : null;
  if (!state.choice || state.request?.requestId !== requestId
    || !sameRecovery(state.request.binding, recoveryBinding(found, key, branch, attempt))) {
    return 'the recovery choice changed or was already consumed; start again';
  }
  return null;
}
