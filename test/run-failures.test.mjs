// The last lines of a run of scripts/run-tests.mjs (scripts/run-failures.mjs), from the events node's runner gives a reporter.
// test/run-tests.test.mjs holds a real run's.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import failures, { failureOf, formatSummary, reporterArgs } from '../scripts/run-failures.mjs';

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
  const text = formatSummary({ status: 1, code: 0, failed: many, problems: many.map(({ file }) => file) });
  assert.ok(Buffer.byteLength(text) <= 4096, `${Buffer.byteLength(text)} bytes`);
  assert.ok(text.split('\n').length <= 32, text);
  assert.doesNotMatch(text, /\u001b/u);
  assert.match(text, /\nℹ fail 1\nResult: exit 1, the tests passed and the child-process budget check failed\n$/u, 'the result outlives the cut');
});

test('the reporter joins the ones the run names, each with its own destination', () => {
  const own = [`--test-reporter=${new URL('../scripts/run-failures.mjs', import.meta.url)}`, '--test-reporter-destination=/t/f'];
  const added = (args, options) => reporterArgs(args, '/t/f', options).slice(own.length);
  assert.deepEqual(reporterArgs([], '/t/f', { major: 22 }).slice(0, own.length), own);
  assert.deepEqual([added([], { major: 22 }), added([], { major: 22, tty: true }), added([], { major: 24 })], ['tap', 'spec', 'spec'].map((name) => [`--test-reporter=${name}`, '--test-reporter-destination=stdout']));
  assert.deepEqual(added(['--test-reporter', 'dot'], { major: 24 }), ['--test-reporter-destination=stdout']);
  assert.deepEqual(added(['--test-reporter=dot', '--test-reporter-destination=out'], { major: 24 }), []);
  // After a file, or `--`, a flag is the test's own argument and names no reporter.
  for (const args of [['a.test.mjs', '--test-reporter=dot'], ['--', '--test-reporter=dot'], ['--test-only', '--test-timeout', '9', 'a.test.mjs', '--test-reporter', 'dot']]) {
    assert.deepEqual(added(args, { major: 24 }), ['--test-reporter=spec', '--test-reporter-destination=stdout'], args.join(' '));
  }
  // Node reads NODE_OPTIONS first, so a reporter there takes the first destination.
  assert.deepEqual(reporterArgs([], '/t/f', { major: 24, env: '--no-warnings --test-reporter=dot' }), ['--test-reporter-destination=stdout', ...own]);
  assert.deepEqual(reporterArgs([], '/t/f', { major: 24, env: '--test-reporter dot --test-reporter-destination=out' }), own);
});
