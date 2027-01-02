// `aidrian limits`: what it decides before it spends a turn, the turn it runs, and what it makes of the reading after.
// A host whose Claude Code sessions run with hooks off, or without the user settings that enable the mod, publishes no
// reading of its own; this command takes one from outside such a session, and costs tokens doing it, so the cases below
// pin both halves: a reading fresh enough is left alone, and a run after which no newer usable reading is found is
// reported as that, rather than as a refresh.
import '../scripts/test-state.mjs';
import { refused } from './claude-usage-guard.mjs';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { chmod, link, lstat, lutimes, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';

import { decide, findChecked, findClaude, outcome, parseAge, readingOf, refreshArgs, safePath } from '../plugins/aidrian/lib/limits-refresh.mjs';
import { file, publish as publishKeyed, usageFile, usageState } from '../plugins/aidrian/lib/subscription-cache.mjs';
import { releaseLock, takeLock } from '../plugins/aidrian/lib/fs.mjs';
import { keychainPassword } from '../plugins/aidrian/lib/project-token.mjs';
import { ACCOUNT, OTHER_ACCOUNT, signIn } from './claude-account-fixture.mjs';
import { cliCall } from './cli-call.mjs';

// The call runs in this process, so the variables it reads are set around it and put back after. A test file's tests run
// one at a time, so nothing else reads them meanwhile.
// What a fixture's run reads: its own home and config folder, and no credential of the machine's, so a key exported
// around the test cannot block a stubbed run or make a settings case pass without reading the settings.
// The profile is signed in to the fixture account, whose key every reading of the fixture is filed under.
const only = (home, vars = {}) => {
  signIn(join(home, '.claude'));
  return { HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), CLAUDE_SECURESTORAGE_CONFIG_DIR: undefined, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ...NO_PROXY, ...vars };
};
// A proxy in the machine's environment sends the refresh to the reply, and its NO_PROXY would decide a proxy case, so
// a fixture runs with neither.
const NO_PROXY = Object.fromEntries(['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'].map((name) => [name, undefined]));
// The key of the account a fixture home is signed in to, and the reading filed under it.
const keyOf = (home) => signIn(join(home, '.claude'));
const readingFile = (home) => file('anthropic', home, keyOf(home));
// A reading published for the account the fixture home is signed in to, as the mod files one.
const publish = (source, values, at, home) => publishKeyed(source, values, at, home, keyOf(home));
// The reading put back to an hour old over whatever is there, as the file itself: a publisher keeps a newer reading on
// disk, so a case that ages the reading again after a refresh cannot do it by publishing.
const rewind = (home) => writeFile(readingFile(home), JSON.stringify({ at: Date.now() - 3600000, limits: [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }] }), { mode: 0o600 });

// A process id no process holds: above the highest one macOS and Linux hand out by default.
const DEAD_PID = 4194304 + 7;

const withEnv = async (vars, body) => {
  const before = Object.fromEntries(Object.keys(vars).map(name => [name, process.env[name]]));
  // A variable given as undefined is one the call runs without.
  for (const [name, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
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
  assert.deepEqual(args.slice(0, 7), ['-p', '--max-turns', '1', '--setting-sources', 'user', '--no-session-persistence', '--model']);
  assert.equal(args.length, 9, 'the cap is what keeps a reading to one reply: print mode runs as many turns as asked');
  assert.equal(refreshArgs({ model: 'sonnet' })[7], 'sonnet');
  assert.equal(refreshArgs({ prompt: 'hello' })[8], 'hello');
  assert.ok(args.includes('--no-session-persistence'), 'a run keeps no session of its own in the projects folder');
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
  const file = readingFile(home);
  const before = await readFile(file, 'utf8');

  const result = await cliCall(['limits', 'refresh', '--max-age', '10m'], { env: { ...process.env, ...only(home) } });
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).status, 'fresh');
  assert.equal(JSON.parse(result.stdout).spent, false);
  assert.equal(await readFile(file, 'utf8'), before);
});

