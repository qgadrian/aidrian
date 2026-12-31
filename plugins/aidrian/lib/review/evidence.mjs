// What closes a flow on the head a review step runs on: the reviewers' verdicts and captures, the Human's sign-offs,
// overrulings, and acceptances, and the approvals outside the tool. lib/review/step.mjs builds these for its step.

import { changedFiles, diffLines, isAncestor, mergeBase } from './diff.mjs';
import { answersFor, citationProblem, flowState, invariantEvidence, textOf, violatedRecordings } from './flows.mjs';
import { approvalsSwitch, hasApprovers, isJudgeRuling, readApprovals, settleSwitch } from './approvals.mjs';
import { contentFlows } from './content.mjs';
import { touchedCitations } from './cited.mjs';
import { baseReviewMoved } from './in-force.mjs';
import { classify, detectFlows, HARNESS_FLOW, pathPattern } from './plan.mjs';
import { viewSolo } from '../solo.mjs';
import { isObject } from '../fs.mjs';
import { FINISHED, sameCommit, SHA_FULL } from './state.mjs';
import { captureKeys, readManifest } from './visual.mjs';
import { runPlanCommand } from './base-worktree.mjs';
import { listOf } from './findings.mjs';

// Eligibility is decided by the live resolver, not inferred from what a result says it reviewed.
export function eligibleFlowResults(passes, flow, resolve) {
  return passes.filter((pass) => listOf(pass.flows).includes(flow)).flatMap((pass) => {
    const result = resolve(pass);
    return result ? [{ pass, result }] : [];
  });
}
const flowVerdicts = (rows, flow) => rows.flatMap(({ pass, result }) => listOf(result.verdicts)
  .filter((verdict) => verdict?.flow === flow)
  .map((verdict) => ({ ...verdict, at: result.head, reviewer: pass.reviewer, pass: pass.id, recordedReviewer: result.reviewer })));

// Only this receipt remembers the completing step's resultFor decisions, including reused earlier heads.
function validSupport(support) {
  if (!isObject(support) || support.version !== 1 || !Array.isArray(support.inputs) || !support.inputs.length ||
    !Array.isArray(support.backers) || !support.backers.length) return false;
  const inputs = support.inputs;
  if (!inputs.every((v) => isObject(v) && textOf(v.pass) !== null && textOf(v.reviewer) !== null &&
    typeof v.head === 'string' && SHA_FULL.test(v.head)) || new Set(inputs.map((v) => v.pass)).size !== inputs.length) return false;
  return support.backers.every((v) => isObject(v) && inputs.some((input) => input.pass === v.pass) &&
    ['holds', 'not_affected'].includes(v.verdict)) &&
    new Set(support.backers.map((v) => JSON.stringify([v.pass, v.verdict]))).size === support.backers.length;
}

// No git, citation validation or resultFor replay here. Every saved input and expected backer must still be available.
// The detached tuples include all nonempty independent support, not just the first tuple of one expected backer.
function rulingSupport(state, { flow, invariant }) {
  const support = listOf(state.disputes?.items).find((v) => v?.flow === flow && v.invariant === invariant)?.support;
  if (!validSupport(support)) return null;
  const passes = support.inputs.map((v) => ({ id: v.pass, reviewer: v.reviewer, head: v.head, flows: [flow] }));
  const rows = eligibleFlowResults(passes, flow, (pass) => {
    const result = state.passes?.[pass.id];
    return result?.head === pass.head && result.evidenceWithheld !== true && result.notesWithheld !== true ? result : null;
  });
  if (rows.length !== passes.length) return null;
  const verdicts = flowVerdicts(rows, flow);
  const { independent } = invariantEvidence(invariant, verdicts, (evidence) => textOf(evidence) === null ? 'unavailable' : null);
  for (const backer of support.backers) {
    const matching = verdicts.filter((v) => v.invariant === invariant && v.pass === backer.pass && v.verdict === backer.verdict);
    if (!matching.length || !matching.every((v) => independent.includes(v))) return null;
  }
  return new Set(independent.map((v) => JSON.stringify([v.pass, v.reviewer, v.recordedReviewer, v.at, v.verdict, v.evidence])));
}

function supportReceipt(rows, flow, invariant, check) {
  const { independent } = invariantEvidence(invariant, flowVerdicts(rows, flow), check);
  return {
    version: 1,
    inputs: rows.map(({ pass, result }) => ({ pass: pass.id, reviewer: pass.reviewer, head: result.head })),
    backers: [...new Map(independent.map((v) => [JSON.stringify([v.pass, v.verdict]), { pass: v.pass, verdict: v.verdict }])).values()],
  };
}

