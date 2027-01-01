import '../scripts/test-state.mjs';
import './claude-usage-guard.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { delimiter, join, relative } from 'node:path';
import { hostname, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { exchange, file, last, legacyRecent, publish, recent, usageFile, usageState, windows } from '../plugins/aidrian/lib/subscription-cache.mjs';
import { ACCOUNT, OTHER_ACCOUNT, signIn } from './claude-account-fixture.mjs';
import { ownOnlyFolder, readOwnSmall } from '../plugins/aidrian/lib/fs.mjs';
import { ageLabel, claudeAttempt, claudeEnabled, LEGACY_LINE, limitRefresh, NO_PLAN_LINE, refreshClaude, codexWindows, countdown, eligibleSources, findCodex, mergeGroups, providerGroups, readingLabel, readingState, providerUsage, refreshDue, sessionUsage, subscriptions, usageLabel, usageThresholds, windowLabel } from '../plugins/aidrian-opencode-mod/subscriptions.mjs';
import { meter, meterTones } from '../plugins/aidrian-opencode-mod/meter.mjs';

// Two account keys, as accountKey makes them, for the cases that need no .claude.json behind them.
const KEY_A = '0123456789abcdef';
const KEY_B = 'fedcba9876543210';

test('Codex windows are identified by duration even on weekly-only plans', () => {
  const primary = { windowDurationMins: 10080, usedPercent: 0, resetsAt: 3000 };
  const secondary = { ...primary, windowDurationMins: 300, usedPercent: 85 };
  assert.deepEqual(codexWindows({ rateLimits: { primary } }, 1), [{ kind: 'seven_day', percent: 0, resetsAt: 3000000 }]);
  const result = codexWindows({ rateLimitsByLimitId: { codex: { primary, secondary } } }, 1);
  assert.deepEqual(result.map(w => w.kind), ['seven_day', 'five_hour']);
  assert.deepEqual(codexWindows({ rateLimits: { primary: { ...primary, windowDurationMins: 60 } } }, 1), []);
  assert.deepEqual([39, 40, 60, 85].map(p => meter(p, usageThresholds).level), [0, 1, 2, 3]);
  assert.equal(countdown(3600001), '1h01m');
  assert.equal(countdown(90000000), '1d1h');
});

test('show only the applicable window with a distinct icon, including weekly-only secondary slots', () => {
  const labels = result => codexWindows({ rateLimits: result }, 1).map(w => windowLabel(w.kind));
  const sample = { usedPercent: 60, resetsAt: 3000 };
  assert.deepEqual(labels({ secondary: { ...sample, windowDurationMins: 10080 } }), ['📅 7d']);
  assert.deepEqual(labels({ primary: { ...sample, windowDurationMins: 300 } }), ['⏳ 5h']);
  assert.deepEqual(labels({}), []);
});

test('provider usage keeps its risk colour from fresh to stale to fresh, with freshness stated separately', () => {
  const at = 1700000000000;
  const limits = [{ kind: 'seven_day', percent: 70, resetsAt: at + 86400000, at }];
  const tone = percent => meterTones(meter(percent, usageThresholds).level);
  assert.deepEqual([0, 39, 40, 59, 60, 69, 84, 85, 100].map(percent => tone(percent).filled),
    ['success', 'success', 'warning', 'warning', 'orange', 'orange', 'orange', 'error', 'error']);
  const shown = now => providerGroups({
    usage: [], groups: [{ id: 'anthropic', name: 'Anthropic · Claude', limits }],
    providers: [], options: { shareLimits: true }, showEmpty: false, loaded: true, now,
  })[0];
  const fresh = shown(at + 599999);
  assert.equal(fresh.age, undefined);
  assert.equal(fresh.stale, false);
  assert.deepEqual(tone(fresh.limits[0].percent), { filled: 'orange', label: 'orange', empty: 'muted' });
  const stale = shown(at + 600000);
  assert.equal(stale.age, '10m');
  assert.equal(readingLabel(stale.age, stale.stale), 'Stale · last measured 10m ago');
  assert.equal(readingLabel('1m', false), 'Last measured 1m ago', 'a freshly expired window is not stale');
  assert.equal(stale.stale, true);
  assert.deepEqual(tone(stale.limits[0].percent), { filled: 'orange', label: 'orange', empty: 'muted' });
  const older = shown(at + 37 * 60000);
  assert.equal(readingLabel(older.age, older.stale), 'Stale · last measured 37m ago');
  assert.deepEqual(tone(older.limits[0].percent), tone(fresh.limits[0].percent));
  assert.equal(limits[0].at, at, 'display ageing never renews the measurement');
  const expired = shown(at + 86400000);
  assert.deepEqual(expired.limits, []);
  assert.equal(readingLabel(expired.age, expired.stale), 'Stale · last measured 1d ago');
  // Only a new source measurement makes the same utilization fresh again.
  limits[0].at = at + 600000;
  const refreshed = shown(at + 600001);
  assert.equal(refreshed.stale, false);
  assert.equal(refreshed.age, undefined);
  assert.deepEqual(tone(refreshed.limits[0].percent), { filled: 'orange', label: 'orange', empty: 'muted' });
  assert.deepEqual(tone(10), { filled: 'success', label: 'base', empty: 'muted' });
  assert.deepEqual(meterTones(meter(69).level), { filled: 'orange', label: 'orange', empty: 'muted' },
    'context gauges retain their separate 20/40/70 thresholds');
  assert.equal(meterTones(meter(70).level).filled, 'error');
  assert.equal(tone(70).filled, 'orange');
});

test('disabled sources do no work and unavailable providers leave Go visible', async () => {
  const signal = new AbortController().signal;
  let calls = 0;
  const go = async () => {
    calls++;
    return { rolling: { percent: 23, resetsAt: Date.now() + 60000 } };
  };
  assert.deepEqual(await subscriptions({ goLimits: false }, go, signal, ['deepseek']), []);
  assert.equal(calls, 0);
  const groups = await subscriptions({ codexBinary: 'relative', goLimits: true }, go, signal, ['openai', 'opencode-go']);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].limits[0].kind, 'five_hour');
});

test('Codex discovery skips directories, project executables and symlinks into the project', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-path-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const [project, cwd, fake, link, good] = ['project', 'project/nested', 'fake', 'link', 'good'].map(part => join(dir, part));
  for (const path of [project, cwd, fake, link, good]) await mkdir(path);
  await writeFile(join(project, '.git'), 'worktree marker');
  await mkdir(join(fake, 'codex'));
  await writeFile(join(project, 'codex'), '', { mode: 0o700 });
  await symlink(join(project, 'codex'), join(link, 'codex'));
  await writeFile(join(good, 'codex'), '', { mode: 0o700 });
  const unsafe = [fake, project, link];
  assert.equal(await findCodex(unsafe.join(delimiter), cwd), undefined);
  assert.equal(await findCodex([...unsafe, good].join(delimiter), cwd), await realpath(join(good, 'codex')));
});

