// `aidrian worktree new|cleanup`: the task worktree lifecycle, for the worktree-new and worktree-cleanup skills.
// `new` creates a worktree for a branch in the project's worktrees folder, runs config.json `git.worktrees.bootstrap`
// there, and refuses to call a worktree created while its `core.hooksPath` names nothing, where git starts no hook and
// says nothing about it (hooks-path.mjs). `cleanup` sorts the other worktrees into auto (a merged pull request's exact head, clean with no ignored files
// outside the `git.worktrees.disposable` folders, old enough), confirm (everything else, with the reasons), and skip, and
// removes auto rows plus the ones a person confirmed. `--only PATH` sorts that one worktree and no other, as a merge
// step that removes its own pull request's worktree needs. Its plan only reads: it writes nothing to the repository.
// Before it removes a worktree, execute runs config.json `git.worktrees.teardown` there, such as a command that stops the
// worktree's preview server; a teardown that fails or times out keeps the worktree unless `--force` is passed.
// Both print one JSON object; a problem is {"status":"blocked","phase","reason","next_step"} with exit 1.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';

import { CONFIG_ERROR, commandConfig, loadConfig } from './config.mjs';
import { forgeFor } from './forges/index.mjs';
import { isWithin } from './fs.mjs';
import { checkoutRoots, cloneGitProblem, hardenedArgs, isIgnored, withoutPathspecSettings } from './git.mjs';
import { noteWorktree, openStore } from './handoff-markers.mjs';
import { hooksPathProblem } from './hooks-path.mjs';
import { sessionIdentity } from './hosts/index.mjs';
import { readUnattendedMark } from './unattended-mark.mjs';
import { findProject, projectAt, projectCheckouts, stateDir, worktreesDir } from './project.mjs';
import { shellQuote } from './review/dispatch.mjs';
import { sweepDrafts } from './review/drafts.mjs';
import { usageLines } from './usage.mjs';

const SLUG = /^[A-Za-z0-9_+][A-Za-z0-9._+-]*$/;
const DAY_SEC = 24 * 60 * 60;
// A failed bootstrap reports the end of its output: the error is there, and the whole log would flood the context.
const OUTPUT_TAIL_LINES = 20;
// How long a teardown may run before it is stopped and counts as failed.
export const TEARDOWN_TIMEOUT_MS = 60_000;
// How much of a teardown's output is held while it runs; a result reports only the last lines of it.
const TEARDOWN_OUTPUT_KEPT = 64 * 1024;
// How long a teardown's output may still arrive after its shell exited, before its result stops waiting for it.
const TEARDOWN_DRAIN_MS = 100;
// The signals that cancel a cleanup from its terminal or its parent; each kills a running teardown's group first.
const CANCEL_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const GH_PR_LIMIT = 400;
// A confirm reason names at most this many ignored files; the row's `ignored` lists them all.
const IGNORED_SHOWN = 10;
// The squash check reads base's commits that touch the branch's files, named on the command line up to this many.
const PATHS_LIMIT = 500;

const OPTIONS = {
  base: { type: 'string' },
  slug: { type: 'string' },
  fetch: { type: 'boolean' },
  plan: { type: 'boolean' },
  'reuse-existing': { type: 'boolean' },
  'min-age': { type: 'string' },
  only: { type: 'string' },
  force: { type: 'boolean' },
};

export const commands = {
  worktree: {
    usage: 'new BRANCH [--base REF] [--slug NAME] [--fetch] [--plan] [--reuse-existing] | cleanup [plan|execute] [--only PATH] [--min-age 24h] [--force]',
    about: 'create a task worktree and run its bootstrap, or run its teardown and remove the worktrees whose work has merged (execute reads decisions on stdin)',
    async run(args) {
      const { values, positionals } = parseArgs({ args, allowPositionals: true, options: OPTIONS });
      const [action, target, ...extra] = positionals;
      try {
        if (action === 'new' && target && !extra.length) {
          return print(createWorktree({ branch: target, slug: values.slug, base: values.base, fetch: values.fetch, plan: values.plan, reuseExisting: values['reuse-existing'] }));
        }
        if (action === 'cleanup' && ['plan', 'execute', undefined].includes(target) && !extra.length) {
          const minAgeSec = parseDuration(values['min-age'] ?? '24h');
          const { only } = values;
          if (target !== 'execute') return print(planCleanup({ minAgeSec, only }));
          return print(await executeCleanup({ minAgeSec, only, force: Boolean(values.force), decisions: readDecisions(readFileSync(0, 'utf8')) }));
        }
      } catch (error) {
        console.log(JSON.stringify({ status: 'blocked', phase: error.phase ?? 'arguments', reason: error.message, ...(error.nextStep ? { next_step: error.nextStep } : {}) }));
        return 1;
      }
      console.error(usageLines('worktree', commands.worktree.usage, 'usage: ').join('\n'));
      return 1;
    },
  },
};

function print(result) {
  console.log(JSON.stringify(result));
  return 0;
}

const blocked = (phase, reason, nextStep) => Object.assign(new Error(reason), { phase, nextStep });

