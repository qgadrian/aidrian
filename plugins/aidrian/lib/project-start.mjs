// The parts of a project run's start (lib/project-run-gate.mjs startIssue) that say whether a host may start a
// session now, and where it starts it. A run never discards or rebuilds existing work unless a person asks, so no start
// cuts a branch over a branch or pull request that holds work: a later attempt goes on on the issue's branch, and a
// branch the run's ledger cannot account for parks the issue (prepareAttempt).
//   - hostStartProblem, accessProblem: a host whose start is unverified where the team has not allowed that, one whose
//     hooks are not trusted, a user the forge does not let push, or a session that could not push, reach the forge, or
//     would be let write a folder the gate guards. Each is a halt of the start, which records nothing.
//   - A halt: `start` exits 1 and its first line is `halt <cause>` (haltAnswer). A start whose proof failed also writes a
//     `halt` row (lib/project-run-gate.mjs), which only an attended `aidrian project resume` lifts.
//   - linkTripwire: a ledger, snapshot, continuation store file, unattended mark, or the repository's git config with a
//     second hard link, which a session could change through, halts the start.
//   - Every host's project start is confined (`capabilities.projectStart.confined`, as Codex and Claude Code declare it),
//     each to its own sandbox, and a host that is not halts the start (lib/project-run-gate.mjs). Its session works in a
//     fresh clone made for each attempt, never in a linked worktree: `runs/<run>/attempts/<issue>.<attempt>/` holds
//     `work/`, the clone, `git/`, its separate git folder, which borrows the main checkout's objects read-only through
//     alternates, `drop/`, where the session hands its result over (lib/project-result.mjs), and `cache/`, where its
//     package managers keep their caches (lib/project-registries.mjs). The branch comes from
//     the forge: the first attempt cuts it from the base tip, and a later one fetches it and goes on on it, with the base
//     tip's copies of the host files it changed when no review passed them. The main repository never fetches from the clone, the gate never runs git
//     in a clone a session had, and the driver removes an attempt's folder once its session ended (sweepAttempts),
//     unless it holds a commit the forge lacks, or the ledger cannot say its tree was left clean (lib/project-tree.mjs).
//     The session may also write the state work folders, plans, reviews, tmp, and dispatch, each a plain folder of the
//     user directly in the state folder that holds no guarded folder and lies in none.
//   - A later attempt's clone also holds the commits an attempt a limit ended made and never pushed, under a ref of their
//     own, for its session to take (lib/project-kept.mjs); each clone packs no object on its own (UNPACKED), so its
//     commits stay loose to read.
//   - Each attempt's clone commits unsigned (UNSIGNED, in its own config alone): the sandbox hides the user's signing
//     keys, so a commit the user's own config signs would fail after the work is done. commitProblem is the preflight's
//     probe that a commit works in a clone made so.
// Every git call goes through gateGit (lib/git.mjs).

import { appendFileSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { ATTEMPT_KEEP, attemptOf, GIT_PLACEHOLDERS, KEPT_FOLDERS, systemReal } from './attempt-clone.mjs';
import { isWithin, readSmallJson, resolvedPath } from './fs.mjs';
import { gateGit, WHOLE_TREE_BUFFER } from './git.mjs';
import { hostName, nestedPathspecs, UNKNOWN_HOST } from './hosts/index.mjs';
import { claimedSource, forgeToken, gitCredentialVars, keepTokenFiles, sessionToken, tokenDigest, tokenFiles, tokenRecordThere, tokenVars } from './project-token.mjs';
import { loadConfig } from './config.mjs';
import { keptCandidate, pinnedFolders, takeKept } from './project-kept.mjs';
import { fileCandidate, takeKeptFiles } from './project-kept-files.mjs';
import { ledgerKeep } from './project-tree.mjs';
import { findProject, stateRoot } from './project.mjs';
import { NPM_CONFIGS, SHELL_VAR_NAMES, varsProblem } from './project-registries.mjs';
import { DROP_FILE, plainFolderProblem } from './project-result.mjs';
import { appendToRun, pinnedRepository, runFolder, runsFolder } from './project-run.mjs';
import { recoveryBinding } from './project-recovery-choice.mjs';
import { recoveryBudget } from './project-kept-budget.mjs';
import { commitFiles, commitGitlinks, isGuarded, namedFiles, overlayGuarded } from './project-trust.mjs';
import { latestStart, ownAttemptFolder, startRows } from './project-run-guard.mjs';
import { decisionStoreFolders } from './project-decision-store.mjs';
import { signoffFolders } from './review/signoff-store.mjs';
import { archiveStops } from './stop-history.mjs';
import { safely } from './session-start-gate.mjs';
import { markFolders, readUnattendedMark } from './unattended-mark.mjs';
import { hostFileLinks, WORK_FOLDERS } from './unattended-write.mjs';

// The folders of the state folder a confined session may write besides its attempt's: the plans, reviews, and dispatch
// records an issue's work leaves, and its temporary files (unattended-write.mjs, which keeps the list).
export { WORK_FOLDERS };
// The verified values a start no live run has checked is not.
const CHECKED = new Set(['fixtures', 'live']);

// Whether the host's start `cap` is one no live run has checked: any `verified` but fixtures or live.
export const isUnverified = (cap) => !CHECKED.has(cap?.verified);

// The `unverified:` line an unverified host's every start prints, or none.
export const unverifiedNote = (cap) => (isUnverified(cap)
  ? [`unverified: this host's project start is checked on fixtures only (${cap.evidence ?? 'no live run'}); the team allows it through projectRun.unverifiedHosts`]
  : []);

// The answer of a start that halts: exit 1, `halt <cause>` first, then `note` and `lines`, and the cause on stderr with
// what lifts it. Nothing is recorded: a halt row is the caller's, for a failed proof.
export const haltAnswer = (cause, { note = [], lines = [], lift = 'fix it, then start again' } = {}) => ({
  exitCode: 1, out: [`halt ${cause}`, ...note, ...lines], err: [`aidrian project start: halt: ${cause}; ${lift}`],
});

export function missingProjectStart(host) {
  const reason = host === UNKNOWN_HOST ? 'no session host detected' : `${hostName(host)} does not support project sessions`;
  return `${reason} (capabilities.projectStart). Rerun aidrian project preflight on a host that supports confined project sessions.`;
}

// Why the host `cap` (capabilities.projectStart) may not start a session under the team's `policy`, or null: a start
// no live run has checked the base branch has not allowed through projectRun.unverifiedHosts, and a host whose hooks
// wait on a person's trust (`hookTrust`) that does not answer 'trusted', since every hold of an unattended session is a
// hook.
export function hostStartProblem(cap, policy, env) {
  if (isUnverified(cap) && policy.unverifiedHosts !== true) {
    return 'this host\'s project start is not verified on a live host, and the default branch\'s config.json, on the forge and as this checkout holds it, does not set projectRun.unverifiedHosts to true';
  }
  if (typeof cap.hookTrust !== 'function') return null;
  const trust = safely(() => cap.hookTrust(env));
  if (trust === 'trusted') return null;
  return `this host does not run the plugin's hooks unasked (its hook trust reads ${trust ?? 'unknown'}), and every hold of a session no Human attends is a hook: ${cap.trustStep ?? 'trust them in the host'}, then start again`;
}

// What stands between a session started now and pushing its branch: { halt } when the forge, asked through gh, does not
// let this user push to the pinned `repository`, or the host's `access({ env, home, guarded, pushUrl, platform,
// allowed, helpers, localBinding })` says its session could not push, reach the forge, or run as confined as it is meant to, or would
// be let write one of `guarded`; { refuse } when the forge cannot be asked now; null, or { pushUrl } when the host was
// asked. `main` is the main checkout, whose origin URL the attempt's clone takes (prepareAttempt), so it is the URL the
// session pushes to (`pushUrl`, which confinedRoom holds the clone to); `helpers` are the git credential helpers its
// config names; `platform` the operating system, `allowed` the base branch's projectRun.outsideSandbox, and
// `localBinding` its projectRun.localBinding, which lets the host's settings allow local binding too.
// On a host that hands its session the forge token (`forgeTokenEnv`), a start halts too when no source gives a token
// (lib/project-token.mjs: the keychain entry `keychain`, the machine's default entry, or the forge CLI's login), or when
// the forge, asked with that very token, does not let it push to the repository, or make the reads its session makes
// (tokenReadProblems: `reads`, a line each, which the halt joins); { pushUrl, token, reads, readNotes } then names its
// source `id`, its `source` label, and `notes`, never the token, which the session's SessionStart hook reads again from
// that one source, `reads` is empty, or missing for a forge with no such read, and `readNotes` the reads not verified.
// A read the forge could not answer, with none refused, is { refuse, retry: true, unanswered }: no halt.
// `holds(token)`, when given, is asked once the access passes, with the token the session gets, or null on a host that
// hands none, whose session keeps the forge CLI's own login, and its answer is the result's `holds`: the start asks
// what the forge holds that token to (project-forge-holds.mjs holdsProblem), so no other account's reads stand in.
export function accessProblem({ cap, forge, repository, env, home, guarded, main, platform = process.platform, allowed = [], localBinding = false, keychain = null, exec, holds = null }) {
  const pushed = pushAccess({ cap, forge, repository, env, home, guarded, main, platform, allowed, localBinding });
  const held = (answer, token) => (holds ? { ...answer, holds: holds(token) } : answer);
  if (!pushed?.pushUrl) return pushed;
  if (cap.forgeTokenEnv !== true) return held(pushed, null);
  const read = forgeToken({ forge, repository, keychain, platform, env, ...(exec ? { exec } : {}) });
  if (read.problem) return { halt: read.problem, token: { notes: read.notes } };
  const token = { id: read.id, source: read.source, notes: read.notes, digest: tokenDigest(read.token) };
  const denied = tokenPushProblem({ forge, repository, read });
  if (denied) return { halt: denied, token };
  const reads = tokenReadProblems({ forge, repository, read });
  if (reads === null) return held({ ...pushed, token }, read.token);
  // A refused read is reported whatever else the forge could not answer; with none, an unanswered read may pass later.
  const kept = { token, reads: reads.lines, readNotes: reads.notes, ...(reads.unanswered ? { unanswered: reads.unanswered } : {}) };
  if (reads.lines.length) return { halt: reads.lines.join('; '), ...kept };
  if (reads.unanswered) return { refuse: reads.unanswered, retry: true, ...kept };
  return held({ ...pushed, ...kept }, read.token);
}

// What the token `read` gave may not read of `repository` that an issue session reads, such as the reactions the review
// step reads and the check rollup `gh pr checks` reads, by the forge's own reads with that very token: { lines, notes,
// unanswered }, `lines` a line for each read refused, naming the permission to add, `notes` one for each read that
// could not be made here, and `unanswered` a line naming the reads the forge could not answer, whatever the reason,
// which says nothing of the token, or null. Null for a forge with no such read (`tokenReads`).
function tokenReadProblems({ forge, repository, read }) {
  if (typeof forge.tokenReads !== 'function') return null;
  const named = `${repository.host}/${repository.owner}/${repository.name}`;
  let answer;
  try {
    answer = forge.tokenReads(`${repository.owner}/${repository.name}`, { host: repository.host, token: read.token });
  } catch {
    answer = { unanswered: ['token'] };
  }
  const names = answer?.unanswered ?? [];
  const reads = names.length > 1 ? 'reads' : 'read';
  const unanswered = names.length ? `the forge could not answer the ${names.join(', ')} ${reads} of ${named} with the forge token from ${read.source}; start again` : null;
  const say = (each) => `the forge token from ${read.source} cannot ${each.what} (${each.why} for ${named}); give it the fine-grained permission ${each.permission}`;
  const notes = (answer?.unverified ?? []).map((each) => `whether the forge token from ${read.source} may ${each.what} is not verified: ${each.why}; it needs ${each.permission}`);
  return { lines: (answer?.missing ?? []).map(say), notes, unanswered };
}

// Why the token `read` gave may not push to `repository`, by the forge's push probe with that very token, or null.
function tokenPushProblem({ forge, repository, read }) {
  const named = `${repository.host}/${repository.owner}/${repository.name}`;
  let answer;
  try {
    answer = forge.tokenCanPush(`${repository.owner}/${repository.name}`, { host: repository.host, token: read.token });
  } catch (error) {
    return `whether the forge token from ${read.source} may push to ${named} cannot be told (${String(error?.message ?? error).split('\n')[0].slice(0, 200)}); start again`;
  }
  if (answer?.may === true) return null;
  return `the forge token from ${read.source} may not push to ${named}, as the forge's push probe with it answers (${answer?.why ?? 'no answer'}); give that source a token that may write the repository's contents`;
}

function pushAccess({ cap, forge, repository, env, home, guarded, main, platform, allowed, localBinding }) {
  const named = `${repository.host}/${repository.owner}/${repository.name}`;
  let view;
  try {
    view = forge.repository(`${repository.owner}/${repository.name}`, { host: repository.host });
  } catch (error) {
    return { refuse: `the forge cannot say now whether this user may push to ${named} (${String(error.message).split('\n')[0]}); start again` };
  }
  if (view?.permissions?.push !== true) return { halt: `the forge does not let this user push to ${named}` };
  if (typeof cap.access !== 'function') return null;
  const url = gateGit(['remote', 'get-url', 'origin'], main, { timeout: 30_000 });
  const pushUrl = url.status === 0 ? url.stdout.trim() : null;
  const listed = gateGit(['config', '--get-regexp', '^credential\\..*helper$'], main, { timeout: 30_000 });
  const helpers = listed.status === 0 ? listed.stdout.split('\n').filter(Boolean).map((line) => line.slice(line.indexOf(' ') + 1)) : [];
  // An access check that throws halts: a check the gate cannot run is no check passed.
  let host;
  try {
    host = cap.access({ env, home, guarded, pushUrl, platform, allowed, helpers, localBinding: localBinding === true });
  } catch (error) {
    host = `the host's access check failed (${String(error?.message ?? error).split('\n')[0]})`;
  }
  return host ? { halt: host } : { pushUrl };
}

// The folders no session no Human attends may be let write, as real paths: the main checkout's git folder, the state
// root, the mark folders, the sign-off store's (review/merge-trust.mjs), the recorded-decision store's
// (project-decision-store.mjs), and the runs folder of `state`.
export function guardedFolders({ main, state, env, home }) {
  const common = gateGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], main, { timeout: 30_000 });
  const folders = [common.status === 0 ? common.stdout.trim() : path.join(main, '.git'), stateRoot(env), ...markFolders({ env, home }), ...signoffFolders({ env, home }), ...decisionStoreFolders({ env, home }), runsFolder(state)];
  return [...new Set(folders.map((each) => resolvedPath(each) ?? path.resolve(each)))];
}

