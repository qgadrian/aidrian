import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs, { appendFileSync, constants, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { appendRow, appendRowsAtOnce, LOCKED, readRows, realFile, withLocks } from '../plugins/aidrian/lib/jsonl.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';

function tempFile(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-jsonl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'state/log.jsonl');
}

test('a missing file has no rows', (t) => {
  assert.deepEqual(readRows(tempFile(t)), { rows: [], skipped: 0 });
});

test('append creates the folder, and rows read back in order', (t) => {
  const file = tempFile(t);
  appendRow(file, { id: 1 });
  appendRow(file, { id: 2, text: 'line\nbreak' });
  assert.equal(readFileSync(file, 'utf8'), '{"id":1}\n{"id":2,"text":"line\\nbreak"}\n');
  assert.deepEqual(readRows(file), { rows: [{ id: 1 }, { id: 2, text: 'line\nbreak' }], skipped: 0 });
});

test('a line that holds no JSON object is skipped and counted; blank lines are ignored', (t) => {
  const file = tempFile(t);
  appendRow(file, { id: 1 });
  appendFileSync(file, '{"id":\n\n[1]\n"text"\n');
  appendRow(file, { id: 2 });
  assert.deepEqual(readRows(file), { rows: [{ id: 1 }, { id: 2 }], skipped: 3 });
});

test('a row appended after a write cut short starts its own line, so it still reads back', (t) => {
  const file = tempFile(t);
  appendRow(file, { id: 1 });
  appendFileSync(file, '{"id":2,"no');
  appendRow(file, { id: 3 });
  assert.equal(readFileSync(file, 'utf8'), '{"id":1}\n{"id":2,"no\n{"id":3}\n');
  assert.deepEqual(readRows(file), { rows: [{ id: 1 }, { id: 3 }], skipped: 1 });
});

test('final append callback follows tail read and serialization without swallowing refusal or losing cut-tail separation', t => {
  const file = tempFile(t);
  appendRow(file, { id: 1 });
  appendFileSync(file, '{"cut":');
  const original = readFileSync(file);
  const events = [];
  const read = fs.readSync;
  t.mock.method(fs, 'readSync', (...args) => { events.push('tail'); return read(...args); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const row = { toJSON() { events.push('serialize'); return { id: 2 }; } };
  assert.throws(() => appendRowsAtOnce(file, [row], () => {
    events.push('check');
    throw new Error('deadline exhausted');
  }), /deadline/u);
  assert.deepEqual(events, ['tail', 'serialize', 'check']);
  assert.deepEqual(readFileSync(file), original);
  events.length = 0;
  appendRowsAtOnce(file, [row], () => { events.push('check'); });
  assert.deepEqual(events, ['tail', 'serialize', 'check']);
  assert.equal(readFileSync(file, 'utf8'), '{"id":1}\n{"cut":\n{"id":2}\n');
});

// A blocking open of a named pipe with no reader waits forever, so the append runs in a child the case can stop: a writer
// that lost the discipline fails this case by its kill rather than hanging the suite. The kill is far above the time the
// child takes (test-processes.md, HANG_STOP in test/guard-budget.test.mjs), since it stops a run and asserts nothing.
const APPEND_HANG_STOP = 60_000;

test('an append to a named pipe with no reader fails at once and writes nothing, so its caller\'s own catch runs', { skip: process.platform === 'win32' && `${SKIP_REQUIRES}named pipes` }, (t) => {
  const file = tempFile(t);
  mkdirSync(path.dirname(file), { recursive: true });
  // process-proof: only a real FIFO in the filesystem shows whether the writer's open waits for a reader that never comes.
  const made = spawnSync('mkfifo', [file], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const jsonl = pathToFileURL(path.resolve(import.meta.dirname, '../plugins/aidrian/lib/jsonl.mjs')).href;
  const code = `import { appendRow } from ${JSON.stringify(jsonl)};
try { appendRow(${JSON.stringify(file)}, { id: 1 }); console.log('appended'); } catch (error) { console.log(\`caught \${error.code}\`); }`;
  // process-proof: a blocking open would hang this process, so only a child the case can kill turns a hang into a failure.
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: APPEND_HANG_STOP });
  assert.equal(run.signal, null, `the append waited on the named pipe until the case stopped it: ${run.stderr}`);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout.trim(), /^caught E[A-Z]+$/u);
  assert.ok(fs.lstatSync(file).isFIFO(), 'the named pipe is still at the path, replaced by no file');
});

