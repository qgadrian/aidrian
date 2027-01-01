// `aidrian pr product-feedback <status|record|answer|recheck|post|items|diff>`: what a pull request's product feedback holds, and
// whether any of it is still owed. One record per pull request lives in the state folder, at
// `product-feedback/<owner>/<name>/pr-<n>/record.json`; feedback-record.mjs reads it. docs/config.md#product-feedback
// describes the commands.
//
// An item is sorted into a kind, taking the first that fits: `choice`, what the docs do not settle or any finding a
// product manager owns; `minor`, polish, an opinion, or a consideration; `defect`, an observed blocker or friction, or a
// product manager's gap the docs do settle. A persona item keeps its decision in triage.json under its `audit_key`, the
// one store, so the Audit inbox and `status` read the same decision; a product-manager item has no audit key, so its
// decision is its `answer` here. What counts as answered is applied when it is read (itemState), whoever recorded it.
//
// `status` takes the team's values only from GitHub, at the default branch and at the base (pr-auto-merge branchConfig),
// so a branch cannot raise or lower them, and the machine's choice only from the main checkout's local file
// (project.localFeedbackAuto). Before any gh call it reads git alone (localFeedback): when that says off, it is clear
// with no gh call, so a project without the feature pays none; anything else goes to GitHub, which decides. `record` and `recheck` take the repository, the number, and the head only from gh, and
// `record` stores `limited` by `aidrian pr resolve`'s reads and rule, which the post rule reads.
// `post` is the one path that posts: it refuses a body holding anything local, and nothing is ever read back from a
// comment into the record.
//
// `items` lists where each item stands, whatever `auto` says, and `diff` writes the diff beside the record for the
// product-manager read.
//
// Exit codes: `status` 0 clear, 2 owed, 3 error; every other action 0 done, 3 refused or failed, with the record untouched.
//
// In a project run's issue session, which the start's marker in the environment names (project-registries.mjs
// ATTEMPT_ENV), `answer`, `recheck`, and `post` are refused before they write or call the forge: an answer and a post are
// the Human's (docs/config.md#in-an-issue-session). `diff` writes the diff in the attempt's drop folder instead, and
// `record` hands the product-manager read over there (handOver), as data the run's gate records outside the sandbox
// (project-feedback.mjs, recordHandedRead). `status` and `items` still run. The marker is only the message: the
// session's sandbox, which grants no feedback folder, is the control.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { attemptOf, systemReal } from './attempt-clone.mjs';
import { DECISION_NEEDS, decisionProblem, FINAL, readTriage, recordDecision, reportName, sidecarName, sidecarProblems, today, TRIAGE_FILE } from './audits.mjs';
import { commandConfig, DEFAULTS, loadConfig, stateDirProblem, strictConfigFromText } from './config.mjs';
import { appliedHandOver, askQuestion, AUDIT_KEY, cleanTitle, decisionFields, decisionOf, HANDED, HANDED_MOST, handedStands, heldFor, humanAnswer, itemState, labelOf, openDecisions, KINDS, noteFeedbackFolder, PERSONA, PRODUCT_MANAGER, readRecord, RECORD_VERSION, recordPath } from './feedback-record.mjs';
import { readDrop, writeDrop } from './drop-file.mjs';
import { feedbackOwnShell, feedbackOwnShellHost } from './hosts/index.mjs';
import { shellQuote } from './review/dispatch.mjs';
import { checkHandOver, FEEDBACK_DROP, FEEDBACK_RECEIPT, handOverId, receiptOf } from './feedback-handover.mjs';
import { forgeFor } from './forges/index.mjs';
import { isDirectory, isFile, isObject, isWithin, pauseSync } from './fs.mjs';
import { runGit } from './git.mjs';
import { withLocks } from './jsonl.mjs';
import { loadKnowledge } from './knowledge.mjs';
import { ACCESS_DOC, parsePersona, personaDocs, previewPatterns } from './personas.mjs';
import { branchConfig, defaultBranch, ghError, notFound, readView, VIEW_FIELDS, wholeFiles } from './pr-auto-merge.mjs';
import { checkoutRemotes } from './pr-checks.mjs';
import { localDiff, pullRequestDiff } from './pr-diff.mjs';
import { ATTEMPT_ENV } from './project-registries.mjs';
import { changedFilesMatch, fromOutside, parseTarget, projectFolder } from './pr-resolve.mjs';
import { committedConfigFile, repoRoot, stateDir, stateRoot, strictConfigPathIn } from './project.mjs';
import { FEEDBACK_NO_LIST } from './review/config.mjs';
import { decodedCopy, neutralized, refusedKind } from './review/publish.mjs';

const ITEM_ID = /^PF([1-9]\d*)$/u;
const RECHECKS = ['confirmed', 'reopened'];
const USAGE = [
  'usage: aidrian pr product-feedback status PR [--json]',
  '       aidrian pr product-feedback record PR [--report FILE] [--items FILE] [--none-found --read-by product-manager]',
  '              [--supersede --read-head SHA --read-base BRANCH [--read-by product-manager]] [--diff FILE]',
  '              a second record adds to the items of the earlier one; --supersede says this run\'s product-manager read replaces it',
  '       aidrian pr product-feedback answer PR ITEM DECISION [--by WHO] [--reason T] [--issue K] [--url U] [--doc D]',
  '       aidrian pr product-feedback recheck PR ITEM confirmed|reopened [--note T]',
  '       aidrian pr product-feedback post PR --body-file FILE',
  '       aidrian pr product-feedback items PR [--json]',
  '       aidrian pr product-feedback diff PR',
].join('\n');
// What a pull request with nothing recorded needs: the read itself, never a record of no read.
const notRun = (number) => `nothing has read #${number}: run the persona-audit skill on it, or the product-manager read of its diff, then record what that run found`;

// The kind of a persona finding, from its sidecar entry.
export function deriveKind({ owner, severity, label }) {
  if (owner === PRODUCT_MANAGER) return 'choice';
  if (severity === 'polish' || label === 'opinion') return 'minor';
  return 'defect';
}

// Why this decision may not be given for this kind by this answerer, or null: the table of itemState, at the door.
// `--by product-manager` may give what the Human gives but `decided`, and on a defect only fix-now or defer with a
// reason; it counts as the Human's only where the team's review.productFeedback.decidedBy says `product-manager`
// (itemState), and the answer rule holds `--by human` alone. A `defer` takes its reason from everyone, the Human
// included: on a defect it is what accepts a real finding unfixed, and the record would otherwise say only "deferred".
function tableProblem({ kind }, { decision, by, reason }) {
  const human = by === 'human';
  const decider = human || by === PRODUCT_MANAGER;
  const ask = `it counts only as the Human's, with --by human, or as the product manager's verdict where review.productFeedback.decidedBy says "${PRODUCT_MANAGER}", with --by ${PRODUCT_MANAGER}`;
  if (decision === 'decided') return human ? null : 'decided is the Human\'s product decision: it counts only as the Human\'s, with --by human';
  // A defer puts an item off, so it says why, whatever its kind and whoever defers it, the Human included. On a defect
  // it accepts a real finding unfixed, and the reason is the one record of that, which the feedback comment prints.
  const deferProblem = decision === 'defer' && !reason?.trim()
    ? `defer on a ${kind === 'minor' ? 'minor item' : kind} needs --reason${kind === 'defect' ? ': it accepts a real finding unfixed, and the reason is what the record and the feedback comment then say about it' : ''}`
    : null;
  if (kind === 'choice') return decider ? deferProblem : `this item is a product choice: ${ask}`;
  if (kind === 'minor') {
    if (decision === 'defer') return deferProblem;
    return decider ? null : `a minor item takes defer with a reason from a session; ${decision} ${ask}`;
  }
  if (decider && decision === 'defer') return deferProblem;
  if (decision === 'fix-now' || human) return null;
  return `this item is a defect, which takes fix-now from a session, and fix-now or defer with a reason as the product manager's verdict where review.productFeedback.decidedBy says "${PRODUCT_MANAGER}"; ${decision} counts only as the Human's, with --by human`;
}

// The state folder of a command that writes feedback (record, answer, recheck, post, diff), noted under the state root
// before the command writes anything or calls the forge, when config.json `state.dir` moved it (noteFeedbackFolder).
function writingState(project) {
  const state = stateDir(project, { config: commandConfig(project, { exitCode: 3 }) });
  noteFeedbackFolder(state, stateRoot());
  return state;
}

function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, file);
}
const writeRecord = (file, record) => writeAtomic(file, `${JSON.stringify(record, null, 2)}\n`);

// The record file's bytes, or null where there is none, for a reader that only needs to tell whether it changed. A
// read that fails any other way throws: it cannot be told from a file that is simply not there.
function recordText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Reads, changes, and writes the record under its lock. Throws when it cannot be read or is not this pull request's.
function updateRecord(file, pr, change) {
  mkdirSync(path.dirname(file), { recursive: true });
  return withLocks([file], () => {
    const record = readRecord(file, pr);
    if (!record) throw new Error(notRun(pr.number));
    change(record);
    writeRecord(file, record);
    return record;
  });
}

// The pull request as gh describes it: readView's fields, with `repo` as gh's URL spells it, and `crossRepository` when
// `fields` asks gh for it. As `aidrian pr resolve` holds it, the argument is checked first, and gh's answer, like a URL's
// repository, must be a remote of this checkout.
// `viewed` is gh's answer to that same view when the caller already has it, as the ready hold does: it is held to the same checks.
function pullRequest(value, { forge, remotes }, fields = VIEW_FIELDS, viewed = null) {
  const target = parseTarget(value);
  if (target.refusal) throw new Error(target.refusal);
  const spelled = ({ host, owner, name }) => `${host}/${owner}/${name}`;
  const notRemote = (where) => new Error(`not a remote: ${spelled(where)} is not a remote of this checkout`);
  const isRemote = (where) => remotes().includes(spelled(where).toLowerCase());
  if (target.host && !isRemote(target)) throw notRemote(target);
  let view = viewed;
  try {
    view ??= forge.change(String(target.number), fields, { repo: target.host ? spelled(target) : null });
  } catch (error) {
    throw new Error(`could not read pull request ${target.number} with gh (${ghError(error)})`);
  }
  const pr = readView(view);
  if (typeof pr === 'string') throw new Error(pr);
  const answered = parseTarget(pr.number === target.number ? view.url : '');
  if (!answered.host || answered.number !== target.number) throw new Error(`gh answered for no pull request ${target.number}`);
  if (!isRemote(answered)) throw notRemote(answered);
  return { ...pr, repo: `${answered.owner}/${answered.name}`, crossRepository: view.isCrossRepository };
}

