import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { SKIP_OFF, SKIP_REQUIRES } from '../scripts/run-failures.mjs';

const SETUP = path.join(import.meta.dirname, '../scripts/test-state.mjs');
// With AIDRIAN_TEST_GIT=real, as CI's Node 22 job runs, no call is answered in process.
const QUICK = { skip: process.env.AIDRIAN_TEST_GIT === 'real' ? `${SKIP_OFF}AIDRIAN_TEST_GIT=real`
  : process.platform === 'win32' && `${SKIP_REQUIRES}a POSIX platform` };
// The case below starts `/bin/echo`, the cheapest program that is not git, so the row it reads is the preload's count
// and not a git answer.
const MARKERS = { skip: process.platform === 'win32' && `${SKIP_REQUIRES}a POSIX platform` };
// Enough that a row holding both files' processes, 11, could not be mistaken for a row holding one file's own count.
const NOISY = 9;

// `env` for a nested `node --test`, which takes nothing from the run above it. NODE_TEST_CONTEXT and NODE_TEST_WORKER_ID
// name this process as a test runner's child, and a nested runner that finds either defined warns that run() is
// recursive and runs no file, so the log would hold no row at all; an empty value is still defined, so each is removed.
// NODE_OPTIONS goes with them: a shard option there would leave the nested runner one of the two files and the other
// waiting for a peer that never ran, and a reporter destination there would write over the outer run's own report.
function runnerEnv(env) {
  for (const name of ['NODE_TEST_CONTEXT', 'NODE_TEST_WORKER_ID', 'NODE_OPTIONS']) delete env[name];
  return env;
}

// The variables a Claude session or a git hook sets around `npm test`. Every one changes what some test sees:
// the agent name ends up in the hook_deny rows, and GIT_DIR sends a test's `git init --separate-git-dir` to the
// developer's own repository.
const LEAKED = {
  CLAUDE_CODE_AGENT: 'orchestrator',
  CLAUDE_CODE_SESSION_ID: 'session-1',
  CLAUDE_CODE_SESSION_ATTENDED: '1',
  CLAUDE_PID: '4343',
  AIDRIAN_ALLOW_GIT_AMEND: '1',
  AIDRIAN_ALLOW_MAIN_COMMIT: '1',
  GIT_DIR: '/nonexistent/.git',
  GIT_WORK_TREE: '/nonexistent',
  GIT_INDEX_FILE: '/nonexistent/.git/index',
  // The config file a shell may name for OpenCode, which `aidrian check` would read as this machine's setup.
  OPENCODE_CONFIG: '/nonexistent/opencode.json',
};

