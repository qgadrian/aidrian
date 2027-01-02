// The first half of one `aidrian pr review` step: read the pull request and its record, mark the head `running`, plan
// the review, and refuse a plan that cannot run. It fills the step context `s` that lib/review/run.mjs builds, which the
// stages (lib/review/stages.mjs) then run.

import { endedProblem } from '../change-ended.mjs';
import { roundCapProblem } from '../pr-await-review.mjs';
import { isolate } from './env.mjs';
import { baseCatchUp, baseMergeOf, changedFiles, diffLines, fileAt, isAncestor, mergeBase, mergesBetween, parents, QUIET_TEST_FILES, quietDelta, remergeDiff, resolve, reviewRange } from './diff.mjs';
import { isJudgeRuling } from './approvals.mjs';
import { checkReview } from './config.mjs';
import { invariantsOf } from './flows.mjs';
import { packageRoots } from './split.mjs';
import { contentFlows } from './content.mjs';
import { touchedCitations } from './cited.mjs';
import { buildPlan, classify, DEPTHS, detectFlows, HARNESS_FLOW, mergePlans, mergeStages, pathPattern } from './plan.mjs';
import { flowsFloor, policyFilesLifted } from './merge-trust.mjs';
import { botCommentsOf, BUILT_IN, confinedReason, resolveEngine, reviewerMap, satisfies } from './reviewers.mjs';
import { buildHistory, closingSwitch, extensionLogger, grantedRounds, policyOf, revalidate, roundCap } from './extension.mjs';
import { heldMessage, noteLocalOutcome, publishState, readLocalState, readRecord, recordFile, sameCommit, summaryToEdit } from './state.mjs';
import { isObject } from '../fs.mjs';
import { repoFlag } from '../remotes.mjs';
import { isFindingId, MAX_COUNTER, notedPlan, recordFindings, scopeFindings } from './findings.mjs';
import { deleteOwn, handledKeys } from './delete.mjs';
import { mappedPosts } from './markers.mjs';
import { fillThreads, raiseFloor, readMarked } from './inline.mjs';
import { gitPaths, trackedSet, untextedBlocking } from './publish.mjs';
import { closingRange, fromInside, postContext, readReading } from './dispatch.mjs';
import { acceptByBody } from './settled.mjs';
import { countedFor, humanMerge } from './settled-bot.mjs';
import * as quota from './quota.mjs';
import { readManifest, visualMatrix, visualRoutes } from './visual.mjs';
import { headRepoOf, headToReview } from './pushed.mjs';
import { runPlanCommand, stderrTail } from './base-worktree.mjs';
import { baseReviewAt, baseReviewMoved, commandFiles, holdToBase, reviewInForce } from './in-force.mjs';
import { carriedRulingsOf, evidenceOf, keptSignoffsOf, selectionSince } from './evidence.mjs';
import { sessionIdentity } from '../hosts/index.mjs';
import { readUnattendedMark } from '../unattended-mark.mjs';

export const MAX_LINES = 20000;

// `git diff --name-status` letters as the forge's change types, which flowsFloor reads; any other letter reads as none.
const CHANGE_TYPES = Object.freeze({ A: 'ADDED', M: 'MODIFIED', D: 'DELETED', T: 'CHANGED', C: 'COPIED' });

// Who signs the harness-config flow of a review whose changed files are `changes` ({ file, status }, from the project
// root) under `committed`, the pull request's base branch's config, whose file is `config`: 'reviewer' only when both
// hold, that base commits github.autoMerge.includePolicyFiles with includeGuardedPaths (merge-trust.mjs
// policyFilesLifted), and merge trust's own floor (flowsFloor) asks no sign-off of the Human for the flow on these files
// under that config; else 'human', as without the keys. The flow is reviewed either way. The step reads the base alone:
// an unattended merge asks the floor again with the default branch and the base as the forge holds them, so with only
// the base opted in, the merge still asks the Human.
export function harnessSignoff({ changes, committed, config }) {
  if (!policyFilesLifted([committed])) return 'human';
  const files = changes.map((change) => ({ path: change.file, changeType: CHANGE_TYPES[String(change.status ?? '').charAt(0)] }));
  return flowsFloor({ files, configs: [committed], policyFiles: [config] }).flows.has(HARNESS_FLOW) ? 'human' : 'reviewer';
}

const HARNESS_INVARIANT = Object.freeze({
  id: 'review-not-weakened',
  text: 'The change does not weaken how this project is reviewed: no flow, rule, required reviewer, ignore pattern, plan command, or invariant is removed or loosened.',
});

// The fields the review step reads of its pull request. `baseRefOid`, the forge's base commit, bounds what a merge from
// the base carries and how far a delta narrows (diff.mjs forgeBase).
const CHANGE_FIELDS = 'number,headRefOid,headRefName,headRepository,headRepositoryOwner,baseRefName,baseRefOid,url,title,body,state';

// The files tracked at `commit`, none when git cannot list them.
const trackedAt = (root, commit) => [...(trackedSet(root, commit) ?? [])];

// Whether a pass result holds a finding stored with no id, as attest stores one on a record no step had floored.
const holdsIdless = (result) => isObject(result) && ['list', 'ruled', 'carried'].some((key) => Array.isArray(result[key]) && result[key].some((finding) => isObject(finding) && !isFindingId(finding.id)));

// Whether the change from `from` to `to` touches `files` (no list, as a plan command's pass with no `files` key: any
// reviewed file).
const touches = (changes, files) => (Array.isArray(files) ? changes.some((change) => files.includes(change.file)) : changes.length > 0);

// The plan note a step writes for its head (G1, H6), merged into the record's note: every pass id an engine plan ever
// named stays, with the stage, the reviewer, and whether the plan requires the security reviewer for it (true in the
// local and independent stages of a plan that requires `agent:security-engineer`), the head's own plan's word winning
// for its passes; and every flow and invariant pair of its flows. A pass that attest alone supplied is never added.
// `current` lists the head's own plan, which `aidrian pr attest` lists the finding index to (findings.mjs notedPlan),
// and `base` is the merge base, which a finding attest closes takes its range from when it was last open on no ancestor.
function planNote(plan, map, earlier, base) {
  const passes = plan.stages.flatMap((stage) => stage.passes);
  const security = plan.require.includes('agent:security-engineer') || satisfies('agent:security-engineer', passes, map);
  const before = earlier && typeof earlier.passes === 'object' && earlier.passes ? earlier.passes : {};
  const pairs = [...(Array.isArray(earlier?.pairs) ? earlier.pairs : []), ...plan.flows.flatMap((flow) => (flow.invariants ?? []).map((invariant) => ({ flow: flow.id, invariant: invariant.id })))];
  return {
    head: plan.head,
    base,
    current: passes.map((pass) => pass.id),
    passes: { ...before, ...Object.fromEntries(plan.stages.flatMap((stage) => stage.passes.map((pass) => [pass.id, { stage: stage.name, reviewer: pass.reviewer, security: security && ['local', 'independent'].includes(stage.name) }]))) },
    pairs: [...new Map(pairs.map((pair) => [JSON.stringify([pair.flow, pair.invariant]), pair])).values()],
  };
}