// Whether the pull request comes from outside the team, by the reads and the rule of `aidrian pr resolve` (fromOutside).
// `record` stores it, so the post rule (rules/product-feedback-post.mjs), which runs no gh, can hold a post to the Human.
function readLimited(forge, pr) {
  let pull;
  try {
    pull = forge.pull(pr.repo, pr.number, { host: pr.host });
  } catch (error) {
    throw new Error(`could not read who opened #${pr.number} with gh (${ghError(error)}), so nothing was recorded`);
  }
  const limited = fromOutside(pr.crossRepository, pull);
  if (limited === null) throw new Error(`gh did not say whether #${pr.number} comes from outside the team, so nothing was recorded`);
  return limited;
}

const unionOf = (lists) => [...new Set(lists.flat())];
const feedbackOf = (config) => config.review.productFeedback;
const targetFilesOf = (config) => (config.review.visual?.targets ?? []).flatMap((target) => target.files);
// The errors that leave a branch's feedback settings unreadable. Auto with no file list is read, as clear.
const unreadableFeedback = (error) => /"review(?:"|\.productFeedback)/u.test(error) && !error.endsWith(FEEDBACK_NO_LIST);
// A branch's config by the rules of a reader that must not take a broken file for the defaults. A file gh does not have is
// no config. `visualBroken` says the file sets a `review.visual` that its checks dropped, whose files are then unknown.
function readBranch(forge, pr, branch, prefix) {
  let visualBroken = false;
  const config = branchConfig(forge, pr, branch, prefix, {
    locate: (read) => {
      try {
        return strictConfigPathIn(read);
      } catch (error) {
        throw new Error(`${error.message}, on ${branch}`);
      }
    },
    parse: (text, file) => {
      const parsed = strictConfigFromText(text, `${file} on ${branch}`, unreadableFeedback);
      if (typeof text === 'string') visualBroken = (JSON.parse(text)?.review?.visual ?? null) !== null && parsed.review.visual === null;
      return parsed;
    },
  });
  return { branch, config, visualBroken };
}

const CLEAR_WORDS = {
  off: 'the team has not turned product feedback on',
  opted_out: 'this machine opted out',
  no_file_lists: 'no file list says what is user-facing',
  not_user_facing: 'no changed file is user-facing',
  nothing_open: 'nothing is open',
};
const LOCAL_OFF_WORDS = 'git\'s origin refs say product feedback is off; a fetch reads the team\'s current choice';

// `review.productFeedback.auto` as `ref` commits it, found as committedConfig finds the file at that commit: true, false, or
// undefined when it cannot be read: a folder override at the ref that cannot be read (committedConfigFile null), a config
// file missing at the ref, or text that is no JSON.
function committedAuto(project, ref) {
  let file;
  try {
    file = committedConfigFile(project, ref);
  } catch {
    return undefined;
  }
  if (file === null) return undefined;
  const shown = runGit(['show', `${ref}:./${file}`, '--'], project.root);
  if (shown.status !== 0) return undefined;
  try {
    return JSON.parse(shown.stdout)?.review?.productFeedback?.auto === true;
  } catch {
    return undefined;
  }
}

// What git alone says of whether `project` may run product feedback, before any gh call, as { state, team }. A session can
// rewrite every ref it reads, so this read only ever sends the decision to GitHub, and off needs every source off:
//   - `on`: the main checkout's local `auto` is true, a ref commits `auto: true`, or the state folder's `product-feedback/`
//     holds an entry or cannot be listed; one listed empty, as a project run's start makes before its sandbox denies it,
//     keeps no feedback;
//   - `maybe`: no source says on, and a ref's config cannot be read (committedAuto undefined): GitHub decides;
//   - `off`: the local `auto` is false, or every ref says off, and git names the default branch on origin;
//   - `unknown`: no source says on, and git names no default branch on origin, so only GitHub can say off.
// The default branch is origin/HEAD, origin/<git.defaultBranch> of the working copy, or origin/main. HEAD, the branch itself,
// can only raise: it never says off alone. `team` says an origin ref commits `auto: true`, for the reason `status` gives
// a machine that opted out. `list` is the test seam, readdirSync.
export function localFeedback(project, { list = readdirSync } = {}) {
  if (project.localFeedbackAuto === true) return { state: 'on', team: false };
  let config = DEFAULTS;
  try {
    config = loadConfig(project).config;
  } catch {}
  const origin = [...new Set(['refs/remotes/origin/HEAD', `refs/remotes/origin/${config.git.defaultBranch}`, `refs/remotes/origin/${DEFAULTS.git.defaultBranch}`])];
  const exists = (ref) => runGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], project.root).status === 0;
  const onOrigin = origin.filter(exists).map((ref) => committedAuto(project, ref));
  const onHead = exists('HEAD') ? committedAuto(project, 'HEAD') : false;
  const team = onOrigin.includes(true);
  if (project.localFeedbackAuto === false) return { state: onOrigin.length ? 'off' : 'unknown', team };
  let kept = false;
  try {
    const folder = path.join(stateDir(project, { config }), 'product-feedback');
    if (isDirectory(folder)) {
      // Only a listing that worked and found nothing says empty: one the folder refuses may hide a record still reachable.
      try {
        kept = list(folder).length > 0;
      } catch {
        kept = true;
      }
    }
  } catch {}
  if (team || onHead === true || kept) return { state: 'on', team };
  if (!onOrigin.length) return { state: 'unknown', team };
  if (onOrigin.includes(undefined) || onHead === undefined) return { state: 'maybe', team };
  return { state: 'off', team };
}

// The reads `status` and the ready hold take in a project run's issue session, as feedbackStatus seams: the session can
// write every ref of its clone, whose git folder it is granted, so git never says off there (`local` is never off), and
// the default branch's name comes from GitHub (`mainBranch` null). GitHub's config at the default branch and the base decides.
export const issueReads = () => ({ local: Object.freeze({ state: 'maybe', team: false }), mainBranch: () => null });

// Who settles what only the Human settles otherwise, from the configs `branches` GitHub gave at the default branch and
// the base: `product-manager` only when every one of them sets review.productFeedback.decidedBy so, else `human`.
const decidersOf = (branches) => (branches.every((config) => feedbackOf(config).decidedBy === PRODUCT_MANAGER) ? PRODUCT_MANAGER : 'human');

// decidersOf for pull request `pr`, { repo, host, base }, of the project at `prefix` in its repository, as GitHub's
// config at the default branch and at the base says now: what the run's gate reads before it keeps a hand-over's
// verdicts (project-feedback.mjs). Throws when either cannot be read.
export function teamDecider(forge, pr, prefix) {
  const main = defaultBranch(forge, pr);
  const branches = [...new Set([main, pr.base])].map((branch) => readBranch(forge, pr, branch, prefix).config);
  return decidersOf(branches);
}

// What `status` says of pull request `value`, as { exit, result }: exit 0 clear, 2 owed, and an error thrown. Everything it
// reads of the team, it reads from GitHub, once localFeedback has not said off. It prints nothing, so the ready hold
// (rules/github/ready-hold.mjs) runs it in its own process, at the project root it found, with the forge it bounds.
// The hold's seams: `view`, gh's answer to the pull request's view, so it is viewed once; `local`, localFeedback's answer
// it already read; and `mainBranch(pr)`, the default branch's name when git already names it, or null to ask GitHub.
// `at`, { state, prefix }, judges a pull request of another repository than `project`'s, a merge from another project
// (review/from-projects.mjs): its records in that repository's state folder `state`, its project at `prefix`, and the
// team's switch alone, never this machine's, which is `project`'s.
export function feedbackStatus(value, project, { forge, remotes = () => checkoutRemotes(project.root), view = null, local = localFeedback(project), mainBranch = () => null, at = null }) {
  if (local.state === 'off') {
    const target = parseTarget(value);
    if (target.refusal) throw new Error(target.refusal);
    const reason = project.localFeedbackAuto === false && local.team ? 'opted_out' : 'off';
    const repo = target.host ? `${target.owner}/${target.name}` : null;
    // Read from git alone, which may lag GitHub until a fetch: say what was read, not what the team chose. A local `auto` of
    // false says off whatever the refs say, so its words name the machine's opt-out.
    const why = reason === 'off' && project.localFeedbackAuto !== false ? LOCAL_OFF_WORDS : CLEAR_WORDS.opted_out;
    return { exit: 0, result: { state: 'clear', reason, why, pr: target.number, repo, head: null, decided_by: null, owed: [] } };
  }
  const pr = pullRequest(value, { forge, remotes }, VIEW_FIELDS, view);
  const prefix = at ? at.prefix : projectFolder(project.root);
  if (prefix === null) throw new Error('git could not give the project\'s folder in the repository');
  const main = mainBranch(pr) ?? defaultBranch(forge, pr);
  const onMain = readBranch(forge, pr, main, prefix);
  const onBase = pr.base === main ? onMain : readBranch(forge, pr, pr.base, prefix);
  const read = [onMain, onBase];
  const branches = read.map(({ config }) => config);
  // The product manager decides only where every branch read says so: a branch can never turn it on (decidersOf).
  const decidedBy = decidersOf(branches);
  const say = (exit, state, reason, why, owed = []) => ({ exit, result: { state, reason, why, pr: pr.number, repo: pr.repo, head: pr.head, decided_by: decidedBy, owed } });
  const clear = (reason) => say(0, 'clear', reason, CLEAR_WORDS[reason]);

  const team = branches.some((config) => feedbackOf(config).auto === true);
  const machine = at ? undefined : project.localFeedbackAuto;
  if (!(machine ?? team)) return clear(machine === false && team ? 'opted_out' : 'off');
  const unlisted = read.find(({ config, visualBroken }) => feedbackOf(config).files === null && visualBroken);
  if (unlisted) throw new Error(`review.visual on ${unlisted.branch} has errors, and its targets are that branch's file list`);
  const lists = unionOf(branches.map((config) => feedbackOf(config).files ?? targetFilesOf(config)));
  if (!lists.length) return clear('no_file_lists');
  // The merge gate's whole list splits a rename into both its paths; a list it cannot make whole stays as gh gave it,
  // which changedFilesMatch counts as a match.
  const whole = wholeFiles(forge, pr);
  if (!changedFilesMatch(typeof whole === 'string' ? pr : whole, lists, prefix)) return clear('not_user_facing');

  let state = at?.state;
  if (!at) {
    const working = loadConfig(project).config;
    const moved = stateDirProblem(working, onMain.config, "the default branch's", 'the record');
    if (moved) return say(2, 'owed', 'state_dir', moved);
    state = stateDir(project, { config: working });
  }
  const record = readRecord(recordPath(state, pr.repo, pr.number), pr);
  // An empty record counts only when a run stands behind it: a report, or a read that named itself.
  if (!record || (!record.items.length && !record.report && record.read_by !== PRODUCT_MANAGER)) return say(2, 'owed', 'not_run', notRun(pr.number));
  const handed = handedStands(record, pr);
  if (record.read_via === HANDED && !handed) return say(2, 'owed', 'stale_read', staleRead(record, pr));
  const triage = record.items.some((item) => item.source === PERSONA) ? readTriage(path.join(state, 'audits')) : null;
  const owed = record.items.map((item) => ({ item, entry: decisionOf(item, triage) })).map((each) => ({ ...each, state: itemState(each.item, each.entry, { decidedBy, handed }) })).filter((each) => !['answered', 'superseded'].includes(each.state))
    .map((each) => ({ id: each.item.id, title: each.item.title, kind: each.item.kind, source: each.item.source, state: each.state, ...answerFor(pr, each.item, each.state, each.entry, decidedBy) }));
  if (!owed.length) return clear('nothing_open');
  const reason = owed.some((each) => each.state === 'unanswered') ? 'unanswered' : 'not_rechecked';
  const count = `${owed.length} item${owed.length === 1 ? '' : 's'}`;
  return say(2, 'owed', reason, reason === 'unanswered' ? `${count} still owed an answer or a re-check` : `${count} waiting for a re-check of the fix`, owed);
}