// The mod publishes through a runner that refuses any PATH entry inside the session's own folder, so a turn run in the
// home folder cannot see a node installed under it, as a version manager installs one, and publishes nothing. The turn
// therefore runs in a folder of its own, above nothing, in the temporary folder and never under the home folder. Before
// this the command ran it in the home folder and answered `unwritten` on a machine whose node lives there.
test('the turn runs in a folder of its own, not the home folder, and the publication it makes is reported', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = await mkdtemp(join(tmpdir(), 'limits-bin-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(join(bin, 'claude'), '', { mode: 0o755 });
  // The mod publishes by running node, so the command looks for a checked one before it spends anything.
  await writeFile(join(bin, 'node'), '', { mode: 0o755 });
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now() - 3600000, home);
  const tmp = await mkdtemp(join(tmpdir(), 'limits-tmp-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));

  const calls = [];
  const exec = async (file, args, options) => {
    calls.push({ file, args, options });
    // The turn's own reply is what the mod publishes; here the write stands for it.
    await publish('anthropic', [{ kind: 'seven_day', percent: 21, resetsAt: Date.now() + 86400000 }], Date.now(), home);
    return { stdout: '', stderr: '' };
  };
  const { commands } = await import('../plugins/aidrian/lib/limits-refresh.mjs');
  const answer = await withEnv(only(home, { PATH: bin, TMPDIR: tmp }), () => commands.limits.run(['refresh', '--max-age', '1s'], { exec, ...NO_LOGIN }));

  assert.equal(answer, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, join(await realpath(bin), 'claude'), 'the checked executable, by its real path');
  assert.notEqual(calls[0].options.cwd, home, 'the home folder can hold the node the publication needs');
  // One fixed folder rather than a new temporary one a run: Claude Code keeps a projects entry per folder it runs in.
  assert.equal(calls[0].options.cwd, join(tmp, `aidrian-limits-run-${process.getuid()}`), 'a folder of its own in the temporary folder, the same every run');
  assert.ok(!calls[0].options.cwd.startsWith(`${home}/`), 'and not under the home folder');
  assert.ok(calls[0].options.timeout > 0, 'a run that never answers does not hang the schedule');
  assert.equal(typeof calls[0].options.env.PATH, 'string', 'the run is given a PATH of its own, not the caller\'s');
  assert.equal(existsSync(calls[0].options.cwd), true, 'and it stays for the next run');
  assert.equal((await lstat(calls[0].options.cwd)).mode & 0o777, 0o700, 'owner-only');
});

// A keychain with no saved login, and a transport that fails the case if it is called: a case about the fallback
// reply reaches it through the direct read's own rule, as a machine with no saved login does, and sends nothing.
// `managedSources` are a folder and files that are not there, so no test reads the machine's own managed settings.
const NO_MANAGED = join(tmpdir(), `aidrian-no-managed-settings-${process.pid}`);
const NO_LOGIN = {
  managedSources: { dir: NO_MANAGED, plists: [join(NO_MANAGED, 'com.anthropic.claudecode.plist')] },
  keychain: async () => ({ missing: true }),
  send: async () => { throw new Error('no usage request is sent without a saved login'); },
};

// What a fixture of a stale reading and a runnable `claude` and `node` needs, and a run of the command in this process.
async function staleFixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = await mkdtemp(join(tmpdir(), 'limits-bin-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(join(bin, 'claude'), '', { mode: 0o755 });
  await writeFile(join(bin, 'node'), '', { mode: 0o755 });
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now() - 3600000, home);
  const cache = join(home, '.cache', 'aidrian');
  const tmp = await mkdtemp(join(tmpdir(), 'limits-tmp-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const env = only(home, { PATH: bin, TMPDIR: tmp });
  const { commands } = await import('../plugins/aidrian/lib/limits-refresh.mjs');
  // The answer printed on stdout and the exit code, with the command's console.log caught for this call alone.
  const refresh = async (options, args = ['refresh', '--max-age', '1s']) => {
    const printed = [];
    const log = console.log;
    console.log = (line) => printed.push(JSON.parse(line));
    try {
      const code = await withEnv(env, () => commands.limits.run(args, { ...NO_LOGIN, ...options }));
      return { code, answer: printed.at(-1) };
    } finally {
      console.log = log;
    }
  };
  const newer = () => publish('anthropic', [{ kind: 'seven_day', percent: 21, resetsAt: Date.now() + 86400000 }], Date.now(), home);
  return { home, bin, cache, env, runDir: join(tmp, `aidrian-limits-run-${process.getuid()}`), run: commands.limits.run, lock: join(cache, 'anthropic-refresh.lock'), reading: readingFile(home), refresh, newer };
}

// Every reading and every state is the signed-in account's own, under its key: a reading of one account is never shown
// or refreshed for another, a quiet one account bought holds no other back, and the one legacy file an older aidrian
// wrote for every account alike is left where it is and read by nothing.
test('show and refresh use the signed-in account`s own reading and state file, and never another account`s', async (t) => {
  const f = await staleFixture(t);
  const profile = join(f.home, '.claude');
  const keyA = keyOf(f.home);
  const legacy = join(f.cache, 'anthropic-limits.json');
  await writeFile(legacy, JSON.stringify({ at: Date.now(), limits: [{ kind: 'seven_day', percent: 90, resetsAt: Date.now() + 86400000 }] }));

  const shownA = await f.refresh({}, ['show']);
  assert.equal(shownA.answer.status, 'read');
  assert.deepEqual(shownA.answer.windows, [{ kind: 'seven_day', percent: 20 }], 'the keyed reading, not the legacy file');

  const keyB = signIn(profile, OTHER_ACCOUNT);
  assert.notEqual(keyB, keyA);
  const shownB = await f.refresh({}, ['show']);
  assert.equal(shownB.answer.status, 'none', 'A`s reading is no reading of B');
  let calls = 0;
  const unwritten = await f.refresh({ exec: async () => { calls += 1; return {}; } });
  assert.equal(unwritten.answer.status, 'unwritten', 'B has no reading, so B`s refresh runs');
  assert.equal(calls, 1);
  const stateB = JSON.parse(await readFile(join(f.cache, `anthropic-usage.${keyB}.json`), 'utf8'));
  assert.ok(stateB.fallbackUntil > Date.now(), 'B`s quiet is in B`s own state file');
  assert.equal(existsSync(join(f.cache, `anthropic-usage.${keyA}.json`)), false, 'and A has none');
  assert.equal(existsSync(join(f.cache, 'anthropic-refresh.json')), false, 'nor is there a machine-wide one');
  assert.equal((await f.refresh({ exec: async () => { calls += 1; return {}; } })).answer.status, 'quiet', 'B is quiet');

  signIn(profile);
  const refreshedA = await f.refresh({ exec: async () => { calls += 1; await f.newer(); return {}; } });
  assert.equal(refreshedA.answer.status, 'refreshed', 'B`s quiet holds A back in nothing');
  assert.equal(calls, 2);
  assert.equal(JSON.parse(await readFile(legacy, 'utf8')).limits[0].percent, 90, 'the legacy file is left as it was');
  // Readings and states alike are filed under the key alone: no id or email of either account is in the cache folder.
  for (const name of await readdir(f.cache)) {
    const text = (await readFile(join(f.cache, name), 'utf8')).toLowerCase();
    for (const secret of [ACCOUNT.emailAddress, ACCOUNT.accountUuid, ACCOUNT.organizationUuid, OTHER_ACCOUNT.accountUuid]) {
      assert.equal(text.includes(secret.toLowerCase()) || name.includes(secret), false, `${name} holds no id or email`);
    }
  }
});

// An account that cannot be read has no reading and no state of its own, so nothing is shown, run or spent for it.
test('an account that cannot be read answers unavailable for show and refresh, exit 1, and runs nothing', async (t) => {
  const f = await staleFixture(t);
  await writeFile(join(f.home, '.claude', '.claude.json'), '{ not json');
  let calls = 0;
  const refreshed = await f.refresh({ exec: async () => { calls += 1; return {}; } });
  assert.equal(refreshed.code, 1);
  assert.equal(refreshed.answer.status, 'unavailable');
  assert.equal(refreshed.answer.spent, false);
  assert.match(refreshed.answer.reason, /signed-in Claude account cannot be read/u);
  assert.equal(calls, 0);
  assert.equal(existsSync(f.lock), false, 'the lock it decided under is gone');
  const shownAnswer = await f.refresh({}, ['show']);
  assert.equal(shownAnswer.code, 1);
  assert.equal(shownAnswer.answer.status, 'unavailable');
  assert.deepEqual(shownAnswer.answer.windows, []);
});

// The command reads the reading and its state by the rule the cockpit reads them by: this user's own regular file of one
// link. A reading with a second name, which the cockpit shows as none, is never fresh here, and a state file with one
// holds no quiet.
test('a reading or a state file with a second name is read as the cockpit reads it: not at all', async (t) => {
  const f = await staleFixture(t);
  await f.newer();
  await link(f.reading, join(f.home, 'second-name.json'));
  let calls = 0;
  const exec = async () => { calls += 1; return {}; };
  const shownAnswer = await f.refresh({}, ['show']);
  assert.equal(shownAnswer.answer.status, 'unreadable');
  assert.match(shownAnswer.answer.reason, /more than one link/u);
  const refreshed = await f.refresh({ exec });
  assert.equal(refreshed.answer.status, 'unreadable', 'a fresh reading with a second name is not fresh');
  assert.equal(refreshed.answer.spent, false);
  assert.equal(calls, 0);

  const g = await staleFixture(t);
  const state = join(g.cache, `anthropic-usage.${keyOf(g.home)}.json`);
  await writeFile(state, JSON.stringify({ fallbackUntil: Date.now() + 600000 }), { mode: 0o600 });
  assert.equal((await g.refresh({ exec })).answer.status, 'quiet', 'a quiet in the account`s own state file is read');
  assert.equal(calls, 0);
  await link(state, join(g.home, 'state-second-name.json'));
  assert.equal((await g.refresh({ exec })).answer.status, 'unwritten', 'a state file with a second name holds no quiet');
  assert.equal(calls, 1);
});

// A state file is this user's own or it holds nothing: another user's quiet would silence this user's refreshes.
test('the state of an account is read only from this user`s own file', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const key = keyOf(home);
  await mkdir(join(home, '.cache', 'aidrian'), { recursive: true });
  const until = Date.now() + 600000;
  await writeFile(join(home, '.cache', 'aidrian', `anthropic-usage.${key}.json`), JSON.stringify({ fallbackUntil: until }), { mode: 0o600 });
  assert.equal(usageState(key, Date.now(), home).fallbackUntil, until);
  const uid = process.getuid();
  t.mock.method(process, 'getuid', () => uid + 1);
  assert.equal(usageState(key, Date.now(), home).fallbackUntil, 0, 'another user`s state file holds no quiet');
});

// The same for the reading: another user's file is one the cockpit shows as none, so it is never fresh to a refresh.
test('a reading that is another user`s file is unreadable to the command, as it is none to the cockpit', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now(), home);
  const key = keyOf(home);
  assert.equal((await readingOf(home, key)).reading.windows[0].percent, 20);
  const uid = process.getuid();
  t.mock.method(process, 'getuid', () => uid + 1);
  const foreign = await readingOf(home, key);
  assert.equal(foreign.readable, false);
  assert.match(foreign.reason, /another user's file/u);
});

// One Claude refresh per machine at a time: five callers at once on one stale reading buy one reply, and the other four
// say another holds it, spend nothing, and exit clean, so a cockpit reads them as nothing spent.
test('five refreshes at once make one run, and the other four answer busy', async (t) => {
  const f = await staleFixture(t);
  let calls = 0;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const exec = async () => {
    calls += 1;
    await held;
    await f.newer();
    return { stdout: '', stderr: '' };
  };
  // The five share one environment and one stdout, set once around all of them, since each would put back the other's.
  const printed = [];
  const log = console.log;
  console.log = (line) => printed.push(JSON.parse(line));
  let codes;
  try {
    codes = await withEnv(f.env, async () => {
      const runs = Array.from({ length: 5 }, () => f.run(['refresh', '--max-age', '1s'], { exec, ...NO_LOGIN }));
      // The four that found the lock held answer while the one run is still in flight.
      for (let i = 0; printed.length < 4 && i < 1000; i += 1) await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(printed.map(({ status }) => status), ['busy', 'busy', 'busy', 'busy'], 'busy before the run answers');
      release();
      return Promise.all(runs);
    });
  } finally {
    console.log = log;
  }

  assert.equal(calls, 1, 'one reply for five callers');
  assert.deepEqual(printed.map(({ status }) => status), ['busy', 'busy', 'busy', 'busy', 'refreshed']);
  assert.deepEqual(printed.slice(0, 4).map(({ spent }) => spent), [false, false, false, false]);
  assert.deepEqual(codes, [0, 0, 0, 0, 0], 'busy exits clean, so a cockpit reads it as nothing spent');
  assert.equal(existsSync(f.lock), false, 'the lock is gone once the run is done');

  // The next caller takes the lock and reads the reading under it: what the run published is fresh, and buys nothing.
  const after = await f.refresh({ exec }, ['refresh', '--max-age', '10m']);
  assert.equal(after.answer.status, 'fresh');
  assert.equal(calls, 1);
});

// A cache folder that is not this user's plain folder, or a lock that cannot be made for any reason but another holder,
// is no other holder: busy would read as nothing wrong, and the cockpit would never say why no reading arrives.
test('a cache folder that is a link, or a lock that cannot be made, answers unavailable rather than busy', async (t) => {
  const f = await staleFixture(t);
  let calls = 0;
  const exec = async () => { calls += 1; return { stdout: '', stderr: '' }; };

  const elsewhere = await mkdtemp(join(tmpdir(), 'limits-elsewhere-'));
  t.after(() => rm(elsewhere, { recursive: true, force: true }));
  const moved = join(f.home, '.cache', 'aidrian-real');
  await rename(f.cache, moved);
  await symlink(moved, f.cache);
  const linked = await f.refresh({ exec });
  assert.equal(linked.code, 1);
  assert.equal(linked.answer.status, 'unavailable');
  assert.match(linked.answer.reason, /cache folder is not this user's plain folder/u);
  assert.equal(existsSync(join(moved, 'anthropic-refresh.lock')), false, 'no lock was made through the link');
  await rm(f.cache);
  await rename(moved, f.cache);

  await chmod(f.cache, 0o500);
  t.after(() => chmod(f.cache, 0o700).catch(() => {}));
  const refused = await f.refresh({ exec });
  await chmod(f.cache, 0o700);
  assert.equal(refused.code, 1);
  assert.equal(refused.answer.status, 'unavailable');
  assert.match(refused.answer.reason, /EACCES/u);
  assert.equal(refused.answer.spent, false);
  assert.equal(calls, 0);
});

// The lock is held for up to the run's timeout, so one a dead process left, or one far older than any run, is taken
// over; a live one of this host, and a young one of another host sharing this home, are honoured.
test('a lock is taken over when its process is gone or it is older than 180 s, and honoured otherwise', async (t) => {
  const f = await staleFixture(t);
  let calls = 0;
  const exec = async () => { calls += 1; await f.newer(); return { stdout: '', stderr: '' }; };
  await mkdir(f.cache, { recursive: true });
  const lockAt = (holder) => writeFile(f.lock, JSON.stringify({ token: 'theirs', ...holder }), { mode: 0o600 });
  const stale = async () => {
    await rewind(f.home);
  };

  await lockAt({ pid: process.pid, host: hostname(), at: Date.now() });
  assert.equal((await f.refresh({ exec })).answer.status, 'busy', 'a live lock of this host');
  await lockAt({ pid: 1, host: 'another-host', at: Date.now() - 170000 });
  assert.equal((await f.refresh({ exec })).answer.status, 'busy', 'another host\'s lock younger than 180 s');
  assert.equal(calls, 0);
  assert.equal(JSON.parse(await readFile(f.lock, 'utf8')).token, 'theirs', 'an honoured lock is left as it is');

  await lockAt({ pid: DEAD_PID, host: hostname(), at: Date.now() });
  assert.equal((await f.refresh({ exec })).answer.status, 'refreshed', 'a dead process of this host holds nothing');
  assert.equal(calls, 1);
  await stale();
  await lockAt({ pid: 1, host: 'another-host', at: Date.now() - 180000 });
  assert.equal((await f.refresh({ exec })).answer.status, 'refreshed', 'any lock 180 s old holds nothing');
  assert.equal(calls, 2);
  await stale();
  await lockAt({ pid: process.pid, host: hostname(), at: Date.now() - 181000 });
  assert.equal((await f.refresh({ exec })).answer.status, 'refreshed', 'a live holder past 180 s is past any run it could make');
  assert.equal(existsSync(f.lock), false);
});

// A clock on the lock that lies, and a lock that cannot be read, are judged by the file's own mtime, read without
// following a link: neither can hold the lock for ever, and neither leads the check anywhere else.
test('a lock dated in the future, not JSON, or a link is judged by its lstat mtime', async (t) => {
  const f = await staleFixture(t);
  let calls = 0;
  const exec = async () => { calls += 1; await f.newer(); return { stdout: '', stderr: '' }; };
  await mkdir(f.cache, { recursive: true });
  const aged = (file, ms) => lutimes(file, new Date(Date.now() - ms), new Date(Date.now() - ms));
  const stale = () => rewind(f.home);

  await writeFile(f.lock, JSON.stringify({ pid: 1, host: 'another-host', token: 'theirs', at: Date.now() + 3600000 }));
  assert.equal((await f.refresh({ exec })).answer.status, 'busy', 'a future date and a fresh mtime');
  await aged(f.lock, 180000);
  assert.equal((await f.refresh({ exec })).answer.status, 'refreshed', 'a future date and an mtime 180 s old');

  await stale();
  await writeFile(f.lock, '{ not json');
  assert.equal((await f.refresh({ exec })).answer.status, 'busy', 'unreadable, with a fresh mtime');
  await aged(f.lock, 180000);
  assert.equal((await f.refresh({ exec })).answer.status, 'refreshed', 'unreadable, with an mtime 180 s old');

  // A link at the lock path: its target says the lock is long dead, and is never read. The link itself is fresh.
  await stale();
  const target = join(f.home, 'target.json');
  await writeFile(target, JSON.stringify({ pid: DEAD_PID, host: hostname(), token: 'theirs', at: Date.now() - 3600000 }));
  await symlink(target, f.lock);
  assert.equal((await f.refresh({ exec })).answer.status, 'busy', 'a fresh link is judged by its own mtime');
  await aged(f.lock, 180000);
  assert.equal((await f.refresh({ exec })).answer.status, 'refreshed', 'and taken over once that is 180 s old');
  assert.equal(await readFile(target, 'utf8').then((text) => JSON.parse(text).token), 'theirs', 'the link\'s target is untouched');
  assert.equal(calls, 3);
});

// The lock is released however the run ends, and only by its own holder: a lock another process took over meanwhile
// is that process's, and removing it would let a third run beside it.
test('the lock is released after a run that succeeded, failed or timed out, and never when it is another\'s', async (t) => {
  const f = await staleFixture(t);
  const stale = () => rewind(f.home);
  const clock = (() => { let offset = 0; const now = () => Date.now() + offset; now.advance = (ms) => { offset += ms; }; return now; })();

  assert.equal((await f.refresh({ exec: async () => { await f.newer(); return {}; }, clock })).answer.status, 'refreshed');
  assert.equal(existsSync(f.lock), false, 'after a success');
  await stale();
  assert.equal((await f.refresh({ exec: async () => { throw new Error('exit 1'); }, clock })).answer.status, 'failed');
  assert.equal(existsSync(f.lock), false, 'after a failure');
  clock.advance(1800000);
  await stale();
  const timedOut = await f.refresh({ exec: async () => { throw Object.assign(new Error('killed'), { killed: true }); }, clock });
  assert.equal(timedOut.answer.status, 'failed');
  assert.match(timedOut.answer.reason, /no reply within/u);
  assert.equal(existsSync(f.lock), false, 'after a timeout');

  clock.advance(1800000);
  await stale();
  const theirs = JSON.stringify({ pid: process.pid, host: hostname(), token: 'theirs', at: Date.now() });
  const taken = await f.refresh({ exec: async () => { await writeFile(f.lock, theirs); await f.newer(); return {}; }, clock });
  assert.equal(taken.answer.status, 'refreshed');
  assert.equal(await readFile(f.lock, 'utf8'), theirs, 'a lock whose token is another\'s is left in place');
});

// A reply that wrote nothing is one every process on the machine would buy again at its next poll: it buys half an
// hour's quiet for all of them, read from a state file under the lock, whatever the cause was.
test('a run that wrote nothing, or left the reading unreadable, buys every caller half an hour of quiet', async (t) => {
  for (const [name, exec, status] of [
    ['unwritten', async () => ({}), 'unwritten'],
    ['unreadable', null, 'unreadable'],
  ]) {
    const f = await staleFixture(t);
    let calls = 0;
    let offset = 0;
    const clock = () => Date.now() + offset;
    const run = exec ?? (async () => { await writeFile(f.reading, '{ not json'); return {}; });
    const counted = async (...args) => { calls += 1; return run(...args); };

    const first = await f.refresh({ exec: counted, clock });
    assert.equal(first.answer.status, status, name);
    assert.equal(first.answer.spent, true, name);
    assert.equal(first.code, 1, name);
    // A session may put back a stale but readable reading meanwhile; the quiet holds all the same.
    await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now() - 3600000, f.home);

    for (const skip of [60000, 1700000]) {
      offset = skip;
      const quiet = await f.refresh({ exec: counted, clock });
      assert.equal(quiet.answer.status, 'quiet', `${name} at +${skip} ms`);
      assert.equal(quiet.answer.spent, false);
      assert.equal(quiet.code, 0);
    }
    assert.equal(calls, 1, `${name}: nothing spent inside the quiet`);
    offset = 1800000;
    await f.refresh({ exec: counted, clock });
    assert.equal(calls, 2, `${name}: one run once the half hour is over`);
  }
});

// The folder a run happens in is made for it and holds nothing else; a link there would lead the run, and the projects
// entry Claude Code keeps for it, somewhere else.
test('a link at the run folder answers unavailable, and nothing is run', async (t) => {
  const f = await staleFixture(t);
  let calls = 0;
  const elsewhere = await mkdtemp(join(tmpdir(), 'limits-elsewhere-'));
  t.after(() => rm(elsewhere, { recursive: true, force: true }));
  await symlink(elsewhere, f.runDir);
  const result = await f.refresh({ exec: async () => { calls += 1; return {}; } });
  assert.equal(result.code, 1);
  assert.equal(result.answer.status, 'unavailable');
  assert.match(result.answer.reason, /run folder .* is not this user's plain folder/u);
  assert.equal(result.answer.spent, false);
  assert.equal(calls, 0);
  assert.equal(existsSync(f.lock), false);
});

// The mod inside the run fences the node it publishes with against the session's folder and the repository root above
// it. A home folder that is a git repository, as a dotfiles checkout makes it, would fence out every node under it if
// the run folder sat there, so the run folder is never inside the home folder.
test('with a home folder that is a git repository, the run folder is not inside it', async (t) => {
  const f = await staleFixture(t);
  await mkdir(join(f.home, '.git'));
  const cwds = [];
  const result = await f.refresh({ exec: async (file, args, options) => { cwds.push(options.cwd); await f.newer(); return {}; } });
  assert.equal(result.answer.status, 'refreshed');
  assert.deepEqual(cwds, [f.runDir], 'the run folder under the temporary folder the run was given');
  const rel = relative(f.home, cwds[0]);
  assert.ok(rel.startsWith('..') || isAbsolute(rel), `the run folder ${cwds[0]} lies outside the home folder ${f.home}`);
});

// ownFolderSync gives its mode only to a folder it makes. The lock and the state are read with no owner check, which the
// cache folder's being owner-only stands in for, so a folder that was already open to others is closed by the refresh.
test('a cache folder open to anyone is owner-only after a refresh', async (t) => {
  const f = await staleFixture(t);
  await chmod(f.cache, 0o777);
  await f.refresh({ exec: async () => { await f.newer(); return {}; } });
  assert.equal((await lstat(f.cache)).mode & 0o777, 0o700);
});

// The run folder is fixed, so one left open to others by an earlier run or another tool is closed before a run uses it.
test('a run folder open to anyone is owner-only after a refresh', async (t) => {
  const f = await staleFixture(t);
  await mkdir(f.runDir, { mode: 0o700 });
  await chmod(f.runDir, 0o777);
  const result = await f.refresh({ exec: async () => { await f.newer(); return {}; } });
  assert.equal(result.answer.status, 'refreshed');
  assert.equal((await lstat(f.runDir)).mode & 0o777, 0o700);
});

// A spawn error names its code as a string, such as ENOENT: no process started and no reply was spent, so it buys no
// quiet. A timeout kills a process that did start, and is spent.
test('a run that never started is failed but unspent, and buys no quiet; a timeout is spent', async (t) => {
  const f = await staleFixture(t);
  let calls = 0;
  const notStarted = async () => { calls += 1; throw Object.assign(new Error('spawn'), { code: 'ENOENT' }); };
  const first = await f.refresh({ exec: notStarted });
  assert.equal(first.code, 1);
  assert.equal(first.answer.status, 'failed');
  assert.equal(first.answer.spent, false);
  assert.match(first.answer.reason, /did not start: ENOENT/u);
  const next = await f.refresh({ exec: async () => { calls += 1; await f.newer(); return {}; } });
  assert.equal(next.answer.status, 'refreshed', 'not quiet');
  assert.equal(calls, 2, 'the next call makes a run');

  const g = await staleFixture(t);
  const timedOut = await g.refresh({ exec: async () => { throw Object.assign(new Error('killed'), { killed: true, code: null, signal: 'SIGTERM' }); } });
  assert.equal(timedOut.answer.status, 'failed');
  assert.equal(timedOut.answer.spent, true);
  assert.equal((await g.refresh({ exec: async () => ({}) })).answer.status, 'quiet', 'a timeout buys the quiet');
});

// With no wait of the cockpit's own, the quiet a spent run buys is what keeps each due poll from spending another
// reply. A `claude` that ran and exited non-zero spent one.
test('a run that exited non-zero is failed and spent, and the next refresh is quiet with no run', async (t) => {
  const f = await staleFixture(t);
  let calls = 0;
  const first = await f.refresh({ exec: async () => { calls += 1; throw Object.assign(new Error('exit 1'), { code: 1, killed: false, signal: null }); } });
  assert.equal(first.code, 1);
  assert.equal(first.answer.status, 'failed');
  assert.equal(first.answer.spent, true);
  assert.match(first.answer.reason, /the run failed/u);
  const next = await f.refresh({ exec: async () => { calls += 1; await f.newer(); return {}; } });
  assert.equal(next.answer.status, 'quiet');
  assert.equal(next.answer.spent, false);
  assert.equal(calls, 1, 'the quiet makes no second run');
});

// execFile names output past maxBuffer with a string code and no kill, like a spawn error, but the process ran and
// spent its reply.
test('a run whose output passed the buffer is failed and spent, and the next refresh is quiet with no run', async (t) => {
  const f = await staleFixture(t);
  let calls = 0;
  const overflow = Object.assign(new RangeError('stdout maxBuffer length exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  const first = await f.refresh({ exec: async () => { calls += 1; throw overflow; } });
  assert.equal(first.code, 1);
  assert.equal(first.answer.status, 'failed');
  assert.equal(first.answer.spent, true);
  assert.doesNotMatch(first.answer.reason, /did not start/u);
  const next = await f.refresh({ exec: async () => { calls += 1; await f.newer(); return {}; } });
  assert.equal(next.answer.status, 'quiet');
  assert.equal(calls, 1, 'the quiet makes no second run');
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

// The executable passed its checks and the run then looks up node itself, against the PATH it was given, so no folder of
// the checkout goes on it. The fence is by folder: a PATH of checked executables alone cannot authenticate, since the
// host reads its credentials through tools of the system's own, so that is a residual rather than a fix.
test('safePath drops a relative entry and one inside the checkout, and keeps the rest', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'limits-path-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const checkout = join(base, 'checkout');
  const outside = join(base, 'outside');
  await mkdir(join(checkout, '.git'), { recursive: true });
  await mkdir(join(checkout, 'bin'), { recursive: true });
  await mkdir(outside, { recursive: true });

  const kept = await safePath([join(checkout, 'bin'), outside, 'relative/bin', ''].join(':'), checkout);
  assert.deepEqual(kept.split(':'), [outside], 'the checkout folder and the relative entry are gone');
  assert.equal(await findChecked('git', join(checkout, 'bin'), checkout), null, 'and the checkout supplies no executable');
});

// The run loads the user settings, so a key they name is a key it bills: `apiKeyHelper` outranks a saved subscription
// login. A runnable executable is on PATH here, so the settings are what stop the run rather than the lookup.
test('limits refresh spends nothing while the user settings name a key helper', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = await mkdtemp(join(tmpdir(), 'limits-bin-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(join(bin, 'claude'), '', { mode: 0o755 });
  await writeFile(join(bin, 'node'), '', { mode: 0o755 });
  await mkdir(join(home, '.claude'), { recursive: true });
  await writeFile(join(home, '.claude/settings.json'), JSON.stringify({ apiKeyHelper: '/bin/echo key' }));
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now() - 3600000, home);

  const calls = [];
  const exec = async (...args) => (calls.push(args), { stdout: '', stderr: '' });
  const { commands } = await import('../plugins/aidrian/lib/limits-refresh.mjs');
  const answer = await withEnv(only(home, { PATH: bin }), () => commands.limits.run(['refresh', '--max-age', '1s'], { exec, ...NO_LOGIN }));

  assert.equal(answer, 1);
  assert.deepEqual(calls, [], 'no run was made');
});

// A file that is there and cannot be read is not "no reading": a schedule that cannot tell them apart keeps buying runs
// that can never land, and then blames the mod for it.
test('a reading that cannot be read is reported, and buys no run', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now(), home);
  await writeFile(readingFile(home), '{ not json');

  const calls = [];
  const exec = async (...args) => (calls.push(args), { stdout: '', stderr: '' });
  const { commands } = await import('../plugins/aidrian/lib/limits-refresh.mjs');
  const answer = await withEnv(only(home), () => commands.limits.run(['refresh'], { exec }));

  assert.equal(answer, 1);
  assert.deepEqual(calls, []);
  const refreshed = await cliCall(['limits', 'refresh'], { env: { ...process.env, ...only(home) } });
  assert.equal(refreshed.status, 1);
  assert.equal(JSON.parse(refreshed.stdout).status, 'unreadable');
  assert.equal(JSON.parse(refreshed.stdout).spent, false, 'nothing was run, so nothing was spent');
  assert.equal(existsSync(join(home, '.cache', 'aidrian', 'anthropic-refresh.lock')), false, 'and the lock it decided under is gone');
  const shown = await cliCall(['limits', 'show'], { env: { ...process.env, ...only(home) } });
  assert.equal(JSON.parse(shown.stdout).status, 'unreadable');
});

// Valid JSON that is not a reading, and a reading whose windows are not windows, are as unusable as a file that cannot
// be opened: each would otherwise read as "nothing there" and buy a run that can never land.
test('a record that is not a reading is unreadable, whatever parses', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = readingFile(home);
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
  const path = readingFile(home);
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

  const { commands } = await import('../plugins/aidrian/lib/limits-refresh.mjs');
  const printed = [];
  const log = console.log;
  console.log = (line) => printed.push(JSON.parse(line));
  let code;
  try {
    code = await withEnv(only(home, { PATH: bin }), () => commands.limits.run(['refresh'], NO_LOGIN));
  } finally {
    console.log = log;
  }
  assert.equal(code, 1);
  const answer = printed.at(-1);
  assert.equal(answer.status, 'unavailable');
  assert.equal(answer.spent, false);
  assert.match(answer.reason, /no claude on PATH/u);
});

// The direct read. A saved login with fake values, a transport that answers as the usage endpoint would, and a clock
// that stands still unless a case moves it, so every time the rules table names can be compared exactly.
const TOKEN = 'fake-token-not-real-0001';
const REFRESH = 'fake-refresh-not-real-0002';
const savedLogin = (fields = {}) => JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: Date.now() + 3600000, scopes: ['user:inference', 'user:profile'], ...fields } });
const MINUTE = 60000;
const DAY = 86400000;

