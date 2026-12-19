// Who may run each `aidrian project` command of a project run, as the hooks and the command both read it from the run's
// ledger (lib/project-run.mjs) and the continuation store (lib/handoff-markers.mjs). lib/project-run-gate.mjs starts the
// sessions and records what they did; this file only reads, so a hook loads it without the gate's forge and git reads.
//   - The driver: the session that ran init, until custody moves. Custody moves to a continuation only when the driver's
//     start record (`started-<driver>`) names it, is dated, by its field and its file, after the ledger row that made the
//     driver, and holds the sha256 of a brief the driver's own session recorded with `aidrian project handoff` after that
//     row. A slug or a name never moves it. The gate appends a `driver` row when the continuation first acts.
//   - An issue's session: the session a `start` row names, and every continuation of it, read through the start records
//     of each, at most BACKGROUND_HOPS + 1 sessions; only one of them records the issue's result.
// scripts/hook-agent-gates.mjs asks projectCommandDenial before every Bash call that names `aidrian project`, with the
// host's own session id, and scripts/hook-stop.mjs asks resultHoldReason when a session stops.

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { projectRuleReason } from './agent-gates.mjs';
import { attemptOf, systemReal } from './attempt-clone.mjs';
import { bashCall, opaqueTexts } from './config-guard.mjs';
import { machineSwitch } from './config-local.mjs';
import { loadConfig } from './config.mjs';
import { PastDeadline } from './deadline.mjs';
import { DROP_FILE } from './drop-file.mjs';
import { BACKGROUND_HOPS, baseBranchConfig } from './handoff-continue.mjs';
import { PROJECT_SUB, PROJECT_SUBCOMMANDS, PROJECT_WORD, stateFolders } from './handoff-guard.mjs';
import { lookStarted, openStore, readStartedDated, SESSION_ID } from './handoff-markers.mjs';
import { isWithin, resolvedPath } from './fs.mjs';
import { indexFilesIn } from './index-edits.mjs';
import { detectHost, opaqueShellCommand } from './hosts/index.mjs';
import { findProject } from './project.mjs';
import { activeRuns, attemptBranches, attendedProblem, haltOf, ISSUE_KEY, issueBranch, readRun, RUN_ID, runPlace, starterOf } from './project-run.mjs';
import { aidrianArgs, walkCommands } from './shell-lex.mjs';
import { driverAfter, droveRun, endedIn, runDriver } from './run-driver.mjs';
import { marksNaming, readUnattendedMark } from './unattended-mark.mjs';

