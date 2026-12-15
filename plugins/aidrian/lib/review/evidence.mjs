// What closes a flow on the head a review step runs on: the reviewers' verdicts and captures, the Human's sign-offs,
// overrulings, and acceptances, and the approvals outside the tool. lib/review/step.mjs builds these for its step.

import { changedFiles, diffLines, isAncestor, mergeBase } from './diff.mjs';
import { citationProblem, flowState, textOf } from './flows.mjs';
import { approvalsSwitch, hasApprovers, isJudgeRuling, readApprovals, settleSwitch } from './approvals.mjs';
import { contentFlows } from './content.mjs';
import { touchedCitations } from './cited.mjs';
import { baseReviewMoved } from './in-force.mjs';
import { classify, detectFlows, HARNESS_FLOW, pathPattern } from './plan.mjs';
import { viewSolo } from '../solo.mjs';
import { sameCommit, SHA_FULL } from './state.mjs';
import { captureKeys, readManifest } from './visual.mjs';
import { runPlanCommand } from './base-worktree.mjs';

// What the change from `from` to `to` selects by its paths, added lines, and content: { changes, flows }.
function selectionOf({ root, review }, from, to) {
  const changes = changedFiles(root, from, to);
  const { addedLines, removedFiles } = diffLines(root, from, to);
  const flows = [...detectFlows(review.flows, { sorted: classify(changes, review), addedLines, removedFiles }), ...contentFlows({ root, head: to, changes, addedLines, flows: review.flows })];
  return { changes, flows };
}