// The tail probe and the write share one open, so nothing swaps the entry at the path between the check and the write.
test('an append opens its file once, without waiting, and reads the cut tail through that same open', (t) => {
  const file = tempFile(t);
  appendRow(file, { id: 1 });
  appendFileSync(file, '{"cut":');
  const asked = [];
  const { openSync, statSync } = fs;
  let statted = 0;
  t.mock.method(fs, 'openSync', function open(...args) {
    if (args[0] === file) asked.push(args[1]);
    return openSync.apply(this, args);
  });
  t.mock.method(fs, 'statSync', function stat(...args) {
    if (args[0] === file) statted += 1;
    return statSync.apply(this, args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  appendRow(file, { id: 2 });
  assert.equal(asked.length, 1, JSON.stringify(asked));
  assert.ok((asked[0] & constants.O_NONBLOCK) !== 0, `flags ${asked[0]}`);
  assert.equal(statted, 0);
  assert.equal(readFileSync(file, 'utf8'), '{"id":1}\n{"cut":\n{"id":2}\n');
});

// A write-only log took rows before the append and its tail probe shared one open; the probe is skipped, never the row.
test('an append to an existing write-only file still lands', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && `${SKIP_REQUIRES}a non-root user, since root reads every file` }, (t) => {
  const file = tempFile(t);
  appendRow(file, { id: 1 });
  fs.chmodSync(file, 0o200);
  appendRow(file, { id: 2 });
  fs.chmodSync(file, 0o600);
  assert.equal(readFileSync(file, 'utf8'), '{"id":1}\n{"id":2}\n');
});

// The write-only retry keeps the first open's discipline: a named pipe whose read-write open is refused is opened
// write-only without waiting, and refused as no regular file. A reader holds the pipe open, so a retry that lost
// O_NONBLOCK fails on its flags here rather than hanging the suite, and the write lands nowhere.
test('an append whose read-write open is refused retries write-only, without waiting, and still refuses a named pipe', { skip: process.platform === 'win32' && `${SKIP_REQUIRES}named pipes` }, (t) => {
  const file = tempFile(t);
  mkdirSync(path.dirname(file), { recursive: true });
  // process-proof: only a real FIFO in the filesystem shows the retry's open and its descriptor's type.
  const made = spawnSync('mkfifo', [file], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const reader = fs.openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  const asked = [];
  const { openSync } = fs;
  t.mock.method(fs, 'openSync', function open(...args) {
    if (args[0] !== file) return openSync.apply(this, args);
    asked.push(args[1]);
    if ((args[1] & constants.O_RDWR) !== 0) throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), { code: 'EACCES' });
    return openSync.apply(this, args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    fs.closeSync(reader);
  });
  assert.throws(() => appendRow(file, { id: 1 }), (error) => error.code === 'ENOTREG');
  assert.equal(asked.length, 2, JSON.stringify(asked));
  const retry = asked[1];
  assert.ok((retry & constants.O_WRONLY) !== 0 && (retry & constants.O_RDWR) === 0, `retry flags ${retry}`);
  assert.ok((retry & constants.O_NONBLOCK) !== 0, `the write-only retry opens without O_NONBLOCK: flags ${retry}`);
  assert.equal(fs.readSync(reader, Buffer.alloc(16)), 0, 'nothing was written to the pipe');
});

test('appends from concurrent processes all land, one per line', async (t) => {
  const file = tempFile(t);
  const jsonl = pathToFileURL(path.resolve(import.meta.dirname, '../plugins/aidrian/lib/jsonl.mjs')).href;
  const writer = (name) => {
    const code = `import { appendRow } from ${JSON.stringify(jsonl)};
for (let i = 0; i < 200; i++) appendRow(${JSON.stringify(file)}, { name: ${JSON.stringify(name)}, i, pad: 'x'.repeat(500) });`;
    return new Promise((resolve, reject) => {
      spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'inherit' })
        .on('error', reject)
        .on('exit', (status) => (status === 0 ? resolve() : reject(new Error(`writer exited ${status}`))));
    });
  };
  appendRow(file, { start: true });
  await Promise.all([writer('a'), writer('b')]);
  const { rows, skipped } = readRows(file);
  assert.equal(skipped, 0);
  assert.equal(rows.filter((row) => row.name === 'a').length, 200);
  assert.equal(rows.filter((row) => row.name === 'b').length, 200);
});

