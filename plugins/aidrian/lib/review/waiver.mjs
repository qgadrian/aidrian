// `aidrian pr waive <PR> --verdict waive --reason TEXT --judge AGENT_ID [--head SHA]`, or `--verdict refuse` with
// `--judge` optional (parseWaive): a judge's verdict, recorded in the review
// record (lib/review/state.mjs) under `waivers`, that the merge guard (lib/rules/github/merge-review.mjs) may take in place
// of the Human's answer to the merge guard's question, so an unattended run can finish. docs/config.md#unattended-waiver.
//
// It covers one denial only, `round_cap`: the review step's outcome on the merge's own head is `round_limit`, the round
// cap. Never a head the last review step did not cover, whatever that step's outcome (after `received` or `none_needed`
// on an earlier head, the review can still run on this one), an owed review, an outcome on the head with any other
// status (`blocked_quota`, `error`, `stuck`, `running`, `fix_required`, ...), a head or merge text the guard cannot
// read, or a record with no outcome. An entry of any other kind counts for nothing.
//
// A verdict never stands in for the review bot. It waives only the findings of this machine's own reviewers, the local
// and independent stages, open at the cap, and only when every one of them is of medium severity or lower, none is a
// security finding (critical or high, or marked, or the security reviewer's), no accepted residual above low holds the
// record (settled.mjs heldWaiver), and the review bot (the default branch's `github.reviewer`) passed exactly the head on
// the forge (merge-trust.mjs botProblem), read from the review trail, which also gives both branches' policy files, so
// the gate below reads no policy of its own. The record, the judge's verdict, and the dispatch log are all in folders a
// project run's confined session can write: the bot's pass is the part of the waiver no such session writes.
// `aidrian pr auto-merge` takes a standing verdict for `round_limit` too, and the gate says whether a judge may be
// dispatched at all (waiver-stand.mjs): `aidrian pr waive --gate`, and the `waiver` the review step reports at the cap,
// which `aidrian pr extend --verdict land` asks again before it records a `waive` here (appendVerdict). Each holds a
// project run to WAIVED_MERGES. The guard and auto-merge
// each take a verdict only for the judge the recording session's dispatch log shows (judgeProblem), and the entry names
// that judge by the agent type of its own dispatch row, so the record says who ruled and not only that someone did
// (appendVerdict); a `waive` that names no judge at all is refused outright. A merge no Human
// attends still meets every merge-trust check; the waiver lifts only the `round_limit` stop, and a project run's waived
// merge is taken from its budget only after those checks pass (readWaiver `take`).
//
// The guard honors a verdict only while both switches are on: `github.unattendedWaiver.allow` true in config.json on both
// the repository's default branch and the pull request's base, read from GitHub as each branch commits it now, never
// from the working copy (as auto-merge's team gate, pr-auto-merge.mjs branchPolicies), and `github.unattendedWaiver` "on"
// in the main checkout's untracked local file (project.localUnattendedWaiver), or, with that switch unset, the team's
// `solo` committed true on both branches, read with the team's value (config-local.mjs machineSwitch) after the default
// branch's local ref says so (lib/solo.mjs). Any read that fails, or would start too late for the hook's 5 s, keeps the
// denial.
//
// The trust limit: a verdict an agent records is the session's word, not proof. A session with a shell can record one and
// merge under both switches, and the machine switch is the main session's to set, as auto-merge's is. Only the team's
// `allow`, read from GitHub, is out of a session's reach. A verdict shows in the pull request's summary comment only when
// `review.record` is "comment" and the post succeeds (`summary_error` says when it did not). For proof, protect the
// default and base branches with a required review from a second account.

import { confinedRun } from '../attempt-clone.mjs';
import { loadConfig, machineSwitch, resolveUnattendedWaiver } from '../config.mjs';
import { readLog } from '../dispatch-log.mjs';
import { forgeFor } from '../forges/index.mjs';
import { readPrefix } from '../git.mjs';
import { sessionIdentity } from '../hosts/index.mjs';
// A cycle: pr-auto-merge.mjs imports merge-review.mjs, which imports this file. It is benign while each module uses the
// other's exports only inside functions, never while it loads: keep it that way.
import { branchPolicies, pointerProblem, refusingBranches, soloOn, trailPaths, trailPolicies, wholeTrail } from '../pr-auto-merge.mjs';
import { isObject, SESSION_ID } from '../fs.mjs';
import { stateFolders } from '../handoff-guard.mjs';
import { appendToRun, readRun } from '../project-run.mjs';
import { mayFollowTeamDefault } from '../project.mjs';
import { hostOf, mergeHint, pullUrl } from '../remotes.mjs';
import { forgeRepo, repoName } from '../review-gate.mjs';
import { localRefSolo, viewSolo } from '../solo.mjs';
import { bodyAcceptedHeld, isFindingId, LATE_ACCEPTED, noHigher, severityOf, stepAcceptedHeld } from './findings.mjs';
import { boundedReads, holdToBase, OutOfTime } from './in-force.mjs';
import { JUDGE_AGENT, NO_JUDGE } from './publish.mjs';
import { baseMovedProblem, botProblem, flowsFloor, readHumanSignoffs, recordedFlows, signoffProblems, unsignedFlows } from './merge-trust.mjs';
import { postContext, readReading } from './dispatch.mjs';
import { heldWaiver } from './settled.mjs';
import { heldMessage, mergePending, owed, publishState, readLocalState, readRecord, sameCommit, SHA_REF, unchangedReview, writeLocalState } from './state.mjs';

export const VERDICTS = Object.freeze(['waive', 'refuse']);
// A judge's agent id as `--judge` takes it.
export const JUDGE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;
// The longest reason a verdict keeps: the summary comment shows the first 300 characters of it.
export const MAX_REASON = 2000;

// The guard's budget inside the hook's 5 s, counted from when the hook's process started (`startedAt`), one for the whole
// command. guardWaiver checks GATE_START_MS once, before its first read, so the waiver starts reading (the view, git's
// project folder, the forge reads) only when at most that much has gone; its later reads, and the guard's own head
// lookup, are held to the deadline alone. None begins at or after WAIVER_DEADLINE_MS, and each is stopped with SIGKILL after READ_TIMEOUT_MS
// (VIEW_TIMEOUT_MS for the view), or at that deadline if sooner.
export const GATE_START_MS = 1500;
// The one start check of a merge's forge reads, which full autonomy's stand-in at the round cap (round-cap-filed.mjs
// guardFiled) and the waiver share through `shared`, the merge's own snapshot: once either began reading in time, the
// other reads on, so a stand-in that read and failed never spends the waiver's window. True when the reads may begin.
export function startOpen(shared, startedAt, now) {
  if (shared?.started === true) return true;
  if (now() - startedAt > GATE_START_MS) return false;
  if (shared) shared.started = true;
  return true;
}
// Accepted residual: a denial reached at the deadline is then logged by the hook's block(), with about 1 s left of the
// host's 5 s. A log slow enough to spend it is contrived; the host then lets the command run.
export const WAIVER_DEADLINE_MS = 4000;
export const READ_TIMEOUT_MS = 1000;
export const VIEW_TIMEOUT_MS = 3000;
const VIEW_FIELDS = 'number,headRefOid,baseRefName,url';

