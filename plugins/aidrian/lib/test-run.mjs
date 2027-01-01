// `aidrian test run -- <command> [args...]`: runs one test command and records how it ended on the session's check-run
// record (lib/check-runs.mjs, docs/hooks.md#check-runs), so a run started in the background, or moved there by the host,
// counts as one a foreground call finished does. No host is asked: aidrian started the command, so it saw it end.
// `aidrian test changed` (lib/test-changed.mjs) runs and records its own command through recordedRun too.
//
// The words after `--` run as an argument list, with no shell, in the current folder. They must be one test run as the
// hooks read the same line (testRuns), so what this command agrees to run is what every rule judged. The row is keyed as
// the plain command, and written only when the command ends by itself: a signal, a failed start, or the end of this
// process leaves none. The tree is read before and after, by a git no variable points elsewhere (clearLocation) or gives
// settings, such as a filter (treeGit). The last line on stderr gives the exit status and what became of the record,
// which never changes the status.

import { spawn as nodeSpawn } from 'node:child_process';
import { constants } from 'node:os';

import { appendCheckRuns, checkRows, FILES_CHANGED, testRuns, workingTree } from './check-runs.mjs';
import { commandConfig, DEFAULTS } from './config.mjs';
import { clearLocation, gateGit } from './git.mjs';
import { SESSION_ID } from './handoff-markers.mjs';
import { sessionIdentity } from './hosts/index.mjs';
import { findProject, projectCheckouts, stateDir } from './project.mjs';
import { sessionFolder } from './session-folder.mjs';
import { shellWord } from './shell-lex.mjs';

export const RUN_USAGE = 'run -- <command> [args...]';
// What is kept of each stream, from its end: together the 64 KB the counts are read from (check-runs.mjs), so a flood on
// one never pushes a summary on the other out.
const STREAM_TAIL = 32 * 1024;
// How long the output may stay open once the command ended: a server it left running holds the pipe for as long as it runs.
const DRAIN_MS = 2000;

// The last STREAM_TAIL bytes of the chunks `add` is given, as text.
function tail() {
  let kept = Buffer.alloc(0);
  return {
    add: (chunk) => {
      kept = Buffer.concat([kept, chunk]).subarray(-STREAM_TAIL);
    },
    text: () => kept.toString('utf8'),
  };
}

// Runs the command to its end: { status, signal, error, output }, `status` null after a signal or a failed start, whose
// `error` says why. `keep` passes its output through a pipe and keeps the end of it; without it the command writes
// straight to this process's own output. `shell` runs `file` as a command line.
export function runToEnd({ file, args = [], shell = false, cwd, env, keep }, { spawn = nodeSpawn, drainMs = DRAIN_MS, out = process.stdout, err = process.stderr } = {}) {
  return new Promise((resolve) => {
    const tails = [];
    const end = (status, signal, error = null) => resolve({ status, signal, error, output: tails.map((each) => each.text()).join('\n'), lineOpen: !keep || tails.some((each) => /[^\n]$/u.test(each.text())) });
    let child;
    try {
      child = spawn(file, args, { cwd, env, shell, stdio: keep ? ['inherit', 'pipe', 'pipe'] : 'inherit' });
    } catch (error) {
      // Node throws some failed starts, such as a command line too long for the system, and emits the rest.
      end(null, null, error);
      return;
    }
    for (const [from, to] of keep ? [[child.stdout, out], [child.stderr, err]] : []) {
      const kept = tail();
      tails.push(kept);
      from.on('data', kept.add);
      from.pipe(to, { end: false });
      // A reader that closed early, as `| head` does: the pipe stops there, and the command still runs to its end.
      to.on('error', () => from.resume());
    }
    let timer;
    child.once('error', (error) => end(null, null, error));
    child.once('exit', (status, signal) => {
      timer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        end(status, signal);
      }, drainMs);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      end(status, signal);
    });
  });
}

// The exit status a shell would give for how the command ended.
function exitStatus({ status, signal, error }) {
  if (error) return error.code === 'ENOENT' ? 127 : 126;
  return signal ? 128 + (constants.signals[signal] ?? 0) : status;
}