// A transport answering `status` with `body` and `headers`, counting its calls.
function endpoint(status, body = {}, headers = {}) {
  const send = async (url, options) => {
    send.calls.push({ url, options });
    return { ok: status >= 200 && status < 300, status, headers, body: Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]) };
  };
  send.calls = [];
  return send;
}
const usageBody = (percent = 30) => ({
  five_hour: { utilization: percent, resets_at: new Date(Date.now() + 3600000).toISOString() },
  seven_day: { utilization: 55, resets_at: new Date(Date.now() + 3 * DAY).toISOString() },
});

// A stale fixture read directly: its own clock, the account's state file, and a refresh that counts the replies it runs.
async function directFixture(t, vars = {}) {
  const f = await staleFixture(t);
  Object.assign(f.env, vars);
  const key = keyOf(f.home);
  let offset = 0;
  const start = Date.now();
  const clock = () => start + offset;
  clock.advance = (ms) => { offset += ms; };
  const replies = { count: 0 };
  // The reply's publication, taken at this fixture's own clock, as the mod's would be at the run's.
  const exec = async () => {
    replies.count += 1;
    await publish('anthropic', [{ kind: 'seven_day', percent: 21, resetsAt: Date.now() + DAY }], clock(), f.home);
    return {};
  };
  const state = () => JSON.parse(readFileSync(usageFile(key, f.home), 'utf8'));
  const read = (send, options = {}) => f.refresh({ keychain: async () => ({ password: savedLogin() }), send, exec, clock, ...options });
  return { ...f, key, clock, start, replies, state, read };
}