// `aidrian pr waive <PR> --verdict waive --reason TEXT --judge AGENT_ID [--head SHA]`, or `--verdict refuse` with
// `--judge` optional: { pr, verdict, reason, head, judge }. A `waive` with no judge is refused where the verdict is
// written (appendVerdict), the one place that reads the dispatch log. Or `aidrian pr waive <PR> --gate [--json]`:
// { pr, gate: true, json }.
export function parseWaive(args) {
  const [ref, ...rest] = args;
  const match = /^#?(\d+)$/u.exec(ref ?? '') ?? /\/pull\/(\d+)/u.exec(ref ?? '');
  if (!match) throw new Error('waive needs a pull request number');
  if (rest.includes('--gate')) {
    const extra = rest.find((arg) => arg !== '--gate' && arg !== '--json');
    if (extra !== undefined) throw new Error(`--gate takes only --json, not ${extra}`);
    return { pr: Number(match[1]), gate: true, json: rest.includes('--json') };
  }
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    if (!['--verdict', '--reason', '--head', '--judge'].includes(flag)) throw new Error(`unknown argument: ${flag}`);
    const value = rest[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    flags[flag.slice(2)] = value;
  }
  if (flags.judge !== undefined && !JUDGE_ID.test(flags.judge)) throw new Error('--judge must be the judge\'s agent id, as the host returned it when the judge was dispatched');
  if (!VERDICTS.includes(flags.verdict)) throw new Error('--verdict must be waive or refuse');
  if (!flags.reason?.trim()) throw new Error('--verdict needs --reason with the evidence');
  if (flags.reason.trim().length > MAX_REASON) throw new Error(`--reason is longer than ${MAX_REASON} characters: give the evidence, and link the rest`);
  if (flags.head !== undefined && !SHA_REF.test(flags.head)) throw new Error('--head must be a commit SHA');
  return { pr: Number(match[1]), verdict: flags.verdict, reason: flags.reason.trim(), head: flags.head ?? null, judge: flags.judge ?? null };
}

// The kind of denial a verdict may waive for a merge of `head`, or null when none may: `round_cap` when nothing is owed
// and the outcome on record is `round_limit` on that very head. A head the outcome does not cover is never waived.
export function waiverKind(state, head) {
  if (!state || owed(state).length) return null;
  const outcome = state.outcome ?? null;
  if (!outcome || typeof outcome.head !== 'string' || typeof head !== 'string') return null;
  return sameCommit(outcome.head, head) && outcome.status === 'round_limit' ? 'round_cap' : null;
}

// The highest severity of a finding open at the cap that a verdict may waive.
export const WAIVER_CEILING = 'medium';
// A reviewer of the security stage, by the name a plan or a pass result gives it.
const SECURITY_REVIEWER = /security-engineer/iu;

// The stages whose open findings a verdict may waive: this machine's own reviewers.
const WAIVABLE_STAGES = new Set(['local', 'independent']);
// What a refusal prints of a value a record holds: the value only when it has the shape it should, else a placeholder.
const shown = (value, pattern, placeholder) => (typeof value === 'string' && pattern.test(value) ? value : placeholder);
const FLOW_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;
const PASS_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,127}$/u;
const findingName = (id) => (isFindingId(id) ? `finding ${id}` : 'a finding');

// Why one open item keeps a verdict from standing, or null: `item` is { id, severity, security, stage, reviewer, pass }.
function itemProblem(item, stageOf) {
  const name = findingName(item.id);
  const stage = item.stage ?? stageOf(item.pass);
  if (!WAIVABLE_STAGES.has(stage) || item.reviewer === 'pr-bot') return `${name} is not one of this machine's reviewers' (stage ${shown(stage, PASS_NAME, 'unknown')}), and a verdict waives only theirs`;
  if (!noHigher(item.severity, WAIVER_CEILING)) return `${name} is ${severityOf(item.severity) ?? 'of no known severity'}, above ${WAIVER_CEILING}, which only the Human lets merge`;
  if (item.security === true || SECURITY_REVIEWER.test(String(item.reviewer ?? '')) || SECURITY_REVIEWER.test(String(item.pass ?? ''))) return `${name} is a security finding, which only the Human lets merge`;
  return null;
}

// The agent a waiver's judge is, as a host names it in the dispatch log: the plugin's code-reviewer, or a project's.
// One definition, in publish.mjs, where the posted copy reads the same shape to tell a judge's verdict from the
// session's own (judgeMarker): two would drift, and the copy would then credit a judge this file never took one from.
const JUDGE_TYPE = JUDGE_AGENT;
// Why the verdict `entry` names no judge this session dispatched, or null. `aidrian pr auto-merge` and the merge guard
// each ask it of the verdict they take, so one recorded with no `--judge` never stands.
export const judgeProblem = (args) => judgeDispatch(args).problem ?? null;

// The dispatch the verdict `entry`'s judge came from: { row }, or { problem }, judgeProblem's sentence. The recording
// session's dispatch log (`config`'s state folder) must hold a `dispatch` row of that session for the agent id
// `entry.judge_id`, a code-reviewer, at or after the cap's outcome and at or before the verdict. That row is also where
// the judge's name comes from when the verdict is recorded (appendVerdict): `--judge` gives an id and never a name, so
// no caller names its own judge. The row's `agent_type` passed JUDGE_TYPE, which is anchored on three fixed strings, so
// the record and the summary comment take it as it is. The last matching row is the dispatch the verdict came from: a
// resumed judge repeats its agent id, and only its newest dispatch precedes the verdict.
export function judgeDispatch({ project, config, state, entry }) {
  if (typeof entry?.judge_id !== 'string' || typeof entry.session !== 'string' || entry.session === '') {
    return { problem: 'the verdict names no judge agent and session (`aidrian pr waive --judge <agent id>`), so the dispatch log cannot show its judge was dispatched' };
  }
  const since = Date.parse(state?.outcome?.at ?? '');
  const until = Date.parse(entry.at ?? '');
  let rows;
  try {
    rows = readLog(project, config).rows;
  } catch {
    return { problem: 'the dispatch log cannot be read, so the judge\'s dispatch cannot be confirmed' };
  }
  // A code-reviewer this session dispatched between the cap and the verdict, by `key`: the agent id `--judge` takes, or,
  // for the hint below, the agent type. Nothing but `key` differs, so the hint names a dispatch the match itself weighed.
  const judging = (key) => rows.filter((row) => {
    if (row?.event !== 'dispatch' || row.session_id !== entry.session || row[key] !== entry.judge_id || !JUDGE_TYPE.test(String(row.agent_type ?? ''))) return false;
    const at = Date.parse(row.ts ?? '');
    return !Number.isNaN(since) && !Number.isNaN(at) && at >= since && at <= until;
  });
  const dispatched = judging('agent_id');
  if (dispatched.length) return { row: dispatched.at(-1) };
  const judge = JUDGE_ID.test(entry.judge_id) ? entry.judge_id : '(an id of no known shape)';
  // The session by SESSION_ID, the one shape the plugin reads a host's ids by, so a dashed id (Claude Code's UUID) and a
  // prefixed one (OpenCode's `ses_…`) both print. A shape of this file's own refused the latter, so the refusal blamed
  // the session for a judge id that did not match, and the record could not be closed on that host (lesson fd3f8b86).
  const session = SESSION_ID.test(entry.session) ? entry.session : '(an id of no known shape)';
  const why = `the dispatch log holds no dispatch of the code-reviewer ${judge} by session ${session} between the cap and the verdict`;
  // Only when some dispatch of that type carries an agent id `--judge` would take: a row the host returned no id for,
  // which the writer records as null (dispatch-rows.mjs), is no evidence that an id to retry with exists, and the rule
  // would then send the caller after one the log says it never got (R4-6).
  const gave = judging('agent_type').some((row) => typeof row.agent_id === 'string' && JUDGE_ID.test(row.agent_id));
  return { problem: `${why}${gave ? TYPED_JUDGE : ''}` };
}

