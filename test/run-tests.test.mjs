import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { isFullSuite, runCounts, runStatus, testRuns } from '../plugins/aidrian/lib/check-runs.mjs';
import { lexPipeline, readInvocation } from '../plugins/aidrian/lib/shell-lex.mjs';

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
  'kills.test.mjs': ["import test from 'node:test';", "test('kills its runner', () => { process.kill(process.ppid, 'SIGKILL'); });"],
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

// Durable evidence is intentional; the process-count scratch folder must still be removed.
const scratch = temp => readdirSync(temp).filter(name => !name.startsWith('aidrian-test-runs-'));

test('a failed run retains its own complete output independently of a caller redirect', t => {
  const where = folder(t);
  writeFileSync(path.join(where.dir, 'evidence.test.mjs'), `
    import test from 'node:test';
    test('output from both streams', () => {
      process.stdout.write('stdout evidence\\n');
      process.stderr.write('stderr evidence\\n');
      throw new Error('a failure');
    });
  `);
  // process-proof: the runner must save child stdout, stderr and its final status before exiting.
  const ran = runTests(where, ['evidence.test.mjs']);
  assert.equal(ran.status, 1);
  const file = /^Run output: (.+)$/mu.exec(ran.stderr)?.[1];
  assert.ok(file, 'the runner names its private output file');
  const saved = readFileSync(file, 'utf8');
  for (const line of ['stdout evidence', 'stderr evidence']) assert.ok(saved.includes(line));
  for (const line of ran.stdout.split('\n')) assert.ok(saved.includes(line), 'the whole child output survives, not only its tail');
  assert.match(saved, /Result: exit 1, the test runner failed/u);
  assert.match(saved, /a failure/u);
});

