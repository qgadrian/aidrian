// `aidrian pr auto-merge [PR] --check [--json] [--standalone]`: whether a session may merge this pull request without asking; without
// `--check`, whether it merged too (runAutoMergeCommand). It is on only
// when all of these hold, and the first that fails is the reason it is off:
//   1. team: both the repository's default branch and the pull request's base allow it. `github.autoMerge` is read
//      from GitHub, as the pull request's repository commits it on each branch now: never from the working copy, its
//      folder override, or a local ref, so a pull request cannot raise its own ceiling, a feature base cannot raise the
//      default branch's, a fork checkout reads the upstream's, and no stale fetch keeps an old one. The strategy and
//      the cleanup come from the default branch. For a project run's driver no Human attends, a pull request of another
//      repository than its run's is a merge from another project (review/from-projects.mjs): `team` also needs both
//      branches to list the run's repository in `github.autoMerge.fromProjects`, and gateVerdict holds the rest to it.
//   2. checks: the default branch names `github.requiredChecks`, and the working copy's three check lists and its
//      `state.dir` are the default branch's. A named check that has not registered is pending, and a draft none of them
//      passed on is unproven, so naming them keeps a draft's partial set of checks from reading as ready. `aidrian pr checks` reads the working copy, so equal lists
//      make its verdict the default branch's policy, and a branch cannot relax the lists that judge its own merge. The
//      review record is read from `state.dir`, so a branch cannot point it at a record of its own. A working copy config
//      that cannot be read, or has errors, is off too.
//   3. paths: gh lists every changed file with its change type, a rename counts as a deletion of its old path and an
//      addition of its new one, and none is one that instructs an AI session or runs in CI (GUARDED_PATHS, every host's
//      instruction files among them), or a knowledge doc the start hook loads into every session, or a file of the knowledge folder that names
//      them, as the default branch commits its indexes (startDocs), which must be readable, unless both branches commit
//      `github.autoMerge.includeGuardedPaths` true, which lifts those refusals alone, never for a workflow or action
//      path (WORKFLOW_PATHS), which no key and no branch lifts, and never for a policy
//      file (POLICY_PATHS). None, with the key on or off, is one of the files the gate reads its policy from,
//      including a folder the pointer file names (branchPolicies' policyFiles), unless both branches also commit
//      `github.autoMerge.includePolicyFiles` true, which lifts those two refusals too (includesPolicyFiles). `gh pr view` lists at most 100 files,
//      and gives no old path of a rename, so a longer list, or one that holds a rename, is read whole from the forge's
//      full list (wholeFiles), at the head and the base commit the view gave. One of more than 300 files is off.
//   4. local: the main checkout's local file turns it on (project.localAutoMerge), or sets nothing under the default
//      branch's `github.autoMerge.default` "on".
//   5. author: the pull request is the gh user's own.
//   6. outsider: every issue comment, review, and inline comment is by a member of the repository, or by the default
//      branch's `github.reviewer` bot. It reads only these lists, so text that reaches a run another way, such as an
//      issue, is not seen.
//   7. review: nobody's latest review requests changes, and this machine's review record (lib/review/state.mjs), scoped
//      to the pull request's repository, holds the outcome `received` on exactly the pull request's current head,
//      and nothing is owed. A `received` or `none_needed`, and a `round_limit` a waiver or stand-in below lets through,
//      counts only under the review settings it was planned under (plannedProblem, settingsProblem): the outcome's
//      `settings`, which the review step records (review/step.mjs prepareStep), name the pull request's base, and their
//      digest is that of the `review` group both the default branch and the base commit now, as the policies above read
//      them; a record with none, another base, a group that differs, a config that does not parse, or an error in either
//      branch's `review` group is off, naming the keys. A waiver above low through an accepted residual, on any pass record, keeps it off too, also
//      after the waiver ends, until a listing holds the finding as fixed, or until the body no longer lists it and a pass
//      of exactly the head carries it as ended, having weighed it again (settled.mjs heldWaiver, bodyAccepts): the gate then
//      reads the body through the forge, at the head, once. So does a fix_now finding above low that a residual line of the
//      body accepted, or one marked security since, while the record holds it accepted (findings.mjs bodyAcceptedHeld). A
//      low one lets it through only while the body at the head, read the same way, still names it; else the review step
//      runs again first. So does a finding above low the disposition table accepted on its reviewer's own axes, and a
//      late low the late-round rule accepted that is marked security, while a pass record holds it or a ruling on it
//      (findings.mjs stepAcceptedHeld). All hold under a judge's waiver at the round cap too (bodyProblem, stepProblems).
//      `round_limit` on exactly the head counts in place of `received` only with a judge's `waive` verdict that stands for
//      that head under the unattended waiver (lib/review/waiver-stand.mjs waivedReview): the team's
//      `github.unattendedWaiver.allow` on both branches, read with the policies above, and this machine's switch; every
//      finding open at the cap a local reviewer's of medium severity or lower and no security finding; the judge in the
//      recording session's dispatch log; under a project run, fewer than WAIVED_MERGES waived merges; and the review
//      bot's pass of exactly the head, read in the review trail, attended or not. A verdict never stands in for the bot.
//      A sign-off the Human owes on the head, found before any verdict is read, stops as merge trust does: reason
//      `trust`, `trust: "signoff"`, naming the flow and the class of the decision. The closing-word check holds a
//      waived merge too, and comes first.
//      Under full autonomy, `round_limit` on exactly the head counts in its place, before any judge's verdict, when the
//      record holds a follow-up issue `aidrian pr file-findings` recorded for that head (lib/review/round-cap-filed.mjs
//      filedStands), attended or not, and only while full autonomy is on under the policies above, or, at the
//      proportion stop, the team's github.autoMerge.allow (round-cap-filed.mjs capConsent), so with neither no
//      read of the stand-in's is made: a review trail of the base the policies above were read for; full autonomy on
//      under both branches' policies as that trail gives them (trailPolicies, else read again), which the rest of the
//      stand-in's decision takes too; the review bot's pass of exactly the head; no sign-off the Human owes on the head,
//      read again from the trail's files and those policies; every open finding medium or lower at its peak and none a
//      security finding; no acceptance on record held against the body at the head (acceptanceProblem); and the issue,
//      its label, and the stand-in's comment, still as the writer posted it, read again on the forge. A comment read
//      that fails refuses it, and the judge's verdict below is tried. The line and --json `substitutes` name it. With no
//      such issue recorded, or one whose issue or comment no longer stands, a cap the stand-in may decide names the
//      command in its refusal while full autonomy is on, once the bot passed the head, and waiting for the bot while its
//      pass is pending (round-cap-filed.mjs BOT_WAIT), never for a bot unset or a review of the head that did not pass;
//      neither while an acceptance on record is held against the body at the head, read under the trail's policies.
//      Under full autonomy, or with it off under the team's github.autoMerge.allow on both branches (full-autonomy.mjs
//      residualConsent, which only these two stand-ins read), a table acceptance above low that holds the merge on a
//      `received` or `round_limit` head passes once the residuals `aidrian pr file-residuals` recorded for that head stand, read again
//      (lib/review/residual-filed.mjs residualStands): each medium at its peak and no security finding, the bot's pass
//      of the head, no decision record or ADR changed, the fresh product-manager judge's acceptance proven from the
//      dispatch log and its final report, every other acceptance, the follow-up issue, its label, and the comment. It names them for every
//      reader after it (`covered`), the round cap's stand-in included, and `substitutes` lists it. With none recorded
//      and that consent on, the refusal names `aidrian pr file-residuals <PR> --brief` (residualRoute), only while no
//      brief was issued for the head and what the writer checks first holds, and waits for the bot while its pass is
//      pending (residualWait).
//      A security finding of medium or lower at its peak passes the same way on an entry of its own, `security-filed`,
//      recorded with `--security` and routed first: a security-engineer judge, a citation found in the head's tree, no
//      file of a security flow, and the issue's `security` label too; a security finding held only for being open at the
//      round cap takes full autonomy itself, as the cap's own stand-in does. A high or critical finding never passes.
//      A `none_needed` outcome on exactly that head counts only by pr-auto-merge-docs.mjs noneNeededProblems: its plan
//      reasons are exactly "only files that cannot change behaviour", at depth `none`; `github.autoMerge.unreviewedPaths` is a non-empty
//      list with no error on both the default branch and the base, and names every changed file on each, as the whole path
//      from the project root; and every file of the paths check's whole list is added, modified, or deleted, sorts as `review.nonBehaviour`
//      by the default branch's review lists (a `review.ignore` file is off too), has a safe extension (.md or a raster
//      image), and is no GUARDED_PATHS file, which holds every host's instruction files, and no knowledge doc the start
//      hook loads, with includeGuardedPaths on too, no path with a folder or name that starts with ".", and no test file,
//      fixture, or golden file; and every file still at the head is a regular file there, read from the head's tree:
//      no symbolic link and no submodule. Every list is read from GitHub, never the working copy, so a pull request
//      cannot widen what lets it through. Any other `none_needed` waits for the Human.
//   then closes, only for a session no Human attends whose unattended mark names a project run's issue
//      (closing-words.mjs runClosingContext): the pull request's title, body, and every commit message, read through the
//      forge at exactly the head, name no issue but that one after a closing word, and the title no other key of a team
//      the run knows; and the issues the forge links to close at the merge, by hand in the sidebar included, are that
//      one alone and all of them. The title, the body, and those issues come from one review trail, read after the
//      commits, which merge trust then reads too (closingProblems). A mark it cannot read names no issue, so any
//      counts. Computed from the final review verdict, after every check before it.
//   8. trust, only for a session no Human attends (its unattended mark): the record is this machine's word, which a
//      project run's confined session can write, so the merge also rests on what no such session writes
//      (lib/review/merge-trust.mjs): the default branch's `github.reviewer` bot passed exactly the head on GitHub, read in
//      one call (the forge's reviewTrail), whatever the record's outcome, and the sign-off store holds the Human's
//      sign-off on exactly the head of every flow the record names for it and every flow the changed files, as GitHub
//      lists them, may select (flowsFloor). With no bot set, it is off. Its reason is `trust`. An attended run reads none.
//      In every session, attended or not, the record alone keeps it off, reason `trust` with `bot`, while a pass that
//      counts for the head holds the bot's settled answer (review/settled-bot.mjs): the bot never passed that head.
// gh reads, each through the forge facade (lib/forges): one `gh pr view` for the number, head, base, author, URL, files,
// and reviews; `gh api repos/<repo>` for the default branch; each branch's folder override and config.json through the
// contents API, at `refs/heads/<branch>` (once when the base is the default branch); and, only when the team, the checks,
// the paths, and the machine all allow it, `gh api user` for the login, then the pull request's three comment lists.
// When the view lists fewer files than it counts, or a rename, and the team and the checks allow it, the full file list
// (wholeFiles) and the pull request's head and base again after it, before the login. Then, with a whole list, the default branch's knowledge folder beside its
// config.json and each `.json` index in it (startDocs). Last, once, the review trail: for a judge's verdict at the round
// cap under the unattended waiver, and for a session no Human attends when every other check allows it.
// After every check, on or off, what is based on the head branch (keepBranchWhy).
// The `none_needed` route of the review check reads the head's tree too, one folder at a time, after every other check
// of that route passed; the two configs above hold its lists. The includePolicyFiles lift reads that tree too, in the
// paths check (headPolicyProblem).
// Every `gh api` call names the host of the pull request's URL. A gh failure prints gh's last line of stderr.
// stdout: one line, then the detail lines below, or with --json one object { effective, reason, why, allow, local, strategy,
// deleteBranch, deleteWorktree, keepBranch?, pr, head, repo, base, waived?, trust?, flow?, signoffClass?, substitutes?, route?, others?, othersComplete?,
// guardedPathsLetThrough? }: `why` is the off line's sentence, null when on; `allow` is true only when both branches allow
// it, and the other team values are the default branch's; `waived`, only when the review check passed on a judge's verdict at the
// round cap, is true, as the plain line says too; `trust`, only with the reason `trust`, is `bot` or `signoff`, which half
// of merge trust is missing, as the plain line names it too; with `signoff`, `flow` names the flow and `signoffClass`
// is `security` or `product` (signoffClassOf). `others`, only when off, is every other refusal known without another forge
// read (otherRefusals), each { reason, why }, in the gate's order, and `othersComplete` is false: a check that was not read
// may refuse too. `guardedPathsLetThrough`, only when there are any, names the changed files only the lifts let through
// the paths check. The plain answer gives both on the lines after the first, which no reader of the verdict parses.
// `keepBranch`, only when there is a reason, says why the head branch must stay after the merge (keepBranchWhy), whatever
// the team or the Human chose: `deleteBranch` is false then, and no command given deletes the branch.
// `substitutes`, only when on and one stood in for the Human, lists it: the round cap's { kind, head, issue, findings }
// (review/round-cap-filed.mjs). `route`, only with the reason `review` where full autonomy may answer in the Human's
// place, is what a run does next: { kind, command, issue? }, `issue` the { title, body } the follow-up issue holds and nothing
// else, where it files a security finding and the repository does not read as private, and `kind` `file-residuals` (review/residual-filed.mjs), `file-findings`
// (review/round-cap-filed.mjs), or `await-bot` while the review bot's pass of the head is pending. The gate sets it from
// what it checked, and a sentence may quote text of the branch, so a run reads this field and never a line's words.
// When the reason is local and the local file has errors, they go to stderr.
// Exit 0 on, 1 off, 3 error (an argument, a gh read, or a pull request gh describes only in part); exit 0 merges nothing.
// A failed read of the full file list, or of the head and base after it, is off (paths): the paths check names it.

import path from 'node:path';

import { configFromText, DEFAULTS, loadConfig, resolveAutoMerge, stateDirProblem, strictConfigFromText } from './config.mjs';
import { forgeFor, isTrustedCommenter } from './forges/index.mjs';
import { hostGuardReceipt, writesGuardReceipt } from './guard-receipt.mjs';
import { isObject, resolvedPath, shownPath } from './fs.mjs';
import { knownPrefix, withGitFacts } from './git.mjs';
import { indexedAlways } from './knowledge.mjs';
import { grantUntil, mergeConsent } from './merge-consent.mjs';
import { entryKind, FILE_MODES, noneNeededProblems, planProblem, RELEASE_SCRIPT, startLoadProblem, startUnreadable, treeLookup } from './pr-auto-merge-docs.mjs';
import { configPathIn, foldPath, isGuardedPath, isPluginRepository, isPolicyPath, isWorkflowPath, knowledgeIn, strictConfigPathIn, mayFollowTeamDefault, PLUGIN_REPOSITORY_PATHS, trailPaths } from './project.mjs';
import { hostOf, repoFlag } from './remotes.mjs';
import { feedbackOwed } from './pr-product-feedback.mjs';
import { prNumber, repoName } from './review-gate.mjs';
import { bodyAccepted, flagged, heldForHuman, isFindingId, isSecured, LATE_ACCEPTED, stepAcceptedHeld } from './review/findings.mjs';
import { detectHost, sessionIdentity, UNKNOWN_HOST } from './hosts/index.mjs';
import { driverSource, fromProject, fromProjectsProblems, githubSpelling, isPluginTarget, noForeignRecord, policyLinkProblem } from './review/from-projects.mjs';
import { baseMovedProblem, botProblem, KNOWN_CHANGES, mergeQueueProblem, readHumanSignoffs, signoffVerdict, trustVerdict } from './review/merge-trust.mjs';
import { closingContextOf, closingTextsProblems, forgeClosingProblems, markOnce } from './closing-words.mjs';
import { driverHold } from './run-driver.mjs';
import { provesSession, readUnattendedMark, UNPROVABLE_HOLD } from './unattended-mark.mjs';
import { holdersOf } from './review/holds.mjs';
import { bodyAccepts, heldWaivers, raisedOf } from './review/settled.mjs';
import { countedFor, humanMerge } from './review/settled-bot.mjs';
import { CAPPED, FINISHED, foreignRecordWhy, isSettings, owed, sameCommit, withOwnRecords } from './review/state.mjs';
import { reviewErrorsOf, reviewSettings } from './review/config.mjs';
import { capCauses, waiverKind } from './review/waiver.mjs';
import { runOf, waivedReview } from './review/waiver-stand.mjs';
import { residualConsent, resolveFullAutonomy } from './full-autonomy.mjs';
import { capIssue, fileableAtCap, fileCommand, filedFor, filedStands, proportionStopped, standInProblem, trailAccepts, waitRoute, waits } from './review/round-cap-filed.mjs';
import { issueAsk } from './review/security-filed.mjs';
import { briefTaken, heldAt, residualFor, residualRoute, residualsAt, residualWait, STAND_INS, standInsCover, standProblem } from './review/residual-filed.mjs';
import { heldElsewhere, markProjects, recordFor, scoped } from './rules/github/merge-review.mjs';

// The hold of `session`, or null when a Human attends it: its unattended mark, a pending or unreadable one included, or
// the one its driver mark stands for. This is the plain reading, for every reader that only reports: a session id of no
// readable shape reads as no hold, as it always did, so a read-only command answers the same in a plain shell as in a
// session (pr-signoff-status.mjs).
export const holdOf = (session, options = {}) => readUnattendedMark(session, options) ?? driverHold(session, options);

// The hold a merge decision reads: holdOf, except that a session id of no readable shape (unattended-mark.mjs
// provesSession), as a process whose host variables were unset gives, proves nothing and holds as an unreadable mark
// (UNPROVABLE_HOLD). A caller that cannot prove who it is takes the strictest path, never the most permissive, since an
// agent controls its own environment and an absent variable would otherwise drop merge trust
// (docs/review.md#merge-trust). Only the gate reads this one: a reader that reports rather than decides takes holdOf, so
// no read-only command inherits a refusal from an identity it never needed.
export const mergeHoldOf = (session, options = {}) => (provesSession(session) ? holdOf(session, options) : UNPROVABLE_HOLD);