// Why a handed-over read no longer counts (handedStands), with the way out: a new read, which a project run's issue session
// hands over, and any other session takes by the pr-product-feedback skill.
const staleRead = ({ handed }, { number, head, base }) => `the product-manager read is of ${handed.at(-1)?.receipt.head.slice(0, 7)} against ${handed.at(-1)?.receipt.base}, and #${number} is at ${head.slice(0, 7)} against ${base} now, so run diff and record again`;

// Why product feedback keeps a merge off, or null: the one check both merge points make, `aidrian pr auto-merge`
// (pr-auto-merge.mjs, reason `feedback`) for every merge it judges, and the merge guard (rules/github/merge-review.mjs)
// for a merge no Human attends. It is feedbackStatus with the reads of a project run's issue session (issueReads): GitHub's
// config at the default branch and the base, never a git ref a session could have rewritten. So a pull request born
// ready, or marked ready by a form the ready hold cannot read, stops at the merge. `pr` is { number, repo, host }, with
// `view`, gh's answer to the pull request's view when the caller has it, and `main`, the default branch's name the caller
// read from GitHub, or null to ask. Owed, or a read that fails, keeps it off: the Human runs the pr-product-feedback skill.
// The gate calls feedbackOwed itself, so a read that fails exits 3 there, which a project run retries.
export function feedbackHold(forge, project, pr) {
  try {
    return feedbackOwed(forge, project, pr);
  } catch (error) {
    return `the product feedback of #${pr.number} cannot be read (${String(error?.message ?? error).split('\n')[0].slice(0, 200)}): ${feedbackRemedy(pr.number)}`;
  }
}

const feedbackRemedy = (number) => `run the pr-product-feedback skill on #${number} in a session the Human attends, then try again`;

// feedbackHold's read, which throws when it cannot read instead of refusing, so `aidrian pr auto-merge` reports a read
// that failed as an error a project run retries (exit 3), apart from feedback that is owed.
// `at` is feedbackStatus's, for a merge from another project.
export function feedbackOwed(forge, project, { number, repo, host, view = null, main = null, at = null }) {
  const url = `https://${host}/${repo}/pull/${number}`;
  const reads = { ...issueReads(), ...(main ? { mainBranch: () => main } : {}) };
  const { exit, result } = feedbackStatus(url, project, { forge, view, remotes: () => [`${host}/${repo}`.toLowerCase()], ...reads, at });
  return exit === 0 ? null : `product feedback is owed on #${number} (${result.why}): ${feedbackRemedy(number)}`;
}

// `status`: prints what feedbackStatus says, and exits with it.
// In an issue session it takes the strict reads (issueReads).
function status({ argv: [value], values, project, forge, remotes, env }) {
  const { exit, result } = feedbackStatus(value, project, { forge, remotes, ...(inIssueSession(env) ? issueReads() : {}) });
  const route = humanAnswerRoute(env);
  if (values.json) console.log(JSON.stringify({ ...result, human_answer: route }));
  else {
    console.log(`product feedback ${result.state} for #${result.pr}: ${result.why}`);
    for (const each of result.owed) {
      console.log(`- ${JSON.stringify(each.title)}: ${each.command}`);
      const values = placeholderValues(each);
      if (values) console.log(`  ${values}`);
      const accepted = acceptedValues(each);
      if (accepted) console.log(`  ${accepted}`);
    }
    if (route === 'own-shell') console.log(OWN_SHELL_LINE);
  }
  return exit;
}

// The final decisions a product choice takes from the Human: FINAL, without `covered`, which no finding takes (openProblem).
export const CHOICE_DECISIONS = FINAL.filter((decision) => decision !== 'covered');

// What a decision needs beside it here, or null: DECISION_NEEDS, and a reason for every `defer`, which this command's
// table takes on every kind (tableProblem), the audits store having no such rule of its own.
const needsFor = (decision) => DECISION_NEEDS[decision] ?? (decision === 'defer' ? DECISION_NEEDS.drop : null);

// Each decision of CHOICE_DECISIONS with what it needs beside it (needsFor), or null.
export const choiceDecisions = () => CHOICE_DECISIONS.map((decision) => ({ decision, needs: needsFor(decision) }));

// Each decision, with what it needs in parentheses.
export const decisionsText = (decisions) => decisions.map(({ decision, needs }) => (needs ? `${decision} (${needs})` : decision)).join(', ');

// Where a decision this pull request owes the Human can be recorded from, which `status` and `items` both report as
// `human_answer`, so a session reads it instead of guessing whether its host verifies an answer: `session`, where the
// answer rule can read a verified question answer from the transcript and `--by human` may run in this session, and
// `own-shell`, where this setup's host writes no such answer (feedbackOwnShell) and the CLI refuses `--by human` from
// every session, answered question or not. It says nothing about whether a hook is installed to hold a session that
// ignores it: docs/hooks.md § Where the ready hold is verified says where one runs.
export const humanAnswerRoute = (env = process.env) => (feedbackOwnShell(env) ? 'own-shell' : 'session');

// One word of a command the Human is handed, quoted only where a shell would read it as more than the word itself, so
// the line reads as the command they type (shell-lex PLAIN_WORD is the same set).
const asWord = (value) => (/^[A-Za-z0-9_@%+=:,./-]+$/u.test(value) ? value : shellQuote(value));

// The one line `status` and `items` print for a person where `human_answer` is `own-shell`.
const OWN_SHELL_LINE = 'human_answer own-shell: no session records a decision --by human here; the Human runs each command in their own shell.';

// What an owed item's command placeholder takes, as `status` prints it under the command and the ready hold's deny
// beside it: `<decision>: ...` for a choice, `<outcome>: confirmed, reopened` for a fix to re-check, else null.
export const placeholderValues = ({ decisions, outcomes }) => {
  if (decisions) return `<decision>: ${decisionsText(decisions)}`;
  return outcomes ? `<outcome>: ${outcomes.join(', ')}` : null;
};

// The words `status` and the ready hold's deny put beside an item's `accepted` command, or null where it has none: the
// one way on for a fix that keeps showing and is not going to be built. Never a re-check: `reopened` stays the record.
// The words say whose ruling it records, so a blocked session reads it as a decision to relay, never one to take.
export const acceptedValues = ({ accepted }) => (accepted
  ? `or, when it still shows and the Human or a dispatched product manager rules it deliberately not fixed here, never the session on its own: ${accepted}`
  : null);

// What answers an owed item, for what it counts to be given: { command, decisions, outcomes, accepted }. A held item takes the
// Human's decision first, whoever decides the rest. A choice is the Human's, `--by human`, unless `decidedBy`, the
// team's review.productFeedback.decidedBy, lets the product manager decide: then it is the product manager's verdict,
// `--by product-manager`. A command never joins the values it takes with `|`, which a shell would run as a pipeline: a
// choice's holds the placeholder `<decision>`, and `decisions` lists them (choiceDecisions); a fix to re-check holds
// `<outcome>`, and `outcomes` lists RECHECKS. Each is null on any other item.
// `accepted` is the second command a fix waiting for its re-check takes, and null on every other item: the answer that
// accepts the finding unfixed, `defer` with its reason. A re-check records what was observed, so a finding that still
// shows is `reopened` and stays `reopened`; without this command the two outcomes would only ever lead back to each
// other, and a draft whose finding is real and deliberately not built could leave draft by no truthful word at all.
// It names the pull request by its URL, as askFor's commands do, so it records on this pull request whatever remote is
// the default, and its `<why>` is a placeholder decisionProblem refuses until it is filled in.
// It is the item's own decision again, so it goes to whoever decides it (`decidedBy`), not to the session, and to the
// Human whenever the fix-now it replaces is the Human's own, which only the Human changes (replacedProblem).
function answerFor(pr, item, state, entry, decidedBy = 'human') {
  const { number } = pr;
  const { id, kind } = item;
  const base = 'aidrian pr product-feedback';
  const only = (command) => ({ command, decisions: null, outcomes: null, accepted: null });
  const decider = decidedBy === PRODUCT_MANAGER && !humanAnswer(item, entry) ? PRODUCT_MANAGER : 'human';
  if (state === 'not_rechecked') {
    const accepted = `${base} answer ${shellQuote(`https://${pr.host}/${pr.repo}/pull/${number}`)} ${id} defer --by ${decider} --reason '<why>'`;
    return { ...only(`${base} recheck ${number} ${id} <outcome>`), outcomes: [...RECHECKS], accepted };
  }
  if (heldFor(item, entry)) return only(`${base} answer ${number} ${id} decided --by human --reason '<the decision>'`);
  const by = decidedBy === PRODUCT_MANAGER ? PRODUCT_MANAGER : 'human';
  if (kind === 'choice') return { ...only(`${base} answer ${number} ${id} <decision> --by ${by}`), decisions: choiceDecisions() };
  if (kind === 'minor') return only(`${base} answer ${number} ${id} defer --reason '<why>'`);
  return only(`${base} answer ${number} ${id} fix-now`);
}

// What to ask the Human about an item that waits for a decision: { question, options }, each option { label, decision,
// needs, command }. The answer rule takes an answer to that question whose label is one of these, alone or with
// " (Recommended)" after it. `decided` is offered only where it releases a held verdict (notFinalProblem). A command
// names the pull request by its URL and holds no word the shell or the rule cannot read; the value a decision needs is a
// quoted placeholder, in the first of the ways `needs` names. A `defer` needs a reason on every kind too (tableProblem).
function askFor(pr, item, entry) {
  const url = shellQuote(`https://${pr.host}/${pr.repo}/pull/${pr.number}`);
  const open = openDecisions(item, entry).filter((decision) => decision !== 'covered' && (decision !== 'decided' || heldFor(item, entry)));
  return {
    question: askQuestion({ pr: pr.number, id: item.id, title: item.title }),
    options: open.map((decision) => {
      const needs = needsFor(decision);
      const value = needs ? ` ${needs.split(' or ')[0].replace(/ (<[^>]+>)$/u, " '$1'")}` : '';
      return { label: labelOf(decision), decision, needs, command: `aidrian pr product-feedback answer ${url} ${item.id} ${decision} --by human${value}` };
    }),
  };
}

