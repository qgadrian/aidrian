// `aidrian limits`: what it decides before it spends a turn, the turn it runs, and what it makes of the reading after.
// A host whose Claude Code sessions run with hooks off, or without the user settings that enable the mod, publishes no
// reading of its own; this command takes one from outside such a session, and costs tokens doing it, so the cases below
// pin both halves: a reading fresh enough is left alone, and a run after which no newer usable reading is found is
// reported as that, rather than as a refresh.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { decide, findClaude, outcome, parseAge, refreshArgs, safePath } from '../plugins/aidrian/lib/limits-refresh.mjs';
import { publish } from '../plugins/aidrian/lib/subscription-cache.mjs';
import { cliCall } from './cli-call.mjs';

// The call runs in this process, so the variables it reads are set around it and put back after. A test file's tests run
// one at a time, so nothing else reads them meanwhile.
// What a fixture's run reads: its own home and config folder, and no credential of the machine's, so a key exported
// around the test cannot block a stubbed run or make a settings case pass without reading the settings.
const only = (home, vars = {}) => ({ HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ...vars });

const withEnv = async (vars, body) => {
  const before = Object.fromEntries(Object.keys(vars).map(name => [name, process.env[name]]));
  Object.assign(process.env, vars);
  try {
    return await body();
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
};

test('parseAge takes seconds and a unit, and names the flag it refuses', () => {
  assert.equal(parseAge('30'), 30000);
  assert.equal(parseAge('45s'), 45000);
  assert.equal(parseAge('10m'), 600000);
  assert.equal(parseAge('2h'), 7200000);
  assert.equal(parseAge('1d'), 86400000);
  assert.throws(() => parseAge('soon'), /invalid --max-age: soon/u);
  assert.throws(() => parseAge('5w'), /invalid --max-age: 5w/u);
  assert.throws(() => parseAge('-1m', '--min-age'), /invalid --min-age/u);
});

// Without the user settings the mod is not enabled for the turn, so it would publish nothing: the flag is the command.
test('the turn asks for the user settings, prints nothing of the reply, and names a model', () => {
  const args = refreshArgs();
  assert.deepEqual(args.slice(0, 6), ['-p', '--max-turns', '1', '--setting-sources', 'user', '--model']);
  assert.equal(args.length, 8, 'the cap is what keeps a reading to one reply: print mode runs as many turns as asked');
  assert.equal(refreshArgs({ model: 'sonnet' })[6], 'sonnet');
  assert.equal(refreshArgs({ prompt: 'hello' })[7], 'hello');
});

// A turn costs tokens, so one that would say what the disk already says is not run. This is what lets a schedule run
// every few minutes and spend only when the reading has actually aged out.
test('decide spends a turn only on a reading that is missing or past the age asked for', () => {
  const maxAgeMs = 600000;
  assert.deepEqual(decide({ reading: null, now: 1000, maxAgeMs }), { action: 'refresh', ageMs: null });
  assert.deepEqual(decide({ reading: undefined, now: 1000, maxAgeMs }), { action: 'refresh', ageMs: null });
  assert.deepEqual(decide({ reading: { at: 1000 }, now: 1000, maxAgeMs }), { action: 'skip', ageMs: 0 });
  assert.deepEqual(decide({ reading: { at: 0 }, now: maxAgeMs - 1, maxAgeMs }), { action: 'skip', ageMs: maxAgeMs - 1 });
  assert.deepEqual(decide({ reading: { at: 0 }, now: maxAgeMs, maxAgeMs }), { action: 'refresh', ageMs: maxAgeMs });
});

// What the shared file shows, and no more: a reading no newer than the one before means no newer usable reading was
// found, whether nothing was published, something replaced it with an older measurement, or it expired meanwhile.
test('outcome calls a reading no newer than the one before unwritten, not refreshed', () => {
  assert.equal(outcome({ before: { at: 1 }, after: { at: 2 } }), 'refreshed');
  assert.equal(outcome({ before: null, after: { at: 2 } }), 'refreshed');
  assert.equal(outcome({ before: { at: 1 }, after: { at: 1 } }), 'unwritten');
  assert.equal(outcome({ before: { at: 1 }, after: null }), 'unwritten');
  assert.equal(outcome({ before: null, after: null }), 'unwritten');
  assert.equal(outcome({ before: { at: 2 }, after: { at: 1 } }), 'unwritten', 'an older reading replacing a newer one is nothing gained');
});

test('limits show reads the exchange, dates it, and says when there is nothing to show', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));

  const empty = await cliCall(['limits', 'show'], { env: { ...process.env, ...only(home) } });
  assert.equal(empty.status, 0);
  assert.deepEqual(JSON.parse(empty.stdout), { status: 'none', spent: false, at: null, age_sec: null, windows: [] });

  const at = Date.now() - 120000;
  await publish('anthropic', [{ kind: 'seven_day', percent: 40, resetsAt: Date.now() + 86400000 }], at, home);
  const found = JSON.parse((await cliCall(['limits', 'show'], { env: { ...process.env, ...only(home) } })).stdout);
  assert.equal(found.status, 'read');
  assert.equal(found.spent, false);
  assert.equal(found.at, at);
  assert.equal(found.age_sec, 120);
  assert.deepEqual(found.windows, [{ kind: 'seven_day', percent: 40 }]);
});