// Whether `unattended` says no Human attends, with a reader that throws read as unattended: a hold the reader cannot
// give is no proof of a Human, and a row that is stricter without one must not be loosened by a failed read.
export function readsUnattended(unattended) {
  try {
    return unattended() === true;
  } catch {
    return true;
  }
}

export const scopedReview = (records, pr) => scoped(recordFor(records, pr.number, pr.repo), records, pr.repo);

// Both the merge gate and the read-only sign-off check judge the same files, branch policies and scoped record.
export const signoffInputs = (pr, listed, policies, prefix, state, { strict = false } = {}) => ({
  head: pr.head, files: listed.files, complete: true, configs: [policies.policy, policies.basePolicy], prefix,
  policyFiles: policies.policyFiles, state, signoffs: readHumanSignoffs({ repo: pr.repo, pr: pr.number, strict }),
});

export const VIEW_FIELDS = 'number,headRefOid,baseRefName,baseRefOid,author,url,files,changedFiles,reviewDecision,latestReviews';
const SHA = /^[0-9a-f]{40}$/iu;
// The `github` keys `aidrian pr checks` judges by (pr-checks.mjs computeVerdict).
const CHECK_LISTS = ['requiredChecks', 'conditionalChecks', 'ignoreCancelledChecks'];
// The keys that set how far a session may go without the Human, each as a dotted name and its reader: a pull request
// that changed one and merged by itself would raise its own ceiling for every later one, so headPolicyProblem keeps a
// change to any of them the Human's, as it does the check lists.
export const CEILING_KEYS = Object.freeze([
  ['solo', (config) => config.solo],
  ['autonomy.full.allow', (config) => config.autonomy?.full?.allow],
  ['github.reviewer', (config) => config.github?.reviewer],
  ['github.unattendedWaiver.allow', (config) => config.github?.unattendedWaiver?.allow],
  ['review.unattendedSignoff.allow', (config) => config.review?.unattendedSignoff?.allow],
  // The team's committed half of merge consent (lib/merge-consent.mjs), registered as the one scalar it holds and never
  // as the object around it: the comparison below is of each reader's value by `JSON.stringify`, which reads two
  // objects with the same fields in another key order as changed.
  ['github.autoMerge.unattendedGrant.until', grantUntil],
]);

// What a failed gh call says: its last non-empty line of stderr, else the first line of the error's message.
export const ghError = (error) => String(error?.stderr ?? '').split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ??
  String(error?.message ?? error).split('\n')[0];
export const notFound = (error) => /HTTP 404/u.test(`${error?.stderr ?? ''}\n${error?.message ?? ''}`);

