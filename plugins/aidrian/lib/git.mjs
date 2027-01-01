// Small git helpers for hooks and commands. Each returns null when git cannot answer, so the caller decides whether to
// fail open or closed.

import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';

import { attemptClone, cloneGitProblem, resetCloneParse, systemReal, windDownCloneParse } from './attempt-clone.mjs';
import { isDirectory, isEntry, isFile } from './fs.mjs';
import { keptAnswer } from './git-answers.mjs';

// The clone check every git call of the plugin asks first, for the modules that spawn git themselves.
export { cloneGitProblem };

// How long one git call may take. Hooks run git on every tool call, inside the host's hook timeout; a git that hangs, on
// a stalled file system or an fsmonitor, is stopped and counts as git not answering. Once one call is stopped, the later
// ones in the same process do not wait again, so a hook pays the timeout once. `options.timeout` overrides it, and 0
// waits as long as git takes.
export const GIT_TIMEOUT_MS = 2000;
let stalled = null;
// Whether any call was stopped, one with a timeout of its own too: no later call then waits for a lookup it can do without.
let stopped = false;
// Whether this process is about to end (windDownGit).
let ending = false;
let readOptions = null;

// Synchronous advisory preparation only. Guards and ordinary commands retain their existing budgets.
export function withGitReadOptions(supply, body) {
  const before = readOptions;
  readOptions = supply;
  try {
    return body();
  } finally {
    readOptions = before;
  }
}

function scopedOptions(options) {
  if (!readOptions) return options;
  const left = readOptions().timeout;
  if (!Number.isFinite(left) || Math.floor(left) <= 0) throw new Error('Git read deadline exhausted');
  const own = options.timeout > 0 ? options.timeout : GIT_TIMEOUT_MS;
  return { ...options, timeout: Math.min(own, Math.floor(left)), killSignal: 'SIGKILL' };
}

// Forgets a stopped call, as a new process starts: a test that runs hooks in its own process calls it before each call.
export function resetGitStall() {
  stalled = null;
  stopped = false;
  ending = false;
  resetCloneParse();
}

// For a process about to end, as a hook once it has refused a call: no later call waits for the lookup below, which only
// calls after it would gain from. Returns whether a git was stopped before, an attempt clone's config check included, so the caller can leave out reads that would
// wait again or get no answer.
export function windDownGit() {
  ending = true;
  const cloneStopped = windDownCloneParse();
  return stopped || cloneStopped;
}
// The signal a git past its limit gets when the call names none: git's own SIGTERM, which lets it remove a lock it holds,
// or SIGKILL inside killingGit.
let killSignal;

// `read()`, with every git call it makes that names no signal killed outright at its limit: spawnSync waits for a child
// that ignores SIGTERM. Only for reads that hold no lock, such as `aidrian session snapshot`'s.
export function killingGit(read) {
  const before = killSignal;
  killSignal = 'SIGKILL';
  try {
    return read();
  } finally {
    killSignal = before;
  }
}

// The settings every git call of the plugin runs under, a hook's, a command's, and the start gate's alike: no fsmonitor,
// no hooks, no submodule recursion, no look into a submodule's own files (its commit still shows, so a staged gitlink is
// seen), no `ext::` transport, no signature shown, which would run the gpg or ssh program a config names, and no
// replace ref read in place of an object, whatever any config file says. `-c` wins over every scope git reads, and git
// passes it on to the git it runs for a submodule.
export const HARDENED_PAIRS = Object.freeze([
  ['core.fsmonitor', 'false'], ['core.hooksPath', '/dev/null'], ['submodule.recurse', 'false'],
  ['diff.ignoreSubmodules', 'dirty'], ['protocol.ext.allow', 'never'], ['log.showSignature', 'false'], ['core.useReplaceRefs', 'false'],
]);
export const GATE_CONFIG = Object.freeze(HARDENED_PAIRS.flatMap(([key, value]) => ['-c', `${key}=${value}`]));
// The options each subcommand adds after its name: a diff runs no external diff and no textconv, and neither it nor a
// status reads a submodule, or lets a submodule's own `ignore` setting, as `.gitmodules` holds one, hide its entry.
const GATE_ARGS = Object.freeze({ diff: ['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty'], status: ['--ignore-submodules=dirty'] });
// How long a gate's git call may take unless it says otherwise: a fetch or a clone may take a while.
// The output a read of a whole tree's paths, or of every path a push changes, may give. A read past it refuses, never
// judged in part, so a guard answers inside the host's hook timeout whatever a session pushes.
export const WHOLE_TREE_BUFFER = 8 * 1024 * 1024;
const GATE_TIMEOUT_MS = 120_000;

