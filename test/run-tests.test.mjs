import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { isFullSuite, runCounts, runStatus, testRuns } from '../plugins/aidrian/lib/check-runs.mjs';
import { lexPipeline, readInvocation } from '../plugins/aidrian/lib/shell-lex.mjs';
import { awaitFiles } from '../scripts/await-files.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(import.meta.dirname, '../scripts/run-tests.mjs');

// Small test files: one starts 3 git and 2 other child processes, one 1 git and 2 others, one starts none, one fails,
// and one kills its runner.
const FILES = {
  'trio.test.mjs': [
    "import { execFileSync } from 'node:child_process';",
    "import test from 'node:test';",
    "test('starts three processes', () => {",
    "  execFileSync('git', ['--version']);",
    "  execFileSync(process.execPath, ['-e', '']);",
    "  execFileSync(process.execPath, ['-e', '']);",
    '});',
  ],
  'busy.test.mjs': [
    "import { execFileSync, execSync, spawnSync } from 'node:child_process';",
    "import test from 'node:test';",
    "test('starts processes', () => {",
    "  execFileSync('git', ['--version']);",
    "  spawnSync('git', ['--version']);",
    "  execSync('git --version');",
    "  execFileSync(process.execPath, ['-e', '']);",
    "  spawnSync(process.execPath, ['-e', '']);",
    '});',
  ],
  'quiet.test.mjs': ["import test from 'node:test';", "test('does nothing', () => {});"],
  // Loads and registers no case at all, as a file a change left without its test block does.
  'blank.test.mjs': ['export const nothing = true;'],
  // Passes, and skips one case a run turned off, one whose host is not there, one the machine cannot meet, one with an
  // untagged reason, and holds a todo.
  'hosts.test.mjs': [
    "import test from 'node:test';",
    "import { SKIP_OFF, SKIP_REQUIRES, SKIP_UNAVAILABLE } from '<run-failures>';",
    "test('the run turned it off', { skip: SKIP_OFF + 'AIDRIAN_SKIP_HOSTS=1' }, () => {});",
    "test('its host is not there', { skip: SKIP_UNAVAILABLE + 'opencode is not on PATH' }, () => {});",
    "test('the machine lacks what it needs', { skip: SKIP_REQUIRES + 'python3 with termios.tcsetwinsize' }, () => {});",
    "test('it says no reason', { skip: true }, () => {});",
    "test('it is still to write', { todo: 'later' }, () => {});",
    "test('it ran', () => {});",
  ],
  'fails.test.mjs': ["import test from 'node:test';", "test('fails', () => { throw new Error('a failure'); });"],
  // Kills its runner, then lives on for a second as an orphaned file does, and writes in its folder whether the
  // script's log folder is still there, where its row would land as it exits.
  'kills.test.mjs': [
    "import { readdirSync, writeFileSync } from 'node:fs';",
    "import { tmpdir } from 'node:os';",
    "import test from 'node:test';",
    "test('kills its runner', () => {",
    "  process.kill(process.ppid, 'SIGKILL');",
    '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);',
    "  writeFileSync('kills.seen', String(readdirSync(tmpdir()).some((name) => name.startsWith('aidrian-test-log-'))));",
    '});',
  ],
  // Passes, and leaves a read-only folder holding a file in the script's log folder, so the script cannot remove it.
  'locks.test.mjs': [
    "import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';",
    "import { tmpdir } from 'node:os';",
    "import path from 'node:path';",
    "import test from 'node:test';",
    "test('locks the log folder', () => {",
    "  const [name] = readdirSync(tmpdir()).filter((entry) => entry.startsWith('aidrian-test-log-'));",
    "  const locked = path.join(tmpdir(), name, 'locked');",
    '  mkdirSync(locked);',
    "  writeFileSync(path.join(locked, 'file'), '');",
    '  chmodSync(locked, 0o500);',
    '});',
  ],
  // Passes, and appends a row the table cannot render to the script's log.
  'breaks.test.mjs': [
    "import { appendFileSync, readdirSync } from 'node:fs';",
    "import { tmpdir } from 'node:os';",
    "import path from 'node:path';",
    "import test from 'node:test';",
    "test('breaks the table', () => {",
    "  const [name] = readdirSync(tmpdir()).filter((entry) => entry.startsWith('aidrian-test-log-'));",
    "  appendFileSync(path.join(tmpdir(), name, 'files.jsonl'), 'null\\n');",
    '});',
  ],
  // Passes, and makes every append of its process throw, so its row is lost when it exits.
  'loses.test.mjs': [
    "import fs from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "import test from 'node:test';",
    "test('loses its row', () => {",
    "  fs.appendFileSync = () => { throw new Error('the log is gone'); };",
    '  syncBuiltinESMExports();',
    '});',
  ],
  // Passes, and puts a folder where the script's log was, so the script cannot read it.
  'hides.test.mjs': [
    "import { mkdirSync, readdirSync, rmSync } from 'node:fs';",
    "import { tmpdir } from 'node:os';",
    "import path from 'node:path';",
    "import test from 'node:test';",
    "test('hides the log', () => {",
    "  const [name] = readdirSync(tmpdir()).filter((entry) => entry.startsWith('aidrian-test-log-'));",
    "  const log = path.join(tmpdir(), name, 'files.jsonl');",
    '  rmSync(log);',
    '  mkdirSync(log);',
    '});',
  ],
  // Passes, and removes the script's log folder after its start was logged, so its row is lost when it exits.
  'drops.test.mjs': [
    "import { readdirSync, rmSync } from 'node:fs';",
    "import { tmpdir } from 'node:os';",
    "import path from 'node:path';",
    "import test from 'node:test';",
    "test('drops the log folder', () => {",
    "  const [name] = readdirSync(tmpdir()).filter((entry) => entry.startsWith('aidrian-test-log-'));",
    '  rmSync(path.join(tmpdir(), name), { recursive: true, force: true });',
    '});',
  ],
  // Passes, and removes the script's log alone after its start was logged, so its row lands in a new log with no start.
  'swaps.test.mjs': [
    "import { readdirSync, rmSync } from 'node:fs';",
    "import { tmpdir } from 'node:os';",
    "import path from 'node:path';",
    "import test from 'node:test';",
    "test('swaps the log', () => {",
    "  const [name] = readdirSync(tmpdir()).filter((entry) => entry.startsWith('aidrian-test-log-'));",
    "  rmSync(path.join(tmpdir(), name, 'files.jsonl'));",
    '});',
  ],
};