// [PR] [--json] [--check] [--standalone], where PR is a number, `#number`, or a pull request URL:
// { target, asJson, check, standalone, unknown }. `--standalone` is how a caller that is no agent session says so
// (gateVerdict): it reaches the standalone path, and authorizes nothing by itself.
export function parseArgs(argv) {
  const positional = argv.filter((arg) => !['--json', '--check', '--standalone'].includes(arg));
  const [first, ...extra] = positional;
  const valid = first === undefined || /^#?\d+$/u.test(first) || prNumber(first) !== null;
  return {
    target: first === undefined ? null : first.replace(/^#/u, ''),
    asJson: argv.includes('--json'),
    check: argv.includes('--check'),
    standalone: argv.includes('--standalone'),
    unknown: valid ? extra[0] ?? null : first,
  };
}

// The pull request as `gh pr view` describes it: { number, head, base, author, repo, host, files, changedFiles,
// reviewDecision, latestReviews }, or a string naming what is missing.
export function readView(view) {
  const { number, headRefOid: head, baseRefName: base, baseRefOid, url, files, changedFiles, reviewDecision, latestReviews } = view ?? {};
  const author = view?.author?.login;
  const host = hostOf(url);
  const repo = typeof url === 'string' ? repoName(url) : null;
  if (!Number.isInteger(number) || typeof base !== 'string' || base === '' || typeof author !== 'string' || author === '' || !host || !repo) {
    return 'gh returned no number, base branch, author, or URL for the pull request';
  }
  if (typeof head !== 'string' || !SHA.test(head)) return `gh returned ${JSON.stringify(head ?? null)} as the head, not a full commit SHA`;
  if (!Array.isArray(files) || files.some((file) => typeof file?.path !== 'string') || !Number.isInteger(changedFiles) || typeof reviewDecision !== 'string' || !Array.isArray(latestReviews)) {
    return 'gh returned no file list, changed-file count, review decision, or latest reviews for the pull request';
  }
  // The base commit GitHub keeps for the pull request, or null, for the policy-file lift (headPolicyProblem) and the full
  // file list (wholeFiles), which refuse without one.
  const baseOid = typeof baseRefOid === 'string' && SHA.test(baseRefOid) ? baseRefOid : null;
  return { number, head, base, baseOid, author, repo, host, files: files.map(({ path, changeType }) => ({ path, changeType })), changedFiles, reviewDecision, latestReviews };
}

// The default branch of `repo` on GitHub, through the forge facade. Throws when gh cannot say.
export function defaultBranch(forge, { repo, host }) {
  let name;
  try {
    name = forge.repository(repo, { host })?.default_branch;
  } catch (error) {
    throw new Error(`could not read the default branch of ${repo} with gh (${ghError(error)})`);
  }
  if (typeof name !== 'string' || name === '') throw new Error(`gh returned no default branch for ${repo}`);
  return name;
}

// The config the branch `branch` of `repo` commits on GitHub now, by committedConfig's rules: its folder override
// first, then that folder's config.json. The ref is `refs/heads/<branch>`, so a tag of the same name never answers.
// A file GitHub does not have (404) is no file; any other failure throws. `prefix` is the project's folder from the top of the
// repository, with its trailing slash: GitHub's paths start at the top, and config paths at the project root. `locate` and
// `parse` find the file and read its text, for a caller that holds a broken file to stricter rules. `seen`, when given,
// collects every path it reads from the top of the repository: the pointer file, then the config.json it located.
// `ref`, when given, reads that commit instead, `branch` then only naming it in a message. `texts`, when given, collects
// { branch, file, text } for each read, `text` null for no file.
export function branchConfig(forge, { repo, host }, branch, prefix = '', { locate = configPathIn, parse = configFromText, seen = null, ref = null, texts = null } = {}) {
  const read = (name) => {
    const file = `${prefix}${name}`;
    seen?.push(file);
    const text = branchText(forge, { repo, host }, branch, file, ref ?? `refs/heads/${branch}`);
    texts?.push({ branch, file, text });
    return text;
  };
  const file = locate(read);
  return parse(read(file), file);
}

// The text of `file`, from the top of the repository, as the branch `branch` of `repo` commits it on GitHub now, at
// `refs/heads/<branch>` or the commit `ref` names, or null when GitHub has no such file (404). Any other failure, or an
// answer with no file content, throws, naming the file and the branch.
function branchText(forge, { repo, host }, branch, file, ref = `refs/heads/${branch}`) {
  let body;
  try {
    body = forge.contents(repo, file, ref, { host });
  } catch (error) {
    if (notFound(error)) return null;
    throw new Error(`could not read ${file} on ${repo} ${branch} with gh (${ghError(error)})`);
  }
  if (body?.type !== 'file' || body.encoding !== 'base64' || typeof body.content !== 'string') {
    throw new Error(`gh returned no file content for ${file} on ${repo} ${branch}`);
  }
  return Buffer.from(body.content, 'base64').toString('utf8');
}

// What the start hook loads into every session, as the default branch `branch` commits it now: { docs, folder }, the
// `always` docs of each `.json` index in the knowledge folder beside `configFile`, the config.json branchPolicies located
// there, and that folder, each from the top of the repository; or a string saying why it cannot be read, which the
// paths check refuses on. No folder there (404) is no docs. Each index is read by the knowledge reader's own rules
// (knowledge.mjs indexedAlways). Only `always` docs: the start hook names no other doc of a bucket to every session.
// A machine's local knowledge sources are on no branch, so none is read.
export function startDocs(forge, pr, branch, configFile, prefix = '') {
  const { repo, host } = pr;
  const folder = knowledgeIn(configFile);
  let listing;
  try {
    listing = forge.contents(repo, folder, `refs/heads/${branch}`, { host });
  } catch (error) {
    if (notFound(error)) return { docs: [], folder };
    return `could not read ${folder} on ${repo} ${branch} with gh (${ghError(error)})`;
  }
  if (!Array.isArray(listing)) return `gh returned no listing of ${folder} on ${repo} ${branch}`;
  const names = listing.filter((entry) => entry?.type === 'file' && typeof entry.name === 'string' && entry.name.endsWith('.json')).map((entry) => entry.name).sort();
  const docs = [];
  for (const name of names) {
    const file = `${folder}/${name}`;
    try {
      const text = branchText(forge, pr, branch, file);
      if (text === null) return `${file} on ${repo} ${branch} was listed, and then GitHub had no such file`;
      docs.push(...indexedAlways(text, file).map((doc) => `${prefix}${doc}`));
    } catch (error) {
      return error.message;
    }
  }
  return { docs, folder };
}

// The team's config at the two branches that decide a ceiling: { main, policy, basePolicy, policyFiles, policyErrors,
// baseErrors, configFile, texts, unread, unreadOn }, the default branch's name, its config, the base's config (the same object when the base is the default
// branch), every path read for them on either branch, each once: the files the gate reads its policy from, including a
// folder the pointer file names; and each config's errors, one line each, whose keys then hold their defaults (the
// same list when the base is the default branch), the config.json path the default branch's read located, from the
// top of the repository, and each read's { branch, file, text }, text null for no file (review/from-projects.mjs
// policyLinkProblem binds them to the branch's tree), the first config.json that did not parse (unreadConfig) or null,
// and the branches whose config.json did not parse, each read once. Read in this order: the default branch, its config, then the base's
// config, each config by branchConfig's reads. `pr` is { repo, host, base }; a null `base` is the default branch, for a
// reader with no pull request (lib/solo.mjs). Throws as defaultBranch and branchConfig do.
export function branchPolicies(forge, pr, prefix = '') {
  const seen = [];
  const policyErrors = [];
  const main = defaultBranch(forge, pr);
  const base = pr.base ?? main;
  const texts = [];
  // The default branch's failure is named first, since a reader that has only one sentence should get the branch every
  // key is read from.
  let unread = null;
  const unreadOn = [];
  const readConfig = (errors, branch) => (text, file) => {
    const config = configFromText(text, file, errors);
    const failed = unreadConfig(config, text, file, `${pr.repo} ${branch}`);
    if (failed) unreadOn.push(branch);
    unread ??= failed;
    return config;
  };
  // Whether the default branch's reads all answered, so a failure after it is the base's own.
  let mainRead = false;
  try {
    const policy = branchConfig(forge, pr, main, prefix, { seen, texts, parse: readConfig(policyErrors, main) });
    mainRead = true;
    // branchConfig reads the located config.json last.
    const configFile = seen.at(-1);
    const baseErrors = base === main ? policyErrors : [];
    const basePolicy = base === main ? policy : branchConfig(forge, pr, base, prefix, { seen, texts, parse: readConfig(baseErrors, base) });
    return { main, policy, basePolicy, policyFiles: [...new Set(seen)], policyErrors, baseErrors, configFile, texts, unread, unreadOn };
  } catch (error) {
    // A read that fails once a pointer file read so far did not read strictly on its own, such as the default folder's
    // config.json that pointer falls back to: the error still throws, and carries `policies`, the defaults with the reads
    // kept, so a caller that refuses on the pointer (policiesOrPointer, pointerProblem) names it, not the read.
    // A read of the default branch that failed leaves the base's reads undone, so the ones its pointer's strict check
    // needs are made here, once, and no more: a pointer the base holds that does not read strictly is then why,
    // whichever branch's read failed. A read of the base's own that failed is not made again, and a failure of these
    // reads too leaves the first error as it is. A default branch whose own pointer already does not read strictly is
    // the refusal, and pointerProblem names it first, so the base is not read then.
    if (!mainRead && base !== main && !strictPointerOf(texts, main)?.problem) {
      try {
        strictConfigPathIn((name) => {
          const file = `${prefix}${name}`;
          const text = branchText(forge, pr, base, file);
          seen.push(file);
          texts.push({ branch: base, file, text });
          return text;
        });
      } catch { /* the first failure is the one reported. */ }
    }
    if ([main, base].some((branch) => strictPointerOf(texts, branch)?.problem) && error && typeof error === 'object') {
      error.policies = { main, policy: DEFAULTS, basePolicy: DEFAULTS, policyFiles: [...new Set(seen)], policyErrors: [], baseErrors: [], configFile: seen.at(-1) ?? null, texts, unread: null, unreadOn: [] };
    }
    throw error;
  }
}

// Why one branch's config.json could not be read, or null, for a read that gave `config` from `text`. `configFromText`
// returns the frozen DEFAULTS object *itself*, and pushes no error, on exactly three paths: text that does not parse,
// text that is no JSON object, and text of another folder version. Identity is the whole test, since every other read
// builds its own object. Without this a caller passes those defaults on as the team's values, every key of that branch
// reads as unset, and a surface says the team committed none of them when the read is what failed
// (docs/working-agreement.md#rules-for-every-change). A branch with no such file gives the defaults too and is not this:
// it has nothing to read, so there is no failure to report. `where` names the branch, as "<repo> <branch>".
// Today only the reported state of the team's committed half of merge consent reads it (lib/merge-consent.mjs); the
// rows that read a key of these configs still report such a branch's keys as unset, which is the config reader's shape
// and not this one's.
const unreadConfig = (config, text, file, where) => (config === DEFAULTS && typeof text === 'string'
  ? `${JSON.stringify(file)} on ${where} does not parse as a config of this folder version, so no key of it was read`
  : null);

// The paths a review trail reads each branch's policy files at (project.mjs trailPaths), for the merge guard.
export { trailPaths };

// branchPolicies' answer from a review trail's branch files, with no further read, or null when the trail cannot stand
// in for those reads: a branch it names no name for, a file it gave only in part, or a pointer that names another
// folder than the default one, whose config.json the trail did not read. `pr` is { repo, base }.
export function trailPolicies(trail, pr, prefix = '') {
  const { default: main, base } = trail?.branches ?? {};
  if (typeof main?.name !== 'string' || main.name === '') return null;
  const branch = pr.base ?? main.name;
  if (branch !== main.name && base?.name !== branch) return null;
  const paths = trailPaths(prefix);
  const texts = [];
  const configOf = (files, errors, seen, name = files.name) => {
    const read = (each) => {
      const file = `${prefix}${each}`;
      seen.push(file);
      const text = { [paths.pointer]: files.pointer, [paths.config]: files.config }[file];
      if (text === undefined || text === false) throw new TrailMiss();
      texts.push({ branch: name, file, text });
      return text;
    };
    const file = configPathIn(read);
    const text = read(file);
    const config = configFromText(text, file, errors);
    // The same read failure the branch reads report, for the guard, which reaches its policies through the trail.
    const failed = unreadConfig(config, text, file, `${pr.repo} ${name}`);
    if (failed) unreadOn.push(name);
    unread ??= failed;
    return config;
  };
  const seen = [];
  const policyErrors = [];
  let unread = null;
  const unreadOn = [];
  try {
    const policy = configOf(main, policyErrors, seen);
    const configFile = seen.at(-1);
    const baseErrors = branch === main.name ? policyErrors : [];
    const basePolicy = branch === main.name ? policy : configOf(base, baseErrors, seen);
    return { main: main.name, policy, basePolicy, policyFiles: [...new Set(seen)], policyErrors, baseErrors, configFile, texts, unread, unreadOn };
  } catch (error) {
    if (error instanceof TrailMiss) return null;
    throw error;
  }
}
class TrailMiss extends Error {}

// startDocs' answer from a review trail's knowledge folder on the default branch, read beside `configFile` when that is
// the default folder's, or null when the trail did not read that folder.
export function trailDocs(trail, configFile, prefix = '') {
  const folder = knowledgeIn(configFile);
  if (folder !== trailPaths(prefix).knowledge) return null;
  const listing = trail?.branches?.default?.knowledge;
  if (listing === null) return { docs: [], folder };
  if (!Array.isArray(listing)) return `the review trail gave no listing of ${folder}`;
  const docs = [];
  for (const entry of listing.filter((each) => each?.type === 'blob' && typeof each.name === 'string' && each.name.endsWith('.json')).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const file = `${folder}/${entry.name}`;
    if (typeof entry.text !== 'string') return `the review trail gave only part of ${file}`;
    try {
      docs.push(...indexedAlways(entry.text, file).map((doc) => `${prefix}${doc}`));
    } catch (error) {
      return error.message;
    }
  }
  return { docs, folder };
}

// What the `none_needed` route of the review check reads from the two branches' configs (pr-auto-merge-docs.mjs
// noneNeededProblems): each branch's `github.autoMerge.unreviewedPaths`, the default branch first and the base once, and
// the errors either config has under that key, each naming its branch.
export function unreviewedLists({ main, policy, basePolicy, policyErrors, baseErrors }, { repo, base }) {
  const branches = [[main, policy, policyErrors], ...(base === main ? [] : [[base, basePolicy, baseErrors]])];
  return {
    lists: branches.map(([branch, config]) => [`${repo} ${branch}`, config.github.autoMerge.unreviewedPaths]),
    listErrors: branches.flatMap(([branch, , errors]) => errors.filter((error) => error.includes('"github.autoMerge.unreviewedPaths"'))
      .map((error) => error.replace(/^(.*?): /u, `$1 on ${repo} ${branch}: `))),
  };
}

// The branches whose `github.<key>.allow` is not true, the default branch first, each once: empty when both allow it.
export const refusingBranches = ({ main, policy, basePolicy }, base, key) =>
  [...new Set([[main, policy.github[key]], [base, basePolicy.github[key]]].filter(([, each]) => each?.allow !== true).map(([name]) => name))];

// The pointer file's name at the top of the project (project.mjs names the project folder).
const POINTER = trailPaths('').pointer;

// Why the team's config on the default branch or on `base`, as branchPolicies read it into `policies`, may not be the one
// the project names, or null. branchPolicies and trailPolicies locate config.json by configPathIn, which falls back to the
// default folder when a branch's pointer file does not parse or names no usable folder, so a stale config there could
// read as the team's. Each switch that config.json turns on for a session no Human attends, solo (soloOn), the unattended
// waiver (review/waiver.mjs waiverGate), and full autonomy (full-autonomy.mjs), replays each branch's kept reads
// (`policies.texts`) through strictConfigPathIn: such a pointer, or one that names a folder with no config.json, is a
// problem, and so is a branch whose reads were not kept. It reads nothing from the forge, so a caller's reads serve it as
// they are.
export function pointerProblem({ main, texts }, base = main) {
  if (!Array.isArray(texts)) return 'the reads of the team\'s config were not kept';
  // A pointer that does not read strictly is named before a read that was not kept, on whichever branch: it is the
  // cause a Human can fix, and the read it left out is its consequence.
  const found = [...new Set([main, base])].map((branch) => strictPointerOf(texts, branch));
  return found.find((each) => each?.problem)?.problem ?? found.find(Boolean)?.unread ?? null;
}

// pointerProblem for one branch: { problem } when its kept reads in `texts` do not read strictly, { unread } when a read
// the strict check needs was not kept, or null.
function strictPointerOf(texts, branch) {
  const read = texts.filter((each) => each?.branch === branch);
  // branchConfig reads the pointer file first.
  const pointer = read[0]?.file;
  if (typeof pointer !== 'string' || !pointer.endsWith(POINTER)) return { unread: `the reads of ${branch} were not kept` };
  const prefix = pointer.slice(0, -POINTER.length);
  let missing = null;
  try {
    strictConfigPathIn((name) => {
      const hit = read.find((each) => each.file === `${prefix}${name}`);
      if (!hit) throw new Error(missing = `${prefix}${name} was not read`);
      return hit.text;
    });
  } catch (error) {
    const line = `${String(error?.message ?? error).split('\n')[0]}, on ${branch}`;
    return missing ? { unread: line } : { problem: line };
  }
  return null;
}

// pointerProblem from a review trail's own reads alone, for the branches of `pr`'s base (trailPolicies' `pr`), or null:
// the merge guard's answer when the REST read that stands in for a trail fails, its deadline included, after the trail
// already held a pointer that does not read strictly. Only what the trail's texts decide counts: a folder other than the
// default one, which the trail did not read, is no problem here.
export function trailPointerProblem(trail, pr, prefix = '') {
  const { default: main, base } = trail?.branches ?? {};
  const paths = trailPaths(prefix);
  for (const files of [main, ...(base?.name === (pr.base ?? main?.name) ? [base] : [])]) {
    if (typeof files?.name !== 'string' || typeof files.pointer !== 'string') continue;
    let missing = false;
    try {
      strictConfigPathIn((name) => {
        const text = { [paths.pointer]: files.pointer, [paths.config]: files.config }[`${prefix}${name}`];
        if (typeof text === 'string' || text === null) return text;
        missing = true;
        throw new TrailMiss();
      });
    } catch (error) {
      if (!missing) return `${String(error?.message ?? error).split('\n')[0]}, on ${files.name}`;
    }
  }
  return null;
}

// branchPolicies' answer, or the one its failed read carries when that branch's pointer file did not read strictly on
// its own (branchPolicies `error.policies`): the pointer is then why, and pointerProblem says so, where the read's
// failure would hide it. Any other failure throws as branchPolicies does.
export function policiesOrPointer(read) {
  try {
    return read();
  } catch (error) {
    if (error?.policies) return error.policies;
    throw error;
  }
}

// Whether the team runs the project solo (config.json `solo`): true only when the default branch and the base both commit
// it true, read as `allow` is, never from the working copy. A value that fails its check reads as the default, false, and
// so does a pointer file on either branch that does not read strictly (pointerProblem). `base` is the pull request's base,
// or the default branch.
export const soloOn = (policies, base = policies.main) =>
  policies.policy.solo === true && policies.basePolicy.solo === true && pointerProblem(policies, base) === null;

// Whether the team lets a guarded path through the paths gate: true only when the default branch and the base both
// commit `github.autoMerge.includeGuardedPaths` true, read as `allow` is, never from the working copy.
export const includesGuardedPaths = ({ policy, basePolicy }) =>
  policy.github.autoMerge.includeGuardedPaths === true && basePolicy.github.autoMerge.includeGuardedPaths === true;

// Whether the team lets a policy file through the paths gate too: true only when includesGuardedPaths is, and the default
// branch and the base both commit `github.autoMerge.includePolicyFiles` true, read as `allow` is. The gate reads its
// policy from those two branches as GitHub holds them, never from the head, so the pull request that sets the key, or
// lowers any other policy, is still judged under the old one.
export const includesPolicyFiles = (policies) => includesGuardedPaths(policies)
  && policies.policy.github.autoMerge.includePolicyFiles === true && policies.basePolicy.github.autoMerge.includePolicyFiles === true;

// Why a change the includePolicyFiles lift lets through the paths check may not merge, or null. The policy that judges
// the merges after this one is the config the merge leaves, so, in this order, each failing closed:
//   - the pull request changes no pointer file (trailPaths' `pointer`, at the project root, in any case), which would move the
//     config the gate reads;
//   - its head holds the base's tip now: the forge's compare of the base's tip by its SHA, `pr.baseOid` (the pull
//     request's baseRefOid), with the head, through the same facade, is behind by none, so the head's config is the one
//     the merge leaves; no SHA, or a read that fails, refuses. Two SHAs, so no branch name is spelled into the route.
//     Accepted residual: the base can move between this compare and the merge; the branch protection setting
//     "Require branches to be up to date before merging" closes it on the forge (docs/config.md, Auto-merge);
//   - each policy file the head holds, the pointer and the config.json it locates, is a regular file there: its entry in
//     the head's git tree, read one folder at a time from the root, has a regular file's mode (a pointer may be absent).
//     A file read follows an in-repository link, while git and every reader of the merged tree see the link itself, so a
//     link refuses, and so does a tree that cannot be read whole (headEntryProblem);
//   - the head's own config, read from the forge at exactly the head commit `pr.head` as branchConfig reads a branch's,
//     its pointer by strictConfigPathIn, so a malformed one never falls back to the default folder, sits at the path the
//     default branch's does (`policies.configFile`), parses with no error, and keeps the default branch's
//     github.requiredChecks, conditionalChecks, and ignoreCancelledChecks as sets, its state.dir, and each key that sets
//     how far a session may go without the Human (CEILING_KEYS): solo, autonomy.full.allow, github.reviewer,
//     github.unattendedWaiver.allow, review.unattendedSignoff.allow, and github.autoMerge.unattendedGrant.until, each as
//     the base holds it, even where the default branch holds another value.
// The checks row compares only the checkout the gate runs in, which may be the unchanged base, so without this a pull
// request could drop the checks or move the review record that judge the merge after its own. Read only while the lift
// counts (includesPolicyFiles) and a changed file in `files` ({ path }, from the top of the repository) is a policy file
// (isPolicyPath, with `policies.policyFiles`). `pr` is { repo, host, head, base, baseOid }, and `policies` branchPolicies' answer.
// Both the gate (gateVerdict) and the merge guard (merge-review.mjs policyProblem) ask it.
export function headPolicyProblem(forge, pr, policies, files, prefix = '') {
  if (!includesPolicyFiles(policies) || !files.some(({ path }) => isPolicyPath(path, policies.policyFiles))) return null;
  const at = String(pr.head).slice(0, 7);
  const moved = movedPointer(files, prefix);
  if (moved) return movedLine(moved);
  const behind = (() => {
    try {
      if (typeof pr.baseOid !== 'string' || !SHA.test(pr.baseOid)) return null;
      const compared = forge.compare(pr.repo, pr.baseOid, pr.head, { host: pr.host });
      return Number.isInteger(compared?.behind_by) ? compared.behind_by : null;
    } catch {
      return null;
    }
  })();
  if (behind !== 0) return `head ${at} ${behind === null ? 'cannot be compared with its base on the forge' : `is behind its base ${pr.base} by ${behind} ${behind === 1 ? 'commit' : 'commits'}`}, so the merged config is not the one checked; merge the base first`;
  const lookup = treeLookup(pr.head, headTree(forge, pr));
  const linked = headEntryProblem(lookup, pr, trailPaths(prefix).pointer, { optional: true });
  if (linked) return linked;
  const seen = [];
  let config;
  try {
    config = branchConfig(forge, pr, `head ${at}`, prefix, { ref: pr.head, seen, locate: strictConfigPathIn, parse: (text, file) => (text === null ? null : strictConfigFromText(text, file, () => true)) });
  } catch (error) {
    return `it changes a policy file, and its config at head ${at} cannot be read whole (${String(error.message).split('\n')[0]})`;
  }
  if (config === null) return `it changes a policy file, and head ${at} has no config, so the checks that judge the next merge cannot be told`;
  const located = headEntryProblem(lookup, pr, seen.at(-1));
  if (located) return located;
  // Never by foldPath: two paths equal here pass, so a wider equality would let more through.
  if (seen.at(-1)?.toLowerCase() !== String(policies.configFile).toLowerCase()) return `its config at head ${at} is ${JSON.stringify(seen.at(-1))}, not ${JSON.stringify(policies.configFile)} where ${pr.repo} ${policies.main} keeps it, which includePolicyFiles never lets a pull request move by itself`;
  const { github: policy, state } = policies.policy;
  const same = (a, b) => new Set(a).size === new Set(b).size && a.every((each) => b.includes(each));
  const differing = CHECK_LISTS.filter((key) => !same(policy[key], config.github[key])).map((key) => `github.${key}`);
  if (state.dir !== config.state.dir) differing.push('state.dir');
  // A ceiling key is changed when the head differs from the base, the branch the merge writes: the default branch may
  // already hold another value, and raising the base to the default branch's value is still a change from the base.
  const base = policies.basePolicy ?? policies.policy;
  const raised = CEILING_KEYS.filter(([, read]) => JSON.stringify(read(base)) !== JSON.stringify(read(config))).map(([key]) => key);
  const branch = pr.base ?? policies.main;
  const changes = branch === policies.main ? [[[...differing, ...raised], branch]] : [[differing, policies.main], [raised, branch]];
  const said = changes.filter(([keys]) => keys.length).map(([keys, name]) => `${keys.join(' and ')} from ${pr.repo} ${name}`);
  if (!said.length) return null;
  return `its config at head ${at} changes ${said.join(', and ')}, which includePolicyFiles never lets a pull request change by itself`;
}

// The changed file of `files` ({ path }, from the top of the repository) that is the pointer file of the project folder
// `prefix` (trailPaths' `pointer`), by its fold (foldPath), or undefined: the includePolicyFiles lift never lets one through.
export const movedPointer = (files, prefix = '') => {
  const pointer = foldPath(trailPaths(prefix).pointer);
  return files.find(({ path }) => foldPath(path) === pointer);
};
const movedLine = (moved) => `it changes ${JSON.stringify(moved.path)}, the pointer file that locates the config, which includePolicyFiles never lets a pull request change by itself`;

// The first of the changed files `files` ({ path, changeType }, from the top of the repository) that keeps auto-merge
// off by its path alone, whatever its review, checks, or head: { path, why }, or null. Each file is judged alone by the
// paths check's own rule (pathsProblem), under `policies`, branchPolicies' answer, with the lifts it reads
// (includesGuardedPaths, includesPolicyFiles), the start hook's docs `startDocs`, as startDocs reads them, and
// `pluginRepository`; then, while the includePolicyFiles lift counts, the pointer file, which headPolicyProblem never
// lets through. A project run's init asks it of each pull request it resumes (project-human-merges.mjs), so the Human
// hears of each merge that waits for them before the run starts.
export function neverMerged(files, prefix, policies, { startDocs: loaded, pluginRepository = false } = {}) {
  const options = { includeGuardedPaths: includesGuardedPaths(policies), includePolicyFiles: includesPolicyFiles(policies), policyFiles: policies.policyFiles, startDocs: loaded, pluginRepository };
  return refusedPaths(files, prefix, options)[0] ?? null;
}

// Every changed file of `files` that the paths check refuses when judged alone, under `options`, pathsProblem's, as
// { path, why }, each with the sentence the check gives when that file is the first; then the pointer file, while the
// includePolicyFiles lift counts.
function refusedPaths(files, prefix, options) {
  const refused = files.map((file) => ({ path: file.path, why: pathsProblem({ files: [file], changedFiles: 1 }, prefix, options) })).filter(({ why }) => why);
  const moved = options.includePolicyFiles ? movedPointer(files, prefix) : undefined;
  return moved ? [...refused, { path: moved.path, why: movedLine(moved) }] : refused;
}

// Why `file`, from the top of the repository, is no regular file at the head commit `pr.head`, or null, by its entry in
// that commit's tree (`lookup`, pr-auto-merge-docs.mjs treeLookup), which gives a link its own mode and never follows it.
// With `optional`, no entry is no file and passes. A tree that cannot tell refuses, and so does a file below a path that
// is no folder, such as a link.
function headEntryProblem(lookup, pr, file, { optional = false } = {}) {
  const at = String(pr.head).slice(0, 7);
  const named = JSON.stringify(file);
  const { unread, above, entry } = lookup(file);
  if (unread) return `it changes a policy file, and ${unread}, so whether ${named} is a regular file cannot be told`;
  if (above) return `${JSON.stringify(above)} at head ${at}, on the path to ${named}, is ${entryKind(entry)}, not a folder, which includePolicyFiles never lets through`;
  if (!entry) return optional ? null : `it changes a policy file, and head ${at} holds no ${named}`;
  return FILE_MODES.has(entry.mode) ? null : `${named} at head ${at} is ${entryKind(entry)}, not a regular file, which includePolicyFiles never lets through`;
}

// One folder of the head's tree by its SHA, for treeLookup: a failed read says gh's own words.
const headTree = (forge, pr) => (sha) => {
  try {
    return forge.tree(pr.repo, sha, { host: pr.host });
  } catch (error) {
    throw new Error(ghError(error));
  }
};

// GitHub's REST file statuses as the GraphQL change types `gh pr view` gives and pathsProblem reads. `unchanged`, a file
// listed with no change to its content, reads as MODIFIED, so its path still meets every guard.
const REST_CHANGE_TYPES = Object.freeze({
  added: 'ADDED', removed: 'DELETED', modified: 'MODIFIED', renamed: 'RENAMED', copied: 'COPIED', changed: 'CHANGED', unchanged: 'MODIFIED',
});

const isRename = (file) => file.changeType === 'RENAMED';

// The most files GitHub lists for a comparison of two commits.
const COMPARED_FILES = 300;

// Why no list of a pull request of `changedFiles` files can be judged, or null.
export const tooManyFiles = (changedFiles) => (changedFiles > COMPARED_FILES
  ? `it changes ${changedFiles} files, more than the ${COMPARED_FILES} GitHub lists between two commits, so no read can tie the whole list to the commits judged, and the Human merges it` : null);

// The pull request with every changed file, as each path rule judges it, or a string saying why its list is not whole.
// `gh pr view` lists at most 100 files of `changedFiles`, and no old path of a rename. Up to COMPARED_FILES, GitHub's
// comparison of the view's own two commits gives the rest, each rename with its `previous_filename`. `baseOid`, the base
// commit GitHub keeps for the pull request, is the one its file list compares from, and two commits name one comparison,
// so no push or retarget changes the answer. Past COMPARED_FILES, only the pull request's paged list is left, which names
// no commit, so it is refused unread (tooManyFiles).
// A list at fixed commits does not say the pull request is still of them, so after it the head, the base
// branch, and the base commit are read again, in one read, and any other than the view's is refused: a push, or a
// retarget, whose policy and files were not the ones judged. The base branch's own advance moves none of the three.
// A rename is returned as a deletion of the old path and an addition of the new one, and `changedFiles` counts both, so
// no rule knows a rename. A failed call, an entry with no path or no known status, a rename with no old path, a path
// listed twice, a count other than `changedFiles`, or a list that leaves out a file the view gave, or disagrees on
// whether one is a rename, is refused too.
// Otherwise a view that lists as many files as it counts, or more, and no rename, is returned as it is, with nothing read.
export function wholeFiles(forge, pr) {
  const { repo, host, number, head, base, baseOid, changedFiles } = pr;
  const many = tooManyFiles(changedFiles);
  if (many) return many;
  if (pr.files.length >= changedFiles && !pr.files.some(isRename)) return pr;
  if (!(SHA.test(baseOid ?? '') && SHA.test(head))) return `gh gives no full base and head commit of #${number} to compare, so its changed files cannot be listed`;
  let entries;
  try {
    entries = forge.compareFiles(repo, baseOid, head, { host });
  } catch (error) {
    return `could not read the ${changedFiles} changed files of #${number} with gh (${ghError(error)})`;
  }
  if (!Array.isArray(entries)) return `gh returned no list of the changed files of #${number}`;
  const files = [];
  for (const [index, entry] of entries.entries()) {
    const { filename: path, status, previous_filename: from } = entry ?? {};
    if (typeof path !== 'string' || path === '' || typeof status !== 'string' || !Object.hasOwn(REST_CHANGE_TYPES, status)) {
      return `gh listed changed file ${index + 1} of #${number} with no path or no known status (${JSON.stringify(status ?? null)})`;
    }
    const file = { path, changeType: REST_CHANGE_TYPES[status], from };
    if (isRename(file) && (typeof from !== 'string' || from === '' || from === path)) return `gh lists ${JSON.stringify(path)} as renamed, and gives no path it was renamed from`;
    files.push(file);
  }
  const paths = new Map(files.map((file) => [file.path, file]));
  if (paths.size !== files.length) return `gh listed a changed file of #${number} twice`;
  if (files.length !== changedFiles) return `gh listed ${files.length} of its ${changedFiles} changed files, and GitHub lists at most ${COMPARED_FILES}`;
  const missing = pr.files.find(({ path }) => !paths.has(path));
  if (missing) return `the full file list leaves out ${JSON.stringify(missing.path)}, which the view lists`;
  const unlike = pr.files.find((file) => isRename(file) !== isRename(paths.get(file.path)));
  if (unlike) return `the full file list and the view disagree on whether ${JSON.stringify(unlike.path)} is renamed`;
  let now;
  try {
    now = forge.pull(repo, number, { host });
  } catch (error) {
    return `could not read the head and base of #${number} again with gh (${ghError(error)})`;
  }
  const short = (sha) => String(sha ?? 'none').slice(0, 7);
  if (now?.head?.sha !== head) return `the head moved from ${short(head)} to ${short(now?.head?.sha)} while gh listed its files`;
  if (now.base?.ref !== base || now.base.sha !== baseOid) {
    return `its base moved from ${base ?? 'none'} at ${short(baseOid)} to ${now.base?.ref ?? 'none'} at ${short(now.base?.sha)} while gh listed its files`;
  }
  const judged = files.flatMap((file) => {
    const { path, changeType, from } = file;
    return isRename(file) ? [{ path: from, changeType: 'DELETED' }, { path, changeType: 'ADDED' }] : [{ path, changeType }];
  });
  return { ...pr, files: judged, changedFiles: judged.length };
}

// The review trail `trail` of pull request `number` of `repo` on `host`, with its renames judged as wholeFiles judges
// them, for the merge guard and a judge's verdict, whose file list is the trail's. Only a whole list that holds a rename
// is read again. When that read cannot say, or the trail lists another number of files than it counts, the files stay as
// they are and `filesProblem` says why, which every reader refuses on. Each trail is read once, so every check of one merge judges the same list.
const wholeTrails = new WeakMap();
export function wholeTrail(forge, trail, { repo, host, number }) {
  const { head, base, baseOid, files, filesTotal: changedFiles } = trail ?? {};
  if (trail && (trail.filesComplete !== true || files?.length !== changedFiles)) return { ...trail, filesProblem: `gh listed ${files?.length ?? 'none'} of its ${changedFiles ?? 'uncounted'} changed files` };
  if (typeof head !== 'string' || !Array.isArray(files) || !files.some(isRename)) return trail;
  if (!wholeTrails.has(trail)) {
    const whole = wholeFiles(forge, { repo, host, number, head, base, baseOid, files, changedFiles });
    wholeTrails.set(trail, typeof whole === 'string' ? { ...trail, filesProblem: whole } : { ...trail, files: whole.files, filesTotal: whole.changedFiles });
  }
  return wholeTrails.get(trail);
}

// The plugin repository's release workflow, from its root, whose release job holds the write token: a guarded path as
// every workflow is, which `holdRelease` keeps refused under `includeGuardedPaths` (pathsProblem).
const PLUGIN_RELEASE_WORKFLOW = /^\.github\/workflows\/release\.yml$/iu;

// Why the changed files keep auto-merge off, or null. A path is the branch's text, so it is quoted: it cannot break the line.
// A list shorter than the count hides files, and a rename wholeFiles did not split, or a file
// with no change type or an unknown one, may hide the path it replaced, so those are off too.
// A project below the root reviews only its own folder, so a file outside it has had no review, and its own folder's files
// are guarded by their path from the project root. `policyFiles` are the paths branchPolicies read, the files the gate
// reads its policy from, including a folder the pointer file names: a change to one, by its fold (foldPath), is off with the key on
// or off, after the guarded-path refusal so that refusal keeps its message. `startDocs` is what the start hook loads, as
// startDocs read it: a doc or index file of it is guarded too, and an unreadable answer is off, as no list would be
// whole. `pluginRepository` is whether the project is the plugin's own repository, whose release script is guarded too
// (PLUGIN_REPOSITORY_PATHS). `includeGuardedPaths` lifts only the guarded-path refusals, these included, the team having
// accepted that risk on both branches, and never for a workflow or action path (project.mjs WORKFLOW_PATHS), which is
// refused first and which no key, no branch, and no lift releases: the gate's whole verdict rests on the check
// conclusions those files emit, so a pull request that rewrites one and merges on its own green would be its own
// witness. That carve-out refuses a change under `.github/workflows` or `.github/actions`, at the repository root or at
// the project root, and permits every other path the lift releases, a `SKILL.md` and a host's instruction file
// included. It refuses the files that define the checks, never the commands those checks run: a change to the
// repository root's `package.json` or `scripts/`, which a workflow job executes, passes this check with the key on or
// off, so neither setting closes that chain (docs/config.md#auto-merge). Nor is a policy file (POLICY_PATHS) lifted, unless `includePolicyFiles` is on as
// well (includesPolicyFiles): then neither a policy file nor one of `policyFiles` is refused. Alone it lifts nothing.
// `holdRelease` keeps the release script and the release workflow (PLUGIN_RELEASE_WORKFLOW) refused under both lifts: a
// merge from another project never merges them (review/from-projects.mjs), while the plugin repository's own merges keep
// the lift as documented.
export function pathsProblem({ files, changedFiles }, prefix = '', { includeGuardedPaths = false, includePolicyFiles = false, policyFiles = [], startDocs = { docs: [], folder: null }, pluginRepository = false, holdRelease = false } = {}) {
  if (prefix === null) return 'git could not give the project\'s folder in the repository';
  if (files.length !== changedFiles) return `gh listed ${files.length} of its ${changedFiles} changed files`;
  const hidden = files.find(({ changeType }) => !KNOWN_CHANGES.has(changeType));
  if (hidden) return `gh lists ${JSON.stringify(hidden.path)} as ${hidden.changeType || 'no change type'}, which may hide the path it replaced`;
  const outside = files.find(({ path }) => !path.startsWith(prefix));
  if (outside) return `it changes ${JSON.stringify(outside.path)}, outside this project's folder, which its review does not cover`;
  const read = new Set(policyFiles.map(foldPath));
  const policyRead = files.find(({ path }) => read.has(foldPath(path)));
  const readLine = policyRead && `it changes ${JSON.stringify(policyRead.path)}, a file the gate reads its policy from`;
  const release = pluginRepository && files.find(({ path }) => PLUGIN_REPOSITORY_PATHS.test(path));
  const releaseLine = release && `it changes ${JSON.stringify(release.path)}, ${RELEASE_SCRIPT}`;
  if (includeGuardedPaths) {
    if (holdRelease && releaseLine) return releaseLine;
    const workflow = holdRelease && pluginRepository && files.find(({ path }) => PLUGIN_RELEASE_WORKFLOW.test(path));
    if (workflow) return `it changes ${JSON.stringify(workflow.path)}, the plugin repository's release workflow, which holds the write token`;
    // Then every workflow and action, which this lift never releases: after the release hold alone, so that route keeps
    // its own sentence about the write token, and before every other lift, so no key reaches past this one.
    const circular = files.find(({ path: file }) => isWorkflowPath(file) || isWorkflowPath(file.slice(prefix.length)));
    if (circular) {
      return `it changes ${JSON.stringify(circular.path)}, a workflow or action that produces the check conclusions this gate trusts, which includeGuardedPaths never lets through`;
    }
    if (includePolicyFiles) return null;
    const policy = files.find(({ path }) => isPolicyPath(path));
    if (policy) return `it changes ${JSON.stringify(policy.path)}, a policy file of aidrian, which includeGuardedPaths never lets through`;
    return readLine || null;
  }
  const guarded = files.find(({ path }) => isGuardedPath(path) || isGuardedPath(path.slice(prefix.length)));
  if (guarded) return `it changes ${JSON.stringify(guarded.path)}, which instructs AI sessions, or decides CI's verdict or auto-merge`;
  if (releaseLine) return releaseLine;
  const unreadable = startUnreadable(startDocs);
  if (unreadable) return unreadable;
  for (const { path } of files) {
    const loaded = startLoadProblem(path, startDocs);
    if (loaded) return loaded;
  }
  return readLine || null;
}

// Who keeps auto-merge off by commenting: the login of each comment or review whose author is no member of the
// repository and not the default branch's review bot. Reads the three lists from GitHub, every page; a failure
// throws, naming the list's route.
export function outsidersOn(forge, { repo, host, number }, reviewer) {
  const lists = [
    [`repos/${repo}/issues/${number}/comments`, () => forge.conversationComments(repo, number, { host })],
    [`repos/${repo}/pulls/${number}/reviews`, () => forge.reviews(repo, number, { host })],
    [`repos/${repo}/pulls/${number}/comments`, () => forge.reviewComments(repo, number, { host })],
  ];
  const entries = lists.flatMap(([route, read]) => {
    try {
      return read();
    } catch (error) {
      throw new Error(`could not read ${route} with gh (${ghError(error)})`);
    }
  });
  const isBot = (login) => typeof reviewer === 'string' && typeof login === 'string' && login.toLowerCase() === reviewer.toLowerCase();
  return entries.filter((entry) => !isTrustedCommenter(entry) && !isBot(entry?.user?.login)).map((entry) => entry.user?.login ?? 'a deleted account');
}

// The body of the pull request `pr` ({ repo, host, number, head }), read through the forge at exactly its head, for
// settled.mjs bodyAccepts. Throws, naming the read, when gh fails, the head moved, or gh gives no body.
function bodyAt(forge, { repo, host, number, head }) {
  let pull;
  try {
    pull = forge.pull(repo, number, { host });
  } catch (error) {
    throw new Error(`could not read the body of #${number} with gh (${ghError(error)})`);
  }
  if (pull?.head?.sha !== head) throw new Error(`the head of #${number} moved from ${head.slice(0, 7)} to ${String(pull?.head?.sha ?? 'none').slice(0, 7)} while the gate read its body`);
  if (pull.body !== null && typeof pull.body !== 'string') throw new Error(`gh returned no body for #${number}`);
  return pull.body ?? '';
}

// Who requested changes, as a string, or null: the review decision, then anyone's latest review.
export const changesRequested = (pr) => requestedChanges(pr)[0] ?? null;

// A sentence for each reviewer who requested changes, or the review decision's when the latest reviews name none.
function requestedChanges({ reviewDecision, latestReviews }) {
  const reviewers = latestReviews.filter((review) => review?.state === 'CHANGES_REQUESTED');
  if (reviewers.length) return reviewers.map((review) => `${review.author?.login ?? 'a reviewer'} requested changes`);
  return reviewDecision === 'CHANGES_REQUESTED' ? ['its review decision is changes requested'] : [];
}

// Why the review keeps auto-merge off, or null when the record holds a `received` review of exactly `head` and nothing is
// owed, or a `none_needed` one that pr-auto-merge-docs.mjs noneNeededProblems lets stand, by `unreviewed`: { files, prefix,
// review, errors, lists, listErrors }.
// A finding above low that an accepted residual waived is the author's word on a reviewer's finding, so the merge waits
// for the Human, whatever the review's outcome, and after the waiver ends, until a listing holds the finding as fixed, or,
// with `accepts` (settled.mjs bodyAccepts over the pull request's body at `head`), until the body no longer lists it and a
// pass of `head` re-weighed it (settled.mjs heldWaiver). `accepts` may throw, and its throw goes to the caller. A fix_now
// finding a residual line of the body accepted holds it as bodyProblem says, and a finding above low the table accepted
// as stepProblems says.
// `covered`, what full autonomy's residual and security stand-ins stood for on `head` (review/residual-filed.mjs), passes
// those acceptances; the caller gives it only once they stood.
export function reviewProblem(state, head, unreviewed = {}, { accepts = null, covered = null } = {}) {
  if (!state) return NO_RECORD;
  return owedProblem(state) ?? outcomeProblems(state, head, unreviewed).next().value ?? acceptanceProblem(state, head, accepts, covered);
}

// Why each finding the review step accepted waits for the Human (findings.mjs stepAcceptedHeld): one above low the
// disposition table accepted on its reviewer's own axes, as for a finding above low still open at the round cap, and a
// late low marked security, which the late-round rule lets the review pass on, never the merge.
// `covered` as reviewProblem's. Each names the pass that holds the finding and what ends the hold (releaseOf).
export function* stepProblems(state, covered = null) {
  for (const each of stepAcceptedHeld(state, { covered })) {
    const id = [each.ruled_id, each.id].find(isFindingId);
    const finding = id ? `finding ${id}` : 'a finding with no id';
    yield each.accepted_by === LATE_ACCEPTED
      ? `the late-round rule accepted ${finding}, a low finding marked security, as a residual, so the merge waits for the Human${releaseOf(state, id)}`
      : `the disposition table accepted ${finding} as a residual on its reviewer's axes, above low severity, so the merge waits for the Human${releaseOf(state, id)}`;
  }
}
// The pass that holds finding `id`, and how a session releases one already fixed (review/holds.mjs releaseHolds).
function releaseOf(state, id) {
  const pass = id ? holdersOf(state, id)[0] : null;
  return pass ? `, or, once a later head fixes it and its review finished, for \`aidrian pr attest\` over ${pass}, the pass that holds it, listing ${id} as fixed by its id` : '';
}

const NO_RECORD = 'this machine holds no review record for it: run `aidrian pr review`';
// The review entries `state` still owes, counted, or null.
function owedProblem(state) {
  const { length } = owed(state);
  return length ? `${length} review ${length === 1 ? 'entry is' : 'entries are'} still owed` : null;
}
// Why the review record `state` has no last outcome on `head`, or null when its last outcome is of exactly that head,
// whatever its status. The SHA alone: outcomeProblems starts from it and judges the status itself, and coverageProblem
// adds the evidence a ready step needs.
export function headProblem(state, head) {
  if (!state) return NO_RECORD;
  const outcome = state.outcome ?? null;
  if (outcome === null) return 'its review record holds no finished review';
  return outcome.head === head ? null : `the last review covered ${String(outcome.head).slice(0, 7)}, not head ${head.slice(0, 7)}`;
}

// The outcomes that are a review of the head they name. `round_limit` is one only after a pass completed on that head
// (coverageProblem); every other status, an unknown one included, is an attempt that reviewed nothing, such as
// `too_large` and `error`, which record the head they tried.
const COVERING = new Set(['received', 'none_needed']);

// Whether `state` holds a completed pass on `head`: a result an attest or a finished stage recorded there, with its count
// of findings. A round entry is not one: a round opens before its passes run, and stays when a dispatched agent never
// attests. Neither is a dispatch note, nor a result that only carries earlier findings forward (state.mjs).
function passCompletedOn(state, head) {
  const passes = state.passes !== null && typeof state.passes === 'object' ? Object.values(state.passes) : [];
  return passes.some((result) => sameCommit(result?.head, head) && Number.isInteger(result.findings));
}

// Why the review record `state` does not certify a review of `head`, or null when it does: its last outcome is on `head`
// (headProblem) and is `received` or `none_needed`, or `round_limit` with a completed pass on `head`. It fails closed:
// any other status is no coverage. A reason code such as the gate's `review` cannot stand in, since it groups an uncovered
// head with a `none_needed` one the team keeps for the Human. The ready step reads it: `aidrian pr reviewed-head`, and
// the ready checks hold.
export function coverageProblem(state, head) {
  const problem = headProblem(state, head);
  if (problem) return problem;
  const { status } = state.outcome;
  if (COVERING.has(status)) return null;
  if (status === 'round_limit' && passCompletedOn(state, head)) return null;
  const why = status === 'round_limit' ? ', with no completed pass on it' : '';
  return `the last review attempt of head ${head.slice(0, 7)} ended \`${String(status)}\`${why}, which is no review of it`;
}

// Why the outcome of `state` is no review of `head` that may stand: one sentence, or one for each thing noneNeededProblems
// gives of a `none_needed` one.
function* outcomeProblems(state, head, unreviewed) {
  const problem = headProblem(state, head);
  if (problem) return yield problem;
  const { outcome } = state;
  const status = `the review of head ${head.slice(0, 7)} is \`${outcome.status}\``;
  if (outcome.status === 'none_needed') for (const why of noneNeededProblems(outcome, unreviewed)) yield `${status}, and ${why}, so the merge waits for the Human`;
  else if (outcome.status !== 'received') yield status;
}

// Why the review on record for `head` may not stand for a merge, having been planned under other review settings than
// the branches hold now (settingsProblem), or null. It judges every outcome that can let a merge through: `received`,
// `none_needed`, and `round_limit` (or `extension_check`), which a judge's waiver or full autonomy's stand-in lets
// through; any other outcome, or one of another head, is reviewProblem's to refuse. `settings` is { policies, base }.
// Both merge authorities call it once their review judgement passed: the gate (gateVerdict) and the merge guard's
// unattended route (merge-review.mjs unattendedProblem).
export function plannedProblem(state, head, settings) {
  const outcome = state?.outcome;
  if (!isObject(outcome) || !sameCommit(outcome.head, head) || !(FINISHED.has(outcome.status) || CAPPED.has(outcome.status))) return null;
  const planned = settingsProblem(outcome, settings);
  return planned ? `the review of head ${head.slice(0, 7)} is \`${outcome.status}\`, and ${planned}` : null;
}

// A review step on a record whose settings changed stops for the Human (review/step.mjs), so no step run again clears it.
const REVIEW_AGAIN = 'the Human reviews the change again or merges it by hand';
// Why a finished outcome was planned under other review settings than the pull request's branches hold now, or null.
// `outcome.settings` is what the review step recorded (state.mjs noteOutcome): the base branch it planned under and the
// digest of that branch's `review` group (review/config.mjs reviewSettings). `policies` is branchPolicies' answer (or
// trailPolicies'), read from GitHub, never the working copy or the head, and `base` the pull request's base branch.
// The branches come first, since no review run again settles what they hold: it refuses when either branch's
// config.json could not be read, or its `review` group has an error (review/config.mjs reviewErrorsOf), which leaves an
// entry out of what is hashed; and when a feature base's group is not the default branch's, naming the keys that differ,
// since a review run again plans under the base's alone, so the two must agree first. Then the record: it refuses when
// the outcome records no settings, as one written before they were recorded; when they name another branch than `base`;
// and when they differ from the base's now, naming the keys that differ.
export function settingsProblem(outcome, { policies, base }) {
  if (typeof base !== 'string' || base === '' || !policies?.policy || !policies?.basePolicy) return `the pull request's base branch and its review settings could not be read: ${REVIEW_AGAIN}`;
  const branches = base === policies.main ? [[policies.main, policies.policy]] : [[policies.main, policies.policy], [base, policies.basePolicy]];
  for (const [name, config] of branches) {
    if (config === DEFAULTS || (policies.unreadOn ?? []).includes(name)) return `the review settings of ${name} could not be read from its config.json, so the ones it was planned under cannot be confirmed: ${REVIEW_AGAIN}`;
    const broken = reviewErrorsOf(config.review)[0];
    if (broken) return `the review settings of ${name} have an error (${broken}), so the ones it was planned under cannot be confirmed: fix the config on ${name}, then ${REVIEW_AGAIN}`;
  }
  const differing = (a, b) => [...new Set([...Object.keys(a.keys), ...Object.keys(b.keys)])].filter((key) => a.keys[key] !== b.keys[key]).sort();
  const named = (keys) => (keys.length ? keys.map((key) => `review.${key}`).join(', ') : 'the `review` group');
  const onBase = reviewSettings(policies.basePolicy.review);
  if (base !== policies.main) {
    const onMain = reviewSettings(policies.policy.review);
    if (onMain.digest !== onBase.digest) return `the review settings of ${base} are not the ones ${policies.main} holds (${named(differing(onMain, onBase))}), and a review run again plans under ${base}'s alone: make the review settings of ${base} and ${policies.main} agree, then ${REVIEW_AGAIN}`;
  }
  const settings = outcome?.settings;
  if (!isSettings(settings)) return `its record holds no review settings it was planned under, as a review recorded before the gate compared them: ${REVIEW_AGAIN}`;
  if (settings.branch !== base) return `it was planned under the review settings of ${settings.branch}, and the pull request's base is ${base}: ${REVIEW_AGAIN}`;
  if (onBase.digest !== settings.digest) return `the review settings of ${base} changed since this review (${named(differing(onBase, settings))}): ${REVIEW_AGAIN}`;
  return null;
}
// Why an acceptance on record keeps a review stopped at its round cap from merging on full autonomy's stand-in
// (review/round-cap-filed.mjs filedStands), or null: a fix_now finding a residual line of the body accepted (bodyProblem),
// a finding the step accepted that only the Human may let merge (stepProblems), and a waiver above low (waiverProblems),
// each read against the body at `head` through `accepts`, which may throw. `covered` as reviewProblem's.
export const acceptanceProblem = (state, head, accepts, covered = null) => bodyProblem(state, head, accepts, covered) ?? stepProblems(state, covered).next().value ?? waiverProblems(state, head, accepts).next().value ?? null;

// Why each waiver heldWaivers gives waits for the Human.
function* waiverProblems(state, head, accepts) {
  for (const waived of heldWaivers(state, { head, accepts })) yield waiverLine(waived);
}
function waiverLine(waived) {
  // A record without the residual's text names the finding by its id.
  const finding = [waived.ruled_id, waived.id].find(isFindingId);
  const named = typeof waived.residual === 'string'
    ? `the accepted residual ${JSON.stringify(waived.residual.slice(0, 120))} waived a finding above low severity`
    : `an accepted residual waived finding ${finding ?? 'with no id'}, above low severity`;
  return waived.ended ? `${named} and no listing holds it fixed, so the merge waits for the Human` : `${named}, so the merge waits for the Human`;
}

// Why a fix_now finding that a residual line of the body accepted keeps auto-merge off, or null, for a review that
// otherwise lets `head` merge, `received` or waived at the round cap: one above low, or marked security since
// (findings.mjs bodyAcceptedHeld), waits for the Human; a low one passes only while `accepts` says the body at `head`
// still names it, since a body edited after the step has that finding block again, which only the next step records.
// `accepts` may throw, and its throw goes to the caller. `covered` as reviewProblem's: it passes one marked security since
// that the security stand-in stood for.
export function bodyProblem(state, head, accepts = null, covered = null) {
  return bodyProblems(state, head, accepts, covered).next().value ?? null;
}

// Each of those findings, the ones that wait for the Human first.
function* bodyProblems(state, head, accepts, covered = null) {
  const name = (finding) => (isFindingId(finding.id) ? `finding ${finding.id}` : 'a finding with no id');
  for (const accepted of bodyAccepted(state).filter((finding) => heldForHuman(finding) && !isSecured(covered, finding))) yield `a residual line of the body accepted ${name(accepted)}, a fix_now finding of ${accepted.severity} severity${flagged(accepted.security) ? ' marked security' : ''}, so the merge waits for the Human${releaseOf(state, accepted.id)}`;
  const low = bodyAccepted(state).filter((finding) => !heldForHuman(finding));
  const raised = low.length ? raisedOf(state) : [];
  for (const each of low) {
    if (typeof accepts !== 'function') yield `${name(each)} stands on a residual line of the body, which this check did not read`;
    else if (!accepts(each, raised)) yield `the body at head ${head.slice(0, 7)} no longer names ${name(each)}, which a residual line of it accepted: run \`aidrian pr review\` again`;
  }
}

// Why the check policy keeps auto-merge off, or null. `config` is the default branch's config, `working` is loadConfig's
// answer for the checkout `aidrian pr checks` and the review record read, and `where` names the default branch in the message.
export const checksProblem = (policy, working, where) => checksProblems(policy, working, where).next().value ?? null;

// Each of those: an error of the working copy's config has its own, and its lists are compared only when it can be read.
function* checksProblems({ github: policy, state }, working, where) {
  if (!policy.requiredChecks.length) yield `the default branch names no required checks (github.requiredChecks on ${where}), so a check that has not registered would read as passed`;
  for (const error of working.errors) yield `the working copy's config cannot be read, and aidrian pr checks reads it: ${JSON.stringify(error)}`;
  if (working.errors.length) return;
  if (!working.current) return yield 'the working copy\'s config cannot be read, and aidrian pr checks reads it';
  const same = (a, b) => new Set(a).size === new Set(b).size && a.every((each) => b.includes(each));
  const differing = CHECK_LISTS.filter((key) => !same(policy[key], working.config.github[key]));
  if (differing.length) yield `the working copy's ${differing.map((key) => `github.${key}`).join(' and ')} differ from ${where}, and aidrian pr checks reads the working copy`;
  const moved = stateDirProblem(working.config, { state }, where);
  if (moved) yield moved;
}

// Why the head branch of the pull request must stay after the merge, or null: an open pull request is based on it, and a
// forge can close one whose base branch is deleted, or the read that would tell failed. It never moves such a pull
// request to another base, since it may be someone else's work. `view` is the forge's answer for the pull request. A
// fork's branch always stays, unasked: no merge here deletes it, and gh before 2.101.0 can take a fork of the same owner
// for this repository and delete its own branch of that name.
export function keepBranchWhy(forge, pr, { headRefName: branch, isCrossRepository: fork }) {
  if (fork === true) return 'it is in a fork, which a merge deletes no branch of';
  let onto;
  try {
    if (typeof branch !== 'string' || branch === '') throw new Error('gh returned no head branch');
    onto = forge.changesOnto(pr.repo, branch, { host: pr.host });
    if (!Array.isArray(onto)) throw new Error('gh returned no list');
  } catch (error) {
    return `whether an open pull request is based on it could not be read (${ghError(error)})`;
  }
  if (!onto.length) return null;
  const named = onto.slice(0, 3).map((number) => `#${number}`).join(', ');
  return onto.length === 1 ? `open pull request ${named} is based on it, and deleting the base branch can close it`
    : `open pull requests ${named}${onto.length > 3 ? ` and ${onto.length - 3} more` : ''} are based on it, and deleting the base branch can close them`;
}

const cleanup = (team) => `${team.deleteBranch ? 'delete' : 'keep'} the branch${team.keepBranch ? ` (${team.keepBranch})` : ''}, ${team.deleteWorktree ? 'delete' : 'keep'} the worktree`;

// The end of a line that does not name the cleanup, when the branch must stay.
const keepNote = ({ keepBranch }) => (keepBranch ? `. Keep the branch: ${keepBranch}` : '');

// The gate's verdict, as the plain answer of `aidrian pr auto-merge --check` opens: its line. A pass says the check
// merges nothing, a verdict that reads no merge state, so it never reads as GitHub's own auto-merge turned on.
const waivedNote = (result) => (result.waived ? ' on a judge\'s verdict at the round cap' : '');
// Full autonomy's stand-in at the round cap (review/round-cap-filed.mjs), named on the line with the issue and the
// findings it filed.
const onWhat = (kind) => (STAND_INS.some((each) => each.kind === kind) ? `on its ${STAND_INS.find((each) => each.kind === kind).noun}` : 'at the round cap');
const substituteNote = ({ substitutes = [] }) => substitutes.map(({ kind, issue, findings }) => ` with ${kind} in place of the Human's answer ${onWhat(kind)} (${findings.join(', ')} filed as ${issue})`).join('');
const allowedLead = (result) => `auto-merge allowed for #${result.pr} at ${result.head.slice(0, 7)}${waivedNote(result)}${substituteNote(result)}`;
function verdictLine(result) {
  if (result.effective) return `${allowedLead(result)}, this check merges nothing: ${result.strategy ?? 'no strategy set'}, ${cleanup(result)}`;
  // A trust refusal names its reason and which half is missing: the bot's verdict, or a sign-off.
  return `auto-merge off for #${result.pr}${result.reason === 'trust' ? ` (trust: ${result.trust})` : ''}: ${result.why}${keepNote(result)}`;
}
// The plain answer's lines after its first: what else refuses, and the guarded paths the config let through.
function detailLines({ others, guardedPathsLetThrough: lifted }) {
  const lines = others ? [`other refusals known so far, which may not be all: ${others.length || 'none'}`, ...others.map(({ reason, why }) => `- ${reason}: ${why}`)] : [];
  return lifted ? [...lines, `guarded paths the config let through (github.autoMerge.includeGuardedPaths): ${lifted.map((each) => JSON.stringify(each)).join(', ')}`] : lines;
}
// `text` with each line break and control character escaped as JSON escapes one, so a quoted path reads back as it was.
// The Stop hook takes a verdict from any line of the output (pr-auto-merge-verdicts.mjs gateVerdicts), and a sentence may carry text
// of the review record or the forge, such as a flow's name.
const onOneLine = (text) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, (each) => `\\u${each.codePointAt(0).toString(16).padStart(4, '0')}`);
// Every line of the plain answer for `result`, `first` before the details, each one physical line.
export const verdictLines = (result, first = verdictLine(result)) => [first, ...detailLines(result)].map(onOneLine);
const printVerdict = ({ result, localErrors }, asJson, out) => {
  for (const line of asJson ? [JSON.stringify(result)] : verdictLines(result)) out.log(line);
  for (const line of localErrors) out.error(onOneLine(line));
};