const DAY = 24 * 60 * 60 * 1000;
// How far back a start record of an issue's chain is read: the window of a chain floor.
export const FLOOR_WINDOW = 30 * DAY;
// The most attempts of an issue that count, whatever any config says: an attempt a usage or rate limit ended does not
// (spentAttempts), since the run's own cap on pauses, LIMIT_WAITS, bounds those.
export const ISSUE_ATTEMPTS = 3;
// The most pauses on a usage or rate limit one run waits out (lib/project-limit.mjs); the next limit halts it.
export const LIMIT_WAITS = 24;
// The highest attempt number a start row may carry: every attempt that counts, and one per pause besides.
export const ATTEMPT_CEILING = ISSUE_ATTEMPTS + LIMIT_WAITS;
// Every `aidrian project` subcommand, today's and those a later step adds: a command that names one is the run's.
export const SUBCOMMANDS = PROJECT_SUBCOMMANDS;
// The subcommands a subagent may run.
const SUBAGENT_MAY = new Set(['next']);
// What a start row records of its start: a session held to its floor, one whose launch is unknown, one that could not be
// held, or a start that ran nothing, or stopped what it ran, and gave its attempt back (`void`). The gate writes each
// start ahead, as `uncertain` with `pending: true`, before the host starts anything, then once more when it knows.
export const START_OUTCOMES = Object.freeze(['started', 'uncertain', 'unheld', 'void']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

const isSession = (value) => typeof value === 'string' && SESSION_ID.test(value);
// The time of a row's `at`, or NaN when it is not a timestamp as toISOString writes it.
export const timeOf = (row) => (typeof row?.at === 'string' && ISO.test(row.at) ? Date.parse(row.at) : Number.NaN);

// The driver of the run `found` (readRun) holds: { session, since }, the session and when the row that made it driver
// was written: the init row, or the latest `driver` row that moved custody from the driver before it.
export const driverOf = (found) => driverAfter(found.init, found.rows);

// Whether `project` has a project run under way: a run that has not ended (project-run.mjs activeRuns) in any state
// folder its runs may be kept in (handoff-guard.mjs stateFolders, which takes `base`, the hook call's baseReader, and
// `home`, a test's), a folder of runs that cannot be read, or a live unattended or pending mark that names one of its
// checkouts (unattended-mark.mjs marksNaming). While one is, the agent gate hook holds every subagent to the main
// checkout's host paths (handoff-guard.mjs mainCheckoutWriteDenial); a project with no run is not held. With
// `untilEnd`, it reads the ledgers alone, never a mark, and a run counts until its ledger records its end
// (activeRuns), as the transcript guard asks it (lib/transcript-guard.mjs): custody may move until then.
export function projectRunActive(project, config, { base, home, untilEnd = false } = {}) {
  for (const state of stateFolders(project, config, { lazy: true, ...(base ? { base } : {}), ...(home ? { home } : {}) })) {
    if (activeRuns(state, { untilEnd }).length > 0) return true;
  }
  return !untilEnd && marksNaming(project.checkouts ?? [], home ? { home } : {});
}

// The hold predicates (run-driver.mjs): which run `session` is held as the driver of, from its driver mark alone.
export { driverHold, drivesRun, endedIn, runDriver } from './run-driver.mjs';

// The authority rule for a driver's WRITES, for a guard that lets a run's driver do what no other session may: the run
// `session` drives by its driver mark (runDriver, naming a run, its project, and its state folder), whose ledger, read
// there, names `session` as its current driver (driverOf) and records no end. { run, project, state, found }, or null.
// runDriver alone only holds a session; it never grants.
export function currentDriver(session, options = {}) {
  const driver = runDriver(session, options);
  if (!driver?.run || !driver.project || !driver.state) return null;
  const found = readRun(driver.state, driver.run);
  if (found.problem || endedIn(found) || driverOf(found).session !== session) return null;
  return { run: driver.run, project: driver.project, state: driver.state, found };
}

// Whether the member of a chain, { id, session }, is the session `session`: its full id, or, when only the id the host
// printed is known, a session id that starts with it.
export const isMember = (member, session) => isSession(session)
  && (member.session === session || member.id === session || (member.session === null && typeof member.id === 'string' && session.startsWith(member.id)));

// Where the host continued the driver of the run `found` under a new id, as { id, at }, when it recorded that after the
// row that made the driver (`capabilities.continuedIn`), else null. It grants nothing: it strands the run, so the
// session it names, when a person attends it, may take custody with `aidrian project resume` (project-run-gate.mjs).
export function hostContinued(found, { env = process.env, home } = {}) {
  const read = detectHost({ env }).capabilities?.continuedIn;
  if (typeof read !== 'function') return null;
  const driver = driverOf(found);
  let moved = null;
  try {
    moved = read({ session: driver.session, cwd: found.init.main, env, ...(home ? { home } : {}) });
  } catch {
    return null;
  }
  return moved && isSession(moved.id) && moved.at > driver.since ? moved : null;
}

// The custody of the run `found` for `session`: { role: 'driver', driver } when it is the driver; { role: 'successor',
// driver, sha256 } when custody may move to it (the header's rule); else { problem }. `store` is the run's continuation
// store.
export function custody({ found, store, session, now = Date.now(), env }) {
  const driver = driverOf(found);
  if (!isSession(session)) return { problem: 'this host tells the command no session id, so the run cannot tell whether this session is its driver' };
  if (session === driver.session) return { role: 'driver', driver };
  const moved = env ? hostContinued(found, { env }) : null;
  const not = moved
    ? `this session is not the driver of the run ${found.init.run}, ${driver.session}, which the host continued as ${moved.id}: custody moves only through \`aidrian project resume ${found.init.run}\`, from a session a person attends that never drove the run, such as ${moved.id}, or, where the team set projectRun.fullAuto, \`aidrian project resume ${found.init.run} --custody\` from ${moved.id} itself`
    : `this session is not the driver of the run ${found.init.run}, ${driver.session}`;
  const dated = store.refused ? null : readStartedDated(store, driver.session, { now });
  const record = dated?.record;
  if (!record || record.project || !isMember({ id: record.id, session: record.session }, session)) return { problem: `${not}, and no start record of the driver names it as the session the driver handed the run to` };
  if (!(record.at > driver.since && dated.mtimeMs > driver.since)) return { problem: `${not}, and the driver's start record that names it is older than the row that made the driver` };
  const handed = found.rows.some((row) => row.event === 'handoff' && row.session === driver.session && row.sha256 === record.sha256 && timeOf(row) > driver.since);
  if (!handed) return { problem: `${not}, and the driver recorded no handoff of the brief that started it with \`aidrian project handoff\`` };
  return { role: 'successor', driver, sha256: record.sha256 };
}

// Why `session` may not run `aidrian project resume` on the run `found`, or null: it drives the run, drove it once (the
// init row's session, or one a `driver` row named), or is the continuation custody would move to. Only another attended
// session, or the Human's own shell, lifts a halt. The session the host continued the driver as (hostContinued, read
// with `env`) passes here, since its resume takes custody, but its resume never lifts a halt (project-run-gate.mjs
// resumeRun): the halt waits for another attended session or the Human's shell.
export function resumerProblem({ found, store, session, now = Date.now(), env }) {
  if (!isSession(session)) return null;
  const members = new Set([found.init.session, ...found.rows.filter((row) => row.event === 'driver').flatMap((row) => [row.session, row.from])]);
  if (members.has(session)) return `this session drives the run ${found.init.run}, or did, and a halt is lifted by another session a person attends, or by the Human's own shell`;
  const held = custody({ found, store, session, now, ...(env ? { env } : {}) });
  if (held.role) return `this session is the run ${found.init.run}'s ${held.role}, and a halt is lifted by another session a person attends, or by the Human's own shell`;
  return null;
}

// The options `aidrian project resume` takes, which the command (project-run-cli.mjs) and the hook both read with
// resumeWords, so the two never read its words apart.
export const RESUME_OPTIONS = Object.freeze({ project: { type: 'string' }, custody: { type: 'boolean' } });

// The words after `aidrian project resume`, as { run, custody, project }, or null when node's parser refuses them, as
// for an unknown option or `--custody=false`, when an option comes twice, or when they name no single run.
export function resumeWords(args) {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, strict: true, tokens: true, options: RESUME_OPTIONS });
  } catch {
    return null;
  }
  const named = parsed.tokens.filter((token) => token.kind === 'option').map((token) => token.name);
  if (new Set(named).size !== named.length || parsed.positionals.length !== 1) return null;
  return { run: parsed.positionals[0], custody: parsed.values.custody === true, project: parsed.values.project ?? null };
}

