// `aidrian pr review [PR]`: run a pull request's review plan one step at a time. Every call plans the review for the
// pull request's head, reads what has happened so far, does the next thing it can do itself (run an exec reviewer, ask
// the review bot), and returns the next action. Calling it again is always safe. The review skill is a loop around it:
//
//   running         a split review ran some of its slices: call again for the rest
//   dispatch        run the listed agent passes, then record each with `aidrian pr attest <PR> --pass <id> ...`
//   fix_required    fix or disposition the listed findings and unsigned invariants, push, call again
//   human_required  a flow needs the Human's sign-off: `aidrian pr signoff <PR> --flow <id>`
//   received        every stage passed on this head; none_needed: the plan has nothing to review
//   unsatisfied     the plan requires a reviewer this machine cannot run; nothing ran
//   incomplete      a reviewer failed on this head and may be retried; stuck: it failed 3 times, the Human decides
//   too_large       the change is past what one review covers; the Human decides how to split it
//   checks_pending  a flow's required checks have not all finished on this head: call again later
//   timed_out, round_limit   as `aidrian pr await-review`
//   blocked_quota   a reviewer is out of quota: ask the Human `question`; the option picked runs its `run`, such as
//                   `--quota-fallback agent:critic` (lib/review/quota.mjs), or nothing
//   extension_check  at the round cap: run the listed judge, then record its verdict with `aidrian pr extend`
//   extension_ask    the judge says one more round; ask the Human, then `aidrian pr extend <PR> --human approve|deny`
//
// A two-parent merge from the base branch onto the head whose review last came back `received` is not reviewed again:
// when it changes nothing git's own merge would not, it carries that review to its head (`received`, with
// `carried_from` and `carried_base`), with no reviewer and no round, and answers no owed review; otherwise the round
// reviews only the changes the merge commit itself made, `git show --remerge-diff` (lib/review/diff.mjs baseMergeOf).
// A merge where the base branch, up to its current tip, changes how the project is reviewed (baseReviewMoved), and a
// merge git cannot read this way, are reviewed as before, and the plan's reasons say why. At the round cap, a head
// that only merged the base since the last round, the pull request's own diff the same (diff.mjs baseCatchUp), takes
// the cap as it stood (`round_limit` with `carried_from`), with no reviewer and no extra-round check (capReached).
//
// docs/review.md describes the plan, the stages, and the record.
//
// This file is the public entry and the step's outcome: what every result holds, records, and publishes. A step plans
// in lib/review/step.mjs and runs its stages in lib/review/stages.mjs, both on one step context `s`, which carries the
// outcome writers below. The record commands live in lib/review/record.mjs; this file re-exports them.

import { isObject } from '../fs.mjs';
import { forgeFor } from '../forges/index.mjs';
import { withGitFacts, withoutGitFacts } from '../git.mjs';
import { sessionIdentity } from '../hosts/index.mjs';
import { lastBotRoundOpen } from '../pr-await-review.mjs';
import { repoFlag, repoName } from '../remotes.mjs';
import { isAncestor } from './diff.mjs';
import { blocks, isFindingId, isOutside, LATE_ACCEPTED, normalizeFindings, notedPlan, recordingId, TABLE_ACCEPTED } from './findings.mjs';
import { isPrivate, residualRows } from './publish.mjs';
import { mergeDeletes, removedPosts } from './delete.mjs';
import { engineLists, postInline } from './inline.mjs';
import { answerThreads } from './replies.mjs';
import { loadTable } from '../finding-disposition.mjs';
import { dedupe } from './split.mjs';
import { runExec } from './reviewers.mjs';
import { where } from './settled.mjs';
import { countedFor, humanMerge, noteAnswers } from './settled-bot.mjs';
import { atCap, grantedRounds, raiseAsk, retireChecks } from './extension.mjs';
import { settleCaptures } from './dispatch.mjs';
import { answerPending, CAPPED, emptyState, mergeIndex, mergePending, noteOutcome, prunePasses, readLocalState, sameCommit, stateFromComment, summaryBody, summaryComment, writeSummary, writeLocalState } from './state.mjs';
import * as quota from './quota.mjs';
import { ghImage } from './visual.mjs';
import { prepareStep } from './step.mjs';
import { overflowBase, overflowSplit, proportionOf } from './proportion.mjs';
import { capFlows, runStages } from './stages.mjs';

export { DEPENDENCY_DIRS, stderrTail } from './base-worktree.mjs';
export { reviewInForce } from './in-force.mjs';
export { recordAccept, recordOverrule, recordPass, recordSignoff, recordStageSignoff, remoteReading, remoteState } from './record.mjs';
export { MAX_LINES } from './step.mjs';
export { MAX_ATTEMPTS } from './stages.mjs';

export const EXIT = Object.freeze({
  dispatch: 0, running: 0, fix_required: 0, received: 0, none_needed: 0, human_required: 9,
  timed_out: 2, checks_pending: 2, blocked_quota: 3, round_limit: 4, unsatisfied: 6, incomplete: 7, stuck: 8, too_large: 8,
  extension_check: 10, extension_ask: 11,
});

// The whole step. `deps` replaces the forge, the image upload, the engine check, the reviewers, the bot wait, and the
// disposition table in tests.
// A step that throws after it marked its head `running`, such as a plan command that fails or a bot wait that errs,
// leaves `error` as the head's outcome, so the merge guard keeps refusing the head.
// The whole step, that write included, reads a checkout's roots, prefix, and remote URLs once (lib/git.mjs withGitFacts),
// apart from the bot wait.
export function reviewStep(opts, deps = {}) {
  return withGitFacts(async () => {
    const run = { pr: null, head: null, repo: null };
    try {
      return await stepOnce(opts, deps, run);
    } catch (error) {
      if (error.reviewPersistence) throw error;
      if (run.pr !== null) {
        const state = readLocalState(deps.project, run.pr, run.repo) ?? emptyState(run.pr, run.repo);
        writeLocalState(deps.project, noteOutcome(state, { status: 'error', head: run.head, reason: error.message }), { repo: run.repo });
      }
      throw error;
    }
  });
}

