// The commands that write one entry into a pull request's review record: `aidrian pr attest` and the forms of
// `aidrian pr signoff`, and the pull request's comments they read the record from. lib/review/run.mjs re-exports each.

import { forgeFor } from '../forges/index.mjs';
import { overruleRefusal } from './approvals.mjs';
import { isObject } from '../fs.mjs';
import { withGitFacts, withoutGitFacts } from '../git.mjs';
import { signoffHost } from '../remotes.mjs';
import { holdsMerge, listOf, notedPlan, parseFindings, recordFindings } from './findings.mjs';
import { answersFor, parseVerdicts } from './flows.mjs';
import { completedRulingAnswers, completedRulingSupport } from './evidence.mjs';
import { closingRange, readReading } from './dispatch.mjs';
import { releaseHolds } from './holds.mjs';
import { recordHumanSignoff, signoffCompanion } from './signoff-store.mjs';
import { gitPaths } from './publish.mjs';
import * as quota from './quota.mjs';
import { countedFor } from './settled-bot.mjs';
import { FINISHED, heldMessage, noteOutcome, otherRecordMessage, otherRecordRepo, readRecord, sameCommit, settingsDigest, SHA_FULL, unchangedReview, writeLocalState } from './state.mjs';

// The record to change, as readRecord gives it: the newer of this machine's and the one in the pull request's
// comments (`remote`, as remoteState read them), so a write never builds on a stale copy. A held comment newer than
// this machine's record is refused, never started over. `reading` is the forge's reading of the pull request, or a
// function that reads it (remoteReading): on one that is not private, a newer copy gives a restart or a hold, never a
// record to build on.
// A record of another repository with this number is refused (state.mjs otherRecordRepo): no entry lands on it.
// A reading function, which may wait on the forge, runs outside the call's git facts (lib/git.mjs withoutGitFacts), so
// the write after it reads them again; it is still called only when readRecord needs it.
function current(project, pr, repo, remote, reading) {
  const read = typeof reading === 'function' ? () => withoutGitFacts(reading) : reading;
  const record = readRecord(project, pr, remote ?? [], repo, read);
  if (record.held !== undefined) throw new Error(heldMessage(pr, record.held, record.why, record.finding));
  const other = otherRecordRepo(record.state, repo);
  if (other) throw new Error(otherRecordMessage(pr, other, repo, 'this command records on'));
  return record.state;
}

// A write's locked final decision refuses evidence changed since this command read it.
const ifUnmoved = ({ pr, repo, flow, invariant, stage }) => unchangedReview(pr, (state) => ({
  rounds: state?.rounds,
  outcome: state?.outcome,
  plan: state?.planNote,
  signoffable: state?.signoffable,
  disputes: state?.disputes,
  invariants: state?.invariants,
  signoff: state?.signoffs?.[flow],
  rulings: state?.overrulings?.filter((entry) => entry.flow === flow && (!invariant || entry.invariant === invariant)),
  acceptances: state?.acceptances?.filter((entry) => entry.flow === flow && (!invariant || entry.invariant === invariant)),
  stops: stage ? state?.quotaStops?.filter((stop) => stop.stage === stage) : undefined,
  passes: Object.fromEntries(Object.entries(state?.passes ?? {}).filter(([, pass]) =>
    pass.verdicts?.some((verdict) => verdict.flow === flow && (!invariant || verdict.invariant === invariant)))),
}), `the review record of ${repo}#${pr} changed while this command ran, so nothing was recorded: run the command again`);

// The forge's reading of pull request `pr`, as a function readRecord calls only when it needs it: the same forge
// remoteState reads the comments through.
export const remoteReading = (repo, pr, forge = forgeFor(undefined)) => () => readReading(forge, repo, pr);

