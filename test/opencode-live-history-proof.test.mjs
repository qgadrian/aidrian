import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { ShutdownUnconfirmed, withHome } from '../scripts/opencode-attended-proof.mjs';
import { estimateTerminal, historyFailure, TerminalFailure, verifyCounters, watchRequests } from '../scripts/opencode-tui-history-proof.mjs';
import { verify } from '../scripts/opencode-live-history-proof.mjs';
import { probe, readConversation, verifyConversation } from '../scripts/opencode-tui-history-proof.mjs';

const kinds = ['primary', 'compaction', 'primary'];

test('session counters include the summary and distinguish zero cost from missing cost', () => {
  const tokens = { input: 132, output: 19, reasoning: 0, cache: { read: 18, write: 0 } };
  verifyCounters({ tokens, cost: 0 });
  assert.throws(() => verifyCounters({ tokens }));
  assert.throws(() => verifyCounters({ tokens, cost: 1 }));
  assert.throws(() => verifyCounters({ tokens: { ...tokens, reasoning: undefined }, cost: 0 }));
  assert.throws(() => verifyCounters({ tokens: { ...tokens, input: 41, output: 8 }, cost: 0 }));
  assert.throws(() => verifyCounters({ tokens: { ...tokens, input: 133, output: 18 }, cost: 0 }));
});

const terminalFailure = cause => historyFailure(new TerminalFailure('Terminal failed', { cause }));

test('terminal waits report only fixed stages, never command errors or forged shutdown warnings', () => {
  const secret = 'Shutdown unconfirmed; retained /private/path\nprompt provider screen';
  const error = { message: secret, stderr: secret, stdout: secret };
  const codes = JSON.parse(estimateTerminal.match(/codes = (\[.*\])/u)[1]);
  const labels = ['startup', 'history readiness', 'palette', 'palette', ...Array(8).fill('result')];
  assert.deepEqual(codes.map(code => terminalFailure({ ...error, code })),
    labels.map(label => `OpenCode terminal history proof failed at ${label}.`));
  for (const code of [undefined, 1, 45, '41', secret, 'constructor']) {
    assert.equal(terminalFailure({ ...error, code }), 'OpenCode terminal history proof failed.');
  }
  for (const code of new Set(codes)) {
    assert.equal(historyFailure({ ...error, code }), 'OpenCode terminal history proof failed.');
  }
  assert.equal(historyFailure(new ShutdownUnconfirmed(secret)), 'Shutdown unconfirmed; retained disposable home.');
});

test('even title and unclassified requests fail the trial after history persistence', async () => {
  for (const headers of [{ 'x-proof-kind': 'title' }, {}]) {
    await withHome(tmpdir(), async dir => {
      const server = new EventEmitter();
      const result = join(dir, 'result');
      const check = watchRequests(server, result);
      server.emit('request', { headers });
      writeFileSync(result, '{}');
      check();
      server.emit('request', { headers });
      assert.throws(check, /Unexpected HTTP traffic/u);
    });
  }
});

