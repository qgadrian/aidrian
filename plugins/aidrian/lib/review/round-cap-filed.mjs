// Full autonomy's stand-in at the round cap (docs/config.md#full-autonomy): a review stopped at its round limit merges
// with no Human answer once what it left open is filed as one follow-up issue, decided by this code from records and
// the forge, never from a model's word.
//
// `aidrian pr file-findings <PR> --issue <REF> [--head <SHA>] [--repo <OWNER/NAME>]` is its one writer. It records, in the
// review record's `substitutes`, { kind: "round-cap-filed", head, issue, url, findings, comment, by, session, at }, and
// only when all of these hold on the pull request's current head:
//   - the review is stopped at `round_limit` on that head with nothing owed, and what stopped it is open findings alone
//     (fileableAtCap): every one listed, each of medium severity or lower at its peak, the highest severity any copy of
//     it on record holds, its id's aliases included, and none a security finding: marked, or of a security pass, or the
//     security reviewer's. A high or critical finding is marked security by its severity (findings.mjs tieTwins), so it
//     never passes either. No accepted residual above low, no body acceptance, and no table acceptance the Human holds,
//     except what the residuals and security findings filed for the head cover (review/residual-filed.mjs, `covered`);
//   - full autonomy is on (full-autonomy.mjs resolveFullAutonomy), read from the forge on the default and base branches;
//   - the review bot (github.reviewer, set on both branches) passed exactly that head on the forge (merge-trust.mjs
//     botVerdict): no stand-in without the bot;
//   - the Human owes no sign-off on that head, recomputed from the forge's changed files and both branches' policies
//     (standInProblem, waiver.mjs signoffOwed): the stand-in decides the round cap alone, never a sign-off;
//   - no acceptance on record is held against the body at the head (pr-auto-merge.mjs acceptanceProblem), as the merge
//     reads it: a low finding a residual line accepted is filed only while the body still names it;
//   - the issue is an open issue of the pull request's own repository, not a pull request, filed at or after the review
//     stopped, whose title or body names the pull request and every open finding's id (delegation.mjs followUp). Where the
//     security stand-in covers a finding of the head, it holds exactly the text code builds, unless the repository reads
//     as private (capIssue): every finding by its id alone, and every route to this command gives that text.
// It then labels the pull request and the issue `aidrian-substitute`, posts a comment on the pull request that names the
// stand-in, the issue, and the finding ids, and records the entry; a label or comment that fails records nothing.
// A subagent never runs it (rules/findings-filed.mjs).
//
// At merge, `aidrian pr auto-merge --check` (filedStands) and the merge guard (guardFiled) take the entry for the head a
// merge names, given at or after the outcome, only when everything above holds again on the forge, the issue's text
// against the repository's visibility as read then included, the issue carries the
// label, and the comment the entry names is on the pull request, by the gh user the forge reads, still exactly as the
// writer posted it: found in the review trail, or read by its id when the trail's first page of comments does not hold
// it, a read that fails refusing as no stale filing. Both read on the base their policies were read for, attended or
// not, so a sign-off the team required after the cap, or a retarget, holds the merge. No acceptance on
// record may hold the merge either, read against the body at the head (pr-auto-merge.mjs acceptanceProblem): a low
// finding a residual line accepted passes only while the body still names it. An entry whose issue or comment no longer
// stands, such as a closed issue or a deleted comment, is `refile`: both readers name the route to record a new one. A new
// head voids it: the entry binds to one head, and the review then has to run there. With full autonomy off, the entry
// stands for nothing, and the cap waits for the Human as before. A project run's merge writes a `substituted` row to the
// run's ledger, under its lock, after every other check of the merge guard passed; a row it cannot write refuses.

import { loadConfig } from '../config.mjs';
import { forgeFor } from '../forges/index.mjs';
import { isObject } from '../fs.mjs';
import { residualConsent, resolveFullAutonomy } from '../full-autonomy.mjs';
import { knownPrefix, runGit } from '../git.mjs';
import { sessionIdentity } from '../hosts/index.mjs';
// A cycle (pr-auto-merge.mjs → merge-review.mjs → this file), benign while neither uses the other's exports as it loads.
import { acceptanceProblem, branchPolicies, trailPolicies, wholeTrail } from '../pr-auto-merge.mjs';
import { appendToRun } from '../project-run.mjs';
import { mayFollowTeamDefault, trailPaths } from '../project.mjs';
import { hostOf, mergeHint, pullUrl, repoFlag } from '../remotes.mjs';
import { repoName } from '../review-gate.mjs';
import { localRefSolo } from '../solo.mjs';
import { cappedOn, followUp, issueRef, openAtCap, parseDelegate, readCurrent } from './delegation.mjs';
import { anySecured, bodyAcceptedHeld, isFindingId, isSecured, noHigher, recordedFindings, severityOf, stepAcceptedHeld } from './findings.mjs';
// A cycle (residual-filed.mjs imports this file), benign while neither uses the other's exports as it loads.
import { claimedFor, STAND_IN_MERGES, standInsCover } from './residual-filed.mjs';
import { boundedReads } from './in-force.mjs';
import { baseMovedProblem, botVerdict } from './merge-trust.mjs';
import { bodyAccepts, heldWaiver } from './settled.mjs';
import { fixedIssue, issueAsk, issueProblem, refusedIssue } from './security-filed.mjs';
import { publishState, sameCommit, unchangedReview, writeLocalState } from './state.mjs';
// A cycle as above (waiver.mjs → pr-auto-merge.mjs → merge-review.mjs → this file), benign the same way.
import { budgetedForge, runAt, signoffOwed, startOpen, trailKey, WAIVER_DEADLINE_MS } from './waiver.mjs';