// One step on the context `s`: the deps, then what lib/review/step.mjs reads and plans, and the outcome writers.
// The bot wait, which may last minutes, runs outside the step's git facts (withoutGitFacts), so it and every read after it
// ask git again.
async function stepOnce(opts, { project, config, env = process.env, forge = forgeFor(undefined), image = (repo, files) => ghImage(repo, files, forge), exec = runExec, awaitBot = null, codex, captureSpawn, dispositionTable = loadTable() } = {}, run) {
  const wait = async (...args) => (awaitBot ?? (await import('../pr-await-review.mjs')).awaitReview)(...args);
  const s = { opts, project, config, env, forge, image, exec, awaitBot: (...args) => withoutGitFacts(() => wait(...args)), codex, captureSpawn, dispositionTable, run };
  Object.assign(s, {
    settle: (result) => settle(s, result),
    finish: (status, extra) => finish(s, status, extra),
    capReached: (extra) => capReached(s, extra),
    proportionStop: (extra, options) => proportionStop(s, extra, options),
    proportionCap: (extra) => proportionCap(s, extra),
    quotaStop: (pass, stage, reason, extra) => quotaStop(s, pass, stage, reason, extra),
    closeOut: (result) => closeOut(s, result),
    publishSummary: (result, write) => publishSummary(s, result, write),
  });
  const ended = await prepareStep(s);
  const result = ended ?? await runStages(s);
  if (s.independence) result.independence = s.independence();
  return withPosts(s, result);
}

// What every result after the read of the marked posts says of them (lib/review/inline.mjs): the delete's outcome,
// whether ids were minted, and the two lists of the engine's posts that pr-review-loop reads, mapped by the record the
// step ends with, or all unmapped when it stopped before it had one; or, when they could not be read, why, and neither
// list.
function withPosts(s, result) {
  if (s.deletes) result.comment_deletes = s.deletes;
  if (s.unminted) result.ids_unminted = s.unminted;
  if (s.marked?.items) Object.assign(result, engineLists(s.marked.items, s.state ?? null));
  else if (s.marked) result.engine_comments_unread = s.marked.error;
  return result;
}

// The most characters of a finding's body a round keeps, as its `excerpt`: what the looping signal compares (findings.mjs
// sameBody). It holds a finding's claim and remedy, and keeps a 50-finding round's added size at 30 KB or less before
// compression. It is never the round finding's `body`: a reader that wants the whole finding, such as the stand-in's
// residual (residual-filed.mjs residualsAt), takes a round finding's body first, and the cut would pass for the report.
const ROUND_BODY = 600;

// The current round's open findings, kept on its entry in the record, so the check at the cap can read each round's
// findings after the passes have moved on to later heads.
function noteFindings({ state, head }, extra) {
  const round = state.rounds.at(-1);
  if (!round || round.head !== head || !(Array.isArray(extra.open) || Array.isArray(extra.flows))) return;
  const violated = (extra.flows ?? []).flatMap((flow) => (flow.violated ?? []).map((id) => ({ title: `flow ${flow.flow}: invariant ${id} violated`, file: null, line: null, severity: null })));
  const passes = extra.open ?? [];
  // Only what still blocks: an itemized list (attest --findings-file, an exec reviewer) keeps its fixed and accepted
  // findings too, and a fixed finding read as open would come back as a loop in the next round. A mistake that a
  // slice and the cross-cutting pass both report is one finding, as findings_merged lists it. A pass recorded with
  // counts only adds its count, and the bot's one held finding when its pass lists none that blocks.
  const itemized = passes.filter((each) => Array.isArray(each.findings));
  const merged = dedupe(itemized.map((each) => [each.pass, each.findings.filter(blocks)]));
  const counted = passes.filter((each) => !Array.isArray(each.findings)).reduce((total, each) => total + (each.open ?? 0), 0);
  const held = itemized.filter((each) => each.holds_finding === true && !each.findings.some(blocks)).length;
  round.open = merged.length + counted + held + violated.length;
  // A pass whose count is a floor makes the round's count one too (stages.mjs recordBot).
  if (passes.some((each) => each.floor === true)) round.floor = true;
  else delete round.floor;
  round.findings = itemized.length === passes.length && !held
    ? [...merged.map((each) => ({
      ...(isFindingId(each.id) ? { id: each.id, mint: each.mint, ...(Array.isArray(each.aliases) && each.aliases.length ? { aliases: each.aliases } : {}) } : {}),
      title: each.title ?? null, file: each.file ?? null, line: Number.isInteger(each.line) ? each.line : null, severity: each.severity ?? null,
      ...(each.security === true ? { security: true } : {}), pass: each.sources?.[0] ?? null,
      ...(typeof each.body === 'string' && each.body !== '' ? { excerpt: each.body.slice(0, ROUND_BODY) } : {}),
    })), ...violated].slice(0, 50)
    : null;
}

// The most open findings a cause keeps one by one.
const CAUSE_ITEMS = 50;