// Why `session` may not take custody of the run `found` with `aidrian project resume RUN --custody` under the team's
// projectRun.fullAuto, which waives the attended check for it alone, or null. Only the session the host's own record
// names as the driver's continuation (hostContinued) takes it this way, on a run that has not ended, while no pending
// or issue mark holds it, and only when it never drove the run and is not the continuation custody would move to
// (resumerProblem). The team's switch is the caller's to read: the hook reads the local base ref, the command both reads.
export function custodyWaiverProblem({ found, store, session, env = process.env, home, now = Date.now() }) {
  if (endedIn(found)) return `the run ${found.init.run} ended`;
  const moved = hostContinued(found, { env, ...(home ? { home } : {}) });
  if (moved?.id !== session) return `the host recorded no continuation of the run ${found.init.run}'s driver as this session`;
  let mark;
  try {
    mark = readUnattendedMark(session, { env, now, ...(home ? { home } : {}) });
  } catch {
    mark = { root: null };
  }
  if (mark && (mark.pending || mark.root === null || mark.issue !== undefined)) return 'this session\'s unattended mark names an issue of a project run, is pending, or cannot be read, and only a run\'s driver takes its custody';
  return resumerProblem({ found, store, session, now, env });
}

// Whether the base branch's config.json, as this checkout's git holds it, sets projectRun.fullAuto: the hook's half of
// the team's switch, which only lets a call reach the command, which reads the forge too (project-run-gate.mjs teamPolicy).
const localFullAuto = (project) => {
  const base = baseBranchConfig(project, 'projectRun.fullAuto');
  return !base.why && base.config.projectRun?.fullAuto === true;
};

// Why this checkout does not let a background continuation start a project run, or null: the base branch's config.json, as
// its git holds it, allows full autonomy (`autonomy.full.allow`) and sets `session.handoff.mode` to "auto", and this
// machine's `autonomy.full` is on, or unset under that config's `solo`. As with localFullAuto, it only lets the call
// reach the command, which asks this first and then the forge (project-unattended-start.mjs), so it is never the last word.
export function localStartProblem(project) {
  const base = baseBranchConfig(project, 'autonomy.full.allow');
  if (base.why) return base.why;
  if (base.config.autonomy?.full?.allow !== true) return 'the base branch\'s config.json does not set autonomy.full.allow to true';
  if (base.config.session?.handoff?.mode !== 'auto') return 'the base branch\'s config.json does not set session.handoff.mode to "auto"';
  if (machineSwitch(project.localFullAutonomy, base.config.solo === true, project) !== 'on') return `this machine has not opted in (autonomy.full in ${project.paths.local})`;
  return null;
}

// The real path of the attempt folder a confined session works in, for the session whose unattended mark `mark` names
// the run and issue: the folder of the drop the issue's latest start row names, started or written ahead, in a state folder of `project`
// (handoff-guard.mjs stateFolders, with `base` and `home`), or null. The agent gate hook lets that session write only
// there of the runs folder (handoff-guard.mjs projectRunWriteDenial).
export function ownAttemptFolder(project, config, mark, { base, home } = {}) {
  if (!mark?.project || !mark?.issue || !RUN_ID.test(mark.project)) return null;
  for (const running of runningStarts(project, config, mark, { base, home })) {
    const folder = attemptFolderOf(running, mark);
    if (folder) return folder;
  }
  return null;
}

// The latest start of the issue the unattended mark `mark` names, in each state folder of `project` (handoff-guard.mjs
// stateFolders, with `base` and `home`) whose run the mark names runs that issue, as { state, found, start }: started,
// or written ahead, which counts as soon as it is, since the session works before the gate settles the row.
function* runningStarts(project, config, mark, { base, home } = {}) {
  for (const state of stateFolders(project, config, { lazy: true, ...(base ? { base } : {}), ...(home ? { home } : {}) })) {
    const found = readRun(state, mark.project);
    if (found.problem || found.states.get(mark.issue)?.state !== 'running') continue;
    const start = startsOf(found, mark.issue).at(-1);
    if (start && ['started', 'uncertain'].includes(start.outcome)) yield { state, found, start };
  }
}

// The real path of the attempt folder a start of runningStarts made, by the drop folder its row names, or null when that
// is no attempt folder of the run.
function attemptFolderOf({ state, start }, mark) {
  if (typeof start.drop !== 'string') return null;
  const folder = resolvedPath(path.dirname(start.drop));
  const runs = resolvedPath(path.join(state, 'runs', mark.project, 'attempts'));
  return folder && runs && path.dirname(folder) === runs ? folder : null;
}

// The attempt (attempt-clone.mjs attemptOf) whose session a gate's pending mark `mark` starts, when a call in the folder
// `cwd` is that session's: the folder must be there, as the system resolves it, in the very clone the mark names as the
// folder it starts the session in. Null otherwise, so a session elsewhere the mark also holds is none.
function startingAttempt(mark, cwd) {
  if (mark?.pending !== true || typeof mark.cwd !== 'string' || typeof cwd !== 'string') return null;
  const at = attemptOf(cwd);
  const here = at ? systemReal(cwd) : null;
  return here && systemReal(mark.cwd) === at.work && isWithin(at.work, here) ? at : null;
}

// The mark that holds the session of a call in the folder `cwd`, whose unattended mark is `mark`: `mark` itself unless it
// is a gate's pending one. A host may tell the gate the new session's id only once that session works, so its first
// calls may come before its own mark does. For the session of the attempt the pending mark starts (startingAttempt), it
// is the mark the gate is about to file, { root, cwd, project, issue }, once the run's ledger proves the attempt: the
// issue runs, in a run with no halt, and its latest start is the row written ahead of the launch, not settled yet, that
// made this attempt's folder. The agent gate hook then holds the session as it does from its own mark on, to its
// attempt's folders, its branch, and the files named for its issue. Otherwise it is `reread()`, the session's mark read
// once more: the gate files a session's own mark before it settles the row, so a start that settled since `mark` was
// read left one. Anything it cannot read leaves the pending mark's hold. Only PastDeadline is thrown.
export function markInStart(mark, cwd, { reread, home } = {}) {
  if (mark?.pending !== true) return mark;
  const at = startingAttempt(mark, cwd);
  if (!at || typeof mark.root !== 'string') return mark;
  const own = { root: mark.root, cwd: mark.cwd, project: at.run, issue: at.key };
  try {
    const project = findProject(mark.root);
    if (!project) return mark;
    for (const running of runningStarts(project, loadConfig(project).config, own, { home })) {
      if (running.start.pending === true && haltOf(running.found) === null && attemptFolderOf(running, own) === resolvedPath(at.folder)) return own;
    }
    return reread() ?? mark;
  } catch (error) {
    if (error instanceof PastDeadline) throw error;
    return mark;
  }
}