// The raw result of a command; `status` is 1 when it could not start. git runs hardened, as every plugin git call does
// (lib/git.mjs hardenedArgs), but for a call that passes `repositoryHooks: true`, which runs as the person's own git
// would, with the repository's hooks and config. git runs not at all in a project run's attempt clone that runGit would
// refuse, in the call's folder or the one `-C` names (lib/attempt-clone.mjs cloneGitProblem).
function run(command, args, { repositoryHooks = false, ...options } = {}) {
  if (command === 'git') {
    const folder = path.resolve(options.cwd ?? process.cwd(), args[0] === '-C' ? args[1] : '.');
    const refused = cloneGitProblem(folder);
    if (refused) return { status: 1, stdout: '', stderr: refused };
  }
  const hardened = command === 'git' && !repositoryHooks;
  // A hardened git runs with no pathspec setting of the caller's environment, as runGit's do; one with the repository's
  // hooks runs as the person's own git would, and its hooks get the caller's environment as it is.
  const gitEnv = hardened ? withoutPathspecSettings(options.env) : options.env;
  const spawned = hardened ? { args: hardenedArgs(args), env: { ...gitEnv, GIT_NO_REPLACE_OBJECTS: '1' } } : { args, env: gitEnv };
  const result = spawnSync(command, spawned.args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options, ...(spawned.env ? { env: spawned.env } : {}) });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? result.error?.message ?? '' };
}

const git = (root, args, options) => run('git', ['-C', root, ...args], options);
const failure = (result) => result.stderr.trim() || result.stdout.trim() || `exited ${result.status}`;
const tail = (text) => text.trim().split('\n').slice(-OUTPUT_TAIL_LINES).join('\n');

// Runs config.json `git.worktrees.teardown`, `command`, in the worktree `dir`, as createWorktree runs its bootstrap:
// `sh -c` with the caller's environment, but as the leader of its own process group. After `timeoutMs` it kills that whole
// group with SIGKILL, which no process in it can trap or ignore, so the shell, the command it waits on, and any child it
// sent to the background all stop, and cleanup always goes on. Only a process that left the group, as `setsid` does,
// outlives the kill, and once the shell exits its result waits at most TEARDOWN_DRAIN_MS more for output, so such a
// process, holding the pipes open, never turns a shell's exit into a timeout. Its own group keeps a terminal's Ctrl-C from
// reaching it, so while it runs, SIGINT, SIGTERM, or SIGHUP to this process, `signals`, kills that group the same way;
// with no other handler for that signal, it is then raised again, and ends this process as it would have.
// Resolves { exit, timed_out, output }: `exit` is the shell's exit status, null when the command did not end on its own
// or never started, `output` the end of its stdout and stderr, and of the error that kept it from starting. It never rejects.
export function runTeardown(command, dir, { timeoutMs = TEARDOWN_TIMEOUT_MS, spawn: start = spawn, kill = process.kill, signals = process } = {}) {
  return new Promise((resolve) => {
    let output = '';
    let timedOut = false;
    let timer = null;
    let drain = null;
    let child;
    const stopGroup = () => {
      try {
        kill(-child.pid, 'SIGKILL');
      } catch {
        // The group is already gone.
      }
    };
    const release = () => {
      for (const signal of CANCEL_SIGNALS) signals.off(signal, cancel);
    };
    function cancel(signal) {
      stopGroup();
      release();
      if (signals.listenerCount(signal) === 0) kill(signals.pid, signal);
    }
    const done = (exit, error) => {
      clearTimeout(timer);
      clearTimeout(drain);
      release();
      resolve({ exit, timed_out: timedOut, output: tail(`${output}${error ? error.message : ''}`) });
    };
    try {
      child = start('sh', ['-c', command], { cwd: dir, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      // Node throws before it starts anything on an argument it refuses, such as one with a NUL in it.
      return done(null, error);
    }
    for (const signal of CANCEL_SIGNALS) signals.on(signal, cancel);
    const keep = (chunk) => {
      output = `${output}${chunk}`.slice(-TEARDOWN_OUTPUT_KEPT);
    };
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', keep);
    }
    child.on('error', (error) => done(null, error));
    child.on('close', (exit) => done(exit));
    // `close` waits for both pipes too. A process the teardown handed work to that left the group may hold them open
    // after the shell exited, so once the shell exits, its status stands, and the pipes get only a moment to drain.
    child.on('exit', (exit) => {
      clearTimeout(timer);
      drain = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        done(exit);
      }, TEARDOWN_DRAIN_MS);
    });
    timer = setTimeout(() => {
      timedOut = true;
      stopGroup();
      // A process outside the group may still hold the pipes open; the result does not wait for it.
      child.stdout.destroy();
      child.stderr.destroy();
      done(null);
    }, timeoutMs);
  });
}

// Runs the teardown `command`, when there is one, in `dir` with `runner`: { torn, problem }, `torn` the fields a row
// carries ({ teardown: result }, or none), and `problem` why it failed, or null. A runner that throws or rejects fails
// this row's teardown, with its message as the output, and never the whole cleanup.
async function tearDown(command, dir, runner) {
  if (!command) return { torn: {}, problem: null };
  let result;
  try {
    result = await runner(command, dir);
  } catch (error) {
    result = { exit: null, timed_out: false, output: tail(error.message) };
  }
  return { torn: { teardown: result }, problem: teardownProblem(result) };
}

// Why a teardown result counts as failed, or null when it passed.
function teardownProblem(result) {
  if (result.timed_out) return `timed out after ${TEARDOWN_TIMEOUT_MS / 1000} s`;
  if (result.exit !== 0) return result.exit === null ? 'did not exit' : `exited ${result.exit}`;
  return null;
}

