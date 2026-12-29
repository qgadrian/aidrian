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

test('unavailable-index attendance requires verification, cleanup and a live original budget through append', t => {
  // process-proof: real driver authority and retained source are reused across independent refused preparations.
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
  const index = path.join(old, 'git', 'index');
  const bytes = fs.readFileSync(index);
  bytes[bytes.length - 1] ^= 1; // Supported framing, malformed checksum rather than unsupported version.
  fs.writeFileSync(index, bytes);
  const target = attemptFolder(fx.state, 'launch', 'ENG-1', 2);
  for (const phase of ['source-verify', 'scratch-cleanup', 'target-cleanup', 'after-cleanup', 'locked-build', 'before-append']) {
    let now = 0, reached = false, cleaned = false, inspected = false, ledgerStats = 0;
    t.mock.method(performance, 'now', () => now);
    const remove = fs.rmSync, stat = fs.lstatSync;
    t.mock.method(fs, 'rmSync', (file, ...args) => {
      if ((phase === 'scratch-cleanup' && String(file).endsWith('/.recovery-classifier'))
        || (phase === 'target-cleanup' && inspected && file === target && fs.existsSync(path.join(target, 'git', 'index')))) {
        reached = true;
        throw new Error('injected cleanup failure');
      }
      const hadTarget = inspected && file === target && fs.existsSync(path.join(target, 'git', 'index'));
      const result = remove(file, ...args);
      if (hadTarget) {
        cleaned = true;
        if (phase === 'after-cleanup') { reached = true; now = 20_000; }
      }
      return result;
    });
    t.mock.method(fs, 'lstatSync', (file, ...args) => {
      const result = stat(file, ...args);
      if (file === index) inspected = true;
      if (cleaned && String(file).endsWith('/ledger.jsonl')) ledgerStats += 1;
      if ((phase === 'source-verify' && file === index)
        || (phase === 'locked-build' && ledgerStats === 1)
        || (phase === 'before-append' && ledgerStats === 2)) {
        reached = true;
        now = 20_000;
      }
      return result;
    });
    syncBuiltinESMExports();
    let result;
    try { result = fx.cmd(['start', 'launch', 'ENG-1']); }
    finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    assert.equal(reached, true, phase);
    assert.notEqual(result.exitCode, 0, phase);
    assert.equal(fx.rows().some(row => row.event === 'recovery-request'), false, phase);
    assert.equal(fx.claude.starts().length, 1, phase);
    assert.deepEqual(fs.readFileSync(index), bytes, phase);
    assert.equal(fs.existsSync(path.join(target, 'cache', 'unfinished-files')), false, phase);
  }
  const failed = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.notEqual(failed.exitCode, 0);
  const request = recoveryState(fx.run()).request;
  assert.equal(request.version, 2);
  assert.equal(fs.existsSync(target), false);
  const args = ['resume', 'launch', '--recovery-request', request.requestId, '--recovery-action'];
  assert.notEqual(fx.cmd([...args, 'recover'], { session: null }).exitCode, 0);
  assert.equal(fx.cmd([...args, 'start-over'], { session: null }).exitCode, 0);
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  assert.equal(fx.claude.starts().length, 2);
  assert.deepEqual(fs.readFileSync(index), bytes);
});