// The issue a session works, for the session whose unattended mark `mark` names the run and issue: { key, branch,
// pushUrl, overlay }, the branch the issue's latest start names (project-run.mjs issueBranch), the URL its latest start pinned its clone's origin
// to push to (null when the start recorded none), and the branch head its clone took the base branch's copies of the
// host files over (lib/project-start.mjs prepareAttempt), from which no push may change one (null when none), with
// `policyFiles`, the policy files the gate resolved then, and `startLoaded`, what the start hook loaded then, when the row keeps it whole,
// none of which such a push may change either, and `indexFiles`, when the start gave any, the knowledge
// index files such a push may change (index-edits.mjs), and `repository`, the one the run pinned, { host, owner, name }, while the issue runs and its latest start row was written ahead or
// started, in a state folder of `project` (as ownAttemptFolder reads it), or null. The agent gate hook lets that session
// push only that branch (lib/issue-forge-guard.mjs), and write by hand only the files named for its issue or branch in
// the plans, tmp, and dispatch folders (lib/unattended-write.mjs).
export function ownIssue(project, config, mark, { base, home } = {}) {
  if (!mark?.project || !mark?.issue || !RUN_ID.test(mark.project)) return null;
  for (const { found, start } of runningStarts(project, config, mark, { base, home })) {
    const branch = issueBranch(found, mark.issue);
    const pushUrl = typeof start.pushUrl === 'string' && start.pushUrl !== '' ? start.pushUrl : null;
    const overlay = typeof start.overlay === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u.test(start.overlay) ? start.overlay : null;
    // The write-ahead row of the same launch keeps the names the start's spelling rule held; a settling row does not. That
    // is the latest pending row of the attempt at or before the selected start: a launch given back, and started again
    // under the same number, wrote its own.
    const ahead = writeAheadOf(found, start) ?? start;
    const policyFiles = overlay && Array.isArray(ahead.policyFiles) ? ahead.policyFiles.filter((each) => typeof each === 'string') : [];
    const startLoaded = overlay ? startLoadedIn(ahead.startLoaded) : null;
    const indexFiles = overlay ? indexFilesIn(start.indexFiles) : [];
    if (typeof branch === 'string' && branch !== '') return { key: mark.issue, branch, repository: found.init.repository, pushUrl, overlay, policyFiles, ...(startLoaded ? { startLoaded } : {}), ...(indexFiles.length ? { indexFiles } : {}), ...slugsShared(found, mark.issue, branch) };
  }
  return null;
}

// What a start row keeps of what the start hook loads (project-run-gate.mjs startDocsAt): { docs, folder }, or null unless
// the folder and every doc are strings.
const startLoadedIn = (value) => (typeof value?.folder === 'string' && Array.isArray(value.docs) && value.docs.every((each) => typeof each === 'string')
  ? { docs: value.docs, folder: value.folder } : null);

// The latest write-ahead (`pending`) row of `start`'s issue and attempt at or before `start` in the run `found`, or null.
function writeAheadOf(found, start) {
  for (let at = found.rows.lastIndexOf(start); at >= 0; at -= 1) {
    const row = found.rows[at];
    if (isStartRow(row) && row.key === start.key && row.attempt === start.attempt && row.pending === true) return row;
  }
  return null;
}

// A branch as the files named for it spell it (pr-body.mjs bodyFilePath, a dispatch handoff): each `/` a `-`, in lower case.
export const branchSlug = (branch) => branch.replaceAll('/', '-').toLowerCase();

// Whether the dispatch handoff file named `name` is the issue `issue`'s (ownIssue), so its session may write it, by hand
// (lib/unattended-write.mjs) or through the subagent stop hook's delivery (lib/delivery-check.mjs): a `.json` file in
// the dispatch folder itself, `<branch>-<slice>-<agent>.json` for its own branch, whose spelling no other issue of the
// run shares (handoffShared). With no issue, none is.
export const ownsHandoff = (issue, name) => Boolean(issue) && !issue.handoffShared && /^[^/]+\.json$/u.test(name)
  && name.toLowerCase().startsWith(`${branchSlug(issue.branch)}-`);

// How the branch `branch` of issue `key` shares its spelling (branchSlug) with another issue's branch, planned or
// attempted, in the run `found`: `slugShared` when it is the same, so a body file named for it is neither issue's, and
// `handoffShared` also when either spelling is the other's and then `-` more, since a handoff
// `<branch>-<slice>-<agent>.json` names its branch only by that prefix. The guard grants such a file to neither issue.
function slugsShared(found, key, branch) {
  const own = branchSlug(branch);
  const others = found.snapshot.issues.filter((issue) => issue.key !== key)
    .flatMap((issue) => [issue.branch, ...attemptBranches(found, issue.key)]).filter((other) => typeof other === 'string').map(branchSlug);
  return {
    slugShared: others.includes(own),
    handoffShared: others.some((other) => other === own || other.startsWith(`${own}-`) || own.startsWith(`${other}-`)),
  };
}

// Whether `row` is a start row as the gate writes it.
export const isStartRow = (row) => row?.event === 'start' && typeof row.key === 'string' && ISSUE_KEY.test(row.key)
  && Number.isInteger(row.attempt) && row.attempt >= 1 && row.attempt <= ATTEMPT_CEILING && START_OUTCOMES.includes(row.outcome)
  && isSession(row.session) && Number.isFinite(timeOf(row)) && typeof row.cwd === 'string' && path.isAbsolute(row.cwd) && typeof row.name === 'string'
  && (row.outcome !== 'started' || (isSession(row.id) && (row.child === null || isSession(row.child))));