test('row 11: a 200 with a window is published under the key, free, with lastDirectAt written', async (t) => {
  const f = await directFixture(t);
  const send = endpoint(200, usageBody(30));
  const { code, answer } = await f.read(send);
  assert.equal(code, 0);
  assert.equal(answer.status, 'refreshed');
  assert.equal(answer.source, 'usage');
  assert.equal(answer.spent, false);
  assert.deepEqual(answer.windows, [{ kind: 'five_hour', percent: 30 }, { kind: 'seven_day', percent: 55 }]);
  assert.equal(send.calls.length, 1);
  assert.equal(f.replies.count, 0, 'no reply');
  assert.equal(f.state().lastDirectAt, f.start);
  const stored = JSON.parse(readFileSync(f.reading, 'utf8'));
  assert.equal(stored.limits[0].percent, 30, 'the reading is filed under the signed-in account');
  // A minute on, a refresh asked for a reading under a second old is held by the floor, and nothing is asked.
  f.clock.advance(MINUTE);
  assert.equal((await f.read(send)).answer.status, 'floor');
  assert.equal(send.calls.length, 1);
});

test('row 12: a 200 with no window that stands answers none, writes lastDirectAt, runs nothing, and the floor then holds', async (t) => {
  const f = await directFixture(t);
  const send = endpoint(200, { five_hour: null, seven_day: null });
  const first = await f.read(send);
  assert.equal(first.answer.status, 'none');
  assert.equal(first.code, 0);
  assert.equal(first.answer.spent, false);
  assert.equal(f.replies.count, 0);
  assert.deepEqual(f.state(), { lastDirectAt: f.start, until: 0, noPlanUntil: 0, directUntil: 0, keychainUntil: 0, fallbackUntil: 0 });
  f.clock.advance(599000);
  const floor = await f.read(send);
  assert.equal(floor.answer.status, 'floor');
  assert.equal(floor.code, 0);
  assert.equal(send.calls.length, 1, 'the floor sends nothing');
  f.clock.advance(1000);
  await f.read(send);
  assert.equal(send.calls.length, 2, 'at 600 s the endpoint is asked again');
});

