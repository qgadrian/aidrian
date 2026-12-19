import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startHost, stopHost, verifyDeletion } from '../scripts/opencode-inflight-proof.mjs';

test('a missing server executable rejects startup', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'empty-bin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(startHost(dir, { PATH: dir }), { code: 'ENOENT' });
});

test('a server ignoring termination gets a bounded forced shutdown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = [];
  const host = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill(signal) {
    signals.push(signal);
    if (signal === 'SIGKILL') queueMicrotask(() => host.emit('exit'));
    return true;
  } });
  const done = stopHost(host, 100);
  t.mock.timers.tick(100);
  await done;
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});

test('both shutdown deadlines expiring releases the child and all three pipes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const actions = [];
  const pipe = name => ({ destroy: () => actions.push(name) });
  const host = Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null, kill: signal => Boolean(actions.push(signal)),
    unref: () => actions.push('unref'), stdin: pipe('stdin'), stdout: pipe('stdout'), stderr: pipe('stderr'),
  });
  const done = assert.rejects(stopHost(host, 100), /shutdown failed/u);
  t.mock.timers.tick(100);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(100);
  await done;
  assert.deepEqual(actions, ['SIGTERM', 'SIGKILL', 'unref', 'stdin', 'stdout', 'stderr']);
  assert.equal(host.listenerCount('exit'), 0);
});

const post = { script: 'hook-bash-post.mjs', step: 'skip', status: 'status' };
const root = { script: 'hook-session-end.mjs', step: 'skip', status: 'children' };
const child = { ...root, status: 'subagent' };
const rows = [post, root, child];

test('deletion requires cancellation before the two distinct bridge skips', () => {
  verifyDeletion(rows, true, true);
  for (const trace of [[root, child], [root, post, child], [post, child, root], [post, { ...root, status: 'read' }, child]]) {
    assert.throws(() => verifyDeletion(trace, true, true));
  }
  assert.throws(() => verifyDeletion(rows, true, false), /cancellation/u);
});

test('a cleanup attempt or a missing root record fails the proof', () => {
  assert.throws(() => verifyDeletion([...rows, { ...root, step: 'run', status: 0 }], true, true));
  assert.throws(() => verifyDeletion(rows, false, true), /records/u);
});
