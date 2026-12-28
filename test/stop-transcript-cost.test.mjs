import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { callHook } from '../plugins/aidrian/lib/hook-io.mjs';
import { handle } from '../plugins/aidrian/scripts/hook-stop.mjs';
import { stopMarkerPath } from '../plugins/aidrian/lib/session-length.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HOOK = path.join(ROOT, 'plugins/aidrian/scripts/hook-stop.mjs');
const row = value => `${JSON.stringify(value)}\n`;
const human = text => row({ type: 'user', message: { content: text } });
const request = (id, tokens, content = []) => row({
  type: 'assistant', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: tokens }, content },
});

function stopFixture(t, { mode = 'off', reviewLoop = 'auto', outside = true } = {}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'stop-read-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = path.join(base, 'project');
  const state = outside ? path.join(base, 'state') : path.join(cwd, 'state');
  const transcript = path.join(base, 'session.jsonl');
  mkdirSync(path.join(cwd, '.aidrian'), { recursive: true });
  mkdirSync(state);
  writeFileSync(path.join(cwd, '.aidrian/config.json'), JSON.stringify({
    version: 1, names: { human: 'Adrian' }, state: { dir: state }, github: { reviewLoop },
    session: { handoff: { mode, maxTokens: 1000 } },
  }));
  const input = { cwd, session_id: path.basename(base), stop_hook_active: false, transcript_path: transcript, last_assistant_message: 'Done.' };
  const run = (extra = {}) => callHook(handle, { ...input, ...extra }, { cwd, env: { ...process.env, CLAUDECODE: '1' } });
  t.after(() => rmSync(stopMarkerPath(input.session_id), { force: true }));
  return { state, transcript, input, run };
}

test('Stop keeps payload checks after post-open reply, candidate and action read failures and closes the descriptor', async t => {
  const fixture = stopFixture(t);
  const message = 'For Adrian:\n- Fix the parser.';
  writeFileSync(fixture.transcript, human('report') + request('last', 100, [{ type: 'text', text: message }]));
  const original = { open: fs.openSync, read: fs.readSync, close: fs.closeSync };
  let descriptor;
  let reads = 0;
  let failAt = 1;
  let closed = false;
  let truncate = false;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    const fd = original.open(file, ...args);
    if (file === fixture.transcript) descriptor = fd;
    return fd;
  });
  t.mock.method(fs, 'readSync', (fd, ...args) => {
    if (fd === descriptor && ++reads === failAt) {
      if (truncate) return 0;
      throw Object.assign(new Error('transcript read failed'), { code: 'EIO' });
    }
    return original.read(fd, ...args);
  });
  t.mock.method(fs, 'closeSync', fd => {
    if (fd === descriptor) {
      closed = true;
      descriptor = undefined;
    }
    return original.close(fd);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  for (const shortened of [false, true]) {
    truncate = shortened;
    for (const [reviewLoop, at] of [['auto', 1], ['auto', 2], ['ask', 1]]) {
      const file = path.join(fixture.input.cwd, '.aidrian/config.json');
      const config = JSON.parse(readFileSync(file, 'utf8'));
      config.github.reviewLoop = reviewLoop;
      writeFileSync(file, JSON.stringify(config));
      reads = 0; closed = false; failAt = at;
      const result = await fixture.run({ last_assistant_message: message });
      assert.equal(reads >= at, true, 'the injected read ran');
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /without saying how critical/u);
      assert.equal(closed, true, 'HookExit must still close the descriptor');
    }
    reads = 0; closed = false; failAt = 1;
    const missingReply = await fixture.run({ last_assistant_message: undefined });
    assert.equal(missingReply.status, 0, 'a failed reply read supplies no partial reply');
    assert.equal(closed, true);
  }
});