// What judgeProblem's refusal adds when `--judge` named the judge's agent type and not its agent id: the rule, and
// nothing else. A host whose ids are not the agent's name, as OpenCode's are the child session's, makes the two easy to
// confuse, and a refusal that only says nothing matches leaves no way to tell which of the two ids was wrong
// (lesson fd3f8b86). It names no id at all. A `dispatch` row carries no pull request (dispatch-rows.mjs) and the log is
// the project's, so a dispatch of that type may be another pull request's judge: the caller's own dispatch result is
// the only place the right id is, and three review rounds of this one sentence each found another way for a list built
// from the log to name the wrong id or drop the right one — ordering, rotation, a resume, a bound. The rule is the part
// that was missing and the part that is always true, so it is the whole of it. Its one condition is `gave` above: that
// the host returned an id for such a dispatch at all.
const TYPED_JUDGE = ', though this session dispatched that agent type between the cap and the verdict:'
  + ' `--judge` takes the agent id the host returned for the dispatch that returned this verdict, not that agent type';

// Why what stopped the review at the cap keeps a judge's verdict from standing for `head`, or null. It reads the cap's
// cause, which the review step keeps on the outcome (review/run.mjs capCause): a verdict stands only when open findings
// of this machine's own reviewers are the whole cause. Refused: a record with no cause for `head` (an older record); a
// cause a step judged past the cap by attested results alone (`past_cap`), which read no flow check; a cause rebuilt
// for a round an older plugin kept none for (`reconstructed`), whose flow checks and bot limit the record does not
// hold; the review bot's own round limit; a flow left with an invariant violated, unverified, or unsigned, on this round or, for
// a head no round reviewed, the last one; a flow test deleted; a failing flow check; a pass of this machine that never
// reviewed the head; open findings counted and not listed one by one; and any listed finding of the review bot or a
// stage not this machine's, above WAIVER_CEILING or of no known severity, or a security finding (marked, which
// findings.mjs tieTwins does for critical, high, and their twins, from a security pass, or the security reviewer's).
// The finding index is read too: every open entry meets the same rules, its stage from the entry or the plan note.
// An accepted residual above low on any pass record (settled.mjs heldWaiver) refuses as well, and so does a fix_now
// finding above low, or marked security since, that a residual line of the body accepted (findings.mjs
// bodyAcceptedHeld), which no open count shows, and so does a finding above low that the disposition table accepted on its
// reviewer's own axes, or a late low marked security that the late-round rule accepted (findings.mjs stepAcceptedHeld).
// The Human's sign-offs are signoffOwed's.
export function capProblem(state, head) {
  if (heldWaiver(state)) return 'an accepted residual waived a finding above low severity, and only the Human lets that merge';
  if (bodyAcceptedHeld(state)) return 'a residual line of the body accepted a fix_now finding above low severity or marked security, and only the Human lets that merge';
  const [held] = stepAcceptedHeld(state);
  if (held?.accepted_by === LATE_ACCEPTED) return 'the late-round rule accepted a low finding marked security, and only the Human lets that merge';
  if (held) return 'the disposition table accepted a finding above low severity on its reviewer\'s axes, and only the Human lets that merge';
  return capCauses(state, head).next().value ?? null;
}

// capProblem's refusals past those of an accepted residual, each in its order: every flow, pass, and finding of the cap
// that keeps a verdict from standing has its own. A record that cannot tell what stopped the review gives that alone.
export function* capCauses(state, head) {
  const cause = state?.outcome?.cap;
  if (!isObject(cause) || typeof cause.head !== 'string' || !sameCommit(cause.head, head)) {
    return yield 'the record keeps no cause of the round cap on this head, as a record from an older plugin, so what stopped the review cannot be told';
  }
  if (cause.past_cap === true) return yield 'a step past the cap judged this head by attested results alone, before its flow checks: it needs a review round, the Human\'s extra round, before any waiver';
  if (cause.reconstructed === true) return yield 'the cause of the round cap was rebuilt from an older plugin\'s record, which keeps no flow check or review bot result of that round: it needs a review round, the Human\'s extra round, before any waiver';
  if (cause.bot === true) yield 'the review bot reached its own round limit, and a verdict never stands in for the bot';
  const listOf = (value) => (Array.isArray(value) ? value : null);
  if (listOf(cause.unsigned) === null) yield 'the round the record kept for the cap names no flows it left unsigned, so whether one was cannot be told';
  for (const flow of [...(listOf(cause.flows) ?? []), ...(listOf(cause.unsigned) ?? [])]) yield `flow ${shown(flow, FLOW_NAME, 'with no readable name')} has an invariant violated, unverified, or unsigned, which a fix or the Human settles, never a verdict`;
  for (const flow of listOf(cause.tests_removed) ?? []) yield `the change deletes a test of flow ${shown(flow, FLOW_NAME, 'with no readable name')}, which only the Human accepts`;
  if (cause.checks_failing !== 0) yield 'a check the flows require fails on this head';
  for (const pass of listOf(cause.unrun) ?? [undefined]) yield `pass ${shown(pass, PASS_NAME, 'of this machine')} never reviewed this head`;
  if (cause.itemized !== true || !Number.isInteger(cause.counted)) yield `${Number.isInteger(cause.counted) ? `${cause.counted} open findings are` : 'the open findings are'} counted, not each listed with its severity`;
  const stageOf = (pass) => state.planNote?.passes?.[pass]?.stage ?? state.dispatched?.[pass]?.stage ?? null;
  const indexed = Object.values(isObject(state?.index) ? state.index : {}).filter((entry) => isObject(entry) && entry.state === 'open');
  for (const item of [...(listOf(cause.items) ?? []).map((each) => (isObject(each) ? each : {})), ...indexed]) {
    const problem = itemProblem(item, stageOf);
    if (problem) yield problem;
  }
}

// Why a sign-off of the Human's that a merge of `head` owes keeps a verdict from standing, or null. A verdict never
// lifts one: every flow the record names for the Human on that head (`signoffable`, which it must name for exactly that
// head), every flow the forge's file list and both branches' configs may select (merge-trust.mjs flowsFloor), and every
// flow the cap's cause names, needs a sign-off on exactly `head` in the sign-off store (merge-trust.mjs signoffProblem),
// attended or not. `trail` is the forge's review trail, `policies` branchPolicies' answer.
export const signoffOwed = (args) => owedSignoffs(args)?.why ?? null;