export const ROUND_CAP_FILED = 'round-cap-filed';
// The label on the pull request and on its follow-up issue, so every stand-in can be listed (`gh pr list --label`).
export const SUBSTITUTE_LABEL = 'aidrian-substitute';
// The highest peak severity of a finding the stand-in files and merges past.
export const FILED_CEILING = 'medium';
// The first line of the comment the writer posts, which the merge reads back for the head.
export const commentMarker = (head) => `<!-- aidrian-substitute:${ROUND_CAP_FILED} ${String(head).toLowerCase()} -->`;

const SECURITY_REVIEWER = /security-engineer/iu;
const short = (sha) => String(sha).slice(0, 7);
const firstLine = (error) => String(error?.message ?? error).split('\n')[0];

// Every copy of finding `id` on record, by its id, a ruling, or an alias.
export const copiesOf = (state, id) => recordedFindings(state).filter((each) => each.id === id || each.ruled_id === id || (Array.isArray(each.aliases) && each.aliases.includes(id)));
// Whether a copy of finding `id` on record is a security finding: marked, or of a security pass, or the security reviewer's.
export function isSecurityFinding(state, id) {
  const securityPass = (pass) => state.planNote?.passes?.[pass]?.security === true || state.dispatched?.[pass]?.security === true;
  return copiesOf(state, id).some((each) => each.security === true || securityPass(each.pass) || SECURITY_REVIEWER.test(String(each.reviewer ?? '')) || SECURITY_REVIEWER.test(String(each.pass ?? '')));
}

// Why finding `id` is no finding a stand-in may decide, or null: a copy of it on record, by its id, a ruling, or an alias,
// was above `ceiling` at its peak, or of a severity of no known word, or it is a security finding: marked, or of a
// security pass, or the security reviewer's (isSecurityFinding), unless it is `secured`, as full autonomy's security
// stand-in covers it. Both stand-ins of residual-filed.mjs hold their findings to it too.
export function ceilingProblem(state, id, ceiling = FILED_CEILING, { secured = false } = {}) {
  const copies = copiesOf(state, id);
  const above = (word) => word !== undefined && word !== null && !noHigher(word, ceiling);
  const peak = copies.find((each) => above(each.severity) || above(each.settled_severity));
  if (peak) {
    const word = above(peak.severity) ? peak.severity : peak.settled_severity;
    return `finding ${id} ${severityOf(word) ? `was ${severityOf(word)} at its peak` : 'has a severity of no known word on record'}, above ${ceiling}, which only the Human lets merge`;
  }
  return !secured && isSecurityFinding(state, id) ? `finding ${id} is a security finding, which only the Human lets merge` : null;
}

// Whether the review of `head` stopped at the proportion stop (run.mjs proportionCap), before its round limit: its
// outcome's cause on that head is marked `proportion`.
export const proportionStopped = (state, head) => isObject(state?.outcome?.cap) && state.outcome.cap.proportion === true && typeof state.outcome.head === 'string' && sameCommit(state.outcome.head, head);

// The consent a filing for `head` rests on in place of full autonomy, or null where full autonomy itself is asked: at
// the proportion stop, the residual floor's consent (full-autonomy.mjs residualConsent), full autonomy or the team's
// github.autoMerge.allow on the default branch and `base` as `policies` read them (docs/config.md#the-proportion-stop);
// at the round cap none, so the round cap's stand-in asks for full autonomy as before.
export const capConsent = ({ state, head, autonomy, policies, base }) => (proportionStopped(state, head) ? residualConsent({ autonomy, policies, base }) : null);

// Whether the review of `head` stopped at its round limit on open findings the stand-in may file: { ok: true, ids } or
// { ok: false, why }. See the file's head for what it reads. `covered`, what full autonomy's residual and
// security stand-ins stood for on `head` (residual-filed.mjs standInsCover), lets those through: no other. A security
// finding open at the cap is then filed with the rest.
export function fileableAtCap(state, head, { covered = null } = {}) {
  const sha7 = short(head);
  if (!cappedOn(state, head) || state.outcome.status !== 'round_limit') return { ok: false, why: `the review of head ${sha7} is not stopped at its round limit with nothing owed` };
  const cap = isObject(state.outcome.cap) ? state.outcome.cap : null;
  if (cap?.past_cap === true || cap?.reconstructed === true) return { ok: false, why: `the record judged head ${sha7} past the cap without its flow checks, so what stopped the review cannot be told` };
  if (!Array.isArray(cap?.unsigned)) return { ok: false, why: `the record does not say whether a flow of head ${sha7} is left unsigned` };
  const open = openAtCap(state, head, FILED_CEILING, covered);
  if (!open.ok) return open;
  if (!open.ids.every(isFindingId)) return { ok: false, why: 'an open finding of the record has no id, so the follow-up issue cannot list it' };
  if (heldWaiver(state)) return { ok: false, why: 'an accepted residual waived a finding above low severity, which only the Human lets merge' };
  if (bodyAcceptedHeld(state)) return { ok: false, why: 'a residual line of the body accepted a fix_now finding above low severity or marked security, which only the Human lets merge' };
  if (stepAcceptedHeld(state, { covered }).length) return { ok: false, why: 'the review step accepted a finding that only the Human lets merge' };
  for (const id of open.ids) {
    const why = ceilingProblem(state, id, FILED_CEILING, { secured: isSecured(covered, { id }) });
    if (why) return { ok: false, why };
  }
  const unlisted = Object.values(isObject(state.index) ? state.index : {}).find((entry) => isObject(entry) && entry.state === 'open' && !open.ids.includes(entry.id));
  if (unlisted) return { ok: false, why: `finding ${isFindingId(unlisted.id) ? unlisted.id : 'with no id'} is open in the finding index but not in the round's list` };
  return { ok: true, ids: open.ids };
}