// A folder holding the test files, and an empty temporary folder for the script's own files. `budget`, when given, is
// written as the folder's test/child-process-budget.json: an object as JSON, a string as it is.
function folder(t, budget) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-run-tests-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = pathToFileURL(path.join(ROOT, 'scripts/run-failures.mjs')).href;
  for (const [name, lines] of Object.entries(FILES)) writeFileSync(path.join(dir, name), `${lines.join('\n').replaceAll('<run-failures>', source)}\n`);
  const temp = path.join(dir, 'tmp');
  mkdirSync(temp);
  if (budget !== undefined) {
    mkdirSync(path.join(dir, 'test'));
    writeFileSync(path.join(dir, 'test/child-process-budget.json'), typeof budget === 'string' ? budget : JSON.stringify(budget));
  }
  return { dir, temp };
}

// The script run in `dir`. A runner started inside a test reports as that test's child unless NODE_TEST_CONTEXT is gone.
// `node` holds node's own arguments for the script's process, such as an --import.
function runTests({ dir, temp }, args, node = [], more = {}) {
  const env = { ...process.env, TMPDIR: temp };
  delete env.NODE_TEST_CONTEXT;
  delete env.AIDRIAN_TEST_GIT;
  Object.assign(env, more);
  return spawnSync(process.execPath, [...node, SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env });
}

// The table's rows, by file: { seconds, git, other }.
function rows(stderr) {
  const found = {};
  for (const [, seconds, git, other, file] of stderr.matchAll(/^\s*(\d+\.\d)\s+(\d+)\s+(\d+)\s+(\S+\.test\.mjs)$/gmu)) {
    found[file] = { seconds: Number(seconds), git: Number(git), other: Number(other) };
  }
  return found;
}