// `args` as the plugin runs them: GATE_CONFIG first, and, when the first argument is the subcommand, its GATE_ARGS after
// it. A call that names git's own options first keeps them after GATE_CONFIG.
export function hardenedArgs(args) {
  const [first, ...rest] = args;
  return [...GATE_CONFIG, first, ...(GATE_ARGS[first] ?? []), ...rest];
}

// The settings that change how every pathspec of a git call reads: under GIT_LITERAL_PATHSPECS a `:(literal)` or
// `:(glob)` prefix is file name text, and the call lists nothing; with GIT_GLOB_PATHSPECS `--literal-pathspecs` fails.
const PATHSPEC_VARS = Object.freeze(['GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS']);

// `env` (this process's by default) without PATHSPEC_VARS, a copy. Every plugin git call runs under it, so each reads
// its pathspecs as it spells them, whatever the caller's shell set.
export const withoutPathspecSettings = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([name]) => !PATHSPEC_VARS.includes(name)));

// The first of PATHSPEC_VARS `env` (this process's by default) sets, or undefined: a git a command runs under that
// environment matches its paths in a way no plugin probe, which runs without them, can predict.
export const inheritedPathspecSetting = (env = process.env) => PATHSPEC_VARS.find((name) => env[name] !== undefined);

// The environment `env` (this process's by default) for a git the plugin runs with arguments it cannot change, as a test
// replaces its spawn: the HARDENED_PAIRS as GIT_CONFIG_COUNT settings after any the environment has,
// GIT_NO_REPLACE_OBJECTS=1, so no replace ref stands in for an object it reads, and no PATHSPEC_VARS.
export function hardenedEnv(env = process.env) {
  const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? '0', 10);
  const base = Number.isInteger(count) && count >= 0 ? count : 0;
  const pairs = Object.fromEntries(HARDENED_PAIRS.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${base + i}`, key], [`GIT_CONFIG_VALUE_${base + i}`, value]]));
  return { ...withoutPathspecSettings(env), ...pairs, GIT_CONFIG_COUNT: String(base + HARDENED_PAIRS.length), GIT_NO_REPLACE_OBJECTS: '1' };
}

// The raw spawn result: { status, stdout, stderr, error }. Some git commands use exit 1 as an answer, not a failure.
// A git stopped by the timeout, and every later call that does not set its own timeout, has `status` null. Every call
// runs hardened (hardenedArgs), with GIT_NO_REPLACE_OBJECTS=1 and no pathspec setting of the caller's environment
// (withoutPathspecSettings). A call in a project run's attempt clone whose git folder holds a `commondir`, or whose own
// config sets a key that runs a program (attempt-clone.mjs cloneGitProblem), runs no git: it answers `status` null with the reason on stderr and an `error` whose code is EREFUSED, as git not answering.
// A question asked before in this process is answered without git while every file its answer came from is unchanged
// (git-answers.mjs), after the refusals above. A call with a `spawnSync` option KEPT_OPTIONS does not name always runs git.
// The -c settings override core.fsmonitor and core.hooksPath, but not a config a commondir leads git to.
// A test's stand-in for spawnSync (stubGitSpawn), or null for node's own, read at each call, so a test that patches
// node's own still sees every call.
let spawnGit = null;

// Makes `fake`, which takes spawnSync's arguments, run every git call of this process in its place; with none, node's own
// spawnSync again. For a test that needs an answer git itself would rarely give, such as a cut read.
export function stubGitSpawn(fake = null) {
  spawnGit = fake;
}

export function runGit(args, cwd, options = {}) {
  options = scopedOptions(options);
  const held = heldBack(cwd, options);
  if (held) return held;
  // The environment git runs under, which a kept answer's key is built from too (git-answers.mjs).
  const env = { ...withoutPathspecSettings(options.env ?? process.env), GIT_NO_REPLACE_OBJECTS: '1' };
  const plain = !spawnGit && spawnSync === nodeSpawn && Object.keys(options).every((name) => KEPT_OPTIONS.includes(name));
  const form = plain && (Object.hasOwn(options, 'encoding') ? options.encoding : 'utf8') === 'utf8' ? `maxBuffer ${options.maxBuffer}` : null;
  let spent = 0;
  const look = () => {
    const from = performance.now();
    const files = systemConfig(env);
    spent = performance.now() - from;
    return files;
  };
  // The lookup's time comes off a limit the caller set, so both together keep it.
  const left = () => (spent && options.timeout ? { ...options, timeout: Math.max(1, Math.floor(options.timeout - spent)) } : options);
  return keptAnswer({ args, cwd, env, form }, () => startGit(args, cwd, left(), env), !readOptions && mayLook(options) ? look : null);
}

// The options of a call whose answer may be kept: none of them changes what git answers, only how long it may take and
// how much of it is read.
const KEPT_OPTIONS = ['timeout', 'env', 'encoding', 'maxBuffer', 'killSignal'];
// Node's own spawnSync, as this module loaded it: a test that replaces it sees every call.
const nodeSpawn = spawnSync;

// Whether a call with `options` may wait for the lookup below first: not one whose limit would leave it less than git's
// usual time after a lookup that is stopped, as a hook's read with little time left, nor one with a signal of its own.
// Nor any once a git was stopped: a hook that refuses a call then has to record it before the host stops waiting.
const mayLook = ({ timeout, killSignal: signal }) => !stopped && !ending && !signal && (!timeout || timeout >= 2 * GIT_TIMEOUT_MS);

// The system's config files as the git on `env`'s PATH names them, or null when it does not say. With a timeout of its own,
// so that this extra call, when it is stopped, holds back no other one (startGit).
function systemConfig(env) {
  const { status, stdout, error } = startGit(['var', 'GIT_CONFIG_SYSTEM'], path.parse(process.cwd()).root, { timeout: GIT_TIMEOUT_MS }, env);
  const files = status === 0 && !error ? stdout.split('\n').filter((line) => path.isAbsolute(line)) : [];
  return files.length > 0 ? files : null;
}

// runGit's spawn, with no refusal and no kept answer.
function startGit(args, cwd, options, env) {
  options = scopedOptions(options);
  const result = (spawnGit ?? spawnSync)('git', hardenedArgs(args), { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, ...(killSignal ? { killSignal } : {}), ...options, env });
  if (result.error?.code === 'ETIMEDOUT') stopped = true;
  if (result.error?.code === 'ETIMEDOUT' && options.timeout === undefined) stalled = { status: null, stdout: '', stderr: '', error: result.error };
  // A call that gives its own maxBuffer reads a whole list: an error on the result, as output cut at that buffer
  // (ENOBUFS), whatever status git exited with, is no answer, never a list.
  if (result.error && options.maxBuffer !== undefined) return { ...result, status: null };
  return result;
}

// Whether `result` is git saying there is nothing of that name, such as a ref it does not hold or a setting that is not
// set: the status is git's answer, and 1 with nothing on stdout is the answer it gives for a name it has nothing for.
// A read that never finished answers with a null status (runGit above), and any other status is a question git did not
// answer, which a caller must never read as absence (test-changed.mjs changeBase, rules/push-first.mjs remoteCopy).
// Only the status says which: stderr carries git's own diagnostics and, with `GIT_TRACE` or one of its relatives set,
// a line for every call it makes, so a quiet stderr is no part of the answer.
// The limit that comes with reading the status alone: every state git answers for this way counts as the name holding
// nothing, and more than one is a state of the repository rather than a name it lacks. A ref git reports as broken, one
// whose file holds no commit id or a dangling symref, is one it says so about; a ref file, or a folder on the way to it
// below `.git/refs`, that this process may not read is one it says nothing about at all, and `.git/refs` itself
// unreadable is not, since the repository is then not found and git answers 128. No answer separates them: `rev-parse`
// and `show-ref --verify` both answer for each exactly as they answer for a name the repository does not hold, and a
// probe for the ref's file would be wrong wherever the refs are not files, as reftable storage leaves them.
export function saidNone({ status, stdout = '' }) {
  return status === 1 && String(stdout).trim() === '';
}

// The files of commit `rev`, or with none the tracked files of the working copy, that match `pathspec` under `cwd` and hold
// the string `text`, as paths from `cwd`, or null when git fails; 1 is git saying there are none.
export function filesHolding(text, pathspec, cwd, rev, options) {
  const listed = runGit(['grep', '-l', '-z', '-F', text, ...(rev ? [rev] : []), '--', pathspec], cwd, options);
  if (listed.status !== 0 && listed.status !== 1) return null;
  return listed.stdout.split('\0').filter(Boolean).map((entry) => (rev ? entry.slice(rev.length + 1) : entry));
}

// The answer runGit gives without running git, or null: the stopped call's, while one stopped and `options` sets no
// timeout, or the refusal of a call in an attempt clone git may not run in.
function heldBack(cwd, options) {
  scopedOptions(options);
  if (stalled && options.timeout === undefined) return stalled;
  const refused = cloneGitProblem(cwd ?? process.cwd(), readOptions);
  return refused ? { status: null, signal: null, stdout: '', stderr: refused, error: Object.assign(new Error(refused), { code: 'EREFUSED' }) } : null;
}

// The open withGitFacts call's { answers, open }: a Map from a folder and a read's arguments to git's frozen answer, and
// false once the call ends, so a timer or promise it started, which still sees this store, asks git again.
const gitFacts = new AsyncLocalStorage();

// `run()`'s value, with `done()` called once it returns or throws, or once the promise it returns settles.
function thenDone(run, done) {
  let later = false;
  try {
    const result = run();
    if (typeof result?.then !== 'function') return result;
    later = true;
    return Promise.resolve(result).finally(done);
  } finally {
    if (!later) done();
  }
}

// `body()`, with each answer of the four repository-fact reads below (readFact) remembered until it returns, or until
// the promise it returns settles: the facts a review step reads many times, which nothing in the step changes. With a
// call already open, `body` runs in that one. A read outside any call goes through runGit every time, which gives a kept
// answer only after it checks the files it came from, so a test may change a repository between two calls; nothing opens
// one for a whole process. A long wait inside one runs in withoutGitFacts.
export function withGitFacts(body) {
  if (gitFacts.getStore()?.open) return body();
  const scope = { answers: new Map(), open: true };
  return thenDone(() => gitFacts.run(scope, body), () => (scope.open = false));
}

// `body()` outside the open withGitFacts call, for a wait that may last minutes, such as the review step's bot wait:
// each read in it asks git, and the open call forgets every answer once `body` ends, so a read after the wait asks again.
export function withoutGitFacts(body) {
  const scope = gitFacts.getStore();
  return thenDone(() => gitFacts.exit(body), () => scope?.answers.clear());
}

// runGit for one of the four fact reads, remembered inside withGitFacts. The stopped call and an attempt clone's refusal
// answer first, as in runGit, so a clone whose config turned unsafe is refused after its roots were read. An answer is
// kept only when git ran with no error and exited 0, or, for a `config` read, 1 (no such key) in a folder whose roots
// read answers, itself remembered: outside a repository a config read exits 1 too. A read given any option but `timeout`,
// such as `env` or `encoding`, always asks: the key holds no options, and those can change the answer or its form.
// The key is the real folder git runs in, as the system resolves it (realpathSync.native: the plain one folds a `..`
// before the link it follows), a NUL, and the arguments; a folder that cannot be resolved asks git. A folder whose `.git` changes while the call is open keeps its
// old answers, though the clone refusal still runs first.
function readFact(args, cwd, options = {}, config = false) {
  const scope = gitFacts.getStore();
  if (!scope?.open || options.env !== undefined || Object.keys(options).some((key) => key !== 'timeout')) return runGit(args, cwd, options);
  const held = heldBack(cwd, options);
  if (held) return held;
  let folder;
  try {
    folder = realpathSync.native(cwd ?? process.cwd());
  } catch {
    return runGit(args, cwd, options);
  }
  const key = [folder, ...args].join('\0');
  const known = scope.answers.get(key);
  scopedOptions(options);
  if (known) return known;
  const result = runGit(args, cwd, options);
  const inRepository = () => readFact(ROOTS_ARGS, cwd, options).status === 0;
  if (result.error || !(result.status === 0 || (config && result.status === 1 && inRepository()))) return result;
  const answer = Object.freeze({ status: result.status, stdout: result.stdout, stderr: result.stderr });
  scope.answers.set(key, answer);
  return answer;
}

// The roots read of checkoutRoots and gitFolders.
const ROOTS_ARGS = Object.freeze(['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', '--show-toplevel']);

// Each as runGit's result, remembered inside withGitFacts: `git rev-parse --show-prefix`, origin's URL, and every
// remote's URL, one `remote.<name>.url <url>` a line. A config read exits 1 when there is none.
export const readPrefix = (cwd, options) => readFact(['rev-parse', '--show-prefix'], cwd, options);
export const readOriginUrl = (cwd, options) => readFact(['config', '--get', 'remote.origin.url'], cwd, options, true);
export const readRemoteUrls = (cwd, options) => readFact(['config', '--get-regexp', '^remote\\..*\\.url$'], cwd, options, true);

const lineOf = (result) => (result.status === 0 ? result.stdout.trim() : null);

// A runGit with `options` that runs each command once, by its arguments and folder, and gives its result again: for the
// readers of one process that share a read, such as a snapshot's remotes and its origin (lib/session-links.mjs).
export function memoGit(options = {}) {
  const results = new Map();
  return (args, cwd) => {
    const key = JSON.stringify([args, cwd]);
    if (!results.has(key)) results.set(key, runGit(args, cwd, options));
    return results.get(key);
  };
}

// runGit for the project run's start gate (lib/project-run-gate.mjs and the modules it uses), with GATE_TIMEOUT_MS by
// default. `options.env` is the environment (this process's by default); the rest are runGit's.
export function gateGit(args, cwd, { env = process.env, ...options } = {}) {
  return runGit(args, cwd, { timeout: GATE_TIMEOUT_MS, ...options, env });
}

// The variables that point git at another git folder, work tree, index, object store, ref namespace, or config file
// than the repository at its folder: git's own list (`git rev-parse --local-env-vars`, git 2.56), GIT_NAMESPACE, and
// GIT_TEMPLATE_DIR, whose files a new repository copies into its git folder, but
// the -c settings it lists too (GIT_CONFIG_COUNT, GIT_CONFIG_PARAMETERS), which a call keeps, and GIT_NO_REPLACE_OBJECTS,
// which runGit sets itself.
export const LOCATION_VARS = Object.freeze([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_CONFIG', 'GIT_GRAFT_FILE', 'GIT_SHALLOW_FILE',
  'GIT_REPLACE_REF_BASE', 'GIT_PREFIX', 'GIT_TEMPLATE_DIR',
]);

// `env` (this process's by default) without LOCATION_VARS, a copy.
export const withoutLocation = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([name]) => !LOCATION_VARS.includes(name)));

// Drops LOCATION_VARS for the rest of a command, so each of its git calls reads and writes only the repository at its
// own folder, whatever the caller's environment points git at: from this process's own environment, in place, which
// every call that names no environment takes, and from `env`, whose copy without them it returns. `aidrian project`
// calls it once, at its entry (lib/project-run-cli.mjs projectCommand).
export function clearLocation(env = process.env) {
  for (const name of LOCATION_VARS) delete process.env[name];
  return env === process.env ? process.env : withoutLocation(env);
}

function firstLine(args, cwd, options) {
  return lineOf(runGit(args, cwd, options));
}

// The main checkout, which every worktree of the repository shares. `options` are runGit's.
export function mainRoot(cwd, options) {
  return checkoutRoots(cwd, options)?.main ?? null;
}

// The top folder of the checkout that `cwd` is in: the main checkout or one of its worktrees.
export function currentRoot(cwd) {
  return firstLine(['rev-parse', '--show-toplevel'], cwd);
}

// The tree of the commit HEAD names in the checkout that `cwd` is in, or of the branch `branch` when given, or null:
// git cannot say, or `branch` is no branch name by git's own rules, such as one that reads as a revision.
export function treeOf(cwd, branch = null) {
  // Git's own answer with only its line end cut: a name may end in a character trim() would drop, such as a no-break space.
  const checked = branch === null ? null : runGit(['check-ref-format', '--branch', branch], cwd);
  if (checked && (checked.status !== 0 || checked.stdout.replace(/\n$/u, '') !== branch)) return null;
  const ref = branch === null ? 'HEAD' : `refs/heads/${branch}`;
  return firstLine(['rev-parse', '--verify', '--quiet', `${ref}^{tree}`], cwd);
}

// `cwd` from the top of its checkout, with a trailing slash: '' at the top, or when git cannot answer.
export function showPrefix(cwd) {
  return lineOf(readPrefix(cwd)) ?? '';
}

// `cwd` from the top of its checkout, with a trailing slash, or null when git cannot answer, so a reader of policy at a
// path from the top never takes a failed read for the top itself. `options` are runGit's, such as a hook's `timeout`.
export function knownPrefix(cwd, options) {
  return lineOf(readPrefix(cwd, options));
}

// Both at once, in one git call: { main, current }, or null. They differ inside a linked worktree.
// In the main checkout, its own git folder is the common one, so the main checkout is the current one, wherever
// `git init --separate-git-dir` put that folder. A linked worktree has only the common folder's place to go by: the
// main checkout holds it as `.git`. A separate git folder records no main checkout (`git worktree list` names the
// folder itself), so from a linked worktree of such a repository `main` is that folder's parent.
export function checkoutRoots(cwd, options) {
  const lines = lineOf(readFact(ROOTS_ARGS, cwd, options))?.split('\n');
  if (lines?.length !== 3) return null;
  const [commonDir, gitDir, current] = lines;
  // A project run's attempt clone has the run's main checkout as its own, read from the state side (attempt-clone.mjs);
  // one whose link cannot be read keeps itself, `unlinked`, and its project reads every machine switch off, but those
  // its start row recorded for a confined session, lowered by the run's machine file (attempt-clone.mjs confinedMachine).
  const clone = current.includes('/runs/') ? attemptClone(current) : null;
  if (clone?.main) return { main: clone.main, current, attempt: clone };
  if (clone) return { main: current, current, attempt: clone, unlinked: true };
  return { main: gitDir === commonDir ? current : path.dirname(commonDir), current };
}

// The git folders of the checkout `cwd` is in, as absolute paths: { common, gitDir, top }, the folder every worktree
// shares, this checkout's own, and its top folder; null when git cannot answer. `options` are runGit's.
export function gitFolders(cwd, options) {
  const lines = lineOf(readFact(ROOTS_ARGS, cwd, options))?.split('\n');
  if (lines?.length !== 3) return null;
  const [common, gitDir, top] = lines;
  return { common, gitDir, top };
}

// The config files git reads beside a repository's own, as git itself resolves them under `env`: the user's
// (`git var GIT_CONFIG_GLOBAL`, one a line) and the system's (`git var GIT_CONFIG_SYSTEM`, wherever git was built to
// keep it, such as a package manager's prefix), each an absolute path. Neither is read. When git var lacks a lookup,
// only an explicit path is known. `options` are runGit's.
export function gitConfigFiles({ env = process.env, ...options } = {}) {
  const named = (name) => {
    const { status, stdout, error } = runGit(['var', name], path.parse(process.cwd()).root, { ...options, env });
    if (status === 0) return stdout.split('\n').map((line) => line.trim()).filter((line) => path.isAbsolute(line));
    if (status !== 129 || stdout !== '' || error) return [];
    const noSystem = env.GIT_CONFIG_NOSYSTEM;
    if (name === 'GIT_CONFIG_SYSTEM' && noSystem && !/^(?:0|false|no|off)$/iu.test(noSystem)) return [];
    const file = env[name];
    return typeof file === 'string' && path.isAbsolute(file) ? [file] : [];
  };
  return { user: named('GIT_CONFIG_GLOBAL'), system: named('GIT_CONFIG_SYSTEM') };
}

// The top folder of every checkout of the repository `cwd` is in: the checkout `cwd` is in, then each one `git worktree
// list` names that holds a work tree, so a bare entry, as a git folder kept apart lists itself, and a worktree whose
// folder is gone are dropped. Each listed path is exactly as git prints it. [] only when `cwd` is outside any repository:
// no folder at or above it holds a `.git`. Inside a repository every failure is null, a git missing from PATH, a stopped
// git, and a non-zero exit included: the list always names the main checkout, so a failed one leaves the
// checkouts unknown, and a caller that keeps files out of every checkout refuses. So is a git kept from the repository by
// GIT_CEILING_DIRECTORIES: the disk still shows a `.git` at or above `cwd`, so the list fails closed. An environment that
// sets GIT_DIR, GIT_WORK_TREE, or GIT_COMMON_DIR points git at a repository other than the one at `cwd`, or at another
// work tree of it, so its list would be wrong, not unknown: null too. `read` gives each git call's options, and its
// `env`, when given, is the environment that counts.
export function repositoryCheckouts(cwd, read = () => undefined) {
  const env = read()?.env ?? process.env;
  if (REDIRECTS.some((name) => env[name] !== undefined)) return null;
  const listed = runGit(['worktree', 'list', '--porcelain'], cwd, read());
  if (listed.status !== 0) return underGit(cwd) ? null : [];
  const roots = checkoutRoots(cwd, read());
  if (!roots) return null;
  const entries = listed.stdout.split('\n\n').filter((entry) => !entry.split('\n').includes('bare'));
  // Each path is the rest of its line, whatever that line holds.
  const paths = entries.map((entry) => entry.split('\n').find((line) => line.startsWith('worktree '))?.slice('worktree '.length));
  return [...new Set([roots.current, ...paths.filter((dir) => dir && holdsCheckout(dir))])];
}

// The variables that point git away from the repository its folder holds.
const REDIRECTS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR'];

// Whether git keeps a work tree at `dir`: a `.git` file or folder is there.
export const holdsCheckout = (dir) => isFile(path.join(dir, '.git')) || isDirectory(path.join(dir, '.git'));

// Whether `dir` or a folder above it holds a `.git` entry, where git looks for a repository. It reads the disk alone, so
// it answers when git does not, from where the system lands in `dir`, folded as text only when that does not resolve.
export function underGit(dir) {
  for (let current = systemReal(dir) ?? path.resolve(dir); ; current = path.dirname(current)) {
    if (isEntry(path.join(current, '.git'))) return true;
    if (path.dirname(current) === current) return false;
  }
}

// Whether git ignores `file` (absolute, or relative to `root`).
export function isIgnored(root, file) {
  const { status } = runGit(['check-ignore', '-q', '--', file], root);
  return status === 0 ? true : status === 1 ? false : null;
}

// The longest branch name isRefName takes, in UTF-8 bytes: a ledger row stays a fixed size (lib/session-prs.mjs).
export const REF_NAME_MAX_BYTES = 255;
// A control character, a space, or one of ~ ^ : ? * [ \, which git refuses anywhere in a ref name.
const REF_NAME_CHARACTER = /[\u0000- \u007f~^:?*[\\]/u;

// Whether `name` is a branch name git takes, by `git check-ref-format --branch`'s rules, within REF_NAME_MAX_BYTES:
// none of REF_NAME_CHARACTER; no `..`, `@{`, or `//`; no leading `-` or `/`; no trailing `/` or `.`; no part that starts
// with `.` or ends with `.lock`; and not `@`. Pure JS: it starts no process, so a value from a command or a ledger row
// never reaches git as an argument.
export function isRefName(name) {
  if (typeof name !== 'string' || name === '' || name === '@' || Buffer.byteLength(name) > REF_NAME_MAX_BYTES) return false;
  if (REF_NAME_CHARACTER.test(name) || name.includes('..') || name.includes('@{') || name.includes('//')) return false;
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) return false;
  return name.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}