// The stand-in recorded for a merge of `head`: the last `substitutes` entry of this kind for that head, given at or after
// the outcome; else null. An outcome or entry whose time cannot be read lets none stand.
export function filedFor(state, head) {
  const last = (Array.isArray(state?.substitutes) ? state.substitutes : [])
    .filter((entry) => isObject(entry) && entry.kind === ROUND_CAP_FILED && typeof entry.head === 'string' && sameCommit(entry.head, head)).at(-1) ?? null;
  if (!last) return null;
  const since = Date.parse(state.outcome?.at ?? '');
  const at = Date.parse(last.at ?? '');
  return !Number.isNaN(since) && !Number.isNaN(at) && at >= since ? last : null;
}

// Whether no review bot counts for the stand-in on either branch. The proportion stop reads it before it stops
// (extension.mjs stopConsent), so it never stops on overflow no filing could take.
export const noBotSet = (policies) => [policies.policy, policies.basePolicy].some((config) => {
  const reviewer = config?.github?.reviewer;
  return typeof reviewer !== 'string' || reviewer === '' || reviewer.toLowerCase() === 'none';
});
export const NO_BOT_SET = 'no review bot is set (github.reviewer) on the default branch or the base, and no stand-in counts without one';
// Why the review bot did not pass `head` for the stand-in, with its kind (merge-trust.mjs botVerdict), or null: `unset`
// when either branch sets none, `pending` while its pass may still come, `failed` when no wait brings it.
export const botOf = (policies, trail, head) => (noBotSet(policies) ? { kind: 'unset', why: NO_BOT_SET } : botVerdict(trail, head, policies.policy.github.reviewer));

// Why the stand-in may not be recorded or stand for `head`, whatever its issue says: { problem, bot? }, or null. The
// review trail reads another base than `base`, the one `policies` were read for (merge-trust.mjs baseMovedProblem); full
// autonomy is off; the review bot did not pass exactly that head (`bot`, { kind, why }: botOf's, where only a `pending`
// kind is one a wait may clear); or a sign-off of the Human's is
// owed on that head, recomputed now from the trail's changed files and both branches' policies (waiver.mjs
// signoffOwed), since the stand-in decides the round cap alone and never a sign-off. `signoffs` replaces the sign-off
// store in tests. A read that fails is a problem too, never a throw. `consent`, given by the residual and security
// stand-ins (full-autonomy.mjs residualConsent), takes full autonomy's place in that check; the round cap's stand-in
// gives none, so it asks for full autonomy itself, but at the proportion stop, where capConsent gives the same consent.
export function standInProblem({ state, head, base, autonomy, consent = null, policies, trail, forge, repo, host, pr, prefix, signoffs = null }) {
  const moved = baseMovedProblem(trail, base);
  if (moved) return { problem: moved };
  consent ??= capConsent({ state, head, autonomy, policies, base });
  if (consent) {
    if (!consent.on) return { problem: consent.why };
  } else if (!autonomy?.on) return { problem: `full autonomy is off (${autonomy?.why ?? 'it was not read'})` };
  const bot = botOf(policies, trail, head);
  if (bot) return { problem: `it never stands in for the review bot, and ${bot.why}`, bot };
  if (typeof prefix !== 'string') return { problem: 'the project\'s folder in the repository cannot be read, so the flows the Human signs off cannot be told' };
  let owes;
  try {
    const listed = wholeTrail(forge, trail, { repo, host, number: pr });
    owes = listed.filesProblem ?? signoffOwed({ state, head, trail: listed, policies, prefix, repo, pr, signoffs });
  } catch (error) {
    owes = `the changed files or the sign-off store could not be read (${firstLine(error)})`;
  }
  return owes ? { problem: `it never stands in for a sign-off the Human owes, and ${owes}` } : null;
}

// Why the comment the entry names does not stand on the pull request: { problem, unread? }, or null. It is found among
// the review trail's comments, or, when the trail gives only its first page of them, read by its id through `forge`,
// held to pull request `pr` of `repo`: a read that fails is `unread`, no stale filing. It stands only while its body is
// still `posted`, the one the writer posted for this head, issue, and finding ids (commentBody, or the residual stand-in's
// residual-filed.mjs residualComment, any of a list of them), line endings aside; null when the entry cannot give it.
export function commentProblem({ trail, entry, posted, forge, repo, host, pr }) {
  let found = (Array.isArray(trail?.comments) ? trail.comments : []).find((comment) => String(comment?.id) === String(entry.comment));
  if (!found && trail?.commentsComplete === false && Number.isSafeInteger(entry.comment)) {
    let read;
    try {
      read = forge.comment(repo, entry.comment, { host, pr });
    } catch (error) {
      return { problem: `the comment that names the stand-in could not be read (${firstLine(error)})`, unread: true };
    }
    found = isObject(read) ? { id: read.id, login: read.user?.login ?? null, body: read.body } : null;
  }
  if (!found) return { problem: 'the comment that names the stand-in is not on the pull request' };
  const viewer = typeof trail.viewer === 'string' ? trail.viewer.toLowerCase() : null;
  if (!viewer || String(found.login ?? '').toLowerCase() !== viewer) return { problem: 'the comment that names the stand-in is not by the gh user' };
  const body = typeof found.body === 'string' ? found.body.replace(/\r\n/gu, '\n').trim() : '';
  if (posted === null || ![posted].flat().includes(body)) return { problem: 'the comment that names the stand-in no longer says what was filed: this head, the issue, and every finding id the entry records' };
  return null;
}