test('sampled machine load retains an earlier maximum without changing passing or failing status', t => {
  const where = folder(t);
  const preload = `
    import assert from 'node:assert/strict';
    import os from 'node:os';
    import { syncBuiltinESMExports } from 'node:module';
    let load = 1;
    os.platform = () => 'linux';
    os.loadavg = () => [load, 0, 0];
    os.availableParallelism = () => 4;
    globalThis.setInterval = (sample, ms) => {
      assert.equal(ms, 1000);
      process.nextTick(() => {
        load = 9; sample();
        load = 2; sample();
        load = 0;
      });
      return { unref() {} };
    };
    syncBuiltinESMExports();
  `;
  for (const [file, status, output] of [['quiet.test.mjs', 0, /does nothing/u], ['fails.test.mjs', 1, /a failure/u]]) {
    // process-proof: sampled load must reach the final output while a real child's pass or failure stays unchanged.
    const ran = runTests(where, [file], ['--import', `data:text/javascript,${encodeURIComponent(preload)}`]);
    assert.equal(ran.status, status, ran.stdout + ran.stderr);
    assert.match(ran.stdout, output);
    assert.match(ran.stderr, /Machine load: max observed 1-minute average 9\.00; available parallelism 4\. Context, not a failure diagnosis\.\n\nRun summary:/u);
    assert.match(ran.stderr, new RegExp(`Result: exit ${status},`));
    assert.deepEqual(readdirSync(where.temp), []);
  }
});

test('Windows labels the load average unavailable while retaining available parallelism', t => {
  const preload = `
    import os from 'node:os';
    import { syncBuiltinESMExports } from 'node:module';
    os.platform = () => 'win32';
    os.loadavg = () => [0, 0, 0];
    os.availableParallelism = () => 4;
    syncBuiltinESMExports();
  `;
  // process-proof: the saved diagnostic must distinguish Windows placeholders in a real runner's final output.
  const ran = runTests(folder(t), ['quiet.test.mjs'], ['--import', `data:text/javascript,${encodeURIComponent(preload)}`]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /Machine load: 1-minute average unavailable on Windows; available parallelism 4\./u);
  assert.doesNotMatch(ran.stderr, /max observed 1-minute average/u);
  assert.match(ran.stderr, /Result: exit 0,/u);
});

test('the run prints each test file with its git calls and other child processes, and the totals', (t) => {
  const where = folder(t);
  const run = runTests(where, ['busy.test.mjs', 'quiet.test.mjs']);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const table = rows(run.stderr);
  assert.deepEqual(Object.keys(table).sort(), ['busy.test.mjs', 'quiet.test.mjs'], run.stderr);
  assert.deepEqual([table['busy.test.mjs'].git, table['busy.test.mjs'].other], [3, 2]);
  assert.deepEqual([table['quiet.test.mjs'].git, table['quiet.test.mjs'].other], [0, 0]);
  assert.match(run.stderr, /^Summed over 2 test files: \d+\.\d s, 3 git calls, 2 other child processes$/mu);
  assert.match(run.stdout, /pass 2/u, 'the runner`s own output passes through');
  assert.deepEqual(readdirSync(where.temp), [], 'the script removes its temporary folder');
});

test('the arguments after the script reach the runner', (t) => {
  const run = runTests(folder(t), ['--test-reporter=tap', 'quiet.test.mjs']);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^TAP version/mu);
  assert.deepEqual(Object.keys(rows(run.stderr)), ['quiet.test.mjs']);
});