// The start rows of the run `found`, the latest of each issue's attempt, in the order each attempt was first written:
// the gate writes an attempt's row ahead of the start and once more after it, so each attempt counts once.
export function startRows(found) {
  const latest = new Map();
  for (const row of found.rows) if (isStartRow(row)) latest.set(`${row.key}#${row.attempt}`, row);
  return [...latest.values()];
}

// The start rows of issue `key`, one an attempt, in order.
export const startsOf = (found, key) => startRows(found).filter((row) => row.key === key);

// The attempts of issue `key` that count toward ISSUE_ATTEMPTS: each start not given back (`void`), but one a usage or
// rate limit ended (an `ended` row with reason `limit`).
export function spentAttempts(found, key) {
  const limited = new Set(found.rows.filter((row) => row.event === 'ended' && row.key === key && row.reason === 'limit').map((row) => row.attempt));
  return startsOf(found, key).filter((row) => row.outcome !== 'void' && !limited.has(row.attempt)).length;
}

// The latest start of issue `key` that held its session, or null.
export const latestStart = (found, key) => startsOf(found, key).filter((row) => row.outcome === 'started').at(-1) ?? null;

// The sessions of the issue's chain from the start row `start`: { chain, complete }, where `chain` is [{ id, session }],
// the started session first, then each continuation its start record names, read over FLOOR_WINDOW, at most
// BACKGROUND_HOPS + 1 sessions; `complete` is false when the chain may go on past what was read: the last one read has a
// start record still, or one may be there that cannot be read (startedOf). A session known only by the id the host
// printed is looked up by that prefix.
export function issueChain(store, start, { now = Date.now() } = {}) {
  const chain = [{ id: start.id, session: start.child ?? null }];
  if (store.refused) return { chain, complete: false };
  for (let hop = 0; hop <= BACKGROUND_HOPS; hop += 1) {
    const { value: record, unread } = startedOf(store, chain.at(-1), now);
    if (!record || record.project) return { chain, complete: !unread };
    if (hop === BACKGROUND_HOPS) return { chain, complete: false };
    chain.push({ id: record.id, session: record.session ?? null });
  }
  return { chain, complete: false };
}

// The start record of the chain member `member`, by its full id, or by the full id of the one session whose record's
// name starts with its printed id, as handoff-markers.mjs lookStarted gives it: { value, unread }. It is `unread` too
// when the store cannot be listed, or several records' names start with that id.
function startedOf(store, member, now) {
  const look = (session) => lookStarted(store, session, { now, window: FLOOR_WINDOW });
  const own = look(member.session ?? member.id);
  if (member.session || own.value || own.unread) return own;
  let names;
  try {
    names = readdirSync(store.dir);
  } catch (error) {
    return { value: null, unread: error?.code !== 'ENOENT' };
  }
  const full = names.map((name) => /^started-([\w-]{1,128})\.json$/u.exec(name)?.[1]).filter((id) => id !== undefined && id !== member.id && id.startsWith(member.id));
  return full.length === 1 ? look(full[0]) : { value: null, unread: full.length > 1 };
}

// Whether `session` is the newest session of the issue's chain, as issueChain read it: the last one, of a chain read to
// its end. A session that handed the work on is not.
const newest = ({ chain, complete }, session) => complete && isMember(chain.at(-1), session);

// Why `session` cannot be told to be the newest of a chain issueChain could not read to its end, or null: the chain was,
// or it names a later session, so `session` handed the work on.
const unreadChain = ({ chain, complete }, session) => (complete || chain.slice(0, -1).some((member) => isMember(member, session)) ? null
  : 'the start records of the issue\'s sessions could not all be read, so whether this session is the newest of the issue\'s chain cannot be told');

// Why `session` may not record the result of issue `key` of the run `found`, or null: the issue is not running, no start
// held a session for it, `session` is not the newest session of the chain of that start (issueChain), or its unattended
// mark names another run or issue.
export function resultAuthorProblem({ found, store, key, session, mark, now = Date.now() }) {
  if (typeof key !== 'string' || !ISSUE_KEY.test(key)) return `${JSON.stringify(key)} is not an issue key`;
  if (!found.snapshot.issues.some((issue) => issue.key === key)) return `the run ${found.init.run} holds no issue ${key}`;
  if (found.states.get(key)?.state !== 'running') return `the issue ${key} is not running in the run ${found.init.run}, so it has no result to record`;
  const start = latestStart(found, key);
  if (!start) return `no start of the issue ${key} held a session, so no session may record its result`;
  if (!isSession(session)) return 'this host tells the command no session id, so the run cannot tell whether this session works the issue';
  const { chain, complete } = issueChain(store, start, { now });
  // First: a session no read record names may still be a continuation.
  const unread = unreadChain({ chain, complete }, session);
  if (unread) return `${unread}, and only that one records the issue's result`;
  if (!chain.some((member) => isMember(member, session))) return `only the session the run started for the issue ${key}, ${start.child ?? start.id}, or a continuation of it, records its result`;
  if (!newest({ chain, complete }, session)) return `this session handed the issue's work on to a continuation, which records the issue's result: only the newest session of the issue's chain records it`;
  if (mark && (mark.project !== found.init.run || mark.issue !== key)) return `this session's unattended mark names ${mark.issue ? `the issue ${mark.issue} of the run ${mark.project}` : 'no issue of a project run'}, not the issue ${key} of the run ${found.init.run}`;
  return null;
}