// The run log of issue `key`'s attempt `attempt`: `logs/<issue>.<attempt>.jsonl` in the run's folder.
export const runLogFile = (state, run, key, attempt) => path.join(runFolder(state, run), 'logs', `${key}.${attempt}.jsonl`);

// The run log of issue `key`'s attempt `attempt` (runLogFile), whose folder is made owner-only: { file } or { problem }.
export function runLog(state, run, key, attempt) {
  const file = runLogFile(state, run, key, attempt);
  const folder = path.dirname(file);
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  } catch (error) {
    return { problem: `the run's log folder ${folder} cannot be made (${error.code ?? 'no code'})` };
  }
  const plain = plainFolderProblem(folder);
  return plain ? { problem: plain } : { file };
}

// Why a file a session could change the run's state through has a second hard link, or null: the run's ledger and
// snapshot, each file of the continuation store `store`, each unattended mark, and the main checkout's git config. A
// link made elsewhere would let a write there land here.
export function linkTripwire({ state, run, store, env, home, main }) {
  const files = [path.join(runFolder(state, run), 'ledger.jsonl'), path.join(runFolder(state, run), 'snapshot.json')];
  const listing = (dir) => safely(() => readdirSync(dir).map((name) => path.join(dir, name))) ?? [];
  if (!store.refused) files.push(...listing(store.dir));
  for (const folder of markFolders({ env, home })) files.push(...listing(folder));
  const common = gateGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], main, { timeout: 30_000 });
  if (common.status === 0) files.push(path.join(common.stdout.trim(), 'config'));
  for (const file of files) {
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      continue;
    }
    if (stat.isFile() && stat.nlink > 1) return `${file} has ${stat.nlink} hard links, so a write through another of them would change it; remove the other links, then start again`;
  }
  return null;
}

// The folder of attempt `attempt` of issue `key` of the run `run` in `state`.
export const attemptFolder = (state, run, key, attempt) => path.join(runFolder(state, run), 'attempts', `${key}.${attempt}`);

// The folders product feedback keeps, which no confined session is ever granted, nor the state folder itself: its records
// and their diffs (`<state>/product-feedback`), the persona audits and their triage (`<state>/audits`), and the notes of
// moved state folders (`<state root>/feedback-folders`), each as a real path when it exists. A grant of any of them, or of
// a folder in one or holding one, would let a session forge a record the ready hold and the post rule trust.
export function feedbackHeld(state, { env }) {
  const base = resolvedPath(state) ?? path.resolve(state);
  const root = resolvedPath(stateRoot(env)) ?? path.resolve(stateRoot(env));
  return [path.join(base, 'product-feedback'), path.join(base, 'audits'), path.join(root, 'feedback-folders')].map((each) => resolvedPath(each) ?? each);
}

// The state work folders a confined session may write, each made owner-only when absent: { folders }, their real paths,
// or { problem } when one is not a plain folder of this user directly in the state folder's real path under its own
// name, or holds, or lies in, the runs folder, the handoffs folder, the decisions folder, a mark folder, a sign-off store folder, or a recorded-decision store folder, as a link
// `tmp -> runs` would, or is the state folder, or is, holds, or lies in a folder product feedback keeps (feedbackHeld).
// `names` is the test seam, WORK_FOLDERS.
export function stateWorkFolders(state, { env, home, names = WORK_FOLDERS }) {
  const base = resolvedPath(state);
  if (!base) return { problem: `the state folder ${state} cannot be resolved` };
  const guarded = [runsFolder(state), path.join(state, 'handoffs'), path.join(state, 'decisions'), ...markFolders({ env, home }), ...signoffFolders({ env, home }), ...decisionStoreFolders({ env, home })].map((each) => resolvedPath(each) ?? path.resolve(each));
  const held = feedbackHeld(state, { env });
  const folders = [];
  for (const name of names) {
    const dir = path.join(base, name);
    if (dir === base || held.some((each) => each === dir || isWithin(dir, each) || isWithin(each, dir))) return { problem: `the state work folder ${dir} is the state folder, or is, holds, or lies in a folder product feedback keeps, which no confined session is granted` };
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') return { problem: `the state work folder ${dir} cannot be made (${error.code ?? 'no code'})` };
    }
    const plain = plainFolderProblem(dir);
    if (plain) return { problem: `the state work folder ${plain}` };
    if (resolvedPath(dir) !== dir) return { problem: `the state work folder ${dir} does not resolve to itself` };
    if (guarded.some((each) => each === dir || isWithin(dir, each) || isWithin(each, dir))) return { problem: `the state work folder ${dir} holds, or lies in, a folder the run guards` };
    folders.push(dir);
  }
  return { folders };
}