// `aidrian pr auto-merge --check`, the gate alone: whether a session may merge the pull request unasked. Exit 0 on, 1 off,
// 3 error; exit 0 merges nothing. The options are gateVerdict's.
export function runAutoMerge(argv, project, options = {}) {
  const verdict = gateVerdict(argv, project, options);
  if (verdict.code === 3) return 3;
  printVerdict(verdict, parseArgs(argv).asJson, options.out ?? console);
  return verdict.code;
}

// The repository of `result`, gateVerdict's object, as gh's `--repo` takes it: always with its host, so gh never resolves
// a bare owner/name against another host it is signed in to.
const repoArg = (result, host) => `${host}/${result.repo}`;

// The `gh pr merge` command that merges the pull request of `result` by the team's choices, at exactly its head, or null
// when the team sets no strategy: the pr-merge-when-green skill picks one then, and no flag can stand in for it.
export function mergeCommand(result, host) {
  if (!result.strategy) return null;
  return `gh pr merge ${result.pr} --repo ${repoArg(result, host)} --${result.strategy} --match-head-commit ${result.head}${result.deleteBranch ? ' --delete-branch' : ''}`;
}

// Where the pull request stands, by the forge's mergeStatus: `merged`; `closed` with no merge; `queued` in GitHub's
// merge queue; `requested` with GitHub's auto-merge request; or `none`.
function mergeState(status) {
  if (status.merged) return 'merged';
  if (status.state === 'closed') return 'closed';
  if (status.queued) return 'queued';
  return status.autoMerge ? 'requested' : 'none';
}