// The body at `head` as the review trail gives it, for acceptanceProblem: settled.mjs bodyAccepts over it, under the
// default branch's residuals section.
export function trailAccepts(trail, policies) {
  let matches = null;
  return (entry, raised) => {
    matches ??= bodyAccepts(typeof trail?.body === 'string' ? trail.body : '', policies.policy.github.pullRequest?.residuals?.section);
    return matches(entry, raised);
  };
}

// The whole text of the cap's follow-up issue (security-filed.mjs fixedIssue, whose arguments `args` are), or null where
// the session writes it: `covered`, what the stand-ins stood for on the head, holds no security finding, or the
// repository reads as private.
export const capIssue = (covered, args) => (anySecured(covered) ? fixedIssue(args) : null);

// Whether the entry recorded for `head` stands at merge: { substitute } or { problem, refile }. `base` is the base the
// pull request's view gives, `autonomy` resolveFullAutonomy's answer, `policies` branchPolicies' (or the trail's),
// `trail` the forge's review trail, `forge` reads the issue, the comment, and a rename's old path, `repo`, `url`, `pr`,
// and `host` are the pull request's, `prefix` the project's folder in the repository, `accepts` reads the body at `head`
// (settled.mjs bodyAccepts), the trail's unless given, and `signoffs` replaces the sign-off store in tests. The stand-in
// decides the round cap alone, so standInProblem's every check holds first, a sign-off the Human owes among them.
// `covered`, what the residual and security stand-ins stood for on `head` (residual-filed.mjs standInsCover), lets those
// through (fileableAtCap, acceptanceProblem).
// `refile` is true when the recorded issue or its comment no longer stands and the cap is otherwise one the stand-in may
// decide, so a new filing may. An issue, comment, or sign-off read that fails is a problem, never `refile`; only a body
// read `accepts` makes may throw.
export function filedStands({ state, head, base, autonomy, policies, trail, forge, repo, url, pr, host = null, prefix = null, accepts = null, signoffs = null, covered = null }) {
  const entry = filedFor(state, head);
  if (!entry) return { problem: `no follow-up issue is recorded for head ${short(head)} (\`aidrian pr file-findings\`)` };
  const fileable = fileableAtCap(state, head, { covered });
  const blocked = standInProblem({ state, head, base, autonomy, policies, trail, forge, repo, host, pr, prefix, signoffs });
  if (blocked) return { problem: blocked.problem };
  if (!fileable.ok) return { problem: fileable.why };
  // The trail's body is of exactly `head`: botVerdict refused a trail of any other.
  const held = acceptanceProblem(state, head, accepts ?? trailAccepts(trail, policies), covered);
  if (held) return { problem: held };
  const refile = (problem) => ({ problem, refile: true });
  const unfiled = fileable.ids.filter((id) => !(Array.isArray(entry.findings) && entry.findings.includes(id)));
  if (unfiled.length) return refile(`the recorded issue does not file ${unfiled.join(', ')}`);
  let issue;
  // An issue the forge could not read is no stale filing: the merge reads it again.
  let unread = false;
  const reading = { issue: (...args) => {
    try {
      return forge.issue(...args);
    } catch (error) {
      unread = true;
      throw error;
    }
  } };
  const ids = Array.isArray(entry.findings) && entry.findings.every(isFindingId) ? entry.findings : null;
  const fixed = capIssue(covered, { forge, repo, host, pr, ids: ids ?? fileable.ids });
  const shown = (found) => {
    const problem = issueProblem(found, fixed);
    if (problem && !fixed.read) unread = true;
    return problem;
  };
  try {
    issue = followUp(reading, { pr, issue: issueRef(entry.issue) }, { repo, url, since: state.outcome.at, ids: fileable.ids, shown });
  } catch (error) {
    return unread ? { problem: firstLine(error) } : refile(firstLine(error));
  }
  if (!issue.labels.includes(SUBSTITUTE_LABEL)) return refile(`issue ${issue.ref} does not carry the ${SUBSTITUTE_LABEL} label`);
  const posted = ids && typeof entry.issue === 'string' ? commentBody({ head, issue: entry.issue, url: typeof entry.url === 'string' ? entry.url : null, ids, proportion: proportionStopped(state, head) }) : null;
  const comment = commentProblem({ trail, entry, posted, forge, repo, host: host ?? (typeof url === 'string' ? hostOf(url) : null), pr });
  if (comment) return comment.unread ? { problem: comment.problem } : refile(comment.problem);
  return { substitute: { kind: ROUND_CAP_FILED, head: entry.head, issue: issue.ref, findings: fileable.ids } };
}

// The comment the writer posts: the marker, then what stood in for the Human, for which head, the issue, and the ids.
// `proportion` words it for the proportion stop (proportionStopped), which the merge reads from the same record.
export function commentBody({ head, issue, url, ids, proportion = false }) {
  if (proportion) {
    return [
      commentMarker(head),
      `**Proportion stop: the overflow is filed, in place of the Human's answer** (\`${ROUND_CAP_FILED}\`, proportion stop)`,
      '',
      `The review of \`${short(head)}\` stopped at the proportion stop, before its round limit. Under the team's auto-merge consent or full autonomy, its open ${ids.length === 1 ? 'finding' : 'findings'} outside the files the pull request first changed, ${ids.join(', ')}, ${ids.length === 1 ? 'is' : 'are'} filed as ${issue}${url ? ` (${url})` : ''}, and this head may merge with no answer of the Human at the stop. A new head voids this.`,
    ].join('\n');
  }
  return [
    commentMarker(head),
    `**Round cap: the open findings are filed, in place of the Human's answer** (\`${ROUND_CAP_FILED}\`, full autonomy)`,
    '',
    `The review of \`${short(head)}\` stopped at its round limit. Under full autonomy, its open ${ids.length === 1 ? 'finding' : 'findings'} ${ids.join(', ')} ${ids.length === 1 ? 'is' : 'are'} filed as ${issue}${url ? ` (${url})` : ''}, and this head may merge with no answer of the Human at the cap. A new head voids this.`,
  ].join('\n');
}