test('only local runs with parallelism above three and no explicit concurrency default to two files', (t) => {
  const where = folder(t);
  const setup = pathToFileURL(path.join(ROOT, 'scripts/test-state.mjs')).href;
  for (const [parallelism, ci, args, capped] of [
    [4, undefined, [], true],
    [4, '', ['--test-reporter=tap', 'quiet.test.mjs'], true],
    [4, undefined, ['--test-shard=1/2'], true],
    [1, undefined, [], false],
    [3, undefined, [], false],
    [4, '1', [], false],
    [4, 'false', ['--test-shard=1/2'], false],
    [4, undefined, ['--test-concurrency=1'], false],
    [4, undefined, ['--test-shard=1/2', '--test-concurrency', '5'], false],
    [4, undefined, ['--test-concurrency=bad'], false],
    [4, undefined, ['--test-concurrency'], false],
  ]) {
    const ciStatement = ci === undefined ? 'delete process.env.CI' : `process.env.CI = ${JSON.stringify(ci)}`;
    // The reporter the summary reads, then the runner's default; neither when the run names its own.
    const reporters = args.some((arg) => arg.startsWith('--test-reporter')) ? []
      : [`--test-reporter=${pathToFileURL(path.join(ROOT, 'scripts/run-failures.mjs')).href}`, '--test-reporter-destination=<file>', '--test-reporter=<default>', '--test-reporter-destination=stdout'];
    const expectedFlags = [...reporters, ...(capped ? ['--test-concurrency=2'] : [])];
    const preload = `
      import childProcess from 'node:child_process';
      import { EventEmitter } from 'node:events';
      import { syncBuiltinESMExports } from 'node:module';
      import os from 'node:os';
      ${ciStatement};
      os.availableParallelism = () => ${parallelism};
      childProcess.spawn = (_, argv) => {
        console.log(JSON.stringify(argv));
        const child = new EventEmitter();
        process.nextTick(() => child.emit('exit', 0));
        return child;
      };
      syncBuiltinESMExports();
    `;
    const run = runTests(where, args, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`]);
    assert.equal(run.status, 0, run.stderr);
    const argv = JSON.parse(run.stdout).map((arg) => (reporters.length ? arg.replace(/^--test-reporter=(?:spec|tap)$/u, '--test-reporter=<default>') : arg)
      .replace(/^(--test-reporter-destination=).*failures\.jsonl$/u, '$1<file>'));
    assert.deepEqual(argv, ['--test', '--import', setup, ...expectedFlags, ...args],
      `parallelism=${parallelism} CI=${ci} ${args.join(' ')}`);
  }
});

test('the run exits with the runner`s status, and 1 when a signal ended the runner', (t) => {
  const where = folder(t);
  const failed = runTests(where, ['fails.test.mjs', 'quiet.test.mjs']);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /a failure/u, 'the runner`s own output still tells the failure in full');
  assert.equal(failed.stderr.split('\nRun summary:\n')[1], [
    'fails.test.mjs: 1 failure at fails.test.mjs:2: Error',
    "    test('fails', () => { throw new Error('a failure'); });",
    'Result: exit 1, the test runner failed',
    '',
  ].join('\n'), 'the last lines name the file, its first failure, and the exit status');
  // process-proof: only node's own option reader shows that a run with its own reporter still starts and keeps its status.
  const chosen = runTests(where, ['--test_reporter=dot', 'fails.test.mjs']);
  assert.equal(chosen.status, 1, chosen.stderr);
  assert.match(chosen.stdout, /^X/u, 'the dot reporter shows the one test ran and failed');
  assert.equal(chosen.stderr.split('\nRun summary:\n')[1], "No failing test file is named here: read the test runner's own output.\nResult: exit 1, the test runner failed\n");
  const killed = runTests(where, ['kills.test.mjs']);
  assert.equal(killed.status, 1, killed.stderr);
  assert.match(killed.stderr, /\nNo failing test file is named here: read the test runner's own output\.\nResult: exit 1, SIGKILL ended the test runner\n$/u);
  assert.equal(readFileSync(path.join(where.dir, 'kills.seen'), 'utf8'), 'true', 'the script waited for the file that outlived its runner before it removed the log folder');
  assert.deepEqual(readdirSync(where.temp), []);
});

test('a log folder the script cannot remove leaves the runner`s status, and the table still prints', (t) => {
  const where = folder(t);
  // Writable again before the folder is removed, whether or not the run locked it.
  const unlock = () => {
    for (const name of readdirSync(where.temp)) {
      const locked = path.join(where.temp, name, 'locked');
      if (existsSync(locked)) chmodSync(locked, 0o700);
    }
  };
  let run;
  try {
    run = runTests(where, ['locks.test.mjs']);
  } finally {
    unlock();
  }
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(Object.keys(rows(run.stderr)), ['locks.test.mjs'], run.stderr);
});

test('a table that cannot be rendered is named on stderr, and the script still removes its folder', (t) => {
  const where = folder(t);
  const run = runTests(where, ['breaks.test.mjs']);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stderr, /^Could not print the table of test files: /mu);
  assert.doesNotMatch(run.stderr, /Could not remove/u);
  assert.deepEqual(readdirSync(where.temp), []);
});

test('a stderr that throws on every write leaves the runner`s status, and the script still removes its folder', (t) => {
  const where = folder(t);
  // Loaded into the script's process alone: the runner it starts writes to stderr as usual.
  const broken = path.join(where.dir, 'broken-stderr.mjs');
  writeFileSync(broken, "process.stderr.write = () => { throw new Error('stderr is closed'); };\n");
  const run = runTests(where, ['quiet.test.mjs'], ['--import', pathToFileURL(broken).href]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(readdirSync(where.temp), []);
});

const WAYS_OUT = [
  /^Run its commands and hooks in the test's process \(docs\/test-processes\.md, Commands in the test's process, and docs\/contributing\.md, Hooks in the test's process\),$/mu,
  /^or add or raise its entry in test\/child-process-budget\.json, by the rule in docs\/test-processes\.md, Child-process budget, in the same pull request, and say why in the pull request's description\.$/mu,
];

test('a file one child process over its budget fails the run, naming the file, its count, its budget, and the ways out', (t) => {
  const run = runTests(folder(t, { default: 300, files: { 'trio.test.mjs': 2 } }), ['trio.test.mjs', 'quiet.test.mjs']);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /pass 2/u, 'the runner itself passed');
  assert.match(run.stderr, /^trio\.test\.mjs started 3 child processes \(1 git, 2 other\), over its budget of 2 in test\/child-process-budget\.json\.$/mu);
  assert.doesNotMatch(run.stderr, /quiet\.test\.mjs started/u);
  for (const line of WAYS_OUT) assert.match(run.stderr, line);
  // What `tail` keeps, on its own, still says the run failed, and so do the counts a reader sums: 2 passes and 1 failure.
  assert.equal(run.stderr.split('\nRun summary:\n')[1], [
    'trio.test.mjs started 3 child processes (1 git, 2 other), over its budget of 2 in test/child-process-budget.json.',
    'ℹ fail 1',
    'Result: exit 1, the tests passed and a check of the run failed',
    '',
  ].join('\n'));
  assert.equal(runStatus(runCounts(run.stdout + run.stderr), false), 'failed');
});

test('the run ends only once stderr took the summary, however late a pipe takes it', (t) => {
  const where = folder(t);
  const slow = path.join(where.dir, 'slow-stderr.mjs');
  writeFileSync(slow, 'const write = process.stderr.write.bind(process.stderr);\nprocess.stderr.write = (text, done) => { setTimeout(() => write(text, done), 100); return false; };\n');
  // process-proof: only the ended process shows what its own exit cut off its stderr.
  const run = runTests(where, ['fails.test.mjs'], ['--import', slow]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /\nResult: exit 1, the test runner failed\n$/u);
});

test('a file over its budget of processes other than git fails the run, with its whole count within budget', (t) => {
  // process-proof: only a whole run shows that the second budget decides its exit status
  const run = runTests(folder(t, { default: 300, files: {}, other: { default: 1, files: {} } }), ['trio.test.mjs', 'quiet.test.mjs']);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /^trio\.test\.mjs started 2 child processes other than git, over its "other" budget of 1 in test\/child-process-budget\.json\.$/mu);
  assert.doesNotMatch(run.stderr, /quiet\.test\.mjs started|over its budget of/u);
  for (const line of WAYS_OUT) assert.match(run.stderr, line);
});

