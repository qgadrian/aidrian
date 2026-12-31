import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { appendToRun, haltOf, runFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { attemptFolder } from '../plugins/aidrian/lib/project-start.mjs';
import { recoveryState, recoveryConsumption } from '../plugins/aidrian/lib/project-recovery-choice.mjs';
import { resumeWords } from '../plugins/aidrian/lib/project-run-guard.mjs';
import { stubGitSpawn, withGitFacts } from '../plugins/aidrian/lib/git.mjs';
import { chooseRecovery, runFixture, STARTED, OTHER } from './project-start-fixture.mjs';

function ended(fx, attempt = 1) {
  fx.claude.states[STARTED[attempt - 1].session] = 'done';
  const at = new Date().toISOString();
  appendToRun(fx.state, 'launch', () => ({ rows: [
    { event: 'ended', key: 'ENG-1', attempt, reason: 'timeout', at },
    { event: 'issue', key: 'ENG-1', state: 'open', at },
  ] }));
  assert.equal(fx.cmd(['wait', 'launch', '--max-wait', '0']).exitCode, 0);
}
function retained(t) {
  // process-proof: genuine start/wait/retained state proves the protected one-use workflow, not invented ledger authority.
  const made = withGitFacts(() => runFixture(t, { files: { 'source.js': 'base\n' } }));
  const fx = { ...made, cmd: (...args) => withGitFacts(() => made.cmd(...args)) };
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const old = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  fs.writeFileSync(path.join(old, 'work', 'source.js'), 'unfinished\n');
  ended(fx);
  return { fx, old };
}
const answerArgs = (request, action = 'recover') => ['resume', 'launch', '--recovery-request', request.requestId, '--recovery-action', action];
const branch = 'feat/eng-1-export';

test('shared grammar keeps recovery paired, bounded and separate from custody', () => {
  const valid = answerArgs({ requestId: '01234567-1234-4123-8123-0123456789ab' }).slice(1);
  assert.ok(resumeWords(valid));
  assert.equal(resumeWords([...valid, '--recovery-exclusions-stdin']).exclusions, true);
  for (const args of [
    [...valid, '--custody'], [...valid, '--recovery-action', 'recover'], valid.slice(0, -2),
    ['launch', '--recovery-exclusions-stdin'], [...valid.slice(0, -1), 'start-over', '--recovery-exclusions-stdin'],
    [...valid.slice(0, -1), 'yes'], ['launch', '--recovery-request', 'bad', '--recovery-action', 'recover'],
  ]) assert.equal(resumeWords(args), null, JSON.stringify(args));
});

test('one real recovery lifecycle holds auth, interruptions, remote changes, 45-file policy and consuming starts', t => {
  // Share the genuine retained fixture across transitions; rebuilding it for every state spends hundreds of Git children.
  const { fx, old } = retained(t);
  const waiting = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.notEqual(waiting.exitCode, 0);
  let request = recoveryState(fx.run()).request;
  assert.ok(request);
  assert.equal(request.needsExclusionPolicy, false);
  assert.equal(fx.claude.starts().length, 1);
  assert.equal(fs.existsSync(attemptFolder(fx.state, 'launch', 'ENG-1', 2)), false);
  assert.notEqual(fx.cmd(['start', 'launch', 'ENG-4']).exitCode, 0);
  assert.notEqual(fx.cmd(['resume', 'launch'], { session: null }).exitCode, 0);
  assert.notEqual(fx.cmd(answerArgs(request)).exitCode, 0);
  assert.notEqual(fx.cmd(answerArgs(request), { session: STARTED[0].session }).exitCode, 0);
  assert.equal(fx.cmd(answerArgs(request), { session: OTHER }).exitCode, 0);
  assert.equal(haltOf(fx.run()), null);
  const answered = fx.run();
  for (const field of ['repository', 'run', 'key', 'branch', 'sourceAttempt', 'targetAttempt', 'start', 'end', 'kept']) {
    const altered = structuredClone(answered);
    const row = altered.rows.find(row => row.event === 'recovery-request');
    if (['start', 'end', 'kept'].includes(field)) row.binding[field].index += 1;
    else if (typeof row.binding[field] === 'number') row.binding[field] += 1;
    else row.binding[field] = 'different';
    assert.ok(recoveryConsumption(altered, 'ENG-1', branch, 2, request.requestId), field);
  }
  const consumed = structuredClone(answered);
  consumed.rows.push({ event: 'start', recoveryRequestId: request.requestId, outcome: 'void' });
  assert.ok(recoveryConsumption(consumed, 'ENG-1', branch, 2, request.requestId));
  for (const policy of [null, {}, { version: 1, bytes: -1, sha256: '0'.repeat(64) }]) {
    const malformed = structuredClone(answered);
    malformed.rows.find(row => row.event === 'recovery-choice').policy = policy;
    assert.match(recoveryState(malformed).problem, /invalid recovery policy/u);
  }
  const beforeRetry = fx.rows().length;
  assert.equal(fx.cmd(answerArgs(request), { session: OTHER, recoveryInputFd: -1 }).exitCode, 0, 'same answer reads no input and writes no duplicate');
  assert.equal(fx.rows().length, beforeRetry);
  fs.renameSync(fx.bare, `${fx.bare}.offline`);
  try {
    assert.notEqual(fx.cmd(answerArgs(request), { session: OTHER }).exitCode, 0, 'remote failure is not an absent observation, even on a retry');
    assert.equal(fx.rows().length, beforeRetry, 'outage neither invalidates nor answers');
  } finally { fs.renameSync(`${fx.bare}.offline`, fx.bare); }
  // process-proof: the repeated answer must observe real remote publication and permanently invalidate earlier consent.
  fx.git('-C', fx.bare, 'fetch', '-q', path.join(old, 'git'), `${branch}:refs/heads/${branch}`);
  assert.notEqual(fx.cmd(answerArgs(request), { session: OTHER }).exitCode, 0);
  assert.ok(fx.rows().some(row => row.event === 'recovery-invalidate' && row.requestId === request.requestId));
  // process-proof: deletion after observed publication must not revive the accepted request.
  fx.git('-C', fx.bare, 'update-ref', '-d', `refs/heads/${branch}`);
  assert.notEqual(fx.cmd(answerArgs(request), { session: OTHER }).exitCode, 0);
  request = chooseRecovery(fx);
  // New untracked work invalidates an all-tracked answer before consuming a start.
  for (let n = 0; n < 45; n += 1) fs.writeFileSync(path.join(old, 'work', `new-${n}.js`), 'new\n');
  const prior = request.requestId;
  assert.notEqual(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  request = recoveryState(fx.run()).request;
  assert.notEqual(request.requestId, prior);
  assert.equal(request.needsExclusionPolicy, true);
  assert.equal(fx.claude.starts().length, 1);
  assert.notEqual(fx.cmd(answerArgs(request), { session: null }).exitCode, 0, 'missing is not empty');
  // A published then deleted branch is not inferred from the source's earlier absent observation.
  // process-proof: a pending request must detect the new branch rather than authorize a stale absence.
  fx.git('-C', fx.bare, 'fetch', '-q', path.join(old, 'git'), `${branch}:refs/heads/${branch}`);
  stubGitSpawn((program, args, options) => {
    if (args.includes('fetch') && args.includes(`+refs/heads/${branch}:refs/remotes/origin/${branch}`)) {
      return { status: 1, stdout: '', stderr: 'injected issue fetch failure' };
    }
    // process-proof: the observation must come from the real forge ref before the later fetch fails.
    return spawnSync(program, args, options);
  });
  try { assert.notEqual(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0); }
  finally { stubGitSpawn(); }
  assert.ok(fx.rows().some(row => row.event === 'recovery-invalidate' && row.requestId === request.requestId), 'even a later failed fetch persists the changed observation');
  assert.notEqual(fx.cmd(answerArgs(request, 'start-over'), { session: null }).exitCode, 0);
  assert.ok(fx.rows().some(row => row.event === 'recovery-invalidate' && row.requestId === request.requestId));
  // process-proof: the invalidated pending request stays invalid when the remote returns to absence.
  fx.git('-C', fx.bare, 'update-ref', '-d', `refs/heads/${branch}`);
  assert.notEqual(fx.cmd(answerArgs(request), { session: null }).exitCode, 0);
  assert.notEqual(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  assert.notEqual(recoveryState(fx.run()).request.requestId, request.requestId);
  // Reappearance is persisted at preparation too. Present needs policy, not a reset.
  // process-proof: preparation observes branch presence independently of the answer command.
  fx.git('-C', fx.bare, 'fetch', '-q', path.join(old, 'git'), `${branch}:refs/heads/${branch}`);
  assert.notEqual(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  request = recoveryState(fx.run()).request;
  assert.equal(request.observedBranch.kind, 'present');
  const ledger = path.join(runFolder(fx.state, 'launch'), 'ledger.jsonl'), saved = fs.readFileSync(ledger);
  fs.appendFileSync(ledger, '{"event":"recovery-choice"');
  assert.match(recoveryState(fx.run()).problem, /malformed/u);
  assert.notEqual(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  fs.writeFileSync(ledger, saved);
  const args = [...answerArgs(request), '--recovery-exclusions-stdin'];
  const input = path.join(fx.root, 'patterns');
  fs.writeFileSync(input, '');
  const fd = fs.openSync(input, 'r');
  t.after(() => fs.closeSync(fd));
  // The append writes through its own open of the ledger, so the fault is injected on that descriptor.
  const append = fs.appendFileSync, open = fs.openSync;
  let ledgerFd;
  t.mock.method(fs, 'openSync', (file, ...rest) => {
    const opened = open(file, ...rest);
    if (file === ledger) ledgerFd = opened;
    return opened;
  });
  t.mock.method(fs, 'appendFileSync', (file, ...rest) => {
    if (file === ledger || (ledgerFd !== undefined && file === ledgerFd)) throw Object.assign(new Error('injected append'), { code: 'EIO' });
    return append(file, ...rest);
  });
  syncBuiltinESMExports();
  try { assert.throws(() => fx.cmd(args, { session: null, recoveryInputFd: fd }), /injected/u); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.equal(recoveryState(fx.run()).choice, null);
  assert.equal(fx.cmd(args, { session: null, recoveryInputFd: fd }).exitCode, 0, 'only an unreferenced orphan may be replaced');
  assert.equal(recoveryState(fx.run()).choice.policy.bytes, 0);
  assert.notEqual(fx.cmd(args, { session: null, recoveryInputFd: -1 }).exitCode, 0, 'answered policy cannot be replaced');
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const fresh = attemptFolder(fx.state, 'launch', 'ENG-1', 2);
  const manifest = JSON.parse(fs.readFileSync(path.join(fresh, 'cache', 'unfinished-files', 'manifest.json')));
  assert.equal(manifest.files.length, 46);
  assert.equal(fs.readFileSync(path.join(old, 'work', 'new-44.js'), 'utf8'), 'new\n');
  assert.equal(fs.existsSync(path.join(fresh, 'work', 'new-44.js')), false);
  assert.equal(fs.readFileSync(path.join(fresh, 'work', 'source.js'), 'utf8'), 'base\n');
  assert.equal(fs.existsSync(path.join(fresh, 'cache', '.recovery-classifier')), false);
  assert.equal(fx.rows().filter(row => row.event === 'start' && row.pending && row.recoveryRequestId === request.requestId).length, 1);
  assert.notEqual(fx.cmd(answerArgs(request), { session: null }).exitCode, 0);
  assert.equal(recoveryState(fx.run()).request, null);
  // This source's start actually observed presence: later confirmed deletion suppresses it, with no older fallback.
  fs.writeFileSync(path.join(fresh, 'work', 'source.js'), 'discarded dirty\n');
  ended(fx, 2);
  // process-proof: a start with recorded publication suppresses recovery after actual remote deletion.
  fx.git('-C', fx.bare, 'update-ref', '-d', `refs/heads/${branch}`);
  const count = fx.rows().filter(row => row.event === 'recovery-request').length;
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  assert.equal(fx.rows().filter(row => row.event === 'recovery-request').length, count);
  assert.equal(fs.existsSync(path.join(attemptFolder(fx.state, 'launch', 'ENG-1', 3), 'cache', 'unfinished-files')), false);
  assert.equal(fs.readFileSync(path.join(fresh, 'work', 'source.js'), 'utf8'), 'discarded dirty\n');
});