// The repository context every step needs: the main checkout, the current checkout, the config, and the base ref.
function context(cwd) {
  const roots = checkoutRoots(cwd);
  if (!roots) throw blocked('preconditions', `${cwd} is not inside a git repository`);
  const project = projectAt(cwd);
  const config = projectConfig(project);
  const hasOrigin = git(roots.main, ['remote', 'get-url', 'origin']).status === 0;
  const remoteDefault = `origin/${config.git.defaultBranch}`;
  const base = hasOrigin && git(roots.main, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remoteDefault}`]).status === 0 ? remoteDefault : config.git.defaultBranch;
  return { ...roots, project, config, hasOrigin, base };
}

// The project's config. A config.json with errors blocks the run in the `config` phase, before any change.
function projectConfig(project) {
  try {
    return commandConfig(project);
  } catch (error) {
    if (error.code !== CONFIG_ERROR) throw error;
    throw blocked('config', error.message, 'Fix config.json; aidrian check lists every problem.');
  }
}

// Plans or creates the worktree for `branch`. A new branch starts at `base` (origin/<defaultBranch>, or the local
// default branch without one) with no upstream, so a bare `git push` cannot target the default branch. An existing
// local or remote branch is reused only with `reuseExisting`, after a person approved the plan that named it.
// `git worktree add` runs with the repository's hooks, as it would by hand, so a post-checkout hook a project's setup
// relies on (husky, pre-commit, git-lfs) runs in the new worktree. Once it is made, it is recorded for the session that
// ran the command, by `env` (recordWorktree). The command runs as the process that called it, inside
// a confined session's sandbox when an issue session runs it, so it has no more rights than a hand-typed
// `git worktree add` there. A project run's attempt clones are lib/project-start.mjs's, made with hardened git.
export function createWorktree({ branch, slug, base, fetch = false, plan = false, reuseExisting = false }, { cwd = process.cwd(), env = process.env } = {}) {
  const ctx = context(cwd);
  if (run('git', ['check-ref-format', '--branch', branch]).status !== 0) throw blocked('validate', `invalid branch name: ${branch}`);
  const name = slug ?? branch.split('/').pop();
  if (!SLUG.test(name)) throw blocked('validate', `invalid worktree folder name: ${name}`, 'Pass --slug with letters, digits, ".", "_", "+", or "-".');
  if (fetch && ctx.hasOrigin) {
    const fetched = git(ctx.main, ['fetch', 'origin']);
    if (fetched.status !== 0) throw blocked('fetch', failure(fetched), 'Retry without --fetch to use the local refs.');
  }
  const baseRef = base ?? ctx.base;
  const resolved = git(ctx.main, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
  if (resolved.status !== 0) throw blocked('resolve-base', `base ref not found: ${baseRef}`, 'Pass --base with a ref that exists, or --fetch.');

  const folder = worktreesDir(ctx.project, { config: ctx.config });
  const rel = path.relative(ctx.main, folder);
  // isWithin, not a `..` prefix: a folder of the repository named `..trees` would otherwise read as one outside it,
  // and skip the git-ignore this check requires of every worktrees folder the repository holds.
  if (isWithin(ctx.main, folder) && isIgnored(ctx.main, `${folder}/`) === false) {
    throw blocked('preconditions', `${folder} is inside the repository but not git-ignored`, `Add "${rel.split(path.sep).join('/')}/" to .gitignore (aidrian init does), or set git.worktrees.dir.`);
  }
  const dir = path.join(folder, name);
  if (existsSync(dir)) throw blocked('validate-path', `the worktree folder already exists: ${dir}`, 'Use it, or pass another --slug.');
  const holder = listWorktrees(ctx.main).find((worktree) => worktree.branch === branch);
  if (holder) throw blocked('validate-branch', `${branch} is checked out in ${holder.path}`, `Work in ${holder.path}.`);

  let mode = 'new';
  let addArgs = ['worktree', 'add', '--no-track', '-b', branch, dir, baseRef];
  let fetchBranch = false;
  if (git(ctx.main, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0) {
    mode = 'reuse-local';
    addArgs = ['worktree', 'add', dir, branch];
  } else if (ctx.hasOrigin) {
    const tracked = git(ctx.main, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`]).status === 0;
    const remote = tracked ? { status: 0 } : git(ctx.main, ['ls-remote', '--exit-code', '--heads', 'origin', branch]);
    if (remote.status === 0) {
      mode = 'reuse-remote';
      fetchBranch = !tracked;
      addArgs = ['worktree', 'add', '--track', '-b', branch, dir, `origin/${branch}`];
    } else if (remote.status !== 2) {
      throw blocked('inspect-remote', failure(remote), 'Fix access to origin, or retry with --fetch; a branch is not created while its remote state is unknown.');
    }
  }

  const report = { worktree_path: dir, branch, branch_mode: mode, base: baseRef, base_sha: resolved.stdout.trim(), bootstrap: ctx.config.git.worktrees.bootstrap };
  if (plan) return { status: 'planned', ...report };
  if (mode !== 'new' && !reuseExisting) {
    throw blocked('confirm-reuse', `the branch already exists (${mode}): ${branch}`, 'Run again with --reuse-existing once the reuse is approved.');
  }
  if (fetchBranch) {
    const fetched = git(ctx.main, ['fetch', 'origin', `refs/heads/${branch}:refs/remotes/origin/${branch}`]);
    if (fetched.status !== 0) throw blocked('fetch-branch', failure(fetched), `Fetch ${branch} from origin, then run again.`);
  }
  const added = git(ctx.main, addArgs, { repositoryHooks: true });
  if (added.status !== 0) throw blocked('create', failure(added), 'Fix the git error and run again; nothing was removed.');
  recordWorktree(ctx, dir, env);
  const bootstrap = ctx.config.git.worktrees.bootstrap;
  if (bootstrap) {
    const setup = run('sh', ['-c', bootstrap], { cwd: dir });
    if (setup.status !== 0) {
      throw blocked('bootstrap', `the worktree ${dir} was created, but its bootstrap failed:\n${tail(`${setup.stdout}${setup.stderr}`)}`, rerun(dir, bootstrap));
    }
  }
  const hooks = hooksPathProblem(dir);
  if (hooks) throw blocked('hooks', `the worktree ${dir} was created, but no git hook can run in it: ${hooks}`, hooksNextStep(ctx, dir, bootstrap));
  return { status: 'created', ...report };
}