// A sidecar this pull request's record may name: valid, of this pull request, and of the head gh reports now.
function loadSidecar(audits, given, pr) {
  const report = reportName(path.basename(given));
  const file = path.join(audits, sidecarName(report));
  if (!isFile(file)) throw new Error(`no sidecar for that report in the audits folder: ${file}`);
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: invalid JSON (${error.message})`);
  }
  const [problem] = sidecarProblems(value, { report });
  if (problem) throw new Error(`the sidecar of that report: ${problem}`);
  const expected = `${pr.repo}#${pr.number}`;
  if (typeof value.pr !== 'string') throw new Error(`that report names no pull request, and this record is of ${expected}`);
  if (value.pr.toLowerCase() !== expected.toLowerCase()) throw new Error(`that report is of ${value.pr}, and this record is of ${expected}`);
  if (value.head !== pr.head) throw new Error(`the head moved: that report walked ${value.head.slice(0, 7)}, and gh reports ${pr.head.slice(0, 7)} now, so walk the new head`);
  return { report, value };
}

// What the session gives `record`: { persona: [{ key, from }], manager: [{ title, kind }] }.
function readInputs(file) {
  if (!file) return { persona: [], manager: [] };
  let value;
  try {
    value = JSON.parse(readFileSync(path.resolve(file), 'utf8'));
  } catch (error) {
    throw new Error(`--items: ${error.message}`);
  }
  const list = Array.isArray(value) ? value : value?.items;
  if (!Array.isArray(list)) throw new Error('--items: must be a JSON list of items');
  const inputs = { persona: [], manager: [] };
  for (const each of list) {
    if (isObject(each) && typeof each.audit_key === 'string') {
      if (each.kind !== undefined) throw new Error('--items: a persona item\'s kind comes from its sidecar, so it names only its audit_key, and carried_from when it carries an earlier item');
      inputs.persona.push({ key: each.audit_key, from: each.carried_from });
    } else if (isObject(each) && each.source === PRODUCT_MANAGER && typeof each.title === 'string' && each.title.trim() && KINDS.includes(each.kind)) {
      // A product-manager item is known by its title, so a title given twice is one item at its highest kind, as a
      // hand-over keeps it (checkHandOver). Two items under one title would let a later read that returns it match the
      // first and supersede the second, an item that read did address.
      const title = cleanTitle(each.title);
      const earlier = inputs.manager.find((item) => item.title === title);
      if (earlier) earlier.kind = higherKind(earlier.kind, each.kind);
      else inputs.manager.push({ title, kind: each.kind });
    } else throw new Error(`--items: an item is { audit_key } or { source: "${PRODUCT_MANAGER}", title, kind }, with kind one of ${KINDS.join(', ')}`);
  }
  return inputs;
}

const higherKind = (a, b) => (KINDS.indexOf(a) <= KINDS.indexOf(b) ? a : b);

// Merges a run into the earlier items. Mutates its own copies, and returns the items and each decision to copy under a
// new key. Every earlier item stays, a product-manager item left out of this run included; none drops or lowers its kind.
// A `by: human` entry already under a key this run takes, which it did not copy there, is kept in the item, which stays owed.
// An item that takes a key notes when (`adopted_at`, `at`): a verdict's settle written before then still holds (heldFor),
// whoever's decision stands under the key now. A carry that copies the item's own decision keeps the item's time, since
// the copy is its decision; one that finds a decision under the new key takes the time of the carry.
// An item a carry may take is one still open as `status` reads it: a product manager's decision counts by the team's
// review.productFeedback.decidedBy, which `decider()` reads, only for an item one settled.
// With `supersede`, this run's product-manager read replaces the earlier one: see the loop at the end of this function.
function mergeItems(earlier, inputs, sidecar, pr, triage, at, { decider = () => 'human', supersede = false } = {}) {
  const items = structuredClone(earlier);
  const added = [];
  const copies = [];
  let last = Math.max(0, ...items.map((item) => Number(ITEM_ID.exec(item.id)?.[1] ?? 0)));
  const nextId = () => `PF${(last += 1)}`;
  const entryAt = (key) => {
    const [, report, id] = AUDIT_KEY.exec(key);
    return triage?.reports?.[report]?.[id] ?? null;
  };
  const unasked = (key) => {
    const entry = entryAt(key);
    return entry?.decision && entry.by === 'human' ? decisionFields(entry) : null;
  };
  if (sidecar) {
    const { report, value } = sidecar;
    const findings = new Map(value.findings.map((finding) => [`${report}#${finding.id}`, finding]));
    const given = inputs.persona.map(({ key }) => key);
    const unknown = given.filter((key) => !findings.has(key));
    if (unknown.length) throw new Error(`${unknown.join(', ')}: no finding of that report's sidecar has this key`);
    if (new Set(given).size !== given.length) throw new Error('--items lists one finding twice');
    const missing = [...findings].filter(([key]) => !given.includes(key)).map(([, finding]) => JSON.stringify(cleanTitle(finding.title)));
    if (missing.length) throw new Error(`the sidecar's findings left out: ${missing.join(', ')}`);
    const carried = new Set(value.carried_forward.map((key) => (key.includes('#') ? key : `${value.supersedes}#${key}`)));
    const open = (item) => {
      const entry = decisionOf(item, triage);
      return itemState(item, entry, { decidedBy: entry?.by === PRODUCT_MANAGER ? decider() : 'human' }) !== 'answered';
    };
    const candidates = items.filter((item) => item.source === PERSONA && carried.has(item.audit_key) && open(item));
    const taken = new Set();
    for (const { key, from } of inputs.persona) {
      const finding = findings.get(key);
      const title = cleanTitle(finding.title);
      const kept = items.find((item) => item.source === PERSONA && item.audit_key === key);
      if (kept) {
        Object.assign(kept, { title, owner: finding.owner, kind: higherKind(kept.kind, deriveKind(finding)) });
        continue;
      }
      if (from !== undefined && !candidates.some((item) => item.audit_key === from)) throw new Error(`carried_from ${from}: no open item of this record that the sidecar's carried_forward lists has this key`);
      const match = candidates.find((item) => !taken.has(item) && (from === undefined ? item.title === title : item.audit_key === from));
      if (!match) {
        const found = unasked(key);
        added.push({ id: null, source: PERSONA, audit_key: key, title, kind: deriveKind(finding), owner: finding.owner, head: pr.head, rechecked: null, adopted_at: at, ...(found ? { unasked_decision: found } : {}) });
        continue;
      }
      taken.add(match);
      const entry = decisionOf(match, triage);
      // A decision the new key holds already is never overwritten. A copy keeps `unasked_decision`: it copies the same word.
      const copied = Boolean(entry) && !entryAt(key)?.decision;
      if (copied) copies.push({ key, entry });
      const found = unasked(key);
      Object.assign(match, { audit_key: key, title, owner: finding.owner, head: pr.head, kind: higherKind(match.kind, deriveKind(finding)), rechecked: null }, copied ? {} : { adopted_at: at }, found ? { unasked_decision: found } : {});
    }
    const lost = candidates.filter((item) => !taken.has(item));
    if (lost.length) throw new Error(`the sidecar carries forward ${lost.map((item) => JSON.stringify(item.title)).join(', ')}, and no finding names it: add carried_from with its key to the finding that covers it`);
  } else if (inputs.persona.length) throw new Error('--items names an audit_key, and no --report names its sidecar');
  const foundAgain = new Set();
  for (const { title, kind } of inputs.manager) {
    const kept = items.find((item) => item.source === PRODUCT_MANAGER && item.title === title);
    // A new read that finds the gap again needs a new confirmation, as a persona carry does, and loses any supersede: a
    // read that had not found it was marked over by this one, which did.
    if (kept) {
      Object.assign(kept, { kind: higherKind(kept.kind, kind), head: pr.head, rechecked: null });
      delete kept.superseded;
      foundAgain.add(kept);
    } else added.push({ id: null, source: PRODUCT_MANAGER, title, kind, owner: PRODUCT_MANAGER, head: pr.head, rechecked: null, answer: null });
  }
  // `--supersede`: this run's product-manager read replaces the earlier one, so a product-manager item is marked with
  // this read (`superseded`, { at, head }) when the earlier read found it, no input matched that item, and nobody has
  // decided it, and `status` then owes it no answer (itemState). It is marked and kept, never dropped, and `items --json`
  // gives the mark beside the item's `superseded` state: that an item was retired, and under which head the run
  // recorded it, the value given as `--read-head`, held to the head the forge reports, which readStands checks twice
  // before the lock. It does not show which patch the product manager read, which nothing records, since another
  // `diff` call can replace the file that read was of while that value still matches. Nor does it show that the
  // retirement was right, since the mark carries no base and no patch identity. What the record keeps
  // is the mark that stands and not a history: a read that finds the item again deletes it (`delete kept.superseded`
  // above), so a second retirement leaves only its own mark and the first one is gone from the record.
  // An item holding any final decision is left exactly as it stands, whoever gave it and whether or not it counts: a
  // supersede writes no decision and removes none, so it is no way around the refusal recordDecision makes over the
  // Human's answer. A persona item is never marked: its read is one walk's personas, and an item another walk never
  // reached is no evidence; the sidecar's `carried_forward` is where a persona run accounts for an earlier finding.
  // The mark names the read that first retired the item, and a later read that does not find it either leaves it as it
  // is: the record says which read replaced the one that found the item, which a mark overwritten every run would not.
  // Only while the item stays retired, though: a read that finds it again deletes the mark, so a later retirement
  // starts a new one and the earlier read is not kept beside it.
  // The items this run marks are collected here, where they are marked. Reading them back by their mark's time would
  // name an earlier read's item whenever the two share a millisecond, since `at` is a wall clock and nothing else in
  // the mark says which run wrote it.
  const superseded = [];
  if (supersede) {
    for (const item of items) {
      if (item.source !== PRODUCT_MANAGER || foundAgain.has(item) || FINAL.includes(item.answer?.decision) || isObject(item.superseded)) continue;
      item.superseded = { at, head: pr.head };
      superseded.push(item);
    }
  }
  for (const item of added) item.id = nextId();
  return { items: [...items, ...added], copies, superseded: superseded.map((item) => item.id) };
}