// What stopped the review at the round cap on `head`, kept on the outcome (state.mjs noteOutcome) for a judge's waiver
// (waiver.mjs capProblem), which takes it only when open findings of this machine's reviewers are the whole cause:
// { head, reviewed, items, counted, itemized, unrun, waiting, unsigned, flows, tests_removed, checks_failing, bot, human }.
// `reviewed` is the head the last round reviewed. When it is `head`, the items are the open findings of every pass with
// a result for it, each with its pass's stage and reviewer, `unrun` the passes of this machine with none, `waiting` the
// remote passes with none, and `flows`
// every flow of the plan whose invariants are not all held, whichever stage answers for it (evidence.mjs flowStatus).
// That whole cause is kept on the round too (`round.cap`). A head past the cap with a result a pass uses, as one
// `aidrian pr attest` recorded there, is judged the same way, by its own results, and its cause replaces the last
// round's; it is `past_cap`, with `unsigned: null`, since the step read no evidence beyond the reviewers there. When the last round reviewed another head and no pass has a result for `head` (a fix pushed that no round
// reviewed), the cause is that round's kept one, its flows as `unsigned`; a round with none kept, or with the cause of
// a head past the cap, gives `unsigned: null`, which refuses until a round reviews a head. `counted` is the open count, `itemized` whether every one of them is listed;
// `tests_removed` and `checks_failing` this step's evidence stops and flow tests deleted with no sign-off on `head`;
// `bot` that the review bot's own round limit stopped it; `human` the flows the Human signs off with no sign-off kept
// on `head`; `takeover` the stages the Human chose to review in place of an out-of-quota reviewer on `head` and has not
// signed off (quota.mjs), which no stand-in and no verdict decides.
function capCause(s, extra) {
  const { state, head, plan, map, resultFor, keptSignoffs, removedTests = [], flowStatus } = s;
  const round = state.rounds.at(-1) ?? null;
  const takeover = quota.unsignedTakeovers(state, head);
  const tests = [...new Set([...(extra.tests_removed ?? []), ...removedTests.filter((each) => state.signoffs?.[each.flow]?.head !== head)].map((each) => each.flow))];
  const human = plan.flows.filter((flow) => flow.signoff === 'human' && state.signoffs?.[flow.id]?.head !== head && !keptSignoffs?.has(flow.id)).map((flow) => flow.id);
  const bot = extra.bot !== undefined;
  const passes = plan.stages.flatMap((stage) => stage.passes.map((pass) => ({ pass, stage: stage.name })));
  // A head that holds a result the step uses, as one `aidrian pr attest` recorded past the cap, is judged by its own
  // results, never by the kept cause of a round on another head. Past the cap the step stops before the evidence
  // beyond the reviewers, such as the flows' checks, is read, so that cause is `past_cap`, which no waiver passes.
  const pastCap = round?.head !== head;
  const onHead = !pastCap || passes.some(({ pass }) => sameCommit(resultFor(pass)?.head, head));
  if (!onHead) {
    let kept = isObject(round?.cap) && round.cap.head === round.head ? round.cap : null;
    // A round an older plugin kept no cause for, its `cap` missing altogether (a cause of another head, as `past_cap`
    // leaves, is never rebuilt): this same function gives it, on that round's own head, from the results the passes
    // recorded there alone, and keeps it on the round. A pass with none there is `unrun`. The record holds none of that
    // round's evidence beyond its reviewers (its flow checks, the bot's limit, its sign-offs), so the cause is
    // `reconstructed`, which no waiver passes, and every flow of the plan reads unsigned.
    if (round && round.cap === undefined && typeof round.head === 'string') {
      const onRound = (pass) => (isObject(state.passes?.[pass.id]) && sameCommit(state.passes[pass.id].head, round.head) ? state.passes[pass.id] : null);
      if (passes.some(({ pass }) => onRound(pass))) {
        kept = capCause({ state, plan, map, head: round.head, resultFor: onRound }, {});
        kept.reconstructed = true;
      }
    }
    if (!kept) return { head, reviewed: round?.head ?? null, items: [], counted: null, itemized: false, unrun: [], unsigned: null, flows: [], tests_removed: tests, checks_failing: 0, bot, human, takeover };
    return {
      ...kept, head, reviewed: kept.head, unsigned: [...(kept.flows ?? [])], flows: [],
      tests_removed: [...new Set([...(kept.tests_removed ?? []), ...tests])], bot: kept.bot === true || bot, human: [...new Set([...(kept.human ?? []), ...human])],
      takeover: [...new Set([...(Array.isArray(kept.takeover) ? kept.takeover : []), ...takeover])],
    };
  }
  const securityPass = (id) => state.planNote?.passes?.[id]?.security === true || state.dispatched?.[id]?.security === true;
  const item = (finding, pass, stage, reviewer) => ({
    ...(isFindingId(finding?.id) ? { id: finding.id } : {}), severity: typeof finding?.severity === 'string' ? finding.severity : null,
    ...(finding?.security === true || securityPass(pass) ? { security: true } : {}), pass, stage, reviewer: reviewer ?? null,
  });
  const open = passes.map(({ pass, stage }) => ({ pass, stage, result: resultFor(pass) })).filter(({ result }) => result?.open > 0);
  const listed = open.map(({ pass, stage, result }) => ({ open: result.open, list: Array.isArray(result.list) ? result.list.filter(blocks).map((finding) => item(finding, pass.id, stage, pass.reviewer)) : null }));
  const items = listed.flatMap((each) => each.list ?? []);
  const cause = {
    head, reviewed: head, items: items.slice(0, CAUSE_ITEMS), counted: listed.reduce((total, each) => total + each.open, 0),
    itemized: listed.every((each) => each.list !== null && each.list.length >= each.open) && items.length <= CAUSE_ITEMS,
    unrun: passes.filter(({ pass }) => map[pass.reviewer]?.kind !== 'remote' && !resultFor(pass)).map(({ pass }) => pass.id),
    // The remote passes with no result on `head` yet, such as the review bot asked early and awaited last.
    waiting: passes.filter(({ pass }) => map[pass.reviewer]?.kind === 'remote' && !resultFor(pass)).map(({ pass }) => pass.id),
    unsigned: pastCap ? null : [],
    ...(pastCap ? { past_cap: true } : {}),
    // Every flow whose invariants are not all held, not only the flows of the stage the cap was judged at.
    flows: [...new Set([...(extra.flows ?? []).map((flow) => flow.flow), ...plan.flows.filter((flow) => typeof flowStatus !== 'function' || !flowStatus(flow).signed).map((flow) => flow.id)])],
    tests_removed: tests,
    checks_failing: Array.isArray(extra.checks_failing) ? extra.checks_failing.length : 0,
    bot,
    human,
    takeover,
  };
  // A later cap on a head no round reviewed reads this round's whole cause. The cause of a head past the cap replaces
  // it, its head not the round's, so a later head no pass reviewed has no cause to inherit: it refuses.
  if (round) round.cap = cause;
  return cause;
}