// The pull request's comments, where its summary comment carries the record, or null when they cannot be read
// (offline: the local record). With config.json `review.record: "local"` there is no summary comment, and the pull
// request is not read.
export function remoteState(repo, pr, forge = forgeFor(undefined), config = null) {
  if (config?.review.record === 'local') return null;
  try {
    return forge.conversationComments(repo, pr);
  } catch {
    return null;
  }
}

// `aidrian pr attest <PR> --pass <id> ...`: one pass's result, for this head, into the review record.
// With `findingsText` (--findings-file), the counts come from the findings one by one, and the disposition table
// decides which stay open (lib/review/findings.mjs). The result replaces the pass's counts and list, and keeps the waivers
// the record held (`ruled`, `carried`), which no count reads: only a pass that re-runs, or a listing of the finding as
// fixed, ends one (lib/review/settled.mjs). A finding that holds the merge for the Human stays in `carried` too
// (findings.mjs recordFindings), until a listing as fixed by its id releases it, or is refused whole (holds.mjs).
// The read and the write share one call's git facts (lib/git.mjs withGitFacts): each folder's roots, prefix, and remotes.
// `settings` is the digest of the review settings the pass's dispatch printed (settingsAnswered).
export function recordPass(project, args) {
  return withGitFacts(() => writePass(project, args));
}

function writePass(project, { pr, repo, pass, head, reviewer, findings, fixed, accepted = 0, verdictsText = null, findingsText = null, remote = null, reading = undefined, settings = null }) {
  const state = current(project, pr, repo, remote, reading);
  const seen = settingsAnswered(state, pass, pr, settings);
  const support = completedRulingSupport(state);
  const unmoved = support.size ? completedDecisionUnmoved(state) : () => {};
  // The record's round count, as the step reads an exec reviewer's findings (stages.mjs): a quiet push keeps it. A head
  // whose round no step opened yet reads the round before, and the step that opens it reads the pass again
  // (findings.mjs rereadAt).
  const itemized = findingsText === null ? null : parseFindings(findingsText, [], { round: state.rounds?.length || undefined });
  if (itemized) ({ findings, fixed, accepted } = itemized);
  if (fixed + accepted > findings) throw new Error('--fixed and --accepted together cannot exceed --findings');
  const verdicts = verdictsText === null ? [] : parseVerdicts(verdictsText);
  // An agent slice writes its report to the cross pass in the same file: { verdicts, contracts, cross_notes }.
  let report = {};
  try {
    const raw = verdictsText === null ? null : JSON.parse(verdictsText);
    const strings = (list) => (Array.isArray(list) ? list.filter((each) => typeof each === 'string').slice(0, 50) : []);
    if (raw && !Array.isArray(raw)) report = { contracts: strings(raw.contracts), cross_notes: strings(raw.cross_notes) };
  } catch {}
  const note = isObject(state.dispatched?.[pass]) ? state.dispatched[pass] : null;
  const released = releaseHolds(state, pass, head, itemized?.list ?? [], note?.listed);
  const before = state.passes[pass];
  // A release ends one finding, not the review of the head: what the pass judged there stays when the attest brings no
  // verdicts. A finished step counted the result of every pass of its plan for the head, one from an earlier head too.
  const counted = before?.head === head || (FINISHED.has(state.outcome?.status) && state.planNote?.current?.includes(pass));
  const judged = released.size && counted && verdictsText === null ? before : {};
  const judgments = Object.fromEntries(['files', 'verdicts', 'contracts', 'cross_notes'].filter((key) => judged[key] !== undefined).map((key) => [key, judged[key]]));
  const rulings = Object.fromEntries(['ruled', 'carried'].filter((key) => before?.[key]).map((key) => [key, listOf(before[key]).filter((finding) => isObject(finding) && !holdsMerge(finding))]));
  // What the review bot answered stays on its pass while it counts for the head: a session's word never replaces it, nor
  // takes it to another head. Only the bot ends its answer: a step asks it again, one that already finished there with
  // `--with-bot`. A fallback for the bot records under its own pass id (quota.mjs fallbackPassId).
  const standing = before?.bot && countedFor(state, head).includes(before);
  if (before?.bot && !standing) {
    const stepped = state.outcome?.head === head;
    const finished = stepped && FINISHED.has(state.outcome.status);
    const way = stepped && !finished ? `finish the review of that head first, with \`aidrian pr review ${pr}\`` : `run \`aidrian pr review ${pr}${finished ? ' --with-bot' : ''}\` on that head first`;
    throw new Error(`pass ${pass} holds the review bot's answer on ${String(before.bot.of ?? before.head).slice(0, 7)}, which does not count on ${head.slice(0, 7)}: ${way}`);
  }
  // `of` keeps the commit the bot answered on once the attest names a later head.
  const answered = standing ? { bot: sameCommit(before.head, head) ? before.bot : { of: before.head, ...before.bot } } : {};
  const files = note?.files ?? null;
  const result = { head, reviewer, files, findings, open: findings - fixed - accepted, verdicts, ...report, ...judgments, list: itemized?.list ?? (before?.head === head ? before.list : null), ...(itemized ? { itemized: true } : {}), ...rulings, ...answered };
  // Ids come from the one function that writes them (findings.mjs recordFindings). Attest mints one only into a record a
  // step has floored, for a pass that step dispatched: elsewhere a finding keeps the id of its match in the pass's prior
  // list, and the rest wait for the next step. A returned id counts only among the ids the dispatch note says the pass's
  // input listed; the head's plan is the one the plan note names. A finding listed as fixed closes on this head, its
  // range from the head that last held it open, else the merge base the plan note names, else the delta base.
  const mint = state.floored === true && typeof note?.stage === 'string';
  const base = (state.planNote?.head === head ? state.planNote.base : null) ?? note?.base ?? null;
  const recorded = recordFindings(state, pass, result, {
    mint, securityPass: note?.security === true, paths: gitPaths(project.root).at(head), listed: Array.isArray(note?.listed) ? note.listed : null,
    plan: notedPlan(state), stage: note?.stage ?? null, range: closingRange(project.root, base), released,
  });
  reopenOutcome(state, support);
  writeLocalState(project, state, {
    repo,
    decide: (...args) => {
      // A step that restarted the review while this command ran (run.mjs restartReview) judged the record under other
      // settings than the ones this result answers: it is written nowhere.
      if (settingsDigest(args[2]?.disk) !== seen) throw new Error(restartedMessage(pass, pr));
      reopenOutcome(state, support);
      unmoved(...args);
    },
  });
  return recorded;
}