test('provider totals distinguish missing measurements, zero counters and unpriced replies', () => {
  const reply = { type: 'assistant', model: { providerID: 'example' } };
  const zero = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
  // The totals keep every distinction for their readers; the label carries the spending alone.
  const row = (...values) => providerUsage(values.map(value => ({ ...reply, ...value })), {})[0];
  const label = (...values) => usageLabel(row(...values), false);
  assert.deepEqual(row({}), { id: 'example', tokens: null, cost: null });
  assert.equal(label({}), '');
  assert.deepEqual(row({ tokens: zero, cost: 0 }), { id: 'example', tokens: 0, cost: null });
  assert.equal(label({ tokens: zero, cost: 0 }), '', 'a counted reply nobody priced spends nothing to show');
  assert.deepEqual(row({ tokens: { input: 3 }, cost: 1 }), { id: 'example', tokens: null, cost: 1 });
  assert.equal(label({ tokens: { input: 3 }, cost: 1 }), '$1.0000 spent', 'incomplete counters never hide the spending');
  for (const input of [-1, 0.5, '2', Infinity, Number.MAX_SAFE_INTEGER]) {
    const invalid = { tokens: { ...zero, input, output: 1 }, cost: '1' };
    assert.deepEqual(row(invalid), { id: 'example', tokens: null, cost: null }, `input ${input}`);
    assert.equal(label(invalid), '');
  }
  const large = { tokens: { ...zero, input: Number.MAX_SAFE_INTEGER }, cost: Number.MAX_VALUE };
  assert.deepEqual(row(large, large, { tokens: zero, cost: 1 }), { id: 'example', tokens: null, cost: null },
    'both sums overflow, so neither total survives');
  assert.equal(label(large, large, { tokens: zero, cost: 1 }), '');
  assert.deepEqual(row({ tokens: zero, cost: 1 }, { tokens: zero, cost: 0 }),
    { id: 'example', tokens: 0, cost: 1, costPartial: true });
  assert.equal(label({ tokens: zero, cost: 1 }, { tokens: zero, cost: 0 }), '$1.0000 spent (partial)');
});

test('family totals mark incomplete measurements but not unused pins', () => {
  const reply = { type: 'assistant', model: { providerID: 'example' } };
  const measured = { ...reply, tokens: { input: 2, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } };
  const sessions = {
    root: () => 'root', family: () => ['child'], get: () => ({}),
    message: { list: id => id === 'root' ? [{ ...reply, cost: 1 }] : [measured] },
  };
  const options = { alwaysShowProviders: ['example'] };
  const total = () => sessionUsage(sessions, 'child', options, true)[0];
  const label = () => usageLabel(total());
  assert.deepEqual(total(), { id: 'example', tokens: 2, cost: 1, tokensPartial: true, costPartial: true });
  assert.equal(label(), '$1.0000 spent (partial)');
  sessions.message.list = id => id === 'root' ? [] : [{ ...measured, cost: 1 }];
  assert.deepEqual(total(), { id: 'example', tokens: 2, cost: 1 });
  assert.equal(label(), '$1.0000 spent');
  assert.deepEqual(sessionUsage(null, 'child', { enabled: false }, true), []);
});

test('active session providers accumulate measured tokens and cost; pins add no invented limits', () => {
  const reply = { type: 'assistant', model: { providerID: 'deepseek' }, cost: 0.003,
    tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 3, write: 1 } } };
  const messages = [reply, reply, { ...reply, id: 'cut', model: { providerID: 'openai' } }];
  const rows = providerUsage(messages, {}, 'cut');
  assert.deepEqual(rows, [{ id: 'deepseek', tokens: 40, cost: 0.006 }]);
  assert.equal(usageLabel(rows[0]), '$0.0060 spent');
  const pinned = providerUsage(messages, { alwaysShowProviders: ['deepseek', 'anthropic'] });
  assert.deepEqual(pinned.map(row => row.id), ['deepseek', 'openai', 'anthropic']);
  assert.equal(usageLabel(pinned[2]), 'No session usage');
  assert.equal(usageLabel(pinned[2], false), '');
  assert.equal(usageLabel(rows[0], false), '$0.0060 spent');
  assert.deepEqual(providerUsage([], { codexBinary: '/bin/example', alwaysShowProviders: true }).map(row => row.id), ['openai', 'opencode-go']);
});

test('a reading is dated in the coarsest unit that says it, and a refresh keeps what it cannot replace', () => {
  assert.deepEqual([0, 59_999, 60_000, 26 * 60_000, 3_599_999, 3_600_000, 86_399_999, 86_400_000, 8 * 86_400_000]
    .map(ageLabel), ['0m', '0m', '1m', '26m', '59m', '1h', '23h', '1d', '8d']);
  // A clock that moved back can date a reading in the future, which has no age to state.
  for (const ms of [-1, NaN, Infinity, undefined]) assert.equal(ageLabel(ms), undefined);

  const group = (id, percent) => ({ id, name: id, limits: [{ kind: 'seven_day', percent, resetsAt: 1, at: 1 }] });
  const previous = [group('openai', 42), group('anthropic', 52)];
  // Go answered, Codex did not: the reading Codex gave before stays, Anthropic's newer one wins.
  const merged = mergeGroups(previous, [group('opencode-go', 7), group('anthropic', 61)]);
  assert.deepEqual(merged.map(g => [g.id, g.limits[0].percent]),
    [['opencode-go', 7], ['anthropic', 61], ['openai', 42]]);
  assert.deepEqual(mergeGroups(previous, []).map(g => g.id), ['openai', 'anthropic'], 'a silent round keeps them all');
  assert.deepEqual(mergeGroups([], [group('openai', 1)]).map(g => g.id), ['openai']);
  assert.deepEqual(mergeGroups(previous, previous), previous, 'a repeated reading is kept once');

  // Which sources a refresh would read, the rule that also decides whose reading may be kept.
  const pinned = { alwaysShowProviders: true, shareLimits: true, codexBinary: '/bin/codex' };
  assert.deepEqual([...eligibleSources(pinned, ['openai', 'anthropic'])], ['openai', 'anthropic', 'opencode-go']);
  assert.deepEqual([...eligibleSources(pinned, [])], ['opencode-go'], 'a provider off the list is not read');
  assert.deepEqual([...eligibleSources({ ...pinned, shareLimits: false }, ['anthropic'])], ['opencode-go']);
  assert.deepEqual([...eligibleSources({ ...pinned, goLimits: false }, [])], []);
  assert.deepEqual([...eligibleSources({ ...pinned, enabled: false }, ['openai'])], []);
});

