import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs, { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

import { warningOutput, withAttemptWarning } from '../plugins/aidrian/lib/hook-attempt-warning.mjs';
import { callHook, deny, print } from '../plugins/aidrian/lib/hook-io.mjs';
import { attemptTiming, checkpointAttempt } from '../plugins/aidrian/lib/project-run-gate.mjs';
import { runGit, stubGitSpawn, withGitReadOptions } from '../plugins/aidrian/lib/git.mjs';
import { boundedReads } from '../plugins/aidrian/lib/review/in-force.mjs';
import { appendToRun, runFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { attemptFolder } from '../plugins/aidrian/lib/project-start.mjs';
import { dropPending, markPending } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { hookCall } from './hook-call.mjs';
import { runFixture, STARTED } from './project-start-fixture.mjs';
import { possibleCheckpoint, warningWindow } from '../plugins/aidrian/lib/project-run-policy.mjs';
import { ISSUE_HOURS_MIN, ISSUE_HOURS_MAX } from '../plugins/aidrian/lib/config-schema.mjs';
import { attemptWarningDelivery } from '../plugins/aidrian/lib/hosts/index.mjs';
import { transform, appendContext } from '../plugins/aidrian/opencode/output.mjs';

test('checkpoint preflight covers every current and legacy window without polling between windows', () => {
  const at = Date.parse('2026-01-01T00:00:00Z');
  for (const hours of [0.5, 1.5, ...Array.from({ length: ISSUE_HOURS_MAX - ISSUE_HOURS_MIN + 1 }, (_, n) => n + ISSUE_HOURS_MIN)]) {
    const start = { at: new Date(at).toISOString(), issueHours: hours };
    const limit = hours * 3_600_000, threshold = limit - warningWindow(limit);
    assert.equal(possibleCheckpoint(start, { rows: [] }, at + threshold, 0), true);
    assert.equal(possibleCheckpoint(start, { rows: [] }, at + threshold - 1, 1), true);
    assert.equal(possibleCheckpoint(start, { rows: [] }, at + threshold - 1, 0), false);
    assert.equal(possibleCheckpoint(start, { rows: [] }, at + limit, 0), false);
  }
  for (const hours of [undefined, null, NaN, -1, 6]) {
    const start = { at: new Date(at).toISOString(), issueHours: hours };
    assert.equal(possibleCheckpoint(start, { rows: [] }, at + 54 * 60_000, 0), true);
    assert.equal(possibleCheckpoint(start, { rows: [] }, at + 150 * 60_000, 4000), false);
    assert.equal(possibleCheckpoint(start, { rows: [] }, at + 60_000, 4000), false);
  }
});

test('negative checkpoint refresh bounds false-window reads without caching warning authority', t => {
  // process-proof: persistent suppression must bind to real marks, ledger, protected attempt and fresh forge policy.
  const fx = runFixture(t, { projectRun: { allow: true, unverifiedHosts: true, issueHours: 6 } });
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const folder = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  const input = { cwd: path.join(folder, 'work'), session_id: STARTED[0].session };
  const start = fx.rows().findLast(row => row.event === 'start');
  const at = Date.parse(start.at);
  let now = at + 55 * 60_000, reads = 0, outage = null, mono = 0, peer = null;
  let policy = fx.committed;
  t.mock.method(performance, 'now', () => 0);
  const forge = () => Object.fromEntries(['repository', 'contents'].map(name => [name, (...args) => {
    reads += 1;
    if (peer) { const call = peer; peer = null; call(); }
    if (outage) throw outage;
    if (name === 'contents' && args[1] === '.aidrian/config.json') {
      return { type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(policy)).toString('base64') };
    }
    return fx.forge[name](...args);
  }]));
  const prepare = () => checkpointAttempt(input, { env: fx.as(input.session_id), home: fx.home, forge, clock: () => now, monotonic: () => mono, cutoff: 4000 });
  for (let n = 0; n < 3; n += 1) assert.equal(prepare(), null);
  assert.equal(reads, 3, 'three sequential calls share only one negative refresh, not policy authority');
  const file = path.join(folder, 'checkpoint-warning.refresh.json');
  const held = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(held).sort(), ['key', 'nextProbeAt', 'observedAt', 'version']);
  assert.equal(held.observedAt, now);
  assert.equal(held.nextProbeAt, now + 30_000);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(existsSync(path.join(folder, 'checkpoint-warning.sent')), false);
  now += 29_999;
  assert.equal(prepare(), null);
  assert.equal(reads, 3);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), held, 'hits never slide the expiry');
  now += 1;
  assert.equal(prepare(), null);
  assert.equal(reads, 6, 'equality refreshes');
  const invalid = [
    '{', ' '.repeat(4097), JSON.stringify({ ...held, version: 2 }),
    JSON.stringify({ ...held, key: '0'.repeat(64), observedAt: now, nextProbeAt: now + 30_000 }),
    JSON.stringify({ ...held, observedAt: now + 1, nextProbeAt: now + 30_000 }),
    JSON.stringify({ ...held, observedAt: now, nextProbeAt: now + 30_001 }),
    JSON.stringify({ ...held, observedAt: now, nextProbeAt: now - 1 }),
    JSON.stringify({ ...held, observedAt: now, nextProbeAt: now + 30_000, policy: {} }),
  ];
  for (const text of invalid) {
    writeFileSync(file, text);
    const before = reads;
    assert.equal(prepare(), null);
    assert.equal(reads, before + 3, 'untrusted refresh metadata is only a miss');
  }
  const outside = path.join(fx.root, 'outside-refresh');
  writeFileSync(outside, readFileSync(file));
  for (const linked of [fs.symlinkSync, fs.linkSync]) {
    rmSync(file);
    linked(outside, file);
    const before = reads, saved = readFileSync(outside);
    assert.equal(prepare(), null);
    assert.equal(reads, before + 3);
    assert.deepEqual(readFileSync(outside), saved);
    assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
  }
  rmSync(file);
  mkdirSync(file);
  for (let n = 0; n < 2; n += 1) {
    const before = reads;
    assert.equal(prepare(), null);
    assert.equal(reads, before + 3, 'failed atomic replacement never grants suppression');
  }
  assert.ok(!fs.readdirSync(folder).some(name => name.endsWith('.tmp')));
  rmSync(file, { recursive: true });

  const ledger = path.join(runFolder(fx.state, 'launch'), 'ledger.jsonl');
  const savedLedger = readFileSync(ledger);
  assert.equal(prepare(), null);
  appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'limit', wait: 1, key: 'ENG-1', kind: 'usage',
    at: new Date(now + 1).toISOString(), until: new Date(now + 2).toISOString() }] }));
  for (let n = 0; n < 3; n += 1) {
    const before = reads;
    assert.equal(prepare(), null);
    assert.equal(reads, before + 3, 'new ledger and natural before/during/after pause phases invalidate');
    now += 1;
  }
  appendToRun(fx.state, 'launch', () => ({ rows: [{ event: 'lifted', wait: 1, at: new Date(now).toISOString() }] }));
  let before = reads;
  assert.equal(prepare(), null);
  assert.equal(reads, before + 3, 'lift invalidates');
  writeFileSync(ledger, savedLedger);
  assert.equal(prepare(), null);
  const rows = savedLedger.toString().trim().split('\n').map(line => JSON.parse(line));
  for (const row of rows) if (row.event === 'start') row.issueHours = 5;
  writeFileSync(ledger, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  before = reads;
  assert.equal(prepare(), null);
  assert.equal(reads, before + 3, 'changed start evidence invalidates');
  writeFileSync(ledger, savedLedger);
  rmSync(file);
  now = at + 55 * 60_000;
  assert.equal(prepare(), null);
  policy = { ...fx.committed, projectRun: { ...fx.committed.projectRun, issueHours: 1 } };
  before = reads;
  now += 10_000;
  assert.equal(prepare(), null, 'approved delay after an unseen remote policy change');
  assert.equal(reads, before);
  now += 20_000;
  const ready = prepare();
  assert.ok(ready);
  assert.equal(reads, before + 3, 'actual warning obtains fresh policy');
  before = reads;
  assert.equal(ready.current(), true);
  assert.equal(reads, before, 'finalizer stays local');
  now = at + 60 * 60_000;
  assert.equal(prepare(), null, 'no late advisory after expiry');
  rmSync(file);
  now = at + 54 * 60_000 - 1;
  assert.equal(prepare(), null);
  const threshold = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(threshold.nextProbeAt, now + 1, 'unchanged policy boundary expires earlier than thirty seconds');
  now += 1;
  assert.ok(prepare());
  rmSync(file);
  policy = fx.committed;
  now = at + 55 * 60_000;
  before = reads;
  peer = () => assert.equal(prepare(), null);
  assert.equal(prepare(), null);
  assert.equal(reads, before + 6, 'overlapping initial misses may both refresh without locks or sent claims');
  assert.equal(existsSync(path.join(folder, 'checkpoint-warning.sent')), false);
  rmSync(file);
  for (const failure of [new Error('prompt outage'), Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })]) {
    outage = failure;
    for (let n = 0; n < 2; n += 1) {
      before = reads;
      assert.equal(prepare(), null);
      assert.ok(reads > before);
      assert.equal(existsSync(file), false, 'no throttle on failure or outage fallback');
    }
  }
  outage = null;
  policy = { ...fx.committed, projectRun: { ...fx.committed.projectRun, allow: false } };
  prepare();
  assert.equal(existsSync(file), false, 'withdrawal is not a cacheable negative');
  policy = 'invalid';
  assert.equal(prepare(), null);
  assert.equal(existsSync(file), false);
  policy = fx.committed;
  mono = 4000;
  before = reads;
  assert.equal(prepare(), null);
  assert.equal(reads, before);
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(path.join(folder, 'checkpoint-warning.sent')), false);
});