// The one shell line that runs `bootstrap` again inside `dir`, for a session to rerun after it fixed what failed.
function rerun(dir, bootstrap) {
  return `sh -c ${shellQuote(`command cd ${shellQuote(dir)} || exit 1; ${bootstrap}`)}`;
}

// This project's own folder inside the new checkout `dir`: the place it holds in the checkout the command was called
// from, carried over, since both checkouts hold the same tree. The checkout's top when the project is at the top, and
// when the project folder lies outside that checkout, which no relative place describes. isWithin asks that question,
// since a folder of the checkout named `..app` is a project of it, and a `..` prefix would read it as one outside.
function projectIn(ctx, dir) {
  if (!isWithin(ctx.current, ctx.project.root)) return dir;
  return path.join(dir, path.relative(ctx.current, ctx.project.root));
}

// What to do about a new worktree whose `core.hooksPath` names nothing (hooks-path.mjs). The hooks folder a project
// installs, such as husky's `.husky/_`, is git-ignored and built by that install, so it is in the main checkout and
// not in a worktree that never ran it: the bootstrap is where a project puts that install, and a project that
// configured no bootstrap at all is told which key holds it, by the file's own path, since a relative one names a
// different file read from another folder or another project of the same repository. Both fixes run inside the worktree
// this run made and left, since removing it would leave its branch behind and send the next run to `confirm-reuse`, and
// both end at the command that judges the repair, because a bootstrap can exit 0 and still leave the folder missing.
// A rerun line is offered only for the value configured now, which is not the one a fix to that value would run.
// Every command the message offers stands alone on its own line, and every path in one is quoted, as the rerun line
// quotes its own: the worktrees folder sits under a repository whose path a person chose, so a space in it would
// arrive as two arguments, and prose around a command joins its last argument, where a sentence's own period would
// name a folder that is not there and send the judging check up to the main checkout's project, which passes.
// The check is given this project's own place in the new checkout, not the checkout's top: `aidrian check` searches
// upward, so a repository whose project folder sits under a subdirectory would be judged by its root project, or by
// none, while the worktree it was asked about still has no hooks.
function hooksNextStep(ctx, dir, bootstrap) {
  const key = `git.worktrees.bootstrap in ${path.resolve(ctx.project.root, ctx.project.paths.config)}`;
  const run = bootstrap
    ? `Make ${key} install this checkout's git hooks, then run its new value inside ${dir}; the value configured now is the first line below.`
    : `Set ${key} to the command that installs this project's packages and its git hooks, then run it inside ${dir}.`;
  const commands = bootstrap ? [rerun(dir, bootstrap)] : [];
  commands.push(`aidrian check --project ${shellQuote(projectIn(ctx, dir))}`);
  return [`${run} Then confirm the hooks with the last line below, since a bootstrap can exit 0 and leave the folder missing.`, ...commands].join('\n');
}

// Records the worktree `dir` that createWorktree made for the session its host names in `env` (hosts/index.mjs
// sessionIdentity), in the project's continuation store (handoff-markers.mjs noteWorktree), so a session no Human attends
// and its subagents write it as their own (docs/hooks.md#agent-gates). The store is the one the agent gate hook opens for
// the session: that of the project at its unattended mark's root (unattended-mark.mjs readUnattendedMark), under that
// project's config, so neither a worktree whose own config moves state.dir nor another project of the same repository,
// as in a monorepo, sends the record where the hook never looks. A session with no such mark, which the hook holds to no
// allowlist, records in the store of the caller's project at the main checkout. With no session, a store that is
// refused, or a write that fails, the worktree stands unrecorded, and such a session writes there only as it could before.
function recordWorktree(ctx, dir, env) {
  const { session } = sessionIdentity(env);
  if (!session) return;
  try {
    const mark = readUnattendedMark(session, { env });
    const marked = typeof mark?.root === 'string' ? findProject(mark.root) : null;
    const project = marked ?? ((ctx.main !== ctx.current && findProject(path.join(ctx.main, path.relative(ctx.current, ctx.project.root)))) || ctx.project);
    const { config } = loadConfig(project);
    const store = openStore(stateDir(project, { config, env }), { checkouts: projectCheckouts(project), maxChain: config.session.handoff.maxChain });
    noteWorktree(store, session, realpathSync(dir));
  } catch {
    // The worktree is made; only its record is missing.
  }
}

// `git worktree list --porcelain` as [{ path, main, head, branch, locked, prunable }]. The first entry is the main
// checkout, which `main` marks: its path is not always the folder (a separate git folder is listed in its place).
// `timeoutMs` stops a git that does not answer in time, by `killSignal` when given, which then throws as a failed list:
// `aidrian session snapshot` passes git's own limit and SIGKILL, and cleanup waits as long as git takes.
export function listWorktrees(main, { timeoutMs, killSignal } = {}) {
  const limit = { ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }), ...(killSignal === undefined ? {} : { killSignal }) };
  const listed = git(main, ['worktree', 'list', '--porcelain'], limit);
  if (listed.status !== 0) throw blocked('inspect-worktrees', failure(listed));
  return listed.stdout.split('\n\n').filter((block) => block.startsWith('worktree ')).map((block, index) => {
    const lines = block.split('\n');
    const value = (key) => lines.find((line) => line === key || line.startsWith(`${key} `))?.slice(key.length + 1);
    return {
      path: value('worktree'),
      main: index === 0,
      head: value('HEAD') ?? null,
      branch: value('branch')?.replace(/^refs\/heads\//, '') ?? null,
      locked: lines.some((line) => line === 'locked' || line.startsWith('locked ')),
      prunable: lines.some((line) => line === 'prunable' || line.startsWith('prunable ')),
    };
  });
}

