import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { publish, recent, windows } from '../plugins/aidrian/lib/subscription-cache.mjs';
import { codexWindows, countdown, findCodex, providerUsage, sessionUsage, subscriptions, usageLabel, usageThresholds, windowLabel } from '../plugins/aidrian-opencode-mod/subscriptions.mjs';
import { meter } from '../plugins/aidrian-opencode-mod/meter.mjs';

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
  const label = (...values) => usageLabel(providerUsage(values.map(value => ({ ...reply, ...value })), {})[0], false);
  assert.equal(label({}), 'Tokens unavailable · cost unavailable');
  assert.equal(label({ tokens: zero, cost: 0 }), '0 tokens · cost unavailable');
  assert.equal(label({ tokens: { input: 3 }, cost: 1 }), 'Tokens unavailable · $1.0000');
  for (const input of [-1, 0.5, '2', Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.equal(label({ tokens: { ...zero, input, output: 1 }, cost: '1' }), 'Tokens unavailable · cost unavailable');
  }
  const large = { tokens: { ...zero, input: Number.MAX_SAFE_INTEGER }, cost: Number.MAX_VALUE };
  assert.equal(label(large, large, { tokens: zero, cost: 1 }), 'Tokens unavailable · cost unavailable');
  assert.equal(label({ tokens: zero, cost: 1 }, { tokens: zero, cost: 0 }), '0 tokens · $1.0000 (partial)');
});

test('family totals mark incomplete measurements but not unused pins', () => {
  const reply = { type: 'assistant', model: { providerID: 'example' } };
  const measured = { ...reply, tokens: { input: 2, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } };
  const sessions = {
    root: () => 'root', family: () => ['child'], get: () => ({}),
    message: { list: id => id === 'root' ? [{ ...reply, cost: 1 }] : [measured] },
  };
  const options = { alwaysShowProviders: ['example'] };
  const label = () => usageLabel(sessionUsage(sessions, 'child', options, true)[0]);
  assert.equal(label(), '2 tokens (partial) · $1.0000 (partial)');
  sessions.message.list = id => id === 'root' ? [] : [{ ...measured, cost: 1 }];
  assert.equal(label(), '2 tokens · $1.0000');
  assert.deepEqual(sessionUsage(null, 'child', { enabled: false }, true), []);
});

test('active session providers accumulate measured tokens and cost; pins add no invented limits', () => {
  const reply = { type: 'assistant', model: { providerID: 'deepseek' }, cost: 0.003,
    tokens: { input: 10, output: 5, reasoning: 1, cache: { read: 3, write: 1 } } };
  const messages = [reply, reply, { ...reply, id: 'cut', model: { providerID: 'openai' } }];
  const rows = providerUsage(messages, {}, 'cut');
  assert.deepEqual(rows, [{ id: 'deepseek', tokens: 40, cost: 0.006 }]);
  assert.equal(usageLabel(rows[0]), '40 tokens · $0.0060');
  const pinned = providerUsage(messages, { alwaysShowProviders: ['deepseek', 'anthropic'] });
  assert.deepEqual(pinned.map(row => row.id), ['deepseek', 'openai', 'anthropic']);
  assert.equal(usageLabel(pinned[2]), 'No session usage');
  assert.equal(usageLabel(pinned[2], false), '');
  assert.equal(usageLabel(rows[0], false), '40 tokens · $0.0060');
  assert.deepEqual(providerUsage([], { codexBinary: '/bin/example', alwaysShowProviders: true }).map(row => row.id), ['openai', 'opencode-go']);
});

test('local exchange returns only recent windows and strips unrelated data in both directions', async t => {
  const home = await mkdtemp(join(tmpdir(), 'limits-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const at = Date.now();
  const limit = { kind: 'five_hour', percent: 10, resetsAt: at + 3600000 };
  const input = { ...limit, accountId: 'private' };
  await publish('openai', [input], at, home);
  const output = execFileSync(process.execPath, ['plugins/aidrian/lib/subscription-cache.mjs', JSON.stringify({ at, limits: [input] })],
    { env: { ...process.env, HOME: home } });
  assert.deepEqual(JSON.parse(output), [{ ...limit, at }]);
  const file = join(home, '.cache', 'aidrian', 'anthropic-limits.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(file)), { at, limits: [limit] });
  assert.deepEqual(await recent('anthropic', at + 600000, home), []);
  assert.deepEqual(windows([limit, null, { ...limit, percent: 101 }], limit.resetsAt), []);
});