// What the line says after the gate's lead, for each merge state.
function mergeLine(merge, status, result, host, command) {
  const checks = `\`aidrian pr checks ${result.pr} -R ${repoArg(result, host)}\` exits 0`;
  const run = command ? `then runs \`${command}\``
    : `picks a merge strategy, since the team sets none, then runs \`gh pr merge ${result.pr} --repo ${repoArg(result, host)} --match-head-commit ${result.head}${result.deleteBranch ? ' --delete-branch' : ''}\` with its flag`;
  const line = {
    merged: `merged: GitHub merged it at ${status.mergedAt ?? 'a time it does not give'}`,
    queued: 'merge queued: GitHub\'s merge queue holds it, and merges it once the queue\'s checks pass',
    requested: `merge requested: GitHub holds an auto-merge request (${status.autoMerge}) for it, and merges it once its required checks pass`,
    closed: 'not merged: it is closed with no merge',
    none: `not merged: nothing merged it, and GitHub holds no auto-merge request and no merge queue entry. Run the pr-auto-merge skill: it waits until ${checks}, ${run}`,
  }[merge];
  return `${line}${keepNote(result)}`;
}

// `aidrian pr auto-merge [PR] [--json] [--check] [--standalone]`. With `--check`, the gate alone (runAutoMerge). Without it, a session
// that reads the command as the merge is never told it merged when nothing did (#620 and #622 sat green until the Human
// merged them): after a gate that allows it, one read of the pull request (the forge's mergeStatus) says whether GitHub
// merged it (exit 0, `merge` "merged"), its merge queue holds it (exit 0, "queued"), or it holds an auto-merge request
// for it (exit 0, "requested"); a pull request closed with no merge is exit 1 ("closed"); otherwise exit 4 ("none"), with
// the `gh pr merge --match-head-commit` command a session runs once every check passes, as the pr-auto-merge skill does,
// or with no strategy set, what that skill does. It never merges itself: a merge from this process would pass the merge
// guard by, which reads the session's own command, and the skill's wait for every check and its confirm.
// The read must give the head the gate passed: one that moved is exit 3, since the verdict is of the old head.
// A refusal is the gate's (exit 1), and a failed read exit 3. `--json` adds `merge`, and `command` with "none", null
// with no strategy set.
export function runAutoMergeCommand(argv, project, options = {}) {
  const { asJson, check } = parseArgs(argv);
  if (check) return runAutoMerge(argv, project, options);
  const out = options.out ?? console;
  const fail = (message) => {
    out.error(onOneLine(`aidrian pr auto-merge: ${message}`));
    return 3;
  };
  const forge = options.forge ?? forgeFor(project.root);
  const verdict = gateVerdict(argv, project, { ...options, forge });
  if (verdict.code === 3) return 3;
  if (verdict.code !== 0) {
    printVerdict(verdict, asJson, out);
    return verdict.code;
  }
  const { result, host } = verdict;
  let status;
  try {
    status = forge.mergeStatus(result.repo, result.pr, { host });
  } catch (error) {
    return fail(`could not read whether #${result.pr} merged with gh (${ghError(error)})`);
  }
  if (status?.head !== result.head) {
    return fail(`the head of #${result.pr} moved from ${result.head.slice(0, 7)} to ${String(status?.head ?? 'none').slice(0, 7)} after the gate passed it: run the command again`);
  }
  const merge = mergeState(status);
  const command = mergeCommand(result, host);
  const lines = asJson ? [JSON.stringify({ ...result, merge, ...(merge === 'none' ? { command } : {}) })]
    : verdictLines(result, `${allowedLead(result)}, ${mergeLine(merge, status, result, host, command)}`);
  for (const line of lines) out.log(line);
  return { merged: 0, queued: 0, requested: 0, closed: 1, none: 4 }[merge];
}

// The local file whose switch the gate read, as its refusal names it: for a merge from another project, the project
// run's main checkout's, by its full path, which must set it on: unset there follows no team default, since the default
// read is the other repository's, and that team's default never opts in this machine.
// `elsewhere`: the switch was read from a checkout other than the one this process runs in, as a session no Human
// attends reads the main checkout its hold names. The bare name would then send the operator to the file beside them,
// which in a second clone of the same repository is a different file of the same name that may well say "on". So the
// refusal names the full path and says whose checkout it is.
export const switchElsewhere = (machine, project) => resolvedPath(machine.root) !== resolvedPath(project.root);

// A path under the account's home folder is written `~/…` (fs.mjs shownPath): the refusal tells the session to report
// it onward, so the sentence names the file to edit without naming the account it belongs to, and `~/…` is still a path
// an operator can paste. A checkout elsewhere, such as under a temporary folder, reads as it is.
export const localFileOf = (machine, from, { elsewhere = false } = {}) => {
  const file = () => shownPath(path.join(machine.root, machine.paths.local));
  if (from) return `${file()}, the project run's main checkout, which a merge from another project needs set on: unset is off`;
  if (elsewhere) return `${file()}, the main checkout this session's hold names, which is the only one its switch is read from`;
  return machine.switchFile ?? machine.paths.local;
};