// `30m`, `2h`, `1d`, or bare seconds; `0` turns the age guard off.
export function parseDuration(text) {
  const match = /^(\d+)([smhd]?)$/.exec(String(text).trim());
  if (!match) throw blocked('arguments', `invalid --min-age: ${text} (use seconds, or 30m, 2h, 1d)`);
  return Number(match[1]) * { '': 1, s: 1, m: 60, h: 3600, d: DAY_SEC }[match[2]];
}

// Head commits of merged pull requests, by branch name, or null when gh cannot answer (absent, offline, no GitHub).
// `repo` names the repository to the forge, as its repository check gives it, `timeoutMs` bounds the forge's call, and
// `killSignal` stops it there: `aidrian session snapshot` passes all three, with SIGKILL, and cleanup none.
export function mergedHeads(main, { repo = null, timeoutMs = null, killSignal = null } = {}) {
  try {
    const heads = new Map();
    const fields = 'headRefName,headRefOid';
    for (const { headRefName, headRefOid } of forgeFor(main, { timeoutMs, killSignal }).mergedChanges(GH_PR_LIMIT, { fields, ...(repo ? { repo } : {}) })) {
      if (headRefName && headRefOid) heads.set(headRefName, [...(heads.get(headRefName) ?? []), headRefOid]);
    }
    return heads;
  } catch {
    return null;
  }
}

// Sorts every worktree. Auto needs proof that nothing is lost: HEAD is exactly a merged pull request's head, the tree is
// clean and holds no git-ignored file, such as a `.env`, outside the folders config.json `git.worktrees.disposable` names,
// such as `node_modules/`, and the worktree is old enough. A merge seen only by git (HEAD already on the base, or the
// same change squashed into it) is also true of a branch created a minute ago with no commits, so it only frames the
// confirm question. `only`, a worktree's path (relative to `cwd`), sorts that worktree alone and lists no other. Any
// `only` that is not null counts as given: an empty one, or a path that is not exactly one worktree's own folder with
// symlinks resolved, blocks the run before gh is asked, so it never widens to every worktree. The age and
// current-worktree rules still apply.
export function planCleanup({ minAgeSec = DAY_SEC, only = null } = {}, { cwd = process.cwd(), heads = mergedHeads, now = Date.now() } = {}) {
  const ctx = context(cwd);
  let worktrees = listWorktrees(ctx.main);
  const scoped = only !== null && only !== undefined;
  if (scoped) {
    if (!String(only).trim()) throw blocked('validate', '--only is empty: name the worktree folder to clean up', 'Pass a worktree folder that git worktree list shows.');
    const wanted = realPath(path.resolve(cwd, String(only)));
    worktrees = worktrees.filter((worktree) => realPath(worktree.path) === wanted);
    if (!worktrees.length) throw blocked('validate', `--only names no worktree: ${only}`, 'Pass a worktree folder that git worktree list shows.');
    if (worktrees.length > 1) throw blocked('validate', `--only matches ${worktrees.length} worktrees: ${worktrees.map((worktree) => worktree.path).join(', ')}`, 'Pass the folder of exactly one worktree.');
  }
  const merged = heads(ctx.main);
  const out = {
    status: 'planned', base: ctx.base, gh_available: merged !== null, min_age_sec: minAgeSec, only: scoped ? worktrees[0].path : null,
    disposable: ctx.config.git.worktrees.disposable, teardown: ctx.config.git.worktrees.teardown, auto: [], confirm: [], skip: [],
  };
  for (const worktree of worktrees) {
    const row = classify(worktree, ctx, merged, minAgeSec, now);
    out[row.bucket].push(row);
  }
  return out;
}

function classify(worktree, ctx, merged, minAgeSec, now) {
  const { path: dir, branch, head } = worktree;
  const skip = (reason) => ({ bucket: 'skip', path: dir, branch, reason });
  if (worktree.main) return skip('main checkout');
  if (realPath(dir) === realPath(ctx.current)) return skip('current worktree');
  if (worktree.locked) return skip('locked');
  if (worktree.prunable) return skip('folder is gone; cleanup execute prunes it');
  const age = ageSec(dir, now);
  if (age !== null && age < minAgeSec) return skip(`too new: ${Math.floor(age / 3600)}h old, under --min-age`);

  const { changes, ignored, disposable } = treeState(dir, ctx.config.git.worktrees.disposable);
  const oids = (branch && merged?.get(branch)) ?? [];
  const exact = oids.includes(head);
  const reasons = [];
  if (exact) reasons.push('merged pull request');
  else if (oids.some((oid) => git(ctx.main, ['merge-base', '--is-ancestor', oid, head]).status === 0)) reasons.push('commits after its merged pull request');
  else if (head && git(ctx.main, ['merge-base', '--is-ancestor', head, ctx.base]).status === 0) reasons.push(`already in ${ctx.base}; no merged pull request confirms it`);
  else if (head && patchMerged(ctx.main, head, ctx.base)) reasons.push(`its changes are in ${ctx.base}; no merged pull request confirms it`);
  else reasons.push(`not merged into ${ctx.base}`);
  if (changes === null) reasons.push('git status failed');
  else if (changes > 0) reasons.push(`${changes} uncommitted change${changes === 1 ? '' : 's'}`);
  if (ignored.length) {
    const more = ignored.length > IGNORED_SHOWN ? `, and ${ignored.length - IGNORED_SHOWN} more` : '';
    reasons.push(`${ignored.length} git-ignored file${ignored.length === 1 ? '' : 's'}, removed with it: ${ignored.slice(0, IGNORED_SHOWN).join(', ')}${more}`);
  }
  // A detached HEAD's commits that no branch, remote branch, or tag holds go with its worktree: null when git cannot say.
  const unreachable = branch === null && head ? onNoBranch(ctx.main, head) : 0;
  if (unreachable === null) reasons.push('detached HEAD: git could not tell whether a branch holds its commits');
  else if (unreachable > 0) reasons.push(`detached HEAD: ${unreachable} commit${unreachable === 1 ? '' : 's'} on no branch, lost when it is removed`);
  if (age === null) reasons.push('age unknown');
  // `unless-moved` where every commit on the branch is in the merged pull request: the branch goes only while it still
  // points at the inspected `head`. Otherwise `if-merged`: `git branch -d`, which git refuses for unmerged work.
  const row = {
    path: dir, branch, head, reasons, dirty: changes !== 0, ignored, disposable, unreachable,
    branch_delete: branch ? (exact ? 'unless-moved' : 'if-merged') : null,
  };
  return { bucket: exact && changes === 0 && !ignored.length && age !== null ? 'auto' : 'confirm', ...row };
}