// signoffOwed's answer with the flows it is for: { why, whys, unsigned } or null, `whys` the sentence of each, and
// `unsigned` every flow, sorted, whose sign-off is missing on `head`, every flow when the
// store cannot be read, and none when the record names no flows for that head.
export function owedSignoffs({ state, head, trail, policies, prefix, repo, pr, signoffs = null }) {
  if (!isObject(state?.signoffable) || typeof state.signoffable.head !== 'string' || !sameCommit(state.signoffable.head, head)) {
    const why = 'the record names no flows the Human signs off on this head, so whether a sign-off is owed cannot be told';
    return { why, whys: [why], unsigned: [] };
  }
  const floor = flowsFloor({ files: Array.isArray(trail?.files) ? trail.files : [], complete: trail?.filesComplete === true, configs: [policies.policy, policies.basePolicy], prefix, policyFiles: policies.policyFiles });
  const human = Array.isArray(state.outcome?.cap?.human) ? state.outcome.cap.human.filter((flow) => typeof flow === 'string') : [];
  const flows = new Set([...recordedFlows(state, head), ...floor.flows, ...human]);
  const store = signoffs ?? readHumanSignoffs({ repo, pr });
  const whys = signoffProblems({ flows, reasons: floor.reasons, signoffs: store, head });
  return whys.length ? { why: whys[0], whys, unsigned: unsignedFlows({ flows, signoffs: store, head }) } : null;
}

// The most pull requests one project run merges on a judge's verdict; past it, the issue is parked for the Human.
export const WAIVED_MERGES = 3;

// The project run a session's unattended mark names, or the run a driver's hold drives (run-driver.mjs driverHold
// `driving`): undefined for none, the run id, or null when the mark carries run tags that cannot be read, which no
// budget can count.
export function runOf(mark) {
  const key = ['project', 'driving'].find((each) => mark && Object.hasOwn(mark, each));
  if (key === undefined) return undefined;
  return typeof mark[key] === 'string' ? mark[key] : null;
}

// The ledger of the project run `run`, readRun's answer from the first state folder of `project` (the main checkout,
// whose config names its state folders, as the merge guard's pinnedFor reads it) that holds it, or null. `mark` is the
// unattended mark of the session that asks, when it has one: an issue session whose sandbox denies it the main checkout
// reads the ledger its attempt lies beside (attempt-clone.mjs confinedRun), never one its clone's own config names,
// where a repository-relative state.dir would resolve against the clone; a run other than its own gives null there.
export function runLedger({ project, config, run, mark = null }) {
  return runAt({ project, config, run, mark })?.found ?? null;
}

// runLedger's answer with the state folder it was read in: { state, found }, or null. Full autonomy's stand-in at the
// round cap writes its `substituted` row there (round-cap-filed.mjs).
export function runAt({ project, config, run, mark = null }) {
  const confined = mark ? confinedRun(mark) : null;
  if (confined) {
    const found = confined.run === run ? readRun(confined.state, run) : null;
    return found && !found.problem ? { state: confined.state, found } : null;
  }
  for (const state of stateFolders(project, config, { lazy: true })) {
    const found = readRun(state, run);
    if (!found.problem) return { state, found };
  }
  return null;
}

// The pull requests of the run `found` whose merge on a judge's verdict the merge guard took from the run's budget at
// merge time (takeWaivedMerge): its `waived` rows.
const takenMerges = (found) => new Set(found.rows.filter((row) => row?.event === 'waived' && Number.isInteger(row.pr)).map((row) => row.pr));

// How many pull requests the project run `run` merged, other than `pr`, on a judge's verdict: those the merge guard took
// from the budget at merge time (takenMerges), and its ledger's merged results whose review record, read in `project`,
// holds a `waive` that stands for the head its outcome names, the head that merged (waiverFor); or null when the run's
// ledger cannot be read. The ledger is read through `home`, the main checkout, and its config, or given as `found`. It
// stops counting at WAIVED_MERGES, and `pastDeadline()` is asked before each record read: past it, the count throws
// OutOfTime.
export function waivedMerges({ project, home = project, config, run, pr, pastDeadline = () => false, mark = null, found = runLedger({ project: home, config, run, mark }) }) {
  if (!found) return null;
  const { owner, name } = found.init.repository;
  const taken = takenMerges(found);
  taken.delete(pr);
  const merged = new Set(found.rows.filter((row) => row?.event === 'result' && row.status === 'merged' && Number.isInteger(row.pr) && row.pr !== pr && !taken.has(row.pr)).map((row) => row.pr));
  let count = taken.size;
  for (const n of merged) {
    if (count >= WAIVED_MERGES) break;
    if (pastDeadline()) throw new OutOfTime();
    const record = readLocalState(project, n, `${owner}/${name}`);
    if (typeof record?.outcome?.head === 'string' && waiverFor(record, record.outcome.head, 'round_cap') !== null) count += 1;
  }
  return count;
}

// Why the run's budget keeps a verdict from standing for `pr`, or null. `run` is runOf's answer; `home` and `config`
// the main checkout and its config, which name the ledger's state folders; `mark` the asking session's unattended mark
// (runLedger); `pastDeadline` the hook's clock.
export function budgetProblem({ project, home = project, config, run, pr, mark = null, pastDeadline = () => false }) {
  if (run === undefined) return null;
  if (run === null) return 'this session\'s unattended mark names a project run that cannot be read, so the run\'s waived merges cannot be counted';
  let spent;
  try {
    spent = waivedMerges({ project, home, config, run, pr, mark, pastDeadline });
  } catch (error) {
    if (error instanceof OutOfTime) return 'the hook ran out of time counting the project run\'s waived merges';
    spent = null;
  }
  if (spent === null) return `the ledger of project run ${shown(run, PASS_NAME, 'named')} cannot be read, so its waived merges cannot be counted`;
  return spent >= WAIVED_MERGES ? `project run ${run} merged ${spent} pull requests on a judge's verdict already, its most (${WAIVED_MERGES}): park the issue for the Human` : null;
}

// Takes pull request `pr`'s merge at `head` on a judge's verdict from the budget of project run `run`, at merge time, under
// the run's ledger lock: the budget is counted again under the lock (waivedMerges), and, below WAIVED_MERGES, a `waived`
// row is written for `pr`, unless one is there already. So the sessions of parallel issues, each of which counted the
// budget before its merge, never pass it together. Returns why the merge may not take it, or null. The lock is waited
// on at most `waitMs`; a lock it cannot take, a ledger it cannot read or write, and a count past `pastDeadline()` refuse.
export function takeWaivedMerge({ project, home = project, config, run, pr, head, pastDeadline = () => false, waitMs = 1000, now = Date.now() }) {
  const place = runAt({ project: home, config, run });
  if (!place) return `the ledger of project run ${shown(run, PASS_NAME, 'named')} cannot be read, so its waived merges cannot be counted`;
  let answer;
  try {
    answer = appendToRun(place.state, run, (found) => {
      if (takenMerges(found).has(pr)) return { rows: [] };
      const spent = waivedMerges({ project, home, config, run, pr, pastDeadline, found });
      if (spent >= WAIVED_MERGES) return { problem: `project run ${run} merged ${spent} pull requests on a judge's verdict already, its most (${WAIVED_MERGES}): park the issue for the Human` };
      return { rows: [{ event: 'waived', pr, head, at: new Date(now).toISOString() }] };
    }, { waitMs });
  } catch (error) {
    if (error instanceof OutOfTime) return 'the hook ran out of time counting the project run\'s waived merges';
    return `the ledger of project run ${run} could not be locked or written to take this merge from its budget of waived merges (${String(error?.message ?? error).split('\n')[0]}); try the merge again`;
  }
  return answer.problem ?? null;
}