// What a refusal of the machine's switch adds when the machine was leaning on the team's `default` of "on": that the
// default is the team's permission for every machine and not this machine's consent, so the sentence says which file to
// write rather than which key the team already set. Empty otherwise, and empty on a merge from another project, where
// an unset switch is already "off" and `localFileOf` says why. The gate and the merge guard (merge-review.mjs
// policyProblem) both read it, so the command and the guard cannot come to say different things about the same file.
export const teamDefaultTail = (local, team) => (local === 'unset' && team?.default === 'on'
  ? ', which a merge from a session no Human attends needs set on: the team\'s github.autoMerge.default of "on" is the team\'s permission for every machine, and it covers every session a Human attends, an agent session under no unattended mark included, but never a session no Human attends'
  : '');

// The machine's switch a merge no Human asks for resolves under `team`, from the local file of `machine`: its own value,
// or "off" when it is unset and may not follow the team's default of "on" (a tracked local file), or, for a merge from
// another project (`from`), whenever it is unset, so another repository's default never opts this machine in.
export function mergeSwitch(machine, team, from) {
  const unset = machine.localAutoMerge === 'unset';
  if (unset && from) return 'off';
  const followsDefault = unset && team.allow && team.default === 'on';
  return followsDefault && !mayFollowTeamDefault(machine) ? 'off' : machine.localAutoMerge;
}

// The reasons the gate stops on before, or over, the machine's switch.
const BEFORE_LOCAL = new Set(['team', 'checks', 'paths']);
const noVerdict = (problem, cause) => `${problem}, and no judge's verdict lets it merge: ${cause}`;
const outsiderLine = (login) => `${login} commented, and is no member of the repository`;

// --- The sentences of the `host` row (gateVerdict) ---
//
// The row has two refusals: the host delivers no merge guard, and the caller proves no session id. They are built here,
// at module level, so a test can assert the exact sentence rather than a phrase of it, and so the contract below is
// stated once.
//
// Each sentence ends with ANSWER_SCOPE, which is read four ways: as the verdict's `why` when this row is the primary
// reason, among the `others` when another row is, after a host refusal that the checkout and path checks then replaced
// as the primary reason (the `reason !== 'team'` block in gateVerdict), and in the plain answer, which prints no field
// names at all - it opens with the refusal and lists the others as `- <reason>: <why>` (verdictLines). So it claims only
// what all four carry: which refusal opened the answer, what the list of additional refusals is and is not, and that
// the list says of itself it may not be all. It names no command and no shell, since a stop that needs the Human is
// asked in the session and this gate has no such question of its own to name (test/no-terminal-handoff.test.mjs).
export const ANSWER_SCOPE = 'this row settles nothing beyond itself: the refusal this answer opens with is the one that stopped the merge, and the additional refusals it lists are refusals and not results, so they say nothing about which checks ran, and that list says of itself that it may not be all. It is no clearance to merge, and whoever merges confirms the merge\'s conditions, and the head, independently of it';

// Whether no adapter claimed this process: UNKNOWN_HOST is the one host whose id is 'unknown' (hosts/index.mjs).
const unprovenHost = (runHost) => runHost?.id === 'unknown';

// Why the host of `runHost` delivers no merge guard. `standalone` is the caller's claim that it is no agent session,
// which changes this sentence and nothing else.
export const hostRefusalLine = (runHost, { standalone = false } = {}) => (unprovenHost(runHost)
  ? `this process proves no host and no session id, so nothing delivers the merge guard and it cannot be told from an agent whose host variables were unset${standalone ? '' : ': a caller that is no agent session passes --standalone, which changes this sentence and authorizes no merge by itself'}. ${ANSWER_SCOPE}`
  : `${runHost?.name ?? 'the session host'} does not deliver the merge guard. ${ANSWER_SCOPE}`);

// Why a caller that proves no session id is refused, whatever its host: an id of no readable shape
// (unattended-mark.mjs provesSession) leaves no way to tell this session's authorized repository apart from any
// other's, and no way to ask its host whether the guard ran for it.
export const identityRefusalLine = (runHost) => `this process proves no session id, so the harness cannot tell which repository this session is authorized to merge in, nor whether ${runHost?.name ?? 'its host'} ran the merge guard for it. ${ANSWER_SCOPE}`;

// Why a host whose guards are conditional has no judged call of this session to show, read from its guard receipt
// (lib/guard-receipt.mjs hostGuardReceipt). Such a host cannot declare `capabilities.mergeGuard`, because delivery
// there depends on the install and on the setup that is running; what it can say is the weaker fact this row then asks
// for, that a guard of the setup now running judged a call of this session lately. Only that permits anything, and no
// other state may be exempted.
//
// WHY A SENTENCE A STATE, AND A CLAUSE A CAUSE. A record this setup does not back has four causes, and they are four
// different things to fix: a host restart, a shell opened before the plugin finished its setup, another setup's record,
// an installed copy or plugin version that is no longer this one, and a guard script edited inside the session. A
// sentence that named none of them would send whoever reads it to the wrong one, and the record this reader refuses
// must never read as "guards are off on this host": it is the one state that says nothing at all about the guards, so
// wording it that way reports the layer below in words.
//
// NO SENTENCE HERE CARRIES A WORD OF THE READER'S STATE MACHINE. Those five words are machine state, and this answer is
// quoted: a session puts a gate's refusal into a pull request body, where `stale`, `foreign` or `unreadable` would be
// published as if it were a finding about the host rather than the one narrow fact this row has.
// `test/merge-receipt-row.test.mjs` holds every sentence this builder can make to both rules.
const RECEIPT_CAUSE = {
  'no-setup': 'this process carries none of its own, which is what a session resumed after the host restarted without the plugin has, and what a shell opened before the plugin finished its setup has',
  'other-setup': 'it was written under another setup of this host',
  install: 'it names another installed copy of the plugin, or another version of it, which an upgrade inside this session also leaves behind until a guard judges the next call',
  digest: 'a guard script that setup read has other bytes on disk now',
};
const RECEIPT_WHY = {
  absent: (name) => `no tool guard of ${name} has judged a call of this session, so nothing attests that the merge guard ran for it`,
  stale: (name) => `the last call of this session a tool guard of ${name} judged is older than the window a judged call vouches for, so nothing attests that one ran for this merge`,
  foreign: (name, cause) => `the record of this session was not written under the setup of ${name} now running: ${RECEIPT_CAUSE[cause] ?? 'this process cannot tell which setup wrote it'}`,
  unreadable: (name) => `this process found a record for this session and refuses it, which says nothing either way about whether ${name}'s guards are running: a record it cannot trust is no evidence`,
};
export const receiptRefusalLine = (runHost, { state, cause = null } = {}) => {
  const name = runHost?.name ?? 'the session host';
  const why = RECEIPT_WHY[state] ?? RECEIPT_WHY.absent;
  return `${why(name, cause)}. ${ANSWER_SCOPE}`;
};

// What refuses beside `given`, the sentences the verdict gives, as [{ reason, why }], each sentence once, from `checks`,
// [reason, check] pairs in the gate's order. A check gives a sentence, a list of them, or null, and reads no forge. One that
// throws cannot tell and is left out: what it would say never changes the verdict. They read each git fact once.
function otherRefusals(given, checks) {
  const said = new Set(given);
  return withGitFacts(() => checks.flatMap(([reason, check]) => {
    let found;
    try {
      found = [check() || []].flat();
    } catch {
      return [];
    }
    return found.filter((why) => !said.has(why) && said.add(why)).map((why) => ({ reason, why }));
  }));
}