test('the test setup clears the session, override, and git variables from every test and what it spawns', () => {
  const probe = `process.stdout.write(JSON.stringify(Object.keys(${JSON.stringify(LEAKED)}).filter((key) => key in process.env)))`;
  const run = spawnSync(process.execPath, ['--import', SETUP, '-e', probe], {
    encoding: 'utf8',
    env: { ...process.env, ...LEAKED, AIDRIAN_TEST_STATE: '' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), []);
});

// A developer's shell may carry a translated locale, and git then says what it found in that language. lib/git-answers.mjs
// reads its report of a folder in no repository in English to keep that answer, so under another language a file keeps
// fewer answers and starts git for each one it lost: its child-process count, and so its budget, would follow the shell.
test('the test setup asks git in one language, so a translated shell changes no file`s child-process count', () => {
  const names = ['LC_ALL', 'LANG', 'LANGUAGE'];
  const probe = `process.stdout.write(JSON.stringify(${JSON.stringify(names)}.map((name) => process.env[name])))`;
  // process-proof: only a process of its own loads the preload, so the environment a test inherits is what a child prints.
  const run = spawnSync(process.execPath, ['--import', SETUP, '-e', probe], {
    encoding: 'utf8',
    env: { ...process.env, AIDRIAN_TEST_STATE: '', LC_ALL: 'fr_FR.UTF-8', LANG: 'fr_FR.UTF-8', LANGUAGE: 'fr' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), ['C', 'C', 'C']);
});

test('the test setup keeps the variables that are not the session`s, an override, or git`s', () => {
  // process-proof: only a process of its own loads the preload, so the environment a test inherits is what a child prints.
  const run = spawnSync(process.execPath, ['--import', SETUP, '-e', 'process.stdout.write(process.env.EDITOR ?? "")'], {
    encoding: 'utf8',
    env: { ...process.env, EDITOR: 'true' },
  });
  assert.equal(run.stdout, 'true');
});

// A developer's shell carries git variables beyond the ones isolate() names, such as GIT_SEQUENCE_EDITOR: each makes
// scripts/quick-git.mjs hand every plain fixture call to git, so a file's child-process count would follow the shell it
// ran in and a budget would fail here and pass on a runner. The probe makes five plain calls under three such variables,
// and the preload's own counter writes its row: the one git child is the template that a first `init` builds once a
// process (quick-git.mjs template()), which is why the pid of an answer alone would not show that the calls were answered.
test('the test setup clears a git variable the quick calls do not know, so plain fixture calls still cost one child', QUICK, (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-test-state-git-env-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'files.jsonl');
  writeFileSync(path.join(dir, 'probe.test.mjs'), [
    "import childProcess from 'node:child_process';",
    "import { writeFileSync } from 'node:fs';",
    "const git = (...args) => childProcess.spawnSync('git', args, { encoding: 'utf8' });",
    "const calls = [git('init', '-q', '-b', 'main')];",
    "writeFileSync('one.txt', 'one\\n');",
    "calls.push(git('config', 'user.email', 'probe@aidrian.invalid'), git('add', 'one.txt'), git('commit', '-q', '-m', 'one'), git('rev-parse', 'HEAD'));",
    "const left = Object.keys(process.env).filter((name) => name.startsWith('GIT_')).sort();",
    "const answered = calls.filter((each) => each.pid === process.pid).length;",
    "const failed = calls.filter((each) => each.status !== 0).map((each) => each.stderr);",
    'process.stdout.write(JSON.stringify({ answered, failed, left }));',
  ].join('\n'));
  // process-proof: the preload counts a file's child processes only in a process it loads as the main test file, and it writes that count as the process exits.
  const run = spawnSync(process.execPath, ['--import', SETUP, 'probe.test.mjs'], {
    cwd: dir,
    encoding: 'utf8',
    // Three variables quick-git does not know, each of which lib/git-answers.mjs does know, and none of which changes
    // what a plain init, add, commit, config, or rev-parse writes.
    env: { ...process.env, AIDRIAN_TEST_LOG: log, GIT_SEQUENCE_EDITOR: 'false', GIT_OPTIONAL_LOCKS: '1', GIT_ASKPASS: 'true' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), { answered: 5, failed: [], left: ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'] });
  const row = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).at(-1);
  assert.deepEqual({ git: row.git, other: row.other }, { git: 1, other: 0 }, 'the template a first `init` builds, and not one call of its own');
});

test('the test setup keeps the temporary files of a run in its own folder, and deletes that folder when the run ends', (t) => {
  const outer = mkdtempSync(path.join(tmpdir(), 'aidrian-test-state-probe-'));
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const probe = "import('node:fs').then(({ mkdtempSync }) => process.stdout.write(mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'aidrian-denials-'))))";
  const run = spawnSync(process.execPath, ['--import', SETUP, '-e', probe], {
    encoding: 'utf8',
    env: { ...process.env, AIDRIAN_TEST_STATE: '', TMPDIR: outer },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stdout.startsWith(outer), run.stdout);
  assert.deepEqual(readdirSync(outer), []);
});

// A probe test file in a folder of its own, run as `node --import <setup> probe.test.mjs`, so the setup sees a test file as
// the main script. It prints node:child_process's functions' source after the setup ran, and starts git through exec, a
// promisified exec, and a promisified execFile: exec calls execFile inside node:child_process, so each must count once.
function probeRun(t, env) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-test-state-spawns-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'probe.test.mjs'), [
    "import childProcess from 'node:child_process';",
    "import { promisify } from 'node:util';",
    "const names = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];",
    "const source = names.map((name) => childProcess[name].toString()).join('\\n');",
    "await new Promise((done) => childProcess.exec('git --version', done));",
    "await promisify(childProcess.exec)('git --version');",
    "const { stdout } = await promisify(childProcess.execFile)('git', ['--version']);",
    "if (!stdout.startsWith('git version')) throw new Error(`promisify lost its stdout: ${stdout}`);",
    'process.stdout.write(source);',
  ].join('\n'));
  const run = spawnSync(process.execPath, ['--import', SETUP, 'probe.test.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(run.status, 0, run.stderr);
  return { dir, source: run.stdout };
}

const PLAIN = "const cp = require('node:child_process'); process.stdout.write(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'].map((name) => cp[name].toString()).join('\\n'));";

test('with no log and git answering every call, the test setup leaves node:child_process as it is', (t) => {
  const plain = spawnSync(process.execPath, ['-e', PLAIN], { encoding: 'utf8' }).stdout;
  assert.equal(probeRun(t, { AIDRIAN_TEST_GIT: 'real' }).source, plain);
  // process-proof: the default setup, which a process of its own must load, changes the two calls quick-git.mjs answers and no other
  const quick = probeRun(t, { AIDRIAN_TEST_GIT: 'quick' }).source;
  assert.notEqual(quick, plain);
});

test('with AIDRIAN_TEST_LOG the test setup appends the test file`s start, then its time and child processes, each counted once', (t) => {
  const log = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-test-log-'))), 'files.jsonl');
  t.after(() => rmSync(path.dirname(log), { recursive: true, force: true }));
  probeRun(t, { AIDRIAN_TEST_LOG: log });
  const [start, row, ...more] = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(more, []);
  assert.deepEqual({ ...start, pid: Number.isInteger(start.pid) }, { file: 'probe.test.mjs', started: true, pid: true });
  assert.deepEqual({ file: row.file, git: row.git, other: row.other }, { file: 'probe.test.mjs', git: 3, other: 0 });
  assert.ok(Number.isInteger(row.ms) && row.ms > 0, JSON.stringify(row));
});

// Two test files of one selection, run at --test-concurrency=2 so both are alive at once: `noisy` starts many processes
// and `quiet` starts two. Each waits for a marker the other wrote before it goes on, so `noisy` starts every one of its
// processes while `quiet` is still running, and a run that lost that overlap fails here instead of passing on a count
// nothing compared. A row that carried a neighbour's processes would send a session to raise a budget entry over a
// number the file never reached (docs/test-processes.md, A count the machine moves).
test('a file`s row of child processes carries only its own, while another file of the selection starts many beside it', MARKERS, (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-test-rows-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wait = [
    "const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);",
    // A marker the other file must have written, so neither goes on alone: 30 s is far past the markers' own cost.
    "const await_ = (name) => { for (let left = 1500; left > 0; left -= 1) { if (existsSync(path.join(process.cwd(), name))) return; sleep(20); } throw new Error(`${name} never arrived`); };",
  ];
  writeFileSync(path.join(dir, 'noisy.test.mjs'), [
    "import childProcess from 'node:child_process';",
    "import { existsSync, writeFileSync } from 'node:fs';",
    "import path from 'node:path';",
    ...wait,
    "await_('quiet-alive');",
    `for (let i = 0; i < ${NOISY}; i += 1) childProcess.execFileSync('/bin/echo', [String(i)], { stdio: 'ignore' });`,
    "writeFileSync(path.join(process.cwd(), 'noisy-done'), String(process.pid));",
  ].join('\n'));
  writeFileSync(path.join(dir, 'quiet.test.mjs'), [
    "import childProcess from 'node:child_process';",
    "import { existsSync, writeFileSync } from 'node:fs';",
    "import path from 'node:path';",
    ...wait,
    "writeFileSync(path.join(process.cwd(), 'quiet-alive'), String(process.pid));",
    "await_('noisy-done');",
    "for (let i = 0; i < 2; i += 1) childProcess.execFileSync('/bin/echo', [String(i)], { stdio: 'ignore' });",
  ].join('\n'));
  const log = path.join(dir, 'files.jsonl');
  // The preload counts only in a process it loads as the main test file, and only two files running at once can
  // attribute a process to the wrong one, so the runner and the two files below it are real processes.
  // process-proof: which file's row a child process lands in is observable in no single process.
  const run = spawnSync(process.execPath, ['--test', '--import', SETUP, '--test-concurrency=2', 'noisy.test.mjs', 'quiet.test.mjs'], {
    cwd: dir,
    encoding: 'utf8',
    env: runnerEnv({ ...process.env, AIDRIAN_TEST_LOG: log, AIDRIAN_TEST_STATE: '' }),
  });
  assert.equal(run.status, 0, run.stderr);
  const lines = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  // Every row, never the last one a file wrote: scripts/run-tests.mjs sums each row and judges each against the budget,
  // so a row holding a neighbour's count fails the run even where a later, correct row for that file follows it.
  const rows = lines.filter((line) => line.started !== true).map(({ file, git, other }) => ({ file, git, other }));
  assert.deepEqual(rows.map(({ file }) => file).sort(), ['noisy.test.mjs', 'quiet.test.mjs'], 'one row a file');
  assert.deepEqual(rows.find(({ file }) => file === 'quiet.test.mjs'), { file: 'quiet.test.mjs', git: 0, other: 2 }, 'its own two, and none of the neighbour`s');
  assert.deepEqual(rows.find(({ file }) => file === 'noisy.test.mjs'), { file: 'noisy.test.mjs', git: 0, other: NOISY }, 'what it started itself');
  const [noisy, quiet] = [readFileSync(path.join(dir, 'noisy-done'), 'utf8'), readFileSync(path.join(dir, 'quiet-alive'), 'utf8')];
  assert.notEqual(noisy, quiet, 'the two files ran in processes of their own');
});

test('a timing log that cannot be written when the file exits leaves a passing test file`s exit status 0', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-test-log-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const gone = path.join(dir, 'gone');
  mkdirSync(gone);
  // The file removes the log's folder after its start is logged: before the fix, the failed append in the exit listener
  // made the status 1. scripts/run-tests.mjs fails the run for the row it lost.
  writeFileSync(path.join(dir, 'drops.test.mjs'), "import { rmSync } from 'node:fs';\nrmSync(process.env.DROP, { recursive: true });\n");
  const run = spawnSync(process.execPath, ['--import', SETUP, 'drops.test.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, AIDRIAN_TEST_LOG: path.join(gone, 'files.jsonl'), DROP: gone } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(existsSync(gone), false, 'the folder went');
});

test('a timing log that cannot be written as the file loads fails the file, so no file runs unlogged', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-test-log-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'quiet.test.mjs'), '');
  const run = spawnSync(process.execPath, ['--import', SETUP, 'quiet.test.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, AIDRIAN_TEST_LOG: path.join(dir, 'gone', 'files.jsonl') } });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /ENOENT/u);
});

test('a test file that removes the folder it runs in still exits 0 and logs its row', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-test-state-gone-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'gone.test.mjs'), [
    "import { mkdirSync, rmSync } from 'node:fs';",
    "import path from 'node:path';",
    "const away = path.join(process.cwd(), 'away');",
    'mkdirSync(away);',
    'process.chdir(away);',
    'rmSync(away, { recursive: true });',
  ].join('\n'));
  const log = path.join(dir, 'files.jsonl');
  const run = spawnSync(process.execPath, ['--import', SETUP, 'gone.test.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, AIDRIAN_TEST_LOG: log } });
  assert.equal(run.status, 0, run.stderr);
  const lines = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((line) => line.file), ['gone.test.mjs', 'gone.test.mjs'], 'the start and the row, by the path from the folder the run started in');
  assert.ok(Number.isInteger(lines[1].ms), JSON.stringify(lines));
});

test('every test file imports the setup first, so a file run alone with `node --test` is kept apart too', () => {
  const dir = import.meta.dirname;
  const late = readdirSync(dir).filter((name) => name.endsWith('.test.mjs')).filter((name) => {
    const first = readFileSync(path.join(dir, name), 'utf8').split('\n').find((line) => line.startsWith('import '));
    return first !== "import '../scripts/test-state.mjs';";
  });
  assert.deepEqual(late, [], 'a test file run without --import would write to the developer`s state folder and temporary folder');
});
