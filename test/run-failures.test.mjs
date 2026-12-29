// The last lines of a run of scripts/run-tests.mjs (scripts/run-failures.mjs), from the events node's runner gives a reporter.
// test/run-tests.test.mjs holds a real run's.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import failures, { SKIP_OFF, SKIP_REQUIRES, SKIP_UNAVAILABLE, casesRan, emptyFilter, failureOf, filterGiven, formatSummary, isolationOff, nameFilters, reporterArgs, skipOf } from '../scripts/run-failures.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HERE = import.meta.filename;
const thrown = (run) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('it threw nothing');
};
const failed = (cause, more = {}) => ({ file: HERE, name: 'a test', line: 1, details: { error: { failureType: 'testCodeFailure', cause } }, ...more });
const kindOf = (cause) => failureOf(failed(cause), { root: ROOT }).kind;

const SECRET = 'token-1234 /srv/private/key';

test('a failure keeps where it is, its source line, and its class, and never its message or text values', () => {
  const git = thrown(() => assert.equal(128, 0, `clone --config ${SECRET}: fatal: write error: No space left on device`));
  const read = failureOf(failed(git), { root: ROOT });
  assert.equal(read.file, 'test/run-failures.test.mjs');
  assert.match(read.at, /^test\/run-failures\.test\.mjs:\d+$/u);
  assert.match(read.source, /^const git = thrown\(\(\) => assert\.equal\(128, 0, /u);
  assert.equal(read.kind, 'AssertionError strictEqual: got 128, expected 0 (disk full)');
  assert.equal(kindOf(thrown(() => assert.equal(SECRET, 'x'))), 'AssertionError strictEqual', 'text values stay out');
  for (const error of [thrown(() => assert.equal(SECRET, 'x')), new Error(SECRET), Object.assign(new Error('x'), { name: SECRET, code: SECRET, operator: SECRET, signal: SECRET }), SECRET, null]) {
    assert.doesNotMatch(kindOf(error), /token|private/u);
  }
});

test('a failure is placed at its assertion in a checkout or file whose path holds a space or a letter outside ASCII', (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian checkout é ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'a file.test.mjs');
  writeFileSync(file, '\nassert.ok(x);\n');
  for (const frame of [`${pathToFileURL(file)}:2:8`, `TestContext.<anonymous> (${pathToFileURL(file)}:2:8)`, `${file}:2:8`]) {
    const read = failureOf(failed(Object.assign(new Error('x'), { stack: `Error: x\n    at ${frame}` }), { file }), { root });
    assert.deepEqual([read.at, read.source], ['a file.test.mjs:2', 'assert.ok(x);'], frame);
  }
});

test('the class of a failed command names its exit, its code, or its cause', () => {
  const command = (message, more) => kindOf(Object.assign(new Error(message), more));
  assert.equal(command('Command failed: git clone a b\nfatal: repository \'/nope\' does not exist', { status: 128 }), 'Error the command exited 128 (no git repository)');
  assert.equal(command('spawnSync git ENOENT', { code: 'ENOENT', status: null }), 'Error ENOENT (no such file)');
  assert.equal(command('spawnSync git ETIMEDOUT', { code: 'ETIMEDOUT', signal: 'SIGTERM' }), 'Error ETIMEDOUT SIGTERM (timed out)');
  assert.equal(command('fatal: Unable to create \'/x/.git/index.lock\': File exists.', { status: 128 }), 'Error the command exited 128 (git lock held)');
  assert.equal(command('fatal: something new', { status: 1 }), 'Error the command exited 1');
});

test('the reporter writes one line a failing test, none for a todo or a parent, and the printed class of a file that crashed', async () => {
  const crash = { file: path.resolve('../elsewhere/crash.test.mjs'), name: 'crash.test.mjs', line: 1, details: { error: { failureType: 'testCodeFailure', exitCode: 1, signal: null, cause: 'test failed' } } };
  const events = [
    { type: 'test:pass', data: {} },
    { type: 'test:fail', data: failed(new TypeError('x')) },
    { type: 'test:fail', data: failed(new Error('x'), { todo: true }) },
    { type: 'test:fail', data: failed('1 subtest failed', { details: { error: { failureType: 'subtestsFailed', cause: '1 subtest failed' } } }) },
    { type: 'test:fail', data: failed('timed out', { details: { error: { failureType: 'testTimeoutFailure', cause: 'test timed out after 20ms' } } }) },
    { type: 'test:stderr', data: { file: '../elsewhere/crash.test.mjs', message: `Error [ERR_MODULE_NOT_FOUND]: Cannot find ${SECRET}\n` } },
    { type: 'test:fail', data: crash },
  ];
  const lines = [];
  for await (const line of failures(events)) lines.push(JSON.parse(line));
  assert.deepEqual(lines.map(({ file, kind }) => [file, kind]), [
    ['test/run-failures.test.mjs', 'TypeError'],
    ['test/run-failures.test.mjs', 'the test timed out'],
    ['crash.test.mjs', 'the file exited 1 after printing Error ERR_MODULE_NOT_FOUND'],
  ]);
  assert.doesNotMatch(JSON.stringify(lines), /token|elsewhere/u);
});

test('a skipped case keeps the class its reason`s tag names, and an untagged one keeps no words', () => {
  const skipped = (skip, more = {}) => skipOf({ file: HERE, name: 'a test', skip, ...more }, { root: ROOT });
  assert.deepEqual(skipped(`${SKIP_OFF}AIDRIAN_SKIP_HOSTS=1`), { file: 'test/run-failures.test.mjs', why: 'off', reason: 'AIDRIAN_SKIP_HOSTS=1' });
  assert.deepEqual(skipped(`${SKIP_UNAVAILABLE}opencode is not on PATH`), { file: 'test/run-failures.test.mjs', why: 'unavailable', reason: 'opencode is not on PATH' });
  assert.deepEqual(skipped(`${SKIP_UNAVAILABLE}opencode 1.x is older than 2.0`).why, 'unavailable');
  assert.deepEqual(skipped(`${SKIP_REQUIRES}a POSIX platform`), { file: 'test/run-failures.test.mjs', why: 'requires', reason: 'a POSIX platform' });
  assert.deepEqual(skipped(`${SKIP_REQUIRES}python3 with termios.tcsetwinsize`).reason, 'python3 with termios.tcsetwinsize');
  // A tag with words no reason may carry keeps the class and loses the text, by the rule on messages.
  assert.deepEqual(skipped(`${SKIP_UNAVAILABLE}${SECRET}\u0007`), { file: 'test/run-failures.test.mjs', why: 'unavailable', reason: '' });
  // A boolean skip carries no reason at all, so it takes no class: no tag can be read out of `true`, and none is invented.
  for (const skip of [true, 'the host answered nothing', `${SECRET} is not on PATH`]) {
    const read = skipped(skip);
    assert.deepEqual([read.why, read.reason], ['other', ''], String(skip));
  }
  // A case that ran, one that failed, and a todo are no skip of their own.
  for (const data of [{ skip: false }, { skip: undefined }, { skip: `${SKIP_OFF}x`, todo: true }, { skip: `${SKIP_OFF}x`, todo: 'later' }]) {
    assert.equal(skipOf({ file: HERE, name: 'a test', ...data }, { root: ROOT }), null, JSON.stringify(data));
  }
  assert.doesNotMatch(JSON.stringify([skipped(`${SKIP_UNAVAILABLE}${SECRET}`), skipped(SECRET)]), /token|private/u);
});

test('the reporter writes one line a skipped case, and the summary tells a case turned off from a host that is not there', async () => {
  const events = [
    { type: 'test:pass', data: { file: HERE, name: 'ran', skip: null, todo: null } },
    { type: 'test:pass', data: { file: HERE, name: 'off', skip: `${SKIP_OFF}AIDRIAN_SKIP_HOSTS=1`, todo: null } },
    { type: 'test:pass', data: { file: HERE, name: 'no host', skip: `${SKIP_UNAVAILABLE}codex is not on PATH`, todo: null } },
    { type: 'test:pass', data: { file: HERE, name: 'no python3', skip: `${SKIP_REQUIRES}python3 with termios.tcsetwinsize`, todo: null } },
    { type: 'test:pass', data: { file: HERE, name: 'bare', skip: true, todo: null } },
    { type: 'test:fail', data: failed(new TypeError('x')) },
  ];
  const lines = [];
  for await (const line of failures(events)) lines.push(JSON.parse(line));
  assert.deepEqual(lines.filter((line) => line.why !== undefined), [
    { file: 'test/run-failures.test.mjs', why: 'off', reason: 'AIDRIAN_SKIP_HOSTS=1' },
    { file: 'test/run-failures.test.mjs', why: 'unavailable', reason: 'codex is not on PATH' },
    { file: 'test/run-failures.test.mjs', why: 'requires', reason: 'python3 with termios.tcsetwinsize' },
    { file: 'test/run-failures.test.mjs', why: 'other', reason: '' },
  ]);
  assert.equal(lines.filter((line) => line.kind !== undefined).length, 1, 'a failure still writes its own line');

  const skipped = lines.filter((line) => line.why !== undefined);
  const summary = formatSummary({ status: 0, code: 0, ran: 1, skipped });
  assert.match(summary, /^Skipped: 1 turned off \(AIDRIAN_SKIP_HOSTS=1\), 1 host unavailable \(codex is not on PATH\), 1 missing a prerequisite \(python3 with termios\.tcsetwinsize\), 1 for another reason \(test\/run-failures\.test\.mjs\)$/mu);
  // Nothing skipped says nothing, and a class the run never saw is never named.
  assert.doesNotMatch(formatSummary({ status: 0, code: 0, ran: 1 }), /Skipped/u);
  const off = formatSummary({ status: 0, code: 0, ran: 1, skipped: [skipped[0], { ...skipped[0] }] });
  assert.match(off, /^Skipped: 2 turned off \(AIDRIAN_SKIP_HOSTS=1 ×2\)$/mu);
  assert.doesNotMatch(off, /unavailable|prerequisite|another reason/u);
});

test('the summary counts each file`s failures, keeps the first, and ends on the exit status, within its bounds', () => {
  const one = (file, kind = 'Error') => ({ file, at: `${file}:3`, source: 'assert.ok(x);', kind });
  assert.equal(formatSummary({ status: 1, code: 1, ran: 2, failed: [one('a.test.mjs'), one('b.test.mjs', 'TypeError'), one('b.test.mjs')] }), [
    '', 'Run summary:',
    'b.test.mjs: 2 failures, the first at b.test.mjs:3: TypeError', '    assert.ok(x);',
    'a.test.mjs: 1 failure at a.test.mjs:3: Error', '    assert.ok(x);',
    'Result: exit 1, the test runner failed', '',
  ].join('\n'));
  assert.match(formatSummary({ status: 0, code: 0 }), /\nResult: exit 0, no test file ran\n$/u);

  const many = Array.from({ length: 75 }, (_, i) => ({ file: `test/${'é'.repeat(300)}${i}.test.mjs`, at: null, source: `\u001b[31m${'é'.repeat(500)}`, kind: 'Error' }));
  const skipped = many.map(({ file }, i) => ({ file, why: i % 2 ? 'unavailable' : 'off', reason: `${'é'.repeat(70)}${i}` }));
  const text = formatSummary({ status: 1, code: 0, failed: many, problems: many.map(({ file }) => file), skipped });
  assert.ok(Buffer.byteLength(text) <= 4096, `${Buffer.byteLength(text)} bytes`);
  assert.ok(text.split('\n').length <= 32, text);
  assert.doesNotMatch(text, /\u001b/u);
  assert.match(text, /\nℹ fail 1\nResult: exit 1, the tests passed and a check of the run failed\n$/u, 'the result outlives the cut');
});

test('the reporter counts the test cases that ran, apart from the files node counts as tests of their own', async () => {
  const summary = (tests, file) => ({ type: 'test:summary', data: { counts: { tests, passed: tests, failed: 0 }, ...(file ? { file } : {}) } });
  const count = async (events) => {
    const lines = [];
    for await (const line of failures(events)) lines.push(JSON.parse(line));
    return lines.filter((line) => line.cases !== undefined);
  };
  // A file of its own a process leaves its own count, and the root counts those files rather than their cases.
  assert.deepEqual(await count([summary(2, HERE), summary(0, `${HERE}.other`), summary(2)]), [{ cases: 2, files: 2, all: 2 }]);
  // A filter that selected nothing still leaves the root counting each file it ran as one passing test.
  assert.deepEqual(await count([summary(0, HERE), summary(1)]), [{ cases: 0, files: 1, all: 1 }]);
  // A file that registered no case at all leaves no count of its own, and the root counts it as one test all the same.
  assert.deepEqual(await count([summary(1)]), [{ cases: 0, files: 0, all: 1 }]);
  // A run that wrote no summary, and one whose summary carries no count, say nothing rather than zero.
  assert.deepEqual(await count([{ type: 'test:pass', data: { file: HERE, name: 'ran' } }]), []);
  assert.deepEqual(await count([{ type: 'test:summary', data: { counts: { tests: 'many' } } }]), []);
});

test('the cases a run ran are its files` own counts, and the root`s only where its files shared one process', () => {
  // With a process a file, the files' counts are the cases, and a file that registered none leaves the zero it ran:
  // the root's count is the files themselves, which is why it is never read here.
  assert.equal(casesRan({ cases: 3, files: 2, all: 2 }, { isolated: true }), 3);
  assert.equal(casesRan({ cases: 0, files: 1, all: 1 }, { isolated: true }), 0);
  assert.equal(casesRan({ cases: 0, files: 0, all: 1 }, { isolated: true }), 0, 'a file that registered no case ran none');
  // With isolation off there is no file count at all, and the root counts the cases themselves.
  assert.equal(casesRan({ cases: 0, files: 0, all: 3 }, { isolated: false }), 3);
  assert.equal(casesRan({ cases: 0, files: 0, all: 0 }, { isolated: false }), 0);
  assert.equal(casesRan({ cases: 0, files: 0, all: null }, { isolated: false }), null, 'no count at all is no zero');
});

test('the test-name filters of a run are read where node reads its options, in either spelling it takes', () => {
  assert.deepEqual(nameFilters(['--test-name-pattern=a case', 'a.test.mjs']), ['a case']);
  assert.deepEqual(nameFilters(['--test-name-pattern', 'a case']), ['a case']);
  assert.deepEqual(nameFilters(['--test_name_pattern=a case']), ['a case']);
  assert.deepEqual(nameFilters([], '--no-warnings --test-name-pattern="a case"'), ['a case']);
  assert.deepEqual(nameFilters(['--test-name-pattern=one', '--test-name-pattern', 'two']), ['one', 'two']);
  // An option that takes the next word swallows it, so a value that looks like a file ends no scan.
  assert.deepEqual(nameFilters(['--test-concurrency', '2', '--import', 'a.mjs', '--test-name-pattern=a case']), ['a case']);
  // A pattern of any length is a filter: only what a message carries of it is bounded.
  assert.deepEqual(nameFilters([`--test-name-pattern=${'a'.repeat(3000)}`]).length, 1);
  // A run with no filter at all: every case of every file it named ran, so nothing had to be selected.
  for (const [args, env] of [[[]], [['a.test.mjs']], [['--test-only', 'a.test.mjs']], [['--test-skip-pattern=a case']], [[], '--no-warnings']]) {
    assert.deepEqual(nameFilters(args, env), [], `${args.join(' ')} ${env ?? ''}`);
  }
  // Node reads every word after the first test file, and after `--`, as that file's own argument and no option of its
  // own, so a word that looks like a filter there filters nothing and is read as nothing.
  for (const args of [['a.test.mjs', '--test-name-pattern=a case'], ['--', '--test-name-pattern=a case'], ['--test-reporter=dot', 'a.test.mjs', '--test-name-pattern=a case']]) {
    assert.deepEqual(nameFilters(args), [], args.join(' '));
  }
  // The last word of NODE_OPTIONS holds no pattern this can see, so the option names itself.
  assert.deepEqual(nameFilters([], '--test-name-pattern'), ['--test-name-pattern']);
  // A pattern carried into a message is short and holds no control character of its own.
  const long = nameFilters([`--test-name-pattern=${'é'.repeat(400)}\u0007\n`]);
  assert.equal(long.length, 1);
  assert.ok(long[0].length <= 80, `${long[0].length} characters`);
  assert.doesNotMatch(long[0], /\p{C}/u);
});

test('a run that turned process isolation off is read as one, in either spelling and neither value', () => {
  for (const [args, env] of [[['--experimental-test-isolation=none']], [['--test-isolation=none']], [['--test-isolation', 'none']], [['--test_isolation=none']], [[], '--test-isolation=none']]) {
    assert.equal(isolationOff(args, env), true, `${args.join(' ')} ${env ?? ''}`);
  }
  for (const [args, env] of [[[]], [['--test-isolation=process']], [['--test-isolation', 'process']], [['a.test.mjs', '--test-isolation=none']], [['--test-only']], [[], '--no-warnings']]) {
    assert.equal(isolationOff(args, env), false, `${args.join(' ')} ${env ?? ''}`);
  }
});

test('a name filter that selected no case refuses the run, and one that selected a case does not', () => {
  // The whole point: node has no mode that fails on an empty selection, so a run that filtered has to read the count.
  const [empty] = emptyFilter(['a case'], 0);
  assert.match(empty, /^The name filter selected no test case, so this run proves nothing about one: node counts each test file it ran as one passing test of its own\. /u);
  assert.match(empty, /Read the case name from the test file and filter on words it holds, or run the file with no filter \(docs\/test-practice\.md, Keep the evidence of a run\)\.$/u);
  // A count that could not be read is no count of zero, and no pass either: it says which read failed, and a run that
  // replaced the counting reporter is told from one that installed it and still read no count.
  const [replaced] = emptyFilter(['a case'], null, { counting: false });
  assert.match(replaced, /^The test cases the name filter selected could not be counted, because this run names its own test reporter, which is where the count comes from: run it without --test-reporter, or with no filter\.$/u);
  const [unwritten] = emptyFilter(['a case'], null);
  assert.match(unwritten, /^The test cases the name filter selected could not be counted: this run wrote no count of them, so an empty selection cannot be told from a real one\. Run it again, or with no filter\.$/u);
  // The pattern's own words are an argument of the run, which the summary these lines reach carries none of.
  const secret = [`token-1234 ${path.join(ROOT, 'private')}`];
  for (const lines of [emptyFilter(secret, 0), emptyFilter(secret, null), emptyFilter(secret, null, { counting: false })]) {
    assert.doesNotMatch(lines.join('\n'), /token|private/u);
  }
  // Named on stderr instead, where a run's arguments may be read.
  assert.equal(filterGiven(['one', 'two']), 'The name filter it was given: `one`, `two`.');
  // A filter that selected a case, and a run that asked for none, have nothing to say.
  for (const [filters, cases] of [[['a case'], 1], [['a case'], 12], [[], 0], [[], null]]) {
    assert.deepEqual(emptyFilter(filters, cases), [], `${filters.join(' ')} ${cases}`);
  }
});

test('the reporter joins the default one, and stays out of a run that may name its own', () => {
  const own = [`--test-reporter=${new URL('../scripts/run-failures.mjs', import.meta.url)}`, '--test-reporter-destination=/t/f'];
  for (const [options, name] of [[{ major: 22 }, 'tap'], [{ major: 22, tty: true }, 'spec'], [{ major: 24, env: '--no-warnings --test-name-pattern="a --test-reporter=dot"' }, 'spec']]) {
    assert.deepEqual(reporterArgs(['--test-only', '--test-name-pattern=--test-reporter', 'a.test.mjs'], '/t/f', options), [...own, `--test-reporter=${name}`, '--test-reporter-destination=stdout']);
  }
  for (const [args, env] of [[['--test-reporter', 'dot']], [['--test_reporter=dot']], [[], '--test_reporter=dot'], [['--test-reporter=dot', '--test-reporter-destination=out']], [['a.test.mjs', '--test-reporter=dot']], [[], '--test-reporter=dot'],
    [['--test-reporter-destination=out'], '--test-reporter=dot']]) {
    assert.deepEqual(reporterArgs(args, '/t/f', { major: 24, env }), [], `${args.join(' ')} ${env}`);
  }
});