const restartedMessage = (pass, pr) => `pass ${pass} was dispatched under other review settings than the ones this review plans under now: the review restarted when the base branch changed them, so this result counts for nothing and nothing was recorded. Run \`aidrian pr review ${pr}\`, and record the pass with the command its new dispatch prints`;

// The digest of the review settings the record judges its results under (`settingsSeen`, run.mjs settingsRestart), as
// the attest of pass `pass` answers it, or a throw. `settings` is the digest the pass's dispatch printed in its record
// command (dispatch.mjs dispatchFor `--settings`), which its dispatch note keeps as `settings` (stages.mjs). A result
// dispatched under other settings, whether the restart left no note or a newer dispatch of the same pass wrote one, is
// refused, and so is one with no digest where its note holds one: the command that dispatch printed carried it. An
// attest with no digest of a pass no dispatch of this release noted, such as one an older release dispatched or one
// recorded with no dispatch, is taken as before.
function settingsAnswered(state, pass, pr, settings) {
  const seen = settingsDigest(state);
  const noted = isObject(state.dispatched?.[pass]) && typeof state.dispatched[pass].settings === 'string' ? state.dispatched[pass].settings : null;
  if (settings === null ? noted !== null : settings !== seen || (noted !== null && noted !== settings)) throw new Error(restartedMessage(pass, pr));
  return seen;
}