// The round cap: round_limit, unless the base branch's github.extraRounds lets the check at the cap run
// (lib/review/extension.mjs), which may return extension_check or extension_ask instead. A round_limit and an
// extension_check carry the cap's cause (capCause) to the outcome. Full autonomy's closing round, granted on a head no
// round reviewed, runs the stages again with the cap one past the rounds so far: no round had opened on the head, so no
// pass had run, and the round opens in this same step.
function capReached(s, extra) {
  const { state, head, policy, closing, n, repo, info, planHistory, extensionLog, repoArg = '', opts } = s;
  noteFindings(s, extra);
  // The result prints every violated verdict that counts on this head. The round keeps the stopping stage's alone,
  // as every round before it does, so the check at the cap compares like with like.
  const flows = capFlows(s, extra.flows);
  // A head that only caught up with the base since the last round (step.mjs `catchUp`): the cap carries to it as it
  // stood, with the last round's cause, and no extra-round check runs: one still waiting for its judge or the Human is
  // retired in the same write (extension.mjs retireChecks). The Human may still raise the cap.
  if (s.catchUp && !sameCommit(state.rounds.at(-1)?.head, head)) {
    retireChecks(state, { source: 'plan', head, log: extensionLog });
    const { raise } = raiseAsk({ pr: n, repo, source: 'plan', round: state.rounds.length, granted: grantedRounds(state, 'plan', policy, null, closing), withBot: Boolean(opts?.withBot) });
    return finish(s, 'round_limit', { ...extra, carried_from: s.catchUp.from, carried_base: s.catchUp.base, ...(raise ? { raise } : {}), cap: capCause(s, extra) }, flows);
  }
  // The bot's cap may be what stopped the step: the question then raises past the bot's rounds, with the bot.
  const botRounds = Number.isInteger(extra?.bot?.codex_rounds) ? extra.bot.codex_rounds : null;
  const decision = atCap({
    state, source: 'plan', round: state.rounds.length, head, policy, pr: n, repo, repoArg, goal: { title: info.title ?? null, body: info.body ?? null },
    raise: { withBot: Boolean(opts?.withBot), ...(botRounds === null ? {} : { round: botRounds }) },
    command: `aidrian pr review ${n}${repoArg}`,
    history: planHistory,
    lastReviewed: () => state.rounds.at(-1)?.head ?? null,
    log: extensionLog,
    closing,
  });
  const { status, ...carried } = decision;
  if (status === 'granted') {
    s.maxRounds = state.rounds.length + 1;
    return runStages(s);
  }
  const cause = capCause(s, extra);
  // A check waiting for its judge keeps the cause too: a judge's `land` (`aidrian pr extend --verdict land`) stops the
  // check, and the cap then stands with this cause, as the next step would return it.
  return finish(s, status, { ...extra, ...carried, ...(CAPPED.has(status) ? { cap: cause } : {}) }, flows);
}

// The proportion stop (lib/review/proportion.mjs): whether the open work of a stage, `extra.open`, with the overflow
// earlier stages of this step passed on (`s.overflow`), is all overflow the stop files, so the step passes the stage on
// to the next. It holds only from round 2, where § Proportion raised `bloating` or `looping` this round, under the
// stop's consent (`s.consent`, full autonomy or the team's github.autoMerge.allow, read last since it reads the forge),
// with no flow left unsigned and no stage the Human took over from an out-of-quota reviewer still unsigned
// (`advance` false), and for a finding every copy of which on record is medium or lower and no security finding
// (round-cap-filed.mjs ceilingProblem), as the round cap's floor reads it. When it holds, `s.overflow` takes the
// stage's open work and `s.proportionRead` the reading. Under the consent, `s.proportionSplit` keeps the split of every
// finding open so far, rebuilt on each call, so a `fix_required` result names both halves for the session (withStop);
// with a declined consent, or no raised reading, it keeps none. Where the stop cannot prove a filing would take the
// overflow, a consent read that failed, no review bot set, or a stage the Human took over, the split puts every finding
// in `fix` and says why as `unfiled`: the fix route, never a stop. Exported for its tests.
export async function proportionStop(s, extra, { advance = true } = {}) {
  const { state, map } = s;
  s.proportionSplit = null;
  const open = [...(s.overflow ?? []), ...(Array.isArray(extra.open) ? extra.open : [])];
  if (!open.length) return false;
  if (typeof s.planHistory !== 'function' || !Array.isArray(state.rounds) || state.rounds.length < 2) return false;
  // The reading counts this round's findings, as finish reads them after noteFindings; finish notes them again.
  noteFindings(s, { ...extra, open });
  const history = s.planHistory();
  const reading = proportionOf(s, history);
  if (!reading?.raised.length) return false;
  const securityPass = (id) => state.planNote?.passes?.[id]?.security === true || state.dispatched?.[id]?.security === true;
  const split = overflowSplit(open, overflowBase(history), { remote: (entry) => map?.[entry.reviewer]?.kind === 'remote', securityPass });
  // A finding a round once called high, or one marked security by a copy on record, is fixed, as the round cap's floor
  // would refuse to file it.
  const { ceilingProblem } = await import('./round-cap-filed.mjs');
  const peaked = split.overflow.filter((id) => ceilingProblem(state, id));
  const splitNow = { overflow: split.overflow.filter((id) => !peaked.includes(id)), fix: [...split.fix, ...peaked], unnamed: split.unnamed };
  // The consent is read last, as it reads the forge (extension.mjs stopConsent): a team that declined it files
  // nothing, reports no split, and § Proportion's scope decision stands as before. A read that failed, or a review bot
  // that is not set, keeps the fix route and says why (`unfiled`).
  const consent = typeof s.consent === 'function' ? s.consent() : null;
  if (!consent?.on && !consent?.unfiled) return false;
  if (consent.unfiled) return unfiledSplit(s, splitNow, consent.unfiled);
  // A stage the Human took over is never passed on, and no step prints its sign-off while a finding is open there: the
  // stop cannot file, so every finding is to fix, as before the stop.
  if (!advance) return unfiledSplit(s, splitNow, TAKEN_OVER);
  s.proportionSplit = splitNow;
  if ((extra.flows ?? []).length) return false;
  if (!splitNow.overflow.length || splitNow.fix.length || splitNow.unnamed) return false;
  s.overflow = open;
  s.proportionRead = reading;
  return true;
}

// Why the stop files nothing where a stage the Human took over from an out-of-quota reviewer is still unsigned.
export const TAKEN_OVER = 'a stage the Human took over from an out-of-quota reviewer is not signed off, so the stop cannot pass it on';

// The stop's split where it cannot file: every finding to fix, the fix route as before the stop, with `why` as `unfiled`.
function unfiledSplit(s, split, why) {
  s.proportionSplit = { overflow: [], fix: [...split.overflow, ...split.fix], unnamed: split.unnamed, unfiled: why };
  return false;
}