test('a reading is dated once it is stale, and at once when its last window has reset', () => {
  const now = Date.now();
  const window = (percent, at, resetsIn) => ({ kind: 'seven_day', percent, at, resetsAt: now + resetsIn });
  // Read a minute ago, reset still ahead: the meter stands on its own, with no age to explain it.
  const fresh = readingState([window(52, now - 60_000, 3600_000)], now);
  assert.equal(fresh.limits.length, 1);
  assert.deepEqual([fresh.stale, fresh.age], [false, undefined]);

  // Read half an hour ago: the meter stays and says when it was read.
  const old = readingState([window(52, now - 1800_000, 3600_000)], now);
  assert.equal(old.limits.length, 1);
  assert.deepEqual([old.stale, old.age], [true, '30m']);
  assert.deepEqual(readingState([window(52, now - 600_000, 3600_000)], now).age, '10m', 'the cut is ten minutes');
  assert.equal(readingState([window(52, now - 599_999, 3600_000)], now).age, undefined);

  // The last window resets a minute after a fresh reading: nothing is left to meter, so the age
  // carries the row at once rather than waiting for the staleness cut.
  const reset = readingState([window(52, now - 60_000, -1)], now);
  assert.deepEqual(reset.limits, []);
  assert.deepEqual([reset.stale, reset.age], [false, '1m']);
  // One window of two has reset: the live one still meters, and no age is owed yet.
  const partial = readingState([window(52, now - 60_000, -1), window(11, now - 60_000, 3600_000)], now);
  assert.deepEqual([partial.limits.length, partial.age], [1, undefined]);

  // A source that never answered has no windows and no age: its row says so in its own words.
  for (const empty of [[], undefined]) assert.deepEqual(readingState(empty, now), { limits: [], stale: false });
});

const at = 1700000000000;
const live = { kind: 'five_hour', percent: 42, resetsAt: at + 60000, at: at - 1000 };

function shown(limits, extra = {}) {
  return providerGroups({
    usage: [{ id: 'openai', tokens: 0, cost: 0.5 }],
    groups: limits ? [{ id: 'openai', name: 'OpenAI · Codex', limits }] : [],
    providers: [{ id: 'openai', name: 'OpenAI' }],
    options: { codexLimits: true }, showEmpty: true, loaded: true, now: at, ...extra,
  });
}

test('a provider row ages with its reading and never drops it, and only a silent source says it has none', () => {
  assert.deepEqual(shown([live]), [{
    name: 'OpenAI · Codex', usage: '$0.5000 spent', limits: [live], unavailable: false, stale: false, age: undefined,
  }]);
  // Each kind of expiry keeps the row: a stale reading is dated, and a reading whose last
  // window has reset is carried by the age alone, which is the whole reason the row survives the filter.
  assert.deepEqual(shown([{ ...live, at: at - 1800000 }]), [{
    name: 'OpenAI · Codex', usage: '$0.5000 spent', limits: [{ ...live, at: at - 1800000 }],
    unavailable: false, stale: true, age: '30m',
  }]);
  const expired = { ...live, resetsAt: at };
  assert.deepEqual(shown([expired]), [{
    name: 'OpenAI · Codex', usage: '$0.5000 spent', limits: [], unavailable: false, stale: false, age: '0m',
  }]);
  assert.deepEqual(providerGroups({
    usage: [], groups: [{ id: 'opencode-go', name: 'OpenCode Go', limits: [expired] }],
    providers: [], options: {}, showEmpty: true, loaded: true, now: at,
  }), [{ name: 'OpenCode Go', usage: '', limits: [], unavailable: false, stale: false, age: '0m' }]);
  // Only a source that answered nothing at all is named, and only once its first read has finished.
  const silent = { name: 'OpenAI', usage: '$0.5000 spent', limits: [], unavailable: true, stale: false, age: undefined };
  assert.deepEqual(shown(null), [silent]);
  assert.deepEqual(shown(null, { loaded: false }), [{ ...silent, unavailable: false }]);
  assert.deepEqual(shown(null, { options: { codexLimits: false } }), [{ ...silent, unavailable: false }]);
});

test('a provider with neither spending, a window nor an age leaves the sidebar', () => {
  const quiet = { groups: [], providers: [], options: {}, loaded: true, now: at };
  assert.deepEqual(providerGroups({ ...quiet, usage: [{ id: 'deepseek' }], showEmpty: false }), []);
  assert.deepEqual(providerGroups({ ...quiet, usage: [{ id: 'deepseek' }], showEmpty: true }),
    [{ name: 'deepseek', usage: 'No session usage', limits: [], unavailable: false, stale: false, age: undefined }]);
  // A provider discovered through its reading alone never borrows the unused-pin label.
  assert.deepEqual(providerGroups({ ...quiet, usage: [], showEmpty: true,
    groups: [{ id: 'opencode-go', name: 'OpenCode Go', limits: [live] }] }),
  [{ name: 'OpenCode Go', usage: '', limits: [live], unavailable: false, stale: false, age: undefined }]);
  assert.deepEqual(providerGroups({ ...quiet, usage: [], showEmpty: true, options: { goLimits: false } }), []);
});

// No session of this host can write the Claude reading — the provider starts Claude Code with its hooks off — so without
// a reading of its own the row only ages. With `claudeLimits` the poll takes one when the reading has gone stale, and
// leaves it running: the row shows what is on disk now, and the next poll shows what arrived.
test('claudeLimits takes a reading when the mirrored one has aged out, and never while it is fresh', async () => {
  const at = Date.now();
  const live = [{ kind: 'seven_day', percent: 40, resetsAt: at + 86400000, at }];
  const taken = [];
  let reading = live;
  let answer = async () => {};
  const sources = {
    findCodex: async () => undefined,
    readCodex: async () => [],
    publish: async () => {},
    last: async () => reading,
    refresh: async binary => { taken.push(binary); return answer(); },
    account: () => ({ key: KEY_A }),
    legacyRecent: async () => false,
  };
  const options = { claudeLimits: true, binary: '/bin/aidrian', goLimits: false };
  const run = async (extra = {}) => {
    const groups = await subscriptions({ ...options, ...extra }, async () => undefined, new AbortController().signal, [], sources);
    await claudeAttempt.taking;
    return groups;
  };
  claudeAttempt.taking = null;

  assert.equal((await run())[0].name, 'Anthropic · Claude', 'the row is there without shareLimits and without the id in the list');
  assert.deepEqual(taken, [], 'a fresh reading buys nothing');
  // With nothing in the exchange yet the row is still pinned, and says it holds no reading rather than vanishing.
  reading = [];
  const pinned = providerUsage([], options);
  assert.deepEqual(pinned.map(row => row.id), ['anthropic']);
  const empty = providerGroups({ usage: pinned, groups: await run(), providers: [], options, showEmpty: false, loaded: true, now: Date.now() });
  // The group comes back with its name even with nothing in it, so the row is named as the reading would name it.
  assert.deepEqual(empty.map(group => [group.name, group.unavailable]), [['Anthropic · Claude', true]]);
  reading = live;
  taken.length = 0;

  reading = [{ ...live[0], at: at - 600000 }];
  await run();
  assert.deepEqual(taken, ['/bin/aidrian'], 'a reading at the stale line is taken again');

  reading = [];
  await run();
  assert.equal(taken.length, 2, 'and so is no reading at all');

  taken.length = 0;
  await run({ claudeLimits: false });
  await run({ binary: undefined });
  assert.deepEqual(taken, [], 'off unless asked for, and never without the command to take it with');
});