// gateGit without the settings the environment hands git one by one, as GIT_CONFIG_COUNT does: a clean filter among them
// would make the tree name files other than the ones the command ran on.
const GIVEN_CONFIG = /^GIT_CONFIG_(?:COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/u;
const treeGit = (args, cwd, { env = process.env, ...options } = {}) => gateGit(args, cwd, {
  ...options, env: Object.fromEntries(Object.entries(env).filter(([name]) => !GIVEN_CONFIG.test(name))),
});

// Appends the row of the command `line`, which ended as `ran`, and says what became of it. Throws nothing it can name.
function record({ line, cwd, project, config, session, ran, before, tree }) {
  const after = tree(cwd);
  const read = Boolean(before.tree && after.tree);
  const same = read && before.tree === after.tree;
  const rows = checkRows({
    command: line, cwd, output: ran.output, exitZero: ran.status === 0, exitNonzero: ran.status !== 0,
    testing: config.testing, tree: () => (same ? after : {}),
  }).map((row) => (read && !same ? { ...row, filesChanged: true } : row));
  if (!rows.length) return 'not recorded: its words name no test run';
  const state = stateDir(project, { config });
  const folder = sessionFolder(state, session, { checkouts: projectCheckouts(project) });
  // The files' tree is said either way: a hook may write its own row of a run this shell could not record.
  const recorded = folder && appendCheckRuns(folder, rows) ? `recorded as ${rows[0].status} for session ${session}`
    : `not recorded: this shell cannot write the session's folder under ${state}, as in a sandbox, and it ran`;
  if (same) return `${recorded} at tree ${after.tree.slice(0, 12)}`;
  return `${recorded} at no tree, so it supports no pull request body: ${read ? FILES_CHANGED : 'git could not read the files'}`;
}

// Runs a test command, records it, and gives its exit status. `line` is the command line the row is keyed by, `label`
// what the last line on stderr opens with, `project` and `config` the current folder's, null with no project, and `env` the
// environment the command gets.
export async function recordedRun({ file, args, shell, line, label, cwd, project, config }, { env = process.env, tree = (dir) => workingTree(dir, treeGit), ...seams } = {}) {
  const { session } = sessionIdentity(env);
  const why = !session || !SESSION_ID.test(session) ? 'the host names no session to this shell' : project ? null : 'this folder is in no project aidrian knows';
  // Only this process's own git calls lose the variables that point git at another repository, never the command.
  const given = { ...env };
  clearLocation();
  const attempt = (step) => {
    try {
      return step();
    } catch (error) {
      return error;
    }
  };
  const before = why ? null : attempt(() => tree(cwd));
  const ran = await runToEnd({ file, args, shell, cwd, env: given, keep: !why }, seams);
  const said = () => {
    if (ran.error) return `not recorded: it could not start (${ran.error.code ?? ran.error.message})`;
    if (ran.signal) return `not recorded: ${ran.signal} ended it`;
    if (why) return `not recorded: ${why}`;
    const done = attempt(() => record({ line, cwd, project, config, session, ran, before: before instanceof Error ? {} : before, tree }));
    return done instanceof Error ? `not recorded: ${done.message}` : done;
  };
  const status = exitStatus(ran);
  // Last, so a run read through `tail` still tells how it ended, whatever its runner's counts say, and on a line of its
  // own, where check-runs.mjs looks for it: a runner may leave its last line open, and output that is not kept may too.
  (seams.err ?? process.stderr).write(`${ran.lineOpen ? '\n' : ''}${label}: exit ${status}, ${said()}\n`);
  return status;
}

// `aidrian test run <args>`. `execArgv` are the options node was started with: a rule reads the command of
// `node <options> cli.mjs test run -- <command>` as node's, never as the wrapped one, so none runs.
export async function runTest(args, { execArgv = process.execArgv, ...seams } = {}) {
  const [separator, ...words] = args;
  const refuse = (problem) => {
    (seams.err ?? process.stderr).write(`aidrian test run: ${problem}. Nothing ran\n`);
    return 2;
  };
  if (separator !== '--' || !words.length) return refuse(`usage: aidrian test ${RUN_USAGE}`);
  if (execArgv.length) return refuse('start it as `aidrian`, or as node with its script and no option');
  // Before the project is looked for: finding it, its state folder, and the tree each ask git.
  const env = { ...process.env };
  clearLocation();
  const cwd = process.cwd();
  const project = findProject(cwd);
  const config = project ? commandConfig(project) : null;
  const line = ['aidrian', 'test', 'run', '--', ...words].map((text) => shellWord({ text, dynamic: false })).join(' ');
  const [run, ...more] = testRuns(line, cwd, config?.testing ?? DEFAULTS.testing);
  if (!run || more.length) return refuse('the words after `--` are not one test command, as a suite of config.json `testing.fullSuite` or a runner such as `npm test` is; they run with no shell, so no `&&`, `sh -c`, or `VAR=value` works here: set a variable before `aidrian`, as `CI=1 aidrian test run -- npm test`');
  if (run.folder !== cwd) return refuse('the command moves to another folder: start aidrian there instead, as `env -C <folder> aidrian test run -- <command>`');
  return recordedRun({ file: words[0], args: words.slice(1), line, label: 'aidrian test run', cwd, project, config }, { env, ...seams });
}