// The proportion stop's end: every stage passed but the overflow it passed on, so the review stops on this head as at
// the round cap, `round_limit` with the cap's cause marked `proportion`, before `github.maxReviewRounds`. No
// extra-round check runs and no raise is asked: the stop's question is settled by filing the overflow
// (`aidrian pr file-findings`), and a push opens the next round as before the cap. The round keeps the cause unmarked,
// so no later cap inherits the mark. The record it would leave is first held to the round cap floor's own reading
// (round-cap-filed.mjs fileableAtCap): where that floor could not file it, as when a slice and the cross-cutting pass
// name one mistake by two ids or the cause cannot list every finding, the round stays `fix_required`, every finding
// to fix, and `proportion.stop.unfiled` says why. So it stays where the consent or the review bot's verdict on the head,
// both read from the forge by the filing's own one read, under the policies its trail gives (extension.mjs stopConsent
// botBlocks), refuses the filing and no wait would clear it.
async function proportionCap(s, extra) {
  const { state, head } = s;
  noteFindings(s, extra);
  const round = state.rounds.at(-1);
  const kept = round && Object.hasOwn(round, 'cap') ? { cap: round.cap } : null;
  const cause = { ...capCause(s, extra), proportion: true };
  // The bot reviews the Human asked for that this step's answers close are closed first, as finish closes them, so
  // the trial reads the record the step leaves, never one that still owes them.
  answerRequests(s);
  const { fileableAtCap } = await import('./round-cap-filed.mjs');
  const trial = fileableAtCap({ ...state, outcome: { ...(state.outcome ?? {}), status: 'round_limit', head, cap: cause } }, head);
  // The review bot's verdict on the head, as the filing reads it: one no wait clears refuses the filing, so the fix
  // route stays; one still pending keeps the stop, whose merge gate waits for it.
  let blocked = trial.ok ? null : trial.why;
  blocked ??= typeof s.consent?.botBlocks === 'function' ? s.consent.botBlocks(head) : 'the review bot\'s verdict cannot be read';
  if (blocked) {
    if (round) {
      if (kept) round.cap = kept.cap;
      else delete round.cap;
    }
    unfiledSplit(s, s.proportionSplit ?? { overflow: [], fix: [], unnamed: 0 }, blocked);
    return finish(s, 'fix_required', extra);
  }
  const reading = s.proportionRead;
  return finish(s, 'round_limit', {
    ...extra,
    proportion_stop: { raised: reading.raised, reasons: reading.reasons, overflow: s.proportionSplit.overflow },
    cap: cause,
  });
}

// A reviewer out of quota: the stop goes on the record for this head, and the Human is asked what replaces it, unless
// the plan requires an independent model, which no fallback gives.
function quotaStop(s, pass, stage, reason, extra = {}) {
  const { opts, state, head, plan, passes, map, n } = s;
  const stop = quota.recordStop(state, { head, stage, pass, reason, settings: s.settings?.digest ?? null });
  const refused = quota.refusal(plan, stop, passes, map);
  return finish(s, 'blocked_quota', { reason, pass: pass.id, ...extra, ...(refused ? { fallback_refused: refused } : quota.question({ pr: n, stop, withBot: opts.withBot, repo: s.repo, repoArg: s.repoArg ?? '' })) });
}

// The one writer of every return after the record is read, but `held`, which must write nothing: the step's outcome
// goes into this machine's record, for the merge guard (lib/rules/github/merge-review.mjs). Only `finish` also
// publishes the record to the pull request.
function settle(s, result) {
  const { project, root, repo, n, state, deletes } = s;
  // A gate review recorded while the step ran is on disk only: merge it in before a finished outcome answers it. So is
  // what another write on this machine closed or mapped in the finding index. The write takes in the rest another
  // command recorded meanwhile, such as a pass `aidrian pr attest` recorded (state.mjs writeState), never mapping again
  // a post this step deleted.
  const local = readLocalState(project, n, repo);
  const removed = removedPosts(deletes);
  state.pending = mergePending(local?.pending, state.pending);
  mergeIndex(state, local, removed);
  // The outcome is set from the very read the write merges (state.mjs writeState): a pass result or an extension check
  // another command recorded while the step ran is one the step decided without, so its outcome is not saved, and the
  // step asks to run again, which decides from the record with it.
  // So is a `received` whose passes block again once the write normalizes the record (findings.mjs normalizeFindings):
  // a security mark merged in from the posted copy (mergePosted), from this machine's record (mergeIndex above, or
  // takeRecorded), or kept in a record a clean merge carries, can make a finding it accepted block, and raise its pass's
  // `open` count. Both merge gates trust a finished outcome, so the step saves the retry, whose next step decides on
  // the marked record.
  // A `received` whose tail could not read the posted record again (closeOut) may stand on a copy another machine's mark
  // made stale: it is saved as the retry too.
  // Every outcome keeps the review settings the step planned under (step.mjs prepareStep), a carried one included.
  const decide = (taken) => {
    if (s.rereadError && result.status === 'received') retryInstead(result, [], `${s.rereadError}: run the step again`);
    else if (taken.length && !UNDECIDED.has(result.status)) retryInstead(result, taken);
    else if (result.status === 'received') {
      const holding = blockingPasses(s, state);
      if (holding.length) retryInstead(result, holding);
    }
    noteOutcome(state, { ...result, settings: s.settings }, (a, b) => isAncestor(root, a, b), repo);
  };
  writeLocalState(project, state, { repo, removed, decide, settleExtensions: true });
  return result;
}

// The ids of the passes that count for this head whose result, in the normalized record, holds a finding that blocks:
// the step's own plan when it planned one (`passes`), else the record's noted plan, or every pass it holds, as the clean
// merge's carry check reads them (step.mjs). Each is judged by the record's own count, never through `resultFor`: a
// result reused from an earlier head that a mark raised above 0 is no result `resultFor` reuses, so it would count as
// holding nothing, and the next step runs that pass again anyway. A result of the plan's pass on other files is not
// that pass's, as `resultFor` reads it.
function blockingPasses(s, state) {
  const planned = Array.isArray(s.passes) ? s.passes : (notedPlan(state) ?? Object.keys(state.passes ?? {}).map((id) => ({ id })));
  return planned.filter((pass) => {
    const result = state.passes?.[pass.id];
    return result?.open > 0 && (typeof s.sameFiles !== 'function' || s.sameFiles(pass, result));
  }).map((pass) => pass.id);
}