// A reading young enough is left where it is: no turn, nothing spent, and the file is untouched.
test('limits refresh spends nothing on a reading inside the age asked for', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const at = Date.now() - 60000;
  await publish('anthropic', [{ kind: 'five_hour', percent: 10, resetsAt: Date.now() + 3600000 }], at, home);
  const file = join(home, '.cache', 'aidrian', 'anthropic-limits.json');
  const before = await readFile(file, 'utf8');

  const result = await cliCall(['limits', 'refresh', '--max-age', '10m'], { env: { ...process.env, ...only(home) } });
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).status, 'fresh');
  assert.equal(JSON.parse(result.stdout).spent, false);
  assert.equal(await readFile(file, 'utf8'), before);
});

// The mod publishes through a runner that refuses any PATH entry inside the session's own folder, so a turn run in the
// home folder cannot see a node installed under it, as a version manager installs one, and publishes nothing. The turn
// therefore runs in a folder of its own, above nothing. Before this the command ran it in the home folder and answered
// `unwritten` on a machine whose node lives there.
test('the turn runs in a folder of its own, not the home folder, and the publication it makes is reported', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = await mkdtemp(join(tmpdir(), 'limits-bin-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(join(bin, 'claude'), '', { mode: 0o755 });
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now() - 3600000, home);

  const calls = [];
  const exec = async (file, args, options) => {
    calls.push({ file, args, options });
    // The turn's own reply is what the mod publishes; here the write stands for it.
    await publish('anthropic', [{ kind: 'seven_day', percent: 21, resetsAt: Date.now() + 86400000 }], Date.now(), home);
    return { stdout: '', stderr: '' };
  };
  const { commands } = await import('../plugins/aidrian/lib/limits-refresh.mjs');
  const answer = await withEnv(only(home, { PATH: bin }), () => commands.limits.run(['refresh', '--max-age', '1s'], { exec }));

  assert.equal(answer, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, join(await realpath(bin), 'claude'), 'the checked executable, by its real path');
  assert.notEqual(calls[0].options.cwd, home, 'the home folder can hold the node the publication needs');
  assert.ok(calls[0].options.cwd.startsWith(await realpath(tmpdir())) || calls[0].options.cwd.startsWith(tmpdir()), 'a folder of its own');
  assert.ok(calls[0].options.timeout > 0, 'a run that never answers does not hang the schedule');
  assert.equal(typeof calls[0].options.env.PATH, 'string', 'the run is given a PATH of its own, not the caller\'s');
  assert.equal(existsSync(calls[0].options.cwd), false, 'and it is removed again');
});