// The cockpit keeps no wait of its own: after a reply that published nothing, the command's own fallbackUntil holds the
// reply, and only the reply, so the next due poll must still ask the command, whose free direct read may answer then.
test('claudeLimits asks once at a time, and asks the command again on the next due poll after any answer', async () => {
  const taken = [];
  let settle;
  const sources = {
    findCodex: async () => undefined,
    readCodex: async () => [],
    publish: async () => {},
    last: async () => [],
    refresh: async binary => { taken.push(binary); return new Promise((resolve, reject) => { settle = { resolve, reject }; }); },
    account: () => ({ key: KEY_A }),
    legacyRecent: async () => false,
  };
  const options = { claudeLimits: true, binary: '/bin/aidrian', goLimits: false };
  const poll = () => subscriptions(options, async () => undefined, new AbortController().signal, [], sources);
  claudeAttempt.taking = null;

  await poll();
  await poll();
  assert.equal(taken.length, 1, 'the second poll joins the attempt in flight rather than making another');

  // `unwritten`: exit 1 with spent true, the answer the cockpit once answered with a half hour of its own.
  settle.reject(Object.assign(new Error('limits refresh: 1'), { spent: true }));
  await claudeAttempt.taking;
  assert.equal(claudeAttempt.taking, null, 'the attempt settled');
  await poll();
  assert.equal(taken.length, 2, 'the next due poll asks the command again, which holds the reply off itself');

  settle.resolve();
  await claudeAttempt.taking;
  await poll();
  assert.equal(taken.length, 3, 'and after a reading taken');

  settle.reject(Object.assign(new Error('limits refresh: 1'), { spent: false }));
  await claudeAttempt.taking;
  await poll();
  assert.equal(taken.length, 4, 'and after a command that spent nothing');
  settle.resolve();
  await claudeAttempt.taking;
});

// What the cockpit reads back from the command: whether a reply was spent, which is all the wait depends on.
test('refreshClaude reads the command`s own answer for whether a reply was spent', async () => {
  const child = (code, out) => () => {
    const listeners = {};
    const stdout = { setEncoding() {}, on: (_, fn) => fn(out) };
    queueMicrotask(() => listeners.close?.(code));
    return { stdout, kill() {}, once: (name, fn) => { listeners[name] = fn; } };
  };
  assert.deepEqual(await refreshClaude('/bin/aidrian', child(0, '{"status":"refreshed","spent":true}')), { spent: false },
    'a command that exited clean needs no wait, whatever it spent');
  await assert.rejects(refreshClaude('/bin/aidrian', child(1, '{"status":"unwritten","spent":true}')), error => error.spent === true);
  await assert.rejects(refreshClaude('/bin/aidrian', child(1, '{"status":"unavailable","spent":false}')), error => error.spent === false);
  // Spent unless it says otherwise: a run killed after the reply and before the answer leaves nothing to read, and
  // reading that as nothing spent would ask for another reply every few minutes.
  for (const answer of ['not json', '', '{}', '{"status":"failed"}']) {
    await assert.rejects(refreshClaude('/bin/aidrian', child(1, answer)), error => error.spent === true, answer || '(no answer)');
  }
  // A command that never started spent nothing, and an operator who repairs what stopped it asks again at once.
  const broken = () => { const l = {}; queueMicrotask(() => l.error?.(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))); return { stdout: null, kill() {}, once: (n, f) => { l[n] = f; } }; };
  await assert.rejects(refreshClaude('/bin/aidrian', broken), error => error.spent === false && error.code === 'ENOENT');
  const refused = () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); };
  await assert.rejects(refreshClaude('/bin/aidrian', refused), error => error.spent === false && error.code === 'EACCES',
    'a start refused outright spends nothing either');
  await assert.rejects(refreshClaude('relative/aidrian', child(0, '')), /No aidrian command/u);
});