// Capture before recordFindings or releaseHolds mutates a pass. Only already-counted pairs establish this baseline.
export function completedRulingSupport(state) {
  return new Map(listOf(state.disputes?.items)
    .filter((pair) => isObject(pair) && countedRuling(state, { ...pair, head: state.outcome?.head }))
    .map((pair) => [JSON.stringify([pair.flow, pair.invariant]), rulingSupport(state, pair)]));
}

// Whether the completed step already counted a ruling for these exact recordings. Its head-bound snapshots,
// not a raw ruling or today's switches, establish authority. A carry is counted only where that step named it.
// Older snapshots lacking that evidence ask for another step; the live step's legacy interpretation stays unchanged.
export function completedRulingAnswers(state, pair, support) {
  if (!countedRuling(state, pair)) return false;
  const before = support?.get(JSON.stringify([pair.flow, pair.invariant]));
  const now = rulingSupport(state, pair);
  return Boolean(before?.size && now?.size && [...before].every((entry) => now.has(entry)));
}

function countedRuling(state, { head, flow, invariant }) {
  if (!FINISHED.has(state.outcome?.status) || !sameCommit(state.outcome?.head, head)) return false;
  const pair = (entry) => isObject(entry) && textOf(entry.flow) !== null && textOf(entry.invariant) !== null;
  const answers = (entry) => entry.answers === undefined ||
    (Array.isArray(entry.answers) && entry.answers.length > 0 && entry.answers.every((id) => textOf(id) !== null));
  const carried = (entry) => Object.hasOwn(entry, 'carried_from');
  const validDispute = (entry) => pair(entry) && answers(entry) &&
    (!carried(entry) || (typeof entry.carried_from === 'string' && SHA_FULL.test(entry.carried_from) && !sameCommit(entry.carried_from, head)));
  const validInvariant = (entry) => pair(entry) && ['violated', 'unverified'].includes(entry.state);
  for (const [snapshot, valid] of [[state.disputes, validDispute], [state.invariants, validInvariant]]) {
    if (!isObject(snapshot) || !sameCommit(snapshot.head, head) || !Array.isArray(snapshot.items) || !snapshot.items.every(valid)) return false;
  }
  const matches = (entry) => entry.flow === flow && entry.invariant === invariant;
  const dispute = state.disputes.items.find(matches);
  if (!dispute || state.invariants.items.some(matches)) return false;
  if (!carried(dispute) && !answersFor(state, dispute, false)) return false;
  const from = carried(dispute) ? dispute.carried_from : head;
  return Array.isArray(state.overrulings) && state.overrulings.some((ruling) =>
    pair(ruling) && answers(ruling) && matches(ruling) && sameCommit(ruling.head, from) &&
    answersFor(state, ruling, sameCommit(ruling.head, head)));
}

// The ids of the flows the change from an earlier head to `head` selects, read once a head, through the same selection
// as the plan: its globs, added-line patterns, content tracing, plan command, tests, and invariants doc. What the Human
// or a judge settled on that earlier head holds here only while it selects nothing of the flow.
// `harnessFiles` are the files that decide how the project is reviewed, as lib/review/step.mjs reads them.
export function selectionSince({ root, head, baseTip, cleanEnv, review, harnessFiles }) {
  const reselected = new Map();
  return async (from) => {
    if (reselected.has(from)) return reselected.get(from);
    const since = changedFiles(root, from, head);
    const lines = diffLines(root, from, head);
    const ids = new Set(detectFlows(review.flows, { sorted: classify(since, review), addedLines: lines.addedLines, removedFiles: lines.removedFiles }).map((flow) => flow.id));
    for (const flow of contentFlows({ root, head, changes: since, addedLines: lines.addedLines, flows: review.flows })) ids.add(flow.id);
    const sincePaths = new Set(since.map((change) => change.file));
    for (const [id, definition] of Object.entries(review.flows)) {
      const tests = (definition.tests ?? []).map(pathPattern);
      if (since.some((change) => tests.some((pattern) => pattern.test(change.file))) || touchedCitations(root, from, head, { [id]: definition }, sincePaths).length) ids.add(id);
    }
    if (since.some((change) => harnessFiles.has(change.file)) || touchedCitations(root, from, head, review.flows, sincePaths).length) ids.add(HARNESS_FLOW);
    if (review.planCommand && since.length) {
      const extra = await runPlanCommand(review.planCommand, { base: from, head, changes: since }, { root, env: cleanEnv, baseTip });
      for (const flow of extra.flows ?? []) ids.add(flow.id);
    }
    reselected.set(from, ids);
    return ids;
  };
}