const once = (read) => {
  let value;
  return () => (value ??= read());
};
// The project's folder in its repository, from the top. Throws when git cannot give it.
function ownFolder(project) {
  const prefix = projectFolder(project.root);
  if (prefix === null) throw new Error('git could not give the project\'s folder in the repository');
  return prefix;
}

// `record`: writes the record of this run, under its lock. A run names itself: a report, items, or a read that found
// nothing. A decision is copied before the record is written, so a failure between them leaves a record that a second
// run copies again. A carry onto a persona item a product manager settled reads the team's decidedBy from GitHub
// (teamDecider), so the item is open for it only where `status` would owe it. The read recorded is this session's own, so
// `read_via` goes; `handed` stays, for a hand-over that comes again and the verdicts the last one gave.
// `--supersede` needs this run's own product-manager read, since that is what it says replaced the earlier one: it marks
// the product-manager items of the earlier read alone (mergeItems), and a persona run has the sidecar's `carried_forward`.
// That read is named by items with that source, or by `--read-by product-manager` where it found nothing, which a run
// carrying a persona report gives on its own and `--none-found` gives for a run that found nothing at all.
// Since a supersede retires items, it also names what its read was of, `--read-head` and `--read-base`, both held to
// what gh reports now: a read taken before a push, or before a retarget, would otherwise retire the items of a read of
// the diff that push or retarget made, and the record's lock orders the writes but can tell nothing about the input.
// Both together, because a read is of a diff and a diff is a base against a head: a retarget leaves the head alone, so
// the head by itself passes for a read of a comparison that is gone. It is `handedStands`' rule, which counts a handed
// read only while it is of that head against that base branch, applied to a read this session took itself.
function record({ argv: [value], values, project, forge, remotes, now }) {
  if (values.diff !== undefined) throw new Error('--diff goes with a project run\'s issue session, whose read the run\'s gate records');
  const inputs = readInputs(values.items);
  const noneFound = values['none-found'] === true;
  const supersede = values.supersede === true;
  const readBy = values['read-by'];
  const emptyRead = readBy === PRODUCT_MANAGER;
  const ran = Boolean(values.report) || inputs.persona.length > 0 || inputs.manager.length > 0;
  if (noneFound && !emptyRead) throw new Error(`--none-found names the read: --read-by ${PRODUCT_MANAGER}`);
  if (noneFound && ran) throw new Error('--none-found says a read found nothing, so it takes no --report and no items');
  if (readBy !== undefined && !noneFound && !supersede) throw new Error(`--read-by goes with --none-found, or with --supersede, where it says this run's product-manager read found nothing beside the report it carries`);
  if (readBy !== undefined && !emptyRead) throw new Error(`--read-by names the read that found nothing: --read-by ${PRODUCT_MANAGER}`);
  if (supersede && !emptyRead && !inputs.manager.length) {
    throw new Error(`--supersede says this run's product-manager read replaces the earlier one, so it needs that read: items with source ${PRODUCT_MANAGER}, or --read-by ${PRODUCT_MANAGER} where it found nothing, which goes beside a --report too. It marks no persona item: a later report carries an earlier finding forward through its sidecar`);
  }
  for (const flag of ['read-head', 'read-base']) {
    if (supersede === (values[flag] === undefined)) {
      throw new Error('--supersede retires the items of the read it replaces, so it names what that read was of, --read-head <sha> and --read-base <branch>, and each goes with it alone');
    }
  }
  const pr = pullRequest(value, { forge, remotes }, `${VIEW_FIELDS},isCrossRepository`);
  const readStands = ({ head, base }) => values['read-head'] === head && values['read-base'] === base;
  const readMoved = ({ head, base }) => new Error(`the pull request moved: the product-manager read is of ${String(values['read-head']).slice(0, 7)} against ${values['read-base']}, and #${pr.number} is at ${head.slice(0, 7)} against ${base} now, so read the new diff before superseding what the earlier read found`);
  if (supersede && !readStands(pr)) throw readMoved(pr);
  if (!noneFound && !ran) throw new Error(notRun(pr.number));
  const limited = readLimited(forge, pr);
  const state = writingState(project);
  const audits = path.join(state, 'audits');
  const sidecar = values.report ? loadSidecar(audits, values.report, pr) : null;
  const file = recordPath(state, pr.repo, pr.number);
  mkdirSync(path.dirname(file), { recursive: true });
  // The head the read was of, held once more right before the lock, and the record as it stood at that read. Between
  // the check above and the lock come the read of who opened the pull request, the sidecar, and the wait for the lock
  // itself, and a session that recorded a read of a newer head in that window would have its items retired by this
  // older read: the lock orders the writes and says nothing about the input. So this read must still hold at the
  // write, as the merge's read of the audits must below, and a write that changed the record since refuses rather than
  // any one shape of write. It is taken outside the lock on purpose: a forge read inside it would hold the record for
  // as long as gh takes, past the wait another writer gives the same lock.
  // What it reads is the record's bytes, which is narrower than whether anything wrote: a `post` that edits its own
  // comment and is given the same id writes the same bytes back, and reads here as no write at all.
  // The accepted residual is a push, or a retarget, that lands between this read and the write. The window opens here
  // and closes at the write, so it is wider than the wait for the lock: past the lock come mergeItems, the forge call
  // teamDecider makes for a carry, and the wait for the triage lock, and none of them reads the head or base again.
  // A lock another command holds lengthens it, and any refusing command holds one: `updateRecord` throws under the
  // lock before it writes, `answer` refuses there over the Human's own answer, and on this path two concurrent
  // supersedes produce it themselves, since the byte comparison below throws under the lock too. So the two are not
  // independent rarities that must coincide — a holder lengthens the window, and the five seconds jsonl.mjs gives a
  // waiter bounds that part alone. The retarget half is mitigated by nothing: the comparable
  // interval auto-merge accepts is accepted because the merge names the head the gate judged
  // (`--match-head-commit`, docs/config.md § When it is on), and no route binds a retarget that way, while this
  // interval runs on through the merge and the nested triage lock below. Closing it belongs with the diff artifact
  // and a reader that validates it (docs/config.md#product-feedback), not with a third value compared before the write.
  const stale = supersede ? recordText(file) : null;
  if (supersede) {
    const again = pullRequest(value, { forge, remotes });
    if (!readStands(again)) throw readMoved(again);
  }
  // The ids mergeItems marked, taken from the merge rather than read back off the record.
  let marked = [];
  const written = withLocks([file], () => {
    if (supersede && recordText(file) !== stale) {
      // Never "record the read again": that read never saw whatever the other write added, so re-sending it would
      // supersede an item it was never of. The way on is a read of the record as it stands now.
      throw new Error(`the record of #${pr.number} was written while this run read the head, so nothing was recorded: run items to read what it holds now, and take the product-manager read again over those items before superseding any of them`);
    }
    const earlier = readRecord(file, pr);
    const needsTriage = sidecar || earlier?.items.some((item) => item.source === PERSONA);
    const triage = needsTriage ? readTriage(audits) : null;
    const at = now().toISOString();
    const { items, copies, superseded } = mergeItems(earlier?.items ?? [], inputs, sidecar, pr, triage, at, { decider: once(() => teamDecider(forge, pr, ownFolder(project))), supersede });
    marked = superseded;
    const next = {
      version: RECORD_VERSION, pr: pr.number, repo: pr.repo, head: pr.head, limited, report: sidecar?.report ?? earlier?.report ?? null, read_by: emptyRead ? PRODUCT_MANAGER : earlier?.read_by ?? null, comment_id: earlier?.comment_id ?? null, recorded_at: at, items, handed: earlier?.handed ?? [],
    };
    const write = () => {
      for (const { key, entry } of copies) {
        const [, report, id] = AUDIT_KEY.exec(key);
        recordDecision(audits, [{ report, id }], entry);
      }
      writeRecord(file, next);
      return next;
    };
    if (!needsTriage) return write();
    // The merge read the decisions above outside the triage lock, since a carry may ask the forge who decides
    // (teamDecider) and a lock held through that read would fail a write from the Audit inbox at its five-second wait.
    // Under the lock that read must still hold, whole: a decision recorded in between would otherwise be left under a
    // key this record no longer points at, or replaced by the copy of an older one, and an item adopted as answered
    // would carry a decision the record never copied. Nothing is written, and the run is the Human's to make again.
    return withLocks([path.join(audits, TRIAGE_FILE)], () => {
      if (JSON.stringify(readTriage(audits)) !== JSON.stringify(triage)) {
        throw new Error('a decision was recorded in the audits while this run read them, so nothing was recorded: run record again');
      }
      return write();
    });
  });
  // The line names the items this run marked, not a count of them: `items` lists every item that stands marked,
  // earlier reads' included, and carries no field saying which run wrote a mark, so these ids are the only place a
  // reader learns that. They come from the merge, which knows them, and not from the record's times: a mark an earlier
  // read wrote in the same millisecond would otherwise be named as this run's.
  const replaced = marked.length ? `, superseding ${marked.length} the earlier read found (${marked.join(' ')})` : '';
  console.log(`recorded ${written.items.length} item${written.items.length === 1 ? '' : 's'} for #${pr.number} at ${pr.head.slice(0, 7)}${replaced}: ${file}`);
  return 0;
}

// Writes the record of a project run's issue session's product-manager read, as the run's gate takes it in outside the
// session's sandbox (project-feedback.mjs ingestFeedback): `pr` is { repo, number, head, base } and `limited` as the gate read
// them from the forge, and `handOver` the checked hand-over (feedback-handover.mjs checkHandOver). It merges as `record`
// does (mergeItems): every earlier item stays, a product-manager item the read left out included, and none lowers its kind.
// With `decidedBy` `product-manager`, the team's opt-in as the gate read it from GitHub, each item's verdict becomes its
// answer, `by: product-manager` and `via: hand-over`, unless the Human answered it already, and each re-check of a
// fix-now, at a head other than the one the item was found at, becomes its re-check; else neither is kept. A re-check an
// earlier hand-over gave always goes. The same write lists the hand-over's `id` (handOverId) with its line and receipt
// (`handed`): one listed already changes nothing, and past HANDED_MOST none is taken. `root` is the state root a moved
// state folder is noted under. Returns the hand-over as listed, { line, receipt }; throws as `record` does.
export function recordHandedRead({ state, root, pr, limited, handOver, id, decidedBy, at }) {
  noteFeedbackFolder(state, root);
  const file = recordPath(state, pr.repo, pr.number);
  mkdirSync(path.dirname(file), { recursive: true });
  return withLocks([file], () => {
    const earlier = readRecord(file, pr);
    const applied = appliedHandOver(earlier, id);
    if (applied) return applied;
    if (earlier?.handed.length >= HANDED_MOST) throw new Error(`it holds ${HANDED_MOST} hand-overs, the most it takes, so a person records the feedback of #${pr.number}, in a session they attend`);
    const inputs = { persona: [], manager: handOver.items.map(({ title, kind }) => ({ title, kind })) };
    const items = mergeItems(earlier?.items ?? [], inputs, null, pr, null, at).items;
    for (const item of items) if (item.rechecked?.via === HANDED) item.rechecked = null;
    if (decidedBy === PRODUCT_MANAGER) applyVerdicts(items, handOver, pr, at);
    const handed = {
      line: `feedback ${handOver.key} #${pr.number} recorded ${items.length} item${items.length === 1 ? '' : 's'} at ${pr.head.slice(0, 7)}, decided by ${decidedBy}`,
      receipt: { taken: true, pr: pr.number, head: pr.head, base: pr.base, items: items.length, decided_by: decidedBy, hand_over: id },
    };
    const next = {
      version: RECORD_VERSION, pr: pr.number, repo: pr.repo, head: pr.head, limited, report: earlier?.report ?? null, read_by: PRODUCT_MANAGER, read_via: HANDED, comment_id: earlier?.comment_id ?? null, recorded_at: at, items, handed: [...(earlier?.handed ?? []), handed],
    };
    writeRecord(file, next);
    return handed;
  });
}

