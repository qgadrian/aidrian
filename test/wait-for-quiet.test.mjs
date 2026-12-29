import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { isTestRun, parseRow, PS_ARGS, testRuns } from '../scripts/wait-for-quiet.mjs';

const WAITER = path.join(process.cwd(), 'scripts', 'wait-for-quiet.mjs');
// What a waiter typed onto a command line looked for, and so carried in its own arguments: the deadlock of lesson f3d5bcd3.
const NAIVE = /npm test|node --test/u;
// A shell holding every dangerous word, as the waiter that deadlocked did.
const DECOY = 'while :; do sleep 2; done # pgrep -fl "npm test|node --test"';

// The `ps` row of a live process, once its arguments are the ones it was started with: between fork and exec they are
// still this process's own, and a row read then says nothing about the process under test.
function psRow(pid, expect) {
  for (let left = 30; ; left--) {
    // process-proof: the words a real process carries in `ps` are the evidence; a hand-written line would assume them.
    const ran = spawnSync('ps', ['-ww', '-o', 'pid=,args=', '-p', String(pid)], { encoding: 'utf8' });
    const row = ran.status === 0 ? parseRow(ran.stdout) : null;
    if (row?.command.includes(expect)) return row;
    assert.ok(left > 0, `ps never showed pid ${pid} running ${expect}: ${JSON.stringify(ran.stdout)} ${ran.stderr}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

test('a waiter that carries the words it looks for is no test run, however a naive match reads it', () => {
  const carriers = [
    `  4001 /bin/zsh -c ${DECOY}`,
    '  4002 pgrep -fl npm test|node --test',
    '  4003 /bin/sh -c node --test test/a.test.mjs && git push',
    '  4004 grep -rn npm test docs',
  ];
  for (const line of carriers) {
    const row = parseRow(line);
    // The case is about self-matching: each line is one a naive full-line pattern does count.
    assert.match(row.command, NAIVE, `${row.command} is no decoy unless a naive pattern matches it`);
    assert.equal(isTestRun(row), false, `${row.command} runs no test: its first token is no runner`);
  }
  assert.deepEqual(testRuns(carriers.join('\n')), []);
});

test('a run of the tests is counted by the program it runs', () => {
  const running = [
    '  5001 npm test',
    '  5002 npm test test/a.test.mjs test/b.test.mjs',
    '  5003 /opt/homebrew/bin/npm run test',
    '  5004 node --test test/a.test.mjs',
    '  5005 /usr/bin/node --test-concurrency=1 --test test/a.test.mjs',
  ];
  assert.deepEqual(testRuns(running.join('\n')).map((row) => row.pid), [5001, 5002, 5003, 5004, 5005]);
});

test('other work of the same runners is no test run', () => {
  const other = [
    '  6001 npm run build',
    '  6002 npm run gate:until',
    '  6003 npm exec mcp-remote@0.19.0 https://example.invalid/mcp',
    '  6004 /opt/homebrew/bin/pnpm run test',
    `  6005 node ${WAITER} --once`,
    '  6006 node scripts/run-tests.mjs --test-reporter spec',
  ];
  assert.deepEqual(testRuns(other.join('\n')), []);
});

test('the caller is never one of the runs it waits on', () => {
  const own = `  ${process.pid} node --test test/wait-for-quiet.test.mjs`;
  assert.deepEqual(testRuns(own), []);
  assert.deepEqual(testRuns(own, { selfPid: 0 }).map((row) => row.pid), [process.pid]);
});

test('a row of anything but a pid and a command line is no row', () => {
  assert.equal(parseRow('  PID ARGS'), null);
  assert.equal(parseRow(''), null);
  assert.equal(parseRow('  7001  '), null);
  assert.deepEqual(parseRow('  7002   npm test  '), { pid: 7002, command: 'npm test' });
});

test('ps is given no pattern, so nothing the waiter starts carries the words either', () => {
  assert.ok(PS_ARGS.length > 0);
  for (const argument of PS_ARGS) assert.equal(NAIVE.test(argument), false, `ps carries the pattern ${argument}`);
});

test('a real decoy is not counted, a real test run is, and the waiter counts neither itself nor a sibling waiter', t => {
  // process-proof: the deadlock was two live processes reading each other, and only a live one has a `ps` row to read.
  const decoy = spawn('/bin/sh', ['-c', DECOY], { stdio: 'ignore' });
  const folder = mkdtempSync(path.join(tmpdir(), 'quiet-'));
  const file = path.join(folder, 'holder.test.mjs');
  writeFileSync(file, 'import test from "node:test";\ntest("holds", async () => { await new Promise(done => setTimeout(done, 20_000)); });\n');
  // Node's own test runner set this for the process this case runs in; a nested run that inherits it runs no file at all.
  const { NODE_TEST_CONTEXT: _nested, ...env } = process.env;
  // process-proof: a real `node --test` is what the waiter must count, so the case cannot pass by counting nothing at all.
  const running = spawn(process.execPath, ['--test', file], { stdio: 'ignore', env });
  // process-proof: a second waiter is the other half of the deadlock; its row exists only while it polls.
  const sibling = spawn(process.execPath, [WAITER, '--interval', '2', '--timeout', '60'], { stdio: 'ignore' });
  t.after(() => {
    for (const child of [decoy, running, sibling]) child.kill('SIGKILL');
  });
  assert.match(psRow(decoy.pid, 'sleep').command, NAIVE, 'the decoy carries the words a naive waiter looks for');
  assert.equal(isTestRun(psRow(decoy.pid, 'sleep')), false, 'the decoy shell runs no test');
  assert.equal(isTestRun(psRow(running.pid, '--test')), true, 'the planted node --test is a test run');
  assert.match(psRow(sibling.pid, 'wait-for-quiet').command, /wait-for-quiet/u);

  // process-proof: what the session acts on is the program's own answer about this machine.
  const waited = spawnSync(process.execPath, [WAITER, '--once'], { encoding: 'utf8' });
  assert.notEqual(waited.status, 2, `the waiter could not read the machine: ${waited.stderr}`);
  const listed = waited.stdout.split('\n').filter(Boolean).map((line) => Number(line.split(' ')[0]));
  assert.ok(listed.includes(running.pid), `the waiter missed the running test ${running.pid}: ${waited.stdout}`);
  assert.ok(!listed.includes(decoy.pid), `the waiter counted the decoy ${decoy.pid} as a test run: ${waited.stdout}`);
  assert.ok(!listed.includes(sibling.pid), `the waiter counted a sibling waiter ${sibling.pid}: ${waited.stdout}`);
});