// The ids of the flows the change from an earlier head to `head` selects, read once a head, through the same selection
// as the plan: its globs, added-line patterns, content tracing, plan command, tests, and invariants doc. What the Human
// or a judge settled on that earlier head holds here only while it selects nothing of the flow.
// `harnessFiles` are the files that decide how the project is reviewed, as lib/review/step.mjs reads them.
export function selectionSince({ root, head, baseTip, cleanEnv, review, harnessFiles }) {
  const reselected = new Map();
  return async (from) => {
    if (reselected.has(from)) return reselected.get(from);
    const { changes: since, flows } = selectionOf({ root, review }, from, head);
    const ids = new Set(flows.map((flow) => flow.id));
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

// The overrulings of earlier heads, the Human's or a judge's, that may count on `head` (docs/review.md, Sign-off by the
// Human). The ruled head, recorded in full, is an ancestor; the change since selects nothing of the flow and changes
// nothing that decides how the project is reviewed, a flow's definition or invariant included; it touches no file the
// flow covered on the ruled head, though it no longer selects the flow, as an edit beside an added-line pattern; and the
// base branch did not change how the project is reviewed since that head forked from it. With a plan command, which may add
// files to any flow, nothing carries; nor does a ruling on a flow nothing selected there, or past a read that fails. Nothing is written for a carried ruling
// but the dispute it settles (lib/review/run.mjs finish), so each head reads the rulings themselves, never a carry.
// evidenceOf holds each one against the verdicts of the head.
export async function carriedRulingsOf({ project, head, baseTip, review, harnessFiles, plan, state, selectedSince }) {
  if (review.planCommand) return [];
  const root = project.root;
  const carries = async ({ flow, head: from }) => {
    if (!plan.flows.some((each) => each.id === flow) || !SHA_FULL.test(from) || sameCommit(from, head) || !isAncestor(root, from, head)) return false;
    const selected = await selectedSince(from);
    if (selected.has(flow) || selected.has(HARNESS_FLOW)) return false;
    const fork = mergeBase(root, baseTip, from);
    if (baseReviewMoved(project, { from: fork, to: baseTip, flows: review.flows, harnessFiles }).length) return false;
    // The harness flow covers the files the selection just read, and no other.
    if (flow === HARNESS_FLOW) return true;
    const covered = new Set(selectionOf({ root, review }, fork, from).flows.filter((each) => each.id === flow).flatMap((each) => each.files));
    return covered.size > 0 && !changedFiles(root, from, head).some((change) => covered.has(change.file));
  };
  const carried = [];
  for (const ruling of state.overrulings ?? []) {
    try {
      if (await carries(ruling)) carried.push(ruling);
    } catch {}
  }
  return carried;
}

// Whether a judge's ruling counts in the step `s`: { on, off } (approvals.mjs settleSwitch). A machine that leaves its
// switch unset follows the team's `solo`, read from the pull request's base on the forge.
const judgeSwitch = ({ project, review, info, forge }) => settleSwitch(review, project, () => viewSolo(project, info, { forge }));

// Why a finished review may no longer be carried whole to a merge head, or null: the record holds a judge's ruling, of
// any head, which that review may stand on, and a switch is off now. The switches are read only when there is one.
export function judgeRulingOff(s) {
  const judged = [...(s.state.overrulings ?? []), ...(s.state.acceptances ?? [])].some(isJudgeRuling);
  return judged ? judgeSwitch(s).off : null;
}

// The step's readers of what holds each flow's invariants on this head, for the step context `s`. `s.manifest` is read
// at each call: the capture of this head may land during the step.
export function evidenceOf(s) {
  const { project, root, n, repo, head, forge, review, state, plan, passes, resultFor, carriedRulings } = s;
  const verdictsFor = (flowId) => passes.filter((pass) => (pass.flows ?? []).includes(flowId)).flatMap((pass) => {
    const result = resultFor(pass);
    return (result?.verdicts ?? []).filter((verdict) => verdict.flow === flowId).map((verdict) => ({ ...verdict, at: result.head, recorded: result.at, reviewer: pass.reviewer }));
  });
  // A capture is evidence for the head it was taken of: a verdict carried forward from an earlier head cites that
  // head's captures. The keys live in the review record too, so another machine without the images can check them.
  const capturesOf = (at) => new Set([...(state.captured?.[at] ?? []), ...captureKeys(at === head ? s.manifest : readManifest(project, n, at))]);
  // A judge's ruling counts only while both switches are on, and never on the flow that guards the review's own config.
  const settle = judgeSwitch(s);
  const stands = (each) => !isJudgeRuling(each) || (settle.on && each.flow !== HARNESS_FLOW);
  // The invariants overruled on this head: a violated verdict another reviewer disputes with evidence.
  const ruledOn = (flowId) => (state.overrulings ?? []).filter((each) => each.flow === flowId && sameCommit(each.head, head) && stands(each)).map((each) => each.invariant);
  // A ruling of an earlier head that carries here (carriedRulingsOf) answers only the violated verdicts on record when it
  // was made, given by its head or an ancestor: one recorded since, on whatever head, was never ruled on, so the
  // invariant is open again. A pass result or a ruling with no time, as an older release wrote, answers for nothing.
  const answersAll = (ruling) => verdictsFor(ruling.flow)
    .filter((verdict) => verdict.invariant === ruling.invariant && verdict.verdict === 'violated')
    .every((verdict) => verdict.recorded < ruling.at && (verdict.at === ruling.head || isAncestor(root, verdict.at, ruling.head)));
  const carriedOn = (flowId) => carriedRulings.filter((each) => each.flow === flowId && stands(each) && answersAll(each));
  const overruledOn = (flowId) => new Set([...ruledOn(flowId), ...carriedOn(flowId).map((each) => each.invariant)]);
  // The disputes of a flow on this head, each with the head of the carried ruling that settles it, when one does.
  const disputesOf = (flow) => {
    const ruled = ruledOn(flow.id);
    const carried = carriedOn(flow.id);
    return flowStatus(flow).disputed.map((invariant) => {
      const from = ruled.includes(invariant) ? null : carried.findLast((each) => each.invariant === invariant)?.head;
      return { flow: flow.id, invariant, ...(from ? { carried_from: from } : {}) };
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
  const flowStatus = (flow, { outside = true } = {}) => flowState(flow.invariants, verdictsFor(flow.id), (evidence, verdict) => citationProblem(evidence, { root, head, captures: capturesOf(verdict?.at ?? head) }), overruledOn(flow.id), outside ? approvedOn(flow.id) : new Set());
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