// The product manager's verdicts and re-checks of a hand-over, on the merged `items`, in place (recordHandedRead). A
// verdict the item's table refuses (tableProblem), or one on an item the Human answered (humanAnswer, the same read
// `answer` takes), is left out; a gap found again takes nothing from the verdict an earlier hand-over gave it. Left out
// too is a re-check of an item with no fix-now, or a confirmation at the head the item was found at.
function applyVerdicts(items, handOver, pr, at) {
  for (const { title, verdict } of handOver.items) {
    const item = items.find((each) => each.source === PRODUCT_MANAGER && each.title === title);
    if (!item || humanAnswer(item, item.answer)) continue;
    const entry = { ...verdict, by: PRODUCT_MANAGER, via: HANDED, date: at.slice(0, 10), at };
    if (verdict && !tableProblem(item, entry)) item.answer = entry;
    else if (item.answer?.via === HANDED) item.answer = null;
  }
  for (const { id, outcome } of handOver.rechecks) {
    const item = items.find((each) => each.id === id && each.source === PRODUCT_MANAGER);
    if (item?.answer?.decision !== 'fix-now' || (outcome === 'confirmed' && item.head === pr.head)) continue;
    item.rechecked = { status: outcome, head: pr.head, date: at.slice(0, 10), by: PRODUCT_MANAGER, via: HANDED };
  }
}

// How long `record` in an issue session waits for the run's gate to take its hand-over in, and how often it looks. The
// driver's `wait` reads every running issue's drop at least every 30 seconds.
export const HANDOVER_WAIT = 120_000;
const HANDOVER_STEP = 5000;
const WALK_IS_HUMAN = 'an issue session hands over the product-manager read alone: the persona walk is the Human\'s, in a session they attend';

// The attempt whose clone `project` is, for an issue session's diff and hand-over: its drop folder is the one place the
// session writes them. Throws when the project's root is no attempt's clone.
function sessionAttempt(project) {
  const at = attemptOf(project.root);
  if (!at || systemReal(project.root) !== at.work) throw new Error('this folder is no attempt clone of a project run, so there is no drop folder to hand the read over in');
  return at;
}

// What an issue session's --items file hands over: a JSON list of product-manager items, each
// { source: "product-manager", title, kind, verdict? }, or { items, rechecks }. A persona item is the Human's walk.
function handedItems(file) {
  if (!file) return { items: [], rechecks: [] };
  let value;
  try {
    value = JSON.parse(readFileSync(path.resolve(file), 'utf8'));
  } catch (error) {
    throw new Error(`--items: ${error.message}`);
  }
  const items = Array.isArray(value) ? value : value?.items ?? [];
  if (!Array.isArray(items)) throw new Error('--items: must be a JSON list of items, or { items, rechecks }');
  if (items.some((each) => isObject(each) && each.audit_key !== undefined)) throw new Error(WALK_IS_HUMAN);
  return { items, rechecks: Array.isArray(value) ? [] : value?.rechecks ?? [] };
}

// What the read of the pull request `target` (parseTarget) is of, { repository, head, base }: the first line of `file`, the
// diff `diff` wrote in the drop folder `drop`, given as the path it printed and opened by no other spelling. Throws for any
// other file, one edited since, a link, or a diff of another number: that catches a mixed-up file, not a session that
// forges one and its name. A URL must name the diff's repository, and the gate holds all three to the run's and the forge's.
function diffRead(drop, file, { host, owner, name, number }) {
  const again = `run aidrian pr product-feedback diff ${number}, read the file it names, and give that to --diff`;
  if (!file) throw new Error(`--diff names the diff that was read: ${again}`);
  let of = null;
  try {
    if (file === path.join(drop, path.basename(file)) && lstatSync(file).isFile()) {
      const whole = readFileSync(file);
      const header = JSON.parse(whole.subarray(0, whole.indexOf('\n')).toString());
      if (path.basename(file) === patchName(header.head, whole)) of = header;
    }
  } catch {}
  if (of?.pr !== number) throw new Error(`--diff ${file} is no diff of #${number} as diff wrote it in this attempt's drop folder: ${again}`);
  const named = `${host}/${owner}/${name}`.toLowerCase();
  if (host && of.repository !== named) throw new Error(`${named} is not the repository that diff is of, so name the run's own pull request by its number`);
  return { repository: of.repository, head: of.head, base: of.base };
}

// `record` in a project run's issue session: hands the product-manager read over to the run's gate, as data in the
// attempt's drop folder, with what it is of (diffRead), and waits for the gate's receipt of it. It hands over just what
// the gate keeps (checkHandOver), and nothing when that is over what the gate reads (writeDrop). It writes
// no record, makes no forge call, and takes no persona walk. `pause` and `clock` are the wait's seams.
function handOver({ argv: [value], values, project, now, pause, clock }) {
  if (values.report) throw new Error(WALK_IS_HUMAN);
  // Neither flag of a supersede is ignored here: the hand-over carries no supersede, so a run that gave one would
  // otherwise read its receipt as having retired what it named.
  for (const flag of ['supersede', 'read-head', 'read-base']) {
    if (values[flag] !== undefined) throw new Error(`--${flag} goes with a record a session writes itself: an issue session hands the read over, and the run's gate merges it into the record`);
  }
  const read = handedItems(values.items);
  const noneFound = values['none-found'] === true;
  if (noneFound && values['read-by'] !== PRODUCT_MANAGER) throw new Error(`--none-found names the read: --read-by ${PRODUCT_MANAGER}`);
  if (!noneFound && values['read-by'] !== undefined) throw new Error('--read-by goes with --none-found');
  const target = parseTarget(value);
  if (target.refusal) throw new Error(target.refusal);
  const at = sessionAttempt(project);
  const { handOver: given, problem } = checkHandOver({
    run: at.run, key: at.key, attempt: at.attempt, pr: target.number, ...diffRead(at.drop, values.diff, target), at: now().toISOString(), items: read.items, rechecks: read.rechecks, none_found: noneFound,
  });
  if (problem) throw new Error(problem);
  const written = writeDrop(at.drop, given, FEEDBACK_DROP);
  if (written) throw new Error(written);
  const until = clock() + HANDOVER_WAIT;
  const receiptNow = () => receiptOf(readDrop(at.drop, FEEDBACK_RECEIPT).value, handOverId(given));
  const waiting = () => existsSync(path.join(at.drop, FEEDBACK_DROP));
  while (!receiptNow() && waiting() && clock() < until) pause(HANDOVER_STEP);
  const left = waiting();
  const receipt = receiptNow();
  if (!receipt && left) throw new Error(`handed over, and the run's gate has not taken it in within ${HANDOVER_WAIT / 1000} seconds: run status before the ready step`);
  if (!receipt) throw new Error('the hand-over is gone, and the run\'s gate left no receipt of it: run status before the ready step');
  if (!receipt.taken) throw new Error(`the run's gate refused the read: ${cleanTitle(receipt.why)}`);
  console.log(`the run's gate recorded the product-manager read of #${target.number}: run status to read what is owed`);
  return 0;
}

function findItem(found, id, pr) {
  if (!found) throw new Error(notRun(pr.number));
  const item = found.items.find((each) => each.id === id);
  if (!item) throw new Error(`no item ${id} in the record of #${pr.number}`);
  return item;
}

// Why `decision` is not open for this item, or null: openDecisions, with `covered` apart, which no finding takes. A
// verdict an unasked word settled still holds there.
function openProblem(item, decision, entry) {
  if (openDecisions(item, entry).includes(decision)) return null;
  if (decision === 'covered') return `covered is for a Not reached line that restates findings not re-checked, and ${JSON.stringify(item.title)} is a finding`;
  return `${decision} is not open for ${JSON.stringify(item.title)} yet: the Human decides first, with decided --by human`;
}

// Why `decided` would answer nothing here, or null: it is not final (itemState), so it serves only to release a verdict
// heldFor finds holding the item. Given anywhere else, exit 0 would read as an answer while `status` still owes the item.
// `answer` asks it first, so no other refusal points to a decided that would then be refused.
function notFinalProblem(item, decision, entry) {
  if (decision !== 'decided' || heldFor(item, entry)) return null;
  return `decided is not final, so ${JSON.stringify(item.title)} would stay owed: record the Human's final decision with --by human instead, such as documented --doc '<path#section>' when a doc now records it, issue --issue <key>, or defer --reason '<why>'`;
}

// Why this answer may not take the place of the one that stands, or null: an answer the Human gave (humanAnswer) is the
// Human's own to change, so only `--by human` replaces it. A product manager's verdict and a session's decision are
// both refused, whatever review.productFeedback.decidedBy says: that key delegates who decides an item still open, never
// who may overwrite a decision already made, and the record keeps one answer an item, with no second opinion beside it.
// A refusal takes nothing away and gives nothing: the decision the Human made stands, and whatever it still owes stays
// owed, as a fix-now owes its re-check.
function replacedProblem(item, current, { by }) {
  const stood = humanAnswer(item, current);
  if (!stood || by === 'human') return null;
  return `the Human answered ${JSON.stringify(item.title)} already, with ${stood.decision}: only the Human changes that answer, with --by human`;
}