// Why no verdict may be recorded for `head`, for runWaive's error and the gate's.
export function notWaivable(state, head, pr) {
  const sha7 = String(head).slice(0, 7);
  const owing = owed(state);
  if (owing.length) return `${owing.length} review ${owing.length === 1 ? 'entry is' : 'entries are'} still owed on #${pr}: a verdict never covers an owed review`;
  const outcome = state.outcome ?? null;
  if (!outcome) return `the review record of #${pr} holds no outcome: run \`aidrian pr review ${pr}\` first`;
  const prior = String(outcome.head).slice(0, 7);
  if (sameCommit(outcome.head, head)) return `the review of head ${sha7} is ${outcome.status}: a verdict covers only round_limit on the current head`;
  return `the last review step covered ${prior}, not head ${sha7}: a verdict covers only round_limit on the current head, so run \`aidrian pr review ${pr}\` on it`;
}

// The verdict that stands for a merge of `head` under `kind`: the last entry of `state.waivers` for that head and kind,
// when it says waive and was given at or after the outcome, as the Human's answer must be; else null. A later refuse
// for the same head withdraws an earlier waive. An outcome or entry whose time cannot be read lets none stand.
export function waiverFor(state, head, kind) {
  const entries = (Array.isArray(state?.waivers) ? state.waivers : []).filter((entry) => entry && sameCommit(entry.head, head) && entry.kind === kind);
  const last = entries.at(-1) ?? null;
  if (last?.verdict !== 'waive') return null;
  const since = Date.parse(state.outcome?.at ?? '');
  const at = Date.parse(last.at ?? '');
  return !Number.isNaN(since) && !Number.isNaN(at) && at >= since ? last : null;
}

// The forge methods the waiver calls, each under the one `deadline` (a Date.now() value): a call gets the time left, at
// most its own cap, is stopped with SIGKILL at it, and none begins at or after the deadline. `make(options)` builds the
// forge facade for one call's options, forgeFor's at the project root unless a test passes its own.
// The facade's [RAN_OUT] says whether one of its calls threw OutOfTime: a reader that wraps the error in its own, as the
// policy reads do (pr-auto-merge.mjs branchText), keeps no class, and this still tells the deadline from a failure.
export const RAN_OUT = Symbol('ran out of time');

// Whether `error`, or an error it wraps, is a read stopped at its time limit, by its code: the forge's (github-cli.mjs
// runGh) and git's (spawnSync's `error`) alike, whichever limit stopped it, its own cap or the hook's deadline. The one
// test of a timeout: the clock after a failure never says why the read failed.
export function timedOut(error) {
  for (let at = error, depth = 0; at && depth < 5; at = at.cause, depth += 1) if (at.code === 'ETIMEDOUT') return true;
  return false;
}

export function budgetedForge(make, deadline, now = Date.now) {
  let ranOut = false;
  const outOfTime = (message, cause) => {
    ranOut = true;
    return new OutOfTime(message, cause === undefined ? undefined : { cause });
  };
  const call = (name, cap) => (...args) => {
    // Whole milliseconds: execFileSync refuses a fractional timeout, and `startedAt` (performance.timeOrigin) is one.
    const left = Math.floor(deadline - now());
    if (left <= 0) throw outOfTime(`no time left in the hook to read ${name}`);
    try {
      return make({ timeoutMs: Math.min(cap, left), killSignal: 'SIGKILL' })[name](...args);
    } catch (error) {
      // A read the forge stopped at its limit (timedOut) ran out of time, at its own cap as at the deadline: the same
      // text, as a deadline's throw. Any other failure stays one, whenever it came.
      if (timedOut(error)) throw outOfTime(error?.message ?? String(error), error);
      throw error;
    }
  };
  return {
    get [RAN_OUT]() {
      return ranOut;
    },
    change: call('change', VIEW_TIMEOUT_MS), repository: call('repository', READ_TIMEOUT_MS), contents: call('contents', READ_TIMEOUT_MS),
    // The head's compare with its base, and its git tree, which the policy-file lift reads (pr-auto-merge.mjs
    // headPolicyProblem).
    compare: call('compare', READ_TIMEOUT_MS), tree: call('tree', READ_TIMEOUT_MS),
    // Every changed file with a rename's old path, and the head and base after it (pr-auto-merge.mjs wholeFiles), only
    // when the review trail lists a rename. The list, which carries each file's patch, may take as long as a view.
    compareFiles: call('compareFiles', VIEW_TIMEOUT_MS), pull: call('pull', READ_TIMEOUT_MS),
    // The merge guard's trust read for a session no Human attends (merge-review.mjs), one GraphQL call, as long as a view.
    reviewTrail: call('reviewTrail', VIEW_TIMEOUT_MS),
    // The follow-up issue full autonomy's stand-in at the round cap names, and its comment when the review trail's first
    // page of comments does not hold it (round-cap-filed.mjs guardFiled).
    issue: call('issue', READ_TIMEOUT_MS), comment: call('comment', READ_TIMEOUT_MS),
    // What an issue that files a security finding may hold (security-filed.mjs fixedIssue).
    visibility: call('visibility', READ_TIMEOUT_MS),
  };
}

// Whether both switches let a verdict stand: { on, reason: null | 'local' | 'team' | 'unread', refusing, why }. The team
// value is read at the default branch and at `base` on GitHub, through `forge`; `prefix` is the project's folder from the
// top of the repository (null: unknown, so unread). Any failed read is `unread`, and keeps it off, and so is a pointer
// file on either branch that does not read strictly (pr-auto-merge.mjs pointerProblem), which `why` names with its
// branch, however the default folder reads there. A machine switch left unset follows the team's `solo` from the same
// reads, once the default branch's local ref says so too and the local file is no tracked one (config-local.mjs
// machineSwitch). `localSolo` is that local answer when the caller read it already, inside its own deadline, as the
// merge guard does (readWaiver); null reads it here, for a command.
// `policies`, branchPolicies' answer the caller read already (from a review trail, or for auto-merge's own team check),
// is taken as it is, and then nothing is read from the forge here.
export function waiverGate({ project, forge, repo, host, base, prefix, localSolo = null, memo = null, policies = null }) {
  const local = project.localUnattendedWaiver;
  const notIn = { on: false, reason: 'local', refusing: [], why: `this machine has not opted in (github.unattendedWaiver in ${project.switchFile ?? project.paths.local})` };
  if (local !== 'on' && local !== 'unset') return notIn;
  if (!repo || !host || !base || prefix === null) return { on: false, reason: 'unread', refusing: [], why: 'the pull request\'s repository, host, base, or the project\'s folder could not be read' };
  if (!policies) {
    try {
      policies = branchPolicies(forge, { repo, host, base }, prefix);
    } catch (error) {
      return { on: false, reason: 'unread', refusing: [], why: error.message };
    }
  }
  // The merge guard's trust check for a session no Human attends reuses them (merge-review.mjs unattendedProblem).
  if (memo) memo.policies = { key: `${repo}|${base}|${prefix}`, value: policies };
  const pointer = pointerProblem(policies, base);
  if (pointer) return { on: false, reason: 'unread', refusing: [], why: `the team's github.unattendedWaiver could not be read (${pointer})` };
  const refusing = refusingBranches(policies, base, 'unattendedWaiver');
  // A config.json that does not parse reads as the defaults: the read failed, and that is never the team's refusal.
  if (refusing.length && policies.unread) return { on: false, reason: 'unread', refusing, why: `the team's github.unattendedWaiver could not be read (${policies.unread})` };
  const allow = refusing.length === 0;
  const machine = allow ? machineSwitch(local, () => soloOn(policies, base) && (localSolo ?? localRefSolo(project)), project, localSolo ?? undefined) : local;
  const { effective, reason } = resolveUnattendedWaiver({ unattendedWaiver: { allow } }, machine);
  const why = reason === 'team' ? `the team does not allow it (github.unattendedWaiver.allow on ${repo} ${refusing.join(' and ')})` : reason === 'local' ? notIn.why : null;
  return { on: effective, reason, refusing, why };
}