// The review trail of pull request `pr` and both branches' policies as the filing reads them for base `base`: the
// trail's own branch files where they stand in (trailPolicies), else read again (branchPolicies). A trail on another
// base throws (merge-trust.mjs baseMovedProblem). The writer and the proportion stop's last check (extension.mjs
// stopConsent botBlocks) both read it, so the stop and the filing judge one consent and one verdict under one bot.
export function filingTrail(forge, { repo, host, pr, base, prefix }) {
  const trail = forge.reviewTrail(repo, pr, { host, paths: trailPaths(prefix) });
  const moved = baseMovedProblem(trail, base);
  if (moved) throw new Error(moved);
  return { trail, policies: trailPolicies(trail, { repo, base }, prefix) ?? branchPolicies(forge, { repo, host, base }, prefix) };
}

// `aidrian pr file-findings`: the writer. `deps.forge` replaces the forge (change, issue, reviewTrail, repository,
// contents, conversationComments, postComment, editComment, addLabels, viewer), `deps.repo` the resolved repository,
// `deps.env` the environment, and `deps.autonomy(policies, base)` full autonomy's answer, in tests. Each refusal throws
// and records nothing.
export async function runFileFindings(args, project, config, deps = {}) {
  const opts = parseDelegate(args, 'file-findings');
  const forge = deps.forge ?? forgeFor(undefined);
  const { prRepo } = await import('../review-gate.mjs');
  const repo = deps.repo ?? prRepo(project, opts.pr, opts.repo, forge);
  const pr = opts.pr;
  const { view, current, state, comments, committed, onPr } = await readCurrent(project, config, { forge, repo, pr });
  const head = opts.head ?? current;
  if (!sameCommit(head, current)) throw new Error(`the pull request's head is ${short(current)}, not ${short(head)}: the stand-in binds to the current head`);
  // What a residual or security stand-in recorded for the head claims (residual-filed.mjs), taken below only once it stood.
  const claimed = claimedFor(state, current);
  const cannot = (why) => new Error(`the open findings cannot be filed in place of the Human: ${why}. The Human decides at the cap, as the merge guard's denial says`);
  if (!fileableAtCap(state, current, { covered: claimed }).ok) throw cannot(fileableAtCap(state, current, { covered: claimed }).why);
  const host = typeof view.url === 'string' ? hostOf(view.url) : null;
  const prefix = deps.prefix ?? knownPrefix(project.root);
  if (!host || prefix === null) throw new Error('cannot read the pull request\'s host, or the project\'s folder in the repository');
  const { trail, policies } = filingTrail(forge, { repo, host, pr, base: view.baseRefName, prefix });
  const autonomy = deps.autonomy ? deps.autonomy(policies, view.baseRefName) : resolveFullAutonomy({ project, policies, base: view.baseRefName });
  // At the proportion stop the team's auto-merge consent backs the filing too (capConsent); at the round cap, full autonomy alone.
  const consent = capConsent({ state, head: current, autonomy, policies, base: view.baseRefName });
  if (consent && !consent.on) throw new Error(`${consent.why}: the Human decides at the proportion stop, as the merge guard's denial says`);
  if (!consent && !autonomy.on) throw new Error(`full autonomy is off (${autonomy.why}): the Human decides at the cap, as the merge guard's denial says`);
  const bot = botOf(policies, trail, current);
  if (bot) throw new Error(`no stand-in counts without the review bot's pass of head ${short(current)}: ${bot.why}`);
  // A sign-off the Human owes on the head, which the stand-in never decides: the merge would refuse the filing.
  const owed = standInProblem({ state, head: current, base: view.baseRefName, autonomy, policies, trail, forge, repo, host, pr, prefix, signoffs: deps.signoffs ?? null });
  if (owed) throw new Error(`the open findings cannot be filed in place of the Human: ${owed.problem}`);
  const cover = standInsCover({ project, config, state, head: current, base: view.baseRefName, autonomy, policies, trail, forge, repo, url: view.url, pr, host, prefix, signoffs: deps.signoffs ?? null, runHost: deps.host, reads: deps.reads });
  if (cover.problem) throw cannot(`the ${cover.kind.noun} filed for this head cannot stand in for the Human: ${cover.problem}`);
  const { covered } = cover;
  const fileable = fileableAtCap(state, current, { covered });
  if (!fileable.ok) throw cannot(fileable.why);
  // An acceptance on record the body at the head no longer holds, as filedStands reads it at merge: the merge would
  // refuse the filing, so nothing is filed, labelled, or posted.
  const held = acceptanceProblem(state, current, trailAccepts(trail, policies), covered);
  if (held) throw new Error(`the open findings cannot be filed in place of the Human: ${held}. Nothing is filed`);
  const issue = followUp(forge, { pr, issue: opts.issue }, { repo, url: view.url, since: state.outcome?.at ?? null, ids: fileable.ids, shown: refusedIssue(capIssue(covered, { forge, repo, host, pr, ids: fileable.ids })) });
  const number = issueRef(issue.ref).number;
  try {
    forge.addLabels(repo, pr, [SUBSTITUTE_LABEL], { host });
    forge.addLabels(repo, number, [SUBSTITUTE_LABEL], { host });
  } catch (error) {
    throw new Error(`could not label the pull request and issue ${issue.ref} ${SUBSTITUTE_LABEL} (${String(error?.message ?? error).split('\n')[0]}): nothing is recorded`);
  }
  let posted;
  try {
    posted = forge.postComment(repo, pr, commentBody({ head: current, issue: issue.ref, url: issue.url, ids: fileable.ids, proportion: proportionStopped(state, current) }), { host });
  } catch (error) {
    throw new Error(`could not post the comment that names the stand-in (${String(error?.message ?? error).split('\n')[0]}): nothing is recorded, and the merge waits`);
  }
  if (!Number.isSafeInteger(posted?.id)) throw new Error('the forge gave no id for the comment that names the stand-in: nothing is recorded, and the merge waits');
  const env = deps.env ?? process.env;
  const by = runGit(['config', 'user.name'], project.root).stdout.trim() || 'unknown';
  const entry = { kind: ROUND_CAP_FILED, head: current, issue: issue.ref, url: issue.url, findings: fileable.ids, comment: posted.id, by, session: sessionIdentity(env).session ?? null, at: new Date().toISOString() };
  state.substitutes = [...(Array.isArray(state.substitutes) ? state.substitutes : []), entry];
  writeLocalState(project, state, { repo, decide: unchangedReview(pr, undefined,
    `the review record of #${pr} changed while the stand-in was recorded: run again`) });
  let summaryError = null;
  if (onPr) {
    const { postContext } = await import('./dispatch.mjs');
    const io = { comments: () => comments, post: (body) => forge.postComment(repo, pr, body), edit: (id, body) => forge.editComment(repo, id, body), viewer: () => forge.viewer() };
    summaryError = publishState(state, io, 'findings filed at the round cap', postContext({ forge, repo, n: pr, project, configs: [committed, config], env }));
  }
  const next = `merge with \`${mergeHint({ where: `${host}/${repoName(repo) ?? repo}`, pr, head: current })}\`: the merge guard and \`aidrian pr auto-merge --check\` take this stand-in only for a merge that names that head, after reading the issue, the comment, and the review bot's pass again`;
  const substitute = { kind: entry.kind, head: entry.head, issue: entry.issue, url: entry.url, findings: entry.findings, comment: entry.comment };
  console.log(JSON.stringify({ status: 'recorded', pr, substitute, next, ...(summaryError ? { summary_error: summaryError } : {}) }, null, 2));
  return 0;
}