// Another cockpit's run holding the machine's lock, and the machine-wide quiet after a reply that wrote nothing, are
// both nothing spent by this cockpit: each buys no wait of its own, so the next poll asks again and the command, not
// the cockpit, decides. The answers are the command's own, taken from a real run of it rather than written here.
test('the cockpit reads the command`s busy and quiet answers as nothing spent, and buys no wait', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-cockpit-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = await mkdtemp(join(tmpdir(), 'limits-bin-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(join(bin, 'claude'), '', { mode: 0o755 });
  await writeFile(join(bin, 'node'), '', { mode: 0o755 });
  const key = signIn(join(home, '.claude'));
  await publish('anthropic', [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000 }], Date.now() - 3600000, home, key);
  const { commands } = await import('../plugins/aidrian/lib/limits-refresh.mjs');
  const tmp = await mkdtemp(join(tmpdir(), 'limits-tmp-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const vars = { HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), CLAUDE_SECURESTORAGE_CONFIG_DIR: undefined, CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', PATH: bin, TMPDIR: tmp };
  const saved = Object.fromEntries(Object.keys(vars).map(name => [name, process.env[name]]));
  // No saved login, so the direct read gives way to the reply, and nothing is sent.
  const noLogin = { managedSources: { dir: join(tmpdir(), `aidrian-no-managed-settings-${process.pid}`), plists: [] }, keychain: async () => ({ missing: true }), send: async () => { throw new Error('nothing is sent without a login'); } };
  const command = async exec => {
    const printed = [];
    const log = console.log;
    console.log = line => printed.push(line);
    for (const [name, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    try {
      return { code: await commands.limits.run(['refresh', '--max-age', '1s'], { exec, ...noLogin }), out: printed.join('\n') };
    } finally {
      console.log = log;
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  };
  const lock = join(home, '.cache', 'aidrian', 'anthropic-refresh.lock');
  await writeFile(lock, JSON.stringify({ pid: process.pid, host: hostname(), token: 'theirs', at: Date.now() }));
  const busy = await command(async () => ({}));
  await rm(lock);
  await command(async () => ({}));
  const quiet = await command(async () => { throw new Error('a run inside the quiet'); });
  assert.deepEqual([busy, quiet].map(({ out }) => JSON.parse(out).status), ['busy', 'quiet'], 'the command gave the two answers');
  assert.deepEqual([busy, quiet].map(({ code, out }) => [code, JSON.parse(out).spent]), [[0, false], [0, false]]);

  const child = ({ code, out }) => () => {
    const listeners = {};
    queueMicrotask(() => listeners.close?.(code));
    return { stdout: { setEncoding() {}, on: (_, fn) => fn(out) }, kill() {}, once: (name, fn) => { listeners[name] = fn; } };
  };
  for (const answer of [busy, quiet]) {
    let asked = 0;
    const sources = {
      findCodex: async () => undefined,
      readCodex: async () => [],
      publish: async () => {},
      last: async () => [],
      refresh: binary => { asked += 1; return refreshClaude(binary, child(answer)); },
      account: () => ({ key: KEY_A }),
      legacyRecent: async () => false,
    };
    claudeAttempt.taking = null;
    for (let i = 0; i < 2; i += 1) {
      await subscriptions({ claudeLimits: true, binary: '/bin/aidrian', goLimits: false }, async () => undefined, new AbortController().signal, [], sources);
      await claudeAttempt.taking;
    }
    assert.equal(asked, 2, `${JSON.parse(answer.out).status} buys no wait: the next poll asks again`);
  }
});

// The line the row itself is dated by: a reading is due again where the row starts calling it stale.
test('refreshDue follows the staleness line the row is dated by', () => {
  const at = 10_000_000;
  assert.equal(refreshDue([{ at }], at), false);
  assert.equal(refreshDue([{ at }], at + 599_999), false);
  assert.equal(refreshDue([{ at }], at + 600_000), true);
  assert.equal(refreshDue([{ at: at - 900_000 }, { at }], at + 1000), false, 'the newest window dates the reading');
  assert.equal(refreshDue([], at), true);
  assert.equal(refreshDue(undefined, at), true);
  assert.equal(refreshDue([{ at: 'soon' }], at), true, 'a reading with no time is no reading');
});

test('local exchange returns only recent windows and strips unrelated data in both directions', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const at = Date.now();
  const limit = { kind: 'five_hour', percent: 10, resetsAt: at + 3600000 };
  const input = { ...limit, accountId: 'private' };
  const key = signIn(home);
  await publish('openai', [input], at, home);
  // process-proof: the file run as the mod runs it answers the Codex reading on stdout with its private field left out.
  const output = execFileSync(process.execPath, ['plugins/aidrian/lib/subscription-cache.mjs', JSON.stringify({ at, limits: [input], configDir: null })],
    { env: { ...process.env, HOME: home } });
  assert.deepEqual(JSON.parse(output), [{ ...limit, at }]);
  const reading = file('anthropic', home, key);
  assert.equal((await stat(reading)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(reading)), { at, limits: [limit] });
  assert.deepEqual(await recent('anthropic', at + 600000, home, key), []);
  assert.deepEqual(windows([limit, null, { ...limit, percent: 101 }], limit.resetsAt), []);

  // `last` is the same reading without the freshness cut, so the sidebar can show it and date it.
  // Its window still has to lie ahead: a percentage for a window that has reset describes nothing.
  assert.deepEqual(await last('anthropic', at + 600000, home, key), [{ ...limit, at }]);
  assert.deepEqual(await last('anthropic', at + 86400000, home, key), []);
  assert.deepEqual(await last('anthropic', at - 1, home, key), [], 'a reading from the future is no reading');
  assert.deepEqual(await last('anthropic', at, await mkdtemp(join(tmpdir(), 'limits-')), key), [], 'and neither is no file');
});

// A caller judges a measurement, then takes time to reach the write: the cache helper is resolved and started, and its
// own earlier read is awaited. A window that reset on the way is no longer a reading, and writing what is left of it
// replaces a reading that still stands with an empty one, which a reader shows as no reading at all rather than as an
// old one it can date.
test('publish writes nothing, and keeps the reading on disk, when every window has reset by the write', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const reading = file('anthropic', home, KEY_A);

  const kept = { kind: 'seven_day', percent: 40, resetsAt: Date.now() + 86400000 };
  assert.deepEqual(await publish('anthropic', [kept], Date.now() - 120000, home, KEY_A), [kept]);
  const before = await readFile(reading, 'utf8');

  // Measured a minute ago, inside the freshness cut, with a five-hour window that has run out since.
  const expired = { kind: 'five_hour', percent: 90, resetsAt: Date.now() - 1000 };
  assert.equal(await publish('anthropic', [expired], Date.now() - 60000, home, KEY_A), false, 'nothing left to write');
  assert.equal(await readFile(reading, 'utf8'), before, 'the reading on disk is the one that still stands');

  // The same reading with its window still ahead replaces it, so the guard turns nothing valid away.
  const live = { kind: 'five_hour', percent: 90, resetsAt: Date.now() + 3600000 };
  const sentAt = Date.now();
  assert.deepEqual(await publish('anthropic', [live], sentAt, home, KEY_A), [live], 'the answer is the windows written');
  assert.deepEqual(JSON.parse(await readFile(reading)), { at: sentAt, limits: [live] });
});

// Two publishers of one account, the mod's exchange and the refresh's direct read: one delayed between its decision and
// its rename must not put its older reading over the newer one the other wrote meanwhile. The reading's own lock, held
// here as another publisher would hold it, is what orders them, and the comparison is made once the lock is held.
test('a publisher never writes a reading over a newer one, even one that landed while it waited for the lock', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const reading = file('anthropic', home, KEY_A);
  const window = (percent) => ({ kind: 'seven_day', percent, resetsAt: Date.now() + 86400000 });
  const now = Date.now();
  assert.equal((await publish('anthropic', [window(10)], now - 60000, home, KEY_A))[0].percent, 10);
  assert.equal(await publish('anthropic', [window(20)], now - 120000, home, KEY_A), false, 'an older reading is not written');
  assert.equal(JSON.parse(await readFile(reading, 'utf8')).limits[0].percent, 10);

  // Another publisher holds the reading's lock: this one, newer than the reading on disk, waits rather than writes. Its
  // clock stands still, so its wait never runs out and only holding the lock ends it, which `step` shows.
  const lock = `${reading}.lock`;
  await writeFile(lock, JSON.stringify({ pid: process.pid, host: hostname(), token: 'other-publisher', at: now }), { mode: 0o600 });
  const steps = [];
  const waiting = publish('anthropic', [window(30)], now - 30000, home, KEY_A, { clock: () => now, step: (name) => steps.push(name) });
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual(steps, [], 'the lock is not held while another publisher has it');
  assert.equal(JSON.parse(await readFile(reading, 'utf8')).limits[0].percent, 10, 'nothing written while the lock is held');
  // The other publisher lands a reading newer still, and lets go.
  await writeFile(reading, JSON.stringify({ at: now, limits: [window(40)] }), { mode: 0o600 });
  await rm(lock);
  assert.equal(await waiting, false, 'compared with what is there once it holds the lock');
  assert.deepEqual(steps, ['locked'], 'it held the lock, and refused before it wrote anything');
  assert.equal(JSON.parse(await readFile(reading, 'utf8')).limits[0].percent, 40, 'the newer reading stands');
  assert.equal((await readdir(join(home, '.cache', 'aidrian'))).some((name) => name.endsWith('.lock')), false, 'the lock is let go');
});

// A window can reset while its publisher waits for another's lock: judged only before the wait, it would be written
// after its reset, over an older reading whose windows still stand. The clock is the publisher's own, moved past the
// reset while the lock is held and never as far as the end of the wait.
test('a window that resets while its publisher waits for the lock is not written, and the older reading stays', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const reading = file('anthropic', home, KEY_A);
  const now = Date.now();
  assert.equal((await publish('anthropic', [{ kind: 'seven_day', percent: 10, resetsAt: now + 86400000 }], now - 60000, home, KEY_A)).length, 1);
  const before = await readFile(reading, 'utf8');

  const lock = `${reading}.lock`;
  await writeFile(lock, JSON.stringify({ pid: process.pid, host: hostname(), token: 'other-publisher', at: now }), { mode: 0o600 });
  let at = now;
  const steps = [];
  const waiting = publish('anthropic', [{ kind: 'five_hour', percent: 90, resetsAt: now + 150 }], now - 1000, home, KEY_A, { clock: () => at, step: (name) => steps.push(name) });
  at = now + 151;
  await rm(lock);
  assert.equal(await waiting, false, 'nothing left standing once the lock is held');
  assert.deepEqual(steps, ['locked'], 'it held the lock, and judged the window before writing anything');
  assert.equal(await readFile(reading, 'utf8'), before, 'the older reading stays');
});