// The statuses the step returns without deciding on the passes' results: nothing recorded meanwhile changes them.
const UNDECIDED = new Set(['running', 'incomplete', 'unsatisfied', 'too_large', 'stuck', 'error']);
// What a result keeps when it becomes the retry: where the step stood, and what it already posted.
const KEPT = ['pr', 'repo', 'head', 'base', 'depth', 'round', 'max_rounds', 'engine', 'inline_review', 'replies', 'summary_error'];

// `result`, in place, as the step's retry once another command recorded `taken` while it ran, pass results by their ids
// and `extensions` for the extension checks (state.mjs takeRecorded): `incomplete` with `retry_recommended`, so no merge
// counts it as finished and no owed review is answered by it. `reason`, when given, replaces the default one.
export function retryInstead(result, taken, reason = null) {
  const kept = Object.fromEntries(KEPT.filter((key) => result[key] !== undefined).map((key) => [key, result[key]]));
  for (const key of Object.keys(result)) delete result[key];
  return Object.assign(result, kept, {
    status: 'incomplete', reason: reason ?? `another command recorded ${taken.join(', ')} while the step ran, which the step decided without: run the step again`,
    retry_recommended: true, ...(taken.length ? { recorded_meanwhile: taken } : {}),
  });
}

// Every bot answer that counts for this head, fresh or reused, answers the reviews the Human asked for
// (`aidrian pr request`), recorded while the step ran included. A reused answer counts with the head the
// bot answered on, also after an attest named a later one.
function answerRequests({ project, root, repo, n, state, passes, map, resultFor }) {
  const answers = passes.filter((pass) => map[pass.reviewer]?.kind === 'remote').map(resultFor).filter((result) => result?.bot);
  if (!answers.length) return;
  state.pending = mergePending(readLocalState(project, n, repo)?.pending, state.pending);
  for (const result of answers) answerPending(state, 'request', { head: result.bot.of ?? result.head, by: result.reviewer, repo, isAncestor: (a, b) => isAncestor(root, a, b) });
}

// The residuals the step accepted on the passes that count for this head, for the body's Accepted residuals, each
// finding once, by its id, or by its title and file where it has none: the late-round ones, and those the table accepted
// on the reviewer's own axes (findings.mjs execReading), except a table one that blocks again, such as one a security
// twin marked since, or that the table rates acceptable_as_is, which needs no line. A repeat the reviewer returned as already ruled, or a ruling the pass carries,
// has left `list`: it keeps the record's `accepted_by` (lib/review/settled.mjs), and is named by the title and at the
// severity the record accepted. finish passes the rows through the text decision (publish.mjs residualRows).
const residualRow = (finding) => finding?.accepted_by === LATE_ACCEPTED
  || (finding?.accepted_by === TABLE_ACCEPTED && finding.disposition !== 'acceptable_as_is' && !blocks(finding));