// `answer`: decided only on a held item, the Human's standing answer (replacedProblem), decisionProblem, allowedDecisions, and the table, then, for a persona item, one decision in triage.json. Its
// time sets it apart from a decision the record found under the key, so the item can count again: it is after the item's
// `adopted_at`, by a millisecond when the clock reads the same or earlier.
// The checks run again on the item and the decision read under the lock the write takes: another `answer` may release a
// hold or give a final decision between the first read and the write, and a `decided` checked against the first read
// would then replace that final decision and leave the item owed. A persona item's key is read under that lock too, and
// the record's lock is taken before the triage's, the order `record` takes them: a carry that gives the item a new key
// meanwhile would otherwise leave the decision under the key the record has left, where `status` never looks again.
function answer({ argv: [value, id, decision], values, project, forge, remotes, now }) {
  const pr = pullRequest(value, { forge, remotes });
  const state = writingState(project);
  const audits = path.join(state, 'audits');
  const file = recordPath(state, pr.repo, pr.number);
  const item = findItem(readRecord(file, pr), id, pr);
  const triage = item.source === PERSONA ? readTriage(audits) : null;
  // The entry's time sets it apart from a decision the record found under the item's key, so it is read from the item
  // the write is of: a carry that adopted the key again moved that time.
  const entryFor = (found) => {
    const adopted = Date.parse(found.adopted_at ?? '');
    const at = new Date(Math.max(now().getTime(), Number.isNaN(adopted) ? 0 : adopted + 1)).toISOString();
    return { decision, issue: values.issue ?? null, url: values.url ?? null, reason: values.reason ?? null, doc: values.doc ?? null, by: values.by ?? null, date: today(), at };
  };
  const refuse = (found, entry, current) => {
    const problem = notFinalProblem(found, decision, current) ?? replacedProblem(found, current, entry) ?? decisionProblem(entry) ?? openProblem(found, decision, current) ?? tableProblem(found, entry);
    if (problem) throw new Error(`nothing was recorded: ${problem}`);
  };
  refuse(item, entryFor(item), decisionOf(item, triage));
  if (item.source === PERSONA) {
    mkdirSync(audits, { recursive: true });
    withLocks([file], () => {
      const current = findItem(readRecord(file, pr), id, pr);
      const [, report, findingId] = AUDIT_KEY.exec(current.audit_key);
      const entry = entryFor(current);
      // recordDecision takes this same lock, which withLocks lets it hold again inside.
      withLocks([path.join(audits, TRIAGE_FILE)], () => {
        // The refusal is this table's (replacedProblem), read from the decision under this lock and written under it:
        // what answers a feedback item is no question the triage store can answer, so its own refusal stands aside.
        refuse(current, entry, decisionOf(current, readTriage(audits)));
        recordDecision(audits, [{ report, id: findingId }], entry, { over: 'judged' });
      });
    });
  } else {
    updateRecord(file, pr, (found) => {
      const current = findItem(found, id, pr);
      const entry = entryFor(current);
      refuse(current, entry, current.answer ?? null);
      current.answer = entry;
    });
  }
  console.log(`recorded ${JSON.stringify(item.title)}: ${decision}`);
  return 0;
}

// `recheck`: whether a fix-now item's fix holds, at the head gh reports now. `confirmed` is the session's word. A
// fix-now a held verdict (heldFor) does not count has nothing to re-check, so a re-check never outlives it into the
// Human's own decision. A fix-now the Human gave this item (humanAnswer) counts whatever a verdict says, one given
// after it included, so it takes its re-check: `status` prints that command, and the two never disagree about one item.
function recheck({ argv: [value, id, word], values, project, forge, remotes }) {
  if (!RECHECKS.includes(word)) throw new Error(`a re-check is ${RECHECKS.join(' or ')}`);
  const pr = pullRequest(value, { forge, remotes });
  const state = writingState(project);
  const file = recordPath(state, pr.repo, pr.number);
  const found = findItem(readRecord(file, pr), id, pr);
  const triage = found.source === PERSONA ? readTriage(path.join(state, 'audits')) : null;
  const entry = decisionOf(found, triage);
  if (entry?.decision !== 'fix-now') throw new Error(`${JSON.stringify(found.title)} has no fix-now decision to re-check`);
  if (!humanAnswer(found, entry) && heldFor(found, entry)) throw new Error(`the fix-now of ${JSON.stringify(found.title)} does not count yet: the Human decides first, with decided --by human`);
  if (word === 'confirmed' && found.head === pr.head) throw new Error(`${JSON.stringify(found.title)} was found at this head, so confirming it needs a different head`);
  updateRecord(file, pr, (current) => {
    findItem(current, id, pr).rechecked = { status: word, head: pr.head, date: today(), ...(values.note ? { note: values.note } : {}) };
  });
  console.log(`re-checked ${JSON.stringify(found.title)} at ${pr.head.slice(0, 7)}: ${word}`);
  return 0;
}