// The temporary file takes a moment to write, and a window can reset in it: the rename is the last moment it is judged.
test('a window that resets while the temporary file is written is not renamed in, and the older reading stays', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const reading = file('anthropic', home, KEY_A);
  const now = Date.now();
  const kept = { kind: 'seven_day', percent: 10, resetsAt: now + 86400000 };
  assert.deepEqual(await publish('anthropic', [kept], now - 60000, home, KEY_A), [kept]);
  const before = await readFile(reading, 'utf8');

  let at = now;
  const steps = [];
  const step = (name) => { steps.push(name); if (name === 'written') at = now + 151; };
  const resetting = { kind: 'five_hour', percent: 90, resetsAt: now + 150 };
  assert.equal(await publish('anthropic', [resetting], now - 1000, home, KEY_A, { clock: () => at, step }), false, 'nothing stands at the rename');
  assert.deepEqual(steps, ['locked', 'written']);
  assert.equal(await readFile(reading, 'utf8'), before, 'the older reading stays');
  assert.deepEqual((await readdir(join(home, '.cache', 'aidrian'))).sort(), [`anthropic-limits.${KEY_A}.json`], 'no temporary file or lock is left');

  // Of two windows, the one that reset at the rename is not in the answer: it is what the file holds that still stands.
  at = now;
  const both = publish('anthropic', [resetting, kept], now - 500, home, KEY_A, { clock: () => at, step });
  assert.deepEqual(await both, [kept]);
  assert.deepEqual(await last('anthropic', at, home, KEY_A), [{ ...kept, at: now - 500 }]);
});

// A Claude reading is filed per account, under its key, and only a key of the one shape accountKey makes names a file:
// anything else could lead a write out of the cache folder or onto another account's reading.
test('the exchange files a Claude reading under its account key, and never returns one account`s for another', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const key of [undefined, '', 'ABCDEF0123456789', '0123456789abcde', '0123456789abcdef0', '../../../etc/xx', '0123456789abcdeg']) {
    assert.throws(() => file('anthropic', home, key), /Invalid account key/u, String(key));
  }
  assert.throws(() => usageFile('../x', home), /Invalid account key/u);
  assert.equal(file('anthropic', home, KEY_A), join(home, '.cache', 'aidrian', `anthropic-limits.${KEY_A}.json`));
  assert.equal(usageFile(KEY_A, home), join(home, '.cache', 'aidrian', `anthropic-usage.${KEY_A}.json`));
  assert.equal(file('openai', home), join(home, '.cache', 'aidrian', 'openai-limits.json'), 'the Codex reading is unchanged');

  const at = Date.now();
  const limit = { kind: 'seven_day', percent: 98, resetsAt: at + 86400000 };
  assert.deepEqual(await publish('anthropic', [limit], at, home, KEY_A), [limit]);
  assert.deepEqual(await last('anthropic', at, home, KEY_A), [{ ...limit, at }]);
  assert.deepEqual(await recent('anthropic', at, home, KEY_A), [{ ...limit, at }]);
  assert.deepEqual(await last('anthropic', at, home, KEY_B), [], 'A`s reading is never B`s');
  assert.deepEqual(await recent('anthropic', at, home, KEY_B), []);

  // What an older aidrian still writes: left on disk, and read by nothing.
  const legacy = join(home, '.cache', 'aidrian', 'anthropic-limits.json');
  await writeFile(legacy, JSON.stringify({ at, limits: [{ ...limit, percent: 5 }] }));
  assert.deepEqual(await last('anthropic', at, home, KEY_B), [], 'the legacy file is no reading of any account');
  assert.deepEqual(await last('anthropic', at, home, KEY_A), [{ ...limit, at }]);
  assert.equal(JSON.parse(await readFile(legacy, 'utf8')).limits[0].percent, 5, 'and it is left as it was');
});

