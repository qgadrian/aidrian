import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { agentRows, profileLabel, rows, snapshotLines } from '../plugins/aidrian-opencode-mod/rows.mjs';
import { localTarget, readSnapshot, snapshotRefresh } from '../plugins/aidrian-opencode-mod/snapshot.mjs';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const binary = fileURLToPath(new URL('../plugins/aidrian/bin/aidrian', import.meta.url));
const session = 'ses_CockpitTest';
const plain = lines => lines.map(line => line.map(part => part.text).join(''));

test('only a configured absolute CLI and a session in the launch directory qualify', () => {
  const directory = process.cwd();
  assert.deepEqual(localTarget(binary, directory, session), { binary, directory, session });
  assert.equal(localTarget('aidrian', directory, session), undefined);
  assert.equal(localTarget(binary, join(directory, 'elsewhere'), session), undefined);
  assert.equal(localTarget(binary, directory, '--help'), undefined);
});

test('snapshot CLI outside a project returns no invented signals', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cockpit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.deepEqual(await readSnapshot({ binary, directory, session }), { summary: [], details: [] });
});

test('configured prefixes reach the snapshot CLI and identify branch tickets', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cockpit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '-b', 'feat/eng-42-summary'], { cwd: directory });
  mkdirSync(join(directory, '.aidrian'));
  writeFileSync(join(directory, '.aidrian/config.json'), '{"version":1}');
  const result = await readSnapshot({ binary, directory, session }, undefined, 'OPS|ENG');
  assert.ok(plain(result.summary).includes('Tickets: ENG-42'), JSON.stringify(result));
});

test('partial data and stale counts remain visible independently of handoff', () => {
  const snapshot = {
    tickets: [{ key: '#12' }], prs: null, errors: ['prs'], handoff: null,
    lessons: { open: 3, byTier: { P1: 1, P2: 2, P3: 0 } },
    worktrees: { mergedNotCleaned: 0, stale: true }, decisions: { provisional: 0 },
  };
  assert.deepEqual(plain(rows(snapshot)), [
    'Unavailable or partial: prs', 'Tickets: #12', '📥 Lessons 3 · P1 1 P2 2 P3 0', '🧹 Merged worktrees: 0 (stale)',
  ]);
});

test('failure first in compact view; details preserve ledger order, closed changes and review context', () => {
  const prs = [1, 2, 3, 4, 5].map(number => ({ number, repo: 'org/repo', state: 'open', checks: null }));
  Object.assign(prs[3], {
    stale: true, unresolvedThreads: 2, checks: { passed: 1, failed: 2, pending: 3, skipped: 4 },
  });
  prs[4].state = 'merged';
  const summary = plain(rows({ prs }));
  assert.equal(summary[0], '#4 stale open · org/repo');
  assert.equal(summary[1], '  ✓1 ✗2 …3 skip 4');
  assert.ok(summary.includes('  checks unknown'));
  assert.equal(summary.at(-1), '+1 more · /cockpit');
  const details = plain(rows({ prs }, true));
  assert.equal(details[0], '#1 open · org/repo');
  assert.ok(details.includes('2 unresolved threads'));
  assert.ok(details.includes('#5 merged · org/repo'));
});

function mountedSnapshot(t) {
  const view = {};
  const start = snapshotRefresh((data, notice) => Object.assign(view, { data, notice }), (_, signal) => {
    view.pending = { ...Promise.withResolvers(), signal };
    return view.pending.promise;
  });
  let stop;
  view.dispose = () => stop?.();
  t.after(view.dispose);
  view.refresh = (id = session, directory = process.cwd(), settings = {}) => {
    stop?.();
    stop = start(localTarget(binary, directory, id), { seconds: 60, ...settings });
    return view.pending;
  };
  return view;
}

test('scheduled refresh retains stale rows, recovers and stops polling on disposal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = mountedSnapshot(t);
  const first = { summary: [], details: [] };
  view.refresh().resolve(first);
  await Promise.resolve();
  t.mock.timers.tick(60000);
  view.pending.reject(new Error('offline'));
  await Promise.resolve();
  assert.equal(view.data, first);
  assert.equal(view.notice, 'Snapshot stale');

  t.mock.timers.tick(60000);
  const recovery = view.pending;
  const latest = { summary: rows({ tickets: [{ key: '#12' }] }), details: [] };
  recovery.resolve(latest);
  await Promise.resolve();
  assert.equal(view.data, latest);
  assert.equal(view.notice, '');

  view.dispose();
  assert.ok(recovery.signal.aborted);
  t.mock.timers.tick(60000);
  assert.equal(view.pending, recovery, 'no new read after disposal');
});