test('a file at its budget passes', (t) => {
  const run = runTests(folder(t, { default: 0, files: { 'trio.test.mjs': 3, 'quiet.test.mjs': 0 }, other: { default: 0, files: { 'trio.test.mjs': 2 } } }), ['trio.test.mjs', 'quiet.test.mjs']);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.doesNotMatch(run.stderr, /over its budget/u);
  assert.match(run.stderr, /\nRun summary:\nResult: exit 0, the tests and the checks of the run passed\n$/u);
});

test('a run that skipped a host case says so, and tells one it turned off from a host that is not there', (t) => {
  const where = folder(t);
  // process-proof: only a whole run shows that a pass with every host case skipped no longer reads as coverage
  const run = runTests(where, ['hosts.test.mjs', 'quiet.test.mjs']);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stderr, /^Skipped: 1 turned off \(AIDRIAN_SKIP_HOSTS=1\), 1 host unavailable \(opencode is not on PATH\), 1 missing a prerequisite \(python3 with termios\.tcsetwinsize\), 1 for another reason \(hosts\.test\.mjs\)$/mu);
  assert.match(run.stderr, /\nResult: exit 0, the tests and the checks of the run passed\n$/u, 'the skips are no failure of their own');
  // process-proof: a run with nothing skipped must say nothing, so the line only ever reports a real absence
  assert.doesNotMatch(runTests(where, ['quiet.test.mjs']).stderr, /Skipped/u);
});