// Why a project run cannot run `project`, or null: its folder lies below its repository's top. prepareAttempt clones the
// main checkout's project folder, which git does only for a repository's top, and the guards of a start take the clone's
// top for the folder its session works in, so `aidrian project init` refuses such a project before any run exists.
// git.mjs checkoutRoots trims its read and splits it by line, so the top and the main checkout it maps to could be wrong,
// and a run would record and clone a folder that is not the project's: a folder name that starts or ends with whitespace
// or holds a newline, in the root, the top, or the main checkout, refuses first. A project with no top (project.mjs
// openProject `top`) refuses next: git's roots read gave no answer it could parse, so its main checkout is unknown. A
// root equal to the top is that top, with no git call more: a trimmed top never equals a folder inside the real one. Any
// other root is asked once for git's own prefix from its checkout's top, `read(root)`, kept whole but for its one final
// newline: an empty prefix is the top, any other is below it, and a failed read or one with no final newline refuses,
// since whether a clone could be made is unknown.
export function belowTopProblem(project, read = (cwd) => gateGit(['rev-parse', '--show-prefix'], cwd)) {
  const root = resolvedPath(project.root) ?? project.root;
  const odd = [root, project.top, project.checkouts?.at(-1)].find((each) => typeof each === 'string' && each.split('/').some((part) => /^\s|\s$|\n/u.test(part)));
  if (odd !== undefined) return `the project's folder ${JSON.stringify(odd)} has a folder name that starts or ends with whitespace or holds a newline, which a project run does not support: rename or move that folder, then run init again`;
  if (!project.top) return `git's repository folders for the project at ${project.root} could not be read, so its main checkout is unknown; a project run needs a project in a git checkout, with no folder name on its path, or its main checkout's, that starts or ends with whitespace or holds a newline`;
  if (project.top === root) return null;
  const said = read(root);
  const out = said.status === 0 && typeof said.stdout === 'string' ? said.stdout : '';
  if (!out.endsWith('\n')) return `git cannot tell whether the project at ${project.root} lies at its repository's top (rev-parse --show-prefix: ${said.status === 0 ? 'no terminated line' : gitSaid(said)}), and a project run starts each issue in a clone of that top: run init from a project at the top of a repository git reads`;
  const prefix = out.slice(0, -1);
  if (prefix === '') return null;
  const top = path.resolve(root, ...prefix.replace(/\/$/u, '').split('/').map(() => '..'));
  return `the project at ${project.root} lies below its repository's top, ${top}, and a project run starts each issue in a clone of that top, so it runs only a project there: run init from a project at ${top}`;
}