test('Stop discards draft evidence from an incomplete final-turn fold', async t => {
  const fixture = stopFixture(t);
  writeFileSync(fixture.transcript, human('open the draft') + request('draft', 100, [{
    type: 'tool_use', id: 'draft', name: 'Bash', input: { command: 'gh pr create --draft --title fix --body done' },
  }]) + row({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'draft', content: 'https://github.com/acme/notes/pull/42' }] } }) +
    row({ type: 'progress', text: 'x'.repeat(140_000) }));
  const control = await fixture.run();
  assert.equal(control.status, 2, control.stderr);
  assert.match(control.stderr, /review/iu, 'the complete draft evidence really requires review');
  const original = { open: fs.openSync, read: fs.readSync, close: fs.closeSync };
  let descriptor;
  let zeros = 0;
  let failed = false;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    const fd = original.open(file, ...args);
    if (file === fixture.transcript) descriptor = fd;
    return fd;
  });
  t.mock.method(fs, 'closeSync', fd => {
    if (fd === descriptor) descriptor = undefined;
    return original.close(fd);
  });
  t.mock.method(fs, 'readSync', (fd, ...args) => {
    if (fd === descriptor) {
      if (args[3] === 0) zeros += 1;
      else if (zeros >= 2) {
        failed = true;
        throw Object.assign(new Error('transcript read failed'), { code: 'EIO' });
      }
    }
    return original.read(fd, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const result = await fixture.run();
  assert.equal(failed, true, 'the forward fold failed after reading the draft');
  assert.equal(result.status, 0, 'partial draft evidence cannot require a review');
  assert.equal(result.stderr, '');
});

test('Stop discards partial usage on a later read failure and uses supplied usage lines', async t => {
  const fixture = stopFixture(t, { mode: 'ask' });
  writeFileSync(fixture.transcript, human('start') + request('partial', 100_000) +
    row({ type: 'progress', text: 'x'.repeat(140_000) }) + human('report'));
  const original = { open: fs.openSync, read: fs.readSync, close: fs.closeSync };
  let descriptor;
  let forwardStarted = false;
  let failed = false;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    const fd = original.open(file, ...args);
    if (file === fixture.transcript) descriptor = fd;
    return fd;
  });
  t.mock.method(fs, 'readSync', (fd, ...args) => {
    if (fd === descriptor) {
      const position = args[3];
      if (position === 0) forwardStarted = true;
      else if (forwardStarted) {
        failed = true;
        throw Object.assign(new Error('transcript read failed'), { code: 'EIO' });
      }
    }
    return original.read(fd, ...args);
  });
  t.mock.method(fs, 'closeSync', fd => {
    if (fd === descriptor) descriptor = undefined;
    return original.close(fd);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const quiet = await fixture.run({ usage_lines: request('fallback', 100) });
  assert.equal(failed, true);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(fs.existsSync(stopMarkerPath(fixture.input.session_id)), false, 'partial high usage must not fire');
  forwardStarted = false; failed = false;
  const reminder = await fixture.run({ usage_lines: request('fallback', 2000) });
  assert.equal(failed, true);
  assert.equal(reminder.status, 2, reminder.stderr);
  assert.equal(fs.existsSync(stopMarkerPath(fixture.input.session_id)), true, 'fallback usage fired the real reminder');
  assert.equal(fs.existsSync(path.join(fixture.state, 'resume-tokens.json')), false);
});

// The parse counts say which fold walked the session, which no byte count can: re-reading nothing and parsing a line
// twice costs the same bytes. With reminders off only the resume fold runs and it stops at the first settled work
// result, so no historical request is parsed at all; in `ask` mode the usage fold (lib/transcript.mjs aggregateUsage)
// walks to the end, and `historical` is then its own per-line count, which no other case holds. The `first` request is
// parsed once per fold that reached it. A second parse per line inside either fold doubles its row here while the
// transcript's bytes, and the 300 MB case's processor time, both stay where they were.
const HISTORY = 2000;
test('handoff off stops at the resume result and skips history with no resume consumer; ask folds every request once, keeping final-turn checks', async t => {
  for (const { mode, outside, status, historical: wanted, first: wantedFirst } of [
    { mode: 'off', outside: true, status: 0, historical: 0, first: 1 },
    { mode: 'off', outside: false, status: 0, historical: 0, first: 0 },
    { mode: 'ask', outside: true, status: 2, historical: HISTORY, first: 2 },
  ]) {
    const fixture = stopFixture(t, { mode, outside });
    const at = new Date(Date.now() - 1000).toISOString();
    writeFileSync(fixture.transcript, human('Handoff continuation: resume') +
      request('first', 10_000) + request('work', 20_000, [{ type: 'tool_use', id: 'edit', name: 'Edit', input: {} }]) +
      row({ type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 'edit', content: 'done' }] } }) +
      Array.from({ length: HISTORY }, (_, i) => request(`history-${i}`, 1000)).join('') + human('report'));
    const parse = JSON.parse;
    let historical = 0;
    let first = 0;
    const mock = t.mock.method(JSON, 'parse', (text, ...args) => {
      if (typeof text === 'string' && text.includes('"id":"history-')) historical += 1;
      if (typeof text === 'string' && text.includes('"id":"first"')) first += 1;
      return parse(text, ...args);
    });
    const result = await fixture.run();
    mock.mock.restore();
    assert.equal(result.status, status, result.stderr);
    assert.equal(historical, wanted, mode === 'off'
      ? 'disabled reminders never aggregate historical requests'
      : 'the usage fold parses each historical request exactly once');
    assert.equal(first, wantedFirst, 'only a resume consumer needs the forward pass, and each fold that reaches it parses it once');
    if (outside) assert.deepEqual(JSON.parse(readFileSync(path.join(fixture.state, 'resume-tokens.json'), 'utf8')).samples,
      [{ session: fixture.input.session_id, tokens: 10_000, at: Date.parse(at) }]);
    const check = await fixture.run({ last_assistant_message: 'For Adrian:\n- Fix the parser.' });
    assert.equal(check.status, 2, check.stderr);
  }
});