test('warning delivery is affirmative and payload-selected with unknown hosts excluded', () => {
  const open = { opencode: {} };
  for (const [event, code, expected] of [['PreToolUse', 0, false], ['PreToolUse', 2, true],
    ['PostToolUse', 0, true], ['PostToolUse', 2, true], ['SessionStart', 0, true],
    ['Stop', 0, false], ['Stop', 2, true], ['PreCompact', 0, false], ['UserPromptSubmit', 0, false]]) {
    assert.equal(attemptWarningDelivery(open, event, code, { env: {} }), expected, `${event}/${code}`);
  }
  assert.equal(attemptWarningDelivery({}, 'SessionStart', 0, { env: {}, hosts: [] }), false);
  assert.equal(attemptWarningDelivery({}, 'SessionStart', 0, { env: {}, hosts: [
    { payloadMark: () => true, capabilities: { attemptWarningDelivery: () => { throw new Error('unavailable'); } } },
  ] }), false);
});

test('warning composition retains original decisions and refuses conflicting output and successful Stop', () => {
  const original = { decision: 'block', reason: 'original', extra: 7, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', additionalContext: 'prior' } };
  const composed = warningOutput('PreToolUse', JSON.stringify(original), 0, 'warning');
  const value = JSON.parse(composed.stdout);
  assert.equal(value.decision, 'block');
  assert.equal(value.reason, 'original');
  assert.equal(value.extra, 7);
  assert.equal(value.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(value.hookSpecificOutput.additionalContext, 'prior\n\nwarning');
  assert.equal(warningOutput('Stop', '', 0), null);
  assert.equal(warningOutput('PreToolUse', 'plain text', 0), null);
  assert.equal(warningOutput('SessionStart', '{broken', 0), null);
  assert.equal(warningOutput('PreToolUse', '{"hookSpecificOutput":{"hookEventName":"Other"}}', 0), null);
  assert.deepEqual(warningOutput('Stop', 'original stdout\n', 2, 'warning'), { stdout: 'original stdout\n', stderr: '\nwarning\n' });
});

test('wrapper preserves return, deny and exception output without an authenticated attempt', async () => {
  const success = await callHook(withAttemptWarning('PreToolUse', () => { print('original'); }), {});
  assert.deepEqual(success, { status: 0, stdout: 'original\n', stderr: '' });
  const denial = await callHook(withAttemptWarning('PreToolUse', () => { print('original'); deny('reason'); }), {});
  assert.deepEqual(denial, { status: 2, stdout: 'original\n', stderr: 'reason\n' });
  const error = await callHook(withAttemptWarning('PreToolUse', () => { print('original'); throw new Error('failure'); }), {});
  assert.deepEqual(error, success);
});

test('effective attempt timing uses the enforcement limit and start, not the driver age', () => {
  const start = { at: '2026-01-01T00:00:00.000Z', issueHours: 24 };
  const found = { rows: [] };
  const beginning = Date.parse(start.at);
  assert.equal(attemptTiming({ issueHours: 1 }, start, found, beginning + 54 * 60_000).remaining, 6 * 60_000);
  assert.equal(attemptTiming({ issueHours: 1 }, start, found, beginning + 60 * 60_000).remaining, 0);
  assert.equal(attemptTiming({ hoursOf: () => 2 }, start, found, beginning).limit, 2 * 60 * 60_000);
});

test('authenticated checkpoint and every fixed handler preserve verdicts, share policy time and claim only eligible warnings', async (t) => {
  // process-proof: the driver start establishes genuine marks, ledger, configured state and an issue clone for all hook routes.
  const fx = runFixture(t, { projectRun: { allow: true, unverifiedHosts: true, issueHours: 1 } });
  const started = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(started.exitCode, 0, started.err.join('\n'));
  const folder = attemptFolder(fx.state, 'launch', 'ENG-1', 1);
  const cwd = path.join(folder, 'work');
  const marker = path.join(folder, 'checkpoint-warning.sent');
  const session = STARTED[0].session;
  const env = fx.as(session);
  const input = { cwd, session_id: session, tool_name: 'Read', tool_input: { file_path: 'README.md' } };
  const start = fx.rows().findLast((row) => row.event === 'start');
  const ledger = path.join(runFolder(fx.state, 'launch'), 'ledger.jsonl');
  const saved = readFileSync(ledger);
  const at = Date.parse(start.at);
  let now = at + 54 * 60_000;
  let mono = 1000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(performance, 'now', () => mono);
  const exec = childProcess.execFileSync;
  const calls = [];
  let policy = fx.committed;
  let outage = null;
  t.mock.method(childProcess, 'execFileSync', (program, args, options) => {
    if (program !== 'gh') return exec(program, args, options);
    calls.push({ args, options });
    if (outage) throw outage;
    const route = args.find((arg) => arg.startsWith('repos/'));
    if (route?.includes('/contents/.aidrian/config.json')) return JSON.stringify({ type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(policy)).toString('base64') });
    if (route?.includes('/contents/')) throw Object.assign(new Error('HTTP 404'), { stderr: 'HTTP 404' });
    assert.equal(route, 'repos/acme/widgets');
    return JSON.stringify({ default_branch: 'main' });
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const prepare = (extra = {}) => checkpointAttempt(input, { env, home: fx.home, cutoff: 5000, monotonic: () => mono, clock: () => now, ...extra });
  for (const minutes of [1, 150]) {
    now = at + minutes * 60_000;
    for (let n = 0; n < 3; n += 1) {
      assert.equal(prepare(), null);
      const answer = await callHook(withAttemptWarning('PostToolUse', () => {}), input, { cwd, env });
      assert.deepEqual(answer, { status: 0, stdout: '', stderr: '' });
    }
    assert.equal(calls.length, 0, 'early and between-window hooks perform no remote reads');
    assert.equal(existsSync(marker), false);
  }
  now = at + 54 * 60_000;
  const ready = prepare();
  assert.ok(ready, 'real root authenticates at the exact ten-percent threshold');
  assert.equal(existsSync(marker), false, 'preparation never claims');
  const count = calls.length;
  stubGitSpawn(() => { assert.fail('finalizer started Git'); });
  try { assert.equal(ready.current(), true); } finally { stubGitSpawn(); }
  assert.equal(calls.length, count, 'finalizer never calls the forge');
  appendFileSync(ledger, `${JSON.stringify({ event: 'limit', wait: 1, key: 'ENG-1', kind: 'usage', at: new Date(at + 10 * 60_000).toISOString(), until: new Date(at + 20 * 60_000).toISOString() })}\n`);
  assert.equal(ready.current(), false, 'a newly recorded pause changes final local eligibility');
  now += 10 * 60_000;
  assert.ok(prepare(), 'paused time is excluded from active time');
  writeFileSync(ledger, saved);
  now -= 10 * 60_000;
  now -= 1;
  assert.equal(prepare(), null, 'before threshold');
  now = at + 60 * 60_000;
  assert.equal(prepare(), null, 'expiry');
  now = at + 54 * 60_000;
  assert.equal(checkpointAttempt({ ...input, agent_id: 'child' }, { env, home: fx.home, cutoff: 5000 }), null);
  assert.equal(checkpointAttempt({ ...input, session_id: STARTED[1].session }, { env, home: fx.home, cutoff: 5000 }), null);
  assert.equal(checkpointAttempt({ ...input, cwd: fx.dir }, { env, home: fx.home, cutoff: 5000 }), null);
  for (const [state, run, key] of [[path.join(fx.root, 'wrong-state'), 'launch', 'ENG-1'], [fx.state, 'wrong-run', 'ENG-1'], [fx.state, 'launch', 'ENG-4']]) {
    const wrong = path.join(attemptFolder(state, run, key, 1), 'work');
    mkdirSync(wrong, { recursive: true });
    assert.equal(checkpointAttempt({ ...input, cwd: wrong }, { env, home: fx.home, cutoff: 5000 }), null);
  }
  const pending = markPending(session, { cwd, root: fx.dir, known: [], env });
  assert.ok(pending);
  assert.equal(checkpointAttempt({ ...input, session_id: STARTED[1].session }, { env, home: fx.home, cutoff: 5000 }), null);
  assert.equal(dropPending(pending), true);
  policy = { ...fx.committed, projectRun: { ...fx.committed.projectRun, allow: false } };
  assert.ok(prepare(), 'explicit withdrawal shares enforcement settlement');
  outage = new Error('prompt outage');
  assert.ok(prepare(), 'prompt outage retains the start limit capped by local policy');
  outage = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
  assert.equal(prepare(), null, 'timeout is not an outage permission');
  outage = null;
  policy = 'not a policy object';
  assert.equal(prepare(), null, 'malformed policy is not a withdrawal or a fallback permission');
  policy = fx.committed;
  mono = 5000;
  const before = calls.length;
  assert.equal(prepare(), null);
  assert.equal(calls.length, before, 'exhaustion begins no advisory read');
  mono = 1000;
  const configFile = path.join(folder, 'git', 'config');
  const boundedCalls = [];
  assert.equal(prepare({ cutoff: 1900, forge: (options) => {
    boundedCalls.push(options);
    return Object.fromEntries(['repository', 'contents'].map((name) => [name, (...args) => {
      mono += 450;
      return fx.forge[name](...args);
    }]));
  } }), null, 'one cutoff spans every policy call, including an exhausted final answer');
  assert.deepEqual(boundedCalls.map((options) => [options.timeoutMs, options.killSignal]), [[900, 'SIGKILL'], [450, 'SIGKILL']]);
  mono = 1000;
  stubGitSpawn(() => ({ status: null, stdout: '', stderr: 'unread', error: new Error('read failed') }));
  try { assert.equal(prepare(), null, 'unread local policy is not fallback permission'); } finally { stubGitSpawn(); }
  const changedHours = saved.toString().split('\n').filter(Boolean).map((line) => {
    const row = JSON.parse(line);
    return JSON.stringify(row.event === 'start' ? { ...row, issueHours: 24 } : row);
  }).join('\n') + '\n';
  writeFileSync(ledger, changedHours);
  assert.ok(prepare(), 'current one-hour limit, not the recorded twenty-four hours, determines the threshold');
  writeFileSync(ledger, saved);
  const configText = readFileSync(configFile, 'utf8');
  writeFileSync(configFile, `${configText}\n# advisory parser deadline\n`);
  const spawn = childProcess.spawnSync;
  const children = [];
  t.mock.method(childProcess, 'spawnSync', (program, args, options) => {
    children.push({ args, timeout: options.timeout, signal: options.killSignal });
    mono += 400;
    // process-proof: the clone's actual config parser and Git read must receive the same decreasing deadline.
    return spawn(program, args, options);
  });
  syncBuiltinESMExports();
  withGitReadOptions(boundedReads(1900, () => mono), () => {
    // process-proof: an actual clone-config parse followed by Git must share, rather than restart, the advisory deadline.
    runGit(['--version'], cwd);
  });
  assert.deepEqual(children.map(({ timeout, signal }) => [timeout, signal]), [[900, 'SIGKILL'], [500, 'SIGKILL']]);
  writeFileSync(configFile, configText);
  childProcess.spawnSync.mock.restore();
  syncBuiltinESMExports();
  mono = 1000;

  const openInput = { ...input, opencode: {} };
  const beforeUnsafe = calls.length;
  const safePre = await callHook(withAttemptWarning('PreToolUse', () => {}), openInput, { cwd, env });
  assert.equal(existsSync(marker), false);
  assert.equal(calls.length, beforeUnsafe);
  const merge = (event, first, peer, apply) => transform(event === 'PreToolUse' ? 'execute.before' : 'execute.after', {
    select: () => ({ routes: [{ event, script: 'first' }, { event, script: 'peer' }] }),
    call: () => ({ base: cwd, agent: null }),
    run: route => {
      const answer = route.script === 'first' ? first : peer;
      return { exit: answer.status, stdout: answer.stdout, stderr: answer.stderr };
    },
    apply,
  });
  const peer = { status: 2, stdout: '', stderr: 'peer guard denied' };
  await assert.rejects(merge('PreToolUse', safePre, peer, () => assert.fail('denied context delivered'))({}), /peer guard denied/u);
  assert.equal(existsSync(marker), false);
  const rewrite = command => ({ status: 0, stderr: '', stdout: JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { command } },
  }) });
  const rewritten = await callHook(withAttemptWarning('PreToolUse', () => print(rewrite('first').stdout)), openInput, { cwd, env });
  await assert.rejects(merge('PreToolUse', rewritten, rewrite('second'), () => assert.fail('conflicting rewrite delivered'))({}));
  assert.equal(existsSync(marker), false);
  assert.equal(calls.length, beforeUnsafe);
  const deniedPre = await callHook(withAttemptWarning('PreToolUse', () => deny('original guard denied')), openInput, { cwd, env });
  await assert.rejects(merge('PreToolUse', deniedPre, peer, () => assert.fail('denied context applied'))({}),
    error => /peer guard denied/u.test(error.message) && /original guard denied/u.test(error.message) && /Attempt checkpoint/u.test(error.message));
  assert.equal(existsSync(marker), true);
  rmSync(marker);
  const post = await callHook(withAttemptWarning('PostToolUse', () => {}), openInput, { cwd, env });
  const completed = { result: { output: 'tool output' } };
  await merge('PostToolUse', post, { status: 0, stdout: '', stderr: '' },
    (event, verdict) => appendContext(event, [verdict.context]))(completed);
  assert.match(JSON.stringify(completed.result), /Attempt checkpoint/u);
  rmSync(marker);
  for (const text of ['original compaction text', JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreCompact', additionalContext: 'prior' } })]) {
    const before = calls.length;
    const compact = await callHook(withAttemptWarning('PreCompact', () => print(text)), { ...input, turn_id: 'turn' }, { cwd, env });
    assert.equal(compact.stdout, `${text}\n`);
    assert.equal(calls.length, before);
    assert.equal(existsSync(marker), false);
  }
  const afterCompact = await callHook(withAttemptWarning('PostToolUse', () => {}), { ...input, turn_id: 'turn' }, { cwd, env });
  assert.match(afterCompact.stdout, /Attempt checkpoint/u);
  rmSync(marker);
  const handlers = {
    PreToolUse: ['agent-gates', 'enter-worktree', 'bash', 'write', 'mcp-github', 'tracker-pre', 'ask', 'agent-pre'],
    PostToolUse: ['markdown-wrap', 'agent-post', 'plan-exit', 'tracker-post', 'bash-post'],
    UserPromptSubmit: ['prompt'], SessionStart: ['session-start'], PreCompact: ['compact'], Stop: ['stop'],
  };
  for (const [event, scripts] of Object.entries(handlers)) {
    for (const script of scripts) {
      rmSync(marker, { force: true });
      const payload = { ...input, ...(event === 'Stop' ? { stop_hook_active: false } : {}) };
      const hook = path.join(import.meta.dirname, `../plugins/aidrian/scripts/hook-${script}.mjs`);
      const enabled = await hookCall(hook, { input: JSON.stringify(payload), cwd, env });
      assert.ok(`${enabled.stdout}${enabled.stderr}`.includes('Attempt checkpoint:'), `${script}: ${JSON.stringify(enabled)}`);
      assert.ok(existsSync(marker), script);
      const disabled = await hookCall(hook, { input: JSON.stringify(payload), cwd, env });
      assert.equal(disabled.status, enabled.status, script);
      assert.ok(!`${disabled.stdout}${disabled.stderr}`.includes('Attempt checkpoint:'), script);
      if (enabled.status === 2) assert.ok(enabled.stderr.startsWith(disabled.stderr), script);
    }
  }
  rmSync(marker, { force: true });
  const successfulStop = await callHook(withAttemptWarning('Stop', () => {}), input, { cwd, env });
  assert.deepEqual(successfulStop, { status: 0, stdout: '', stderr: '' });
  assert.equal(existsSync(marker), false);
  for (const badStart of [Number.NaN, Infinity, -1, 2000, -4001]) {
    const before = calls.length;
    const wrapped = withAttemptWarning('PreToolUse', () => deny('original'));
    const answer = await callHook((payload) => wrapped(payload, { start: badStart }), input, { cwd, env });
    assert.deepEqual(answer, { status: 2, stdout: '', stderr: 'original\n' });
    assert.equal(calls.length, before);
    assert.equal(existsSync(marker), false);
  }
  for (const text of ['{broken', '{"hookSpecificOutput":{"hookEventName":"Other"}}', 'x'.repeat(256 * 1024)]) {
    const before = calls.length;
    const answer = await callHook(withAttemptWarning('PreToolUse', () => { print(text); deny('original'); }), input, { cwd, env });
    assert.deepEqual(answer, { status: 2, stdout: `${text}\n`, stderr: 'original\n' });
    assert.equal(calls.length, before);
    assert.equal(existsSync(marker), false);
  }
  const failed = await callHook(withAttemptWarning('PreToolUse', () => { print('original'); throw new Error('broken'); }), input, { cwd, env });
  assert.deepEqual(failed, { status: 0, stdout: 'original\n', stderr: '' });
  assert.equal(existsSync(marker), false);
  mkdirSync(marker);
  const contested = await callHook(withAttemptWarning('PreToolUse', () => deny('original')), input, { cwd, env });
  assert.deepEqual(contested, { status: 2, stdout: '', stderr: 'original\n' });
  rmSync(marker, { recursive: true });
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (file === marker) throw Object.assign(new Error('claim refused'), { code: 'EACCES' });
    return open(file, ...args);
  });
  syncBuiltinESMExports();
  const unclaimed = await callHook(withAttemptWarning('PreToolUse', () => deny('original')), input, { cwd, env });
  assert.deepEqual(unclaimed, { status: 2, stdout: '', stderr: 'original\n' });
  assert.equal(existsSync(marker), false);
  fs.openSync.mock.restore();
  syncBuiltinESMExports();

  // Two preparations may both qualify, but only the exclusive claim can deliver.
  let claims = 0;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (file === marker && args[0] === 'wx') {
      claims += 1;
      fs.closeSync(open(marker, 'wx', 0o600));
    }
    return open(file, ...args);
  });
  syncBuiltinESMExports();
  const lostClaim = await callHook(withAttemptWarning('PreToolUse', () => deny('original')), input, { cwd, env });
  assert.equal(claims, 1);
  assert.deepEqual(lostClaim, { status: 2, stdout: '', stderr: 'original\n' });
  fs.openSync.mock.restore();
  syncBuiltinESMExports();
  rmSync(marker);

  const ioUrl = pathToFileURL(path.join(import.meta.dirname, '../plugins/aidrian/lib/hook-io.mjs')).href;
  const warningUrl = pathToFileURL(path.join(import.meta.dirname, '../plugins/aidrian/lib/hook-attempt-warning.mjs')).href;
  const source = `
    import fs from 'node:fs'; import cp from 'node:child_process'; import {syncBuiltinESMExports} from 'node:module';
    const write = fs.writeSync; let denied = false;
    fs.writeSync = (fd, text, ...rest) => { if (fd === 2 && text === 'original reason\\n') denied = true; return write(fd, text, ...rest); };
    const exec = cp.execFileSync;
    cp.execFileSync = (program, args, options) => {
      if (program !== 'gh') return exec(program, args, options);
      if (!denied) process.exit(90);
      if (options.killSignal !== 'SIGKILL' || options.timeout > 3000) process.exit(91);
      throw new Error('prompt outage');
    };
    syncBuiltinESMExports(); Date.now = () => ${now}; performance.now = () => 1000;
    const {runHook, deny, print} = await import(${JSON.stringify(ioUrl)});
    const {withAttemptWarning} = await import(${JSON.stringify(warningUrl)});
    await runHook(withAttemptWarning('PreToolUse', () => { print(''); deny('original reason'); process.exit(92); }));
  `;
  // process-proof: an authenticated production denial writes its reason before policy reads, then exits two without resuming its body.
  const actual = childProcess.spawnSync(process.execPath, ['--input-type=module', '-e', source], { cwd, env, encoding: 'utf8', input: JSON.stringify(input) });
  assert.equal(actual.status, 2, actual.stderr);
  assert.equal(actual.stdout, '\n');
  assert.ok(actual.stderr.startsWith('original reason\n'));
  assert.match(actual.stderr, /Attempt checkpoint:/u);
  assert.ok(existsSync(marker));
  rmSync(marker);
  assert.ok(calls.every(({ options }) => options.timeout > 0 && options.timeout <= 4000 && options.killSignal === 'SIGKILL'));
  const prepared = prepare();
  appendToRun(fx.state, 'launch', () => ({ rows: [{ ...start, attempt: 2, at: new Date(now).toISOString() }] }));
  assert.equal(prepared.current(), false, 'a newer start cannot inherit prepared policy');
  writeFileSync(ledger, saved);
});

test('authenticated long attempts warn only at the fifteen-minute cap', (t) => {
  // process-proof: the cap must use a real authenticated attempt with a committed long-limit policy, not a timing stub.
  const fx = runFixture(t, { projectRun: { allow: true, unverifiedHosts: true, issueHours: 24 } });
  assert.equal(fx.cmd(['start', 'launch', 'ENG-1']).exitCode, 0);
  const start = fx.rows().findLast((row) => row.event === 'start');
  const input = { cwd: start.cwd, session_id: start.child };
  const at = Date.parse(start.at);
  let now = at + 24 * 60 * 60_000 - 15 * 60_000 - 1;
  t.mock.method(performance, 'now', () => 1000);
  const options = { env: fx.as(start.child), home: fx.home, forge: () => fx.forge, cutoff: 5000, clock: () => now };
  assert.equal(checkpointAttempt(input, { ...options, home: fx.home }), null);
  now += 1;
  const ready = checkpointAttempt(input, { ...options, home: fx.home });
  assert.ok(ready);
  now = at + 24 * 60 * 60_000;
  assert.equal(ready.current(), false);
});