test('with AIDRIAN_TEST_GIT=real no count is held to a budget, and a lost row still fails the run', (t) => {
  const where = folder(t, { default: 0, files: {} });
  // process-proof: only a whole run shows which of its checks the setting turns off
  const run = runTests(where, ['trio.test.mjs'], [], { AIDRIAN_TEST_GIT: 'real' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  // process-proof: the same setting on a file that loses its row, which the script must still refuse
  assert.equal(runTests(where, ['loses.test.mjs'], [], { AIDRIAN_TEST_GIT: 'real' }).status, 1);
});

test('a file with no entry is held to the default', (t) => {
  const run = runTests(folder(t, { default: 2, files: { 'busy.test.mjs': 5 } }), ['trio.test.mjs', 'busy.test.mjs']);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /^trio\.test\.mjs started 3 child processes \(1 git, 2 other\), over its budget of 2 in /mu);
  assert.doesNotMatch(run.stderr, /busy\.test\.mjs started/u);
});

test('with no budget file a run passes, and a file that did not run is not judged', (t) => {
  assert.equal(runTests(folder(t), ['busy.test.mjs']).status, 0);
  const run = runTests(folder(t, { default: 300, files: { 'busy.test.mjs': 0 } }), ['quiet.test.mjs']);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('a runner that failed keeps its status, and the budget is not judged', (t) => {
  const run = runTests(folder(t, { default: 0, files: {} }), ['fails.test.mjs', 'trio.test.mjs']);
  assert.equal(run.status, 1);
  assert.doesNotMatch(run.stderr, /over its budget/u);
});

test('a file that started and left no row fails a run whose runner passed, naming the file, within budget or not', (t) => {
  for (const budget of [undefined, { default: 300, files: { 'loses.test.mjs': 0 } }]) {
    const where = folder(t, budget);
    const run = runTests(where, ['loses.test.mjs', 'quiet.test.mjs']);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /pass 2/u, 'the runner itself passed');
    assert.match(run.stderr, /^loses\.test\.mjs left no row of its child processes in the test log, so its budget cannot be judged: run it again\.$/mu);
    assert.doesNotMatch(run.stderr, /quiet\.test\.mjs left no row/u);
    assert.deepEqual(Object.keys(rows(run.stderr)), ['quiet.test.mjs'], run.stderr);
    assert.deepEqual(readdirSync(where.temp), []);
  }
  const failed = runTests(folder(t), ['loses.test.mjs', 'fails.test.mjs']);
  assert.equal(failed.status, 1);
  assert.doesNotMatch(failed.stderr, /left no row/u, 'a runner that failed is not judged');
});

test('a test log that cannot be read fails a run whose runner passed, and the script still removes its folder', (t) => {
  const where = folder(t);
  const run = runTests(where, ['hides.test.mjs']);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /^Could not read the test log \S+files\.jsonl: /mu);
  assert.deepEqual(readdirSync(where.temp), []);
});

test('a test log removed or replaced after a file started fails a run whose runner passed, naming the log', (t) => {
  for (const file of ['drops.test.mjs', 'swaps.test.mjs']) {
    const where = folder(t);
    const run = runTests(where, [file]);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /pass 1/u, 'the runner itself passed');
    assert.match(run.stderr, /^Could not read the test log \S+files\.jsonl: it was removed or replaced after 1 test file started, so their rows cannot be judged: run them again$/mu, file);
    assert.deepEqual(readdirSync(where.temp), [], file);
  }
});

test('a run that selected no test file passes', (t) => {
  const where = folder(t, { default: 0, files: {} });
  for (const args of [['none/*.test.mjs'], ['--test-shard=2/2', 'quiet.test.mjs']]) {
    const run = runTests(where, args);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /tests 0/u, args.join(' '));
    assert.doesNotMatch(run.stderr, /Could not read the test log/u, args.join(' '));
  }
});