export function lateResiduals(passes, resultFor) {
  const seen = new Set();
  return passes.flatMap((pass) => {
    const result = resultFor(pass);
    return ['list', 'ruled', 'carried'].flatMap((key) => (Array.isArray(result?.[key]) ? result[key] : []))
      .filter(residualRow)
      // A hold an attest kept beside a listing of the same finding that blocks is one to fix, no residual.
      .filter(({ attested, id }) => !(attested && result.list?.some((each) => each.id === id && blocks(each))))
      // A ruling names the finding it repeats, so its row and that finding's are one.
      .map(({ id, ruled_id: named, title, file, line, severity, already_ruled: ruled, settled_severity: cap }) => ({ pass: pass.id, ...([named, id].some(isFindingId) ? { id: [named, id].find(isFindingId) } : {}), title: ruled ?? title, file, line, severity: cap ?? severity }));
  }).filter((row) => {
    const key = row.id ?? where(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Each finding of a pass that counts for this head that lies outside the pull request's own change (findings.mjs
// scopeFindings), as { pass, id, title, file, line, severity }: every result `finish` returns holds the list, [] when
// there is none.
export const preExisting = (passes, resultFor) => passes.flatMap((pass) => {
  const list = resultFor(pass)?.list;
  return (Array.isArray(list) ? list : []).filter(isOutside).map((finding) => ({
    pass: pass.id, ...(isFindingId(finding.id) ? { id: finding.id } : {}), title: finding.title ?? null, file: finding.file,
    ...(Number.isInteger(finding.line) ? { line: finding.line } : {}), severity: finding.severity ?? null,
  }));
});

// What another machine's write of the posted record closed, marked, or mapped in the finding index while this step ran,
// read again from the pull request just before this step posts or saves a finished outcome, whether inline posting is
// on or off (closeOut; state.mjs mergeIndex): no finding gets a second thread because a write that mapped its first was
// lost, and no security mark is lost to a publish of this step's older copy. A copy that is not private by the step's
// reading is never built on (readRecord): from it the merge takes only what a restart from it would, the security marks
// of this machine's own findings, by id and mint mark, and the forge's ids of their posts, which hold no text; never a
// closed state. A read that fails merges nothing and sets `s.rereadError`: the step then publishes no summary, which
// keeps the posted record, and saves no `received` (settle).
function mergePosted(s) {
  if (!s.onPr) return;
  const own = isPrivate(s.post().reading);
  let comments;
  try {
    comments = s.forge.conversationComments(s.repo, s.n);
  } catch (error) {
    s.rereadError = `the posted review record could not be read again before the publish (${error.message}): the summary comment was left as it was`;
    return;
  }
  const posted = stateFromComment(summaryComment(comments)?.body, s.n);
  if (posted) mergeIndex(s.state, posted, removedPosts(s.deletes), { closed: own, strict: !own });
}

// The one tail of every step that saves a finished outcome, `finish` and step.mjs's clean-merge carry, onto `result`:
// the posted index read again (mergePosted), the delete sweep over the record that read gives, for a security mark it
// or the step set after the first sweep (step.mjs sweep), skipping every comment the first one dealt with, and the
// record normalized as the write will (findings.mjs normalizeFindings), so a finding a mark opened again is answered as
// open, never as accepted. Then, on the pull request, a step that hands findings back posts its new blocking ones as one
// review on the head (`open`, review.publish.inline), and every step answers each closed finding's thread that still
// lacks its reply or its resolve (review.publish.replies), whatever its status, so one a step could not answer is tried
// again by the next; `replies.unanswered` names those.
function closeOut(s, result, open = null) {
  mergePosted(s);
  if (typeof s.sweep === 'function') s.deletes = mergeDeletes(s.deletes, s.sweep(s.state, s.onPr ? 'posted' : 'local', s.deletes));
  normalizeFindings(s.state);
  if (!s.onPr) return result;
  const inline = Array.isArray(open) ? postInline(s, open) : null;
  if (inline) result.inline_review = inline;
  const replies = answerThreads(s);
  if (replies) result.replies = replies;
  return result;
}

// The summary comment's write, `write()`, after closeOut: none when the posted record could not be read again, so a
// stale copy never replaces it. Either error is the result's `summary_error`.
function publishSummary(s, result, write) {
  let error = s.rereadError ?? null;
  if (!error) {
    try {
      error = write() ?? null;
    } catch (thrown) {
      error = thrown.message;
    }
  }
  if (error) result.summary_error = error;
  return result;
}

// A `fix_required` reading with § Proportion raised, and the stop's split of the round's open work (proportionStop) read
// on this step, carries it as `stop`: `overflow`, the ids the stop files once nothing else is open, and `fix`, the ids
// the session fixes first, with `unnamed`, the open findings of no id it fixes too.
function withStop(s, reading) {
  if (!reading?.raised.length || !s.proportionSplit) return reading;
  return { ...reading, stop: s.proportionSplit };
}

// `flows` is the list the result prints, when it holds more than the round keeps (capReached).
function finish(s, status, extra, flows = extra.flows) {
  const { forge, repo, n, head, base, onPr, summary, state, plan, passes, resultFor, fallbacks, keptSignoffs, maxRounds, flowStatus, disputesOf, outsideClosed, approvalPath, approvals } = s;
  answerRequests(s);
  noteFindings(s, extra);
  // § Proportion's signals (lib/review/proportion.mjs), read after noteFindings, so this round's own findings are in
  // the history. Every `fix_required` round from round 2 on carries them; they change neither the status nor its exit.
  const proportion = status === 'fix_required' ? withStop(s, proportionOf(s)) : null;
  // `round_kept`: a quiet push kept the round (lib/review/stages.mjs), the head it moved from and why.
  const result = { status, pr: n, repo, head, base, depth: plan.depth, round: state.rounds.length, ...(s.roundKept ? { round_kept: s.roundKept } : {}), max_rounds: maxRounds, engine: plan.engine, ...extra, ...(proportion ? { proportion } : {}), ...(flows ? { flows } : {}) };
  // A security mark this step set itself (an exec pass's findings, the plan note, the ids given late, each through the
  // twin rule) is deleted for by the tail's sweep, before anything posts or the record is written.
  closeOut(s, result, extra.open);
  // The residual rows the session copies into the pull request body pass the text decision: a finding whose text it
  // withholds is named by its id, and its row anchors nothing.
  const late = lateResiduals(passes, resultFor);
  if (late.length) {
    const { rows, withheld } = residualRows(late, state, s.post());
    result.residuals = rows;
    if (withheld) result.withheld = withheld;
  }
  // Every result on a head whose review a fallback replaced says so.
  if (fallbacks.length) result.quota_fallback = fallbacks.map((stop) => ({ stage: stop.stage, replaces: stop.reviewer, choice: stop.choice, signed_off_by: stop.signoff?.by ?? null, note: quota.describe(stop) }));
  // The bot's answer the loop settled though its card still records an earlier finding (pr-await-review.mjs
  // latestBotSignal): the loop and merge trust differ on it, so every result that counts it says so.
  noteAnswers(state, head, resultFor);
  const merge = humanMerge(countedFor(state, head));
  if (merge) result.human_merge = merge;
  // Slice results of packings this head no longer makes count for nothing again: they leave the record. A pass of
  // this plan always stays.
  prunePasses(state, plan.slices, new Set(plan.stages.flatMap((stage) => stage.passes.map((pass) => pass.id))));
  for (const result of Object.values(state.passes)) result.recording ??= recordingId();
  // The disputes the Human may settle on this head: `aidrian pr signoff --overrule` refuses any other invariant.
  // `carried_from` is the head of the ruling that carried here and settles one (lib/review/evidence.mjs).
  state.disputes = { head, items: plan.flows.flatMap(disputesOf) };
  // The approvals that closed an invariant, kept for the summary, and the path's state when an invariant names
  // approvers: which switch is off, or why the approvals could not be read.
  state.outside = { head, ...outsideClosed() };
  // The invariants the reviewers left open on this head, before any outside evidence: `aidrian pr signoff --accept`
  // closes only an unverified one of these, and refuses a violated one.
  state.invariants = { head, items: plan.flows.flatMap((flow) => {
    const status = flowStatus(flow, { outside: false });
    return [...status.open.map((invariant) => ({ flow: flow.id, invariant, state: 'violated' })), ...status.unverified.map((invariant) => ({ flow: flow.id, invariant, state: 'unverified' }))];
  }) };
  if (approvalPath) result.approvals = { on: approvalPath.on, ...(approvalPath.off ? { off: approvalPath.off } : {}), ...(approvals().error ? { error: approvals().error } : {}), closed: state.outside.approvals };
  settle(s, result);
  // The findings the passes that count for this head hold outside the pull request's own change: reported, never counted.
  result.pre_existing = preExisting(passes, resultFor);
  if (s.ownPathsError) result.pre_existing_error = s.ownPathsError;
  // A visual pass with its result on a head whose capture failed: the captures comment stops asking to wait for it.
  settleCaptures(s);
  if (onPr) {
    const body = summaryBody(state, { ...plan, flows: plan.flows.map((flow) => ({ ...flow, signed: flowStatus(flow).signed, humanSigned: keptSignoffs.has(flow.id) })) }, result.status, { ...s.post(), diffPaths: new Set((s.changes ?? []).map((change) => change.file)) });
    publishSummary(s, result, () => {
      writeSummary(summary, (id) => forge.editComment(repo, id, body), () => forge.postComment(repo, n, body));
    });
  }
  result.plan = { depth: plan.depth, reasons: plan.reasons, flows: plan.flows.map((flow) => flow.id), stages: plan.stages.map((stage) => ({ name: stage.name, passes: stage.passes.map((pass) => pass.id) })) };
  return result;
}

// Whether a round_limit's cap cause (capCause) still shows work, so the review-rounds lesson is worth recording: no cause
// or an unknown count is open, and only a last round with nothing counted, failing, removed, no flow left unheld or
// carried unsigned, and no unclean bot goes quiet. A `reconstructed` cause lists every flow unsigned by construction,
// with no flow evidence of its round, so its `unsigned` says nothing either way.
export const capStillOpen = ({ cap, bot } = {}) => !isObject(cap) || cap.counted !== 0 || cap.checks_failing > 0
  || (cap.tests_removed?.length ?? 0) > 0 || (cap.flows?.length ?? 0) > 0
  || (cap.reconstructed !== true && (cap.unsigned?.length ?? 0) > 0) || (cap.bot === true && lastBotRoundOpen(bot?.signal));

// The CLI body of `aidrian pr review [PR] [--with-bot] [--max-rounds N] [--timeout-sec S] [--quota-fallback agent:NAME|human] [--repo OWNER/NAME]`:
// prints the step's JSON, returns its exit code. `--repo` names the repository of PR, which then must be given, in place
// of the forge's default: a checkout whose remotes name several repositories needs it for an approved raise.
export async function runReview(args, config, project, deps = {}) {
  try {
    const opts = { pr: null, repo: null, maxRounds: undefined, timeoutSec: undefined, withBot: false, quotaFallback: null };
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      const value = () => {
        const next = args[++i];
        if (next === undefined) throw new Error(`${a} needs a value`);
        return next;
      };
      if (a === '--with-bot') opts.withBot = true;
      else if (a === '--max-rounds') opts.maxRounds = Number(value());
      else if (a === '--timeout-sec') opts.timeoutSec = Number(value());
      else if (a === '--quota-fallback') opts.quotaFallback = quota.parseChoice(value());
      else if (a === '--repo') {
        const given = value();
        opts.repo = repoName(given);
        if (!opts.repo || given.startsWith('--')) throw new Error(`--repo ${given} is not OWNER/NAME`);
      }
      else if (a.startsWith('--')) throw new Error(`unknown argument: ${a}`);
      else if (opts.pr === null) opts.pr = a.replace(/^#/u, '');
      else throw new Error(`unexpected argument: ${a}`);
    }
    if (opts.maxRounds !== undefined && !(Number.isInteger(opts.maxRounds) && opts.maxRounds >= 1)) throw new Error('--max-rounds must be an integer >= 1');
    if (opts.timeoutSec !== undefined && !(Number.isFinite(opts.timeoutSec) && opts.timeoutSec >= 0)) throw new Error('--timeout-sec must be >= 0');
    if (opts.repo !== null && opts.pr === null) throw new Error('--repo needs the pull request number');
    // With --repo, the pull request is a number of that repository: a URL of another one would be read from it while the
    // rules and the record take --repo, so it is refused before any forge read.
    if (opts.repo !== null && !/^\d+$/u.test(opts.pr)) {
      const url = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)\/?$/u.exec(opts.pr);
      if (!url || repoName(url[1]) !== opts.repo) throw new Error(`--repo ${opts.repo} takes a pull request number, or a URL of a pull request of ${opts.repo}, not ${opts.pr}`);
      opts.pr = url[2];
    }
    const result = await reviewStep(opts, { project, config, ...deps });
    // At the cap, the unattended waiver's gate, so a session runs no gate command of its own, and the judge it may
    // dispatch, which `aidrian pr extend --verdict land` records (docs/config.md#unattended-waiver).
    if (CAPPED.has(result.status)) {
      const { offerWaiver } = await import('./waiver-stand.mjs');
      const { offerLand } = await import('./extension.mjs');
      offerLand(result, offerWaiver(result, project, config, { ...(deps.forge ? { forge: deps.forge } : {}), ...(deps.gate ?? {}) }), repoFlag(project, result.repo));
    }
    // A proportion stop is no bot round limit: it comes before the cap, the bot's or the plan's (proportion.mjs).
    if (result.status === 'round_limit' && !result.proportion_stop && capStillOpen(result)) {
      const { recordSignal, roundLimitSignal } = await import('../lesson-signals.mjs');
      recordSignal(project, roundLimitSignal({ repo: result.repo, pr: result.pr, maxRounds: result.max_rounds, rounds: result.round, ...sessionIdentity(deps.env ?? process.env) }), { config });
    }
    // The step the command names, as a row, before it is printed: a completion artifact cannot record work never
    // started, which is the whole point of the row (lib/dispatch-owed.mjs). A failure to write one is a missed
    // reminder, never a lost result, so the step still prints exactly as it would with no row at all. `console.log`
    // can throw on a closed pipe, as under `| head`, so a row may stand for a step no session read: one reminder that
    // asks for a recheck, bounded by the continuation record, and named in the pull request body.
    if (result.status === 'dispatch') await mintOwed(result, project, config, deps.env ?? process.env);
    console.log(JSON.stringify(result, null, 2));
    return EXIT[result.status] ?? 1;
  } catch (error) {
    console.error(`aidrian pr review: ${error.message}`);
    return 1;
  }
}

// Appends the `dispatch_owed` row of a printed dispatch step, or writes none: with telemetry off, where the host names
// no session to join the closing `dispatch` row to, or where the append itself fails. The row carries the result's own
// repository, pull request and head, and whether the session's main thread ran the command, never the host's name for
// an agent (lib/dispatch-owed.mjs owedRow). On a host whose adapter answers no agent name, every row is minted
// main-thread, and what keeps a subagent's step from the root session is that its shell carries its own session id:
// owedRow's comment states what a host that breaks that has to do.
async function mintOwed(result, project, config, env) {
  try {
    const { appendEvent, stamp } = await import('../dispatch-log.mjs');
    const { owedRow } = await import('../dispatch-owed.mjs');
    const { session, agent } = sessionIdentity(env);
    if (typeof session !== 'string' || session === '') return;
    appendEvent(project, config, owedRow({ ts: stamp(Date.now()), session, mainThread: agent === null || agent === undefined,
      repo: result.repo, pr: result.pr, head: result.head }));
  } catch {
    // A row the state folder refuses costs the session one reminder, never its review step.
  }
}
