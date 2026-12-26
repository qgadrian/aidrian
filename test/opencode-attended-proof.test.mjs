import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { driver, prepareCopy, ShutdownUnconfirmed, verifiedText, verifyDelivery, verifyTransition, withHome } from '../scripts/opencode-attended-proof.mjs';

test('shared handoff check and verify preserve the entire printed brief and refuse a changed copy', async () => {
  await withHome(tmpdir(), async dir => {
    const fixture = prepareCopy(dir);
    const text = verifiedText(fixture, 'Reply done.');
    assert.equal(text, fixture.brief + 'Reply done.');
    writeFileSync(fixture.copy, fixture.brief + 'changed');
    assert.equal(verifiedText(fixture, 'Reply done.'), null);
    rmSync(fixture.copy);
    assert.throws(() => verifiedText(fixture, 'Reply done.'), /Verification failed/u);
  });
});

test('checked delivery requires exact agreement with both history and the provider', () => {
  const expected = 'Verified fixture\n\nReply done.';
  const rows = [...trace(), { source: [], destination: [['user', expected], 'assistant', 'idle'] }, trace()[9], '/fixture'];
  verifyDelivery(rows, [[expected]], '/fixture', expected);
  const changed = expected.replace('\n\n', '\n');
  assert.throws(() => verifyDelivery(rows, [[changed]], '/fixture', expected), assert.AssertionError);
  rows[10].destination[0][1] = changed;
  assert.throws(() => verifyDelivery(rows, [[expected]], '/fixture', expected), assert.AssertionError);
});

test('changed copy requires explicit refusal, empty histories and no provider traffic', () => {
  const rows = [...trace(), 'changed copy refused', { source: [], destination: [] }, trace()[9], '/fixture'];
  verifyDelivery(rows, [], '/fixture', null);
  assert.throws(() => verifyDelivery(rows, [[]], '/fixture', null), assert.AssertionError);
  for (const root of ['source', 'destination']) {
    const copy = structuredClone(rows);
    copy[11][root].push(['user', 'unexpected']);
    assert.throws(() => verifyDelivery(copy, [], '/fixture', null), assert.AssertionError);
  }
  rows[10] = 'unrelated error';
  assert.throws(() => verifyDelivery(rows, [], '/fixture', null), assert.AssertionError);
});