// A worktree's files as git status sees them: { changes, ignored, disposable }. `changes` counts tracked and untracked
// changes, null when git status fails. The git-ignored files and folders, which `git worktree remove` deletes too, split
// in two: `disposable` lists those inside a folder named in `folders` (config.json `git.worktrees.disposable`), at any
// depth, as `packages/a/node_modules/` is; `ignored` lists the rest. `--ignored=matching` lists what an ignore pattern
// matches, so a folder that holds only ignored files is not listed whole, as `packages/` would be.
function treeState(dir, folders) {
  const status = git(dir, ['status', '--porcelain', '--ignored=matching']);
  if (status.status !== 0) return { changes: null, ignored: [], disposable: [] };
  const lines = status.stdout.split('\n').filter(Boolean);
  const all = lines.filter((line) => line.startsWith('!! ')).map((line) => line.slice(3));
  // A folder is every part of the path but the last, and the last too when git lists a folder (`node_modules/`).
  const inDisposable = (entry) => entry.split('/').slice(0, -1).some((part) => folders.includes(part));
  return { changes: lines.length - all.length, ignored: all.filter((entry) => !inDisposable(entry)), disposable: all.filter(inDisposable) };
}

// Every path git status lists in `dir`, tracked changes, untracked files, and git-ignored files outside the `folders`
// (config.json `git.worktrees.disposable`), as a Map of path to its status record (see records), or null when git status
// or git ls-files fails: what a teardown must not add or change, staged or not. Unlike treeState, which may list a whole
// folder as `?? exports/` or `!! cache/`, it lists each file in it, so a file added inside a folder git already listed
// is still new; only a nested repository stays one entry, `exports/`, untracked, ignored, or a gitlink (see foldersIn).
// The disposable exemption covers only git-ignored files, as for classify: an untracked file in `build/` counts. Those folders are left out by pathspec, so git lists none of the files in a large `node_modules/`.
function filesIn(dir, folders) {
  const glob = (folder) => `:(exclude,glob)**/${folder.replace(/[*?[\\]/gu, '\\$&')}/**`;
  const untracked = git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=no']);
  const ignored = git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=traditional', '--', '.', ...folders.map(glob)]);
  const staged = git(dir, ['ls-files', '--stage', '-z']);
  if (untracked.status !== 0 || ignored.status !== 0 || staged.status !== 0) return null;
  return new Map([...records(untracked.stdout), ...records(ignored.stdout), ...gitlinks(dir, staged.stdout)]);
}

// Each gitlink of `git ls-files --stage -z` output, an index entry of mode 160000, as [`folder/`, '160000'], when its
// folder holds anything: a nested repository committed or staged in the worktree. Git keeps only its commit, so git status
// lists none of its files and a forced removal deletes them, its own commits included; foldersIn then refuses the row.
// The index is one cheap read, where a walk for every `.git` below the root would cross `node_modules/`; an untracked or
// git-ignored nested repository git status already lists as `exports/`. An empty folder, as an uninitialized submodule
// leaves, holds nothing to lose.
function gitlinks(dir, stdout) {
  const files = stdout.split('\0').filter((entry) => entry.startsWith('160000 ')).map((entry) => entry.slice(entry.indexOf('\t') + 1));
  return files.filter((file) => holdsAnything(path.join(dir, file))).map((file) => [`${file}/`, '160000']);
}

// Whether `folder` exists and holds any entry.
function holdsAnything(folder) {
  try {
    return readdirSync(folder).length > 0;
  } catch {
    return false;
  }
}

// Each entry of `git status --porcelain=v1 -z` output as [path, record]: the record is its two status letters, such as
// `??`, `!!`, `A `, or ` M`, and for a rename or copy the old path, which git gives as one more field.
function records(stdout) {
  const fields = stdout.split('\0');
  const out = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (!field) continue;
    const moved = /^[RC]|^.[RC]/u.test(field);
    out.push([field.slice(3), moved ? `${field.slice(0, 2)} ${fields[index + 1]}` : field.slice(0, 2)]);
    if (moved) index += 1;
  }
  return out;
}