test('capture append failures preserve terminal output, summary, child status and cleanup', t => {
  const where = folder(t);
  const preload = path.join(where.dir, 'capture-failure.mjs');
  writeFileSync(preload, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const append = fs.appendFileSync;
    fs.appendFileSync = (file, text, ...args) => {
      if (String(file).endsWith('/output.log') && String(text).includes(process.env.CAPTURE_FAIL_AT)) {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      }
      return append(file, text, ...args);
    };
    syncBuiltinESMExports();
  `);
  for (const phase of ['does nothing', 'Result: exit']) {
    // process-proof: an ENOSPC in the wrapper's output listener or final summary must not abort its child or exit path.
    const ran = runTests(where, ['quiet.test.mjs'], ['--import', preload], { CAPTURE_FAIL_AT: phase });
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    assert.match(ran.stdout, /does nothing/u);
    assert.match(ran.stderr, /Result: exit 0/u);
    assert.equal(ran.stderr.match(/Test run evidence is incomplete:/gu)?.length, 1);
    assert.deepEqual(scratch(where.temp), []);
    const file = /^Run output: (.+)$/mu.exec(ran.stderr)?.[1];
    assert.ok(file);
    assert.equal(typeof JSON.parse(readFileSync(path.join(path.dirname(file), 'run.json'))).ended, 'number');
    assert.ok(!readFileSync(file, 'utf8').includes(phase), 'failed capture must not be presented as complete');
  }
  // process-proof: failed capture must preserve a real failing child's nonzero status and final diagnostic.
  const failed = runTests(where, ['fails.test.mjs'], ['--import', preload], { CAPTURE_FAIL_AT: 'fails' });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /a failure/u);
  assert.match(failed.stderr, /Result: exit 1, the test runner failed/u);
  assert.equal(failed.stderr.match(/Test run evidence is incomplete:/gu)?.length, 1);
  assert.deepEqual(scratch(where.temp), []);
});

test('overlapping runner processes report contention without excusing a failed test', { timeout: 60_000 }, async t => {
  const where = folder(t);
  const release = path.join(where.dir, 'release');
  writeFileSync(path.join(where.dir, 'paused.test.mjs'), `
    import { existsSync } from 'node:fs';
    import { setTimeout } from 'node:timers/promises';
    import test from 'node:test';
    test('held until the sibling finished', async () => {
      console.log('runner-ready');
      while (!existsSync(${JSON.stringify(release)})) await setTimeout(10);
    });
  `);
  const env = { ...process.env, TMPDIR: where.temp, AIDRIAN_TEST_OUTPUT_DIR: path.join(where.dir, 'private-output') };
  delete env.NODE_TEST_CONTEXT;
  // process-proof: two live runner processes must observe each other's intervals, not a simulated load value.
  const first = spawn(process.execPath, [SCRIPT, 'paused.test.mjs'], { cwd: where.dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => first.kill());
  let output = '';
  let errors = '';
  first.stderr.on('data', chunk => { errors += chunk; });
  const ended = new Promise(resolve => first.on('close', (code, signal) => resolve({ code, signal })));
  const ready = new Promise((resolve, reject) => {
    first.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('runner-ready')) resolve();
    });
    first.on('error', reject);
    first.on('close', () => reject(new Error('runner ended before the barrier')));
  });
  let second;
  try {
    await ready;
    // process-proof: a failing sibling ends while the first is alive, and must keep its own nonzero exit.
    second = runTests(where, ['fails.test.mjs']);
  } finally {
    writeFileSync(release, '');
  }
  assert.deepEqual(await ended, { code: 0, signal: null });
  assert.equal(second.status, 1);
  for (const text of [errors, second.stderr]) assert.match(text, /Concurrent test runs: 1 overlapping run/u);
  const files = [errors, second.stderr].map(text => /^Run output: (.+)$/mu.exec(text)[1]);
  assert.notEqual(files[0], files[1]);
  assert.ok(files[0].startsWith(path.join(where.dir, 'private-output')));
  assert.doesNotMatch(readFileSync(files[0], 'utf8'), /a failure/u);
  assert.match(readFileSync(files[1], 'utf8'), /a failure/u);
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
  assert.deepEqual(scratch(where.temp), [], 'the script removes its temporary folder');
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
        process.nextTick(() => child.emit('close', 0));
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
  assert.deepEqual(scratch(where.temp), []);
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
  assert.deepEqual(scratch(where.temp), []);
});

test('a stderr that throws on every write leaves the runner`s status, and the script still removes its folder', (t) => {
  const where = folder(t);
  // Loaded into the script's process alone: the runner it starts writes to stderr as usual.
  const broken = path.join(where.dir, 'broken-stderr.mjs');
  writeFileSync(broken, "process.stderr.write = () => { throw new Error('stderr is closed'); };\n");
  const run = runTests(where, ['quiet.test.mjs'], ['--import', pathToFileURL(broken).href]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(scratch(where.temp), []);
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
    'Result: exit 1, the tests passed and the child-process budget check failed',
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
  assert.match(run.stderr, /\nRun summary:\nResult: exit 0, the tests and the child-process budget passed\n$/u);
});

test('a run that skipped a host case says so, and tells one it turned off from a host that is not there', (t) => {
  const where = folder(t);
  // process-proof: only a whole run shows that a pass with every host case skipped no longer reads as coverage
  const run = runTests(where, ['hosts.test.mjs', 'quiet.test.mjs']);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stderr, /^Skipped: 1 turned off \(AIDRIAN_SKIP_HOSTS=1\), 1 host unavailable \(opencode is not on PATH\), 1 missing a prerequisite \(python3 with termios\.tcsetwinsize\), 1 for another reason \(hosts\.test\.mjs\)$/mu);
  assert.match(run.stderr, /\nResult: exit 0, the tests and the child-process budget passed\n$/u, 'the skips are no failure of their own');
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
    assert.deepEqual(scratch(where.temp), []);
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
  assert.deepEqual(scratch(where.temp), []);
});

test('a test log removed or replaced after a file started fails a run whose runner passed, naming the log', (t) => {
  for (const file of ['drops.test.mjs', 'swaps.test.mjs']) {
    const where = folder(t);
    const run = runTests(where, [file]);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /pass 1/u, 'the runner itself passed');
    assert.match(run.stderr, /^Could not read the test log \S+files\.jsonl: it was removed or replaced after 1 test file started, so their rows cannot be judged: run them again$/mu, file);
    assert.deepEqual(scratch(where.temp), [], file);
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

test('a budget file that cannot be read fails a run whose runner passed, and the script still removes its folder', (t) => {
  for (const budget of ['{ not json', JSON.stringify({ default: 300, files: {}, other: { default: 100 } }), JSON.stringify({ default: 300, files: { 'quiet.test.mjs': 'many' } }), JSON.stringify({ files: {} }), JSON.stringify({ default: 300, files: null }), JSON.stringify({ default: 300, files: [] }), 'null']) {
    const where = folder(t, budget);
    const run = runTests(where, ['quiet.test.mjs']);
    assert.equal(run.status, 1, budget);
    assert.match(run.stderr, /^Could not read the child-process budget test\/child-process-budget\.json: /mu, budget);
    assert.deepEqual(scratch(where.temp), []);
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