test('preserve the probe error and retain the home only when shutdown is uncertain', async t => {
  const base = mkdtempSync(join(tmpdir(), 'probe-cleanup-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const failure = new Error('original');
  for (const stage of ['setup', 'launching', 'stopped']) {
    let home;
    await assert.rejects(withHome(base, async dir => {
      home = dir;
      if (stage !== 'setup') writeFileSync(join(dir, 'launching'), '');
      if (stage === 'stopped') writeFileSync(join(dir, 'stopped'), '');
      throw failure;
    }), error => stage === 'launching' ? error.cause === failure && error.message.includes(home) : error === failure);
    assert.equal(existsSync(home), stage === 'launching');
  }
});

function trace() {
  const source = () => ({ route: { type: 'session', sessionID: 'ses_a' }, ids: ['ses_a'] });
  return ['2.6.6',
    { id: 'ses_a', parent: null, title: 'SourceRoot' }, source(),
    'dismissed', source(), 'stay', source(), 'fresh',
    { id: 'ses_b', parent: null, title: 'DestinationRoot' },
    { route: { type: 'session', sessionID: 'ses_b' }, ids: ['ses_a', 'ses_b'] },
  ];
}

test('scripted dismissal followed by selection of a distinct root', () => {
  verifyTransition(trace());
});

test('only the selected local root receives the fixed first prompt once', () => {
  const text = 'Resume the synthetic fixture. Reply done without using tools.';
  const history = { source: [], destination: [['user', text], 'assistant', 'idle'] };
  const rows = [...trace(), history, trace()[9], '/fixture'];
  verifyDelivery(rows, [[text]], '/fixture');
  for (const requests of [[], [[]], [['different']], [[text, text]], [[text], [text]]]) {
    assert.throws(() => verifyDelivery(rows, requests, '/fixture'), assert.AssertionError);
  }
  for (const change of [
    copy => { copy[12] = '/elsewhere'; },
    copy => { copy[11].route.sessionID = 'ses_a'; },
    copy => copy[10].source.push(['user', text]),
    copy => copy[10].destination.unshift(['user', text]),
    copy => { copy[10].destination[0][1] = 'different'; },
    copy => copy[10].destination.pop(),
  ]) {
    const copy = structuredClone(rows);
    change(copy);
    assert.throws(() => verifyDelivery(copy, [[text]], '/fixture'), assert.AssertionError);
  }
});

for (const [failure, change] of Object.entries({
  'reused root': rows => { rows[8].id = rows[9].route.sessionID = 'ses_a'; },
  'child destination': rows => { rows[8].parent = 'ses_a'; },
  'stale route': rows => { rows[9].route.sessionID = 'ses_a'; },
  'dismissal changed route': rows => { rows[4].route = { type: 'home' }; },
  'stay changed route': rows => { rows[6].route.sessionID = 'ses_c'; },
  'dismissal created a session': rows => rows[4].ids.push('ses_c'),
  'stay created a session': rows => rows[6].ids.push('ses_c'),
  'fresh created extra sessions': rows => rows[9].ids.push('ses_c'),
  'fresh replaced source': rows => rows[9].ids.shift(),
  'no selection': rows => { rows[7] = 'dismissed'; },
  'missing destination route': rows => rows.pop(),
})) {
  test(`rejects ${failure}`, () => {
    const rows = trace();
    change(rows);
    assert.throws(() => verifyTransition(rows), assert.AssertionError);
  });
}

test('a stuck PTY leader exhausts the reap deadline and retains the home', async t => {
  const probe = spawnSync('python3', ['-I', '-c', 'import os, pty, re, signal, sys, termios, time'], { timeout: 5000 });
  if (probe.status !== 0) return t.skip(`${SKIP_REQUIRES}python3 with the PTY driver modules`);
  const base = mkdtempSync(join(tmpdir(), 'pty-reap-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  // No real process group: advance a fake clock while the leader stays unreapable.
  const stub = `
import os, pty, time
pty.fork = lambda: (123, os.open(os.devnull, os.O_RDONLY))
os.killpg = lambda pid, sig: None
elapsed_ms = 0
def sleep(seconds):
    global elapsed_ms
    assert seconds == 0.02 and elapsed_ms < 5000
    elapsed_ms += round(seconds * 1000)
def stuck(pid, flags):
    assert pid == 123 and flags == os.WNOHANG
    print(elapsed_ms)
    return (0, 0)
os.waitpid = stuck
time.monotonic = lambda: elapsed_ms / 1000
time.sleep = sleep
`;
  let home, result;
  await assert.rejects(withHome(base, async dir => {
    home = dir;
    // process-proof: run the serialized Python driver through its timeout and inspect the markers left on exit.
    result = spawnSync('python3', ['-I', '-c', stub + driver('[]'), '1'], {
      cwd: dir, timeout: 5000, encoding: 'utf8',
    });
    if (result.error) throw result.error;
  }), ShutdownUnconfirmed);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TimeoutError: PTY leader not reaped/u);
  assert.deepEqual(result.stdout.trim().split('\n').map(Number), Array.from({ length: 251 }, (_, i) => i * 20));
  assert.ok(existsSync(home));
  assert.ok(existsSync(join(home, 'launching')));
  assert.ok(!existsSync(join(home, 'stopped')));
});

test('timeout stops the private PTY group including a descendant', { skip: process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` }, t => {
  const probe = spawnSync('python3', ['-I', '-c', 'from termios import tcsetwinsize'], { timeout: 5000 });
  if (probe.status !== 0) return t.skip(`${SKIP_REQUIRES}python3 with termios.tcsetwinsize`);
  const dir = mkdtempSync(join(tmpdir(), 'pty-timeout-'));
  // The descendant says it is up, with 20 s for it on a loaded machine. Only then does the one-second wait start.
  const stub = `
import os, signal, time
signal.signal(signal.SIGHUP, signal.SIG_IGN)
if not os.fork():
    open("descendant", "x").close()
    print("DescendantReady", flush=True)
time.sleep(60)
`;
  const waits = driver('[(b"DescendantReady", lambda: globals().update(seconds=1)), (b"SourceRoot", b"")]');
  // process-proof: only a real terminal session shows that a timeout also stops the descendant that ignores the hangup.
  const result = spawnSync('python3', ['-c', waits, '20', 'python3', '-c', stub], {
    cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, encoding: 'utf8' });
  assert.ok(existsSync(join(dir, 'stopped')), result.stderr);
  try {
    assert.ok(existsSync(join(dir, 'descendant')));
    assert.match(result.stderr, /TimeoutError: b'SourceRoot'/u);
    assert.equal(result.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