test('row 7: a manual refresh within 600 s of the last direct read answers floor, with no request and no reply', async (t) => {
  const f = await directFixture(t);
  await writeFile(usageFile(f.key, f.home), JSON.stringify({ lastDirectAt: f.start - 599000 }), { mode: 0o600 });
  const send = endpoint(200, usageBody());
  const { code, answer } = await f.read(send);
  assert.equal(answer.status, 'floor');
  assert.equal(answer.spent, false);
  assert.equal(code, 0);
  assert.equal(send.calls.length, 0);
  assert.equal(f.replies.count, 0);
});

test('row 14: a 429 backs off by Retry-After plus 15 minutes, capped at 75, and asks for no reply', async (t) => {
  for (const [retry, wait] of [['120', 1020], [undefined, 1200], ['0', 1200], ['Wed, 21 Oct', 1200], ['9999', 4500]]) {
    const f = await directFixture(t);
    const send = endpoint(429, '', retry === undefined ? {} : { 'retry-after': retry });
    const { code, answer } = await f.read(send);
    assert.equal(answer.status, 'backoff', String(retry));
    assert.equal(code, 0);
    assert.equal(answer.spent, false);
    assert.equal(f.replies.count, 0, 'no reply after a 429');
    assert.equal(f.state().until, f.start + wait * 1000, `Retry-After ${retry}`);
    assert.equal(f.state().lastDirectAt, f.start);
    // Row 6: until then, nothing is asked at all.
    f.clock.advance(wait * 1000 - 1000);
    const held = await f.read(send);
    assert.equal(held.answer.status, 'backoff');
    assert.equal(send.calls.length, 1);
  }
});

test('row 15: a no-plan 403 waits a day with no reply, exits 1, and says nothing of the body', async (t) => {
  const f = await directFixture(t);
  const send = endpoint(403, { error: { details: { error_code: 'oauth_not_allowed_for_organization' }, message: 'body-text-never-echoed' } });
  const { code, answer } = await f.read(send);
  assert.equal(answer.status, 'no-plan');
  assert.equal(code, 1);
  assert.equal(answer.spent, false);
  assert.equal(f.replies.count, 0);
  assert.equal(f.state().until, f.start + DAY);
  assert.equal(f.state().noPlanUntil, f.start + DAY);
  assert.equal(JSON.stringify(answer).includes('body-text-never-echoed'), false);
  assert.equal(JSON.stringify(answer).includes('oauth_not_allowed'), false);
});

test('rows 13, 16 and 18: an answer the read cannot use falls back to one reply and leaves the endpoint for 30 minutes', async (t) => {
  const resets = new Date(Date.now() + 3600000).toISOString();
  for (const [row, status, body] of [
    ['13 changed shape', 200, 'not json'],
    ['13 utilization 150', 200, { five_hour: { utilization: 150, resets_at: resets } }],
    ['13 utilization -1', 200, { five_hour: { utilization: -1, resets_at: resets } }],
    ['16 another 403', 403, { error: { details: { error_code: 'permission_error' }, message: 'body-text-never-echoed' } }],
    ['16 a 401', 401, 'body-text-never-echoed'],
    ['18 a redirect', 302, ''],
    ['18 a 500', 500, 'body-text-never-echoed'],
  ]) {
    const f = await directFixture(t);
    const send = endpoint(status, body);
    const { code, answer } = await f.read(send);
    assert.equal(answer.status, 'refreshed', row);
    assert.equal(answer.source, 'reply', row);
    assert.equal(answer.spent, true, row);
    assert.equal(code, 0);
    assert.equal(f.replies.count, 1, `${row}: exactly one reply`);
    assert.equal(f.state().directUntil, f.start + 30 * MINUTE, row);
    assert.equal(f.state().lastDirectAt, f.start, `${row}: the request counts toward the floor`);
    assert.equal(JSON.stringify(answer).includes('body-text-never-echoed'), false, row);
  }
});

test('row 9: while directUntil or keychainUntil lies ahead the reply is taken and nothing is asked', async (t) => {
  for (const field of ['directUntil', 'keychainUntil']) {
    const f = await directFixture(t);
    await writeFile(usageFile(f.key, f.home), JSON.stringify({ [field]: f.start + MINUTE }), { mode: 0o600 });
    let reads = 0;
    const send = endpoint(200, usageBody());
    const { answer } = await f.read(send, { keychain: async () => { reads += 1; return { password: savedLogin() }; } });
    assert.equal(answer.source, 'reply', field);
    assert.equal(send.calls.length, 0, `${field}: no request`);
    assert.equal(reads, 0, `${field}: no keychain read`);
    assert.equal(f.replies.count, 1);
  }
});

test('row 17: another 4xx backs off 30 minutes with no reply, and a second call answers backoff with no request', async (t) => {
  const f = await directFixture(t);
  const send = endpoint(404, 'body-text-never-echoed');
  const { code, answer } = await f.read(send);
  assert.equal(answer.status, 'failed');
  assert.equal(code, 1);
  assert.equal(answer.spent, false);
  assert.equal(f.replies.count, 0);
  assert.equal(f.state().until, f.start + 30 * MINUTE);
  f.clock.advance(29 * MINUTE);
  const again = await f.read(send);
  assert.equal(again.answer.status, 'backoff');
  assert.equal(again.code, 0);
  assert.equal(send.calls.length, 1);
});

test('row 19: no answer at all fails with no reply, and counts toward the floor', async (t) => {
  const f = await directFixture(t);
  const send = async () => { send.calls += 1; throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); };
  send.calls = 0;
  const { code, answer } = await f.read(send);
  assert.equal(answer.status, 'failed');
  assert.equal(code, 1);
  assert.equal(answer.spent, false);
  assert.equal(f.replies.count, 0, 'a reply would fail the same way');
  assert.equal(f.state().lastDirectAt, f.start);
});