// How many commits reachable from `head` no local branch, remote branch, or tag holds; null when git cannot say.
function onNoBranch(main, head) {
  const counted = git(main, ['rev-list', '--count', head, '--not', '--branches', '--remotes', '--tags']);
  return counted.status === 0 ? Number(counted.stdout.trim()) : null;
}

// Seconds since the worktree was created: the birth (else change) time of its `.git` file. Null when unreadable.
function ageSec(dir, now) {
  try {
    const stat = statSync(path.join(dir, '.git'));
    return Math.floor((now - (stat.birthtimeMs || stat.mtimeMs)) / 1000);
  } catch {
    return null;
  }
}

// A squash merge: the branch's whole change since its merge base has the same patch id as one of base's commits since
// then, as `git cherry` would judge a commit of it. It only reads: the patch ids come from diff and log output.
function patchMerged(main, head, base) {
  const mergeBase = git(main, ['merge-base', head, base]);
  if (mergeBase.status !== 0) return false;
  const from = mergeBase.stdout.trim();
  const diff = ['--no-color', '--no-ext-diff', '--no-textconv'];
  const [own] = patchIds(main, ['diff', ...diff, from, head]);
  const names = git(main, ['diff', '--name-only', '-z', from, head]);
  if (!own || names.status !== 0) return false;
  // Only a commit that touches the same files can hold the same patch; --full-diff still shows the whole commit.
  const files = names.stdout.split('\0').filter(Boolean);
  const only = files.length <= PATHS_LIMIT ? ['--full-diff', '--', ...files] : [];
  return patchIds(main, ['--literal-pathspecs', 'log', '-p', '--no-merges', ...diff, `${from}..${base}`, ...only]).includes(own);
}

// The patch id of each patch the git command prints, in order; none when it fails.
function patchIds(main, args) {
  const patches = git(main, args);
  if (patches.status !== 0 || !patches.stdout) return [];
  const ids = run('git', ['-C', main, 'patch-id', '--stable'], { input: patches.stdout });
  return ids.status === 0 ? ids.stdout.split('\n').filter(Boolean).map((line) => line.split(' ')[0]) : [];
}

// The decisions JSON on stdin: { "<worktree path>": "delete" | "keep" }, `{}` for none. Empty or other input fails, so
// a lost pipe or a typo never runs as "no decisions".
function readDecisions(raw) {
  if (!raw.trim()) throw new Error('execute reads its decisions as JSON on stdin: {"<path>": "delete" | "keep"}, or {} for none');
  let decisions;
  try {
    decisions = JSON.parse(raw);
  } catch {
    decisions = null;
  }
  if (!decisions || typeof decisions !== 'object' || Array.isArray(decisions)) {
    throw new Error('decisions must be a JSON object: {"<path>": "delete" | "keep"}, or {} for none');
  }
  const bad = Object.values(decisions).find((decision) => decision !== 'delete' && decision !== 'keep');
  if (bad !== undefined) throw new Error(`${JSON.stringify(bad)} is not a decision: use "delete" or "keep"`);
  return decisions;
}