// This hands the caller's credentials to whatever it runs, and a checkout can put its own `claude` on PATH.
test('findClaude leaves out a relative entry, one inside the checkout, and a file anyone else can write', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'limits-path-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const good = join(base, 'good');
  const caller = join(base, 'caller');
  const checkout = join(base, 'checkout');
  await mkdir(join(checkout, '.git'), { recursive: true });
  await mkdir(join(checkout, 'bin'), { recursive: true });
  await mkdir(good, { recursive: true });
  await mkdir(caller, { recursive: true });
  await writeFile(join(good, 'claude'), '', { mode: 0o755 });
  await writeFile(join(checkout, 'bin/claude'), '', { mode: 0o755 });

  assert.equal(await findClaude(good, caller), join(await realpath(good), 'claude'), 'a checked entry is taken');
  assert.equal(await findClaude('relative/bin', caller), null, 'a relative entry is no entry');
  assert.equal(await findClaude(join(checkout, 'bin'), checkout), null, 'the checkout this runs in supplies no executable');
  assert.equal(await findClaude(join(checkout, 'bin'), caller), join(await realpath(join(checkout, 'bin')), 'claude'), 'and outside it, it does');

  await chmod(join(good, 'claude'), 0o777);
  assert.equal(await findClaude(good, caller), null, 'a file anyone else can write is not run');
});

// The executable passed its checks and the run then looks up node itself, against the PATH it was given: the same
// boundary has to hold for that lookup, or a checkout's node runs under the caller's account anyway.
test('safePath drops a relative entry and one inside the checkout, and keeps the rest', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'limits-path-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const checkout = join(base, 'checkout');
  const outside = join(base, 'outside');
  await mkdir(join(checkout, '.git'), { recursive: true });
  await mkdir(join(checkout, 'bin'), { recursive: true });
  await mkdir(outside, { recursive: true });

  const kept = await safePath([join(checkout, 'bin'), outside, 'relative/bin', ''].join(':'), checkout);
  assert.deepEqual(kept.split(':'), [outside], 'the checkout and the relative entry are gone');
  assert.equal(await safePath(outside, checkout), outside);
});

// A key that bills the API reports no subscription window, and print mode prefers it to a saved login, so a run under
// one spends on every invocation and leaves the reading as stale as it was.
test('limits refresh spends nothing while a key that bills the API is in the environment', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now() - 3600000, home);

  const calls = [];
  const exec = async (...args) => (calls.push(args), { stdout: '', stderr: '' });
  const { commands } = await import('../plugins/aidrian/lib/limits-refresh.mjs');
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) {
    const answer = await withEnv(only(home, { [name]: 'sk-test' }), () => commands.limits.run(['refresh', '--max-age', '1s'], { exec }));
    assert.equal(answer, 1, `${name}: reported, not spent`);
  }
  assert.deepEqual(calls, [], 'no run was made');
});

// The run loads the user settings, so a key they name is a key it bills: `apiKeyHelper` outranks a saved subscription
// login. A runnable executable is on PATH here, so the settings are what stop the run rather than the lookup.
test('limits refresh spends nothing while the user settings name a key helper', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = await mkdtemp(join(tmpdir(), 'limits-bin-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(join(bin, 'claude'), '', { mode: 0o755 });
  await mkdir(join(home, '.claude'), { recursive: true });
  await writeFile(join(home, '.claude/settings.json'), JSON.stringify({ apiKeyHelper: '/bin/echo key' }));
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now() - 3600000, home);

  const calls = [];
  const exec = async (...args) => (calls.push(args), { stdout: '', stderr: '' });
  const { commands } = await import('../plugins/aidrian/lib/limits-refresh.mjs');
  const answer = await withEnv(only(home, { PATH: bin }), () => commands.limits.run(['refresh', '--max-age', '1s'], { exec }));

  assert.equal(answer, 1);
  assert.deepEqual(calls, [], 'no run was made');
});