// Without a proxy a network that is reached only through one answers the direct read nothing, and Claude Code reaches
// it through the proxy, which must never see the token: with a proxy set the reply reads the account, nothing is sent,
// and no floor is bought that would hold the next caller back.
test('row 19: with a proxy that applies to the endpoint the login is never read or sent, and the reply reads the account', async (t) => {
  for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const f = await directFixture(t, { [name]: 'http://127.0.0.1:9' });
    let reads = 0;
    const send = endpoint(200, usageBody());
    const { code, answer } = await f.read(send, { keychain: async () => { reads += 1; return { password: savedLogin() }; } });
    assert.equal(answer.status, 'refreshed', name);
    assert.equal(answer.source, 'reply', name);
    assert.equal(code, 0);
    assert.equal(send.calls.length, 0, `${name}: no request`);
    assert.equal(reads, 0, `${name}: no login read`);
    assert.equal(f.replies.count, 1, `${name}: one reply`);
    assert.match(answer.fallback, new RegExp(`^${name} is set`, 'u'));
    assert.equal(existsSync(usageFile(f.key, f.home)), false, `${name}: no floor recorded`);
  }
});

// Only a proxy Claude Code itself would use for api.anthropic.com moves the read to the reply: ALL_PROXY is none of its
// variables, and a NO_PROXY entry covering the host lifts the proxy, so the free read is kept for both.
test('row 19: ALL_PROXY alone, or a proxy NO_PROXY lifts for the host, keeps the free direct read', async (t) => {
  const lifted = ['api.anthropic.com', '.anthropic.com', 'anthropic.com', '*.anthropic.com', '*', 'api.anthropic.com:443', 'example.org, anthropic.com', 'example.org anthropic.com'];
  const cases = [
    ['ALL_PROXY only', { ALL_PROXY: 'http://127.0.0.1:9', all_proxy: 'http://127.0.0.1:9' }],
    ...lifted.map((list) => [`HTTPS_PROXY with NO_PROXY=${list}`, { HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: list }]),
    ['HTTP_PROXY with no_proxy', { HTTP_PROXY: 'http://127.0.0.1:9', no_proxy: 'anthropic.com' }],
  ];
  for (const [label, vars] of cases) {
    const f = await directFixture(t, vars);
    const send = endpoint(200, usageBody(30));
    const { code, answer } = await f.read(send);
    assert.equal(code, 0, label);
    assert.equal(answer.source, 'usage', label);
    assert.equal(send.calls.length, 1, `${label}: one direct request`);
    assert.equal(f.replies.count, 0, `${label}: no reply`);
  }
});

test('row 19: a NO_PROXY that does not cover the host leaves the proxy, and the reply reads the account', async (t) => {
  for (const list of ['example.org', 'anthropic.co', 'notanthropic.com', 'api.anthropic.com:8443', '']) {
    const f = await directFixture(t, { HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: list });
    const send = endpoint(200, usageBody());
    const { answer } = await f.read(send);
    assert.equal(answer.source, 'reply', `NO_PROXY=${list}`);
    assert.equal(send.calls.length, 0, `NO_PROXY=${list}: no request`);
    assert.equal(f.replies.count, 1, `NO_PROXY=${list}: one reply`);
  }
});

// The waits on the direct read are the account's, shared by every profile, so the check that the login's store is the
// account file's own profile is made before a reply as well as before a request. A relative profile folder names
// another profile in the reply's own folder than in the caller's, so it is refused before either.
test('a login store of another profile, or a relative profile folder, answers unavailable before any reply', async (t) => {
  for (const [name, vars, reason] of [
    ['another store, keychain wait', { CLAUDE_SECURESTORAGE_CONFIG_DIR: 'other' }, 'credential store differs from account file'],
    ['another store, direct wait', { CLAUDE_SECURESTORAGE_CONFIG_DIR: 'other' }, 'credential store differs from account file'],
    ['relative config folder', { CLAUDE_CONFIG_DIR: 'relative' }, 'CLAUDE_CONFIG_DIR is not an absolute path'],
  ]) {
    const f = await directFixture(t);
    const profile = join(f.home, '.claude');
    if (vars.CLAUDE_SECURESTORAGE_CONFIG_DIR) await mkdir(join(f.home, 'other'));
    Object.assign(f.env, vars.CLAUDE_SECURESTORAGE_CONFIG_DIR ? { CLAUDE_SECURESTORAGE_CONFIG_DIR: join(f.home, 'other') } : {},
      vars.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: relative(process.cwd(), profile) } : {});
    const field = name.includes('keychain') ? 'keychainUntil' : 'directUntil';
    await writeFile(usageFile(f.key, f.home), JSON.stringify({ [field]: f.start + MINUTE }), { mode: 0o600 });
    const send = endpoint(200, usageBody());
    const { code, answer } = await f.read(send);
    assert.equal(answer.status, 'unavailable', name);
    assert.equal(answer.reason, reason, name);
    assert.equal(code, 1);
    assert.equal(f.replies.count + send.calls.length, 0, `${name}: no reply and no request`);
  }
});

// Two callers judge one lock stale at once: the first to move it aside takes it over, and the second then moves the
// first's new lock aside, finds it is no stale one, and puts it back rather than removing it.
test('of two callers taking over one stale lock, only one holds it, and the other answers busy', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'limits-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const lock = join(dir, 'anthropic-refresh.lock');
  await writeFile(lock, JSON.stringify({ pid: DEAD_PID, host: hostname(), token: 'dead', at: Date.now() }), { mode: 0o600 });
  let first;
  const second = takeLock(lock, Date.now(), { staleMs: 180000, judged: () => { first = takeLock(lock, Date.now(), { staleMs: 180000 }); } });
  assert.ok(first.token, 'the first takes the stale lock over');
  assert.equal(second.status, 'busy', 'the second finds the first`s lock');
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, first.token, 'the first`s lock is the one in place');
  assert.deepEqual(readdirSync(dir), ['anthropic-refresh.lock'], 'nothing left aside');
  releaseLock(lock, 'a-caller-whose-lock-was-taken-over');
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, first.token, 'a release by another token leaves it');
  assert.deepEqual(readdirSync(dir), ['anthropic-refresh.lock']);
  releaseLock(lock, first.token);
  assert.deepEqual(readdirSync(dir), [], 'its holder`s release removes it');
});

test('row 20: an account that changed during the read discards the answer and writes nothing', async (t) => {
  const f = await directFixture(t);
  const profile = join(f.home, '.claude');
  const before = readFileSync(f.reading, 'utf8');
  const send = async (url, options) => {
    signIn(profile, OTHER_ACCOUNT);
    return endpoint(200, usageBody(77))(url, options);
  };
  const { code, answer } = await f.read(send);
  assert.equal(answer.status, 'unavailable');
  assert.equal(answer.reason, 'account changed');
  assert.equal(code, 1);
  assert.equal(f.replies.count, 0);
  assert.equal(readFileSync(f.reading, 'utf8'), before, 'the first account`s reading is as it was');
  assert.equal(existsSync(usageFile(f.key, f.home)), false, 'no state for the first account');
  assert.equal(existsSync(usageFile(signIn(profile, OTHER_ACCOUNT), f.home)), false, 'nor for the second');
  assert.equal(existsSync(file('anthropic', f.home, signIn(profile, OTHER_ACCOUNT))), false, 'and no reading under the second');
});

test('row 10: a keychain failure other than no item waits a day on the keychain, and no item waits on nothing', async (t) => {
  const failing = (fields) => (entry) => keychainPassword(entry, { exec: () => { throw Object.assign(new Error('Command failed'), { stdout: TOKEN, ...fields }); } });
  for (const [name, keychain, until, reason] of [
    ['exit 51', failing({ status: 51 }), DAY, /keychain read failed \(exit 51\)/u],
    ['a timeout', failing({ code: 'ETIMEDOUT' }), DAY, /keychain read timed out/u],
    ['exit 44', failing({ status: 44 }), 0, /no login is saved/u],
  ]) {
    const f = await directFixture(t);
    const send = endpoint(200, usageBody());
    const { answer } = await f.read(send, { keychain });
    assert.equal(answer.source, 'reply', name);
    assert.equal(f.replies.count, 1, `${name}: the reply is the fallback`);
    assert.equal(send.calls.length, 0, `${name}: no request without a login`);
    assert.match(answer.fallback, reason, name);
    const keychainUntil = existsSync(usageFile(f.key, f.home)) ? f.state().keychainUntil : 0;
    assert.equal(keychainUntil, until && f.start + until, name);
  }
});

test('a setup-token or an expired login is never sent, and the reply is the fallback', async (t) => {
  for (const fields of [{ refreshToken: undefined, scopes: ['user:inference'] }, { expiresAt: Date.now() - 1000 }]) {
    const f = await directFixture(t);
    const send = endpoint(200, usageBody());
    const { answer } = await f.read(send, { keychain: async () => ({ password: savedLogin(fields) }) });
    assert.equal(send.calls.length, 0, JSON.stringify(fields));
    assert.equal(answer.source, 'reply');
  }
});