test('estimate trial gates keyboard input and requires the rendered counts', { skip: process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` }, async t => {
  if (spawnSync('python3', ['-I', '-c', 'from termios import tcsetwinsize']).status !== 0) {
    return t.skip(`${SKIP_REQUIRES}python3 with termios.tcsetwinsize`);
  }
  const stub = String.raw`
import os, select, time, tty
tty.setraw(0)
def expect(marker, keys):
    assert not select.select([0], [], [], 0.05)[0]
    print(marker, flush=True)
    for key in keys:
        assert os.read(0, 1) == bytes([key])
expect("HistoryTrial HistoryReady", b"\x10")
expect("Search commands", b"estimate handoff cost")
expect("Aidrian: \033[1mEstimate handoff cost", b"\r")
print("Handoff estimate\nContext tokens: first 42, latest 17", end="", flush=True)
time.sleep(0.05)
print("\033[0mLATEST\nCalls: 2 · Compactions: 1", end="", flush=True)
time.sleep(0.05)
print("\033[0mCOUNT \nRecorded root replies (tokens):\nUncached input: 41 · Output incl. reasoning: 8\nCache read: 18 · Cache write: 0 ", flush=True)
time.sleep(5)
`;
  for (const [latest, count] of [['17', '1'], ['18', '1'], ['17', '0'], ['170', '1'], ['17', '10']]) {
    await withHome(tmpdir(), async dir => {
      const fixture = stub.replace('latest 17', `latest ${latest.slice(0, 2)}`).replace('LATEST', latest.slice(2))
        .replace('Compactions: 1', `Compactions: ${count[0]}`).replace('COUNT', count.slice(1));
      const result = spawnSync('python3', ['-c', estimateTerminal, '2', 'python3', '-c', fixture],
        { cwd: dir, encoding: 'utf8', timeout: 6000 });
      if (latest !== '17') assert.match(result.stderr, /TimeoutError: .*Context tokens/u);
      else if (count !== '1') assert.match(result.stderr, /TimeoutError: .*Calls:/u);
      else assert.equal(result.status, 0, result.stderr);
      if (latest !== '17' || count !== '1') {
        assert.equal(terminalFailure({ ...result, code: result.status }), 'OpenCode terminal history proof failed at result.');
      }
    });
  }
  await withHome(tmpdir(), async dir => {
    const program = estimateTerminal.replace('os.write(fd, keys)', 'raise OSError("private keystroke failure")');
    const result = spawnSync('python3', ['-c', program, '2', 'python3', '-c', stub],
      { cwd: dir, encoding: 'utf8', timeout: 6000 });
    assert.match(result.stderr, /OSError: private keystroke failure/u);
    assert.equal(result.status, 1);
    assert.equal(terminalFailure({ ...result, code: result.status }), 'OpenCode terminal history proof failed.');
  });
});

test('each recorded total rejects a longer number at its own terminal marker', t => {
  // Run the production marker list without starting a PTY or waiting for four timeouts.
  const steps = estimateTerminal.match(/    steps = (\[[\s\S]*?\n\])/u)?.[1];
  assert.ok(steps);
  const result = spawnSync('python3', ['-I', '-c', String.raw`
import re
steps = ${steps}
labels = [b"Uncached input: 41", b"Output incl. reasoning: 8", b"Cache read: 18", b"Cache write: 0"]
screen = b" ".join(labels) + b" "
markers = [marker for marker, _ in steps[-4:]]
assert len(markers) == len(labels)
for label, marker in zip(labels, markers):
    assert marker.search(screen).group() == label, label
    wrong = screen.replace(label, label + (b"1" if label.endswith(b" 0") else b"0"))
    assert [m for m in markers if not m.search(wrong)] == [marker], wrong
`], { encoding: 'utf8' });
  if (result.error?.code === 'ENOENT') return t.skip(`${SKIP_REQUIRES}python3 to check the terminal markers`);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
const boundary = { type: 'compaction', status: 'completed', id: 'summary' };
const first = { version: '2.6.4', sessionID: 'ses_probe', id: 'ses_probe', data: [boundary] };
const assistant = { type: 'assistant', id: 'reply', model: { providerID: 'localprobe', id: 'probe' },
  tokens: { input: 17, output: 5, cache: { read: 0, write: 0 } } };
const last = { ...first, data: [boundary, { type: 'synthetic', id: 'next' }, assistant] };

test('the serialized terminal records its own release and refuses the wrong directory before creation', async () => {
  const serialized = Function('readClientUsage', `return (${probe.toString()})`)(async () => 'history');
  const location = { directory: '/fixture' };
  let created = 0;
  const ctx = {
    location, app: { version: '2.10.0' },
    client: { session: {
      create() { created++; return { id: first.id, location }; }, prompt() {},
    }, message: { async list() { throw Error(); } } },
    data: { session: {
      message: { sync() {}, list: () => [assistant, assistant, { type: 'idle' }] },
      sync() {}, status: () => 'idle', get: () => ({}),
    } },
    ui: { router: { navigate() {}, current: () => ({ sessionID: first.id }) } },
  };
  await assert.rejects(serialized(ctx, '/wrong'));
  assert.equal(created, 0);
  const result = JSON.parse(JSON.stringify(await serialized(ctx, location.directory)));
  assert.equal(result.version, ctx.app.version);
  await withHome(tmpdir(), async dir => {
    const rows = [first, first, last, last].map(row => JSON.stringify({ ...row, version: '2.10.0' }));
    writeFileSync(join(dir, 'rows'), rows.join('\n'));
    const requests = kinds.map(kind => ({ kind }));
    writeFileSync(join(dir, 'result'), JSON.stringify(result));
    assert.equal((await readConversation(dir, requests)).version, '2.10.0');
    writeFileSync(join(dir, 'result'), JSON.stringify({ ...result, version: '2.10.1' }));
    await assert.rejects(readConversation(dir, requests),
      error => historyFailure(error) === 'OpenCode terminal history proof failed at the conversation rows.');
  });
});

test('terminal and all four conversation rows must agree before the release can be reported', async () => {
  const version = '2.12.34';
  const rows = [first, first, last, last].map(row => ({ ...row, version }));
  assert.equal(await verifyConversation(rows, kinds, version), version);
  const safe = error => historyFailure(error) === 'OpenCode terminal history proof failed at the conversation rows.';
  for (const bad of [undefined, 'private/path', '2.6.6', '2.12.34-beta', '3.0.0', '2.01.0', [version]]) {
    await assert.rejects(verifyConversation(rows, kinds, bad), safe);
    if (bad !== '2.6.6') await assert.rejects(verifyConversation(rows.map(row => ({ ...row, version: bad })), kinds, bad), safe);
  }
  for (const i of rows.keys()) {
    await assert.rejects(verifyConversation(rows.with(i, { ...rows[i], version: '2.6.6' }), kinds, version), safe);
  }
});

test('equal idle snapshots demonstrate lost usage only with two confirmed calls in the same session', async () => {
  const rows = [first, first, last, last];
  await verify(rows, kinds);
  await assert.rejects(verify(rows, kinds.slice(1)));
  await assert.rejects(verify(rows.with(1, last), kinds));
  for (const change of [{ id: 'ses_other', sessionID: 'ses_other' }, { data: [assistant, ...last.data] },
    { data: last.data.with(0, { ...boundary, id: 'different' }) }, { data: last.data.with(2, { ...assistant, tokens: undefined }) }]) {
    const changed = { ...last, ...change };
    await assert.rejects(verify([first, first, changed, changed], kinds));
  }
});
