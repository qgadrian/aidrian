// § Proportion's signals (skills/orchestration/references/review-rules.md § Proportion), reported on every round of
// `aidrian pr review` that is `fix_required` from round 2 on, as the result's `proportion`. The reading stops nothing
// by itself: with full autonomy off, the status and its exit stay `fix_required`, and whether the rest of the findings
// are worth their cost stays the session's `scope` decision, made as § Proportion says. Under full autonomy the
// proportion stop below acts on it.
//
//   - The signals are the extension judge's (lib/review/extension.mjs signals), read from the same round history
//     (buildHistory), on every round, not only at the round cap.
//   - `raised` names § Proportion's two conditions this round meets: `bloating`, the fixes past half of the code the
//     pull request first added, § Proportion's threshold alone (pastHalf), and `looping`, but only for a finding back at a spot already fixed (returnedLoops),
//     § Proportion's own words: one an itemized round between its two sightings reported as gone. A finding every
//     round still reports is open work the review has not closed; the signal is reported and `raised` leaves it out.
//     `converging` and `drifting` are reported beside them and never raised.
//
// The proportion stop (docs/review.md#the-proportion-stop) acts on `raised` under full autonomy, and nowhere else:
//
//   - `overflowSplit` splits a round's open work into `overflow`, the findings the stop files, and `fix`, what the
//     session still fixes. A finding is overflow only when it is listed with its id, sits in a file outside the files
//     the pull request first changed, is `medium` or lower, and is no security finding and not the review bot's. A high
//     or critical finding, a security one, a finding with no file or no id, the review bot's findings, and a pass whose
//     open findings are counted and not listed are all `fix`: they are fixed, or go to the Human, never filed here.
//   - the review step (stages.mjs) passes a stage whose every open finding is overflow on to the next stage, so every
//     pass reviews the head, the review bot's included, and ends where every other stage passed with `round_limit`
//     on that head, its cap marked `proportion` (run.mjs proportionCap). Anything else still open keeps `fix_required`,
//     with the overflow in its `open` list and `proportion.stop` naming both halves.
//   - The stop never merges. From there the round cap's floor, `aidrian pr file-findings` (round-cap-filed.mjs), files
//     the overflow as one follow-up issue with every check it makes at the round cap, full autonomy and the review
//     bot's pass of the exact head among them. No judge's waiver takes a proportion cap (waiver.mjs capProblem).
//
// The stop bounds the cost by filing, never by the claim that fixes inside the original files stay small: bloating
// counts every fix line, in any file, so the fixes after the stop run under the round cap like any other.
//
// docs/review.md#the-proportion-signals describes it.

import { signals } from './extension.mjs';
import { blocks, isFindingId, noHigher, twinMatch } from './findings.mjs';

// The highest severity of a finding the stop files: the round cap floor's (round-cap-filed.mjs FILED_CEILING), fixed,
// with no setting that moves it.
export const OVERFLOW_CEILING = 'medium';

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
// `history`, when given, is the round history the caller read already (planHistory's answer), so git is read once.
export function proportionOf(s, history = null) {
  const { state, planHistory } = s;
  // A step that stopped before it planned the rounds has no history to read, and reaches no `fix_required` today.
  if (typeof planHistory !== 'function') return null;
  if (!Array.isArray(state.rounds) || state.rounds.length < MIN_ROUNDS) return null;
  history ??= planHistory();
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

// The files a finding must sit outside to be overflow, from the round history's `stopFiles()` (buildHistory): every file
// the pull request changed at its first round, the files review.ignore lists included, and the new path of a first
// file a fix renamed whole. Null, so the stop files nothing, when git cannot tell any of it; when a fix removed a line
// from a first file, or replaced one with another file, since its code may then have moved anywhere, into a file that
// exists already too, and no reading of git's can say where; or when the first head was not the whole change: the
// files the pull request changes now outside that set outnumber the first files, as when round 1 reviewed a part of
// the change and the rest was pushed after. The stop bounds what the fixes added, never the change's own first scope.
export function overflowBase(history) {
  const { firstAll = null, nowAll = null, fixed = null } = (typeof history?.stopFiles === 'function' ? history.stopFiles() : null) ?? {};
  if (!Array.isArray(firstAll) || !firstAll.length || !Array.isArray(nowAll) || !Array.isArray(fixed)) return null;
  const first = new Set(firstAll);
  const base = new Set(firstAll);
  for (const change of fixed) {
    if (typeof change?.from !== 'string' || typeof change.to !== 'string') return null;
    if (!first.has(change.from) && !first.has(change.to)) continue;
    // A binary first file counts no lines (`removed` null): what it lost cannot be told. A deleted first file lost its
    // text, an empty one included, which loses no line.
    if (change.removed !== 0 || change.deleted !== false) return null;
    if (change.from !== change.to) {
      // A file renamed onto a first file's path: that file's own text is gone.
      if (!first.has(change.from) || first.has(change.to)) return null;
      base.add(change.to);
    }
  }
  const outside = nowAll.filter((file) => !base.has(file)).length;
  return outside > firstAll.length ? null : [...base];
}

// A round's open work, `open` as a `fix_required` result lists it ({ pass, reviewer, open, findings, holds_finding,
// threads_open, floor }), split for the proportion stop: { overflow, fix, unnamed }. `overflow` holds the ids of the
// findings the stop may file, `fix` the ids of those it may not, and `unnamed` the count of open findings of `fix` with no
// id, a counted pass's among them. `originalFiles` are the files the pull request first changed (buildHistory); none
// known files nothing. `remote(entry)` says whether a pass is the review bot's, `securityPass(id)` whether it is a
// security pass: every open finding of either stays to fix.
export function overflowSplit(open, originalFiles, { remote = () => false, securityPass = () => false } = {}) {
  const original = Array.isArray(originalFiles) ? new Set(originalFiles) : null;
  const split = { overflow: [], fix: [], unnamed: 0 };
  for (const entry of Array.isArray(open) ? open : []) {
    const listed = Array.isArray(entry?.findings) ? entry.findings.filter(blocks) : null;
    const count = Number.isInteger(entry?.open) ? entry.open : 0;
    // The bot's pass, a pass whose answer holds a finding of its own, one with open threads, and one whose count is a
    // floor all hold more than they list: none of it is filed.
    const held = remote(entry) || securityPass(entry?.pass) || entry?.holds_finding === true || entry?.threads_open === true || entry?.floor === true;
    if (listed === null || listed.length < count) split.unnamed += count - (listed?.length ?? 0);
    for (const finding of listed ?? []) {
      const named = isFindingId(finding.id);
      const files = !held && named && original !== null && typeof finding.file === 'string' && finding.file !== '' && !original.has(finding.file)
        && finding.security !== true && noHigher(finding.severity, OVERFLOW_CEILING);
      if (files) split.overflow.push(finding.id);
      else if (named) split.fix.push(finding.id);
      else split.unnamed += 1;
    }
  }
  return split;
}