// Why `session` may not act on the pull request of issue `key` of the run `found` with `aidrian project stop-action`
// (lib/project-stops.mjs), or null: only the newest session of the chain of the issue's latest start, while the issue
// runs, whose unattended mark, when it has one, names that run and issue. The driver does not: an issue's merge is its
// own session's.
export function stopActorProblem({ found, store, key, session, mark, now = Date.now() }) {
  if (typeof key !== 'string' || !ISSUE_KEY.test(key)) return `${JSON.stringify(key)} is not an issue key`;
  if (!found.snapshot.issues.some((issue) => issue.key === key)) return `the run ${found.init.run} holds no issue ${key}`;
  if (!isSession(session)) return 'this host tells the command no session id, so the run cannot tell whether this session works the issue';
  if (found.states.get(key)?.state !== 'running') return `the issue ${key} is not running in the run ${found.init.run}, so no session acts on its pull request`;
  const start = latestStart(found, key);
  if (!start) return `no start of the issue ${key} held a session, so no session acts on its pull request`;
  const read = issueChain(store, start, { now });
  const unread = unreadChain(read, session);
  if (unread) return `${unread}, and only that one acts on its pull request`;
  if (!newest(read, session)) return `only the newest session of the chain the run started for the issue ${key}, ${start.child ?? start.id}, acts on its pull request`;
  if (mark && (mark.project !== found.init.run || mark.issue !== key)) return `this session's unattended mark names ${mark.issue ? `the issue ${mark.issue} of the run ${mark.project}` : 'no issue of a project run'}, not the issue ${key} of the run ${found.init.run}`;
  return null;
}

// The continuation store of the run's state folder `state`, as the gate opens it.
export const runStore = (project, config, state) => openStore(state, { checkouts: project.checkouts, maxChain: config.session.handoff.maxChain });

// The plain words of an `aidrian project` command after its subcommand: { positionals, options, words, dynamic }, where
// `words` are every word's text, in order, and `dynamic` is true when a positional or an option's value is built from a
// variable or a substitution.
const VALUED = new Set(['--project', '--file', '--max-wait']);
function readRest(tokens) {
  const positionals = [];
  const options = {};
  const words = tokens.map((token) => token.text);
  let dynamic = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const [flag, attached] = token.text.startsWith('--') && token.text.includes('=') ? [token.text.slice(0, token.text.indexOf('=')), token.text.slice(token.text.indexOf('=') + 1)] : [token.text, null];
    if (!token.dynamic && VALUED.has(flag)) {
      const value = attached === null ? tokens[i + 1] : { text: attached, dynamic: token.dynamic };
      if (attached === null) i += 1;
      if (!value || value.dynamic) dynamic = true;
      else options[flag.slice(2)] = value.text;
    } else if (token.dynamic) dynamic = true;
    else if (!token.text.startsWith('-')) positionals.push(token.text);
  }
  return { positionals, options, words, dynamic };
}