// The denial's note when the gate threw: out of the hook's time (OutOfTime), or any other failure of the check.
const UNREAD_NOTE = ', and the team\'s github.unattendedWaiver could not be read in time';
const FAILED_NOTE = ', and the check of the team\'s github.unattendedWaiver failed';

// The key of a review trail kept in the merge guard's `memo`, so merge trust reads it only when the waiver did not.
export const trailKey = (repo, host, pr, prefix) => `${String(repo).toLowerCase()}|${String(host).toLowerCase()}|${pr}|${prefix}`;

// What the merge guard makes of a verdict for a denial it is about to give: { allow, note, route }. Asked only after the
// Human's answer did not waive it. Nothing is read, from the network or git, unless the record holds an outcome with
// nothing owed and this machine's switch is on, or is unset and may follow the team's `solo`: then git is read first,
// once, every read bounded to the time left (in-force.mjs boundedReads), and the network only when the default branch's
// local ref commits solo and the local file is untracked; a read that fails or runs out of time is no solo. `named`: the merge names its head (`--match-head-commit`, `sha=`, the MCP
// `sha`), the only merge a verdict counts for, since gh would otherwise merge whatever head the branch has by then.
// `view` is the guard's earlier view, null when it made none. `forge` is budgetedForge's `make`, the test seam;
// `startedAt` when the hook's process started, by `now`, the one clock for every merge of one command. `memo`, when given,
// keeps the review trail and the policies the gate read, for the merge guard's trust check. `shared`, when given, is the
// merge's snapshot full autonomy's stand-in read first (round-cap-filed.mjs guardFiled): its start check, git's solo
// answer, its view, and its review trail, each taken as it is and not read again.
// The forge reads, after the view: the review trail, one GraphQL call, which gives both branches' policy files (only a
// pointer to another folder reads them over REST too) and the review bot's verdict, and, when it lists a rename, the
// rename's old path (wholeTrail). With the gate on, a verdict stands
// only when capProblem passes and the bot passed exactly the head (merge-trust.mjs botProblem).
// Any throw, from a read or the clock, is a denial: the hook's own catch would let the merge run. A deadline's throw,
// told by its class (OutOfTime), never its text, says the read ran out of time; any other says the check failed.
export function guardWaiver(args) {
  const spent = {};
  try {
    return readWaiver(args, spent);
  } catch (error) {
    return { allow: false, note: error instanceof OutOfTime || spent.reads?.[RAN_OUT] ? UNREAD_NOTE : FAILED_NOTE, route: '' };
  }
}