// Independent passes can be merged and rechecked against the opening support. A different completion or plan
// cannot: takeRecorded does not reconcile that authority. A concurrent incomplete outcome is safe only when this
// write also reopens it from the effective evidence; otherwise refuse instead of restoring the finished outcome.
function completedDecisionUnmoved(state) {
  const outcome = structuredClone(state.outcome);
  return unchangedReview(state.pr, (s) => ({
    rounds: s?.rounds, plan: s?.planNote, disputes: s?.disputes, invariants: s?.invariants, rulings: s?.overrulings,
    outcome: state.outcome?.status === 'incomplete' && s?.outcome?.status === 'incomplete' && sameCommit(s.outcome.head, outcome.head) ? outcome : s?.outcome,
  }));
}

// A finished outcome (`received`, `none_needed`) holds no pass of its plan with a finding open, and auto-merge
// (pr-auto-merge.mjs reviewProblem) and the merge guard (rules/github/merge-review.mjs) trust it without reading a count.
// An attest after it that leaves a pass of the noted plan (findings.mjs notedPlan; every pass without a note) with `open`
// above 0, its own pass or another whose count a security twin raised (findings.mjs holdUnacceptable), notes the outcome
// as `incomplete` on the head it covered, so both wait until the next step judges that head again. A violated verdict
// does the same unless the completed step counted a ruling that still answers those exact recording identities.
// Rechecked after the locked merge, so an independent attest cannot restore a stale finished outcome.
function reopenOutcome(state, support) {
  const outcome = isObject(state.outcome) ? state.outcome : null;
  if (!outcome || !FINISHED.has(outcome.status) || typeof outcome.head !== 'string') return;
  const passes = isObject(state.passes) ? state.passes : {};
  const ids = notedPlan(state)?.map((pass) => pass.id) ?? Object.keys(passes);
  const holding = ids.filter((id) => passes[id]?.open > 0);
  if (holding.length) {
    const reason = `${holding.join(', ')} ${holding.length === 1 ? 'holds a finding' : 'hold findings'} that block${holding.length === 1 ? 's' : ''}, recorded after the review of ${outcome.head.slice(0, 7)} finished: run \`aidrian pr review\` again`;
    noteOutcome(state, { status: 'incomplete', head: outcome.head, reason });
    return;
  }
  for (const id of ids) {
    for (const verdict of listOf(passes[id]?.verdicts)) {
      if (verdict?.verdict !== 'violated' || completedRulingAnswers(state, { head: outcome.head, flow: verdict.flow, invariant: verdict.invariant }, support)) continue;
      const reason = `${id} reports flow ${verdict.flow}, invariant ${verdict.invariant} violated after the review of ${outcome.head.slice(0, 7)} finished: run \`aidrian pr review\` again`;
      noteOutcome(state, { status: 'incomplete', head: outcome.head, reason });
      return;
    }
  }
}