// The gate's verdict: { code, result, host, localErrors }, `code` 0 on and 1 off, `result` the --json object, `host` the
// pull request's, and `localErrors` the local file's errors when the reason is local; or { code: 3 } once it printed
// the error to `out.error`. `forge` is the test seam: the forge facade (lib/forges), whose methods throw as gh does. `unattended`
// says whether no Human attends the session that runs it: its unattended mark, by the session id its host gives the
// command (hosts/index.mjs sessionIdentity), a pending or unreadable mark included. `run` gives the project run that
// mark names (waiver-stand.mjs runOf), for the run's budget of waived merges; `runHost` the host it runs under, which
// must confirm a waiver's judge (waiver-stand.mjs judgeHostProblem); `runIssue` the issue that run holds the session to,
// for the closing-word check (closing-words.mjs runClosingContext). Both come from one read of the mark (`mark`,
// closing-words.mjs markOnce); a mark that cannot be read names a run whose budget cannot be counted. `source` gives
// the repository a project run's driver works in (review/from-projects.mjs driverSource), asked only when no Human
// attends: a pull request of another repository is then a merge from another project, judged as the merge guard judges
// it, that repository's team listing the run's repository, its records from its own state folder, its project at its
// root, no policy file lifted, no judge's verdict, no closing-word check, and the switch of the run's main checkout,
// set on there, not this checkout's. `held`
// gives the session's hold, its unattended mark or the one its driver mark stands for, whose main checkout the route's
// run must be, as in the merge guard; with no route, the pull request must be of the repository it works in
// (merge-review.mjs heldElsewhere), or the gate refuses it as the guard refuses its merge. `receipt` gives the state of
// this session's guard receipt (guard-receipt.mjs hostGuardReceipt), for the host row's second delivery path; it is
// asked only for a host that declares `capabilities.mergeGuardReceipt` and a caller that proves a session id, and `env`
// is the environment its setup identifier is read from.
export function gateVerdict(argv, project, { forge = forgeFor(project.root), session = sessionIdentity(process.env).session, home, held = () => mergeHoldOf(session, home ? { home } : {}), unattended = () => held() !== null, mark = markOnce(session, home ? { home } : {}), run = () => (mark().unreadable ? null : runOf(mark().mark)), runHost = detectHost(), runIssue = () => closingContextOf(mark(), home ? { home } : {}), source = () => driverSource(session, home ? { home } : {}), env = process.env, receipt = () => hostGuardReceipt(runHost, { env, session }), out = console } = {}) {
  const fail = (message) => {
    out.error(onOneLine(`aidrian pr auto-merge: ${message}`));
    return { code: 3 };
  };
  const { target, unknown, standalone } = parseArgs(argv);
  if (unknown) return fail(`unknown argument: ${unknown}`);
  let pr;
  let view;
  try {
    view = forge.change(target, `${VIEW_FIELDS},headRefName,isCrossRepository`);
    pr = readView(view);
  } catch (error) {
    return fail(`could not read the pull request with gh (${ghError(error)})`);
  }
  if (typeof pr === 'string') return fail(pr);
  // A merge from another project, only for a project run's driver no Human attends, whose hold names its run's main
  // checkout; B's records are looked for under the name as GitHub's address spells it too.
  let from = null;
  // The main checkout the session's hold names, for a caller no Human attends, or null: the merge guard reads this
  // project and no other (merge-review.mjs markProjects), so the command must read its switch there too. Null when the
  // hold names no readable project, as a project run's attempt clone whose main checkout it cannot read gives, where
  // the attempt's own project carries the recorded switch instead (project.mjs switchFileOf).
  let holdHome = null;
  try {
    const driving = unattended() ? source() : null;
    holdHome = unattended() ? markProjects(held())?.home ?? null : null;
    if (driving && holdHome) from = fromProject({ repo: pr.repo, host: pr.host, home: holdHome, source: driving, pr: pr.number, spelled: githubSpelling(view?.url) });
  } catch {}
  // A session no Human attends that takes no route is held to the repository it works in, as the merge guard holds it: a
  // pull request of another, from that repository's checkout, gets no verdict under that checkout's switch and records.
  let stray = null;
  // A caller that proves no session id (unattended-mark.mjs provesSession) has no hold to read, so heldElsewhere's
  // sentences, which name the main checkout a hold points at, would describe a checkout it never had. Its refusal is
  // the identity one below, and the consequence of reading it as unattended is listed among the others in words a plain
  // shell can act on. This reads the fact, not the hold: a hold of the same shape may be a real mark the gate could not
  // read, which is a different thing and keeps its own sentences.
  const unprovenSession = !provesSession(session);
  if (!from) {
    try {
      stray = unattended() && !unprovenSession ? heldElsewhere(held(), pr) : null;
    } catch (error) {
      stray = `no Human attends this session, and the repository it works in could not be read (${String(error?.message ?? error).split('\n')[0]})`;
    }
  }
  let team;
  // An empty prefix is the repository root, so a failed lookup is null, which the paths check refuses, never the root.
  // A merge from another project takes that repository's project at its root, as the merge guard does.
  const prefix = from ? '' : knownPrefix(project.root);
  let refusing;
  let main;
  let policy;
  let includeGuarded = false;
  let includePolicy = false;
  let policyFiles = [];
  let policies;
  // The team's committed half of merge consent, as the two branches this route already read hold it
  // (lib/merge-consent.mjs). Reported here and nowhere else of this command's: no new forge call, and no surface that
  // cannot read it prints a state for it.
  let consent = null;
  // Why a pointer file on either branch does not read strictly (pointerProblem), or null. branchPolicies then falls back
  // to the default folder, whose stale config could read as the team's consent, so none of its values is used: the gate
  // is off with reason `team`, and every key reads as the defaults, a flow list and a required check included.
  let pointer = null;
  try {
    policies = policiesOrPointer(() => branchPolicies(forge, pr, prefix ?? ''));
    pointer = pointerProblem(policies, pr.base);
    if (pointer) policies = { ...policies, policy: DEFAULTS, basePolicy: DEFAULTS, policyErrors: [], baseErrors: [] };
    ({ main, policy, policyFiles } = policies);
    // The pointer's sentence stands for the team's refusal, so no branch is named as refusing the key itself.
    refusing = pointer ? [] : refusingBranches(policies, pr.base, 'autoMerge');
    includeGuarded = includesGuardedPaths(policies);
    // No policy file merges from another project, whatever the team lifts: the list that lets it merge is one.
    includePolicy = !from && includesPolicyFiles(policies);
    team = { ...policy.github.autoMerge, allow: !pointer && refusing.length === 0 };
    // The grant was not read either: `unreadable`, never `none`, which says the team committed none.
    consent = mergeConsent({ repo: pr.repo, base: pr.base, ...policies, ...(pointer ? { unread: pointer } : {}) });
  } catch (error) {
    return fail(error.message);
  }

  // Two refusals of this row, each on its own. A host delivers the merge guard only by an affirmative capability, and a
  // session proves who it is only by an id a mark can be filed under. Neither stands in for the other: an adapter that
  // supports the guard says nothing about whether the guard ran for this process, and a caller with no id leaves the
  // harness unable to tell which repository the session is authorized to merge in, whatever its host. `--standalone`
  // says the caller is no agent session; it changes the sentence and nothing else, since such a caller proves no
  // session id either and no local grant exists yet to stand for one (S9 of the full-auto plan).
  // RESIDUAL, recorded and narrowed rather than closed: neither check establishes that the host itself supplied what it
  // reads. Both the host's mark and the session id come from this process's environment, which a session controls, so an
  // id of the right shape with no mark filed under it reads as a session a Human attends on a host that declares the
  // guard, and an attended merge asks for no merge trust OF THE KIND THE HOLD GOVERNS: the bot's pass on the head and
  // the Human's sign-off of each flow. A settled bot answer in the record still refuses it, attended or not, and the
  // unattended waiver can return an owed sign-off before the hold is read. What these two refusals remove is the accidental case, an
  // absent or unreadable identity; they do not remove a forged one. The guard receipt below is the evidence a guard
  // writes itself, and it narrows the host half of this: a host whose guards are conditional now has to show a judged
  // call rather than a capability alone. It does not close the residual either, because a session that can run a command
  // can write that file too - lib/guard-receipt.mjs records why beside the write, and why it is still worth having
  // (docs/review.md#merge-trust).
  //
  // Two ways a host delivers the merge guard for this session, never one standing in for the other:
  //   - `capabilities.mergeGuard`, the unconditional claim: every session of that host runs the guard, whatever the
  //     install. Claude Code and Codex make it, and nothing about this session is read for them.
  //   - a guard receipt reading as a judged call, for a host that cannot make the unconditional claim at all because
  //     delivery there turns on the install and on the setup that is running (`capabilities.mergeGuardReceipt`). A
  //     declaration of it says only that such a host's guards write one; whether one ran for *this* session is what the
  //     read answers, and every state but a judged call inside the window refuses, none of them exemptable.
  // The receipt is read once, and only where it can answer: a host that declares the unconditional claim has nothing to
  // gain from it, and a caller that proves no session id has no session to look one up under, so for both the read is
  // skipped and the sentence the row gives is the one that names what is actually missing.
  // The declaration itself is read in lib/guard-receipt.mjs and nowhere else, this row included: `mergeGuardReceipt:
  // true` reads like "a receipt exists", and a gate that read it for itself would be one edit away from taking that for
  // the strong claim. What the gate asks is whether such a host writes one at all, and the state comes from the reader.
  const receiptHost = writesGuardReceipt(runHost);
  const receiptState = receiptHost && !unprovenSession ? receipt() : null;
  const hostDelivers = runHost?.capabilities?.mergeGuard === true || receiptState?.state === 'live';
  // The row refuses for either reason, and says the one that applies: a host that delivers no guard is named as such,
  // and otherwise an unprovable session id is. One row, one sentence, in the verdict and among the others alike.
  const rowRefuses = !hostDelivers || unprovenSession;
  const rowLine = () => {
    // Delivery holds and the id does not, or a receipt host whose id cannot be read at all: the identity sentence names
    // the missing thing in both, since a receipt is filed under a session and without one there is nothing to look for.
    if (hostDelivers || (receiptHost && unprovenSession)) return identityRefusalLine(runHost);
    return receiptState === null ? hostRefusalLine(runHost, { standalone }) : receiptRefusalLine(runHost, receiptState);
  };
  // Whether no Human attends this caller, for the rows that are stricter without one. Read once, since a hold read
  // costs a file read and two rows ask it; and fail-closed, since a hold the reader cannot give is no proof of a Human,
  // so a throw reads unattended, the strictest answer, exactly as the host and identity rows read an absent identity
  // (mergeHoldOf). `??=` keeps a memoized `false`, which `??` does not replace.
  let noHumanOnce;
  const noHuman = () => (noHumanOnce ??= readsUnattended(unattended));
  // The checkout whose switch this decision reads. A merge from another project takes the run's main checkout, as the
  // merge guard does, set on there. A session no Human attends takes the main checkout its own hold names, for the same
  // reason: the guard reads that one, so a session that runs this command from a second clone of the same repository
  // would otherwise be judged on the clone's switch and refused on the hold's checkout's, and withdrawing consent where
  // the hold points would withdraw it from one authority and not the other. An attended caller reads its own checkout,
  // as it always has, since the guard judges no attended merge and there is no second reading to agree with.
  // RESIDUAL, recorded: a hold that names no readable project falls back to this checkout. For a project run's attempt
  // clone that is the answer, since its own project holds the recorded switch and its `switchFile` says so. For a
  // second clone whose hold names a main checkout this process cannot read, the guard denies outright while this
  // command answers on the clone's switch; closing that needs a refusal of its own row, which is not this change.
  // A tracked local file is no machine's own, so it follows no default of "on". Read only when that default would apply.
  const machine = from ? from.source.home : (holdHome ?? project);
  const local = mergeSwitch(machine, team, from);
  // A merge no Human asks for needs this machine's own "on": the team's `default` opts a machine in for the Human's own
  // merges and stands in for nothing here, so an absent local file is off and deleting it withdraws the machine's
  // consent (config-local.mjs resolveAutoMerge). The merge guard asks it the same way, and this answer is what
  // project-stops.mjs acts on, so the command, the guard and the stop action agree or none of them does.
  let { effective, reason } = resolveAutoMerge({ autoMerge: team }, local, { unattended: noHuman() });
  // The plugin's own repository guards its release script too (PLUGIN_REPOSITORY_PATHS); no other project does. A merge
  // from another project into it holds its release workflow too, under any lift (pathsProblem `holdRelease`).
  const pluginRepository = from ? isPluginTarget(from) : isPluginRepository(project);
  // Which half of merge trust is missing, `bot` or `signoff`, when the reason is `trust`; else null.
  let trust = null;
  // With `trust` "signoff": the flow whose sign-off is missing, and the class of the decision it is for the Human.
  let signoff = null;
  // Whether the review check passed on a judge's verdict at the round cap.
  let waived = false;
  // Full autonomy's stand-in at the round cap that let the review check pass (review/round-cap-filed.mjs), or null.
  let filed = null;
  // Full autonomy's residual and security stand-ins (review/residual-filed.mjs) that stood for the head, each { kind, head, issue, findings }.
  let standIns = [];
  // What a run does next on a refusal of the review check full autonomy may answer, or null: { kind, command }.
  let route = null;
  const awaitBot = () => ({ kind: 'await-bot', command: `aidrian pr await-review ${pr.number} --request${repoFlag(project, pr.repo)}` });
  // A config.json that does not parse reads as the defaults: the read failed, and that is never the team's refusal.
  const allowLine = policies.unread
    ? `the team's github.autoMerge.allow could not be read (${policies.unread})`
    : `the team does not allow it (github.autoMerge.allow on ${pr.repo} ${refusing.join(' and ')})`;
  // The sentence names the file and, when that switch was leaning on the team's default, why the default does not
  // stand in. It takes the switch value the asking row resolved, never the primary verdict's: the secondary check below
  // opens `allow`, under which a tracked file reads "off" where the primary read "unset", and a prebuilt sentence would
  // then give an attended operator the explanation for a merge no Human asks for.
  const localLineOf = (value) => `this machine has not opted in (github.autoMerge in ${localFileOf(machine, from, { elsewhere: switchElsewhere(machine, project) })}${teamDefaultTail(value, team)})`;
  const localLine = localLineOf(local);
  let why = { team: allowLine, local: localLine }[reason] ?? null;
  // The other repository's team must list this run's repository, on both branches, before anything else counts.
  // Its files that supply that list are regular files on both branches: the forge's file read follows a link.
  const unlisted = from && !pointer ? [...fromProjectsProblems(policies, pr.base, from)] : [];
  const foreign = from ? (pointer ? null : unlisted[0] ?? policyLinkProblem(headTree(forge, pr), policies, pr.base, pr.repo)) : stray;
  if (pointer) [effective, reason, why] = [false, 'team', `the team's github.autoMerge could not be read (${pointer})`];
  else if (foreign) [effective, reason, why] = [false, 'team', foreign];
  // A session needs a delivery path for the merge guard before the gate can recommend a command. This is separate from
  // permission to run that command. No affirmative capability, no merge: a process no adapter claims (UNKNOWN_HOST) is
  // one whose host variables may simply have been unset, which an agent controls, so it is refused like any host that
  // delivers no guard rather than read as a Human at a terminal. Only `--standalone` reaches the standalone path, and
  // it grants nothing: such a caller proves no session id either, so it is judged as a session no Human attends
  // (holdOf) and every check of merge trust applies to it.
  if (effective && rowRefuses) [effective, reason, why] = [false, 'host', rowLine()];
  // The pull request with every changed file, once the paths check has read the whole list: the review check sorts it.
  let listed = pr;
  // What the start hook loads, read once the list is whole: the paths check and the review check both refuse on it.
  let loaded = null;
  // Whether headPolicyProblem let the policy files through, and the review trail, read at most once: for a verdict's bot
  // check and for merge trust.
  let policyPassed = false;
  let trail = null;
  // Why the review record refuses, null when it does not and undefined until it is judged, and each owed sign-off's sentence.
  let reviewed;
  let owedLines = null;
  // What settled.mjs bodyAccepts says over the body at the head, under the policy read first, once a check read it; the
  // body, read once for every policy it is judged under; each outsider, and each other issue the merge would close, once read.
  let accepted = null;
  let body = null;
  let outsiders = [];
  let closings = [];
  // This machine's review record of the pull request, why it refuses, given the two reads that may take, the head's tree
  // and the body, and what its sign-offs are judged by.
  // Read from files this user owns alone (withOwnRecords), and a file of another user refuses the gate rather than
  // counting as no record: an account that may write that folder could have replaced the record this gate rests on, and
  // `recordProblem`'s check of the folder cannot see a file put there after it.
  let refusedRecord = null;
  const recordOf = () => {
    const [state, refused] = withOwnRecords(() => scopedReview(from?.records ?? project, pr));
    refusedRecord ??= refused;
    return state;
  };
  const foreignRecord = (state) => from?.problem ?? (from && !state ? noForeignRecord(pr.number, from) : null);
  const unreviewed = (tree) => ({ files: listed.files, prefix, review: policy.review, errors: policies.policyErrors, ...unreviewedLists(policies, pr), startDocs: loaded, tree, pluginRepository });
  // Why the review bot's answer on record for the head leaves the merge to the Human (review/settled-bot.mjs), or null;
  // `settled` is undefined until the record is read for it.
  const settledLine = (state) => (state ? humanMerge(countedFor(state, pr.head)) : null);
  let settled;
  const signoffArgs = (state = recordOf()) => signoffInputs(pr, listed, policies, prefix, state);
  if (reason !== 'team') {
    const problem = checksProblem(policy, loadConfig(project), `${pr.repo} ${main}`);
    if (problem) [effective, reason, why] = [false, 'checks', problem];
    else {
      listed = prefix === null ? pr : wholeFiles(forge, pr);
      if (prefix !== null && typeof listed !== 'string') loaded = startDocs(forge, pr, main, policies.configFile, prefix);
      const paths = typeof listed === 'string' ? listed : pathsProblem(listed, prefix, { includeGuardedPaths: includeGuarded, includePolicyFiles: includePolicy, policyFiles, startDocs: loaded ?? undefined, pluginRepository, holdRelease: Boolean(from) });
      const head = paths || typeof listed === 'string' ? null : headPolicyProblem(forge, pr, policies, listed.files, prefix);
      if (paths || head) [effective, reason, why] = [false, 'paths', paths || head];
      else policyPassed = true;
    }
  }
  if (effective) {
    let user;
    try {
      user = forge.viewer({ host: pr.host });
    } catch (error) {
      return fail(`could not read the gh user (${ghError(error)})`);
    }
    if (typeof user !== 'string' || user === '') return fail('gh api user returned no login');
    if (pr.author.toLowerCase() !== user.toLowerCase()) {
      [effective, reason, why] = [false, 'author', `it is ${pr.author}'s pull request, not ${user}'s`];
    } else {
      try {
        outsiders = outsidersOn(forge, pr, policy.github.reviewer);
      } catch (error) {
        return fail(error.message);
      }
      const [outsider] = outsiders;
      const state = recordOf();
      const changes = changesRequested(pr);
      // The body at the head, read once and only for a waiver above low the head's review re-weighed, or a fix_now finding
      // a residual line accepted: the gate holds only the waivers it still lists, and passes only what the body still names.
      const accepts = (entry, raised) => {
        accepted ??= bodyAccepts(body ??= bodyAt(forge, pr), policy.github.pullRequest?.residuals?.section);
        return accepted(entry, raised);
      };
      let problem;
      try {
        if (!changes) reviewed = (refusedRecord === null ? null : foreignRecordWhy(refusedRecord)) ?? foreignRecord(state) ?? reviewProblem(state, pr.head, unreviewed(headTree(forge, pr)), { accepts });
        problem = changes ?? reviewed;
      } catch (error) {
        return fail(error.message);
      }
      // A sign-off of the Human's that a judge's verdict would otherwise need: merge trust's `signoff` stop.
      let owedSignoff = null;
      const readTrail = () => (trail ??= forge.reviewTrail(pr.repo, pr.number, { host: pr.host, paths: trailPaths(prefix) }));
      // A read taken now, kept for every reader after it: the closing check takes its snapshot after its commit reads,
      // so a link added while they ran is seen, and merge trust then judges that same snapshot.
      const freshTrail = () => (trail = forge.reviewTrail(pr.repo, pr.number, { host: pr.host, paths: trailPaths(prefix) }));
      // Full autonomy's stand-in at the round cap (review/round-cap-filed.mjs): a follow-up issue recorded for the head
      // decides the cap in place of a judge's verdict, read again on the forge, on the base this gate read its policies
      // for, attended or not. It lets the cap's open findings through, never a sign-off the Human owes on the head, read
      // again from the trail's files and both branches' policies, a body acceptance it did not weigh, nor a finding only
      // the Human may let merge (acceptanceProblem, with the body this gate reads at the head). A comment read that fails
      // refuses it and leaves the judge's waiver below its turn. `refile`: the recorded issue or its comment no longer
      // stands, and a new one may.
      let refile = false;
      // Full autonomy as the policies read above give it, resolved before any read the stand-in alone needs: while this
      // machine or the team keeps it off, neither branch of the stand-in below reads anything, so a trail read that
      // fails never turns the capped refusal into an error, and a recorded filing leaves the judge's waiver its turn.
      let autonomy = null;
      const autonomyOn = () => (autonomy ??= resolveFullAutonomy({ project, policies, base: pr.base })).on;
      // The consent the residual and security stand-ins rest on (full-autonomy.mjs residualConsent): full autonomy, or the
      // team's github.autoMerge.allow on both branches as the policies above read it. Only those two stand-ins read it.
      let residualOk = null;
      const consentOn = () => {
        autonomyOn();
        return (residualOk ??= residualConsent({ autonomy, policies, base: pr.base })).on;
      };
      // What the stand-in decides on: the review trail, and the branch policies that trail gives, as the merge guard
      // reads them (review/round-cap-filed.mjs readMerge), read afresh when it gives none, never the policies read before
      // it, so a policy the team changed on the same base in between, full autonomy turned off or a sign-off required,
      // is the one honoured; full autonomy is resolved again under them. { error } when a read fails. Read once.
      let reads = null;
      const standInReads = () => (reads ??= readStandIn());
      const readStandIn = () => {
        let read;
        try {
          read = readTrail();
        } catch (error) {
          return { error: `could not read the review trail of #${pr.number} with gh (${ghError(error)})` };
        }
        try {
          const fresh = trailPolicies(read, pr, prefix ?? '') ?? branchPolicies(forge, pr, prefix ?? '');
          return { trail: read, policies: fresh, autonomy: resolveFullAutonomy({ project, policies: fresh, base: pr.base }), accepts: trailAccepts(read, fresh) };
        } catch (error) {
          return { error: error.message };
        }
      };
      // Full autonomy's residual and security stand-ins (review/residual-filed.mjs): what the record holds for the Human
      // passes once the findings of each kind filed and judged for the head stand, read again (standInsCover), and only then:
      // `covered` names them for every reader after it, the round cap's stand-in included. A kind with none recorded is
      // routed to its filing, one kind at a time, once every kind recorded stood.
      let covered = null;
      let fallen = false;
      const held = !from && !outsider && !changes && problem ? heldAt(state, pr.head) : [];
      const kinds = STAND_INS.filter((kind) => held.some((each) => each.kind === kind));
      const standing = kinds.filter((kind) => residualFor(state, pr.head, kind));
      if (standing.length) {
        const before = problem;
        const cannot = (why, { noun } = standing[0]) => {
          fallen = true;
          return `${before}, and the ${noun} filed for it cannot stand in for the Human: ${why}`;
        };
        if (!consentOn()) problem = cannot(residualOk.why);
        else {
          const at = standInReads();
          if (at.error) return fail(at.error);
          const stand = standInsCover({ kinds: standing, project, state, head: pr.head, base: pr.base, autonomy: at.autonomy, policies: at.policies, trail: at.trail, forge, repo: pr.repo, url: view?.url ?? null, pr: pr.number, host: pr.host, prefix, runHost: runHost ?? {} });
          if (stand.problem) problem = cannot(stand.problem, stand.kind);
          else {
            [standIns, covered] = [stand.substitutes, stand.covered];
            // Read again under the trail's policies, as the stand-in was: a residuals section renamed since is the one honoured.
            try {
              reviewed = foreignRecord(state) ?? reviewProblem(state, pr.head, unreviewed(headTree(forge, pr)), { accepts: at.accepts, covered });
            } catch (error) {
              return fail(error.message);
            }
            problem = reviewed;
          }
        }
      }
      const unfiled = fallen ? undefined : kinds.find((kind) => !standing.includes(kind));
      if (unfiled && !briefTaken(state, pr.head, session, unfiled) && residualsAt(state, pr.head, unfiled).ok && consentOn()) {
        // No brief issued for findings the stand-in may take: the refusal names the route, so a run files them instead of
        // parking the merge, but only once what the writer checks first holds, under the trail's policies (standProblem):
        // while the review bot's pass of the head is pending, the route waits for it, and a filing the writer would refuse
        // is never named. A head whose brief was issued takes no second judge, so no route; a brief this session reserved
        // and never printed, as after a failed post, it issues again.
        const at = standInReads();
        if (at.error) return fail(at.error);
        let blocked;
        try {
          blocked = standProblem({ config: loadConfig(project).config, state, head: pr.head, base: pr.base, autonomy: at.autonomy, policies: at.policies, trail: at.trail, forge, repo: pr.repo, host: pr.host, pr: pr.number, prefix, runHost: runHost ?? {}, kind: unfiled });
        } catch (error) {
          return fail(error.message);
        }
        if (!blocked) {
          route = { kind: 'file-residuals', command: `aidrian pr file-residuals ${pr.number}${unfiled.flag} --brief${repoFlag(project, pr.repo)}` };
          problem = `${problem}; ${residualRoute(route.command, unfiled)}`;
        } else if (waits(blocked)) {
          route = awaitBot();
          problem = `${problem};${residualWait({ head: pr.head, why: blocked.bot.why, kind: unfiled })}`;
        }
      }
      const recorded = !from && !outsider && !changes && problem && waiverKind(state, pr.head) === 'round_cap' && filedFor(state, pr.head);
      // The consent the round cap's stand-in rests on: full autonomy, but at the proportion stop either consent
      // (round-cap-filed.mjs capConsent), the team's github.autoMerge.allow included.
      const proportion = proportionStopped(state, pr.head);
      const capOn = () => (proportion ? consentOn() : autonomyOn());
      const capOff = () => (proportion ? residualOk.why : `full autonomy is off (${autonomy.why})`);
      // A recorded filing that consent no longer backs: the refusal says so, from what was read already.
      if (recorded && !capOn()) problem = `${problem}, and the follow-up issue recorded for it cannot stand in for the Human: ${capOff()}`;
      if (recorded && capOn()) {
        let stand;
        const at = standInReads();
        if (at.error) return fail(at.error);
        try {
          stand = filedStands({ state, head: pr.head, base: pr.base, autonomy: at.autonomy, policies: at.policies, trail: at.trail, forge, repo: pr.repo, url: view?.url ?? null, pr: pr.number, host: pr.host, prefix, accepts: at.accepts, covered });
        } catch (error) {
          return fail(error.message);
        }
        if (stand.substitute) [filed, problem] = [stand.substitute, null];
        else {
          problem = `${problem}, and the follow-up issue recorded for it cannot stand in for the Human: ${stand.problem}`;
          refile = stand.refile === true;
        }
      }
      // A judge's verdict under the unattended waiver whenever the filed stand-in did not clear the cap, as the merge guard
      // tries it after rejecting the stand-in: an entry full autonomy no longer backs never closes the waiver's route.
      if (!filed && !from && !outsider && !changes && problem && waiverKind(state, pr.head) === 'round_cap') {
        let stand;
        try {
          stand = waivedReview({
            project, config: loadConfig(project).config, state, pr: pr.number, head: pr.head, policies, repo: pr.repo, host: pr.host, base: pr.base, prefix, trail: () => wholeTrail(forge, readTrail(), pr), run: run(), mark: mark().unreadable ? null : mark().mark, runHost,
          });
        } catch (error) {
          return fail(`could not read the review trail of #${pr.number} with gh (${ghError(error)})`);
        }
        if (stand.waived) {
          // A waiver lets the cap's open findings through, never a body acceptance it did not weigh (bodyProblem), nor a
          // finding the step accepted that only the Human may let merge (stepProblems).
          try {
            problem = bodyProblem(state, pr.head, accepts) ?? stepProblems(state, covered).next().value ?? null;
          } catch (error) {
            return fail(error.message);
          }
          waived = problem === null;
        }
        // A sign-off the Human owes on the head, found before any verdict is read, stops as merge trust does, with its
        // flow and class, so a run parks it as a decision for the Human.
        else if (stand.kind === 'signoff') {
          [problem, owedSignoff] = [null, stand.why];
          const unsigned = stand.unsigned ?? [];
          owedLines = stand.whys;
          signoff = { flow: unsigned[0] ?? null, signoffClass: signoffClassOf(policy, unsigned) };
        } else problem = noVerdict(problem, stand.why);
      }
      // No stand-in recorded at a cap full autonomy may decide, or one whose issue or comment no longer stands
      // (`refile`): the refusal names the route to a new one, so a run under `autopilot`, which reads this line and no
      // merge guard denial, files the findings instead of parking the cap. Only once what the writer checks before filing
      // holds (standInProblem, under the trail's policies, and no acceptance held against the body at the head,
      // acceptanceProblem, both under those policies): while the review bot's pass of the head is pending, it names waiting
      // for the bot (BOT_WAIT), never for a bot unset or a review of the head that did not pass, and a filing
      // the merge would refuse, as on a sign-off the Human owes or a residual line the body no longer holds, is never named.
      // While full autonomy is off, it reads nothing.
      if (problem && !filed && !waived && !from && !outsider && !changes && waiverKind(state, pr.head) === 'round_cap' && (refile || !filedFor(state, pr.head))
        && fileableAtCap(state, pr.head, { covered }).ok && capOn()) {
        const at = standInReads();
        if (at.error) return fail(at.error);
        let blocked;
        let held;
        try {
          blocked = standInProblem({ state, head: pr.head, base: pr.base, autonomy: at.autonomy, policies: at.policies, trail: at.trail, forge, repo: pr.repo, host: pr.host, pr: pr.number, prefix });
          held = !blocked || waits(blocked) ? acceptanceProblem(state, pr.head, at.accepts, covered) : null;
        } catch (error) {
          return fail(error.message);
        }
        // The writer refuses a filing an acceptance on record holds, so `held` names no route.
        if (held) blocked = { problem: held };
        if (!blocked) {
          const fixed = capIssue(covered, { forge, repo: pr.repo, host: pr.host, pr: pr.number, ids: fileableAtCap(state, pr.head, { covered }).ids });
          route = { kind: 'file-findings', command: fileCommand({ pr: pr.number, head: pr.head, flag: repoFlag(project, pr.repo) }), ...(fixed ? { issue: { title: fixed.title, body: fixed.body } } : {}) };
          problem = `${problem}; under ${proportion ? 'the team\'s auto-merge consent or full autonomy' : 'full autonomy'}, file the open findings as one ${refile ? 'new ' : ''}follow-up issue${issueAsk(fixed)}, run \`${route.command}\` as its own command, then merge naming that head`;
        } else if (waits(blocked)) {
          route = awaitBot();
          problem = `${problem};${waitRoute({ head: pr.head, why: blocked.bot.why, proportion })}`;
        }
      }
      // Once the review stands, a round limit a judge's waiver or a stand-in let through included: it stands only under
      // the review settings it was planned under, the ones both branches hold now (plannedProblem).
      if (!outsider && !problem) problem = plannedProblem(state, pr.head, { policies, base: pr.base });
      // Product feedback, for every merge this gate judges, on the pull request as it viewed it, with the files the paths
      // check judged, so a rename counts by its two paths (pr-product-feedback.mjs
      // feedbackOwed). A read that fails is an error a project run retries, not owed feedback it parks.
      let feedback = null;
      if (!outsider && !problem && !owedSignoff) {
        try {
          feedback = feedbackOwed(forge, project, { number: pr.number, repo: pr.repo, host: pr.host, view: { ...view, files: listed.files, changedFiles: listed.changedFiles }, main, ...(from ? { at: { state: from.records.recordsAt.state, prefix } } : {}) });
        } catch (error) {
          return fail(`could not read the product feedback of #${pr.number} (${ghError(error)}); the merge stays off until it can`);
        }
      }
      // The closing words of a project run's issue session, from the final review verdict: read only when every check
      // before them allows it, a review a judge's verdict waived included. One read of the mark gives the run and its
      // issue. A merge from another project is of no issue of the run, so its closing words are B's own.
      const context = outsider || problem || feedback || from ? undefined : runIssue();
      let closing = null;
      if (context !== undefined && unattended()) {
        try {
          closings = closingProblems(forge, pr, context, freshTrail);
          closing = closings[0] ?? null;
        } catch (error) {
          return fail(error.message);
        }
      }
      if (outsider) [effective, reason, why] = [false, 'outsider', outsiderLine(outsider)];
      else if (problem) [effective, reason, why] = [false, 'review', problem];
      else if (feedback) [effective, reason, why] = [false, 'feedback', feedback];
      // Before merge trust, as for any merge: a pull request that would close another issue stops on that first.
      else if (closing) [effective, reason, why] = [false, 'closes', closing];
      else if (owedSignoff) [effective, reason, why, trust] = [false, 'trust', owedSignoff, 'signoff'];
      else if (unattended()) {
        // The record is this machine's word, which a confined session can write: a merge no Human attends rests on the
        // forge too. The merge guard holds the merge itself to the same.
        try {
          readTrail();
        } catch (error) {
          return fail(`could not read the review trail of #${pr.number} with gh (${ghError(error)})`);
        }
        // A merge no Human asks for never leaves the merge to a merge queue, as the merge guard holds it, nor takes the
        // policy of a base the trail says it was retargeted from.
        const queued = baseMovedProblem(trail, pr.base) ?? mergeQueueProblem(trail, pr.base);
        const verdict = queued ? { kind: 'queue', why: queued } : trustVerdict({ trail, reviewer: policy.github.reviewer, ...signoffArgs(state) });
        if (queued) [effective, reason, why] = [false, 'team', queued];
        else if (verdict) [effective, reason, why, trust] = [false, 'trust', verdict.why, verdict.kind];
        if (verdict?.kind === 'signoff') {
          signoff = { flow: verdict.flow, signoffClass: signoffClassOf(policy, verdict.unsigned ?? [verdict.flow]) };
          owedLines = verdict.whys;
        }
      }
      // A settled bot answer is the loop's word, never the bot's pass: no session merges on it unasked, attended or not.
      settled = settledLine(state);
      if (effective && settled) [effective, reason, why, trust] = [false, 'trust', settled, 'bot'];
    }
  }

  // What else refuses, from what the checks above read and this machine's files, in the gate's order. `judged` is the
  // changed files as far as they are known: a rename whose old path was not read by its new path alone.
  const judged = (typeof listed === 'string' ? pr : listed).files.map((file) => (isRename(file) ? { ...file, changeType: 'ADDED' } : file));
  const rules = { policyFiles, startDocs: loaded ?? undefined, pluginRepository, holdRelease: Boolean(from) };
  const refused = stray || prefix === null ? [] : refusedPaths(judged, prefix, { ...rules, includeGuardedPaths: includeGuarded, includePolicyFiles: includePolicy });
  // A check that would need a forge read says nothing: `unread` stands for that read.
  let asked = false;
  const unread = () => {
    asked = true;
    throw new Error('not read');
  };
  // Every refusal of the review record, or none once the gate let it stand.
  const recordProblems = () => {
    if (reviewed === null || waived || filed) return [];
    const state = recordOf();
    if (!state || foreignRecord(state)) return [foreignRecord(state) ?? NO_RECORD];
    const { status, head } = state.outcome ?? {};
    // A judge's verdict may lift a review at the round cap, unless what stopped it there keeps one from standing.
    const liftable = !from && status === 'round_limit' && head === pr.head && !refusingBranches(policies, pr.base, 'unattendedWaiver').length;
    // Past its plan, a `none_needed` review is judged by the whole file list, and its files by the head's tree.
    const unjudged = status === 'none_needed' && loaded === null && head === pr.head && !planProblem(state.outcome);
    const outcome = [];
    if (!unjudged) {
      for (const problem of outcomeProblems(state, pr.head, unreviewed(unread))) {
        if (asked) break;
        outcome.push(problem);
      }
    }
    return [
      ...(reviewed && !liftable ? [reviewed] : []), owedProblem(state) ?? [],
      ...(liftable ? [...capCauses(state, pr.head)].map((cause) => noVerdict(outcome[0], cause)) : outcome),
      // A body no check read cannot say which findings it still names: one that rests on that is left out.
      ...bodyProblems(state, pr.head, accepted ?? (() => true)), ...stepProblems(state), ...waiverProblems(state, pr.head, accepted ?? (() => false)),
    ].flat();
  };
  const others = effective ? null : otherRefusals([why, ...(reason === 'review' ? [reviewed] : [])], [
    ['host', () => (rowRefuses ? rowLine() : null)],
    ['team', () => (unattended() && unprovenSession ? 'no Human attends this session, since it proves no session id, so every check that needs the session\'s own hold refuses it' : null)],
    ['team', () => unlisted],
    ['team', () => (refusing.length ? allowLine : null)],
    // A pull request of another repository than the session's is judged by none of this checkout's files.
    ...(stray ? [] : [
      // Under a pointer that does not read strictly no branch's check lists were read, so there is nothing to compare.
      ['checks', () => !pointer && ['team', 'checks'].includes(reason) && [...checksProblems(policy, loadConfig(project), `${pr.repo} ${main}`)]],
      // Too many files, or more than the count, is refused with no further read; fewer than the count are read whole first.
      ['paths', () => tooManyFiles(pr.changedFiles)],
      ['paths', () => (prefix === null || pr.files.length > pr.changedFiles ? pathsProblem(pr, prefix) : null)],
      ['paths', () => refused.map((each) => each.why)],
      ['local', () => {
        if (!BEFORE_LOCAL.has(reason)) return null;
        const open = { ...team, allow: true };
        // The switch as this row resolves it, under an allow the team refused: a tracked file reads "off" here where
        // the primary verdict read "unset". The same attendance the primary verdict read, so a verdict stopped at an
        // earlier row still reports this row as the merge would find it, and a reader of the others list is told the
        // same thing as a reader of `reason`; and the sentence comes from this value, not the primary's.
        const opened = mergeSwitch(machine, open, from);
        return resolveAutoMerge({ autoMerge: open }, opened, { unattended: noHuman() }).effective ? null : localLineOf(opened);
      }],
      ['outsider', () => outsiders.map(outsiderLine)],
      ['review', () => requestedChanges(pr)],
      ['review', recordProblems],
      ['closes', () => closings],
      ['team', () => (trail && unattended() ? [baseMovedProblem(trail, pr.base) ?? [], mergeQueueProblem(trail, pr.base) ?? []].flat() : null)],
      ['trust', () => (trail && unattended() ? botProblem(trail, pr.head, policy.github.reviewer) : null) ?? (settled === undefined ? settledLine(recordOf()) : settled)],
      ['trust', () => owedLines ?? (loaded !== null && unattended() ? signoffVerdict(signoffArgs())?.whys : null)],
    ]),
  ]);
  // The guarded paths only the lifts let through: each refused without them, a policy file only once its head's check passed,
  // and none from a list that is cut short or holds a rename with no old path read, which hides what it refuses.
  const verified = typeof listed !== 'string' && listed.files.length === listed.changedFiles && !listed.files.some(isRename);
  const stopped = new Set(refused.map((each) => each.path));
  const unlifted = { ...rules, startDocs: typeof loaded === 'string' ? undefined : rules.startDocs };
  const lifted = !includeGuarded || !verified || stray || prefix === null ? [] : judged
    .filter((file) => !stopped.has(file.path) && (policyPassed || !isPolicyPath(file.path, policyFiles)) && pathsProblem({ files: [file], changedFiles: 1 }, prefix, unlifted))
    .map((file) => file.path);

  const keepBranch = keepBranchWhy(forge, pr, view);
  const result = {
    effective, reason, why, allow: team.allow, local, strategy: team.strategy, deleteBranch: team.deleteBranch && !keepBranch,
    deleteWorktree: team.deleteWorktree, ...(keepBranch ? { keepBranch } : {}), pr: pr.number, head: pr.head, repo: pr.repo, base: pr.base, unattendedGrant: consent, ...(waived ? { waived } : {}), ...(trust ? { trust } : {}), ...(trust === 'signoff' ? signoff ?? {} : {}),
    ...(effective && (filed || standIns.length) ? { substitutes: [...standIns, filed].filter(Boolean) } : {}),
    ...(reason === 'review' && route ? { route } : {}),
    ...(others ? { others, othersComplete: false } : {}), ...(lifted.length ? { guardedPathsLetThrough: [...new Set(lifted)] } : {}),
  };
  const localErrors = reason === 'local' ? machine.errors.filter((each) => each.startsWith(`${machine.paths.local}:`)) : [];
  return { code: effective ? 0 : 1, result, host: pr.host, localErrors };
}