const UNREAD = ' The follow-up issue recorded for this head could not be checked on the forge in time: merge again.';

// What the merge guard makes of the stand-in for a denial at the round cap: { allow, route, take? }. Nothing is read
// unless the record holds an entry for `head` and this machine's autonomy.full is not off, or holds none at a cap the
// stand-in may file and autonomy.full is on in this machine's local file; the forge's reads, the view when the guard's
// own lacks the base, git's project folder, the review trail (memo's, when the unattended waiver read it), and the
// issue, all fall in the hook's one deadline (waiver.mjs budgetedForge), and a read that fails refuses. With no entry,
// or one whose issue or comment no longer stands (filedStands `refile`), at such a cap with autonomy.full on in the
// local file, `route` names the command once what the writer checks before filing holds (standInProblem, and no
// acceptance held against the body at the head, acceptanceProblem); before the review bot passed the head, it names
// waiting for the bot instead (BOT_WAIT) while that pass is pending, unless such an acceptance is held, and otherwise
// nothing, a bot that is unset or whose review of the head did not pass included. `take`, for a project run's
// session (`memo.run`), writes the `substituted` row once every other check of the merge passed (merge-review.mjs
// takeWaived). `forge` is budgetedForge's `make`, the test seam, as for the waiver. `shared` is the merge's own
// snapshot, which the judge's waiver reads after this (waiver.mjs startOpen, guardWaiver): the one start check, git's
// solo answer, the view, and the review trail, so a stand-in that read and failed leaves the waiver its window and reads
// nothing twice.
export function guardFiled(args) {
  try {
    return readFiled(args);
  } catch {
    return { allow: false, route: filedFor(args.state, args.head) ? UNREAD : '' };
  }
}

// The command that records the stand-in, `flag` its ` --repo` (remotes.mjs repoFlag) or ''.
export const fileCommand = ({ pr, head, flag = '' }) => `aidrian pr file-findings ${pr} --issue <issue> --head ${head}${flag}`;
// The consent a route names: full autonomy at the round cap, and at the proportion stop either consent (capConsent).
const consentWords = (proportion) => (proportion ? 'Under the team\'s auto-merge consent or full autonomy (docs/config.md#the-proportion-stop)' : 'Under full autonomy (docs/config.md#full-autonomy)');
// The route to record the stand-in, a new one when `again`, with the issue's whole text when `fixed` gives it (capIssue).
const fileRoute = ({ pr, head, ids, flag = '', again = false, fixed = null, proportion = false }) => ` ${consentWords(proportion)}, no answer of the Human is needed: file what the review left open as one ${again ? 'new ' : ''}open follow-up issue that names pull request #${pr} and every open finding's id (${ids.join(', ')})${issueAsk(fixed)}, run \`${fileCommand({ pr, head, flag })}\` as its own command, and merge naming that head; it refuses, and records nothing, where ${proportion ? 'neither is on' : 'full autonomy is off'}.`;
// The phrase a refusal carries while the review bot's pass of the head is pending. The skills read the gate's `route`
// (pr-auto-merge.mjs), never this text, to wait for the bot and ask again.
export const BOT_WAIT = 'wait for the review bot\'s pass of head';
// The route while the review bot's pass of the head is pending: no filing stands without that pass, so the session waits
// for it. A bot that is unset, or whose review of the head did not pass, gets no route: no wait brings that pass.
export const waits = (blocked) => blocked?.bot?.kind === 'pending';
export const waitRoute = ({ head, why, proportion = false }) => ` ${consentWords(proportion)}, the open findings may be filed in place of the Human's answer only once the review bot passed this head, and ${why}: ${BOT_WAIT} ${short(head)}, then ask again.`;
// The route a cap the stand-in may file gets from standInProblem's answer `blocked`, or none. `held`, an acceptance on
// record the body no longer holds (acceptanceProblem), names none: the writer refuses that filing, and the merge too.
const routeOf = ({ blocked, held = null, pr, head, ids, flag, fixed, proportion = false }) => (held ? '' : blocked ? (waits(blocked) ? waitRoute({ head, why: blocked.bot.why, proportion }) : '') : fileRoute({ pr, head, ids, flag: flag(), fixed: fixed(), proportion }));

