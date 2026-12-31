import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { appendToRun } from '../plugins/aidrian/lib/project-run.mjs';
import { attemptFolder } from '../plugins/aidrian/lib/project-start.mjs';
import { withGitFacts } from '../plugins/aidrian/lib/git.mjs';
import { recoveryState } from '../plugins/aidrian/lib/project-recovery-choice.mjs';
import { runFixture, STARTED } from './project-start-fixture.mjs';

function retained(t) {
  // process-proof: real start and retention establish the exact authority used by split-index and final-write regressions.
  const made = withGitFacts(() => runFixture(t, { files: { 'source.js': 'base\n' } }));
  const fx = { ...made, cmd: (...args) => withGitFacts(() => made.cmd(...args)) };
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const old = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  fs.writeFileSync(path.join(old, 'work', 'source.js'), 'unfinished\n');
  fx.claude.states[STARTED[0].session] = 'done';
  const at = new Date().toISOString();
  appendToRun(fx.state, 'launch', () => ({ rows: [
    { event: 'ended', key: 'ENG-1', attempt: 1, reason: 'timeout', at },
    { event: 'issue', key: 'ENG-1', state: 'open', at },
  ] }));
  assert.equal(fx.cmd(['wait', 'launch', '--max-wait', '0']).exitCode, 0);
  return { fx, old, target: attemptFolder(fx.state, 'launch', 'ENG-1', 2) };
}

test('real split-index empty replacements permit only attended start-over and preserve shared indexes', t => {
  const { fx, old, target } = retained(t);
  // process-proof: Git itself must generate legal split replacement names and shared-index files in the disposable source.
  fx.git('--git-dir', path.join(old, 'git'), '--work-tree', path.join(old, 'work'), 'update-index', '--split-index');
  const index = fs.readFileSync(path.join(old, 'git', 'index'));
  assert.ok(index.readUInt32BE(8) > 0);
  assert.equal(index[12 + 62], 0, 'genuine empty replacement entry, not an ordinary unsafe pathname');
  const shared = fs.readdirSync(path.join(old, 'git')).filter(name => name.startsWith('sharedindex.'));
  assert.ok(shared.length > 0);
  const source = new Map(['index', ...shared].map(name => [name, fs.readFileSync(path.join(old, 'git', name))]));
  const refused = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.notEqual(refused.exitCode, 0);
  const request = recoveryState(fx.run()).request;
  assert.equal(request?.version, 2, refused.err.join('\n'));
  assert.equal(request.offer, 'unavailable');
  assert.equal(fs.existsSync(target), false);
  assert.equal(fx.claude.starts().length, 1);
  assert.notEqual(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  assert.equal(fx.rows().filter(row => row.event === 'recovery-request').length, 1);
  const args = ['resume', 'launch', '--recovery-request', request.requestId, '--recovery-action'];
  assert.notEqual(fx.cmd([...args, 'recover'], { session: null }).exitCode, 0);
  assert.notEqual(fx.cmd([...args, 'recover', '--recovery-exclusions-stdin'], { session: null, recoveryInputFd: -1 }).exitCode, 0);
  assert.equal(fx.cmd([...args, 'start-over'], { session: null }).exitCode, 0);
  const started = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(started.exitCode, 0, started.err.join('\n'));
  assert.equal(fx.claude.starts().length, 2);
  assert.equal(fs.existsSync(path.join(target, 'cache', 'unfinished-files')), false);
  assert.notEqual(fx.cmd([...args, 'start-over'], { session: null }).exitCode, 0);
  assert.ok(recoveryState(fx.run()).consumed.has(request.requestId));
  for (const [name, bytes] of source) assert.deepEqual(fs.readFileSync(path.join(old, 'git', name)), bytes);
  assert.equal(fs.readFileSync(path.join(old, 'work', 'source.js'), 'utf8'), 'unfinished\n');
});

test('tail probing and final serialization cannot append unavailable attendance after deadline', t => {
  const { fx, old, target } = retained(t);
  const indexPath = path.join(old, 'git', 'index');
  const bytes = fs.readFileSync(indexPath);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(indexPath, bytes);
  for (const [phase, end] of [['stat', 20_000], ['read', 20_001], ['serialize', 20_000], ['stat', 19_999]]) {
    let now = 0, cleaned = false, tailSeen = false, reached = false, tailFd;
    const remove = fs.rmSync, stat = fs.fstatSync, open = fs.openSync, read = fs.readSync, stringify = JSON.stringify;
    t.mock.method(performance, 'now', () => now);
    t.mock.method(fs, 'rmSync', (file, ...args) => {
      const removing = file === target && fs.existsSync(path.join(target, 'git', 'index'));
      const result = remove(file, ...args);
      if (removing) cleaned = true;
      return result;
    });
    // The append opens the ledger once and stats and reads its tail through that descriptor.
    t.mock.method(fs, 'openSync', (file, flags, ...args) => {
      const fd = open(file, flags, ...args);
      if (cleaned && String(file).endsWith('/ledger.jsonl') && typeof flags === 'number' && (flags & fs.constants.O_APPEND)) tailFd = fd;
      return fd;
    });
    t.mock.method(fs, 'fstatSync', (fd, ...args) => {
      const result = stat(fd, ...args);
      if (tailFd !== undefined && fd === tailFd) {
        tailSeen = true;
        if (phase === 'stat') { now = end; reached = true; }
      }
      return result;
    });
    t.mock.method(fs, 'readSync', (...args) => {
      const result = read(...args);
      if (phase === 'read' && args[0] === tailFd) { now = end; reached = true; }
      return result;
    });
    t.mock.method(JSON, 'stringify', (value, ...args) => {
      const result = stringify(value, ...args);
      if (phase === 'serialize' && tailSeen && value?.event === 'recovery-request') { now = end; reached = true; }
      return result;
    });
    syncBuiltinESMExports();
    let result;
    try { result = fx.cmd(['start', 'launch', 'ENG-1']); }
    finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    assert.equal(reached, true, phase);
    assert.notEqual(result.exitCode, 0, phase);
    const requests = fx.rows().filter(row => row.event === 'recovery-request');
    assert.equal(requests.length, end < 20_000 ? 1 : 0, `${phase} at ${end}`);
    assert.equal(fx.claude.starts().length, 1);
    assert.equal(fs.existsSync(target), false);
    assert.deepEqual(fs.readFileSync(indexPath), bytes);
    assert.equal(fs.readFileSync(path.join(old, 'work', 'source.js'), 'utf8'), 'unfinished\n');
  }
});