test('a failed manual refresh mutes retained results until recovery in both views', async t => {
  const snapshot = { prs: [{ number: 7, title: 'Example', repo: 'org/repo', state: 'open',
    checks: { passed: 1, failed: 0, pending: 0, skipped: 0 } }] };
  const data = { summary: rows(snapshot), details: rows(snapshot, true) };
  for (const detail of [false, true]) {
    const view = mountedSnapshot(t);
    const lines = () => snapshotLines(view.data, detail, Boolean(view.notice));
    view.refresh().resolve(data);
    await Promise.resolve();
    const fresh = lines();
    assert.equal(fresh[0][1].tone, 'success');
    const manual = view.refresh();
    assert.equal(view.notice, 'Loading…');
    assert.deepEqual(plain(lines()), plain(fresh));
    manual.reject(new Error('offline'));
    await Promise.resolve();
    assert.equal(view.notice, 'Snapshot stale');
    const retained = lines();
    assert.deepEqual(plain(retained), plain(fresh));
    assert.ok(retained.flat().every(part => part.tone === 'muted' && !part.bold));
    view.refresh().resolve({ ...data });
    await Promise.resolve();
    assert.equal(view.notice, '');
    assert.equal(lines()[0][1].tone, 'success');
  }
});

test('switches discard rows and cancel reads; re-entry starts without cached results', async t => {
  for (const args of [['ses_Other'], [session, `${process.cwd()}/.`], [session, '/elsewhere'],
    [session, undefined, { prs: false }], [session, undefined, { ticketPrefixes: 'OPS' }]]) {
    const view = mountedSnapshot(t);
    const data = { summary: [], details: [] };
    view.refresh().resolve(data);
    await Promise.resolve();
    const late = view.refresh();
    assert.equal(view.data, data);
    view.refresh(...args);
    assert.ok(late.signal.aborted);
    assert.equal(view.data, undefined);
    if (args[1] === '/elsewhere') assert.equal(view.notice, 'Local snapshot unavailable');
    const back = view.refresh();
    late.resolve(data);
    await Promise.resolve();
    assert.equal(view.notice, 'Loading…');
    assert.equal(view.data, undefined);
    back.reject(new Error('offline'));
    await Promise.resolve();
    assert.equal(view.notice, 'Snapshot unavailable');
  }
});

test('known PR conflicts rank with failures and are separate from CI counts', () => {
  const checks = { passed: 13, failed: 0, pending: 0, skipped: 0 };
  const makePr = (number, mergeable, state = 'open') => ({ number, repo: 'org/repo', state, mergeable, checks });
  const prs = [makePr(1, null), makePr(2, false), makePr(3, false, 'closed')];
  const overview = rows({ prs }, false, { maximum: 1 });
  assert.equal(overview[0][2].tone, 'error');
  assert.deepEqual(plain(overview), ['#2 open · ⚠ conflict · org/repo', '  ✓13 ✗0 …0 skip 0', '+1 more · /cockpit']);
  const details = plain(rows({ prs, worktrees: { mergedNotCleaned: 5 } }, true));
  assert.ok(details.includes('#1 open · org/repo'));
  assert.ok(details.includes('#3 closed · org/repo'));
  assert.ok(details.includes('🧹 Merged worktrees: 5'));
});