function readWaiver({ project, state, pr, head, named = false, repo = null, view = null, forge = null, startedAt, now = Date.now, memo = null, destination = null, unattended = false, shared = null }, spent = {}) {
  const none = { allow: false, note: '', route: '' };
  const local = project.localUnattendedWaiver;
  if ((local !== 'on' && local !== 'unset') || !state?.outcome || owed(state).length) return none;
  const kind = waiverKind(state, head);
  if (kind === null) return none;
  const deadline = startedAt + WAIVER_DEADLINE_MS;
  // An unset switch may follow the team's `solo` only when the default branch's local ref commits it and git tracks no
  // local file: every git read that needs, done once here, before the start check, and each held to the deadline. Else
  // nothing is read from the network, and a read that fails says nothing of a switch this machine never turned on.
  let localSolo = null;
  if (local === 'unset') {
    localSolo = typeof shared?.localSolo === 'boolean' ? shared.localSolo : null;
    if (localSolo === null) {
      const git = boundedReads(deadline, now);
      try {
        localSolo = localRefSolo(project, git) && mayFollowTeamDefault(project, git());
      } catch {
        localSolo = false;
      }
      if (shared) shared.localSolo = localSolo;
    }
    if (!localSolo) return none;
  }
  const unread = local === 'on' ? { ...none, note: UNREAD_NOTE } : none;
  // A read that threw: out of time only for a deadline's throw (OutOfTime), else the check failed.
  const failed = local === 'on' ? { ...none, note: FAILED_NOTE } : none;
  const lost = (error) => (error instanceof OutOfTime || spent.reads?.[RAN_OUT] ? unread : failed);
  // The one start check, before the first forge read: every one follows it.
  if (!startOpen(shared, startedAt, now)) return unread;
  const reads = budgetedForge(forge ?? ((options) => forgeFor(project.root, options)), deadline, now);
  spent.reads = reads;
  let seen = view?.baseRefName && view?.url ? view : (shared?.view ?? null);
  if (!seen) {
    try {
      seen = reads.change(String(pr), VIEW_FIELDS, { repo: destination ? `${destination.host}/${destination.repo}` : repo });
    } catch (error) {
      return lost(error);
    }
  }
  const base = typeof seen?.baseRefName === 'string' && seen.baseRefName !== '' ? seen.baseRefName : null;
  const at = typeof seen?.url === 'string' ? pullUrl(seen.url) : null;
  // The host as gh takes it from the URL (remotes.mjs pullUrl), which every later read names.
  const host = at?.host ?? (typeof seen?.url === 'string' ? hostOf(seen.url) : null);
  const home = typeof seen?.url === 'string' ? repoName(seen.url) : null;
  if (!base || !host || !home) return failed;
  // The pull request gh found must be the one the merge names, on its host, in its repository, by its number.
  if (destination && (!at || at.host !== destination.host || `${at.owner}/${at.name}`.toLowerCase() !== destination.repo || at.number !== destination.number)) {
    return { ...none, route: ` A judge's verdict cannot stand for this head: gh found ${seen.url}, not the pull request the merge names, https://${destination.host}/${destination.repo}/pull/${destination.number}.` };
  }
  const rest = Math.floor(deadline - now());
  // Git's own result, so its timeout's code says why a failed read failed (timedOut), as knownPrefix's null cannot.
  const asked = rest > 0 ? readPrefix(project.root, { timeout: Math.min(READ_TIMEOUT_MS, rest) }) : null;
  const prefix = asked?.status === 0 ? asked.stdout.trim() : null;
  if (prefix === null) return asked === null || timedOut(asked.error) ? unread : failed;
  // One read gives both branches' policy files and the review bot's verdict: the review trail, which merge trust reads
  // too (merge-review.mjs unattendedProblem takes it from `memo`). Only a pointer to another folder reads the policies
  // over REST as well.
  let trail;
  let policies;
  try {
    trail = shared?.trail?.key === trailKey(home, host, pr, prefix) ? shared.trail.value : reads.reviewTrail(home, pr, { host, paths: trailPaths(prefix) });
  } catch (error) {
    return lost(error);
  }
  // The policy is the base's on the trail, the read merge trust judges: a view's base a retarget has since moved is not.
  const moved = baseMovedProblem(trail, base);
  if (moved) return { ...none, route: ` A judge's verdict cannot stand for this head: ${moved}.` };
  try {
    policies = trailPolicies(trail, { repo: home, base }, prefix) ?? branchPolicies(reads, { repo: home, host, base }, prefix);
  } catch (error) {
    return lost(error);
  }
  if (memo) memo.trail = { key: trailKey(home, host, pr, prefix), value: trail };
  const gate = waiverGate({ project, forge: reads, repo: home, host, base, prefix, localSolo, memo, policies });
  // With the policies read, the only `unread` left is a pointer file that does not read strictly, whose refusal names
  // its branch: the denial carries it, whether the machine's switch is on or follows solo.
  if (gate.reason === 'unread') return gate.why ? { ...none, route: ` A judge's verdict cannot stand for this head: ${gate.why}.` } : unread;
  if (!gate.on) return none;
  // A session no Human attends merges only a pull request it names with its host and repository, so a verdict stands
  // only for that one: gh resolves a bare owner/name on whichever host it is signed in to, and the reads above may have
  // gone there. Nothing is allowed, and the hint names no host from them.
  if (unattended && !destination) {
    return { ...none, route: ` A judge's verdict stands only for a merge that names its host and repository in its own words: merge with \`${mergeHint({ pr, head })}\`.` };
  }
  // A verdict never stands in for the review bot, and never lifts what else stopped the review or a sign-off the Human
  // owes: each is read before the verdict, so the denial says why none can stand. The sign-off store and the run's
  // ledger and records are read only with time left in the hook.
  const cannot = (why) => ({ ...none, route: ` A judge's verdict cannot stand for this head: ${why}.` });
  // Past the deadline only: a read that ends on it, as budgetedForge's last may, is in time.
  const late = () => now() > deadline;
  const bot = botProblem(trail, head, policies.policy.github.reviewer);
  if (bot) return cannot(`it never stands in for the review bot, and ${bot}`);
  const cap = capProblem(state, head);
  if (cap) return cannot(cap);
  if (late()) return unread;
  // A list that cannot be judged is refused itself: the sign-offs it would fall back to may all be there already.
  const listed = wholeTrail(reads, trail, { repo: home, host, number: pr });
  // A file list a read could not finish because it was stopped is out of time, not a list to refuse on: the list says
  // so itself (wholeTrail's `filesTimedOut`), kept with it when full autonomy's check read it first on another facade.
  if (listed.filesProblem) return listed.filesTimedOut ? unread : cannot(listed.filesProblem);
  const owes = signoffOwed({ state, head, trail: listed, policies, prefix, repo: home, pr });
  if (owes) return cannot(owes);
  // A session of a project run is held to the run's budget of waived merges (`memo.run`), its ledger read through the
  // main checkout and its config (`memo.home`, merge-review.mjs check), as the guard reads the run's pinned repository.
  if (late()) return unread;
  const main = memo?.home ?? project;
  const budget = memo && memo.run !== undefined ? budgetProblem({ project, home: main, config: loadConfig(main).config, run: memo.run, pr, pastDeadline: late }) : null;
  if (budget) return cannot(budget);
  const verdict = waiverFor(state, head, kind);
  if (verdict && named) {
    // A verdict stands only for the judge the recording session's dispatch log shows it dispatched, as auto-merge's does:
    // a session that skips auto-merge cannot merge on a verdict it recorded with no judge.
    if (late()) return unread;
    const unseen = judgeProblem({ project, config: loadConfig(project).config, state, entry: verdict });
    if (unseen) return cannot(unseen);
    // A session of a project run takes the merge from the run's budget under the ledger's lock, so parallel issues never
    // spend more than it holds between them, and only once the merge guard's every other check passed: `take()`, which
    // the guard calls last (merge-review.mjs takeWaived), gives why the budget refuses, or null once it is taken.
    if (memo && memo.run !== undefined) {
      const take = () => {
        if (late()) return 'the hook ran out of time to take this merge from the project run\'s budget of waived merges';
        return takeWaivedMerge({ project, home: main, config: loadConfig(main).config, run: memo.run, pr, head, pastDeadline: late, waitMs: Math.max(0, Math.min(1000, Math.floor(deadline - now()))) });
      };
      return { allow: true, note: '', route: '', take };
    }
    return { allow: true, note: '', route: '' };
  }
  if (verdict) {
    return { ...none, route: ` A judge's recorded verdict waives this head, but only for a merge that names it: merge with \`${mergeHint({ where: `${host}/${home}`, pr, head })}\`, or, in a session a Human attends, give the merge tool its \`sha\`.` };
  }
  return {
    ...none,
    route: ` Or, under the unattended waiver this repository allows (github.unattendedWaiver), a run with no Human present reads \`waiver\` in the JSON of \`aidrian pr review ${pr} --repo ${home}\`, and only when it says a judge may rule runs the one judge its \`dispatch\` names, as the pr-review-loop skill's references/review-plan.md § At the cap: a judge's waiver says, then records that judge's verdict with \`aidrian pr extend ${pr} --verdict land|stop --reason "<evidence>" --head ${head} --judge <agent id> --repo ${home}\`, and on \`land\` merges naming that head.`,
  };
}

// What to run after a recorded verdict, naming the pull request by its URL in `repo` (`owner/name`) on `host`, each a
// placeholder when unknown, so the merge acts on that repository whatever the checkout's default, as a session no Human
// attends must.
export const verdictNext = (entry, pr, local, repo = null, host = null) => (entry.verdict === 'waive'
  ? `merge with \`${mergeHint({ where: repo ? `${host ?? '<host>'}/${repoName(repo) ?? repo}` : null, pr, head: entry.head })}\`: the merge guard accepts this verdict only while github.unattendedWaiver.allow is true on the base and default branches and the switch is on in ${local}`
  : 'the guard stands: the Human merges, or answers the merge guard\'s question with "Merge with the findings filed"');