// Why the check below exists, pinned to the node this suite runs on: `node --test` answers `pass` about a name filter
// that selected nothing. When this case fails, node refuses an empty selection itself and the check can go.
// The counts are read in either spelling node's own reporters give them, `ℹ tests 1` from spec and `# tests 1` from
// tap, since which of them a bare run defaults to is the node version's and the terminal's to decide.
test('node --test counts a file as one passing test when the name filter selected no case, which is why the run judges the filter', (t) => {
  const { dir } = folder(t);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // process-proof: only node's own runner shows what a filter matching nothing makes it report, which no fixture can state.
  const ran = spawnSync(process.execPath, ['--test', '--test-name-pattern', 'zzz-no-such-case-zzz', 'quiet.test.mjs'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /^(?:ℹ|#) tests 1$/mu, 'the file itself is counted as a test');
  assert.match(ran.stdout, /^(?:ℹ|#) pass 1$/mu);
  assert.doesNotMatch(ran.stdout, /does nothing/u, 'and no case of the file ran at all');
});

test('a name filter that selected no test case fails a run whose runner passed, naming the filter and the way out', (t) => {
  const where = folder(t);
  const refused = /^The name filter selected no test case, so this run proves nothing about one: node counts each test file it ran as one passing test of its own\. Read the case name from the test file and filter on words it holds, or run the file with no filter \(docs\/test-practice\.md, Keep the evidence of a run\)\.$/mu;
  const replaced = /^The test cases the name filter selected could not be counted, because this run names its own test reporter, which is where the count comes from: run it without --test-reporter, or with no filter\.$/mu;
  const unfiled = /^The test cases the name filter selected could not be counted, because no test file of this run left a count of its own\. Either it selected no test file, or every file it ran registered no case, as a file left without its test block has, or the run turned process isolation off and node counted no file apart\. Check that the selection names a file and that the file still holds the case, and run it with isolation on\.$/mu;
  for (const [args, more, status, says] of [
    [['--test-name-pattern=zzz-no-such-case-zzz', 'quiet.test.mjs'], {}, 1, refused],
    [['--test-name-pattern', 'zzz-no-such-case-zzz', 'quiet.test.mjs'], {}, 1, refused],
    [['--test_name_pattern=zzz-no-such-case-zzz', 'quiet.test.mjs'], {}, 1, refused],
    [['quiet.test.mjs'], { NODE_OPTIONS: '--test-name-pattern=zzz-no-such-case-zzz' }, 1, refused],
    // A filter and a file selection that between them ran nothing: no file left a count, so none of them says what ran.
    [['--test-name-pattern=zzz-no-such-case-zzz', 'none/*.test.mjs'], {}, 1, unfiled],
    // A file that registered no case leaves no count of its own, while node counts the file as one passing test: the
    // run says so rather than read that one as a case, which is what a dropped test block would hide behind.
    [['--test-name-pattern=does nothing', 'blank.test.mjs'], {}, 1, unfiled],
    // One file of the run leaving a count that holds the case is enough, whatever the others left.
    [['--test-name-pattern=does nothing', 'blank.test.mjs', 'quiet.test.mjs'], {}, 0, null],
    // With isolation off node counts no file apart, so the run says which read it has no count from rather than take
    // the root's count, which with isolation on would be the files themselves.
    [['--experimental-test-isolation=none', '--test-name-pattern=does nothing', 'quiet.test.mjs'], {}, 1, unfiled],
    // A run that names its own reporter writes no count, so an empty selection cannot be told from a real one.
    [['--test-reporter=dot', '--test-name-pattern=does nothing', 'quiet.test.mjs'], {}, 1, replaced],
    // A filter that selected a case, and a run that asked for none, pass.
    [['--test-name-pattern=does nothing', 'quiet.test.mjs'], {}, 0, null],
    [['quiet.test.mjs'], {}, 0, null],
  ]) {
    // process-proof: only the whole script shows that the filter it was given decides its exit status.
    const run = runTests(where, args, [], more);
    const given = `${args.join(' ')} ${more.NODE_OPTIONS ?? ''}`;
    assert.equal(run.status, status, `${given}: ${run.stdout}${run.stderr}`);
    if (says) assert.match(run.stderr, says, given);
    if (says) assert.match(run.stderr, /^The name filter it was given: `[^`]+`\.$/mu, given);
    if (says) assert.match(run.stderr, /\nℹ fail 1\nResult: exit 1, the tests passed and a check of the run failed\n$/u, given);
    if (!says) assert.doesNotMatch(run.stderr, /name filter/u, given);
    // The pattern is an argument of the run, which the summary carries none of: it is named above it instead.
    const summary = run.stderr.split('\nRun summary:\n')[1] ?? '';
    assert.doesNotMatch(summary, /zzz-no-such-case-zzz|does nothing/u, given);
    assert.deepEqual(readdirSync(where.temp), [], given);
  }
});

test('a budget file that cannot be read fails a run whose runner passed, and the script still removes its folder', (t) => {
  for (const budget of ['{ not json', JSON.stringify({ default: 300, files: {}, other: { default: 100 } }), JSON.stringify({ default: 300, files: { 'quiet.test.mjs': 'many' } }), JSON.stringify({ files: {} }), JSON.stringify({ default: 300, files: null }), JSON.stringify({ default: 300, files: [] }), 'null']) {
    const where = folder(t, budget);
    const run = runTests(where, ['quiet.test.mjs']);
    assert.equal(run.status, 1, budget);
    assert.match(run.stderr, /^Could not read the child-process budget test\/child-process-budget\.json: /mu, budget);
    assert.deepEqual(readdirSync(where.temp), []);
  }
});

test('this repository`s budget is the default 300 and names only test files that exist, each above the default', () => {
  const budget = JSON.parse(readFileSync(path.join(ROOT, 'test/child-process-budget.json'), 'utf8'));
  assert.deepEqual(Object.keys(budget).sort(), ['default', 'files', 'other']);
  assert.deepEqual([budget.default, budget.other.default], [300, 100]);
  const entries = [[budget, 50], [budget.other, 25]].flatMap(([part, step]) => Object.entries(part.files).map(([name, count]) => ({ name, count, step, least: part.default })));
  for (const { name, count, step, least } of entries) {
    assert.ok(existsSync(path.join(ROOT, 'test', name)), `${name} names no test file`);
    assert.ok(name.endsWith('.test.mjs'), name);
    assert.ok(Number.isInteger(count) && count > least && count % step === 0, `${name}: ${count} is not a multiple of ${step} above the default`);
  }
});

test('this repository`s config records the script as a test run, and the script alone as the full suite', () => {
  const { testing } = JSON.parse(readFileSync(path.join(ROOT, '.aidrian/config.json'), 'utf8'));
  for (const command of ['node scripts/run-tests.mjs', 'node scripts/run-tests.mjs test/git.test.mjs']) {
    assert.equal(testRuns(command, ROOT, testing).length, 1, command);
  }
  const invocation = (command) => readInvocation(lexPipeline(command).segments[0]);
  assert.equal(isFullSuite(invocation('node scripts/run-tests.mjs'), testing), true);
  assert.equal(isFullSuite(invocation('node scripts/run-tests.mjs test/git.test.mjs'), testing), false);
});

test('the wait for test files a signal left running ends by its deadline however many zombies the probe still finds', () => {
  // 48 zombies no parent reaped: the signal-free probe finds each, and each table read takes 250 ms of a 10-second wait.
  let clock = 0;
  const reads = [];
  const state = (pid, timeout) => {
    reads.push({ at: clock, timeout });
    clock += Math.min(250, timeout);
    return { zombie: true };
  };
  awaitFiles(Array.from({ length: 48 }, (_, i) => 100 + i), 10_000, { now: () => clock, alive: () => true, state, pause: (ms) => { clock += ms; } });
  assert.ok(clock <= 10_000, `the wait ended at ${clock} ms`);
  assert.ok(reads.every(({ at, timeout }) => at < 10_000 && timeout === 10_000 - at), JSON.stringify(reads.slice(-3)));
  // Zombies alone end the wait with one scan within the deadline, and no pause.
  clock = 0;
  awaitFiles([100, 101], 10_000, { now: () => clock, alive: () => true, state, pause: () => assert.fail('paused for zombies') });
});
