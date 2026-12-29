// The Proportion stop (skills/orchestration/references/review-rules.md § Proportion), as a status `aidrian pr review`
// returns. A round that would be `fix_required` while the round history says the review is looping or bloating stops
// as `scope_decision` (exit 12) instead: whether the rest of the findings are worth their cost is a `scope` decision,
// and the session makes it before the next fix pass rather than dispatching one more round of fixes.
//
//   - The signals are the extension judge's (lib/review/extension.mjs signals), read from the same round history
//     (buildHistory), now on every round, not only at the round cap. `looping` and `bloating` stop a round;
//     `converging` and `drifting` are reported beside them and stop nothing.
//   - `looping` stops a round only for a finding back at a spot already fixed (returnedLoops), § Proportion's own
//     words: one an itemized round between its two sightings reported as gone. A finding every round still reports is
//     open work the review has not closed, and the signal reports it without stopping anything.
//   - The stop clears only on a recorded scope decision: a `decision_made` row of § Proportion's question in the
//     dispatch log (lib/decisions-cli.mjs resolveQuestion), logged at or after the stop was raised. No flag an agent
//     passes clears it. Once cleared, it stays cleared for the pull request, so one decision covers the rest of the
//     review; a later round reports the signals and returns `fix_required` as before.
//   - The row carries no pull request number, so what ties it to this stop is its time: the stop is raised first, on
//     this pull request's record, and only a row logged after it counts. Two pull requests stopped at once in one
//     project therefore share a decision, which is the known limit.
//   - With telemetry off nothing can log that row, so the stop would never clear: there the signals are reported and
//     the round goes on as `fix_required`, with `not_enforced` saying why.
//
// docs/review.md#the-proportion-stop describes it.

import { readLog } from '../dispatch-log.mjs';
import { isObject } from '../fs.mjs';
import { signals } from './extension.mjs';
import { twinMatch } from './findings.mjs';

// § Proportion's question, and the command that records its answer.
export const SCOPE_DOMAIN = 'backlog';
export const SCOPE_CLASS = 'backlog-rank';
export const SCOPE_RESOLVE = `aidrian decisions resolve --domain ${SCOPE_DOMAIN} --class ${SCOPE_CLASS} --reversible no,no,no,no`;

// The signals that stop a round, and those reported beside them.
export const STOPPING = Object.freeze(['looping', 'bloating']);
export const REPORTED = Object.freeze(['converging', 'drifting']);

// Below two rounds there is nothing to judge: no finding can have come back after a fix, and the only "fix" measured
// would be the change under review itself. The signals need two itemized rounds for `looping` of their own, and ignore
// a finding still present on the same head.
const MIN_ROUNDS = 2;

// The scope decision on record for a stop raised at `at`: { made, unread }. `made` is the last `decision_made` row of
// § Proportion's question logged at or after `at`, as { ts, session_id, key }, or null when the log holds none.
// `unread` says which read failed when the log could not be read at all, so the caller keeps the stop instead of
// taking an empty log for an answer.
export function scopeDecision(project, config, at, { log = readLog } = {}) {
  let rows;
  try {
    ({ rows } = log(project, config));
  } catch (error) {
    return { made: null, unread: `the dispatch log could not be read (${error.message}), so no scope decision could be read: the stop stands` };
  }
  const row = rows.filter((each) => isObject(each) && each.event === 'decision_made'
    && each.domain === SCOPE_DOMAIN && each.class === SCOPE_CLASS
    && typeof each.ts === 'string' && each.ts >= at).at(-1);
  return { made: row ? { ts: row.ts, session_id: row.session_id ?? null, key: row.key ?? null } : null, unread: null };
}

// The loops § Proportion stops on, of those the signals found (`evidence.looping`): a finding back at a spot already
// fixed, never one that never left. A loop counts only where an itemized round between the two reported no twin of the
// finding, so that round found the spot fixed and a later one found it again. A finding every round in between still
// reported is open work the review has not closed yet, not a spiral; a round in between with no itemized list cannot
// say either way, so it stops nothing.
export function returnedLoops(rounds, loops = []) {
  const itemized = (Array.isArray(rounds) ? rounds : []).filter((round) => Array.isArray(round.findings));
  return loops.filter((loop) => itemized.some((round) => round.round > loop.earlier_round && round.round < loop.round
    && !round.findings.some((each) => twinMatch(loop, each))));
}

// § Proportion's reading of the round history for a round that would be `fix_required`, as the result's `proportion`,
// or null when there is nothing to read yet (fewer than MIN_ROUNDS rounds). `stop: true` means the round stops as
// `scope_decision`; every other reading goes on as `fix_required`. The reading is kept on the record as `state.scope`,
// this machine's alone, so the next call matches the decision to the same stop rather than raising a fresh one.
// `s` is the step context: its state, round history, project, config, pull request, and head.
export function proportionOf(s, { now = () => new Date().toISOString(), decision = scopeDecision } = {}) {
  const { state, planHistory, project, config, head, n, repoArg = '' } = s;
  // A step that stopped before it planned the rounds has no history to read, and reaches no `fix_required` today.
  if (typeof planHistory !== 'function') return null;
  if (!Array.isArray(state.rounds) || state.rounds.length < MIN_ROUNDS) return null;
  const history = planHistory();
  const read = signals(history);
  const returned = returnedLoops(history.rounds, read.evidence.looping);
  const stops = { looping: read.looping === true && returned.length > 0, bloating: read.bloating === true };
  const reading = {
    signals: Object.fromEntries([...STOPPING, ...REPORTED].sort().map((name) => [name, read[name]])),
    unknown: read.unknown,
    reasons: read.reasons,
    evidence: { ...read.evidence, ...(returned.length ? { returned } : {}) },
    stopping: STOPPING.filter((name) => stops[name]),
  };
  if (!reading.stopping.length) return reading;
  // Nothing can log the row the stop clears on, so a stop here would never clear.
  if (config?.telemetry?.enabled === false) {
    return { ...reading, not_enforced: 'config.json `telemetry.enabled` is false, so no `decision_made` row can be logged and the stop could never clear: the round goes on' };
  }
  const kept = isObject(state.scope) ? state.scope : null;
  if (isObject(kept?.cleared)) return { ...reading, cleared: kept.cleared };
  const at = typeof kept?.at === 'string' ? kept.at : now();
  const { made, unread } = decision(project, config, at);
  state.scope = { at, head, round: state.rounds.length, stopping: reading.stopping, ...(made ? { cleared: made } : {}) };
  if (made) return { ...reading, cleared: made };
  return {
    ...reading,
    stop: true,
    at,
    ...(unread ? { decision_unread: unread } : {}),
    record: SCOPE_RESOLVE,
    then: `aidrian pr review ${n}${repoArg}`,
  };
}