// `aidrian pr signoff <PR> --flow <id> --head <sha>`: the Human's sign-off of a flow on a head. An audit entry, not
// proof: the summary comment shows it, and who ran it. It is written to the sign-off store too (merge-trust.mjs), first,
// on `storeHead`, the full commit the Human's own command names (the typed head resolved in their checkout, or the
// forge's head for --last), never one the record names: a merge no Human asks for reads the store instead of the record,
// and a store it cannot write keeps the record unwritten as well. Only a session the Human attends can write the store.
// The flow is one the last review on that head left to the Human (`signoffable`), or one in `floor`, the flows a merge
// no Human asks for needs on that head by what the forge alone gives (merge-trust.mjs flowsFloor), so every sign-off such
// a merge asks for can be given. `select(state)` names the flow and head from the record itself, or throws, and then a
// record that moved since is refused before the store is written (ifUnmoved). Returns the sign-off with its flow.
// With `dryRun`, every refusal runs and nothing is written: `aidrian pr signoff --check`.
export function recordSignoff(project, { pr, repo, storeHead = null, storeUrl, floor = [], by, remote = null, reading = undefined, dryRun = false, select = null, ...named }) {
  const state = current(project, pr, repo, remote, reading);
  const { flow, head } = select?.(state) ?? named;
  const asked = state.signoffable;
  const onHead = Boolean(asked) && sameCommit(asked.head, head);
  const floored = floor.includes(flow);
  if (!onHead && !floored) throw new Error(`no review of ${repo}#${pr} ran on ${head.slice(0, 7)}: run \`aidrian pr review ${pr}\` on that head first, and sign off only a flow it names`);
  if (!floored && !asked.flows.includes(flow)) {
    const which = asked.flows.length ? `only ${asked.flows.join(', ')} can be` : 'no flow is';
    throw new Error(`flow ${flow} takes no Human sign-off on ${head.slice(0, 7)} of ${repo}#${pr}: ${which} signed off there. A sign-off never clears a violated invariant: fix the code, or, where reviewers disagree, settle it with the --overrule command the review prints`);
  }
  const full = storeHead ?? (SHA_FULL.test(head) ? head : null);
  if (full === null) throw new Error(`the sign-off store takes the full head commit the sign-off is for, not ${head}`);
  state.signoffs[flow] = { head, by, at: new Date().toISOString() };
  if (!dryRun) {
    writeLocalState(project, state, { repo, companions: [signoffCompanion(repo, pr)], decide: ifUnmoved({ pr, repo, flow }), beforeWrite: () => {
      recordHumanSignoff({ repo, pr, flow, head: full, by, host: signoffHost(storeUrl, repo, pr) });
    } });
  }
  return { flow, ...state.signoffs[flow] };
}

// `aidrian pr signoff <PR> --flow <id> --overrule <invariant> --head <sha> --reason <text>`: the Human settles a
// dispute on one head, where one reviewer answered violated and another answered holds or not_affected with evidence.
// The invariant then passes on that evidence. An audit entry, not proof, listed with the overrides in the summary.
export function recordOverrule(project, { pr, repo, flow, invariant, head, by, reason, remote = null, reading = undefined, dryRun = false }) {
  const state = current(project, pr, repo, remote, reading);
  if (!String(reason ?? '').trim()) throw new Error('--overrule needs --reason: say why the violated verdict is wrong');
  const disputes = state.disputes && sameCommit(state.disputes.head, head) ? state.disputes.items : null;
  if (!disputes) throw new Error(`no review of ${repo}#${pr} ran on ${head.slice(0, 7)}: run \`aidrian pr review ${pr}\` on that head first`);
  const dispute = disputes.find((each) => each.flow === flow && each.invariant === invariant);
  if (!dispute) throw new Error(overruleRefusal({ pr, repo, flow, invariant, head, invariants: state.invariants }));
  if (dispute.carried_from) throw new Error(`the ruling on invariant ${invariant} of flow ${flow} already stands on ${head.slice(0, 7)} of ${repo}#${pr}: it carried from ${String(dispute.carried_from).slice(0, 7)}, so nothing is left to settle. If a reviewer answered since, run \`aidrian pr review ${pr}\` again first`);
  // The ruling rests on what the step saw when it recorded the dispute (evidence.mjs disputesOf), and keeps both.
  const { answers, covered } = dispute;
  if (!answersFor(state, dispute, true)) throw new Error(`the violated verdicts on invariant ${invariant} of flow ${flow} are not the ones the review of ${head.slice(0, 7)} of ${repo}#${pr} listed: run \`aidrian pr review ${pr}\` again, then settle what it prints`);
  const entry = { flow, invariant, head, by, reason: reason.trim().slice(0, 300), at: new Date().toISOString(), ...(answers ? { answers, covered } : {}) };
  state.overrulings = [...(state.overrulings ?? []).filter((each) => !(each.flow === flow && each.invariant === invariant && sameCommit(each.head, head))), entry];
  state.overrides = [...state.overrides, `${by} overruled the violated verdict on ${flow}/${invariant} at ${head.slice(0, 7)}: ${entry.reason}`];
  if (!dryRun) writeLocalState(project, state, { repo, decide: ifUnmoved({ pr, repo, flow, invariant }) });
  return entry;
}