// The local half of solo (full-autonomy.mjs resolveFullAutonomy's `localSolo`) for a hook, each git read within `limit`
// (in-force.mjs boundedReads): null while this machine sets autonomy.full itself, so nothing is read, and false when a
// read fails or runs out of time.
export function boundedSolo(project, limit) {
  if (project.localFullAutonomy !== 'unset') return null;
  try {
    return localRefSolo(project, limit) && mayFollowTeamDefault(project, limit());
  } catch {
    return false;
  }
}

// The forge's reads of the merge for the stand-in, after the one start check: { reads, seen, base, host, home, prefix,
// trail, policies }, { wrong } when gh found another pull request than the merge names or the trail reads another base,
// or null when a read did not answer in time. A read that fails throws.
export function readMerge({ project, pr, repo, view, forge, startedAt, now, memo, destination, shared, deadline }) {
  if (!startOpen(shared, startedAt, now)) return null;
  const reads = budgetedForge(forge ?? ((options) => forgeFor(project.root, options)), deadline, now);
  const seen = view?.baseRefName && view?.url ? view : (shared?.view ?? reads.change(String(pr), 'number,headRefOid,baseRefName,url', { repo: destination ? `${destination.host}/${destination.repo}` : repo }));
  if (shared && seen?.baseRefName && seen?.url) shared.view = seen;
  const base = typeof seen?.baseRefName === 'string' && seen.baseRefName !== '' ? seen.baseRefName : null;
  const at = typeof seen?.url === 'string' ? pullUrl(seen.url) : null;
  const host = at?.host ?? (typeof seen?.url === 'string' ? hostOf(seen.url) : null);
  const home = typeof seen?.url === 'string' ? repoName(seen.url) : null;
  if (!base || !host || !home) return null;
  if (destination && (!at || at.host !== destination.host || `${at.owner}/${at.name}`.toLowerCase() !== destination.repo || at.number !== destination.number)) {
    return { wrong: `gh found ${seen.url}, not the pull request the merge names` };
  }
  const rest = Math.floor(deadline - now());
  const prefix = rest > 0 ? knownPrefix(project.root, { timeout: Math.min(1000, rest) }) : null;
  if (prefix === null) return null;
  const key = trailKey(home, host, pr, prefix);
  const trail = memo?.trail?.key === key ? memo.trail.value : reads.reviewTrail(home, pr, { host, paths: trailPaths(prefix) });
  if (memo) memo.trail = { key, value: trail };
  if (shared) shared.trail = { key, value: trail };
  const moved = baseMovedProblem(trail, base);
  if (moved) return { wrong: moved };
  const policies = trailPolicies(trail, { repo: home, base }, prefix) ?? branchPolicies(reads, { repo: home, host, base }, prefix);
  return { reads, seen, base, host, home, prefix, trail, policies };
}