// The mod names the profile it measured in, and the exchange files the measurement under that profile's account. A
// measurement that names none, or a folder it cannot trust to be a profile's, files nothing for Claude, and Codex is
// answered all the same. No id or email of the account reaches the cache folder, only the key.
test('the exchange files what the mod sends under the account of the profile it names, and nothing for any other', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const defaultKey = signIn(home);
  const profile = join(home, 'profile-x');
  const otherKey = signIn(profile, OTHER_ACCOUNT);
  const at = Date.now();
  const limit = { kind: 'five_hour', percent: 10, resetsAt: at + 3600000 };
  await publish('openai', [limit], at, home);
  const cache = join(home, '.cache', 'aidrian');
  const claudeFiles = async () => (await readdir(cache)).filter(name => name.startsWith('anthropic-')).sort();

  for (const [name, input] of [
    ['no configDir', { at, limits: [limit] }],
    // Relative to this process's folder it names the signed-in profile above, so only the absolute check refuses it.
    ['a relative folder', { at, limits: [limit], configDir: relative(process.cwd(), profile) }],
    ['a folder holding NUL', { at, limits: [limit], configDir: `${profile}\0` }],
    ['a folder over 4096 characters', { at, limits: [limit], configDir: `/${'a'.repeat(4096)}` }],
    ['a folder that is no string', { at, limits: [limit], configDir: 7 }],
  ]) {
    assert.deepEqual(await exchange(input, at, home), [{ ...limit, at }], `${name}: Codex is still answered`);
    assert.deepEqual(await claudeFiles(), [], `${name}: nothing is filed for Claude`);
  }

  await exchange({ at, limits: [limit], configDir: null }, at, home);
  assert.deepEqual(await claudeFiles(), [`anthropic-limits.${defaultKey}.json`], 'null is the default profile');
  await exchange({ at, limits: [{ ...limit, percent: 30 }], configDir: profile }, at, home);
  assert.deepEqual(await claudeFiles(), [`anthropic-limits.${defaultKey}.json`, `anthropic-limits.${otherKey}.json`].sort(), 'an absolute folder is its own profile');
  assert.deepEqual((await last('anthropic', at, home, otherKey)).map(item => item.percent), [30]);
  assert.deepEqual((await last('anthropic', at, home, defaultKey)).map(item => item.percent), [10]);

  // process-proof: the entry point the mod starts, with its argument and stdout, writes through the same exchange.
  const output = execFileSync(process.execPath, ['plugins/aidrian/lib/subscription-cache.mjs', JSON.stringify({ at: Date.now(), limits: [{ ...limit, percent: 40 }], configDir: null })],
    { env: { ...process.env, HOME: home } });
  assert.deepEqual(JSON.parse(output), [{ ...limit, at }]);
  assert.deepEqual((await last('anthropic', Date.now(), home, defaultKey)).map(item => item.percent), [40]);

  for (const name of await readdir(cache)) {
    const text = await readFile(join(cache, name), 'utf8');
    for (const secret of [ACCOUNT.emailAddress, ACCOUNT.accountUuid, ACCOUNT.organizationUuid, OTHER_ACCOUNT.accountUuid]) {
      assert.equal(text.toLowerCase().includes(secret.toLowerCase()), false, `${name} holds no id or email of the account`);
      assert.equal(name.toLowerCase().includes(secret.toLowerCase()), false, `${name} names none either`);
    }
  }
});

// The row carries its own lines under its name: why the account cannot be read, and that an older aidrian's reading was
// ignored. A row holding only one of them stays, whatever else it lacks.
test('providerGroups keeps an Anthropic row that carries only a problem or only the legacy line, and passes each through', () => {
  const now = Date.now();
  const row = extra => providerGroups({
    usage: [], groups: [{ id: 'anthropic', name: 'Anthropic · Claude', key: null, limits: [], ...extra }],
    providers: [], options: {}, showEmpty: false, loaded: true, now,
  });
  assert.deepEqual(row({ problem: 'The signed-in Claude account cannot be read: .claude.json is missing' }), [{
    name: 'Anthropic · Claude', usage: '', limits: [], unavailable: false, stale: false, age: undefined,
    problem: 'The signed-in Claude account cannot be read: .claude.json is missing',
  }]);
  assert.deepEqual(row({ legacy: LEGACY_LINE }), [{
    name: 'Anthropic · Claude', usage: '', limits: [], unavailable: false, stale: false, age: undefined, legacy: LEGACY_LINE,
  }]);
  assert.deepEqual(row({ noPlan: NO_PLAN_LINE }), [{
    name: 'Anthropic · Claude', usage: '', limits: [], unavailable: false, stale: false, age: undefined, noPlan: 'no plan',
  }]);
  assert.deepEqual(row({}), [], 'and one with neither, nothing configured, goes');
});

// A no-plan refusal holds the refresh off for a day, so the row says why no reading arrives, for as long as the account's
// own state file says so and no longer.
test('the row shows no plan while the account`s noPlanUntil lies ahead, and not after', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const home = await mkdtemp(join(tmpdir(), 'limits-no-plan-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, '.cache', 'aidrian'), { recursive: true, mode: 0o700 });
  const noPlanUntil = async (at) => writeFile(usageFile(KEY_A, home), JSON.stringify({ until: at, noPlanUntil: at }), { mode: 0o600 });
  const sources = {
    findCodex: async () => undefined, readCodex: async () => [], publish: async () => {}, refresh: async () => {},
    last: async () => [],
    account: () => ({ key: KEY_A }),
    legacyRecent: async () => false,
    usageState: (key, now) => usageState(key, now, home),
  };
  const views = [];
  const options = { shareLimits: true, goLimits: false };
  const owner = limitRefresh((groups, loaded) => views.push({ groups, loaded }), async () => undefined, sources);
  t.after(owner.dispose);
  let revision = 0;
  const poll = async () => {
    owner.update(options, revision++, { directory: process.cwd() }, ['anthropic']);
    for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve));
  };
  const lines = () => providerGroups({ usage: [{ id: 'anthropic' }], groups: views.at(-1).groups, providers: [], options, showEmpty: false, loaded: true, now: Date.now() })
    .map(row => row.noPlan);

  await noPlanUntil(Date.now() + 86400000);
  await poll();
  assert.deepEqual(lines(), ['no plan']);
  await noPlanUntil(Date.now() - 1);
  await poll();
  assert.deepEqual(lines(), [undefined], 'once noPlanUntil has passed the line goes');
  await rm(usageFile(KEY_A, home));
  await poll();
  assert.deepEqual(lines(), [undefined], 'and with no state file there is none');
});

// The cockpit mounts the limits of the account its own process is signed in to. A change of account replaces the
// Claude reading at once, even with nothing of the new account's to show, and takes the new account's first one at once.
test('a change of signed-in account drops the old account`s reading, and an unreadable one says why', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const at = Date.now();
  const readings = { [KEY_A]: [{ kind: 'seven_day', percent: 98, resetsAt: at + 86400000, at }] };
  let account = { key: KEY_A };
  const taken = [];
  const sources = {
    findCodex: async () => undefined,
    readCodex: async () => [],
    publish: async () => {},
    last: async (source, now, home, key) => readings[key] ?? [],
    refresh: async binary => { taken.push(binary); },
    account: () => account,
    legacyRecent: async () => false,
  };
  const views = [];
  const options = { claudeLimits: true, binary: '/bin/aidrian', goLimits: false };
  const owner = limitRefresh((groups, loaded) => views.push({ groups, loaded }), async () => undefined, sources);
  t.after(owner.dispose);
  const rows = () => providerGroups({ usage: providerUsage([], options), groups: views.at(-1).groups, providers: [], options, showEmpty: false, loaded: true, now: Date.now() });
  let revision = 0;
  const poll = async () => {
    owner.update(options, revision++, { directory: process.cwd() }, []);
    for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve));
    await claudeAttempt.taking;
  };
  claudeAttempt.taking = null;

  await poll();
  assert.deepEqual(rows().map(row => [row.name, row.limits.map(item => item.percent)]), [['Anthropic · Claude', [98]]]);
  assert.deepEqual(taken, [], 'A`s reading is fresh');

  account = { key: KEY_B };
  await poll();
  const [b] = rows();
  assert.deepEqual(b.limits, [], 'A`s 98% is gone, with nothing of B`s to replace it');
  assert.equal(b.unavailable, true, 'and the row says it holds no reading');
  assert.deepEqual(views.at(-1).groups.filter(group => group.id === 'anthropic').map(group => [group.key, group.limits]), [[KEY_B, []]],
    'not kept anywhere behind the row either');
  assert.deepEqual(taken, ['/bin/aidrian'], 'B`s refresh is taken at once');

  account = { problem: 'The signed-in Claude account cannot be read: .claude.json is not JSON' };
  await poll();
  const [unread] = rows();
  assert.deepEqual(unread.limits, []);
  assert.equal(unread.problem, account.problem, 'an unreadable account shows why under the row');
  assert.equal(taken.length, 1, 'and takes no reading, since no account can be named');
});

