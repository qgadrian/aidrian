// § Proportion's signals (skills/orchestration/references/review-rules.md § Proportion), reported on every round of
// `aidrian pr review` that is `fix_required` from round 2 on, as the result's `proportion`. They stop nothing: the
// status and its exit stay `fix_required`, and whether the rest of the findings are worth their cost stays the
// session's `scope` decision, made as § Proportion says. The reading only puts the evidence in front of it each round.
//
//   - The signals are the extension judge's (lib/review/extension.mjs signals), read from the same round history
//     (buildHistory), on every round, not only at the round cap.
//   - `raised` names § Proportion's two conditions this round meets: `bloating`, the fixes past half of the code the
//     pull request first added, § Proportion's threshold alone (pastHalf), and `looping`, but only for a finding back at a spot already fixed (returnedLoops),
//     § Proportion's own words: one an itemized round between its two sightings reported as gone. A finding every
//     round still reports is open work the review has not closed; the signal is reported and `raised` leaves it out.
//     `converging` and `drifting` are reported beside them and never raised.
//
// docs/review.md#the-proportion-signals describes it.

import { signals } from './extension.mjs';
import { twinMatch } from './findings.mjs';

// The signals § Proportion's stop names, and those reported beside them.
export const RAISED = Object.freeze(['looping', 'bloating']);
export const REPORTED = Object.freeze(['converging', 'drifting']);

// Below two rounds there is nothing to judge: no finding can have come back after a fix, and the only "fix" measured
// would be the change under review itself. The signals need two itemized rounds for `looping` of their own, and ignore
// a finding still present on the same head.
const MIN_ROUNDS = 2;

// The loops § Proportion names, of those the signals found (`evidence.looping`): a finding back at a spot already
// fixed, never one that never left. A loop counts only where an itemized round between the two reported no twin of the
// finding, so that round found the spot fixed and a later one found it again. A finding every round in between still
// reported is open work the review has not closed yet, not a spiral; a round in between with no itemized list cannot
// say either way, so it does not count. A loop the signals paired by title alone (twinMatch `title`) names no spot:
// two findings with one title in different files are no return, so only an `id`, `place`, or `body` pairing counts:
// a `body` pairing is in one file, so it names a spot as `place` does.
export function returnedLoops(rounds, loops = []) {
  const itemized = (Array.isArray(rounds) ? rounds : []).filter((round) => Array.isArray(round.findings));
  return loops.filter((loop) => loop.match !== 'title' && itemized.some((round) => round.round > loop.earlier_round && round.round < loop.round
    && !round.findings.some((each) => twinMatch(loop, each))));
}

// § Proportion's own threshold: the fixes past half of the code the pull request first added. The extension judge's
// `bloating` also needs BLOAT_MIN_LINES, its floor for the cap; `raised` keeps to the rule the session follows, so the
// two never disagree on a small change. Unmeasured growth raises nothing.
// RESIDUAL: a fix interval whose head this machine cannot read is left out of the total (extension.mjs signals), so a
// partial history can keep `bloating` down; the signal is advisory, and the PR body's Accepted residuals names it.
const pastHalf = (bloat) => Number.isInteger(bloat?.fix_added) && Number.isInteger(bloat?.original_added)
  && bloat.fix_added * 2 > bloat.original_added;

// § Proportion's reading of the round history for a `fix_required` round, as the result's `proportion`, or null when
// there is nothing to read yet (fewer than MIN_ROUNDS rounds). `s` is the step context: its state and round history.
export function proportionOf(s) {
  const { state, planHistory } = s;
  // A step that stopped before it planned the rounds has no history to read, and reaches no `fix_required` today.
  if (typeof planHistory !== 'function') return null;
  if (!Array.isArray(state.rounds) || state.rounds.length < MIN_ROUNDS) return null;
  const history = planHistory();
  const read = signals(history);
  const returned = returnedLoops(history.rounds, read.evidence.looping);
  const raised = { looping: read.looping === true && returned.length > 0, bloating: pastHalf(read.evidence.bloating) };
  // The judge's `limit` is its own threshold; `scope_limit` is § Proportion's, the one `raised` reads, and a round past it
  // that the judge's floor kept down still gets its reason.
  const bloat = read.evidence.bloating;
  const scoped = bloat ? { bloating: { ...bloat, scope_limit: Math.floor(bloat.original_added / 2) } } : {};
  const reasons = raised.bloating && read.bloating !== true
    ? [...read.reasons, `bloating: the fixes added ${bloat.fix_added} lines of code, past half of the ${bloat.original_added} the pull request first added`]
    : read.reasons;
  return {
    signals: Object.fromEntries([...RAISED, ...REPORTED].sort().map((name) => [name, read[name]])),
    unknown: read.unknown,
    reasons,
    evidence: { ...read.evidence, ...scoped, ...(returned.length ? { returned } : {}) },
    raised: RAISED.filter((name) => raised[name]),
  };
}