test('a settled 300 MiB Stop includes uncached reminder and resume work in one forward pass, within CPU and peak RSS bounds', t => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'stop-cost-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = path.join(base, 'project');
  const state = path.join(base, 'state');
  const transcript = path.join(base, 'session.jsonl');
  const metrics = path.join(base, 'metrics.json');
  mkdirSync(path.join(cwd, '.aidrian'), { recursive: true });
  mkdirSync(state);
  writeFileSync(path.join(cwd, '.aidrian/config.json'), JSON.stringify({
    version: 1, state: { dir: state }, github: { reviewLoop: 'auto' }, session: { handoff: { mode: 'ask', costRatio: 100 } },
  }));
  const at = new Date(Date.now() - 1000).toISOString();
  writeFileSync(transcript, human('Handoff continuation: resume the work') + request('first', 10_000) +
    request('work', 20_000, [{ type: 'tool_use', id: 'edit', name: 'Edit', input: {} }]) +
    row({ type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 'edit', content: 'done' }] } }));
  // Fixture construction belongs to the parent, outside both the isolated hook's memory and measured interval.
  const noise = row({ type: 'progress', text: '界'.repeat(2700) });
  const batch = noise.repeat(128);
  for (let size = statSync(transcript).size; size < 300 * 1024 * 1024; size += Buffer.byteLength(batch)) appendFileSync(transcript, batch);
  appendFileSync(transcript, human('report') + request('last', 20_000, [{ type: 'text', text: 'Done.' }]));
  const size = statSync(transcript).size;
  assert.ok(size >= 300 * 1024 * 1024);
  const bootstrap = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const baseline = process.resourceUsage().maxRSS;
    const started = process.hrtime.bigint();
    let reminder = false;
    let displayCacheReads = 0;
    let transcriptBytes = 0;
    // Every open descriptor on the transcript, not the newest: a second simultaneous open would otherwise replace the
    // first and leave its reads uncounted, so two concurrent passes could report as one. Numbers are reused, so a
    // descriptor leaves the set at its close and a later file is never charged to it.
    const descriptors = new Set();
    const open = fs.openSync;
    const read = fs.readSync;
    const close = fs.closeSync;
    fs.openSync = function(file, ...args) {
      if (String(file).endsWith('aidrian-session-length-cost-stop')) reminder = true;
      if (String(file).endsWith('/usage.json')) displayCacheReads += 1;
      const fd = open.call(this, file, ...args);
      if (String(file) === ${JSON.stringify(transcript)}) descriptors.add(fd);
      return fd;
    };
    fs.closeSync = function(fd, ...args) {
      descriptors.delete(fd);
      return close.call(this, fd, ...args);
    };
    fs.readSync = function(fd, ...args) {
      const got = read.call(this, fd, ...args);
      if (descriptors.has(fd)) transcriptBytes += got;
      return got;
    };
    syncBuiltinESMExports();
    process.env.CLAUDECODE = '1';
    process.argv[1] = ${JSON.stringify(HOOK)};
    process.on('exit', () => fs.writeFileSync(${JSON.stringify(metrics)}, JSON.stringify({
      ...process.cpuUsage(), rssGrowth: (process.resourceUsage().maxRSS - baseline) * 1024,
      wallMs: Number(process.hrtime.bigint() - started) / 1e6, reminder, displayCacheReads, transcriptBytes
    })));
    await import(${JSON.stringify(pathToFileURL(HOOK).href)});
  `;
  // process-proof: only an isolated real hook process gives peak RSS and CPU without counting fixture construction.
  const result = spawnSync(process.execPath, ['--import', path.join(ROOT, 'scripts/test-state.mjs'), '--input-type=module', '-e', bootstrap], {
    cwd, env: { ...process.env, TMPDIR: base }, encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'cost-stop', cwd, transcript_path: transcript,
      stop_hook_active: false, last_assistant_message: 'Done.' }),
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  const measured = JSON.parse(readFileSync(metrics, 'utf8'));
  t.diagnostic(JSON.stringify({ ...measured, size, overhead: measured.transcriptBytes - size }));
  assert.equal(measured.reminder, true, 'the actual reminder read its marker');
  assert.equal(measured.displayCacheReads, 0, 'display usage cache is not Stop authority');
  assert.deepEqual(JSON.parse(readFileSync(path.join(state, 'resume-tokens.json'), 'utf8')).samples,
    [{ session: 'cost-stop', tokens: 10_000, at: Date.parse(at) }], 'the actual resume path persisted its sample');
  // Exactly one forward pass, which is the regression the processor-time bound below stands in for, measured where no
  // runner's load can move it: the usage and resume fold reads every byte once, and the final-turn checks add only the
  // backward scan's single 64 KB chunk and the turn it then folds forward from the prompt that scan found, 65,728 bytes
  // over this 300 MiB fixture. The 1 MiB allowance is 16 times that overhead, so a second traversal of as little as 1%
  // of the transcript fails here; a change to the 64 KB chunk of lib/transcript-lines.mjs re-derives this line. The lower
  // bound is the complete fold: an arbitrary tail limit, or an early break, reads less than the whole file.
  assert.ok(measured.transcriptBytes >= size && measured.transcriptBytes <= size + 1024 * 1024,
    `one forward pass reads ${size} bytes and at most 1 MB of final-turn overhead, not ${measured.transcriptBytes}`);
  // Ten seconds, derived in docs/test-processes.md#where-a-case-bounds-processor-time from the samples this diagnostic
  // prints on every `Tests (Node N, S/6)` job rather than from one machine: identical code spans 1.60 to 5.32 s across
  // the shards, so the 5 s constant this replaces failed three of six Node 22 samples, and 10 s is 1.9 times the
  // slowest. That suite has no seconds budget and this is no new rule; the margin is wide by analogy with the
  // child-process one because a 300 MiB parse carries the runner's spare memory bandwidth. So this bounds gross
  // per-byte cost only, and a per-line cost is the one of the two it can move at all: a doubled parse per line stays
  // inside this case's own run-to-run spread, and is pinned by the parse counts above instead.
  assert.ok(measured.user + measured.system <= 10_000_000, 'Stop CPU exceeds ten seconds');
  assert.ok(measured.rssGrowth < 300 * 1024 * 1024, 'isolated peak RSS growth reaches 300 MB');
});