// The flows whose Human sign-off on an earlier head still holds on `head`: that head is an ancestor of this one, and the
// change since selects nothing of the flow (selectionSince). Accepting a deleted test stays exact to the head.
export async function keptSignoffsOf({ root, head, plan, state, selectedSince }) {
  const keptSignoffs = new Set();
  for (const flow of plan.flows) {
    const signed = state.signoffs[flow.id]?.head;
    if (flow.signoff !== 'human' || !signed) continue;
    if (signed === head || (isAncestor(root, signed, head) && !(await selectedSince(signed)).has(flow.id))) keptSignoffs.add(flow.id);
  }
  return keptSignoffs;
}

// The overrulings of earlier heads, the Human's or a judge's, that may count on `head` (docs/review.md, A ruling on a
// later head). The ruled head, recorded in full, is an ancestor; the change since selects nothing of the flow, changes
// nothing that decides how the project is reviewed, and touches no file the ruling says the flow covered; and the base
// branch did not change how the project is reviewed since that head forked from it. A ruling with no such files, and a
// read that fails, carry nothing. evidenceOf holds each one against the verdicts of the head. No ruling is written for a
// carry, so each head reads the rulings themselves.
export async function carriedRulingsOf({ project, head, baseTip, review, harnessFiles, plan, state, selectedSince }) {
  const root = project.root;
  const carries = async ({ flow, head: from, covered }) => {
    if (!Array.isArray(covered) || !plan.flows.some((each) => each.id === flow)) return false;
    if (!SHA_FULL.test(from) || sameCommit(from, head) || !isAncestor(root, from, head)) return false;
    const selected = await selectedSince(from);
    if (selected.has(flow) || selected.has(HARNESS_FLOW) || changedFiles(root, from, head).some((change) => covered.includes(change.file))) return false;
    return baseReviewMoved(project, { from: mergeBase(root, baseTip, from), to: baseTip, flows: review.flows, harnessFiles }).length === 0;
  };
  const carried = [];
  for (const ruling of state.overrulings ?? []) {
    try {
      if (await carries(ruling)) carried.push(ruling);
    } catch {}
  }
  return carried;
}