// The lock files of `file` on disk, sorted, and whether its newest generation is held (not released).
function lockFiles(file) {
  return readdirSync(path.dirname(file)).filter((name) => name.startsWith(`${path.basename(file)}.lock`)).sort();
}
function held(file) {
  const names = lockFiles(file);
  const top = Math.max(0, ...names.map((name) => /\.lock\.(\d+)$/u.exec(name)?.[1]).filter(Boolean).map(Number));
  return top > 0 && !names.includes(`${path.basename(file)}.lock.${top}.released`);
}
// A lock's first generation, held by `pid` on `host`, last written `ageMs` ago.
function planted(file, { pid, host = hostname(), ageMs = 0 }) {
  mkdirSync(path.dirname(file), { recursive: true });
  const name = `${file}.lock.1`;
  writeFileSync(name, `${JSON.stringify({ pid, host, nonce: 'test' })}\n`);
  if (ageMs) utimesSync(name, new Date(Date.now() - ageMs), new Date(Date.now() - ageMs));
  return name;
}
const HOUR = 3_600_000;

test('withLocks holds each file\'s lock while it runs, again inside itself, and lets go after a throw', (t) => {
  const file = tempFile(t);
  const other = file.replace(/log/u, 'other');
  assert.deepEqual(withLocks([file, other], () => withLocks([file], () => [held(file), held(other)])), [true, true]);
  assert.deepEqual([held(file), held(other)], [false, false]);
  assert.throws(() => withLocks([file], () => {
    throw new Error('boom');
  }), /boom/);
  assert.equal(held(file), false);
  assert.deepEqual(lockFiles(file), ['log.jsonl.lock.2', 'log.jsonl.lock.2.released'], 'each holder sweeps the generations below its own');
});

test('withLocks takes over a lock whose holder on this host is gone, and gives up on a live one after its wait', (t) => {
  const file = tempFile(t);
  planted(file, { pid: spawnSync(process.execPath, ['-e', '']).pid });
  assert.equal(withLocks([file], () => 'ran'), 'ran');
  assert.deepEqual(lockFiles(file), ['log.jsonl.lock.2', 'log.jsonl.lock.2.released']);
  rmSync(path.dirname(file), { recursive: true });
  const name = planted(file, { pid: process.pid });
  const before = readFileSync(name, 'utf8');
  const started = Date.now();
  assert.throws(() => withLocks([file], () => 'never', { waitMs: 100 }), (error) => error.code === LOCKED && error.message === `${realFile(file)} is locked by another process (pid ${process.pid}, ${realFile(name)}); try again`);
  assert.ok(Date.now() - started >= 100);
  assert.deepEqual([lockFiles(file), readFileSync(name, 'utf8')], [['log.jsonl.lock.1'], before], 'a lock it never took is left alone');
});

test('a live holder on this host keeps its lock however old it is; one on another host is abandoned only after a long time', (t) => {
  const file = tempFile(t);
  planted(file, { pid: process.pid, ageMs: HOUR });
  assert.throws(() => withLocks([file], () => 'never', { waitMs: 50 }), (error) => error.code === LOCKED, 'an hour old, its pid still runs');
  rmSync(path.dirname(file), { recursive: true });
  planted(file, { pid: 1, host: 'another-host', ageMs: 5 * 60_000 });
  assert.throws(() => withLocks([file], () => 'never', { waitMs: 50 }), (error) => error.code === LOCKED && error.message.includes('pid 1 on another-host'), 'its pid cannot be checked from here');
  rmSync(path.dirname(file), { recursive: true });
  planted(file, { pid: 1, host: 'another-host', ageMs: HOUR });
  assert.equal(withLocks([file], () => 'ran', { waitMs: 50 }), 'ran');
});