// `aidrian pr signoff <PR> --flow <id> --accept <invariant> --evidence <url> --reason <text> --head <sha>`: the Human
// closes, on one head, an invariant no reviewer could verify, on evidence outside the tool, such as a designer's
// approval of real screenshots. `evidence` is the URL of a comment, review, or review comment of this pull request, and
// `checkEvidence(url)` throws unless the forge finds it there. The acceptance never clears a violated invariant, and
// holds for that head only. An audit entry, not proof, listed apart from the verdicts in the summary.
export function recordAccept(project, { pr, repo, flow, invariant, head, by, reason, evidence, checkEvidence = null, remote = null, reading = undefined, dryRun = false }) {
  const state = current(project, pr, repo, remote, reading);
  if (!String(reason ?? '').trim()) throw new Error('--accept needs --reason: say what the outside evidence shows');
  const known = state.invariants && sameCommit(state.invariants.head, head) ? state.invariants.items : null;
  if (!known) throw new Error(`no review of ${repo}#${pr} ran on ${head.slice(0, 7)}: run \`aidrian pr review ${pr}\` on that head first, and accept only an invariant it lists as unverified`);
  const item = known.find((each) => each.flow === flow && each.invariant === invariant);
  if (item?.state === 'violated') throw new Error(`invariant ${invariant} of flow ${flow} is violated on ${head.slice(0, 7)} of ${repo}#${pr}: an acceptance never clears a violated invariant. Fix the code, or, where reviewers disagree, settle it with the --overrule command the review prints`);
  if (!item) throw new Error(`invariant ${invariant} of flow ${flow} is not unverified on ${head.slice(0, 7)} of ${repo}#${pr}: --accept closes only an invariant the review lists as unverified on that head`);
  if (typeof evidence !== 'string' || !/^https:\/\/\S+$/u.test(evidence)) throw new Error('--accept needs --evidence: the https URL of a comment, review, or review comment of this pull request');
  if (typeof checkEvidence !== 'function') throw new Error(`--evidence ${evidence} could not be checked`);
  const kind = checkEvidence(evidence);
  const entry = { flow, invariant, head, by, reason: reason.trim().slice(0, 300), evidence, kind, at: new Date().toISOString() };
  state.acceptances = [...(state.acceptances ?? []).filter((each) => !(each.flow === flow && each.invariant === invariant && sameCommit(each.head, head))), entry];
  if (!dryRun) writeLocalState(project, state, { repo, decide: ifUnmoved({ pr, repo, flow, invariant }) });
  return entry;
}

// `aidrian pr signoff <PR> --stage <name> --head <sha>`: the Human's sign-off of a stage they chose to review in place of
// a reviewer out of quota on that head (lib/review/quota.mjs). Like a flow's, an audit entry, not proof. It signs only a
// stage the Human chose to review, so it never skips a reviewer that has its quota.
export function recordStageSignoff(project, { pr, repo, stage, head, by, remote = null, reading = undefined, dryRun = false }) {
  const state = current(project, pr, repo, remote, reading);
  // One sign-off covers the stage: every reviewer of it the Human chose to replace on that head.
  const stops = (state.quotaStops ?? []).filter((each) => each.stage === stage && sameCommit(each.head, head) && each.choice === quota.HUMAN);
  if (!stops.length) throw new Error(`no Human review of the ${stage} stage is waiting on ${head.slice(0, 7)} of #${pr}: --stage signs off only a stage the Human chose to review after its reviewer ran out of quota`);
  const signoff = { by, at: new Date().toISOString() };
  for (const stop of stops) stop.signoff = signoff;
  if (!dryRun) writeLocalState(project, state, { repo, decide: ifUnmoved({ pr, repo, stage }) });
  return signoff;
}