// A login in the environment or the settings is one the run would bill and the saved token may not answer for. It is
// checked after `fresh`, so a fresh reading is fresh whatever the environment holds.
test('rule 5a: a login variable answers unavailable before any request or reply, and only once the reading is stale', async (t) => {
  for (const name of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) {
    const value = 'fake-override-not-real-0004';
    const f = await directFixture(t, { [name]: value });
    const send = endpoint(200, usageBody());
    const { code, answer } = await f.read(send);
    assert.equal(answer.status, 'unavailable', name);
    assert.equal(code, 1);
    assert.equal(answer.reason.includes(name) && answer.reason.includes('environment'), true, answer.reason);
    assert.equal(answer.reason.includes(value), false, 'never the value');
    assert.equal(send.calls.length + f.replies.count, 0, `${name}: nothing sent, nothing run`);

    const g = await directFixture(t);
    await writeFile(join(g.home, '.claude', 'settings.json'), JSON.stringify({ env: { [name]: value } }));
    const inSettings = await g.read(send);
    assert.equal(inSettings.answer.status, 'unavailable');
    assert.match(inSettings.answer.reason, new RegExp(`${name} is set in settings.json`, 'u'));
    assert.equal(send.calls.length + g.replies.count, 0);
  }
  const fresh = await directFixture(t, { ANTHROPIC_API_KEY: 'fake-key-not-real-0005' });
  await fresh.newer();
  const answered = await fresh.read(endpoint(200, usageBody()), { clock: Date.now });
  assert.equal(answered.answer.status, 'fresh', 'a fresh reading is fresh whatever the environment holds');
  assert.equal(answered.code, 0);
});

test('settings.json: a link to a key is followed; one that cannot be read blocks the reply and the direct read', async (t) => {
  const f = await directFixture(t);
  const target = join(f.home, 'dotfiles-settings.json');
  await writeFile(target, JSON.stringify({ env: { ANTHROPIC_API_KEY: 'fake-key-not-real-0005' } }));
  await symlink(target, join(f.home, '.claude', 'settings.json'));
  assert.equal((await f.read(endpoint(200, usageBody()))).answer.status, 'unavailable', 'the link is followed');

  await writeFile(target, '{ not json');
  const refusedLogin = await f.read(endpoint(401, ''));
  assert.equal(refusedLogin.answer.status, 'unavailable');
  assert.equal(refusedLogin.answer.reason, 'settings.json cannot be read');
  assert.equal(f.replies.count, 0, 'no reply under settings it cannot read');

  // A settings.json that cannot be read may set a proxy, so the login is neither read nor sent: fail closed.
  const g = await directFixture(t);
  await writeFile(join(g.home, '.claude', 'settings.json'), '{ not json');
  let reads = 0;
  const send = endpoint(200, usageBody());
  const blocked = await g.read(send, { keychain: async () => { reads += 1; return { password: savedLogin() }; } });
  assert.equal(blocked.answer.status, 'unavailable');
  assert.equal(blocked.answer.reason, 'settings.json cannot be read');
  assert.match(blocked.answer.fallback, /^settings\.json cannot be read, so a proxy/u);
  assert.equal(send.calls.length, 0, 'no direct request');
  assert.equal(reads, 0, 'no login read');
  assert.equal(g.replies.count, 0, 'no reply');
});

// Claude Code writes settings.json's `env` over its own environment, so a proxy set there is one it uses, and a NO_PROXY
// there lifts one the shell exported (code.claude.com/docs/en/env-vars#precedence).
test('row 19: a proxy set only in settings.json\'s env sends the refresh to the reply, and the login is never read', async (t) => {
  for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const f = await directFixture(t);
    await writeFile(join(f.home, '.claude', 'settings.json'), JSON.stringify({ env: { [name]: 'http://127.0.0.1:9' } }));
    let reads = 0;
    const send = endpoint(200, usageBody());
    const { answer } = await f.read(send, { keychain: async () => { reads += 1; return { password: savedLogin() }; } });
    assert.equal(answer.source, 'reply', name);
    assert.equal(send.calls.length, 0, `${name}: no request`);
    assert.equal(reads, 0, `${name}: no login read`);
    assert.match(answer.fallback, new RegExp(`^${name} is set`, 'u'));
  }
  // An `env` block that names no proxy variable leaves the shell's proxy in force.
  const g = await directFixture(t, { HTTPS_PROXY: 'http://127.0.0.1:9' });
  await writeFile(join(g.home, '.claude', 'settings.json'), JSON.stringify({ env: { DISABLE_AUTO_COMPACT: '1' } }));
  const send = endpoint(200, usageBody());
  assert.equal((await g.read(send)).answer.source, 'reply', 'the shell proxy stands beside an unrelated settings env');
  assert.equal(send.calls.length, 0, 'no request');
});

test('row 19: a NO_PROXY in settings.json\'s env lifts a proxy the environment sets, and the free read is kept', async (t) => {
  for (const name of ['NO_PROXY', 'no_proxy']) {
    const f = await directFixture(t, { HTTPS_PROXY: 'http://127.0.0.1:9' });
    await writeFile(join(f.home, '.claude', 'settings.json'), JSON.stringify({ env: { [name]: 'anthropic.com' } }));
    const send = endpoint(200, usageBody(30));
    const { answer } = await f.read(send);
    assert.equal(answer.source, 'usage', name);
    assert.equal(send.calls.length, 1, `${name}: one direct request`);
    assert.equal(f.replies.count, 0, `${name}: no reply`);
  }
  // An empty string there cancels the shell's proxy, as it does in Claude Code.
  const g = await directFixture(t, { HTTPS_PROXY: 'http://127.0.0.1:9' });
  await writeFile(join(g.home, '.claude', 'settings.json'), JSON.stringify({ env: { HTTPS_PROXY: '' } }));
  const send = endpoint(200, usageBody(30));
  assert.equal((await g.read(send)).answer.source, 'usage', 'an empty HTTPS_PROXY in settings cancels the shell one');
});

// Claude Code's managed settings, in a folder and preferences files of the test's own: `managed-settings.json`, the
// `managed-settings.d/` folder (a name ending in `/` is a folder), and the macOS managed preferences, which are only
// looked for. A machine with any of them runs nothing: no login is read or sent, and no reply is spent.
async function managedFixture(t, files, plists = []) {
  const f = await directFixture(t);
  const dir = join(f.home, 'managed');
  await mkdir(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    await mkdir(join(dir, name.endsWith('/') ? name : join(name, '..')), { recursive: true });
    if (!name.endsWith('/')) await writeFile(join(dir, name), body);
  }
  for (const name of plists) {
    await mkdir(join(f.home, 'Managed Preferences', name, '..'), { recursive: true });
    await writeFile(join(f.home, 'Managed Preferences', name), 'plist');
  }
  const all = [join(f.home, 'Managed Preferences', 'com.anthropic.claudecode.plist'), join(f.home, 'Managed Preferences', 'user', 'com.anthropic.claudecode.plist')];
  let reads = 0;
  const send = endpoint(200, usageBody(30));
  const keychain = async () => { reads += 1; return { password: savedLogin() }; };
  const read = async () => ({ ...(await f.read(send, { managedSources: { dir, plists: all }, keychain })), reads, sent: send.calls.length });
  return { ...f, dir, read };
}

const MANAGED = 'Claude Code\'s managed settings are in use, so aidrian neither sends the saved login nor spends a reply; set claudeLimits: false to stop the cockpit asking';

test('managed settings in use, or not ruled out: unavailable, and no login is read, nothing is sent, no reply runs', async (t) => {
  const cases = [
    [{ 'managed-settings.json': '{}' }, []],
    [{ 'managed-settings.d/': null }, []],
    [{}, ['com.anthropic.claudecode.plist']],
    [{}, ['user/com.anthropic.claudecode.plist']],
  ];
  for (const [files, plists] of cases) {
    const label = JSON.stringify([Object.keys(files), plists]);
    const f = await managedFixture(t, files, plists);
    const { answer, reads, sent } = await f.read();
    assert.deepEqual([answer.status, answer.spent, answer.reason], ['unavailable', false, MANAGED], label);
    assert.equal(reads + sent + f.replies.count, 0, `${label}: no login read, nothing sent, no reply`);
  }
  // A managed folder that cannot be searched fails the look with EACCES: it cannot tell, so it counts as managed.
  if (process.getuid?.() === 0) return;
  const f = await managedFixture(t, {});
  await chmod(f.dir, 0o000);
  const { answer, reads, sent } = await f.read().finally(() => chmod(f.dir, 0o700));
  assert.deepEqual([answer.status, answer.reason], ['unavailable', MANAGED], 'an lstat error');
  assert.equal(reads + sent + f.replies.count, 0, 'an lstat error: nothing runs');
});

test('no managed settings: an empty or missing managed folder and no managed preferences keep the free read', async (t) => {
  const empty = await managedFixture(t, {});
  const a = await empty.read();
  assert.equal(a.answer.source, 'usage');
  assert.equal(a.sent, 1);
  assert.equal(empty.replies.count, 0);
  const f = await directFixture(t);
  const send = endpoint(200, usageBody(30));
  // A file where the managed folder should be is ENOTDIR for what is under it: not there.
  await writeFile(join(f.home, 'not-a-folder'), '');
  const missing = { dir: join(f.home, 'not-a-folder'), plists: [join(f.home, 'no-such-folder', 'com.anthropic.claudecode.plist')] };
  assert.equal((await f.read(send, { managedSources: missing })).answer.source, 'usage', 'no managed settings');
  assert.equal(send.calls.length, 1);
});

test('a cloud-provider switch in the environment or settings.json\'s env: unavailable, and nothing is read, sent or run', async (t) => {
  for (const name of ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) {
    for (const where of ['the environment', 'settings.json\'s env']) {
      const f = await directFixture(t, where === 'the environment' ? { [name]: '1' } : {});
      if (where !== 'the environment') await writeFile(join(f.home, '.claude', 'settings.json'), JSON.stringify({ env: { [name]: '1' } }));
      let reads = 0;
      const send = endpoint(200, usageBody(30));
      const { answer } = await f.read(send, { keychain: async () => { reads += 1; return { password: savedLogin() }; } });
      const label = `${name} in ${where}`;
      assert.deepEqual([answer.status, answer.spent, answer.reason], ['unavailable', false, `${name} is set in ${where}: that login answers no subscription window`], label);
      assert.equal(reads + send.calls.length + f.replies.count, 0, `${label}: nothing read, sent or run`);
    }
  }
});