test('processes that find an abandoned lock at once take it one at a time, and never two together', async (t) => {
  // Each contender takes the lock once and exits while it holds it, so every lock after the first is taken over from a
  // holder that is gone, by the contenders still waiting, all at once.
  const jsonl = JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, '../plugins/aidrian/lib/jsonl.mjs')).href);
  for (let round = 0; round < 4; round += 1) {
    const file = tempFile(t);
    const log = `${file}.holders`;
    planted(file, { pid: spawnSync(process.execPath, ['-e', '']).pid });
    const start = Date.now() + 700;
    const code = (name) => `import { appendFileSync } from 'node:fs';
import { withLocks } from ${jsonl};
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
nap(Math.max(0, ${start} - Date.now()));
withLocks([${JSON.stringify(file)}], () => {
  appendFileSync(${JSON.stringify(log)}, 'in ${name}\\n');
  nap(5);
  appendFileSync(${JSON.stringify(log)}, 'out ${name}\\n');
  process.exit(0);
}, { waitMs: 60_000 });`;
    const names = Array.from({ length: 20 }, (_, i) => `c${i}`);
    const exits = await Promise.all(names.map((name) => new Promise((resolve) => {
      spawn(process.execPath, ['--input-type=module', '-e', code(name)], { stdio: 'inherit' }).on('close', resolve);
    })));
    assert.deepEqual(exits, names.map(() => 0));
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(lines.length, names.length * 2);
    for (let i = 0; i < lines.length; i += 2) {
      assert.deepEqual([lines[i].split(' ')[0], lines[i + 1]], ['in', lines[i].replace('in', 'out')], `round ${round + 1}, line ${i + 1}: one holder at a time`);
    }
  }
});

test('withLocks locks a file by its real path: two spellings through a symlinked folder are one lock, taken once', (t) => {
  const file = tempFile(t);
  mkdirSync(path.dirname(file), { recursive: true });
  const link = path.join(path.dirname(path.dirname(file)), 'linked');
  symlinkSync(path.dirname(file), link);
  const spelled = path.join(link, path.basename(file));
  const started = Date.now();
  const inside = withLocks([file, spelled], () => withLocks([spelled], () => [held(file), lockFiles(file)]), { waitMs: 2000 });
  assert.ok(Date.now() - started < 1000, `it took ${Date.now() - started} ms`);
  assert.deepEqual(inside, [true, ['log.jsonl.lock.1']], 'one generation, held');
  assert.equal(held(file), false);
  // A folder that does not exist yet, below the symlink: still one lock, in the real folder.
  const deeper = path.join(path.dirname(file), 'new/log.jsonl');
  assert.deepEqual(withLocks([deeper, path.join(link, 'new/log.jsonl')], () => lockFiles(deeper), { waitMs: 2000 }), ['log.jsonl.lock.1']);
  assert.equal(realFile(path.join(link, 'new/log.jsonl')), realFile(deeper));
});

// A named pipe there would make a plain read wait for a writer that never comes. What the open asks for says it cannot,
// with no process to make a pipe; a link to a device stands for an entry that is no regular file.
test('a lock file is opened without waiting, and an entry that is no regular file holds no lock', (t) => {
  const file = tempFile(t);
  mkdirSync(path.dirname(file), { recursive: true });
  symlinkSync('/dev/null', `${file}.lock.1`);
  const asked = [];
  const real = fs.openSync;
  t.mock.method(fs, 'openSync', function openSync(...args) {
    asked.push(args);
    return real.apply(this, args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  assert.equal(withLocks([file], () => 'ran', { waitMs: 50 }), 'ran');
  const flags = asked.filter(([name]) => String(name).endsWith('.lock.1')).map(([, flag]) => flag);
  assert.ok(flags.length > 0 && flags.every((flag) => (flag & constants.O_NONBLOCK) !== 0), JSON.stringify(flags));
});