// --- The closing words of a project run's issue session (reason `closes`, lib/closing-words.mjs) ---

// Why the title, body, or a commit of the pull request `pr` ({ repo, host, number, head }) would close, or its title link,
// an issue other than the run's own, by `context` { own, prefixes } (closing-words.mjs runClosingContext), one sentence each. First
// the commits, from the forge's list for the pull request at exactly `head`, which must be all of them: GitHub lists at
// most 250, and a commit's message is fixed by its SHA. Then one snapshot, the review trail `takeTrail` reads afresh
// after them, gives the title, the body, and the issues the forge itself links to close at the merge, a sidebar link
// included (closing-words.mjs forgeClosingProblem), as the merge guard judges them: an edit or a link made while the
// commits were read is seen, and merge trust reads that same snapshot after it. Throws, naming the read, when gh fails
// or the head moved during the read: the caller exits 3, and the stop's command waits for a settled head rather than
// refuse on a race.
export function closingProblems(forge, pr, context, takeTrail) {
  const { repo, host, number, head } = pr;
  let pull;
  let commits;
  try {
    pull = forge.pull(repo, number, { host });
  } catch (error) {
    throw new Error(`could not read the commit count of #${number} with gh (${ghError(error)})`);
  }
  if (pull?.head?.sha !== head) throw new Error(`the head of #${number} moved from ${head.slice(0, 7)} to ${String(pull?.head?.sha ?? 'none').slice(0, 7)} while the gate read its commits`);
  if (!Number.isInteger(pull.commits)) return [`gh returned no commit count for #${number}`];
  try {
    commits = forge.changeCommits(repo, number, { host });
  } catch (error) {
    throw new Error(`could not read the commits of #${number} with gh (${ghError(error)})`);
  }
  // A refusal of the commit list waits for the trail's head check below: a push between the reads changes the list, and
  // is a moved head the stop retries on, never `closes` for the head before it.
  const problems = [];
  const messages = [];
  if (!Array.isArray(commits) || commits.length !== pull.commits) problems.push(`gh listed ${Array.isArray(commits) ? commits.length : 'none'} of its ${pull.commits} commits, and GitHub lists at most 250, so a closing word may hide in one it did not list`);
  for (const commit of Array.isArray(commits) ? commits : []) {
    const message = commit?.commit?.message;
    if (typeof message === 'string') messages.push({ where: `commit ${String(commit.sha ?? '').slice(0, 7) || 'with no SHA'}`, text: message });
  }
  if (Array.isArray(commits) && messages.length < commits.length) problems.push(`gh returned a commit of #${number} with no message`);
  let trail;
  try {
    trail = takeTrail();
  } catch (error) {
    throw new Error(`could not read the review trail of #${number} with gh (${ghError(error)})`);
  }
  if (typeof trail?.head !== 'string' || trail.head.toLowerCase() !== head.toLowerCase()) {
    throw new Error(`the head of #${number} moved from ${head.slice(0, 7)} to ${String(trail?.head ?? 'none').slice(0, 7)} while the gate read its title, body, and the issues it closes`);
  }
  // What the forge did give is judged too, after the refusal for what it did not.
  const given = [{ where: 'its title', text: trail.title, title: true }, { where: 'its body', text: trail.body === null ? '' : trail.body }].filter(({ text }) => typeof text === 'string');
  if (given.length < 2) problems.push(`the forge gave no title or body for #${number}`);
  const texts = [...given, ...messages];
  return [...problems, ...closingTextsProblems(texts, context, pr), ...forgeClosingProblems(trail, context, pr)];
}

// The class of the decision the missing sign-offs of `flows` are for the Human (`aidrian project stop-action` names it):
// `security` when the default branch's config, `policy`, has any of them a security sign-off, a flow whose id holds the
// word `security` or whose `require` names the security-engineer agent; `product` otherwise, a flow it does not define
// included. A single flow id is read as a list of one.
export function signoffClassOf(policy, flows) {
  const security = (flow) => {
    if (typeof flow !== 'string') return false;
    const defined = policy?.review?.flows?.[flow];
    return flow.split('-').includes('security') || (Array.isArray(defined?.require) && defined.require.includes('agent:security-engineer'));
  };
  return (Array.isArray(flows) ? flows : [flows]).some(security) ? 'security' : 'product';
}