// The outcomes of a step stopped at the round cap: the cap, its check waiting for the judge, or for the Human.
const AT_CAP = new Set(['round_limit', 'extension_check', 'extension_ask']);

// Whether `since`, the change from `from` to `head`, is quiet (diff.mjs quietDelta: prose, tests that only gained
// lines, comment-only code). Quiet decides round accounting alone: the round on `from` stays open on `head`, with its
// number, cap, and last-round flag. It never decides whether a pass runs: a quiet push is reviewed by every pass it
// touches, as any push is, so a misread change costs a round of cap, never a review. A change to a file that decides
// how the project is reviewed, to a doc a flow cites, or one that selects a flow by itself is not quiet: it changes
// what the round's passes were asked to judge.
function quietChange({ root, from, head, since, review, harnessFiles }) {
  const lines = diffLines(root, from, head);
  const sorted = classify(since, review);
  const prose = new Set([...sorted.ignored, ...sorted.nonBehaviour]);
  const tests = [...QUIET_TEST_FILES, ...Object.values(review.flows ?? {}).flatMap((flow) => flow.tests ?? [])].map(pathPattern);
  // The cheap line check first: a loud change needs no guard.
  if (!quietDelta({ changes: since, ...lines }, { prose: (file) => prose.has(file), test: (file) => tests.some((pattern) => pattern.test(file)) }).quiet) return false;
  const sincePaths = new Set(since.map((change) => change.file));
  if (since.some((change) => harnessFiles.has(change.file)) || touchedCitations(root, from, head, review.flows, sincePaths).length) return false;
  if (detectFlows(review.flows, { sorted, addedLines: lines.addedLines, removedFiles: lines.removedFiles }).length) return false;
  return contentFlows({ root, head, changes: since, addedLines: lines.addedLines, flows: review.flows }).length === 0;
}

// The project run's confined issue session the step runs in, in words for the engine's reason, or null: only a session
// whose own unattended mark names a run and an issue (lib/unattended-mark.mjs) is one. `home` is the mark readers'.
export function confinedSession(env, { home } = {}) {
  const mark = readUnattendedMark(sessionIdentity(env).session, { env, ...(home ? { home } : {}) });
  return mark && mark.pending !== true && typeof mark.project === 'string' && typeof mark.issue === 'string' ? `the confined session of project run ${mark.project}, issue ${mark.issue}` : null;
}

// The pull request's own change from `base` to `head` (diff.mjs changedFiles), as { changes, error }: the change's files,
// or null with `error`, one line that names the read that failed and git's reason. A failed read is no change: the
// classifier then keeps every finding inside it (findings.mjs outsideChange).
export function ownChange(root, base, head) {
  try {
    return { changes: changedFiles(root, base, head), error: null };
  } catch (error) {
    return { changes: null, error: `the pull request's own change (git diff ${String(base).slice(0, 7)} ${String(head).slice(0, 7)}) could not be read (${stderrTail(error.message, { chars: 200 })}): no finding is outside it` };
  }
}