// A subcommand word, and the word `project`, in a text no lexer reads, in any case: handoff-guard.mjs's.
const SUB_WORD = PROJECT_SUB;
// The programs that run their arguments as a command, which the lexer does not read as the command they run, and the
// shells that run a script file whose commands it never sees.
const RUNNERS = new Set(['xargs', 'npx', 'pnpx', 'bunx', 'find', 'parallel', 'watch', 'bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

// The length of the longest subcommand: a longer word only holds one.
const LONGEST_SUB = Math.max(...PROJECT_SUBCOMMANDS.map((sub) => sub.length));
// Whether plain `words` name `project` and, after it, a subcommand.
const namesProjectCommand = (words) => {
  const at = words.findIndex((word) => word.toLowerCase() === 'project');
  return at !== -1 && words.slice(at + 1).some((word) => SUB_WORD.test(word) && word.length <= LONGEST_SUB);
};

// The `aidrian project` commands a call runs, as [{ sub, rest, folder }], with `sub` null for a subcommand word built
// from a variable or a substitution (`aidrian project "$(echo init)"`, `aidrian project $A`), and whether it holds a
// form no hook can read as such a command: { calls, hidden }, where `hidden` names the form: a command word built from one whose later plain
// words name `project` and a subcommand (`$AIDRIAN project start`); a runner (RUNNERS) whose plain words do (`xargs
// aidrian project start`, `bash run.sh project start`); a shell fed text the lexer cannot read, or a command in a shell
// it cannot read (lib/hosts/index.mjs opaqueShellCommand), whose text does.
export function projectCalls(input) {
  const opaque = opaqueShellCommand(input);
  const command = opaque ?? (bashCall(input) ? input.tool_input?.command : null);
  if (typeof command !== 'string' || !/project/iu.test(command)) return { calls: [], hidden: null };
  if (opaque !== null) {
    const texts = opaqueTexts(opaque);
    const named = texts.some((text) => PROJECT_WORD.test(text) && SUB_WORD.test(text));
    return { calls: [], hidden: named ? 'a command in a shell the hooks cannot read that names `project` and a subcommand' : null };
  }
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const calls = [];
  let hidden = null;
  for (const { invocation, unread, folder } of walkCommands(command, cwd)) {
    if (unread !== undefined && new RegExp(String.raw`\bproject\b[^\n;|&]*${SUB_WORD.source}`, 'iu').test(unread)) hidden ??= 'a shell fed text the hooks cannot read that names `project` and a subcommand';
    const plain = invocation.args.filter((token) => !token.dynamic).map((token) => token.text);
    if (invocation.dynamic && namesProjectCommand(plain)) hidden ??= 'a command word built from a variable whose later words name `project` and a subcommand';
    if (RUNNERS.has(invocation.program) && namesProjectCommand(plain)) hidden ??= `\`${invocation.program}\`, which runs its arguments or a script as a command the hooks cannot read, naming \`project\` and a subcommand`;
    const words = aidrianArgs(invocation);
    if (!words || words[0]?.dynamic || words[0]?.text !== 'project') continue;
    const sub = words[1];
    if (!sub) continue;
    if (sub.dynamic) {
      calls.push({ sub: null, rest: null, folder: folder ?? cwd });
      continue;
    }
    calls.push({ sub: sub.text, rest: readRest(words.slice(2)), folder: folder ?? cwd });
  }
  return { calls, hidden };
}

// Why the call in `input` may not run an `aidrian project` command, or null: { match, reason }. A subagent runs only
// `next`. A subcommand word built from a variable is refused to every session; another hidden form (projectCalls) to a
// subagent and to a session `unattended()` says no Human attends.
// Every session's call is then authorized against the run's ledger by `input.session_id`, the host's own session id,
// which no variable of the command moves: `init` by starterOf, and `resume` and `decision` by attendedProblem, with the hook's payload; `start`, `wait`, and
// `handoff` only for the driver, or a continuation custody may move to; `result` only for a session of the issue's
// chain; `stop-action` only for that session's newest one (stopActorProblem). A call whose run, issue, or project folder
// is built from a variable is refused to all but `next` and
// `summary`. A run or project the hook cannot read lets the call run: the command reads the same files and refuses.
// `mark`, the session's unattended mark, names an issue session of a project run as that in the reason.
export function projectCommandDenial(input, { names: { human } }, { unattended = () => false, home, mark = null } = {}) {
  const { calls, hidden } = projectCalls(input);
  const subagent = typeof input.agent_id === 'string' && input.agent_id !== '';
  const deny = (match, why) => ({ match, reason: projectRuleReason(input, why, human, 'to run that project run command', { mark }) });
  if (hidden && (subagent || unattended())) return deny('hides an aidrian project command', `it runs ${hidden}, and the hooks authorize a project run's command only from its plain words`);
  for (const { sub, rest, folder } of calls) {
    // Plainly aidrian: no session needs a subcommand it cannot type.
    if (sub === null) return deny('hides an aidrian project subcommand', 'it runs `aidrian project` with a subcommand word after `project` built from a variable or a substitution, which the hooks cannot authorize');
    // A word the command does not take runs nothing, but a later step may give it meaning: only a rule lets it run.
    if (!SUBCOMMANDS.includes(sub)) {
      if (sub.startsWith('-')) continue;
      return deny(`runs aidrian project ${sub}`, `the hooks hold no rule for \`aidrian project ${sub}\`, a word the command does not take, and a project run's subcommand runs only under its rule`);
    }
    if (subagent && !SUBAGENT_MAY.has(sub)) return deny(`runs aidrian project ${sub}`, `\`aidrian project ${sub}\` acts for a project run's driver or issue session, and a subagent runs only \`aidrian project next\``);
    const rule = RULES[sub];
    if (!rule) return deny(`runs aidrian project ${sub}`, `the hooks hold no rule for \`aidrian project ${sub}\` yet, and a project run's subcommand runs only under its rule`);
    // A rule that lets every session run the command reads nothing of the project.
    if (rule === readOnly || rule === anySession) continue;
    if (rest.dynamic) return deny(`runs aidrian project ${sub}`, `\`aidrian project ${sub}\` names its run, issue, file, or project folder with a word built from a variable, which the hooks cannot authorize`);
    const why = authorize({ input, sub, rest, folder, home, rule });
    if (why) return deny(`runs aidrian project ${sub}`, why);
  }
  return null;
}

// The rule of each subcommand, which says why a session may not run it, or null. A subcommand of SUBCOMMANDS with no rule
// is refused (projectCommandDenial): a later step that adds one adds its rule here.
const readOnly = () => null;
// Any session: the command can only release the driver mark of the session it runs as, for a run whose folder does not
// exist, and never ends a run or writes a ledger (project-run-gate.mjs releaseMark). The hook reads the payload's session
// and the command its environment's, which a shell that carries another identity may name: run so, it can only lift that
// session's tracker hold on a run whose folder is gone, which no ledger could confirm anyway.
const anySession = () => null;
const driverOnly = ({ sub, found, store, session }) => {
  const held = custody({ found, store, session, env: process.env });
  return held.problem && `\`aidrian project ${sub}\` is the driver's, and ${held.problem}`;
};
const RULES = Object.freeze({
  next: readOnly,
  summary: readOnly,
  // Before the run exists: starterOf, with the hook's own payload and the local half of full autonomy.
  init: ({ input, session, project, config, state, home }) => {
    const { problem } = starterOf({ input, session, project, config, state, autonomy: () => localStartProblem(project), ...(home ? { home } : {}) });
    return problem && `\`aidrian project init\` makes this session a project run's driver, and ${problem}`;
  },
  // Lifts a halt: only an attended main session, by attendedProblem with the hook's own payload. The exact words
  // `aidrian project resume RUN --custody`, as resumeWords reads them, skip that check only for the session the host
  // continued the driver as, where the local base ref sets projectRun.fullAuto (custodyWaiverProblem); the command reads
  // the forge's half, and that form never lifts a halt.
  resume: ({ input, session, project, config, state, home, run, words }) => {
    const found = RUN_ID.test(run ?? '') ? readRun(state, run) : null;
    const read = found && !found.problem ? found : null;
    const store = read ? runStore(project, config, state) : null;
    const form = resumeWords(words ?? []);
    const waived = read && form?.custody === true && form.project === null && form.run === run && localFullAuto(project)
      && custodyWaiverProblem({ found: read, store, session, ...(home ? { home } : {}) }) === null;
    if (waived) return null;
    const problem = attendedProblem({ input, session, project, config, state, ...(home ? { home } : {}) });
    if (problem) return `\`aidrian project resume\` lifts a run's halt, which a person decides, and ${problem}`;
    const member = read ? resumerProblem({ found: read, store, session, env: process.env }) : null;
    return member && `\`aidrian project resume\` lifts a run's halt, which a person decides, and ${member}`;
  },
  start: driverOnly,
  wait: driverOnly,
  handoff: driverOnly,
  end: driverOnly,
  'release-mark': anySession,
  // The reports the run owes the tracker, and closing one: the driver's, as the tracker guard holds its writes to them.
  report: driverOnly,
  recorded: driverOnly,
  // Reads every check a start would make, and starts nothing.
  preflight: readOnly,
  // Prints a decision the Human recorded and, with --record or --forget, writes this machine's recorded-decision store:
  // only an attended main session, by attendedProblem with the hook's own payload, as resume, and never one that drove a
  // project run (droveRun), which may run on with no Human, as the sign-off store's writer is held. Every form alike.
  decision: ({ input, session, project, config, state, home }) => {
    const problem = attendedProblem({ input, session, project, config, state, ...(home ? { home } : {}) });
    if (problem) return `\`aidrian project decision\` records a decision the Human made, from an attended session only, and ${problem}`;
    return droveRun(session, home ? { home } : {}) ? '`aidrian project decision` records a decision the Human made, and this session drove a project run, which may run on with no Human; run it from another session the Human attends' : null;
  },
  // Proves the sandbox of the issue's own session from inside it (lib/project-confine.mjs): only the session the run
  // started for the issue, by its own mark, or, before the gate files that, by the pending mark that starts it in the
  // issue's clone, where the call runs.
  confine: ({ found, key, session, home, input }) => {
    let mark = null;
    try {
      mark = readUnattendedMark(session, home ? { home } : {});
    } catch {
      mark = { root: null };
    }
    const run = found.init.run;
    if (mark && !mark.pending && mark.project === run && mark.issue === key) return null;
    const at = startingAttempt(mark, input?.cwd);
    if (at?.run === run && at.key === key) return null;
    return `\`aidrian project confine\` proves the sandbox of the session the run started for the issue ${key}, and this session is not that one`;
  },
  result: ({ found, store, key, session, home }) => {
    let mark = null;
    try {
      mark = readUnattendedMark(session, home ? { home } : {});
    } catch {
      mark = { root: null };
    }
    const problem = resultAuthorProblem({ found, store, key, session, mark });
    return problem && `\`aidrian project result\` records the result of the issue's own session, and ${problem}`;
  },
  // Acts on the issue's pull request after its auto-merge stopped: the issue's own session only.
  'stop-action': ({ found, store, key, session, home }) => {
    let mark = null;
    try {
      mark = readUnattendedMark(session, home ? { home } : {});
    } catch {
      mark = { root: null };
    }
    const problem = stopActorProblem({ found, store, key, session, mark });
    return problem && `\`aidrian project stop-action\` acts on the pull request of an issue, for the issue's own session only, and ${problem}`;
  },
});
// The subcommands the hooks hold a rule for.
export const SUBCOMMAND_RULES = Object.freeze(Object.keys(RULES));

// Why the session of `input` may not run `aidrian project <sub>` with `rest`, from `folder`, under `rule`, or null.
function authorize({ input, sub, rest, folder, home, rule }) {
  const project = findProject(path.resolve(folder, rest.options.project ?? '.'));
  if (!project) return null;
  const { config } = loadConfig(project);
  const place = runPlace(project, config, home ? { home } : {});
  if (place.problem) return null;
  const session = input.session_id;
  if (sub === 'init' || sub === 'resume' || sub === 'decision') return rule({ input, session, project, config, state: place.state, home, run: rest.positionals[0], words: rest.words });
  const [run, key] = rest.positionals;
  if (typeof run !== 'string' || !RUN_ID.test(run)) return null;
  const found = readRun(place.state, run);
  if (found.problem) return null;
  return rule({ sub, found, store: runStore(project, config, place.state), key, session, home, input });
}

// The reason a session that works an issue of a project run is sent back once when it stops, or null: its unattended
// mark names a run and an issue (lib/unattended-mark.mjs), that issue still runs in the run's ledger, and the session is
// the newest session of the chain of its latest start (issueChain), so no result is recorded yet. Pure but for the reads of the mark, the
// run, and the store; anything it cannot read gives null, so a stop is never held on a guess. `home` is for a test.
export function resultHoldReason(input, { home, env = process.env } = {}) {
  try {
    const session = input.session_id;
    if (!isSession(session)) return null;
    const mark = readUnattendedMark(session, { env, ...(home ? { home } : {}) });
    if (!mark?.issue || !mark.project || !mark.root) return null;
    const project = findProject(mark.root);
    if (!project) return null;
    const { config } = loadConfig(project);
    const place = runPlace(project, config, { env, ...(home ? { home } : {}) });
    if (place.problem) return null;
    const found = readRun(place.state, mark.project);
    if (found.problem || found.states.get(mark.issue)?.state !== 'running') return null;
    const start = latestStart(found, mark.issue);
    if (!start) return null;
    // A confined session handed its result over in its drop folder, which the driver's wait takes in: it has recorded it.
    if (typeof start.drop === 'string' && existsSync(path.join(start.drop, DROP_FILE))) return null;
    // Only the newest session of the chain: one that handed the work on stops on purpose.
    if (!newest(issueChain(runStore(project, config, place.state), start), session)) return null;
    return `This session works the issue ${mark.issue} of the project run ${mark.project}, and it has not recorded the issue's result, which the run's driver waits on. ` +
      `Before stopping, commit the issue's work first, by path, then write the result as JSON to a file outside the state folder and run \`aidrian project result ${mark.project} ${mark.issue} --file <that file>\`: ` +
      'status merged, pr_open, parked, blocked, environment, or failed, the pull request number or null, any decisions the issue waits on, when the work stopped, why, and for environment, its cause. ' +
      'When the work can still go on, go on with it instead, and record the result when it ends.';
  } catch {
    return null;
  }
}