function readFiled({ project, state, pr, head, named = false, repo = null, view = null, forge = null, startedAt, now = Date.now, memo = null, destination = null, unattended = false, shared = null }) {
  const none = { allow: false, route: '' };
  const local = project.localFullAutonomy;
  // At the proportion stop the team's auto-merge consent backs the filing with no machine switch (capConsent), so this
  // machine's autonomy.full gates nothing there; standInProblem reads the consent below.
  const proportion = proportionStopped(state, head);
  const machine = proportion || local === 'on';
  if (!proportion && local !== 'on' && local !== 'unset') return none;
  // A residual or security stand-in recorded for the head (residual-filed.mjs) may cover what holds the cap: the ids it
  // claims decide whether anything is read, and it covers them only once it stood, read below with the rest.
  const fileable = fileableAtCap(state, head, { covered: claimedFor(state, head) });
  const entry = filedFor(state, head);
  const deadline = startedAt + WAIVER_DEADLINE_MS;
  const merge = { project, pr, repo, view, forge, startedAt, now, memo, destination, shared, deadline };
  const limit = boundedReads(deadline, now);
  const coverOf = (read, autonomy) => standInsCover({ project, state, head, base: read.base, autonomy, policies: read.policies, trail: read.trail, forge: read.reads, repo: read.home, url: read.seen.url, pr, host: read.host, prefix: read.prefix, limit });
  // Named only where this machine turned full autonomy on itself, or at the proportion stop, whose consent needs no
  // machine switch, so a denial elsewhere reads as before, and only once what the writer checks before filing holds: a
  // filing the merge would refuse is never routed to.
  if (!entry) {
    if (!fileable.ok || !machine) return none;
    const read = readMerge(merge);
    if (!read || read.wrong) return none;
    const autonomy = resolveFullAutonomy({ project, policies: read.policies, base: read.base, ...(proportion ? { localSolo: boundedSolo(project, limit) } : {}) });
    const { covered = null } = coverOf(read, autonomy);
    const cap = fileableAtCap(state, head, { covered });
    if (!cap.ok) return none;
    const blocked = standInProblem({ state, head, base: read.base, autonomy, policies: read.policies, trail: read.trail, forge: read.reads, repo: read.home, host: read.host, pr, prefix: read.prefix });
    const held = !blocked || waits(blocked) ? acceptanceProblem(state, head, trailAccepts(read.trail, read.policies), covered) : null;
    return { allow: false, route: routeOf({ blocked, held, pr, head, ids: cap.ids, flag: () => repoFlag(project, read.home, limit()), fixed: () => capIssue(covered, { forge: read.reads, repo: read.home, host: read.host, pr, ids: cap.ids }), proportion }) };
  }
  const cannot = (why) => ({ allow: false, route: ` The follow-up issue recorded for this head cannot stand in for the Human at the round cap: ${why}.` });
  if (!fileable.ok) return cannot(fileable.why);
  if (!named) return cannot(`it stands only for a merge that names its head: merge with \`${mergeHint({ pr, head })}\``);
  if (unattended && !destination) return cannot(`it stands only for a merge that names its host and repository in its own words: merge with \`${mergeHint({ pr, head })}\``);
  const localSolo = boundedSolo(project, limit);
  if (localSolo !== null) {
    if (shared) shared.localSolo = localSolo;
    // At the proportion stop the team's auto-merge consent may still back it (capConsent): full autonomy then reads off.
    if (!localSolo && !proportion) return cannot(`full autonomy is off on this machine (autonomy.full in ${project.paths.local} is unset, and the project does not run solo here)`);
  }
  const read = readMerge(merge);
  if (!read) return { allow: false, route: UNREAD };
  if (read.wrong) return cannot(read.wrong);
  const { reads, seen, base, host, home, prefix, trail, policies } = read;
  const autonomy = resolveFullAutonomy({ project, policies, base, localSolo });
  const cover = coverOf(read, autonomy);
  if (cover.problem) return cannot(`the review left a finding that only the Human lets merge, and the ${cover.kind.noun} filed for this head cannot stand in for the Human: ${cover.problem}`);
  const stands = filedStands({ state, head, base, autonomy, policies, trail, forge: reads, repo: home, url: seen.url, pr, host, prefix, covered: cover.covered });
  if (stands.problem) {
    const denied = cannot(stands.problem);
    // `refile` comes only once standInProblem held, so a new filing may stand.
    if (!stands.refile || !machine) return denied;
    const fixed = capIssue(cover.covered, { forge: reads, repo: home, host, pr, ids: fileable.ids });
    return { ...denied, route: `${denied.route}${fileRoute({ pr, head, ids: fileable.ids, flag: repoFlag(project, home, limit()), again: true, fixed, proportion })}` };
  }
  if (!memo || memo.run === undefined) return { allow: true, route: '' };
  const late = () => now() > deadline;
  const take = () => {
    if (late()) return 'the hook ran out of time to write the stand-in to the project run\'s ledger';
    // The residual and security stand-ins' rows and the cap's together, in one locked write: a budget of theirs may refuse
    // the merge, and a ledger without room for every row writes none.
    const substitutes = [...cover.substitutes.map((each) => ({ ...each, limit: STAND_IN_MERGES })), stands.substitute];
    return substitutedRow({ home: memo.home ?? project, run: memo.run, pr, head, substitutes, waitMs: Math.max(0, Math.min(1000, Math.floor(deadline - now()))) });
  };
  return { allow: true, route: '', take };
}

// Writes the `substituted` row of `substitute` for `pr` at `head` to project run `run`'s ledger, under its lock: why it
// could not, or null. `home` is the run's main checkout, whose config names its state folders. With `limit`, the run's
// budget of stand-ins of that kind (residual-filed.mjs STAND_IN_MERGES), the pull requests other than `pr` with such a
// row are counted under the same lock, and at `limit` the row is refused, so parallel sessions never pass it together.
// `substitutes`, in place of `substitute` and `limit`, writes a row for each, each with its own `limit`, in one locked
// write: all, or none when one is refused or the ledger has no room for all.
export function substitutedRow({ home, run, pr, head, substitute = null, waitMs = 1000, now = Date.now(), limit = null, substitutes = [{ ...substitute, limit }] }) {
  if (typeof run !== 'string') return 'this session\'s mark names a project run that cannot be read, so the stand-in cannot be written to its ledger';
  let place = null;
  try {
    place = runAt({ project: home, config: loadConfig(home).config, run });
  } catch {}
  if (!place) return `the ledger of project run ${run} cannot be read, so the stand-in cannot be written to it`;
  let answer;
  try {
    answer = appendToRun(place.state, run, (found) => {
      for (const each of substitutes) {
        if (!Number.isInteger(each.limit)) continue;
        const taken = new Set(found.rows.filter((row) => row?.event === 'substituted' && row.kind === each.kind && Number.isInteger(row.pr) && row.pr !== pr).map((row) => row.pr));
        if (taken.size >= each.limit) return { problem: `project run ${run} merged ${taken.size} pull requests on a ${each.kind} stand-in already, its most (${each.limit}): park the issue for the Human` };
      }
      return { rows: substitutes.map((each) => ({ event: 'substituted', kind: each.kind, pr, head, issue: each.issue, findings: each.findings, at: new Date(now).toISOString() })) };
    }, { waitMs });
  } catch (error) {
    return `the ledger of project run ${run} could not be locked or written to record the stand-in (${String(error?.message ?? error).split('\n')[0]}); try the merge again`;
  }
  // appendToRun refuses some writes without throwing, as a ledger with no room left for the row: that refuses the merge too.
  return answer?.problem ? `the stand-in cannot be written to the ledger of project run ${run}: ${answer.problem}` : null;
}