test('the saved login never reaches stdout, stderr, a state file or a reading', async (t) => {
  const f = await directFixture(t);
  const written = [];
  const error = console.error;
  console.error = (...args) => written.push(args.join(' '));
  try {
    await f.read(endpoint(200, usageBody()));
    f.clock.advance(11 * MINUTE);
    await f.read(endpoint(401, 'x'));
    f.clock.advance(61 * MINUTE);
    await f.read(endpoint(200, usageBody()), { keychain: (entry) => keychainPassword(entry, { exec: () => { throw Object.assign(new Error(`Command failed\n${TOKEN}`), { status: 51, stdout: TOKEN, stderr: REFRESH }); } }) });
  } finally {
    console.error = error;
  }
  const printed = JSON.stringify(written);
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else files.push(readFileSync(full, 'utf8'));
    }
  };
  walk(f.home);
  for (const hidden of [TOKEN, REFRESH]) {
    assert.equal(printed.includes(hidden), false, 'stderr');
    assert.equal(files.some((text) => text.includes(hidden)), false, `no file under the home holds ${hidden}`);
  }
  assert.deepEqual(refused, [], 'no real keychain or network was reached');
});

test('state values that are not finite, or lie more than a day ahead, read as 0, and show says the state is unreadable', async (t) => {
  const f = await directFixture(t);
  const now = Date.now();
  await writeFile(usageFile(f.key, f.home), JSON.stringify({ until: now + DAY + 60000, lastDirectAt: 'soon', noPlanUntil: null, fallbackUntil: now + 1000 }), { mode: 0o600 });
  const state = usageState(f.key, now, f.home);
  assert.equal(state.until, 0);
  assert.equal(state.lastDirectAt, 0);
  assert.equal(state.noPlanUntil, 0);
  assert.equal(state.fallbackUntil, now + 1000);
  assert.equal(state.unreadable, true);
  const shownAnswer = await f.refresh({}, ['show']);
  assert.equal(shownAnswer.answer.state, 'state unreadable');
  await writeFile(usageFile(f.key, f.home), JSON.stringify({ until: now + 1000 }), { mode: 0o600 });
  assert.equal(usageState(f.key, now, f.home).unreadable, false);
  assert.equal((await f.refresh({}, ['show'])).answer.state, undefined);
});

// Claude Code's usage schema allows a window of null utilization: that window has nothing to show, so an answer of
// only such windows is row 12's none, not a changed shape, and buys no reply.
test('a 200 whose windows have null utilization answers none, writes lastDirectAt, runs nothing, and the floor then holds', async (t) => {
  const f = await directFixture(t);
  const send = endpoint(200, { five_hour: { utilization: null, resets_at: null }, seven_day: { utilization: null, resets_at: new Date(Date.now() + DAY).toISOString() } });
  const { code, answer } = await f.read(send);
  assert.equal(answer.status, 'none');
  assert.equal(code, 0);
  assert.equal(f.replies.count, 0, 'no reply');
  assert.equal(f.state().lastDirectAt, f.start);
  assert.equal(f.state().directUntil, 0, 'no wait on the endpoint: it answered');
  f.clock.advance(599000);
  assert.equal((await f.read(send)).answer.status, 'floor');
  assert.equal(send.calls.length, 1);
});

// A reading that cannot be written, as on a full disk, is answered rather than thrown, and the request still counts.
test('a reading the exchange cannot write answers failed with its code, and lastDirectAt is still recorded', async (t) => {
  const f = await directFixture(t);
  const publishReading = async () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); };
  const { code, answer } = await f.read(endpoint(200, usageBody()), { publishReading });
  assert.equal(answer.status, 'failed');
  assert.equal(answer.reason, 'the reading could not be written: ENOSPC');
  assert.equal(answer.spent, false);
  assert.equal(code, 1);
  assert.equal(f.replies.count, 0);
  assert.equal(f.state().lastDirectAt, f.start);
});

// Windows that stand and a publish that wrote nothing, as a cache folder that is not this user's plain folder or a
// window that reset before the write make it: the reading was refused, not absent, so the answer is no `none`.
test('windows that stand and a publish that wrote nothing answer failed, not none, and lastDirectAt is still recorded', async (t) => {
  const f = await directFixture(t);
  const publishReading = async () => false;
  const { code, answer } = await f.read(endpoint(200, usageBody()), { publishReading });
  assert.equal(answer.status, 'failed');
  assert.match(answer.reason, /^the reading was not written/u);
  assert.equal(answer.spent, false);
  assert.equal(code, 1);
  assert.equal(f.replies.count, 0, 'no reply');
  assert.equal(f.state().lastDirectAt, f.start);
});

// publish judges the windows last at its rename, so the answer is built from what it wrote: a five-hour window that
// resets as the reading is written is not printed as though it stood.
test('the direct answer shows the windows publish wrote, not the ones measured before it', async (t) => {
  const f = await directFixture(t);
  let later = null;
  const publishReading = (source, values, at, home, key) => publishKeyed(source, values, at, home, key, {
    clock: () => later ?? Date.now(),
    step: (name) => { if (name === 'written') later = Date.now() + 3600000 + 1000; },
  });
  const { code, answer } = await f.read(endpoint(200, usageBody()), { publishReading });
  assert.equal(code, 0);
  assert.equal(answer.status, 'refreshed');
  assert.deepEqual(answer.windows, [{ kind: 'seven_day', percent: 55 }], 'the five-hour window reset at the rename');
});

// A switcher can write the keychain before `.claude.json`: a login read while the account changes answers for another
// account, so it is never sent.
test('an account that changed while the login was read is never sent for, and nothing is written', async (t) => {
  const f = await directFixture(t);
  const profile = join(f.home, '.claude');
  const send = endpoint(200, usageBody());
  const keychain = async () => {
    signIn(profile, OTHER_ACCOUNT);
    return { password: savedLogin() };
  };
  const { code, answer } = await f.read(send, { keychain });
  assert.equal(answer.status, 'unavailable');
  assert.equal(answer.reason, 'account changed');
  assert.equal(code, 1);
  assert.equal(send.calls.length, 0, 'no request');
  assert.equal(f.replies.count, 0);
  assert.equal(existsSync(usageFile(f.key, f.home)), false);
  assert.equal(existsSync(usageFile(signIn(profile, OTHER_ACCOUNT), f.home)), false);
});

// The opt-out is written once, under its own heading in the OpenCode guide, and every other mention points there. Each
// copy of it that was restated elsewhere drifted from the code one review round after another, so a restatement now
// fails here rather than in review, and the one paragraph has to keep naming each thing that has to stop.
const OPT_OUT_ANCHOR = '#turning-the-claude-reading-off';
const OPT_OUT = [
  /`claudeLimits: false`?[^.]*?\b(stops?|avoids?|turns?|takes|removes|keeps?)\b/,
  /only with `claudeLimits`/,
  /no `refresh` run by hand/,
  /not running `refresh` by hand/,
];
const sentences = (text) => text.split(/\n\s*\n/).flatMap((block) => block.replace(/\s*\n\s*/g, ' ').split(/(?<=\.)\s+/));

test('the Claude reading opt-out is stated once in the OpenCode guide, and every other mention links to it', () => {
  const root = join(import.meta.dirname, '..');
  const guide = readFileSync(join(root, 'docs/providers/opencode.md'), 'utf8');
  const heading = '#### Turning the Claude reading off\n';
  const start = guide.indexOf(heading);
  assert.notEqual(start, -1, 'the guide has the opt-out heading');
  const next = guide.slice(start + heading.length).search(/^#{1,4} /m);
  assert.notEqual(next, -1, 'a heading follows the opt-out paragraph');
  const canonical = guide.slice(start + heading.length, start + heading.length + next);
  for (const needed of ['stops the cockpit starting new refreshes', 'does not cancel a refresh already running', 'run by hand', 'on a schedule such as a timer or cron', 'no refresh still running', 'saved login', 'nor spend a reply', 'aidrian\'s share']) {
    assert.ok(canonical.replace(/\s+/g, ' ').includes(needed), `the opt-out paragraph names: ${needed}`);
  }
  const outside = {
    'docs/providers/opencode.md': guide.slice(0, start) + guide.slice(start + heading.length + next),
    'plugins/aidrian-claude-mod/README.md': readFileSync(join(root, 'plugins/aidrian-claude-mod/README.md'), 'utf8'),
  };
  const restated = Object.entries(outside).flatMap(([name, text]) => sentences(text)
    .filter((sentence) => OPT_OUT.some((pattern) => pattern.test(sentence)) && !sentence.includes(OPT_OUT_ANCHOR))
    .map((sentence) => `${name}: ${sentence}`));
  assert.deepEqual(restated, [], 'an opt-out stated outside its paragraph links to it instead');
  assert.ok(outside['plugins/aidrian-claude-mod/README.md'].includes(`../../docs/providers/opencode.md${OPT_OUT_ANCHOR}`), 'the mod README links to the paragraph');
});