// An older aidrian in another profile writes the one legacy file, which the keyed reader ignores: the row says so
// while that file is being written, and never reads it, so only its lstat decides.
test('the row names an older aidrian`s ignored reading while its legacy file is under ten minutes old', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cache = join(home, '.cache', 'aidrian');
  await mkdir(cache, { recursive: true });
  const legacy = join(cache, 'anthropic-limits.json');
  let reading = [];
  const sources = {
    findCodex: async () => undefined, readCodex: async () => [], publish: async () => {}, refresh: async () => {},
    last: async () => reading,
    account: () => ({ key: KEY_A }),
    legacyRecent: now => legacyRecent(now, home),
  };
  const line = async () => (await subscriptions({ shareLimits: true, goLimits: false }, async () => undefined, new AbortController().signal, ['anthropic'], sources))[0].legacy;
  const aged = async minutes => {
    const when = new Date(Date.now() - minutes * 60000);
    await utimes(legacy, when, when);
  };

  assert.equal(await line(), undefined, 'no legacy file');
  await writeFile(legacy, '{ "at": 1, "limits": [] }');
  await aged(5);
  assert.equal(await line(), LEGACY_LINE, 'five minutes old');
  await aged(11);
  assert.equal(await line(), undefined, 'eleven minutes old');
  await aged(5);
  reading = [{ kind: 'seven_day', percent: 20, resetsAt: Date.now() + 86400000, at: Date.now() }];
  assert.equal(await line(), undefined, 'a reading of the account`s own');
  reading = [];
  await chmod(legacy, 0o000);
  t.after(() => chmod(legacy, 0o600).catch(() => {}));
  await aged(5);
  assert.equal(await line(), LEGACY_LINE, 'a file nobody may read still gives the line: it is only stat`ed');
});

// A line under the row is only as current as the poll that gave it: once the legacy file ages out, or the account can be
// read again, the next poll with nothing else to say takes the line away rather than leaving it on display.
test('the older-aidrian line goes at the next poll that no longer gives it, with the same account', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let legacy = true;
  const sources = {
    findCodex: async () => undefined, readCodex: async () => [], publish: async () => {}, refresh: async () => {},
    last: async () => [],
    account: () => ({ key: KEY_A }),
    legacyRecent: async () => legacy,
  };
  const views = [];
  const options = { shareLimits: true, goLimits: false };
  const owner = limitRefresh((groups, loaded) => views.push({ groups, loaded }), async () => undefined, sources);
  t.after(owner.dispose);
  let revision = 0;
  const poll = async () => {
    owner.update(options, revision++, { directory: process.cwd() }, ['anthropic']);
    for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve));
  };
  const lines = () => providerGroups({ usage: [{ id: 'anthropic' }], groups: views.at(-1).groups, providers: [], options, showEmpty: false, loaded: true, now: Date.now() })
    .map(row => row.legacy);

  await poll();
  assert.deepEqual(lines(), [LEGACY_LINE]);
  legacy = false;
  await poll();
  assert.deepEqual(lines(), [undefined], 'the line is gone once the poll no longer gives it');
  assert.equal(views.at(-1).groups.find(group => group.id === 'anthropic')?.legacy, undefined, 'and not kept behind the row');
});

// The cache folder and every Claude file in it are this user's alone: a folder another user could write is closed before
// a reading goes into it, and a reading that is another user's file, or has a second name, is none.
test('publish makes an open cache folder owner-only, and a reading of another user or with a second name is none', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cache = join(home, '.cache', 'aidrian');
  await mkdir(cache, { recursive: true });
  await chmod(cache, 0o777);
  const at = Date.now();
  const limit = { kind: 'seven_day', percent: 20, resetsAt: at + 86400000 };
  assert.deepEqual(await publish('anthropic', [limit], at, home, KEY_A), [limit]);
  assert.equal((await lstat(cache)).mode & 0o777, 0o700, 'the open folder is owner-only after the write');
  assert.deepEqual(await last('anthropic', at, home, KEY_A), [{ ...limit, at }]);

  const uid = process.getuid();
  t.mock.method(process, 'getuid', () => uid + 1);
  assert.deepEqual(await last('anthropic', at, home, KEY_A), [], 'another user`s file is no reading');
  t.mock.restoreAll();
  assert.deepEqual(await last('anthropic', at, home, KEY_A), [{ ...limit, at }]);

  await link(file('anthropic', home, KEY_A), join(home, 'second-name.json'));
  assert.deepEqual(await last('anthropic', at, home, KEY_A), [], 'a file with a second name is no reading');
});

test('readOwnSmall tells no file from a file it will not read, and ownOnlyFolder closes an open folder', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'own-small-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plain = join(dir, 'plain.json');
  await writeFile(plain, '{"a":1}');
  assert.deepEqual(readOwnSmall(plain), { text: '{"a":1}' });
  assert.deepEqual(readOwnSmall(join(dir, 'absent.json')), { missing: true });
  assert.deepEqual(readOwnSmall(plain, { uid: process.getuid() + 1 }), { refused: 'another user\'s file' });
  assert.deepEqual(readOwnSmall(plain, { cap: 3 }), { refused: 'over 3 bytes' });
  await symlink(plain, join(dir, 'link.json'));
  assert.equal(readOwnSmall(join(dir, 'link.json')).refused !== undefined, true, 'a link is not followed');
  assert.deepEqual(readOwnSmall(dir), { refused: 'not a regular file' });
  await link(plain, join(dir, 'second.json'));
  assert.deepEqual(readOwnSmall(plain), { refused: 'more than one link' });

  const open = join(dir, 'open');
  await mkdir(open);
  await chmod(open, 0o777);
  assert.equal(ownOnlyFolder(open), true);
  assert.equal((await lstat(open)).mode & 0o777, 0o700);
  await symlink(open, join(dir, 'linked-folder'));
  assert.equal(ownOnlyFolder(join(dir, 'linked-folder')), false, 'a link is no folder of this user`s');
});