// Sorts again, then removes every auto row and every confirm row whose path `decisions` marks "delete". A decision's
// path and a row's match with symlinks resolved, so `/tmp/x` names the row git lists as `/private/tmp/x`; a decision
// that names no row is reported in `unmatched`. A row with uncommitted changes, or a detached HEAD with commits on no
// branch, needs both that decision and `force`. Another session may commit while this runs, so a row whose HEAD moved,
// or whose tree gained changes or ignored files, is refused with its branch kept. Branches go with their worktree;
// `git worktree prune` ends it. With `only`, the plan holds that one worktree, so nothing else is removed.
// Each row about to go first runs the plan's `teardown` in its folder (runTeardown, or the `teardown` runner a test
// passes), and its result rides on the row as `teardown`. One that fails or times out refuses the row, worktree and branch
// kept; with `force` the row is removed anyway and its `teardown_error` says the teardown failed. No teardown runs nothing.
// After a teardown the row is checked again, as above, and, forced or not, against every path git status listed just
// before the teardown: a file the teardown or another session wrote or staged meanwhile, such as a git-ignored `.env`,
// refuses the row instead of going with the worktree, since a delete decision and `force` covered only the inspected
// worktree. A row whose files git cannot list just before the teardown is refused without running it, and so is one
// where git lists a folder whole, such as a nested repository, or whose index holds one as a gitlink: a file the
// teardown adds inside it would change nothing, and a forced removal would delete the repository's own commits.
// The run is async only for the teardown, so its timeout can kill the teardown's whole process group.
// Without `only`, it then removes the drafts of every merged or closed pull request from the state folder's `tmp/`
// (review/drafts.mjs), reported in `drafts`; an open pull request's, or one whose state cannot be read, are kept.
export async function executeCleanup({ minAgeSec = DAY_SEC, only = null, force = false, decisions = {} } = {}, { cwd = process.cwd(), heads = mergedHeads, now = Date.now(), sweep = sweepDrafts, teardown = runTeardown } = {}) {
  const plan = planCleanup({ minAgeSec, only }, { cwd, heads, now });
  const { main } = checkoutRoots(cwd);
  const decided = new Map(Object.entries(decisions).map(([key, decision]) => [realPath(key), { key, decision }]));
  const rows = [...plan.auto, ...plan.confirm, ...plan.skip].map((row) => realPath(row.path));
  const unmatched = [...decided].filter(([real]) => !rows.includes(real)).map(([, { key }]) => key);
  const out = { status: 'done', removed: [], kept: [], refused: [], failed: [], unmatched };
  const remove = async (row, forced) => {
    const changed = changedSinceInspected(row, forced, plan.disposable);
    if (changed) return out.refused.push({ path: row.path, reason: `changed after it was inspected: ${changed}; kept with its branch, run cleanup again` });
    const before = plan.teardown ? filesIn(row.path, plan.disposable) : null;
    if (plan.teardown && before === null) return out.refused.push({ path: row.path, reason: 'could not list its files before its teardown: git status failed; kept with its branch, run cleanup again' });
    const opaque = plan.teardown ? foldersIn(before) : [];
    if (opaque.length) return out.refused.push({ path: row.path, reason: `holds a nested repository or an unlisted folder, which git cannot list file by file: ${opaque.slice(0, IGNORED_SHOWN).join(', ')}; kept with its branch. Move it out of the worktree or delete it, then run cleanup again` });
    const { torn, problem } = await tearDown(plan.teardown, row.path, teardown);
    if (problem && !force) return out.refused.push({ path: row.path, reason: `its teardown ${problem}; kept with its branch. Fix what stops it, or remove with --force`, ...torn });
    const changedByTeardown = plan.teardown ? changedSinceInspected(row, forced, plan.disposable) ?? filesChanged(before, filesIn(row.path, plan.disposable)) : null;
    if (changedByTeardown) return out.refused.push({ path: row.path, reason: `changed while its teardown ran: ${changedByTeardown}; kept with its branch, run cleanup again`, ...torn });
    const removed = git(main, ['worktree', 'remove', ...(forced ? ['--force'] : []), row.path]);
    if (removed.status !== 0) return out.failed.push({ path: row.path, error: failure(removed), ...torn });
    const entry = { path: row.path, branch: row.branch, branch_deleted: false, ...torn, ...(problem ? { teardown_error: `its teardown ${problem}; removed anyway with --force` } : {}) };
    if (row.branch_delete) {
      const deleted = row.branch_delete === 'unless-moved' ? deleteBranchAt(main, row.branch, row.head) : git(main, ['branch', '-d', row.branch]);
      entry.branch_deleted = deleted.status === 0;
      if (!entry.branch_deleted) entry.branch_error = failure(deleted);
    }
    return out.removed.push(entry);
  };
  for (const row of plan.auto) await remove(row, false);
  for (const row of plan.confirm) {
    if (decided.get(realPath(row.path))?.decision !== 'delete') out.kept.push(row.path);
    else if (row.dirty && !force) out.refused.push({ path: row.path, reason: 'uncommitted changes: needs --force as well as the delete decision' });
    else if (row.unreachable !== 0 && !force) out.refused.push({ path: row.path, reason: 'commits on no branch: needs --force as well as the delete decision' });
    else await remove(row, row.dirty);
  }
  git(main, ['worktree', 'prune']);
  if (only === null || only === undefined) {
    try {
      out.drafts = sweep(projectAt(cwd));
    } catch (error) {
      out.drafts = { removed: [], kept: [], failed: [{ pr: null, file: null, error: error.message }] };
    }
  }
  return out;
}

// What changed in a row since classify read it, or null: its HEAD, or, unless the removal is forced, its clean tree and
// its list of ignored files outside the `disposable` folders.
function changedSinceInspected(row, forced, disposable) {
  const head = git(row.path, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const current = head.status === 0 ? head.stdout.trim() : null;
  if (!row.head || current !== row.head) return `HEAD moved from ${row.head ?? 'unknown'} to ${current ?? 'unknown'}`;
  if (forced) return null;
  const { changes, ignored } = treeState(row.path, disposable);
  if (changes === null) return 'git status failed';
  if (changes > 0) return 'uncommitted changes appeared';
  const added = ignored.filter((file) => !row.ignored.includes(file));
  return added.length ? `git-ignored files appeared: ${added.slice(0, IGNORED_SHOWN).join(', ')}` : null;
}

// What `after` lists that `before` did not, both filesIn results, or null: the paths that appeared, and those whose status
// record changed, as a file staged in the meantime. A forced removal was decided on the worktree as inspected, so a file a
// teardown wrote or staged, such as a `.env` or an export, is never deleted with it, even in a folder that already held
// files. A git status that failed either time counts as a change.
function filesChanged(before, after) {
  if (before === null || after === null) return 'git status failed';
  const opaque = foldersIn(after);
  if (opaque.length) return `a nested repository or an unlisted folder appeared, which git cannot list file by file: ${opaque.slice(0, IGNORED_SHOWN).join(', ')}`;
  const added = [...after.keys()].filter((file) => !before.has(file));
  const changed = [...after].filter(([file, record]) => before.has(file) && before.get(file) !== record).map(([file]) => file);
  const shown = (label, files) => (files.length ? [`${label}: ${files.slice(0, IGNORED_SHOWN).join(', ')}`] : []);
  const found = [...shown('files appeared', added), ...shown('files changed', changed)];
  return found.length ? found.join('; ') : null;
}

// The entries of a filesIn result that git lists as a folder, `exports/`, not file by file, even with
// --untracked-files=all, and the gitlinks it adds: a nested repository. A file added inside one changes no snapshot, and
// a forced removal deletes its own commits, so a row holding one is refused, before its teardown or after it.
function foldersIn(files) {
  return [...files.keys()].filter((file) => file.endsWith('/'));
}

// `file` with its symlinks resolved, or as given when it does not exist.
function realPath(file) {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

// Deletes a branch only while it still points at `sha`, then its config section, as `git branch -D` does. A commit
// that lands between the last check and this keeps the branch, and git names both commits in the error.
function deleteBranchAt(main, branch, sha) {
  const deleted = git(main, ['update-ref', '-d', `refs/heads/${branch}`, sha]);
  if (deleted.status === 0) git(main, ['config', '--remove-section', `branch.${branch}`]);
  return deleted;
}