// The CLI body. It reads and writes the record where the review step does: this machine's state folder and, unless the
// base branch's `review.record` is "local", the pull request's summary comment. The entries owed on this machine are
// merged in first, as the review step does, so a newer record from the comment never hides one; and when this machine's
// record changes before the write, nothing is written. `deps.forge` replaces the forge (change, conversationComments,
// postComment, editComment, viewer), `deps.repo` the pull request's repository, and `deps.env` the environment, in tests.
// That repository is resolved once, from a lookup of the pull request on the forge (review-gate.mjs forgeRepo), never
// origin in its place: a lookup that fails exits 3 with nothing written (VERDICT_UNREAD). Every forge read, the record,
// and the printed `next` use that one value, so in a fork checkout a verdict never lands on, or merges, the other
// repository's pull request of the same number.
export async function runWaive(args, project, config, deps = {}) {
  const url = urlRef(args[0]);
  if (url !== null && !args.includes('--gate')) {
    // Fixed text: nothing the URL holds reaches the message.
    console.error('aidrian pr waive: a verdict takes the pull request\'s number, not a URL; `aidrian pr waive <n>` reads the number in gh\'s default repository; for another repository, a dispatched judge\'s verdict is recorded with `aidrian pr extend <n> --verdict land|stop --reason "<evidence>" --head <sha> --judge <agent id> --repo OWNER/NAME`.');
    return USAGE;
  }
  const opts = parseWaive(args);
  if (opts.gate) return (await import('./waiver-stand.mjs')).runWaiveGate(opts, project, { config, ...(deps.forge ? { forge: deps.forge } : {}), ...(deps.gate ?? {}) });
  const machine = project.localUnattendedWaiver;
  const switchOff = () => new Error(`this machine's github.unattendedWaiver is not on in ${project.switchFile ?? project.paths.local}, so the merge guard would not take a waive verdict; --verdict refuse is still recorded`);
  if (opts.verdict === 'waive' && machine !== 'on' && machine !== 'unset') throw switchOff();
  const forge = deps.forge ?? forgeFor(project.root);
  const repo = deps.repo ?? forgeRepo(opts.pr, forge);
  if (!repo) {
    console.error(`aidrian pr waive: ${unreadRepo(opts.pr)}`);
    return VERDICT_UNREAD;
  }
  // The record is read only from the state.dir the pull request's base branch commits, so a verdict needs that base.
  let base = null;
  try {
    base = forge.change(String(opts.pr), 'baseRefName', { repo })?.baseRefName ?? null;
  } catch {}
  if (!base) throw new Error('cannot read the pull request\'s base branch: the review record is read from the state.dir it commits');
  const { committed } = holdToBase(project, config, { repo, base });
  const onPr = committed.review.record !== 'local';
  let comments = [];
  if (onPr) {
    try {
      comments = forge.conversationComments(repo, opts.pr);
    } catch {}
  }
  const local = readLocalState(project, opts.pr, repo);
  const record = readRecord(project, opts.pr, comments, repo, () => readReading(forge, repo, opts.pr));
  if (record.held !== undefined) throw new Error(heldMessage(opts.pr, record.held, record.why, record.finding));
  const { state } = record;
  state.pending = mergePending(local?.pending, state.pending);
  let current = null;
  let viewed = null;
  try {
    viewed = forge.change(String(opts.pr), 'number,headRefOid,url', { repo });
    current = viewed?.headRefOid ?? null;
  } catch {}
  if (typeof current !== 'string' || !SHA_REF.test(current)) throw new Error('cannot read the pull request\'s head: a verdict binds to one head');
  const head = opts.head ?? current;
  if (!sameCommit(head, current)) throw new Error(`the pull request's head is ${current.slice(0, 7)}, not ${head.slice(0, 7)}: the verdict binds to the current head`);
  // An unset switch follows the team's `solo`, read at the base on the forge as the guard reads it.
  if (opts.verdict === 'waive' && machineSwitch(machine, () => viewSolo(project, { baseRefName: base, url: viewed?.url }, { forge }), project) !== 'on') throw switchOff();
  const entry = appendVerdict(state, { project, config, pr: opts.pr, head: current, verdict: opts.verdict, reason: opts.reason, judge: opts.judge, env: deps.env ?? process.env });
  writeLocalState(project, state, { repo, decide: unchangedReview(opts.pr, undefined,
    `the review record of #${opts.pr} changed while the verdict was recorded: run again`) });
  const summaryError = onPr ? publishState(state, { comments: () => comments, post: (body) => forge.postComment(repo, opts.pr, body), edit: (id, body) => forge.editComment(repo, id, body), viewer: () => forge.viewer() }, `waiver ${opts.verdict}`, postContext({ forge, repo, n: opts.pr, project, configs: [committed, config], env: deps.env ?? process.env })) : null;
  console.log(JSON.stringify({ status: 'recorded', pr: opts.pr, waiver: entry, next: verdictNext(entry, opts.pr, project.switchFile ?? project.paths.local, repo, typeof viewed?.url === 'string' ? hostOf(viewed.url) : null), ...(summaryError ? { summary_error: summaryError } : {}) }, null, 2));
  return 0;
}

// A command that records a judge's verdict takes the pull request's number alone: a URL could name a repository other
// than the one its reads resolve (forgeRepo), so it is refused as a usage error, exit USAGE. `urlRef` gives the number a
// pull request URL names, or null for anything else.
export const USAGE = 2;
export const urlRef = (ref) => (typeof ref === 'string' && !/^#?\d+$/u.test(ref) ? /\/pull\/(\d+)/u.exec(ref)?.[1] ?? null : null);

// The exit of a command that records a judge's verdict when the forge cannot name the pull request's repository, and
// why: the verdict would otherwise go to origin's pull request of that number.
export const VERDICT_UNREAD = 3;
export const unreadRepo = (pr) => `cannot read pull request #${pr} on the forge, so its repository cannot be told: nothing is recorded, since origin's pull request of that number may be another one. Run it again once gh can read it`;

// A verdict the session recorded with no `--judge` carries NO_JUDGE (publish.mjs, where the posted copy's rule for the
// field is), the words that say no judge ruled it. The field held the recording agent's own name before, which every
// host but Claude Code gives as nothing, so a verdict a dispatched judge really did rule was recorded `"unknown"`, and
// a reader of the record, or of the summary comment, where the judge's id is withheld (publish.mjs postedCopy), could
// not tell it from one a session wrote for itself (lesson a1369973). Only a `refuse` reaches it: a refusal needs no
// judge, since it only ever leaves the guard standing, and a later one withdraws an earlier waive.
//
// Why a `waive` with no `--judge` is refused outright, before anything is written: the merge guard and auto-merge take a
// verdict only for the judge the recording session's dispatch log shows (judgeProblem), so such a verdict could never
// lift the denial it is for, and the record would hold a waive whose judge no reader can name. The gate exists to prove
// a judge ruled, so a verdict that proves nothing is no verdict.
export const UNJUDGED_WAIVE = 'a waive verdict needs --judge with the agent id the host returned for the judge this session dispatched: the merge guard takes a verdict only for a judge the dispatch log shows, so one recorded with no judge could never lift its denial';

// Appends a judge's verdict for `head` to `state.waivers` and returns the entry: the one writer of a waiver, for
// `aidrian pr waive --verdict` and `aidrian pr extend --verdict land|stop --judge`. Throws, writing nothing, when no
// verdict may cover `head` (waiverKind, notWaivable), when a `waive` names no judge at all (UNJUDGED_WAIVE), or when
// `judge`, the judge's agent id, has no dispatch of this session's in the dispatch log between the cap and now
// (judgeDispatch). The entry keeps the judge's id with this session's, so auto-merge and the merge guard can find that
// dispatch again, and names the judge by the agent type of that very dispatch, never by anything the caller passed.
export function appendVerdict(state, { project, config, pr, head, verdict, reason, judge = null, env = process.env }) {
  const kind = waiverKind(state, head);
  if (kind === null) throw new Error(notWaivable(state, head, pr));
  if (judge === null && verdict === 'waive') throw new Error(UNJUDGED_WAIVE);
  const identity = sessionIdentity(env);
  const named = judge === null ? {} : { judge_id: judge, session: identity.session ?? null };
  const entry = { head, kind, verdict, reason, judge: NO_JUDGE, ...named, at: new Date().toISOString() };
  if (judge !== null) {
    const found = judgeDispatch({ project, config, state, entry });
    if (found.problem) throw new Error(found.problem);
    entry.judge = found.row.agent_type;
  }
  state.waivers = [...(Array.isArray(state.waivers) ? state.waivers : []), entry];
  return entry;
}