// The fresh clone of attempt `attempt` of issue `key` for a confined host: { folder, work, git, drop, cache, branch,
// onForge, head, reviewed, overlay, kept }, or { problem }, { halt }, { retry }, or { park }, each of which leaves no
// attempt folder. `head` is the commit the forge's branch was at, or the tip it was cut from, which the start row records.
// `cache` is the owner-only folder its package managers' caches go to (project-registries.mjs cacheVars), which holds
// only npm's empty config files (NPM_CONFIGS) at first; it and `drop` each hold a read-only keep file (attempt-clone.mjs
// ATTEMPT_KEEP). Any folder the attempt had is removed first, as a start given back (`void`) leaves; but a number a `kept`
// row of the run `found` names refuses the start, wherever its folder went, since the clone of one may hold work found
// nowhere else, and a second clone of that number could never have a row of its own. The clone borrows the main
// checkout's objects read-only,
// takes origin's URL from the main checkout, which pushProblem checked, and checks out `branch`: from the base tip `tip`
// on the first attempt, or on a later one from the head the forge has, fetched and named by its commit. Its own config
// turns signing off (UNSIGNED) and git's own packing (UNPACKED); a clone whose commits would still sign (signingProblem)
// is { halt }.
// A later attempt whose head differs from the tip in a file `guards` takes, the host config and instruction files
// (project-trust.mjs isGuarded), the policy files the gate resolved, and what the start hook loads, and that the tip does not already hold, asks
// `reviewed(head, changed)`, `changed` every path the head changes from the tip: null keeps the branch's own files
// (`reviewed` is the head, which trustProblem compares the clone with); a reason gives the clone the tip's copies of
// those files instead (`overlay`: { sha, files, why }), which git is told to skip (skip-worktree) or, for one the branch
// deleted, to ignore (info/exclude), so no commit of the session takes them in; and a throw is { retry }. An overlay
// that cannot be made safely parks the issue: a link anywhere on such a path, which a write would follow, a path the
// base keeps as a link, a path or a folder on its path that is a file on one side and a folder on the other
// (overlayShapeProblem), and a base copy a committed ignore rule keeps stageable (baseCopyMarks).
// A head the tip already holds goes on from the tip. `recorded` is the commit the issue's branch was last recorded at:
// the head its latest start in this run found, or the one an earlier run that parked it recorded (project-run.mjs
// resumedIssues), which makes a first attempt a later one. Every attempt with one goes on only on a branch whose head on
// the forge is that commit or one after it, the work the run's sessions pushed. The branch is never left, reset, or cut
// over: a first attempt whose branch the forge has already, with no head recorded, and a recorded head the forge's
// branch does not hold, are { park: { branch, head, why } }, `head` the recorded one or null, as every park names it.
// A branch the forge no longer has is cut from the tip under the same name, as a first attempt's: deleting it is how a
// person asks for the issue to start over. `onForge` says whether the attempt goes on on the issue's branch as the forge
// has it. When the forge has the branch and it holds the recorded head, the clone also takes in the commits an ended
// attempt's kept clone holds over that head, under a ref alone, where its session may take them (project-kept.mjs):
// `kept` is that offer, or why the latest kept clone's are not offered, or null. Nothing else here reads them: the
// checkout, the review asked, and the base copies go by the forge's head. `spelled(paths)`, when given, says why a path of
// that head spells a name the harness holds another way, which refuses the start. `env` is the environment of its network calls.
export function prepareAttempt({ project, state, run, found, key, attempt, branch, recorded = null, tip, reviewed = () => 'no review was asked', guards = isGuarded, spelled = null, recovery, env }) {
  const folder = attemptFolder(state, run, key, attempt);
  const [work, gitFolder, drop, cache] = ['work', 'git', 'drop', 'cache'].map((name) => path.join(folder, name));
  const main = project.checkouts.at(-1);
  if (found.rows.some((row) => row.event === 'kept' && row.key === key && row.attempt === attempt)) {
    return { problem: `attempt ${attempt} of ${key} is kept for the run's life, as the run's ledger says: its clone may hold work the forge does not have, so no start of this run takes its number; recover the work from ${work}, or where that folder was moved, and start the issue in a new run` };
  }
  try {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    seedFolders(folder);
  } catch (error) {
    return { problem: `the attempt's folder ${folder} cannot be made (${error.code ?? 'no code'})` };
  }
  // A clone that could not be made leaves no folder: no start row names it for the sweep to remove.
  const remove = () => rmSync(folder, { recursive: true, force: true });
  const gone = (problem) => {
    remove();
    return { problem };
  };
  const park = (head, why) => {
    remove();
    return { park: { branch, head, why } };
  };
  // Every git call of the attempt runs under `env`, which `aidrian project` cleared of git's location variables once, at
  // its entry (git.mjs clearLocation).
  const git = (args, cwd = work, options = {}) => gateGit(args, cwd, { ...options, env });
  const failed = (what, result) => gone(`the attempt's clone could not be made (${what}: ${String(result.stderr ?? '').trim().split('\n').at(-1) || `exit ${result.status}`})`);
  const url = git(['remote', 'get-url', 'origin'], main, { timeout: 30_000 });
  if (url.status !== 0) return failed('origin', url);
  // No template: a template folder, from GIT_TEMPLATE_DIR or init.templateDir, could put a commondir or hooks in the git
  // folder. The hooks folder is made empty instead, so the sandbox's write denial has a path to hold.
  const cloned = git(['clone', '--quiet', ...UNPACKED.flatMap(([key, value]) => ['--config', `${key}=${value}`]), '--template=', '--shared', '--no-checkout', '--separate-git-dir', gitFolder, main, work], folder);
  if (cloned.status !== 0) return failed('clone', cloned);
  try {
    mkdirSync(path.join(gitFolder, 'hooks'), { mode: 0o700 });
  } catch (error) {
    return gone(`the attempt's clone could not be made (hooks: ${error.code ?? 'no code'})`);
  }
  const origin = git(['remote', 'set-url', 'origin', url.stdout.trim()]);
  if (origin.status !== 0) return failed('origin', origin);
  const unsigned = setUnsigned(work, env);
  if (unsigned) return failed('config', unsigned);
  let from = tip;
  // The commit the forge's branch is at, which the start row records for the next attempt's check.
  let onHead = null;
  let passed = null;
  let overlay = null;
  let kept = null;
  const listed = git(['ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${branch}`]);
  if (![0, 2].includes(listed.status)) return failed('ls-remote', listed);
  const binding = recoveryBinding(found, key, branch, attempt);
  const remote = listed.status === 2 ? { kind: 'absent' } : { kind: 'present', head: listed.stdout.trim().split(/\s/u)[0] };
  if (remote.kind === 'present' && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(remote.head)) return gone('the remote branch answer is malformed');
  // Persist a changed observation before a later fetch, review or overlay can refuse preparation.
  // Otherwise a branch that disappears again could revive an answer already seen to be stale.
  if (recovery) {
    try {
      const observed = recovery({ remote, binding, observeOnly: true });
      if (observed.problem) return gone(observed.problem);
    } catch (error) { return gone(`recovery observation refused: ${error.code ?? error.message}`); }
  }
  // A first attempt cuts the branch from the base tip: one the forge has already is work this run's ledger does not
  // account for, unless an earlier run parked the issue on it at a commit the branch still holds.
  const own = typeof recorded === 'string' ? recorded : null;
  const later = attempt > 1 || own !== null;
  if (!later && listed.status === 0) return park(null, `the forge has ${branch}, and the ledger records no head of it`);
  if (!later && listed.status !== 2) return failed('ls-remote', listed);
  if (later) {
    kept = keptCandidate({ found, key, branch, folderOf: (each) => attemptFolder(state, run, key, each), refs: cloneRefs });
    if (listed.status === 0) {
      const fetched = git(['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
      if (fetched.status !== 0) return failed('fetch', fetched);
      // The head by its commit: the review asked of it, the checkout, and the trust check all name that one commit.
      const head = git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`]);
      if (head.status !== 0) return failed('rev-parse', head);
      from = head.stdout.trim();
      onHead = from;
      remote.head = from;
      // Accepted lifecycle residual: a later preparation refusal can leave prior consent valid
      // if this fetched head differs from ls-remote and the remote returns to the original observation.
      // A path of the head that spells a name the harness holds another way (project-run-gate.mjs spellingAt) refuses.
      if (spelled) {
        const tree = git(['ls-tree', '-r', '-z', '--full-tree', '--name-only', from], work, { maxBuffer: WHOLE_TREE_BUFFER });
        if (tree.status !== 0) return failed('ls-tree', tree);
        const why = spelled(tree.stdout.split('\0').filter(Boolean));
        if (why) return gone(`the branch's head ${from.slice(0, 7)} holds ${why}`);
      }
      // The recorded commit, or one after it: exit 1 is another history, and 128 a commit the fetch did not bring.
      const ours = own ? git(['merge-base', '--is-ancestor', own, from]) : null;
      if (ours && ours.status !== 0) return park(own, `its head ${from.slice(0, 7)} does not hold ${own.slice(0, 7)}, the commit this project's runs recorded it at`);
      const changed = git(['diff', '--name-only', '--no-renames', '-z', tip, from, '--'], work, { maxBuffer: WHOLE_TREE_BUFFER });
      if (changed.status !== 0) return failed('diff', changed);
      const paths = changed.stdout.split('\0').filter((file) => file !== '');
      const guarded = paths.filter(guards);
      // A head the tip already holds changed nothing itself: the branch goes on from the tip, and its push fast-forwards.
      const holds = guarded.length ? git(['merge-base', '--is-ancestor', from, tip]) : null;
      if (holds && holds.status !== 0 && holds.status !== 1) return failed('merge-base', holds);
      if (holds?.status === 0) from = tip;
      else if (guarded.length) {
        let why;
        try {
          why = reviewed(from, paths);
        } catch (error) {
          remove();
          return { retry: `whether a review passed ${branch} at ${from.slice(0, 7)} cannot be read now (${String(error?.message ?? error).split('\n')[0].slice(0, 200)}); start again` };
        }
        if (why === null) passed = from;
        else {
          overlay = { sha: from, files: guarded, why };
          const unsafe = overlayShapeProblem(work, tip, overlay);
          if (unsafe?.problem) return gone(unsafe.problem);
          if (unsafe) return park(own, unsafe.why);
        }
      }
      if (kept?.head) kept = takeKept({ candidate: kept, folder, work, gitFolder, forgeHead: onHead, from, guards, git });
      if (kept?.problem) return gone(kept.problem);
    } else if (listed.status !== 2) return failed('ls-remote', listed);
    // A branch a person deleted on the forge starts the issue over, its kept commits included.
    else if (kept?.head) kept = { attempt: kept.attempt, why: 'the forge has no branch of the issue' };
  }
  const checkout = git(['checkout', '--quiet', '-b', branch, from]);
  if (checkout.status !== 0) return failed('checkout', checkout);
  if (overlay) {
    // Never a write through a link: a link anywhere on a path, leaf included, parks the issue before anything is written.
    let linked = null;
    try {
      linked = overlay.files.map((file) => linkedPart(work, file)).find(Boolean) ?? null;
    } catch (error) {
      return gone(`the attempt's clone could not be read (${error.code ?? 'no code'})`);
    }
    if (linked) return park(own, `the branch makes ${namedFiles([linked])} a link where the base keeps a host file`);
    const written = overlayGuarded(work, tip, overlay.files);
    const marked = written ? { problem: written } : baseCopyMarks({ work, gitFolder, tip, overlay, git });
    if (marked?.problem) return gone(`the base branch's copies of the host files could not be put in the attempt's clone: ${marked.problem}`);
    if (marked?.stageable) return park(own, `the branch's ignore rules keep ${namedFiles([marked.stageable])} stageable`);
  }
  // The same check as the preflight's probe: a clone whose commits would still sign halts before any session starts.
  const signing = signingProblem(work, env);
  if (signing) return { halt: gone(`the attempt's clone ${work} is not started: ${signing}`).problem };
  const plain = plainFolderProblem(drop) ?? plainFolderProblem(cache);
  if (plain) return gone(plain);
  const candidate = fileCandidate({ found, key, branch, state, folderOf: (each) => attemptFolder(state, run, key, each) });
  if (candidate?.problem) return gone(candidate.problem);
  if (candidate?.folder && !binding) return gone('the latest retained source has no valid recovery binding; no older source is used');
  // Ordinary preparation is not classifier work. Begin once, before policy or candidate inspection,
  // and do not give a no-source start a recovery deadline just to reconcile the ledger.
  const budget = binding || candidate?.folder ? recoveryBudget() : undefined;
  let disposition = {}, unfinished;
  try {
    disposition = recovery ? recovery({ remote, binding, budget }) : binding && remote.kind === 'absent' ? { problem: 'attended recovery requires the driver request boundary' } : {};
    if (disposition.inspect) {
      const inspected = takeKeptFiles({ candidate, cache, baselineGit: gitFolder, guards, budget, inspectOnly: true });
      if (inspected?.problem) return gone(inspected.problem);
      if (inspected?.unavailableIndex) {
        // Successful target cleanup precedes attendance. Never re-run gone/remove after this boundary.
        try {
          remove();
          budget.time();
          const pending = recovery({ remote, binding, budget, unavailableIndex: true, needsPolicy: false });
          return { halt: `${inspected.why}; ${pending.problem ?? 'unfinished-file offer unavailable; no session started'}; preserved source ${JSON.stringify(path.join(candidate.folder, 'work'))}` };
        } catch (error) {
          return { problem: `recovery unavailable transition refused: ${error.code ?? error.message}` };
        }
      }
      if (inspected?.why) return gone(inspected.why);
      else disposition = recovery({ remote, binding, budget, needsPolicy: inspected?.needsPolicy === true });
    }
    if (disposition.problem) return { halt: gone(`${disposition.problem}${candidate?.folder ? `; preserved source ${JSON.stringify(path.join(candidate.folder, 'work'))}` : ''}`).problem };
    if (disposition.suppress) unfinished = { attempt: candidate?.attempt, why: disposition.suppress };
    else if (candidate?.folder) unfinished = takeKeptFiles({ candidate, cache, baselineGit: gitFolder, guards, budget, policy: disposition.policy });
    else unfinished = candidate;
    if (unfinished?.needsPolicy) {
      disposition = recovery ? recovery({ remote, binding, budget, needsPolicy: true }) : { problem: 'recovery exclusion policy is required' };
      return { halt: gone(disposition.problem ?? 'recovery policy is required before launch').problem };
    }
  } catch (error) {
    return gone(`recovery preparation refused: ${error.code ?? error.message}`);
  }
  if (unfinished?.problem) return gone(unfinished.problem);
  // `onForge`: the attempt goes on on the issue's branch the forge has, not one the forge lacks.
  return { folder, work, git: gitFolder, drop, cache, branch, onForge: later && listed.status === 0, head: onHead ?? tip, reviewed: passed, overlay, kept, unfinished, recoveryRequestId: disposition.requestId };
}

// Why the base tip's copies cannot be written safely over `overlay.files` in the clone `work`, read from the two
// commits' trees alone: { why }, which parks the issue, { problem }, or null. A path the base keeps as a link would
// need a link the clone's host may follow to the branch's own files, and a path, or a folder on its path, that is a
// file on one side and a folder on the other would need a folder or a file removed whole. A path, or a folder on its
// path, that is a submodule (a gitlink) on either side is neither, and no overlay is made over one, nor over a path
// that holds one. A link the branch
// makes is left to the link check on disk, after the checkout, which names it.
function overlayShapeProblem(work, tip, overlay) {
  const [head, base] = [commitFiles(work, overlay.sha), commitFiles(work, tip)];
  if (!head || !base) return { problem: 'git cannot read the files of the branch\'s head and the base tip' };
  const linked = overlay.files.find((file) => base.get(file)?.mode === '120000');
  if (linked) return { why: `the base keeps ${namedFiles([linked])} as a link, which an overlay cannot verify` };
  const kind = (files, folders, part) => (files.get(part)?.mode === '120000' ? 'link' : files.has(part) ? 'file' : folders.has(part) ? 'folder' : null);
  const [headFolders, baseFolders] = [folderSet(head), folderSet(base)];
  // The side that holds the gitlink names it: the branch's head, then the base tip.
  const [headLinks, baseLinks] = [[...commitGitlinks(work, overlay.sha)], [...commitGitlinks(work, tip)]];
  const submodule = (match) => {
    const made = headLinks.find(match);
    if (made) return { why: `the branch makes ${namedFiles([made])} a submodule` };
    const kept = baseLinks.find(match);
    return kept ? { why: `the base keeps ${namedFiles([kept])} as a submodule` } : null;
  };
  for (const file of overlay.files) {
    // A submodule below the path, as a host file turned into a folder that holds only a gitlink.
    const below = submodule((link) => link.startsWith(`${file}/`));
    if (below) return below;
    const parts = file.split('/');
    for (let count = 1; count <= parts.length; count += 1) {
      const part = parts.slice(0, count).join('/');
      const at = submodule((link) => link === part);
      if (at) return at;
      const [was, is] = [kind(base, baseFolders, part), kind(head, headFolders, part)];
      if (was && is && was !== 'link' && is !== 'link' && was !== is) return { why: `the branch turns ${namedFiles([part])} between a file and a folder` };
    }
  }
  return null;
}

// Every folder that holds a file of `files` (commitFiles), by its path.
function folderSet(files) {
  const folders = new Set();
  for (const file of files.keys()) {
    const parts = file.split('/');
    for (let count = 1; count < parts.length; count += 1) folders.add(parts.slice(0, count).join('/'));
  }
  return folders;
}

// Tells git to leave the base copies overlayGuarded wrote in the clone `work`, whose git folder is `gitFolder`, out of
// every commit: skip-worktree on each overlaid path the index holds (the branch's head has it), and an info/exclude
// line for each the branch deleted, so `git add -A` stages none of them, and git asked again that it ignores each:
// a committed ignore rule that negates one wins over info/exclude. Null, { stageable }, the first such path git would
// still stage, or { problem }.
// Each skip-worktree path also stays out of a sparse-checkout definition that holds every other path, with git told to
// expect it on disk (sparseMarks), so a merge of the base writes git's merge of it to the index alone and leaves the
// base copy on disk: without one, git refuses any merge that changes such a path, as a local change it would overwrite.
function baseCopyMarks({ work, gitFolder, tip, overlay, git }) {
  const [head, base] = [commitFiles(work, overlay.sha), commitFiles(work, tip)];
  if (!head || !base) return { problem: 'git cannot read the files of the branch\'s head and the base tip' };
  const said = (result) => String(result.stderr ?? '').trim().split('\n').at(-1) || `exit ${result.status}`;
  const indexed = overlay.files.filter((file) => head.has(file));
  if (indexed.length) {
    const skip = git(['update-index', '--skip-worktree', '-z', '--stdin'], work, { input: `${indexed.join('\0')}\0` });
    if (skip.status !== 0) return { problem: `git cannot mark them skip-worktree (${said(skip)})` };
    const sparse = sparseMarks({ work, gitFolder, indexed, git });
    if (sparse) return { problem: sparse };
  }
  const deleted = overlay.files.filter((file) => !head.has(file) && base.has(file));
  if (!deleted.length) return null;
  // An ignore line cannot spell a name with a line break, so such a name refuses the start.
  if (deleted.some((file) => /[\r\n]/u.test(file))) return { problem: 'a host file the branch deleted has a line break in its name' };
  const lines = deleted.map(rootPattern);
  try {
    mkdirSync(path.join(gitFolder, 'info'), { recursive: true, mode: 0o700 });
    appendFileSync(path.join(gitFolder, 'info', 'exclude'), `\n# aidrian: the base branch's copies of host files the branch deleted\n${lines.join('\n')}\n`);
  } catch (error) {
    return { problem: `their ignore lines could not be written (${error.code ?? 'no code'})` };
  }
  // Exit 0 lists the ignored ones, 1 none; any other answer is no answer.
  const checked = git(['check-ignore', '-z', '--stdin'], work, { input: `${deleted.join('\0')}\0`, maxBuffer: WHOLE_TREE_BUFFER });
  if (checked.status !== 0 && checked.status !== 1) return { problem: `git cannot say whether it ignores them (${said(checked)})` };
  const ignored = new Set(checked.stdout.split('\0').filter(Boolean));
  const stageable = deleted.find((file) => !ignored.has(file));
  return stageable ? { stageable } : null;
}

// An ignore or sparse-checkout pattern from the root that names the one path `file`: its glob characters and trailing
// spaces escaped.
const rootPattern = (file) => `/${file.replace(/[\\*?[]/gu, '\\$&').replace(/ +$/u, (spaces) => spaces.replaceAll(' ', '\\ '))}`;

// The clone's own config for a sparse checkout of every path but `indexed`, the skip-worktree base copies: patterns, not
// cone mode, and git told to expect those files on disk, so it never clears their marks. Each must be left out: git
// would write one the patterns hold from the index, the branch's own copy, at its next checkout or merge. A pattern
// cannot spell a line break, so `?` stands for one, which leaves out at most a name that differs from it there alone.
// Null, or why it failed.
const SPARSE = Object.freeze([['core.sparseCheckout', 'true'], ['core.sparseCheckoutCone', 'false'], ['sparse.expectFilesOutsideOfPatterns', 'true']]);
function sparseMarks({ work, gitFolder, indexed, git }) {
  try {
    mkdirSync(path.join(gitFolder, 'info'), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(gitFolder, 'info', 'sparse-checkout'), ['/*', ...indexed.map((file) => `!${rootPattern(file).replace(/[\r\n]/gu, '?')}`), ''].join('\n'));
  } catch (error) {
    return `their sparse-checkout lines could not be written (${error.code ?? 'no code'})`;
  }
  for (const [key, value] of SPARSE) {
    const set = git(['config', '--local', key, value], work);
    if (set.status !== 0) return `git cannot set ${key} (${String(set.stderr ?? '').trim().split('\n').at(-1) || `exit ${set.status}`})`;
  }
  return null;
}

// The signing keys each attempt's clone turns off, in its own config and nowhere else, so the user's global and system
// config stay as they are. The sandbox hides the user's signing keys (~/.gnupg and ~/.ssh are credential stores, as
// lib/hosts/claude-code-sandbox.mjs CREDENTIAL_PATHS lists them), so a commit the user's config signs fails there once
// the work is done, and the issue parks with its change staged. The forge asks no signature of a branch commit, and the
// run merges each pull request by squash, so the forge writes the commit the base branch gets. A key the environment sets,
// through GIT_CONFIG_COUNT or GIT_CONFIG_PARAMETERS, still wins over the clone's own: commitProblem names it.
export const UNSIGNED = Object.freeze([['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]);

// The keys that keep git from packing objects on its own in each attempt's clone, in its own config: a kept clone's
// commits are taken from its loose objects alone (project-kept.mjs). The clone call itself sets them, with no call more.
const UNPACKED = Object.freeze([['gc.auto', '0'], ['maintenance.auto', 'false']]);

// Sets UNSIGNED in the own config of the checkout `work`, under `env`: null, or the git call that failed.
export function setUnsigned(work, env = process.env) {
  for (const [key, value] of UNSIGNED) {
    const set = gateGit(['config', '--local', key, value], work, { timeout: 30_000, env });
    if (set.status !== 0) return set;
  }
  return null;
}

// Why a commit in the checkout `cwd`, under `env`, would still sign, or null: a key of UNSIGNED that git reads as true
// there, from every scope it reads and the environment, whose -c settings win over the checkout's own config, or a read
// that fails, which fails closed: only exit 0 (a value) and exit 1 (no value) answer. The start asks it of each
// attempt's clone, and the preflight's probe of its scratch clone.
export function signingProblem(cwd, env = process.env) {
  const signed = [];
  for (const [key] of UNSIGNED) {
    const read = gateGit(['config', '--type=bool', '--get', key], cwd, { env, timeout: 30_000 });
    if (read.status !== 0 && read.status !== 1) return `git cannot read ${key} in a clone made as an attempt's (${gitSaid(read)}), so whether its commits would sign cannot be told: fix that config`;
    if (read.status === 0 && read.stdout.trim() === 'true') signed.push(key);
  }
  if (!signed.length) return null;
  return `git still reads ${signed.join(' and ')} as true in a clone whose own config sets it false, as a GIT_CONFIG_COUNT or GIT_CONFIG_PARAMETERS setting in this environment makes it; the issue session's sandbox hides the signing keys, so its every commit would fail: unset that setting`;
}

// The branch the preflight's probe commits on when no run names one: a name of the default branch format.
export const PROBE_BRANCH = 'fix/aidrian-commit-probe';

// git's own words in the call `result`: its error and fatal lines, or its last line, or its exit status.
const gitSaid = (result) => {
  const lines = String(result.stderr ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  const errors = lines.filter((line) => /^(?:error|fatal):/u.test(line));
  return ((errors.length ? errors : lines.slice(-1)).join('; ') || `exit ${result.status}`).slice(0, 400);
};

// Why a commit would fail in a clone made as prepareAttempt makes an attempt's, or null: the preflight's probe. A scratch
// repository in a folder of its own in the runs folder of `state`, where every clone lies, with its git folder apart as
// a clone's is, origin's URL `url` (the main checkout's, which each clone takes), the branch `branch` checked out, and
// UNSIGNED set in its own config, commits an empty probe under `env`: so a config that names a folder, a remote URL, or a
// branch (includeIf) reads it as a clone's. `aidrian project` cleared git's location variables at its entry
// (git.mjs clearLocation), so nothing outside the scratch folder is written. The preflight runs outside the issue
// session's sandbox, where the user's signing keys are in reach, so a commit that would still sign (signingProblem)
// refuses before the commit: in the sandbox it would fail. Otherwise git's own error refuses, as no identity would. The
// scratch folder is removed either way. With the run `run` named, the scratch lies in its attempts folder, as a clone
// does; before a run exists it lies in the runs folder and checks out PROBE_BRANCH. An accepted residual: an includeIf
// on an attempt's gitdir or branch may still read the scratch otherwise than a real clone, since the run's first
// snapshot issue may be done, so no attempt ever takes its branch, and the `.commit-probe-*` folder name misses a gitdir
// pattern on an attempt's `<issue>.<attempt>` name. The start's own signingProblem in each real clone guards signing
// only: an identity that differs, as user.useConfigOnly with an includeIf on the attempt's folder or branch makes it,
// lets the probe pass while the attempt's commit then fails on identity, and that issue parks.
export function commitProblem({ state, env = process.env, url = null, branch = PROBE_BRANCH, run = null }) {
  const runs = run ? path.join(runFolder(state, run), 'attempts') : runsFolder(state);
  let scratch;
  try {
    mkdirSync(runs, { recursive: true, mode: 0o700 });
    scratch = mkdtempSync(path.join(runs, '.commit-probe-'));
  } catch (error) {
    return `no scratch folder for the probe can be made in ${runs} (${error.code ?? 'no code'})`;
  }
  const work = path.join(scratch, 'work');
  const git = (args, cwd = work) => gateGit(args, cwd, { env, timeout: 30_000 });
  try {
    const made = git(['init', '--quiet', '--template=', `--initial-branch=${branch}`, '--separate-git-dir', path.join(scratch, 'git'), work], scratch);
    if (made.status !== 0) return `git cannot make a scratch repository for the probe (${gitSaid(made)})`;
    const origin = url ? git(['remote', 'add', 'origin', url]) : null;
    if (origin && origin.status !== 0) return `git cannot give the probe's scratch repository origin's URL (${gitSaid(origin)})`;
    const set = setUnsigned(work, env);
    if (set) return `git cannot set ${UNSIGNED.map(([key]) => key).join(' and ')} in a clone's own config (${gitSaid(set)})`;
    const signing = signingProblem(work, env);
    if (signing) return signing;
    // No automatic gc or maintenance: git starts it detached after a commit, and it would still write in the scratch
    // folder while the folder is removed below.
    const commit = git(['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'commit', '--quiet', '--allow-empty', '-m', 'aidrian preflight commit probe']);
    return commit.status === 0 ? null : `a commit in a clone made as an attempt's fails (${gitSaid(commit)})`;
  } finally {
    try {
      // Node retries a transient EBUSY, ENOTEMPTY, or EPERM itself.
      rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // A folder that still will not go never masks the probe's own answer: a leftover `.commit-probe-*` folder holds
      // only an empty probe commit, and the next probe makes a fresh one.
    }
  }
}

// Makes the drop and cache folders of the attempt folder `folder`, owner-only, each with its read-only keep file
// (attempt-clone.mjs ATTEMPT_KEEP), and npm's empty config files in the cache (project-registries.mjs NPM_CONFIGS).
function seedFolders(folder) {
  for (const name of KEPT_FOLDERS) {
    mkdirSync(path.join(folder, name), { mode: 0o700 });
    writeFileSync(path.join(folder, name, ATTEMPT_KEEP), '', { flag: 'wx', mode: 0o400 });
  }
  for (const name of Object.values(NPM_CONFIGS)) writeFileSync(path.join(folder, 'cache', name), '', { flag: 'wx', mode: 0o600 });
}

// Puts the host's placeholders in the fresh clone `work` whose git folder is `git`, before its session starts, where
// none is there: the git folder's own (attempt-clone.mjs GIT_PLACEHOLDERS), an empty `config.worktree`, which git reads
// only once extensions.worktreeConfig is set in the config the sandbox denies, and a `commondir` that names the git
// folder itself; and each of the host's `placeholders`, a folder or a file with its text, from the clone's root, each
// file excluded through the git folder's info/exclude so it never shows as a change. A sandbox that denies writes only
// to a path there at launch, as on Linux, then holds each. A placeholder whose path passes a link below the clone, as a
// `.claude` that links elsewhere, is never written through it: { problem }, as when one cannot be made.
export function placeHolders({ work, git, placeholders = [] }) {
  const missing = (file) => {
    try {
      lstatSync(file);
      return false;
    } catch {
      return true;
    }
  };
  try {
    for (const [name, text] of Object.entries(GIT_PLACEHOLDERS)) {
      if (missing(path.join(git, name))) writeFileSync(path.join(git, name), text, { flag: 'wx', mode: 0o600 });
    }
    const excluded = [];
    for (const each of placeholders) {
      const linked = linkedPart(work, each.path);
      if (linked) return { problem: `the attempt's clone holds ${linked}, a link, where its placeholder ${each.path} goes, so a write there would land wherever it leads; replace the link with the folder, then start again` };
      const file = path.join(work, each.path);
      if (!missing(file)) continue;
      if (each.folder) mkdirSync(file, { recursive: true, mode: 0o700 });
      else {
        mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(file, each.text ?? '', { flag: 'wx', mode: 0o600 });
        excluded.push(`/${each.path}`);
      }
    }
    if (excluded.length) {
      mkdirSync(path.join(git, 'info'), { recursive: true, mode: 0o700 });
      appendFileSync(path.join(git, 'info', 'exclude'), `\n# aidrian: the placeholders of a confined session's protected host files\n${excluded.join('\n')}\n`);
    }
  } catch (error) {
    return { problem: `the placeholders of the attempt's clone could not be made (${error.code ?? 'no code'})` };
  }
  return null;
}

// Why the fresh clone `work` may not start, from its git index, or null: an entry that is a link (mode 120000) at a path
// some host loads from any depth (unattended-write.mjs hostFileLinks), listed by the hosts' nested pathspecs
// (hosts/index.mjs nestedPathspecs), as a nested host folder leading to a plain folder. The sandbox denies a write by the
// path it resolves to, so a program's write through such a link would land in that host's files unchecked; the write
// guard alone would see it. Worded as placeHolders words a link at a root host file. One git call, which may print up to
// INDEX_BUFFER bytes; a listing git cannot give refuses too.
export function indexLinkProblem(work) {
  const specs = nestedPathspecs();
  if (specs.length === 0) return null;
  const listed = gateGit(['ls-files', '--stage', '-z', '--', ...specs], work, { maxBuffer: INDEX_BUFFER });
  if (listed.status !== 0) return 'git could not list the links of the attempt\'s clone, so whether one leads where a host loads its files cannot be told';
  const [first] = hostFileLinks(listed.stdout);
  if (!first) return null;
  return `the attempt's clone holds ${first.join('/')}, a link, where a host loads its files from any depth, so a write there would land wherever it leads; replace the link with the folder or file, then start again`;
}
// The most output that listing may print.
const INDEX_BUFFER = 64 * 1024 * 1024;

// The first part of the path `relative` below the folder `top`, as a path from `top`, that is a link, read with lstat
// part by part, or null; the parts below one that is not there yet are made as plain folders.
function linkedPart(top, relative) {
  const parts = relative.split('/').filter(Boolean);
  for (let count = 1; count <= parts.length; count += 1) {
    const shown = parts.slice(0, count).join('/');
    try {
      if (lstatSync(path.join(top, ...parts.slice(0, count))).isSymbolicLink()) return shown;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  return null;
}

// Removes the folder of each confined attempt of `found` whose session runs no more: an attempt that is not its issue's
// running one, and whose start ran nothing (`void`), or held a session `cap.ended` lists as ended. An attempt whose
// start left it unknown waits for its orphan settling, and one whose drop holds a result no row took in yet stays. Only
// a folder at the path attemptFolder gives is removed, and only once its stop history is archived (stop-history.mjs).
// Once the session ended, the host's session environment files it handed the forge token to go first, kept folder or
// not (forgetToken). A clone whose HEAD or issue branch holds a commit the forge does not have keeps its folder for the
// run's life, with a `kept` row and a line saying where to recover it (unpushedHead): a run never discards work that
// exists only there. With none, the ledger decides (project-tree.mjs ledgerKeep): the folder goes after a merged result,
// a result whose session read its tree clean, or a start that ended with neither a result nor an `ended` row; any other
// end keeps it the same way, with no head, since the tree may hold uncommitted work, which no gate reads. The lines, in order.
export function sweepAttempts({ state, run, found, cap, env, home, spawn, forge = null }) {
  const lines = [];
  const settled = new Set(found.rows.filter((row) => row.event === 'orphan').map((row) => `${row.key}#${row.attempt}`));
  for (const row of startRows(found).filter((each) => typeof each.drop === 'string')) {
    const folder = attemptFolder(state, run, row.key, row.attempt);
    if (path.dirname(row.drop) !== folder) continue;
    const current = found.states.get(row.key)?.state === 'running' && latestStart(found, row.key)?.attempt === row.attempt;
    if (current) continue;
    const { stays, waits } = folderHolds(found, row);
    const token = tokenRecordThere(folder);
    if ((stays || waits) && !token) continue;
    const done = row.outcome === 'void' || settled.has(`${row.key}#${row.attempt}`)
      || (row.outcome === 'started' && safely(() => cap.ended({ id: row.id, session: row.child, env, run: spawn })) === true);
    // A folder swept already is archived already.
    if (!done || !existsSync(folder)) continue;
    // The token goes first, whatever keeps the folder; a file the host could not remove yet keeps the folder, and its
    // record, for the next sweep.
    const forgotten = !token || forgetToken({ cap, folder, row, env, home });
    if (stays || waits || !forgotten) continue;
    const unpushed = unpushedHead({ folder, row, repository: found.init?.repository, forge });
    // Nothing unpushed: the ledger says whether the tree may hold uncommitted work (project-tree.mjs ledgerKeep).
    const left = unpushed ?? ledgerKeep({ found, row });
    if (left?.wait) continue;
    if (left) {
      lines.push(...keepClone({ state, run, row, folder, unpushed: { head: left.head ?? null, why: left.why }, files: !unpushed }));
      continue;
    }
    // The stop history goes to the run's archive first, so the caps hold across attempts; one that cannot be kept
    // keeps the folder.
    let archived;
    try {
      archived = archiveStops({ state, run, key: row.key, attempt: row.attempt, drop: row.drop });
    } catch {
      archived = 'not archived';
    }
    if (archived === null) safely(() => rmSync(folder, { recursive: true, force: true }));
  }
  return lines;
}

// What keeps the folder of the attempt the start row `row` of `found` made: `stays`, for the run's life, after an
// `environment` result, whose clone may hold the only copy of work a failed push never sent, or once a `kept` row names
// it; `waits`, while its drop holds a handed-over result no row took in yet.
function folderHolds(found, row) {
  const mine = (each) => each.key === row.key && each.attempt === row.attempt;
  const stays = found.rows.some((each) => mine(each) && ((each.event === 'result' && each.status === 'environment') || each.event === 'kept'));
  const taken = found.rows.some((each) => ['result', 'ended'].includes(each.event) && mine(each));
  return { stays, waits: !taken && existsSync(path.join(row.drop, DROP_FILE)) };
}

// The `kept` row of the attempt the start row `row` made, whose clone in `folder` holds `unpushed` (unpushedHead), once,
// under the ledger's lock: its line, or none when the row could not be written, so the next wait tries again.
// With `files`, a keep of uncommitted files the ledger cannot rule out (ledgerKeep), whose row says so (`files`, which
// the kept-commit offer looks past): a person copies them out, and runs no git or program in a clone a session had.
function keepClone({ state, run, row, folder, unpushed, files = false }) {
  const mine = (each) => each.event === 'kept' && each.key === row.key && each.attempt === row.attempt;
  const kept = appendToRun(state, run, (fresh) => (fresh.rows.some(mine) ? { rows: [] }
    : { rows: [{ event: 'kept', key: row.key, attempt: row.attempt, head: unpushed.head, why: unpushed.why, ...(files ? { files: true } : {}), at: new Date().toISOString() }] }));
  const work = path.join(folder, 'work');
  const recover = files ? `copy any work out of ${work}, and run no git or program there` : `recover the work from ${work}`;
  return kept.problem ? [] : [`kept ${row.key} attempt ${row.attempt}: ${unpushed.why}, so its folder stays for the run's life; ${recover}`];
}

// Removes the host's session environment files the SessionStart hook recorded in the attempt's folder `folder` it handed
// the forge token to (project-token.mjs recordTokenFile), through the host (`cap.forgetShellEnv`), which removes only a
// file of that session's own and gives back those it could not remove: the record keeps them, for the next sweep, and
// goes once none is left. Only the session the start row `row` launched: a record that names another session removes
// no file, and is dropped. The session has ended. Whether no file is left. Never throws.
// A file the host cannot place in that session's folder stays recorded, so its folder stays too, for a person to clear.
function forgetToken({ cap, folder, row, env, home }) {
  const record = safely(() => tokenFiles(folder));
  // A record that is there but cannot be read may still name a file: it stays, and keeps the folder.
  if (!record) return !tokenRecordThere(folder);
  const own = typeof row.child !== 'string' || record.session === row.child;
  // A host with no such files has none to remove; one whose removal threw leaves every file recorded.
  const left = own && typeof cap.forgetShellEnv === 'function' ? safely(() => cap.forgetShellEnv({ files: record.files, session: record.session, env, home })) : [];
  const files = Array.isArray(left) ? left.filter((file) => record.files.includes(file)) : record.files;
  return safely(() => keepTokenFiles(folder, { session: record.session, files })) === true && files.length === 0;
}

// Whether the clone of the attempt in `folder`, which the start row `row` made, holds a commit the forge of `repository`
// does not have, asked of `forge` (hasCommit): { head, why } when its HEAD or its issue branch does, null when the forge
// has both or the clone has neither, and { wait } when that cannot be told now, as when the forge cannot answer. Its
// refs are read as files (cloneHeads), never by running git in the clone, which a session had.
export function unpushedHead({ folder, row, repository, forge }) {
  const read = cloneHeads(path.join(folder, 'git'), row.branch);
  if (read.problem) return { head: null, why: `its clone's refs cannot be read (${read.problem}), so whether it holds work the forge does not have cannot be told` };
  if (!read.heads.length) return null;
  if (!forge || typeof forge.hasCommit !== 'function' || !repository) return { wait: true };
  for (const head of read.heads) {
    let has;
    try {
      has = forge.hasCommit(`${repository.owner}/${repository.name}`, head, { host: repository.host });
    } catch {
      return { wait: true };
    }
    if (has !== true) return { head, why: `its clone holds ${head.slice(0, 12)}, a commit the forge does not have` };
  }
  return null;
}

const CHANGED_FOLDER = 'lies below a folder that changed while it was read';
const FULL_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
// A branch's ref name, as a loose ref file's path below the git folder: no part that climbs out, or that git refuses.
const HEAD_REF = /^ref: (refs\/heads\/[^\s\0]+)$/u;
const plainRef = (name) => typeof name === 'string' && name.startsWith('refs/heads/') && name.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && !part.startsWith('.'));
// The most a ref file may hold: a loose ref is one line, and packed-refs one per ref the clone took from the main checkout.
const LOOSE_CAP = 4096;
const PACKED_CAP = 32 * 1024 * 1024;

// The commits of HEAD and of the branch `branch` in the git folder `gitFolder` of an attempt's clone, read as files
// without following a link: { heads }, each a full hex id once, none for a folder with no HEAD or a branch not born yet,
// or { problem }, for a ref the read cannot trust, or a folder that changed under it, which keeps the folder.
export function cloneHeads(gitFolder, branch) {
  const refs = cloneRefs(gitFolder, branch);
  return refs.problem ? refs : { heads: [...new Set([refs.head, refs.branch].filter(Boolean))] };
}

// The same two refs each by its name, { head, branch }, a full hex id or null for one that is missing or not born yet, or
// { problem }: a kept clone is taken from only with both at its one commit (project-kept.mjs). Each ref file is read only
// through the folders pinned before its open (pinnedFolders); `before(relative)` is a test's hook, called right before
// each open.
export function cloneRefs(gitFolder, branch, before = () => {}) {
  const pins = pinnedFolders();
  const walk = (relative) => [path.dirname(gitFolder), gitFolder, ...relative.split('/').slice(0, -1).map((_, at, parts) => path.join(gitFolder, ...parts.slice(0, at + 1)))];
  const read = (relative, cap) => {
    pins.pin(walk(relative));
    return refFile(gitFolder, relative, cap, pins.whole, before);
  };
  pins.pin(walk(`refs/heads/${branch}`));
  let folder;
  try {
    before('.');
    folder = lstatSync(gitFolder);
  } catch (error) {
    if (error.code === 'ENOENT') return pins.whole() ? { head: null, branch: null } : { problem: `the git folder ${CHANGED_FOLDER}` };
    return { problem: `the git folder cannot be read (${error.code ?? 'no code'})` };
  }
  if (!folder.isDirectory()) return { problem: 'the git folder is not a plain folder' };
  // A git folder whose HEAD is gone may still hold the branch's commits: it keeps the folder.
  const head = read('HEAD', LOOSE_CAP);
  if (head.missing) return { problem: 'HEAD is missing' };
  if (head.problem) return { problem: `HEAD ${head.problem}` };
  let packed = null;
  const resolve = (name) => {
    if (!plainRef(name)) return { problem: `${name} is not a branch's ref name` };
    const loose = read(name, LOOSE_CAP);
    if (loose.problem) return { problem: `${name} ${loose.problem}` };
    if (!loose.missing) return FULL_ID.test(loose.text) ? { id: loose.text } : { problem: `${name} holds no commit id` };
    packed ??= read('packed-refs', PACKED_CAP);
    if (packed.problem) return { problem: `packed-refs ${packed.problem}` };
    const line = packed.missing ? undefined : packed.text.split('\n').find((each) => each.endsWith(` ${name}`) && !each.startsWith('#') && !each.startsWith('^'));
    if (line === undefined) return { id: null };
    const id = line.slice(0, line.indexOf(' '));
    return FULL_ID.test(id) ? { id } : { problem: `packed-refs holds no commit id for ${name}` };
  };
  const named = HEAD_REF.exec(head.text);
  const found = [named ? resolve(named[1]) : FULL_ID.test(head.text) ? { id: head.text } : { problem: 'HEAD names neither a branch nor a commit' }];
  if (typeof branch === 'string' && branch !== '') found.push(resolve(`refs/heads/${branch}`));
  const bad = found.find((each) => each.problem);
  if (bad) return { problem: bad.problem };
  return { head: found[0].id, branch: found[1]?.id ?? null };
}

// The trimmed text of the ref file at the path `relative` below the git folder `gitFolder`, a regular file of at most
// `cap` bytes read without following a link, at the file or at any folder on its way there, or waiting on a FIFO:
// { text }, { missing }, or { problem }. The session wrote that folder, so a link in it could lead the read anywhere. With
// the file open, and before its read, or before it counts as missing, `whole()` says whether the folders on the way are
// still the ones pinned.
function refFile(gitFolder, relative, cap, whole, before) {
  let fd;
  try {
    const linked = linkedPart(gitFolder, path.posix.dirname(relative) === '.' ? '' : path.posix.dirname(relative));
    if (linked) return { problem: `lies below ${linked}, a link` };
    before(relative);
    fd = openSync(path.join(gitFolder, ...relative.split('/')), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    if (!whole()) return { problem: CHANGED_FOLDER };
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { problem: 'is not a regular file' };
    if (stat.size > cap) return { problem: 'is too large to read' };
    const buffer = Buffer.alloc(stat.size);
    return { text: buffer.subarray(0, readSync(fd, buffer, 0, stat.size, 0)).toString('utf8').trim() };
  } catch (error) {
    // A file is missing only while the folders are as pinned: one that went away may have held it.
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return whole() ? { missing: true } : { problem: CHANGED_FOLDER };
    return { problem: `cannot be read (${error.code ?? 'no code'})` };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The file in an attempt's folder that holds the environment its session's sandboxed commands get
// (project-registries.mjs cacheVars), which the gate writes before the start and a host's SessionStart hook reads
// (confinedShellVars). No confined session writes the attempt's folder itself, only its work, git, drop, and cache.
export const SHELL_VARS = 'shell-env.json';
const SHELL_VARS_CAP = 64 * 1024;

// Writes `vars` to SHELL_VARS in the attempt's folder `folder`, owner-only, a new file: null, or why it could not.
export function writeShellVars(folder, vars) {
  const bad = varsProblem(vars);
  if (bad) return bad;
  try {
    writeFileSync(path.join(folder, SHELL_VARS), `${JSON.stringify(vars)}\n`, { flag: 'wx', mode: 0o600 });
    return null;
  } catch (error) {
    return `the shell environment of the attempt cannot be written (${error.code ?? 'no code'})`;
  }
}

// The environment the sandboxed commands of `session`, whose hook runs in `cwd`, get, or null: only for the session
// of a confined attempt, whose clone holds `cwd`, when that attempt's folder is the one the run's ledger names for the
// session its own mark names (project-run-guard.mjs ownAttemptFolder), or the session is held by a pending mark to
// start in that very clone; a folder shaped like an attempt's inside a clone, which its session may write, is neither.
// Only what the gate wrote there (writeShellVars), read without following a link, from a regular file of one link, and
// only the names cacheVars gives and the attempt's marker (SHELL_VAR_NAMES). Never throws.
export function confinedShellVars({ session, cwd, env = process.env, home }) {
  try {
    const { attempt } = confinedAttempt({ session, cwd, env, home }) ?? {};
    if (!attempt) return null;
    const read = readSmallJson(path.join(attempt.folder, SHELL_VARS), SHELL_VARS_CAP);
    if (!read || varsProblem(read)) return null;
    const vars = Object.fromEntries(Object.entries(read).filter(([name]) => SHELL_VAR_NAMES.includes(name)));
    return Object.keys(vars).length ? vars : null;
  } catch {
    return null;
  }
}

// The forge token the sandboxed commands of `session`, whose hook runs in `cwd` under `env`, get, with `folder` its
// attempt's folder: { vars, folder }, the forge CLI's token variable for the host; { problem, folder }, why it was not
// handed over, `folder` null for a session that does not hold the claim; or null for a session of no confined attempt. Only the session the start launched gets it: one whose
// environment holds the start's claim (project-token.mjs claimedSource), so no other session opened in the clone does,
// while the host has yet to name it or after. The token is read again, outside the sandbox, from the one source the
// start checked, never another (sessionToken), and handed over only when it is the token the start checked, by its
// digest, with the command-scope git config that makes git take it from the forge CLI's helper (gitCredentialVars). `token` is a test's stand-in for that read. Never throws.
export function confinedTokenVars({ session, cwd, env = process.env, home, token = sessionToken }) {
  const found = safely(() => confinedAttempt({ session, cwd, env, home }));
  if (!found) return null;
  const { folder } = found.attempt;
  try {
    // A session without the claim gets no folder: it records no handoff, so it overwrites none.
    const claim = claimedSource(folder, env);
    if (claim.problem) return { problem: claim.problem, folder: null, ...(claim.unclaimed ? { unclaimed: true } : {}) };
    const project = typeof found.mark?.root === 'string' ? findProject(found.mark.root) : null;
    const repository = project ? pinnedRepository(project) : null;
    if (!repository) return { problem: 'the main checkout the session\'s mark names gives no repository', folder };
    const read = token({ root: project.root, repository, keychain: project.localForgeTokenKeychain, env, only: claim.source });
    if (!read.token) return { problem: read.problem, folder };
    if (tokenDigest(read.token) !== claim.token) return { problem: `${read.source} now gives another token than the one the start checked`, folder };
    // git takes the token only through the forge CLI's helper, set in the same handoff, in the command scope.
    const git = gitCredentialVars(env, repository.host);
    if (!git) return { problem: 'the forge CLI is not on an absolute folder of PATH, or the forge has no plain host name, so git could not take the token through it', folder };
    return { vars: { ...tokenVars(read.token, repository.host), ...git }, folder };
  } catch (error) {
    return { problem: `the token could not be read (${String(error?.message ?? error).split('\n')[0].slice(0, 200)})`, folder };
  }
}

// The confined attempt `cwd` lies in and the mark of `session`, its session, or null (confinedShellVars). `cwd` must
// resolve inside the attempt's clone: a folder that is not there, or one beside the clone, as its drop folder, is none.
function confinedAttempt({ session, cwd, env, home }) {
  const attempt = typeof cwd === 'string' && path.isAbsolute(cwd) ? attemptOf(cwd) : null;
  if (!attempt) return null;
  // Every path resolved as attemptOf resolves `cwd`, where the system lands.
  const real = systemReal;
  const [here, work] = [real(cwd), real(attempt.work)];
  if (here === null || work === null || !isWithin(work, here)) return null;
  const mark = readUnattendedMark(session, { env, cwd, ...(home ? { home } : {}) });
  const starting = mark?.pending === true && typeof mark.cwd === 'string' && same(real, mark.cwd, attempt.work);
  if (!starting && !recordedAttempt(mark, attempt, real, home)) return null;
  return { attempt, mark };
}

// Whether `attempt` is the attempt folder the run's ledger, in the project at the main checkout the session's own mark
// `mark` names, gives that session for its run and issue (`real` resolves a path).
function recordedAttempt(mark, attempt, real, home) {
  if (!mark || mark.pending || mark.project !== attempt.run || mark.issue !== attempt.key || typeof mark.root !== 'string') return false;
  const project = findProject(mark.root);
  if (!project) return false;
  const own = ownAttemptFolder(project, loadConfig(project).config, mark, home ? { home } : {});
  return own !== null && same(real, own, attempt.folder);
}

// Whether `a` and `b` are one path by `real`, a path that does not resolve matching none, so a missing folder never
// passes for another missing one.
function same(real, a, b) {
  const resolved = real(a);
  return resolved !== null && resolved === real(b);
}