// The step's readers of what holds each flow's invariants on this head, for the step context `s`. `s.manifest` is read
// at each call: the capture of this head may land during the step.
export function evidenceOf(s) {
  const { project, root, n, repo, head, forge, review, state, plan, passes, resultFor, carriedRulings } = s;
  const rowsFor = (flowId) => eligibleFlowResults(passes, flowId, resultFor);
  const verdictsFor = (flowId) => flowVerdicts(rowsFor(flowId), flowId);
  // A capture is evidence for the head it was taken of: a verdict carried forward from an earlier head cites that
  // head's captures. The keys live in the review record too, so another machine without the images can check them.
  const capturesOf = (at) => new Set([...(state.captured?.[at] ?? []), ...captureKeys(at === head ? s.manifest : readManifest(project, n, at))]);
  // A judge's ruling counts only while both switches are on, and never on the flow that guards the review's own config.
  // A machine that leaves its switch unset follows the team's `solo`, read from the pull request's base on the forge.
  const settle = settleSwitch(review, project, () => viewSolo(project, s.info, { forge }));
  const stands = (each) => !isJudgeRuling(each) || (settle.on && each.flow !== HARNESS_FLOW);
  // The overrules that count on this head, its own and those that carry here (carriedRulingsOf): a violated verdict another
  // reviewer disputes with evidence. Each answers the violated verdicts it was made on, and no other (flows.mjs answersFor).
  const ownHead = (each) => sameCommit(each.head, head);
  const rulingsOn = (flowId) => [...carriedRulings, ...(state.overrulings ?? []).filter(ownHead)]
    .filter((each) => each.flow === flowId && stands(each) && answersFor(state, each, ownHead(each)));
  const overruledOn = (flowId) => new Set(rulingsOn(flowId).map((each) => each.invariant));
  // The disputes of a flow on this head. One a carried ruling settles names its head. Any other holds what a ruling on it
  // rests on: `answers`, the ids of the results that answer violated, and `covered`, the files the flow covers, null where this
  // plan cannot tell: a plan command may add files to any flow, and a merge's own changes are not the whole change.
  const disputesOf = (flow) => {
    const rulings = rulingsOn(flow.id);
    const covered = review.planCommand || s.scope || !flow.files?.length ? null : flow.files;
    const rows = rowsFor(flow.id);
    const checked = new Map();
    const check = (evidence, verdict) => {
      const key = JSON.stringify([evidence, verdict.at]);
      if (!checked.has(key)) checked.set(key, checkCitation(evidence, verdict));
      return checked.get(key);
    };
    const status = flowState(flow.invariants, flowVerdicts(rows, flow.id), check, overruledOn(flow.id), approvedOn(flow.id));
    return status.disputed.map((invariant) => {
      const ruling = rulings.findLast((each) => each.invariant === invariant);
      return { flow: flow.id, invariant, support: supportReceipt(rows, flow.id, invariant, check),
        ...(ruling && !ownHead(ruling) ? { carried_from: ruling.head } : { answers: violatedRecordings(state, flow.id, invariant), covered }) };
    });
  };
  // Evidence outside the tool (lib/review/approvals.mjs): a named approver's review of this head, read once per step,
  // and only when an invariant names approvers and both switches are on. A failed read closes nothing.
  const approvalPath = hasApprovers(plan.flows) ? approvalsSwitch(review, project) : null;
  let approvalRead = null;
  const approvals = () => (approvalRead ??= approvalPath?.on ? readApprovals(forge, repo, n, { head, flows: plan.flows }) : { approvals: [], error: null });
  // The Human's acceptances on this head (`aidrian pr signoff --accept`), each on outside evidence they named.
  const acceptedOn = (flowId) => (state.acceptances ?? []).filter((each) => each.flow === flowId && sameCommit(each.head, head) && stands(each));
  const approvedOn = (flowId) => new Set([...approvals().approvals.filter((each) => each.flow === flowId), ...acceptedOn(flowId)].map((each) => each.invariant));
  const checkCitation = (evidence, verdict) => citationProblem(evidence, { root, head, captures: capturesOf(verdict?.at ?? head) });
  const flowStatus = (flow, { outside = true } = {}) => flowState(flow.invariants, verdictsFor(flow.id), checkCitation, overruledOn(flow.id), outside ? approvedOn(flow.id) : new Set());
  // The outside evidence that closed an invariant on this head, of the ones the reviewers left unverified: the approvals,
  // and the Human's acceptances.
  const outsideClosed = () => {
    const left = new Map(plan.flows.map((flow) => [flow.id, new Set(flowStatus(flow, { outside: false }).unverified)]));
    const closes = (each) => left.get(each.flow)?.has(each.invariant) ?? false;
    return {
      approvals: approvals().approvals.filter(closes).map(({ flow, invariant, login, url, at }) => ({ flow, invariant, login, url, at })),
      acceptances: plan.flows.flatMap((flow) => acceptedOn(flow.id)).filter(closes).map(({ flow, invariant, by, evidence, reason, at }) => ({ flow, invariant, by, evidence, reason, at })),
    };
  };
  // The verdicts on an invariant that said holds or not_affected but whose evidence does not count, and why: a reviewer's
  // judgement that a new pass with a checkable citation closes, with no sign-off.
  const rejectedVerdicts = (flowId, invariant) => verdictsFor(flowId)
    .filter((verdict) => verdict.invariant === invariant && ['holds', 'not_affected'].includes(verdict.verdict))
    .map((verdict) => ({ reviewer: verdict.reviewer, verdict: verdict.verdict, problem: citationProblem(verdict.evidence, { root, head, captures: capturesOf(verdict.at ?? head) }) }))
    .filter((each) => each.problem !== null);
  // The violated verdicts on an invariant, each with the reason and the evidence its reviewer wrote. Either is null when
  // the record holds none: a command reviewer may leave it out, and an older release did not ask for a reason.
  const violatedVerdicts = (flowId, invariant) => verdictsFor(flowId)
    .filter((verdict) => verdict.invariant === invariant && verdict.verdict === 'violated')
    .map((verdict) => ({ reviewer: verdict.reviewer, reason: textOf(verdict.reason), evidence: textOf(verdict.evidence) }));
  return { verdictsFor, approvalPath, approvals, flowStatus, disputesOf, outsideClosed, rejectedVerdicts, violatedVerdicts, settle };
}
