import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { handle, isTestRun, parseRow, PS_ARGS, runnerOf, testRuns } from '../scripts/wait-for-quiet.mjs';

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

test('a run of the tests is counted by the program it runs, in this checkout or any other', () => {
  const running = [
    '  5001 npm test',
    '  5002 npm test test/a.test.mjs test/b.test.mjs',
    '  5003 /opt/homebrew/bin/npm run test',
    '  5004 node --test test/a.test.mjs',
    '  5005 /usr/bin/node --test-concurrency=1 --test test/a.test.mjs',
    // The wait is machine-wide, which is its point: another checkout's run loads the same machine.
    '  5006 /usr/bin/node --test /elsewhere/another-project/test/a.test.mjs',
  ];
  assert.deepEqual(testRuns(running.join('\n')).map((row) => row.pid), [5001, 5002, 5003, 5004, 5005, 5006]);
});

test('a wrapped suite counts through the run it starts, never through its wrapper', () => {
  // Each row is judged on its own, so a named script or another package manager is seen by what it started, not by
  // itself, and either recognized row counts: the `npm test` of a suite that never reaches `node --test` as much as
  // the `node --test` of one that does.
  const wrapped = [
    '  8001 npm run test:unit',
    '  8002 /opt/homebrew/bin/pnpm test',
    '  8003 make test',
    '  8004 /usr/bin/node --test test/a.test.mjs',
    '  8005 npm test',
  ];
  assert.deepEqual(testRuns(wrapped.join('\n')).map((row) => row.pid), [8004, 8005]);
});

test('where a space falls in a program path decides whether its run is seen, the limit the doc states', () => {
  // `ps -o args=` puts no boundary between the program and its arguments, so a path holding a space cannot be told
  // from a program followed by an argument, and the first word is all there is to go on. Reading further would make
  // `/bin/sh -c cd /tmp/node && …` a test run, which is the self-matching this script exists to avoid.
  assert.equal(isTestRun(parseRow('  9001 /Volumes/Dev Tools/node/bin/node --test test/a.test.mjs')), false);
  // The same installation one folder along: the first word ends in `node`, so this one counts by accident.
  assert.equal(isTestRun(parseRow('  9002 /Volumes/node tools/bin/node --test test/a.test.mjs')), true);
  assert.equal(isTestRun(parseRow('  9003 /Volumes/Dev/node/bin/node --test test/a.test.mjs')), true);
});

test('a run is named by its runner and its pid, never by its arguments', () => {
  assert.equal(runnerOf(parseRow('  5001 npm test test/private.test.mjs')), 'npm test');
  assert.equal(runnerOf(parseRow('  5002 /usr/bin/node --test /elsewhere/private-checkout/test/a.test.mjs')), 'node --test');
  assert.equal(runnerOf(parseRow('  5003 npm run build')), null);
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
  // The run's own file path stands for a private checkout: no lane's report may carry another lane's paths.
  const folder = mkdtempSync(path.join(tmpdir(), 'private-checkout-'));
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
  const lines = waited.stdout.split('\n').filter(Boolean);
  const listed = lines.map((line) => Number(line.split(' ')[0]));
  assert.ok(listed.includes(running.pid), `the waiter missed the running test ${running.pid}: ${waited.stdout}`);
  assert.ok(!listed.includes(decoy.pid), `the waiter counted the decoy ${decoy.pid} as a test run: ${waited.stdout}`);
  assert.ok(!listed.includes(sibling.pid), `the waiter counted a sibling waiter ${sibling.pid}: ${waited.stdout}`);
  // The report of one lane is read in another's transcript, so a run's own file path must not be in it.
  assert.ok(!waited.stdout.includes(path.basename(folder)), `the waiter printed a private checkout path: ${waited.stdout}`);
  assert.ok(!waited.stdout.includes(file), `the waiter printed the run's arguments: ${waited.stdout}`);
  assert.ok(lines.includes(`${running.pid} node --test`), `the run is named by its runner: ${waited.stdout}`);
});

test('a timeout under a second schedules the wait it names, not none at all', t => {
  const said = [];
  const quiet = (stream) => {
    const wrote = stream.write;
    stream.write = (text) => said.push(text);
    return () => {
      stream.write = wrote;
    };
  };
  const loud = [quiet(process.stdout), quiet(process.stderr)];
  // Whatever the case ends by, the streams go back: a stubbed stdout would swallow the rest of this file's output.
  t.after(() => {
    for (const back of loud) back();
  });
  // The clock is the case's own, so what it reads is the sleep the code asked for, never the wall time a loaded machine gave it.
  const naps = [];
  let clock = 1000;
  let scans = 0;
  const status = handle(['--timeout', '0.4', '--interval', '5'], {
    read: () => {
      scans += 1;
      // The fake clock moves only inside the sleep, so a poll that skips the sleep would spin here for ever.
      assert.ok(scans <= 2, `scan ${scans} came without a wait before it`);
      return '  5001 npm test\n';
    },
    now: () => clock,
    wait: (ms) => {
      naps.push(ms);
      clock += ms;
    },
  });
  assert.equal(status, 1);
  assert.equal(scans, 2, 'one poll, the wait, and the poll that finds the deadline gone');
  // A whole-second deadline rounds 0.4 to zero and asks for no sleep at all; a wait is no wait if it never happened.
  assert.deepEqual(naps, [400], 'the whole timeout is slept once, then the deadline ends the wait');
  assert.ok(said.some((text) => text.includes('looking again in 0.4s')), `it names the wait it asked for: ${said.join('')}`);
});

test('every run it found reaches a pipe, however long the list', t => {
  const folder = mkdtempSync(path.join(tmpdir(), 'fake-ps-'));
  const rows = 20_000;
  // Above every pid this machine issues, so the waiter's own row is none of these: it drops its own pid, and with a
  // fixture in the real range it drops one of the fixture's rows, which looks like output lost on the way out.
  const base = 9_000_000;
  writeFileSync(path.join(folder, 'ps'), `#!/bin/sh\nawk 'BEGIN { for (i = 1; i <= ${rows}; i++) print "  " (${base} + i) " npm test" }'\n`, { mode: 0o755 });
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // process-proof: output lost on exit is lost only in a real process writing to a real pipe, which is how a session reads it.
  const waited = spawnSync(process.execPath, [WAITER, '--once'], { encoding: 'utf8', env: { ...process.env, PATH: `${folder}:${process.env.PATH}` }, maxBuffer: 8 * 1024 * 1024 });
  assert.ok(waited.pid < base, `the waiter's own pid ${waited.pid} is inside the fixture's range, which it drops as its own`);
  // `process.exit` right after the write drops what stdout has queued, so the list arrives cut off at the pipe's buffer.
  const got = waited.stdout.split('\n').filter(Boolean);
  assert.equal(got.length, rows, `${got.length} of ${rows} runs reached the pipe; status ${waited.status}, stderr ${JSON.stringify(waited.stderr.slice(0, 200))}`);
  assert.equal(got.at(-1), `${base + rows} npm test`);
});