// Plans the step into `s`. Returns the step's result when it ends here, or null when the stages run next.
export async function prepareStep(s) {
  const { opts, project, config, env, forge, codex, run, settle } = s;
  const root = project.root;
  const cleanEnv = isolate({ ...env });
  // A given repository is read from, not the forge's default, which in a checkout with several remotes may be another.
  const info = opts.repo ? forge.change(opts.pr, CHANGE_FIELDS, { repo: opts.repo }) : forge.change(opts.pr, CHANGE_FIELDS);
  const repo = opts.repo ?? forge.repo();
  // ` --repo <repo>` on every command the step prints, when the remotes name several repositories (remotes.mjs repoFlag).
  const repoArg = repoFlag(project, repo);
  const n = info.number;
  // Right after a push the forge may still report the commit it built on: this checkout's pushed head wins, and a local
  // commit past it is named rather than an older round re-served (lib/review/pushed.mjs). The head repository is the pull
  // request's own, never `opts.repo`, which names its base.
  const at = headToReview(root, info.headRefOid, info.headRefName, headRepoOf(info));
  const head = at.head;
  // A merged or closed pull request never adopts another head, so a round for this one would be a verdict about nothing:
  // it stops before anything is read or written (change-ended.mjs).
  const ended = endedProblem(info, { branchHead: head });
  if (ended) throw new Error(ended);
  if (!resolve(root, head)) throw new Error(`the head ${head.slice(0, 7)} of pull request #${n} is not in this checkout: git fetch first`);
  // The round cap is the base branch's: an edit to the working copy's config, committed or not, cannot raise it. So is
  // what happens at it: github.extraRounds and its ceiling, github.maxExtraRounds. So are where the record is read from,
  // state.dir, and whether it goes on the pull request, review.record.
  const { committed, baseTip } = holdToBase(project, config, { repo, base: info.baseRefName, codex });
  // The range every read below takes, the forge's pull request diff whenever its base commit is held (diff.mjs reviewRange).
  const range = reviewRange(root, { oid: info.baseRefOid, baseTip, head });
  const { forged, tipBase, base } = range;
  // The base commit whose review rules and checklists the step reads: the forge's, as the range and readBound read it,
  // whenever it holds the local tip, which can lag it; else the local tip.
  const rulesTip = forged.held && forged.tipHeld ? forged.held : baseTip;
  const cap = committed.github.maxReviewRounds;
  const policy = policyOf(committed.github);
  const capped = opts.maxRounds === undefined ? null : roundCapProblem(opts.maxRounds, cap, env, `aidrian pr review ${n}${opts.withBot ? ' --with-bot' : ''}`);
  if (capped) throw new Error(capped);
  // Full autonomy's switch for the closing round past the cap, read only once a step asks it.
  const closing = closingSwitch({ project, committed, forge, repo, url: info.url, base: info.baseRefName });

  // The config in force, and what in the change touches how the project is reviewed.
  // The head's review config is read from the head commit, not this checkout, which may be on another branch; only
  // machine settings (the engine) come from the checkout.
  const baseReview = baseReviewAt(project, rulesTip);
  const headReview = baseReviewAt(project, head) ?? checkReview({}, project.paths.config, []);
  const { review, changed } = reviewInForce(baseReview, headReview);
  // The review gate is the base branch's, never the working copy's: one value for the plan's required pass, the reviewer's
  // checklist (dispatch.mjs passInput), the bot request (stages.mjs), and the carry's check (in-force.mjs baseReviewMoved).
  const reviewGate = committed.github.reviewGate;
  const effective = { ...config, review, github: { ...config.github, reviewGate } };
  // The files that decide how the project is reviewed besides the config: the plan command's, the visual hooks', and
  // every reviewer command's, as the base branch has them.
  const reviewCommands = [review.planCommand, review.visual?.login, review.visual?.preview, ...Object.values(baseReview?.reviewers ?? {}).map((reviewer) => (reviewer.command ?? []).join(' '))];
  const harnessFiles = new Set([project.paths.config, ...reviewCommands.flatMap((command) => commandFiles(root, command, rulesTip))]);

  // The record so far: the newer of this machine's and the pull request's. With `review.record: "local"` on the base
  // branch no record is read from the pull request and nothing is written there: the record is this machine's state folder
  // only, and the conversation is read only for the review bot's own comments (botComments below). A comment that holds
  // a record newer than this machine's stops the step before it writes anything: starting over would replace it.
  const onPr = committed.review.record !== 'local';
  const conversation = () => forge.conversationComments(repo, n);
  const comments = onPr ? conversation() : [];
  // The members' marked posts (lib/review/inline.mjs), read once a step whose record is posted, before anything here
  // writes: the lists of the engine's posts, the counter floor, and the delete's unmapped comments come from them.
  const marked = onPr ? readMarked(forge, repo, n, comments) : null;
  s.marked = marked;
  // The delete of the engine's own comment for a security finding follows the record's state and no switch (J2): it runs
  // before either stop below, whatever review.publish.inline, the local file, and review.record say, under either value
  // of the team's publicSecurity, which the local file cannot change: "full" spares only a post that holds no text.
  const publicSecurity = committed.review?.publish?.publicSecurity ?? 'counts';
  // The repository's visibility and the forge's current user, each read once a step, for both sweeps, the summary, the
  // inline review, and the replies; a read that failed is tried again.
  let visibility;
  let login;
  const readVisibility = () => (visibility ??= forge.visibility(repo));
  const viewer = () => (login ??= forge.viewer());
  s.viewer = viewer;
  // The comments the record maps at the first sweep, when the marked posts were just read: a comment a merge maps later,
  // posted by another write after that read, is read by its own id before the final sweep can call it gone.
  let known = null;
  const sweep = (record, mode, before = null) => {
    known ??= new Set(mappedPosts(record).keys());
    return deleteOwn({ forge, repo, n, state: record, items: marked?.items ?? null, mode, publicSecurity, done: handledKeys(before), known, readVisibility, viewer });
  };
  // The same sweep runs again when the step finishes (run.mjs finish), for a mark the step itself set after this one.
  s.sweep = sweep;
  const summary = summaryToEdit(comments, viewer);
  // The forge's reading of the pull request, read once a step and only when a write or the record needs it: the record
  // reads it when the comment's copy is the newer one, and the writes post by it (dispatch.mjs postContext).
  let reading;
  const readingOnce = () => (reading ??= readReading(forge, repo, n));
  // This machine's record of another repository with this number is left out: the step starts from the pull request's.
  const record = readRecord(project, n, comments, repo, readingOnce, { ignoreOther: true });
  if (record.held !== undefined) {
    // From this machine's own record alone, and no write: every write raises the revision the hold compares. A hold for
    // another machine's finding notes the stop on this machine's record without raising it, so its merge guard keeps
    // refusing the head.
    s.deletes = sweep(record.own ?? readLocalState(project, n, repo), 'held');
    const reason = heldMessage(n, record.held, record.why, record.finding);
    if (record.why === 'findings') noteLocalOutcome(project, n, repo, { status: 'incomplete', head, reason });
    return { status: 'incomplete', pr: n, repo, head, reason, held: record.held, retry_recommended: false };
  }
  // An inline comment an earlier step could not read back holds its review's id alone: its comment id is filled in from
  // the marked posts first, so the delete, the lists, and the replies read it as the engine's own.
  if (marked?.items) fillThreads(record.state, marked.items);
  s.deletes = sweep(record.state, onPr ? 'posted' : 'local');
  // A local commit past the pull request's head stops the step, after the delete: a stop never keeps a comment the
  // delete would remove.
  if (at.unpushed) return { status: 'incomplete', pr: n, repo, head, local_head: at.unpushed, reason: `this checkout's HEAD ${at.unpushed.slice(0, 7)} is past ${head.slice(0, 7)}, the head of pull request #${n}: push, then run the step again`, retry_recommended: true };
  // A record built on another machine's private copy can hold an open, blocking finding whose text stayed on that
  // machine, as a check withheld it: no reviewer here can judge a fix of it. The step stops before it adopts the record
  // or runs a reviewer, and this machine's own record notes the stop, so its merge guard keeps refusing the head. The
  // review goes on on the machine that recorded the finding, or restarts as a held record does. A copy that is not
  // private is never built on: readRecord held above instead.
  const untexted = untextedBlocking(record.state, readLocalState(project, n, repo));
  if (untexted) {
    const reason = `the review record of #${n} holds the open finding ${untexted}, whose text is on the machine that recorded it: continue the review on that machine. If that machine is gone, the Human deletes the review summary comment of #${n} and this machine's record file ${recordFile(project, n, repo)}; the review then restarts from round 1`;
    noteLocalOutcome(project, n, repo, { status: 'incomplete', head, reason });
    return { status: 'incomplete', pr: n, repo, head, reason, retry_recommended: false };
  }
  let state = record.state;
  // The record is floored before any id is minted: `aidrian pr attest` mints only into a floored record. Where the
  // record is posted, the floor is the highest id among the members' markers (R4); a read of them that failed before
  // the record's first id floors nothing, so neither this step nor attest mints one.
  const counted = Number.isSafeInteger(state.idCounter) && state.idCounter > 0;
  const highestMarker = marked?.items ? raiseFloor(state, marked.items) : 0;
  state.floored = !onPr || Boolean(marked?.items) || counted;
  if (!state.floored) s.unminted = `${marked.error}: no finding id is minted until they can be read`;
  const paths = gitPaths(root);
  // The post context of this step's writes (lib/review/publish.mjs): read once, when the first write needs it.
  let posting = null;
  const post = (extra = {}) => (posting ??= postContext({ forge, repo, n, project, configs: [committed, config], env, reading, ...extra }));
  // The review bot's own receipt and status card, which a model reviewer leaves out (reviewers.mjs botCommentsOf), found
  // in the conversation by the base branch's bot, so a pull request cannot name another author whose comments the review
  // then skips. Under `review.record: "local"` the step reads the conversation for this alone, and writes nothing there;
  // a read that fails gives null, and then none is exempt.
  let botComments = null;
  try {
    botComments = botCommentsOf(onPr ? comments : conversation(), committed.github.reviewer ?? null);
  } catch {}
  Object.assign(s, { root, cleanEnv, info, repo, repoArg, n, head, baseTip, rulesTip, base, policy, closing, review, onPr, comments, summary, state, paths, post, botComments, reviewGate });

  // The pull request's own change, the files it adds, changes, or deletes against the merge base with the base's current
  // tip, read from commits once a step, never a merge's own scope, which after a merge from the base holds only what the
  // merge changed. Every pass result on record is classified against it before anything reads a count: a finding outside
  // it is `pre_existing` and blocks nothing, and one whose file the change now touches opens again, which also classifies
  // an attest's findings and a result reused from an earlier head (docs/review.md#findings-outside-the-change). A read
  // that fails classifies nothing as outside: every flag comes off, and the step result's `pre_existing_error` says which
  // read failed (ownChange).
  const { changes: own, error: ownError } = ownChange(root, base, head);
  if (ownError) s.ownPathsError = ownError;
  s.ownPaths = own ? new Set(own.map((change) => change.file)) : null;
  for (const [id, result] of Object.entries(isObject(state.passes) ? state.passes : {})) {
    if (scopeFindings(result, s.ownPaths)) recordFindings(state, id, result, { mint: state.floored === true, kept: true, range: closingRange(root, base) });
  }

  // A merge from the base branch onto the head whose review last came back `received` (diff.mjs baseMergeOf). That
  // head is the outcome's while it is on another head; on a later step for the same merge head, the one a carried
  // outcome or the first step on it named. A clean merge carries the review: no reviewer, no round, nothing marked
  // running. Any other reviews only the changes the merge commit made; `base` stays the merge base for everything
  // else. A merge git cannot read (an older git, a broken config) is reviewed as any head is, never refused for it, and
  // so is one where the base branch, up to its tip, changes how the project is reviewed (baseReviewMoved): the reviewed
  // head never met that rule, whether it came with the merge or landed on the base after it. The merged base commit must
  // also be one the forge's base commit of the pull request holds (diff.mjs forgeBase): the local base tip can hold a
  // commit a force push took off the base branch, and a forge that names no base commit here carries nothing.
  // The recorded range check, before every reuse shortcut: each pass result keeps the base of the range it reviewed,
  // `base`, which a result written since the last step takes here from the plan note, still that step's. A result whose base is not under this range's, as
  // after a force push took a commit the branch holds off the base, never saw what the pull request's diff gained, on the
  // same head too: it is reused by no pass (stale), and while a pass of the last plan holds one, or no forge confirms the
  // range, nothing carries, no cap catches up, no merge is scoped to its resolution, and no delta narrows.
  for (const result of Object.values(state.passes)) if (isObject(result) && typeof result.base !== 'string' && typeof state.planNote?.base === 'string') Object.assign(result, { base: state.planNote.base }, state.planNote.unconfirmed === true ? { unconfirmed: true } : {});
  const stale = (result) => range.moved(result?.base);
  const movedFrom = (notedPlan(state)?.map((pass) => pass.id) ?? Object.keys(state.passes)).map((id) => state.passes[id]).find(stale)?.base ?? null;
  const unverified = !forged.held ? `${forged.problem}: the change from the local base tip ${baseTip.slice(0, 7)} is not confirmed as the pull request's, so each pass reviews all of it and reuses no earlier result`
    : movedFrom ? `the base ${movedFrom.slice(0, 7)} an earlier plan reviewed from is not under ${base.slice(0, 7)}, this head's merge base with the forge's base commit, as after a force push to ${info.baseRefName}: each pass reviews the pull request's whole change and reuses no earlier result`
      : null;
  const last = state.outcome ?? null;
  const reviewedHead = movedFrom ? null : last?.status === 'received' && typeof last.head === 'string' && !sameCommit(last.head, head) ? last.head
    : last?.status === 'received' && sameCommit(last?.head, head) && typeof last?.carried_from === 'string' ? last.carried_from
      : sameCommit(state.remerge?.head, head) && typeof state.remerge?.from === 'string' ? state.remerge.from : null;
  let baseMerge = null;
  let mergeNote = null;
  let mergedBase = null;
  try {
    baseMerge = reviewedHead ? baseMergeOf(root, head, { priorHead: reviewedHead, base: baseTip, held: forged.held }) : null;
    if (baseMerge?.unheld) {
      const unheld = baseMerge.unheld;
      baseMerge = null;
      mergeNote = forged.problem
        ? `${forged.problem}: the merge from ${info.baseRefName} carries no review, and the change from the local base tip, which no forge confirms is the pull request's, is reviewed whole`
        : `the merge from ${info.baseRefName} brings ${unheld.slice(0, 7)}, which the forge's base commit ${forged.held.slice(0, 7)} of the pull request does not hold: the whole change is reviewed`;
    }
    if (baseMerge) {
      mergedBase = parents(root, head)[1];
      const moved = baseReviewMoved(project, { from: mergeBase(root, reviewedHead, mergedBase), to: rulesTip, flows: review.flows, harnessFiles });
      if (moved.length) {
        baseMerge = null;
        mergeNote = `the merge from ${info.baseRefName} changes how the project is reviewed (${moved.join(', ')}): the whole change is reviewed`;
      }
    }
  } catch (error) {
    baseMerge = null;
    mergeNote = `the merge from ${info.baseRefName} could not be read (${stderrTail(error.message, { chars: 200 })}): the whole change is reviewed`;
  }
  // The body decides what its residual lines accept on a carried head too (settled.mjs acceptByBody): a line it dropped
  // reopens its finding in its pass's list. A review carries only while no pass holds a blocking finding, after that
  // call: a `received` outcome had none open in its plan, but a write after it can open one without judging the outcome
  // again, such as an attest whose security twin ended a body acceptance (findings.mjs holdUnacceptable), which raises
  // the count before this step reads it, or a pass attested with a finding that blocks. A pass of the reviewed head's
  // noted plan (findings.mjs notedPlan; every pass without a note) with `open` above 0 refuses the carry, so the merge is
  // reviewed as any other head is: a pass with a finding open runs again, and the rest are reused under the bounded delta
  // (resultFor). A pass the plan left out never runs and blocks nothing (stages.mjs reads only the plan's passes), so its
  // count refuses nothing either. An index entry that no pass lists, which the same call opens again, raises no count:
  // it stays open on a carried head until the omission check of a reviewed step closes it as `not_reported`.
  let reopened = null;
  // Nor does a review carry whose record holds an overrule, or an acceptance a judge gave: it may have stood on one, and
  // a verdict recorded since may be one nobody ruled on, or a judge's switch may be off. The passes' results are reused as
  // on any other head, and each ruling is judged again (evidence.mjs). The Human's acceptance alone stops nothing.
  if (baseMerge?.clean && (state.overrulings?.length || state.acceptances?.some(isJudgeRuling))) {
    reopened = `the record holds an overrule or a judge's acceptance: the merge from ${info.baseRefName} carries no review`;
    baseMerge = null;
  }
  if (baseMerge?.clean) {
    const accepted = acceptByBody(state, info.body, config.github.pullRequest?.residuals?.section, { inside: () => fromInside(s) });
    for (const id of accepted) recordFindings(state, id, state.passes[id], { mint: state.floored === true, kept: true, range: closingRange(root, base) });
    const planned = notedPlan(state)?.map((pass) => pass.id) ?? Object.keys(state.passes);
    const holding = planned.filter((id) => state.passes[id]?.open > 0);
    if (holding.length) {
      reopened = holding.some((id) => accepted.includes(id))
        ? `a finding the body's residual lines accepted is open again: the merge from ${info.baseRefName} carries no review`
        : `a pass holds a finding that blocks: the merge from ${info.baseRefName} carries no review`;
      baseMerge = null;
    }
  }
  if (baseMerge?.clean) {
    // A carried review saves a finished outcome, so it ends as a finished step does (run.mjs closeOut): it takes in what
    // another machine's write of the posted record marked meanwhile, sweeps for that mark, and answers the closed
    // findings' threads on the normalized record, before the record is written, so their marks are kept and posted.
    // settle then judges the passes on the marked record.
    const merge = humanMerge(countedFor(state, head, { status: 'received', head, carried_from: reviewedHead }));
    const carried = settle(s.closeOut({
      ...(merge ? { human_merge: merge } : {}),
      status: 'received', pr: n, repo, head, base, carried_from: reviewedHead, carried_base: mergedBase, round: state.rounds.length, depth: 'none',
      max_rounds: roundCap({ baseline: opts.maxRounds ?? cap, granted: grantedRounds(state, 'plan', policy, null, closing) }).maxRounds,
      plan: { depth: 'none', reasons: [`a clean merge from ${info.baseRefName}: the review of ${reviewedHead.slice(0, 7)} carries to this head`], flows: [], stages: [] },
    }));
    // Published as the review step publishes, so another machine's merge guard reads the same record, with the status
    // settle saved: the retry, when the write's normalization made a pass block again (run.mjs blockingPasses).
    return onPr ? s.publishSummary(carried, () => publishState(state, { comments: () => comments, post: (body) => forge.postComment(repo, n, body), edit: (id, body) => forge.editComment(repo, id, body), viewer }, carried.status, post())) : carried;
  }
  // A head at the round cap that only caught up with the base branch since the last round's head (diff.mjs
  // baseCatchUp): the cap carries to it (run.mjs capReached), with no round and no extra-round question, unless the
  // base branch changes how the project is reviewed (baseReviewMoved), or a merged base commit is not one the forge's
  // base commit holds (forgeBase; none read is no catch-up). Any git failure reads as no catch-up.
  const roundHead = state.rounds.at(-1)?.head ?? null;
  if (!unverified && AT_CAP.has(last?.status) && typeof roundHead === 'string' && !sameCommit(roundHead, head)) {
    try {
      if (baseCatchUp(root, { reviewed: roundHead, head, base: baseTip, held: forged.held })
        && !baseReviewMoved(project, { from: mergeBase(root, roundHead, baseTip), to: rulesTip, flows: review.flows, harnessFiles }).length) {
        s.catchUp = { from: roundHead, base: parents(root, head)[1] };
      }
    } catch {}
  }
  const scope = baseMerge ? baseMerge.scope : null;
  if (scope) state.remerge = { head, from: reviewedHead };
  // A delta past a merge from the base narrows to the pull request's own files by the merges the local base tip does not
  // hold (readBound). Where the forge's base commit is unread, or does not hold that tip, as after a force push to the
  // base, the tip can hold a merge the forge dropped: no delta narrows, and the plan says why when the branch merged the
  // base at all. A range no forge confirms, or one an earlier result's base is not under (`unverified`), reuses no
  // earlier result at all (readBound), and the plan says why, on a first review too.
  const unbounded = unverified ? unverified
    : !forged.tipHeld ? `the base tip ${baseTip.slice(0, 7)} here is not in the forge's base commit ${forged.held.slice(0, 7)} of the pull request, as after a force push to ${info.baseRefName}: no delta past a merge from it narrows, and each pass reviews the pull request's whole change`
      : null;
  let deltaNote = unverified && !mergeNote ? unverified : null;
  if (!deltaNote && unbounded && !mergeNote && !scope && state.rounds.length) {
    try {
      if (mergesBetween(root, tipBase, head, tipBase).length) deltaNote = unbounded;
    } catch {
      deltaNote = unbounded;
    }
  }
  const changes = scope?.changes ?? own ?? changedFiles(root, base, head);
  const changedPaths = new Set(changes.map((change) => change.file));
  const harnessChanged = [];
  if (changed.length && changedPaths.has(project.paths.config)) harnessChanged.push(project.paths.config);
  for (const command of [review.planCommand, baseReview?.visual?.login, baseReview?.visual?.preview]) {
    for (const file of commandFiles(root, command, rulesTip)) if (changedPaths.has(file)) harnessChanged.push(file);
  }
  // A flow's invariants doc, and every doc section an invariant cites, is part of how the project is reviewed: a
  // change to one is the Human's to sign off. An edit elsewhere in a doc that is cited only by section is not.
  harnessChanged.push(...touchedCitations(root, base, head, baseReview?.flows, changedPaths));
  for (const reviewer of Object.values(baseReview?.reviewers ?? {})) {
    for (const file of commandFiles(root, (reviewer.command ?? []).join(' '), rulesTip)) if (changedPaths.has(file)) harnessChanged.push(file);
  }
  const { addedLines, removedFiles } = scope ?? diffLines(root, base, head);

  // The step is open on this head before any reviewer, the plan command, or the bot runs: a merge meanwhile is refused.
  // The mark is this machine's alone and posts nothing, so it is no revision of its own: the step's next write takes
  // the one it raised. Two steps on one pull request share this one mark; the last write wins.
  settle({ status: 'running', head });
  state.revision -= 1;
  Object.assign(run, { pr: n, head, repo });

  const confined = confinedSession(env);
  const engine = resolveEngine(effective, { ...(codex ? { codex } : {}), confined });
  if (engine.problem) return settle({ status: 'unsatisfied', pr: n, repo, head, reason: engine.problem });
  // Flows whose files the globs miss: a changed file whose whole head content, or whose callers, hand it the flow's
  // privileged value (review.flows.<id>.content). A git failure stops the review rather than plan less.
  // Accepted residual (tracked on pull request #457): the plan reads `changes`, the merge-base diff, so a file whose
  // conflict a merge resolved exactly to the base's text, or that a plain push took back to the base's text, is not in
  // it. A delta pass still reads that resolution (boundFor `resolved`) or rollback (boundFor `rolledBack`), but in a split
  // review the file gets no slice of its own, and it triggers no flow by its path.
  const traced = contentFlows({ root, head, changes, addedLines, flows: review.flows });
  const planFor = (minDepth) => buildPlan({
    head, base, changes, addedLines, removedFiles, config: effective, harnessChanged: [...new Set(harnessChanged)], extraFlows: traced,
    roots: packageRoots(trackedAt(root, head)), halved: state.halved ?? {},
    engine: { name: engine.reviewer.name, kind: engine.reviewer.kind, stage: engine.reviewer.stage, agent: engine.reviewer.agent, builtIn: Boolean(BUILT_IN[engine.reviewer.name]) },
    minDepth,
    merge: false,
  });
  let plan = planFor('none');
  if (review.planCommand) {
    const project_ = await runPlanCommand(review.planCommand, { base, head, changes }, { root, env: cleanEnv, baseTip });
    // A plan command that raises the depth gets the built-in plan rebuilt at that depth when it names no pass of its
    // own, so its depth has a pass to run (never `none_needed` above depth none), and at split always, for the slices.
    const raised = DEPTHS.indexOf(project_.depth) > DEPTHS.indexOf(plan.depth);
    if (raised && (project_.depth === 'split' || !project_.stages.some((stage) => stage.passes.length))) plan = planFor(project_.depth);
    plan = mergePlans(plan, project_);
  }
  // Agent passes merge per reviewer only now, after the plan command's passes joined, so one agent reads the diff once.
  plan = mergeStages(plan);
  plan.reasons = [...plan.reasons, ...[mergeNote, reopened, deltaNote].filter(Boolean)];
  // --with-bot (the skill's --await-codex): the review bot is the last stage, after this machine's engine. The stages
  // ask it when the head's round opens and await its answer last (lib/review/stages.mjs).
  if (opts.withBot && plan.depth !== 'none' && config.github.reviewer !== null && !plan.stages.some((stage) => stage.passes.some((pass) => pass.reviewer === 'pr-bot'))) {
    plan.stages = [...plan.stages.filter((stage) => stage.name !== 'remote'), { name: 'remote', passes: [...(plan.stages.find((stage) => stage.name === 'remote')?.passes ?? []), { id: 'engine:pr-bot', reviewer: 'pr-bot', kind: 'remote', files: null, context: 'full' }] }];
  }
  plan.engine = { name: engine.reviewer.name, reason: engine.reason };
  const map = reviewerMap(effective);
  // Read the final passes, including any quota substitutions, even on an early stop.
  if (plan.require.includes('independent-model')) {
    s.independence = () => ({
      independent_execution: satisfies('independent-model', plan.stages.flatMap((stage) => stage.passes), map) ? 'declared' : 'undeclared',
      model_identity: 'unverified',
    });
  }
  // A reviewer out of quota on this head, and the Human's choice of what replaces it (lib/review/quota.mjs). The flag
  // answers a stop on this head only, and is refused where the plan requires an independent model.
  if (opts.quotaFallback) {
    const stop = (state.quotaStops ?? []).filter((each) => each.head === head).at(-1);
    if (!stop) throw new Error(`no quota stop is on record for head ${head.slice(0, 7)} of #${n}: --quota-fallback answers a blocked_quota on the current head only`);
    const refused = quota.refusal(plan, stop, plan.stages.flatMap((stage) => stage.passes), map);
    if (refused) return settle({ status: 'unsatisfied', pr: n, repo, head, reason: refused, plan });
    if (stop.choice !== opts.quotaFallback) Object.assign(stop, { choice: opts.quotaFallback, chosen_at: new Date().toISOString(), signoff: null });
  }
  // A pass's result counts for this head when it is for this head, or for an earlier one the change since does not
  // touch and that left nothing open.
  const deltaCache = new Map();
  // On a merge from the base branch, what the base brought in was reviewed there: since the reviewed head the change is
  // the merge's own, and since an earlier head, that head's change to the reviewed one plus the merge's own. A merge
  // that drops what the base brought (`-s ours`) is a change of its own then, though its tree equals the reviewed head's.
  const sinceFor = (from) => {
    if (!isAncestor(root, from, head)) return null;
    if (!scope || !isAncestor(root, from, reviewedHead)) return changedFiles(root, from, head);
    const since = changedFiles(root, from, reviewedHead);
    return [...since, ...scope.changes.filter((change) => !since.some((each) => each.file === change.file))];
  };
  const changeSince = (from) => {
    if (!deltaCache.has(from)) deltaCache.set(from, sinceFor(from));
    return deltaCache.get(from);
  };
  // Any other range that merged the base branch, as a merge onto a head never `received` does, holds what the base
  // brought, which was reviewed there and is not this pull request's: the merge base moved since `from`. Its delta is
  // bounded by the files of the pull request's own whole change, `changes`, of its own change at `from` (a push that
  // takes a file back to the base's text drops it from `changes`, yet that rollback is the pull request's), and of each
  // merge commit's own changes in the range (remergeDiff), so a file only the base changed is never this review's. The
  // merges are those the branch made since `from`, never one of the base's own (diff.mjs mergesBetween).
  // `{ base, merges, files }`, or null when the range merged no base; `files` is null, and the pass then reviews the
  // whole change (dispatch.mjs passInput) and reuses no earlier result (resultFor), when git cannot read a merge's own
  // changes, as of an octopus merge, when the step reviews the whole change for the merge (`mergeNote`), when the forge's
  // base commit is unread or does not hold the local base tip (`unbounded`), or when the
  // base branch, from `from`'s merge base to its tip, changes how the project is reviewed (baseReviewMoved): `from` was
  // reviewed without that rule, so its result is no ground to narrow.
  const boundCache = new Map();
  const readBound = (from) => {
    if (scope || !isAncestor(root, from, head)) return null;
    if (unverified) return { base, merges: [], files: null };
    let merges = [];
    try {
      // Read against the forge's base commit, as the range is: the local tip can lag it, and then shows no merge.
      const earlierBase = mergeBase(root, forged.held, from);
      if (earlierBase === base && mergeBase(root, baseTip, from) === tipBase) return null;
      merges = mergesBetween(root, from, head, forged.held);
      if (mergeNote || unbounded) return { base, merges, files: null };
      if (baseReviewMoved(project, { from: earlierBase, to: rulesTip, flows: review.flows, harnessFiles }).length) return { base, merges, files: null };
      const files = new Set([...changes, ...changedFiles(root, earlierBase, from)].map((change) => change.file));
      // A merge's own edits, kept apart: a resolution that keeps the branch's side changes nothing since `from`, yet
      // it is the merge's own and is reviewed (delta).
      const resolved = [];
      for (const merge of merges) {
        const own = remergeDiff(root, merge);
        if (!own) return { base, merges, files: null };
        for (const change of own.changes) {
          files.add(change.file);
          if (!resolved.some((each) => each.file === change.file)) resolved.push(change);
        }
      }
      // A bounded file the merge-base diff no longer holds, yet changed since `from`: a push, or a resolution, took it
      // back to the base's text. Its diff from the merge base is empty, and its diff from `from` to the head holds the
      // base's own edits to it since `earlierBase`, so the reviewer reads the rollback as the reverse of the pull
      // request's own change at `from`, `git --literal-pathspecs diff <from> <earlierBase> -- <file>`.
      // Accepted residuals (tracked on pull request #457): a base that adopts one of the pull request's earlier edits
      // can make a file read as rolled back though the pull request took nothing back, and a partial rollback within a
      // file that keeps other edits stays in `changes`, so it is not listed as rolled back; its diff from the merge base
      // shows only what the file still changes.
      const inChanges = new Set(changes.map((change) => change.file));
      const rolledBack = changeSince(from).map((change) => change.file).filter((file) => files.has(file) && !inChanges.has(file));
      return { base, earlierBase, merges, files, resolved, rolledBack };
    } catch {
      return { base, merges, files: null };
    }
  };
  const boundFor = (from) => {
    if (!boundCache.has(from)) boundCache.set(from, readBound(from));
    return boundCache.get(from);
  };
  const delta = (from) => {
    const since = changeSince(from);
    const bound = since ? boundFor(from) : null;
    if (!bound?.files) return since;
    const own = since.filter((change) => bound.files.has(change.file));
    return [...own, ...bound.resolved.filter((change) => !own.some((each) => each.file === change.file))];
  };
  // Whether the change since `from` is quiet (quietChange). A merge scoped to its own changes (`scope`) is not; any
  // other merge is judged by its whole change, as a push is: quiet decides the round count, never what a pass reads.
  const quietCache = new Map();
  const quietSince = (from) => {
    if (!quietCache.has(from)) {
      const since = scope ? null : changeSince(from);
      quietCache.set(from, since ? quietChange({ root, from, head, since, review, harnessFiles }) : false);
    }
    return quietCache.get(from);
  };
  // A pass with a file list (a slice, a flow pass) keeps its history only while it covers the same files: when a fix
  // repacks slices, a slice's earlier result and findings are another set of files' and count for nothing.
  const sameFiles = (pass, result) => !Array.isArray(pass.files) || JSON.stringify([...pass.files].sort()) === JSON.stringify(result.files ?? null);
  // A result built on from a private copy whose text checks withheld its verdicts' evidence or a slice's report
  // (publish.mjs fillWithheld) is not finished here: the pass runs again, so its reviewer answers with what this machine
  // reads. A copy that is not private is never built on (state.mjs readRecord). An earlier result whose range merged the
  // base branch where the whole change must be reviewed (boundFor's `files` null: the base changed how the project is
  // reviewed, a merge git cannot read, or `mergeNote`) is never reused, whatever files the pass covers: it was judged
  // without that rule, or on a range nobody could read.
  // Accepted residual (tracked on pull request #457): after a resolution-only review, a commit on the base branch that
  // changes how the project is reviewed, while the pull request's head stays the same, runs no pass again: a result for
  // this head is reused by its head alone. Main behaves the same.
  const resultFor = (pass) => {
    const result = state.passes[pass.id];
    if (!result || result.evidenceWithheld === true || result.notesWithheld === true || !sameFiles(pass, result) || stale(result)) return null;
    // A range no forge confirms reuses, on the same head too, only a result reviewed under one: this step's, not yet
    // stamped, or one stamped `unconfirmed`. A confirmed range's result never saw the fallback range whole.
    if (result.head === head) return forged.held || typeof result.base !== 'string' || result.unconfirmed === true ? result : null;
    const since = delta(result.head);
    // An answer the bot holds open is asked for again on a new head, whatever an attest says of it.
    if (!since || touches(since, pass.files) || result.open !== 0 || result.bot?.holds_finding === true) return null;
    const bound = boundFor(result.head);
    return bound && !bound.files ? null : result;
  };
  const fallbacks = quota.applyChoices(plan, state.quotaStops, head, resultFor);
  const { lines } = classify(changes, review);
  if (plan.depth !== 'none' && lines > MAX_LINES) return settle({ status: 'too_large', pr: n, repo, head, lines, reason: `${lines} changed lines is past ${MAX_LINES}: split the pull request` });

  // The flows' invariants: a flow the base defines reads its doc from the base, so the change under review cannot
  // rewrite it; a flow the change adds reads it from the head, the only place it exists.
  const readAt = (commit) => (file) => fileAt(root, commit, file);
  for (const flow of plan.flows) {
    if (flow.id === HARNESS_FLOW) Object.assign(flow, { invariants: [HARNESS_INVARIANT], unspecified: false, signoff: harnessSignoff({ changes, committed, config: project.paths.config }) });
    else Object.assign(flow, invariantsOf(review.flows[flow.id] ?? {}, readAt(baseReview?.flows?.[flow.id] ? rulesTip : head)));
  }
  // The plan note for this head (G1, H6): each pass of the plan with its stage, its reviewer, and whether the plan
  // requires the security reviewer for it, and the flows' invariant pairs. The posted copy names only what it holds.
  state.planNote = planNote(plan, map, state.planNote, base);
  if (!forged.held) state.planNote.unconfirmed = true;
  // A pass this head's plan holds for the security reviewer counts every finding it reports, outside the change too
  // (docs/review.md#findings-outside-the-change): a result classified before a push made the plan require that reviewer
  // drops its outside flags, opens again, and takes the security mark, so the pass runs again and blocks until fixed.
  for (const [id, result] of Object.entries(state.passes)) {
    const securityPass = state.planNote.passes[id]?.security === true || state.dispatched?.[id]?.security === true;
    if (securityPass && scopeFindings(result, null)) recordFindings(state, id, result, { mint: state.floored === true, securityPass, kept: true, range: closingRange(root, base) });
  }
  // A finding attest stored without an id, as on a record no step had floored, takes one now, from the same function.
  for (const [id, result] of Object.entries(state.passes)) {
    if (!holdsIdless(result)) continue;
    recordFindings(state, id, result, { mint: state.floored === true, securityPass: state.planNote.passes[id]?.security === true || state.dispatched?.[id]?.security === true, kept: true, range: closingRange(root, base) });
  }
  // A fix_now finding its reviewer recorded as accepted blocks nothing while a residual line of the body names it, and
  // blocks again once the body drops the line (settled.mjs acceptByBody): read on every step, before any result is.
  for (const id of acceptByBody(state, info.body, config.github.pullRequest?.residuals?.section, { inside: () => fromInside(s) })) {
    recordFindings(state, id, state.passes[id], { mint: state.floored === true, kept: true, range: closingRange(root, base) });
  }

  const selectedSince = selectionSince({ root, head, baseTip, cleanEnv, review, harnessFiles });
  const keptSignoffs = await keptSignoffsOf({ root, head, plan, state, selectedSince });
  const carriedRulings = await carriedRulingsOf({ project, head, baseTip: rulesTip, review, harnessFiles, plan, state, selectedSince });

  // The visual capture: the routes the change touches, and their matrix. A matrix past the limit stops the review here,
  // naming the routes, rather than capture part of it. The capture itself runs once per head, when a visual reviewer
  // is dispatched.
  const visual = review.visual;
  const visualRoutesHere = visualRoutes(visual, changes);
  let visualEntries = [];
  if (visualRoutesHere.length) {
    try {
      visualEntries = visualMatrix(visual, visualRoutesHere);
    } catch (error) {
      return settle({ status: 'too_large', pr: n, repo, head, reason: error.message });
    }
  }
  const manifest = visual ? readManifest(project, n, head) : null;
  const isVisual = (pass) => Boolean(visual) && visual.reviewers.includes(map[pass.reviewer]?.agent ?? pass.reviewer);

  const passes = plan.stages.flatMap((stage) => stage.passes);
  // A pass nobody can run would never finish and never block: refuse the plan instead.
  const orphan = passes.find((pass) => pass.kind !== 'agent' && !map[pass.reviewer]);
  if (orphan) return settle({ status: 'unsatisfied', pr: n, repo, head, reason: `pass ${orphan.id} names reviewer "${orphan.reviewer}", which is not an agent pass or a reviewer of review.reviewers`, plan });
  // A pass that would launch a reviewer this confined session cannot run is refused here, before the stages open a
  // round, set an override, or ask the bot. A pass with a result on this head launches nothing, so it stays.
  const unconfinable = confined ? passes.find((pass) => map[pass.reviewer]?.confinable === false && !resultFor(pass)) : null;
  if (unconfinable) return settle({ status: 'unsatisfied', pr: n, repo, head, reason: `pass ${unconfinable.id} is not launched: ${confinedReason(unconfinable.reviewer, confined)}`, plan });
  // Every pass after the local stage answers for every flow: a violated from any reviewer blocks the flow, and a flow
  // only the independent model reviews is signed by it. The review bot gives no verdicts, so a flow needs another
  // pass that can answer for it.
  for (const stage of plan.stages) if (stage.name !== 'local') for (const pass of stage.passes) pass.flows = plan.flows.map((flow) => flow.id);
  for (const word of plan.require) {
    if (!satisfies(word, passes, map) && word === 'independent-model' && fallbacks.length) return settle({ status: 'unsatisfied', pr: n, repo, head, reason: quota.refusal(plan, fallbacks[0], [], map), plan });
    if (!satisfies(word, passes, map)) return settle({ status: 'unsatisfied', pr: n, repo, head, reason: `the plan requires ${word}, and the engine here is ${engine.reviewer.name} (${engine.reason})`, plan });
  }
  // A flow's deleted test stops the review whatever else the change does, even when nothing else needs a review.
  const removedTests = [];
  for (const [id, definition] of Object.entries(review.flows)) {
    const tests = (definition.tests ?? []).map(pathPattern);
    const gone = changes.filter((each) => each.status === 'D' && tests.some((pattern) => pattern.test(each.file))).map((each) => each.file);
    if (gone.length) removedTests.push({ flow: id, deleted: gone, accept: `aidrian pr signoff ${n} --flow ${id} --head ${head}${repoArg}` });
  }
  // The flows the Human may sign off on this head: one the project marks for the Human's sign-off, the built-in
  // harness-config, or one whose test the change deletes. `aidrian pr signoff` refuses any other, since its sign-off
  // would count for nothing: a violated invariant is fixed, never signed away.
  state.signoffable = { head, flows: [...new Set([...plan.flows.filter((flow) => flow.signoff === 'human').map((flow) => flow.id), ...removedTests.map((each) => each.flow)])].sort() };
  const answerless = plan.flows.find((flow) => !passes.some((pass) => (pass.flows ?? []).includes(flow.id) && map[pass.reviewer]?.kind !== 'remote'));
  if (answerless) return settle({ status: 'unsatisfied', pr: n, repo, head, reason: `flow ${answerless.id} needs a reviewer that answers its invariants, and the review bot does not: ${confined ? `${confinedReason('codex-local', confined)}, so require an agent for the flow` : 'run codex-local, or require an agent for the flow'}`, plan });
  // A plan with no pass is `none_needed` only at depth none: a depth above it with nothing to run is a review lost.
  if (!passes.length && !removedTests.length && !fallbacks.length && plan.depth !== 'none') return settle({ status: 'unsatisfied', pr: n, repo, head, reason: `the plan asks for a ${plan.depth} review and names no pass to run it`, plan });
  if (!passes.length && !removedTests.length && !fallbacks.length) return settle({ status: 'none_needed', pr: n, repo, head, base, depth: plan.depth, engine: plan.engine, plan: { depth: plan.depth, reasons: plan.reasons, flows: [], stages: [] } });

  // Each extra round the base branch's policy grants (lib/review/extension.mjs) raises the cap by one. A decision still
  // open at the cap (a check, or a grant whose round has not opened) is read again when the head has moved since.
  // The checks measure a round from the head it first reviewed, so what a quiet push added is that round's fix, never
  // part of what the pull request first changed. The rounds they read back stand on the head each moved to: that is
  // the head the round reviewed, which says whether the head at the cap is one no round reviewed. A fix no round
  // reviewed is sized from that same head: the last round's `reviewed_fix`, kept non-enumerable so the signals and the
  // judge's history carry only the first-head `fix`.
  const planHistory = () => {
    const read = buildHistory({ root, rounds: state.rounds.map((round, i) => ({ round: i + 1, head: round.quiet?.[0]?.from ?? round.head, open: round.open ?? null, findings: round.findings ?? null, ...(round.floor === true ? { floor: true } : {}) })), baseTip, head, review });
    const rounds = read.rounds.map((round, i) => ({ ...round, head: state.rounds[i].head }));
    const last = state.rounds.at(-1);
    if (last?.quiet?.length && !sameCommit(last.head, head)) {
      Object.defineProperty(rounds.at(-1), 'reviewed_fix', { value: buildHistory({ root, rounds: [{ head: last.head }], baseTip, head, review }).rounds[0].fix });
    }
    return { ...read, rounds };
  };
  const extensionLog = extensionLogger(project, config, { pr: n, repo, env });
  if (policy.mode !== 'off') revalidate({ state, source: 'plan', round: state.rounds.length, head, history: planHistory, log: extensionLog });
  const { maxRounds, grantFloor } = roundCap({ baseline: opts.maxRounds ?? cap, granted: grantedRounds(state, 'plan', policy, null, closing) });

  // At the id counter's limit, a step that may mint stops before any reviewer runs, rather than record a finding no id
  // can name: one with a pass still to run on this head, or a finding stored with no id. One whose every pass has its
  // result goes on, since it mints nothing.
  if (Number.isSafeInteger(state.idCounter) && state.idCounter >= MAX_COUNTER && (passes.some((pass) => !resultFor(pass)) || Object.values(state.passes).some(holdsIdless))) {
    const cause = highestMarker >= MAX_COUNTER ? 'raised by a marker on the pull request' : 'reached by the ids this review minted';
    return settle({ status: 'incomplete', pr: n, repo, head, reason: `the finding id counter of #${n} is at its limit of ${MAX_COUNTER}, ${cause}: the Human decides how the review goes on`, retry_recommended: false });
  }
  Object.assign(s, { changes, scope, plan, map, resultFor, stale, sameFiles, quietSince, delta, boundFor, fallbacks, keptSignoffs, carriedRulings, visual, visualEntries, manifest, isVisual, passes, removedTests, planHistory, extensionLog, maxRounds, grantFloor });
  Object.assign(s, evidenceOf(s));
  return null;
}