// What a product-access doc names that a comment never may: its hosts, the leading names of its accounts, and its
// variables, by name.
export function accessTerms(text) {
  const { sections } = parsePersona(text);
  const lowered = (list) => [...new Set(list.map((each) => each.toLowerCase()))];
  const urlHosts = [...text.matchAll(/https?:\/\/([^\s/:`'")\]]+)/giu)].map((match) => match[1]);
  const written = [...(sections.Environments ?? '').matchAll(/`([a-z0-9<>{}*-]+(?:\.[a-z0-9-]+)+)`/giu)].map((match) => match[1]);
  const hosts = lowered([...urlHosts, ...written, ...previewPatterns(text)]).filter((host) => !/^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)$/u.test(host));
  const accounts = (sections.Accounts ?? '').split('\n').map((line) => /^\s*[-*+]\s+`([^`\s]+)`/u.exec(line)?.[1]).filter(Boolean);
  const variables = [...text.matchAll(/`([A-Z][A-Z0-9_]{2,})`|\b([A-Z][A-Z0-9]*_[A-Z0-9_]+)\b/gu)].map((match) => match[1] ?? match[2]);
  return { hosts, accounts: lowered(accounts), variables: [...new Set(variables)] };
}

// The checks of what a post may hold, refusedKind, decodedCopy, and neutralized, are the review engine's too: they live
// with its posting rules (lib/review/publish.mjs), so loading them loads nothing of this command.
export { decodedCopy, neutralized, refusedKind };

// The text of the project's product-access docs. A knowledge error that names an index file throws: the doc it would
// have listed cannot be told apart from no doc, so `post` posts nothing.
function projectAccessDocs(project) {
  const { buckets, errors } = loadKnowledge(project);
  const broken = errors.find((each) => /\bknowledge\/[^\s:"]+\.json/u.test(each));
  if (broken) throw new Error(`a knowledge index cannot be read, and a product-access doc may be behind it, so nothing was posted: ${broken}`);
  return personaDocs(project.root, buckets).filter(({ id }) => id === ACCESS_DOC).map(({ file }) => readFileSync(file, 'utf8'));
}

// The context refusedKind reads, for every caller that checks text before it is posted: this post, and the review
// engine's (lib/review/publish.mjs): home, the state folder `state`, both checkout roots, the product-access terms, and
// the environment `env`. `access` reads the product-access docs; the default throws on a knowledge index it cannot
// read (projectAccessDocs), and so does this.
export function refusalContext(project, { state, env, access = projectAccessDocs }) {
  const terms = access(project).map(accessTerms).reduce((all, each) => ({
    hosts: [...all.hosts, ...each.hosts], accounts: [...all.accounts, ...each.accounts], variables: [...all.variables, ...each.variables],
  }), { hosts: [], accounts: [], variables: [] });
  return { home: homedir(), state, roots: [project.root, repoRoot(project)], terms, env };
}

// The text of --body-file, which must really be inside `<state>/tmp/`, where a skill drafts what it posts, so a post
// never picks up a file from anywhere else on the machine.
function readBody(given, state) {
  const folder = path.join(state, 'tmp');
  const refusal = `refused: --body-file must be a file inside ${folder}. Nothing was posted`;
  let real;
  let root;
  try {
    real = realpathSync(path.resolve(given));
    root = realpathSync(folder);
  } catch {
    throw new Error(refusal);
  }
  if (real === root || !isWithin(root, real)) throw new Error(refusal);
  return readFileSync(real, 'utf8');
}

// The comment `post` edits: the record's when the gh user wrote it and it still opens with the marker, else the gh user's
// last marked comment, else none. Every other author's marker is ignored. A read that fails but for a 404 throws.
function ownComment({ forge, pr, record: found, marker }) {
  const read = (call, what) => {
    try {
      return call();
    } catch (error) {
      throw new Error(`could not read ${what} with gh (${ghError(error)})`);
    }
  };
  const user = read(() => forge.viewer({ host: pr.host }), 'the gh user');
  if (typeof user !== 'string' || user === '') throw new Error('gh api user returned no login');
  const own = (comment) => comment?.user?.login?.toLowerCase() === user.toLowerCase() && typeof comment.body === 'string' && comment.body.startsWith(`${marker}\n`) && Number.isSafeInteger(comment.id);
  if (Number.isSafeInteger(found.comment_id)) {
    let current = null;
    try {
      current = forge.comment(pr.repo, found.comment_id, { host: pr.host });
    } catch (error) {
      if (!notFound(error)) throw new Error(`could not read the comment with gh (${ghError(error)})`);
    }
    if (own(current)) return current.id;
  }
  const comments = read(() => forge.conversationComments(pr.repo, pr.number, { host: pr.host }), 'the comments');
  return (Array.isArray(comments) ? comments : []).filter(own).at(-1)?.id ?? null;
}

// `post`: refuses first, and writes nothing until it has decided. The record changes only after a post that worked.
// The marker line the product feedback comment starts with, which names its pull request: lib/review-gate.mjs reads a post
// that starts with it as the engine's, never as outside evidence (test/engine-markers.test.mjs ties the two).
export const feedbackMarker = (pr) => `<!-- aidrian-product-feedback: pr=${pr.number} repo=${pr.repo} -->`;

function post({ argv: [value], values, project, forge, remotes, env, access }) {
  if (!values['body-file']) throw new Error(USAGE);
  // The product-feedback-post and product-feedback-answer hooks verify AskUserQuestion on supported
  // hosts. Where that route is unavailable, no in-session answer can authorize these Human actions.
  const restricted = feedbackOwnShell(env);
  const fields = restricted ? `${VIEW_FIELDS},isCrossRepository` : VIEW_FIELDS;
  const pr = pullRequest(value, { forge, remotes }, fields);
  const state = writingState(project);
  const file = recordPath(state, pr.repo, pr.number);
  if (!readRecord(file, pr)) throw new Error(notRun(pr.number));
  const body = readBody(values['body-file'], state);
  const kind = refusedKind(body, refusalContext(project, { state, env, access }));
  if (kind) throw new Error(`refused: the body holds ${kind}. Nothing was posted`);
  const marker = feedbackMarker(pr);
  const comment = `${marker}\n${neutralized(body)}`;
  // The record's lock, a write beside it under product-feedback/, is taken before any comment is read or posted, and held
  // until the record names the comment: a session whose sandbox refuses a write there posts nothing.
  const target = withLocks([file], () => {
    const found = readRecord(file, pr);
    if (!found) throw new Error(notRun(pr.number));
    const url = `https://${pr.host}/${pr.repo}/pull/${pr.number}`;
    const current = restricted ? pullRequest(url, { forge, remotes }, fields) : pr;
    if (restricted && (found.head !== current.head || pr.head !== current.head)) {
      const command = `aidrian pr product-feedback post ${shellQuote(url)} --body-file ${shellQuote(path.resolve(values['body-file']))}`;
      throw new Error(`Nothing was posted. The record is for an earlier head of #${pr.number}. A re-check updates only the item. ` +
        `After reviewing the updated comment, the Human can run this in their own shell from this checkout:\n${command}`);
    }
    if (restricted && (found.limited !== false || readLimited(forge, current))) {
      throw new Error('Nothing was posted. Review the comment first. The Human must run post in their own shell.');
    }
    const own = ownComment({ forge, pr, record: found, marker });
    let written;
    try {
      written = own === null
        ? forge.postComment(pr.repo, pr.number, comment, { host: pr.host })
        : forge.editComment(pr.repo, own, comment, { host: pr.host });
    } catch (error) {
      throw new Error(`the post failed, and the record is unchanged (${ghError(error)})`);
    }
    if (!Number.isSafeInteger(written?.id)) throw new Error('gh gave no comment id for the post, and the record is unchanged');
    writeRecord(file, { ...found, comment_id: written.id });
    return own;
  });
  console.log(`${target === null ? 'posted' : 'edited'} the product feedback comment on #${pr.number}`);
  return 0;
}

// `accepted`, the answer that accepts a fix's finding unfixed, is answerFor's: null on every item but one owed a re-check.
// `items`: every item of the record and where it stands, whatever `auto` says, for the skill that runs the feedback on
// demand: which run it is, what to re-check, and what the comment says. `head` is gh's head now, and `recorded_head` the
// head the record was written at, which the comment names. No record prints `recorded: false`, exit 0. Once it holds an
// item, each stands as `status` counts it, by the team's decidedBy on GitHub (teamDecider): one it cannot read exits 3.
// `stale_read` says the record's read is one `status` owes again (staleRead). `ask` is how to ask the Human about an
// unanswered item (askFor), null on any other. An item a later read superseded (`record --supersede`) reads as
// `superseded`, with that read under `superseded`, and takes no command: it is kept and marked, and owed nothing.
function items({ argv: [value], values, project, forge, remotes, env }) {
  const pr = pullRequest(value, { forge, remotes });
  const state = stateDir(project, { config: commandConfig(project, { exitCode: 3 }) });
  const found = readRecord(recordPath(state, pr.repo, pr.number), pr);
  const triage = found?.items.some((item) => item.source === PERSONA) ? readTriage(path.join(state, 'audits')) : null;
  const decidedBy = found?.items.length ? teamDecider(forge, pr, ownFolder(project)) : 'human';
  const handed = handedStands(found, pr);
  const listed = (found?.items ?? []).map((item) => {
    const entry = decisionOf(item, triage);
    const where = itemState(item, entry, { decidedBy, handed });
    return {
      id: item.id, title: item.title, kind: item.kind, source: item.source, audit_key: item.audit_key ?? null, owner: item.owner ?? null, found_at: item.head ?? null, state: where,
      decision: entry?.decision ?? null, by: entry?.decision ? entry.by ?? null : null, reason: entry?.decision ? entry.reason ?? null : null, rechecked: item.rechecked ?? null, superseded: item.superseded ?? null,
      ...(['answered', 'superseded'].includes(where) ? { command: null, decisions: null, outcomes: null, accepted: null } : answerFor(pr, item, where, entry, decidedBy)),
      ask: where === 'unanswered' ? askFor(pr, item, entry) : null,
    };
  });
  const route = humanAnswerRoute(env);
  const result = {
    pr: pr.number, repo: pr.repo, head: pr.head, recorded: Boolean(found), recorded_head: found?.head ?? null, stale_read: found?.read_via === HANDED && !handed, limited: found ? found.limited ?? null : null,
    report: found?.report ?? null, comment_id: found?.comment_id ?? null, human_answer: route, items: listed,
  };
  if (values.json) console.log(JSON.stringify(result));
  else if (!found) console.log(`no product feedback recorded for #${pr.number}`);
  else {
    for (const each of listed) console.log(`- ${JSON.stringify(each.title)}, ${each.kind}: ${each.state}`);
    if (route === 'own-shell') console.log(OWN_SHELL_LINE);
  }
  return 0;
}

// `diff`: writes the pull request's diff beside its record, as `diff.patch`, for the product-manager read, and prints its
// path, alone, on stdout. The diff is data an agent reads; nothing here runs it. gh reads it from the repository the pull
// request is in; when gh refuses it as too large, pr-diff.mjs diffs its two commits in this checkout instead, and a
// line on stderr says so.
// In a project run's issue session, it writes git's diff of the two commits the pull request's one view names, never the
// forge's, to one file in the attempt's drop folder: a first line of JSON, what the diff is of (diffRead), then the diff.
function diff({ argv: [value], project, forge, remotes, env }) {
  const issue = inIssueSession(env) ? sessionAttempt(project) : null;
  const pr = pullRequest(value, { forge, remotes });
  const beside = issue ? null : feedbackDiffFile(project, pr);
  const asked = { forge, pr, root: project.root };
  const { text, local } = issue ? localDiff({ ...asked, ends: { base: pr.baseOid, head: pr.head } }) : pullRequestDiff(asked);
  if (typeof text !== 'string') throw new Error(`gh returned no diff for #${pr.number}`);
  const whole = issue ? `${JSON.stringify({ repository: `${pr.host}/${pr.repo}`.toLowerCase(), pr: pr.number, head: pr.head, base: pr.base, merge_base: local.mergeBase })}\n${text}` : text;
  const file = beside ?? path.join(issue.drop, patchName(pr.head, whole));
  writeAtomic(file, whole);
  console.log(file);
  if (local && !issue) console.error(localNote(pr, local));
  return 0;
}

// The name of an issue session's diff: its head, and a hash of the whole file, so no other `diff` call changes what was read.
const patchName = (head, whole) => `product-feedback-${head}-${createHash('sha256').update(whole).digest('hex')}.patch`;

// Where `diff` writes outside an issue session: beside the record, under the state folder.
function feedbackDiffFile(project, pr) {
  const state = writingState(project);
  const file = path.join(path.dirname(recordPath(state, pr.repo, pr.number)), 'diff.patch');
  if (!isWithin(path.join(state, 'product-feedback'), file)) throw new Error(`the diff of ${pr.repo}#${pr.number} would leave the state folder`);
  return file;
}

const localNote = (pr, { command, fetched }) => `gh refused the diff of #${pr.number} as too large, so it came from the local fallback: ${command} in this checkout${fetched.length ? `, after fetching ${fetched.join(' ')}` : ''}`;

// The actions an issue session never runs, and the line each refusal prints for pull request `number`.
export const HUMAN_ACTIONS = Object.freeze(['answer', 'recheck', 'post']);
// `number` is null when the argument names no pull request.
export const issueRefusal = (number) => `a project run's issue session does not answer, re-check, or post product feedback; the Human runs the pr-product-feedback skill on ${number === null ? 'the pull request' : `#${number}`} in a session they attend`;
const inIssueSession = (env) => typeof env?.[ATTEMPT_ENV] === 'string' && env[ATTEMPT_ENV] !== '';

const TEXT = { type: 'string' };
const ACTIONS = {
  status: { options: { json: { type: 'boolean' } }, operands: 1, run: status },
  record: { options: { report: TEXT, items: TEXT, 'none-found': { type: 'boolean' }, 'read-by': TEXT, supersede: { type: 'boolean' }, 'read-head': TEXT, 'read-base': TEXT, diff: TEXT }, operands: 1, run: record },
  answer: { options: { by: TEXT, reason: TEXT, issue: TEXT, url: TEXT, doc: TEXT }, operands: 3, run: answer },
  recheck: { options: { note: TEXT }, operands: 3, run: recheck },
  post: { options: { 'body-file': TEXT }, operands: 1, run: post },
  items: { options: { json: { type: 'boolean' } }, operands: 1, run: items },
  diff: { options: {}, operands: 1, run: diff },
};

// The CLI body. `forge`, `remotes`, `env`, `access`, `now`, `pause`, and `clock` are the test seams: the forge facade
// (lib/forges), whose methods throw as gh does, () → checkoutRemotes, the environment, (project) → the product-access
// docs' text, () → the time a record says it was written, and the pause and the clock an issue session's hand-over waits by.
export function runProductFeedback(argv, project, {
  forge = forgeFor(project.root),
  remotes = () => checkoutRemotes(project.root),
  env = process.env,
  access = projectAccessDocs,
  now = () => new Date(),
  pause = pauseSync,
  clock = Date.now,
} = {}) {
  const fail = (message) => {
    console.error(`aidrian pr product-feedback: ${message}`);
    return 3;
  };
  const [name, ...rest] = argv;
  if (!Object.hasOwn(ACTIONS, name ?? '')) return fail(USAGE);
  const { options, operands, run } = ACTIONS[name];
  let parsed;
  try {
    parsed = parseArgs({ args: rest, allowPositionals: true, options });
  } catch (error) {
    return fail(error.message);
  }
  if (parsed.positionals.length !== operands) return fail(USAGE);
  if (HUMAN_ACTIONS.includes(name) && inIssueSession(env)) {
    const target = parseTarget(parsed.positionals[0]);
    return fail(issueRefusal(target.refusal ? null : target.number));
  }
  if (name === 'answer' && parsed.values.by === 'human' && feedbackOwnShell(env)) {
    // What is missing, not a blanket refusal: this host writes no question answer the answer rule can read, so no
    // question asked in this session can authorize the record, however the Human answered it. Asking again changes
    // nothing; the command below does. `status --json` says the same up front, as `human_answer` `own-shell`.
    const host = feedbackOwnShellHost(env) ?? 'this host';
    return fail(`Nothing was recorded. ${host} writes no question answer the answer rule can verify, so no session here records a decision ` +
      '--by human, whatever question it asked and whatever the Human picked: asking again records nothing either. ' +
      `\`aidrian pr product-feedback status <PR> --json\` says so up front, as \`human_answer\` \`own-shell\`. ` +
      `The Human runs this in their own shell from this checkout:\naidrian pr product-feedback ${['answer', ...rest].map(asWord).join(' ')}`);
  }
  const body = name === 'record' && inIssueSession(env) ? handOver : run;
  try {
    return body({ argv: parsed.positionals, values: parsed.values, project, forge, remotes, env, access, now, pause, clock });
  } catch (error) {
    return fail(error.message);
  }
}