// A file that is there and cannot be read is not "no reading": a schedule that cannot tell them apart keeps buying runs
// that can never land, and then blames the mod for it.
test('a reading that cannot be read is reported, and buys no run', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now(), home);
  await writeFile(join(home, '.cache', 'aidrian', 'anthropic-limits.json'), '{ not json');

  const calls = [];
  const exec = async (...args) => (calls.push(args), { stdout: '', stderr: '' });
  const { commands } = await import('../plugins/aidrian/lib/limits-refresh.mjs');
  const answer = await withEnv(only(home), () => commands.limits.run(['refresh'], { exec }));

  assert.equal(answer, 1);
  assert.deepEqual(calls, []);
  const shown = await cliCall(['limits', 'show'], { env: { ...process.env, ...only(home) } });
  assert.equal(JSON.parse(shown.stdout).status, 'unreadable');
});

// Valid JSON that is not a reading, and a reading whose windows are not windows, are as unusable as a file that cannot
// be opened: each would otherwise read as "nothing there" and buy a run that can never land.
test('a record that is not a reading is unreadable, whatever parses', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, '.cache', 'aidrian', 'anthropic-limits.json');
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now(), home);

  for (const record of ['{}', JSON.stringify({ at: 1, limits: 'none' }), JSON.stringify({ at: 1, limits: [null] }), JSON.stringify({ at: 1, limits: [{}] }), JSON.stringify({ at: 1, limits: [[]] }), JSON.stringify({ at: 1, limits: [{ kind: 'seven_day', percent: 'high', resetsAt: 2 }] }), JSON.stringify({ at: 1, limits: [{ kind: 'monthly', percent: 1, resetsAt: 2 }] }), JSON.stringify({ at: 1, limits: [{ kind: 'seven_day', percent: 101, resetsAt: 2 }] }), JSON.stringify({ at: 1, limits: [{ kind: 'seven_day', percent: -1, resetsAt: 2 }] }), JSON.stringify({ at: 1, limits: [{ kind: 'seven_day', percent: 10, resetsAt: 1 + 9 * 86400000 }] }), JSON.stringify({ at: Date.now() + 60000, limits: [] })]) {
    await writeFile(path, record);
    const answer = JSON.parse((await cliCall(['limits', 'show'], { env: { ...process.env, ...only(home) } })).stdout);
    assert.equal(answer.status, 'unreadable', record);
  }
});

// A window that reset while a run was in flight is no longer a percentage of anything, and the reading from before the
// run is what a failed run falls back to showing.
test('a window that has reset is not shown, whichever reading is shown', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, '.cache', 'aidrian', 'anthropic-limits.json');
  await publish('anthropic', [{ kind: 'five_hour', percent: 70, resetsAt: Date.now() + 2000 }], Date.now(), home);
  const held = JSON.parse(await readFile(path, 'utf8'));

  const live = JSON.parse((await cliCall(['limits', 'show'], { env: { ...process.env, ...only(home) } })).stdout);
  assert.deepEqual(live.windows, [{ kind: 'five_hour', percent: 70 }]);

  // Taken an hour ago with a window that stood then and has reset since: what a reading looks like after a five-hour
  // window runs out, as against one whose window reset before it was even taken, which no publisher could write.
  const taken = Date.now() - 3600000;
  await writeFile(path, JSON.stringify({ at: taken, limits: [{ ...held.limits[0], resetsAt: taken + 60000 }] }));
  const expired = JSON.parse((await cliCall(['limits', 'show'], { env: { ...process.env, ...only(home) } })).stdout);
  assert.equal(expired.status, 'none', 'a reading whose every window has reset is no reading');
  assert.deepEqual(expired.windows, []);
});

// With no `claude` to run, the command says so rather than reporting the old reading as current.
test('limits refresh without claude on PATH reports it, and spends nothing', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = await mkdtemp(join(tmpdir(), 'limits-bin-'));
  t.after(() => rm(bin, { recursive: true, force: true }));

  const result = await cliCall(['limits', 'refresh'], { env: { ...process.env, ...only(home, { PATH: bin }) } });
  assert.equal(result.status, 1);
  const answer = JSON.parse(result.stdout);
  assert.equal(answer.status, 'unavailable');
  assert.equal(answer.spent, false);
  assert.match(answer.reason, /no claude on PATH/u);
});