test('both views distinguish PR state from check results', () => {
  const checks = { passed: 1, failed: 0, pending: 0, skipped: 0 };
  for (const detail of [false, true]) {
    const [branch, tickets] = rows({ links: { branch: 'main' }, tickets: [{ key: '#12' }] }, detail);
    assert.deepEqual(branch[1], { text: 'main', tone: 'warning', bold: true });
    assert.deepEqual(tickets.map(p => p.tone), ['base', 'ticket']);
    for (const [extra, expected] of [
      [{}, 'success'], [{ isDraft: true }, 'muted'], [{ state: 'merged' }, 'info'], [{ state: 'closed' }, 'muted'],
    ]) {
      const pr = { number: 42, state: 'open', checks: { ...checks, failed: 1 }, ...extra };
      if (!detail && pr.state !== 'open') {
        assert.deepEqual(rows({ prs: [pr] }), []);
        continue;
      }
      const [heading, counts] = rows({ prs: [pr] }, detail);
      assert.equal(heading[0].tone, 'base');
      assert.equal(heading[1].tone, expected);
      assert.equal(counts[1].tone, 'error');
      const stale = rows({ prs: [{ ...pr, stale: true }] }, detail);
      assert.equal(stale[0][0].tone, 'muted');
      assert.equal(stale[0][1].tone, 'muted');
      assert.ok(stale[1].every(part => part.tone === 'muted'));
    }
  }
});

test('the profile label reads what the root session launched with, from the root or a child', () => {
  const all = {
    ses_named: { metadata: { coordinatorProfile: 'claude' } }, ses_child: { parentID: 'ses_named' }, ses_native: {},
  };
  const sessions = { get: id => all[id], root: id => all[id]?.parentID ?? id };
  assert.equal(profileLabel(sessions, 'ses_named'), 'profile claude');
  assert.equal(profileLabel(sessions, 'ses_child'), 'profile claude');
  assert.equal(profileLabel(sessions, 'ses_native'), 'no named profile');
  assert.equal(profileLabel(sessions, 'ses_missing'), 'profile (unavailable)');
  all.ses_named.metadata.coordinatorProfile = 'private\ntext';
  assert.equal(profileLabel(sessions, 'ses_child'), 'profile (unavailable)');
  delete all.ses_named;
  assert.equal(profileLabel(sessions, 'ses_child'), 'profile (unavailable)');
  assert.equal(profileLabel(sessions, undefined), undefined);
});

test('an idle child stays visible until its last background shell ends', () => {
  const shell = sessionID => ({ sessionID, kind: 'shell', status: 'running', command: 'private' });
  const jobs = ['root', 'other', 'busy', 'child', 'child'].map(shell);
  const data = {
    session: {
      family: () => ['root', 'child', 'busy', 'done'],
      status: id => id === 'busy' ? 'running' : 'idle',
    },
    job: { list: root => root === 'root' ? jobs : [] },
  };
  const visible = () => agentRows(data, 'root');
  assert.deepEqual(visible(), ['busy', 'child']);
  jobs.at(-1).status = 'error';
  assert.deepEqual(visible(), ['busy', 'child']);
  jobs.at(-2).status = 'completed';
  assert.deepEqual(visible(), ['busy']);
  jobs.at(-2).status = 'cancelled';
  assert.deepEqual(visible(), ['busy']);
  data.job.list = () => { throw new Error('unavailable'); };
  assert.deepEqual(visible(), ['busy']);
  delete data.job;
  assert.deepEqual(visible(), ['busy']);
});

// Solid runs in the host. Check the dependency boundary without loading the TUI.
test('limit refresh tracks provider visibility rather than the whole settings object', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  assert.match(source, /const providersEnabled = createMemo\(\(\) => prefs\(\)\.providers\)/u);
  assert.match(source, /resolveProviderOptions\(context\.options, providersEnabled\(\), account\.codex\)/u);
  const refresh = source.slice(source.indexOf('revision()'), source.indexOf('void refreshLimits()'));
  assert.match(refresh, /providerOptions\(\)/u);
  assert.doesNotMatch(refresh, /prefs\(\)/u);
});

// OpenCode hashes this whole graph twice at every terminal start. Load command-only modules with load.mjs instead.
test('the cockpit start graph stays small', () => {
  const seen = new Set();
  const walk = url => {
    if (seen.has(url.href)) return;
    seen.add(url.href);
    const source = readFileSync(url, 'utf8');
    for (const [, path] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.[^'"]+)['"]/gu)) walk(new URL(path, url));
  };
  walk(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url));
  assert.ok(seen.size > 10, 'the walk follows imports');
  assert.ok(seen.size <= 25, `${seen.size} files:\n${[...seen].join('\n')}`);
});
