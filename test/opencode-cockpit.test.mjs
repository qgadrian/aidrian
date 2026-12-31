import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { agentEntries, agentRows, elapsedLabel, familySpend, familySpends, profileLabel, rows, runStart, snapshotLines, spendLabel } from '../plugins/aidrian-opencode-mod/rows.mjs';
import { agentAnimation, agentStatus } from '../plugins/aidrian-opencode-mod/agent-status.mjs';
import { localTarget, memberIds, readSnapshot, snapshotRefresh } from '../plugins/aidrian-opencode-mod/snapshot.mjs';
import { SESSION_ID } from '../plugins/aidrian/lib/fs.mjs';
import { MAX_MEMBERS } from '../plugins/aidrian/lib/session-plan-marks.mjs';
import { preferences, resolveProviderOptions } from '../plugins/aidrian-opencode-mod/settings.mjs';
import { templates } from '../plugins/aidrian-opencode-mod/profiles.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';
import { limitRefresh, sessionUsage, usageLabel } from '../plugins/aidrian-opencode-mod/subscriptions.mjs';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { isWorktreeRow } from '../plugins/aidrian/lib/session-links-writer.mjs';
import { cliCall } from './cli-call.mjs';
import { FOLLOW_EVERY, FOLLOW_FOR, handoffFollow } from '../plugins/aidrian-opencode-mod/handoff-follow.mjs';
import { load } from '../plugins/aidrian-opencode-mod/load.mjs';
import { noteStarted, openStore } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const binary = fileURLToPath(new URL('../plugins/aidrian/bin/aidrian', import.meta.url));
const session = 'ses_CockpitTest';
const plain = lines => lines.map(line => line.map(part => part.text).join(''));

test('idle agent rows use cached details and synchronize only after becoming active', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  const row = source.slice(source.indexOf('function AgentRow('), source.indexOf('function RunningAgents('));
  // Execute the row's setup, without JSX; replay effects as the host changes reactive inputs.
  const setup = row.slice(row.indexOf('const session ='), row.indexOf('const state ='));
  const mount = new Function('props', 'sessions', 'createMemo', 'createEffect', setup);
  const calls = [];
  const cache = new Map();
  const sessions = {
    message: { list: id => cache.get(id) ?? [], sync: async id => { calls.push(id); } },
  };
  const effects = [];
  const props = { id: 'idle-child', state: 'idle', frame: 0 };
  mount(props, sessions, fn => fn, fn => { effects.push(fn); fn(); });
  assert.deepEqual(calls, [], 'opening an uncached idle row must not fetch its transcript');
  assert.ok(effects.length, 'the mounted row must observe a later activity change');
  const update = () => effects.forEach(fn => fn());
  props.state = 'running';
  update();
  assert.deepEqual(calls, ['idle-child']);
  cache.set(props.id, [{ id: 'cached' }]);
  update();
  props.state = 'idle';
  update();
  assert.deepEqual(calls, ['idle-child'], 'cached and idle rows need no further sync');
  props.state = 'waiting';
  cache.clear();
  update();
  assert.deepEqual(calls, ['idle-child', 'idle-child'], 'waiting is active too');
});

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
  // A provisional decision opens with an emoji that is always two cells wide. A scale with a
  // variation selector also measures two cells, but a terminal can draw it as one, so the width
  // cannot tell them apart and the prefix itself is what this holds.
  assert.deepEqual(plain(rows({ decisions: { provisional: 2 } })), ['📜 Provisional decisions: 2']);
});

const counted = (total, complete, rest = {}) => ({ total, complete, inProgress: 0, blocked: 0, pending: total - complete, other: 0, ...rest });

test('the plan row pairs its phase word with the measure that phase calls for, and draws no percentage', () => {
  const base = { tickets: [{ key: '#12' }], audits: { untriaged: 2 } };
  const others = ['Tickets: #12', '🔎 Untriaged findings: 2'];
  const live = { ...base, progress: { plan: 'sidebar-plan.md', phase: 'implementing', slices: counted(4, 2, { inProgress: 1 }) } };
  assert.deepEqual(plain(rows(live)), [...others, '📋 Plan: implementing · 2/4 complete']);
  const row = (phase, slices) => plain(rows({ progress: { plan: 'p.md', phase, slices } })).at(-1);
  assert.equal(row('blocked', counted(4, 1, { blocked: 1 })), '📋 Plan: blocked · 1/4 complete', 'free: a plan can be blocked at any point');
  assert.equal(row('planning', counted(4, 0)), '📋 Plan: planning · 0/4 complete', 'free: open-questions fixes no slice`s status');
  // Where the phase forces the fraction the row shows the task`s size: `not started` is always 0/N, `done` always N/N.
  assert.equal(row('not started', counted(2, 0)), '📋 Plan: not started · 2 slices');
  assert.equal(row('done', counted(4, 4)), '📋 Plan: done · 4 slices');
  assert.equal(row('done', counted(1, 1)), '📋 Plan: done · 1 slice', 'and the noun agrees');
  // `done` forces N/N only while the plan's own status agrees with its slices. A frontmatter that stayed `complete`
  // after `aidrian plan set` reopened a slice still gives `done`, and there the fraction is the one place the
  // discrepancy shows, so the row keeps it rather than reporting the task's size.
  assert.equal(row('done', counted(2, 1, { pending: 1 })), '📋 Plan: done · 1/2 complete', 'a reopened slice under a complete plan still shows');
  assert.equal(row('done', counted(4, 3, { inProgress: 1 })), '📋 Plan: done · 3/4 complete');
  // `in review` is forced to N/N too, and with no record read the row falls back to that fraction.
  assert.equal(row('in review', counted(3, 3)), '📋 Plan: in review · 3/3 complete');
  for (const phase of ['not started', 'implementing', 'blocked', 'planning', 'in review', 'done']) {
    const drawn = row(phase, counted(50, 29));
    assert.ok(!drawn.includes('%'), `the compact row encodes the fraction's own number once: ${drawn}`);
  }
  // A count that is no count draws no measure rather than junk.
  assert.equal(row('implementing', { total: '4', complete: 2 }), '📋 Plan: implementing');
  assert.equal(row('implementing', { total: 4, complete: 2.5 }), '📋 Plan: implementing');
});

// At `in review` every slice is marked complete by definition, so the row shows this machine's review record instead of
// a fraction the phase forces (docs/handoff.md#the-plan-row).
test('the plan row shows the review stage at `in review`, and never a round the snapshot did not read', () => {
  const progress = { plan: 'p.md', phase: 'in review', slices: counted(4, 4) };
  const record = fields => ({ pr: 7, repo: 'acme/notes', tied: true, stage: null, round: 2, maxRounds: 10, open: null, owed: 0, outcome: null, headMoved: false, ...fields });
  const row = review => plain(rows({ progress, review })).at(-1);
  assert.equal(row(record({ stage: 'open', open: 3, outcome: 'fix_required' })), '📋 Plan: in review · round 2 · 3 open');
  assert.equal(row(record({ stage: 'head_moved', open: 3, outcome: 'fix_required', headMoved: true })), '📋 Plan: in review · round 2 · head moved');
  assert.equal(row(record({ stage: 'owed', owed: 1, outcome: 'round_limit' })), '📋 Plan: in review · round 2 · 1 owed');
  assert.equal(row(record({ stage: 'stopped', outcome: 'incomplete' })), '📋 Plan: in review · round 2 · stopped');
  assert.equal(row(record({ stage: 'reviewed', outcome: 'received' })), '📋 Plan: in review · round 2 · reviewed');
  assert.equal(row(record({ stage: null, outcome: 'dispatch' })), '📋 Plan: in review · round 2', 'a round and nothing to say about it');
  // The fallback: no record, a failed read, or a record with no round yet. No round and no finding count is shown.
  for (const review of [null, undefined, record({ round: 0 }), record({ round: null, stage: 'open', open: 3 })]) {
    assert.equal(row(review), '📋 Plan: in review · 4/4 complete', JSON.stringify(review ?? null));
  }
  // A record the row may not read numbers from shows no fact rather than junk, and the round alone where it has one.
  for (const review of [record({ stage: 'open', open: '3' }), record({ stage: 42, open: 3 }), record({ stage: 'constructor' })]) {
    assert.equal(row(review), '📋 Plan: in review · round 2', JSON.stringify(review));
  }
  for (const review of ['round 2 · 3 open', [record({ stage: 'open', open: 3 })], record({ round: '2', stage: 'open', open: 3 })]) {
    assert.equal(row(review), '📋 Plan: in review · 4/4 complete', JSON.stringify(review));
  }
  // The measure stands for this plan's progress, so it draws only where the snapshot proved the pull request is this
  // plan's own work (`tied`). Untied, the row keeps the fraction the phase forced and shows no round and no count at
  // all: another task's review is no measure of this task.
  for (const tied of [false, undefined, null, 'yes', 1]) {
    assert.equal(row(record({ tied, stage: 'open', open: 3 })), '📋 Plan: in review · 4/4 complete', JSON.stringify(tied) ?? 'undefined');
  }
  const untied = plain(rows({ progress, review: record({ tied: false, stage: 'open', open: 3, outcome: 'fix_required' }) }));
  assert.ok(!/round|open|fix_required/u.test(untied.join('\n')), untied.join('\n'));
  // The cap and the exact outcome word belong to the detail panel alone.
  const compact = plain(rows({ progress, review: record({ stage: 'open', open: 3, outcome: 'fix_required' }) })).join('\n');
  assert.ok(!/of 10|fix_required/u.test(compact), compact);
  // Every other phase shows what its own slices say, whatever the record holds.
  for (const phase of ['not started', 'implementing', 'blocked', 'planning', 'done']) {
    const drawn = plain(rows({ progress: { ...progress, phase }, review: record({ stage: 'open', open: 3 }) })).at(-1);
    assert.ok(!/round|open/u.test(drawn), drawn);
  }
});

// The panel has room for what the compact row drops: the sentence that says the count is of slices a caller *marked*,
// with the one percentage any surface draws, and which pull request the round belongs to.
test('the detail panel draws the full sentence, this machine`s record, and the plan`s file name', () => {
  const progress = { plan: 'sidebar-plan.md', phase: 'in review', slices: counted(4, 4) };
  const review = { pr: 1348, repo: 'acme/notes', tied: true, stage: 'owed', round: 2, maxRounds: 10, open: null, owed: 1, outcome: 'fix_required', headMoved: false };
  assert.deepEqual(plain(rows({ progress, review }, true)), [
    '📋 Plan: in review · round 2 · 1 owed',
    '4 of 4 slices marked complete (100%)',
    "acme/notes#1348 · round 2 · this working copy's cap 10 · fix_required · 1 owed · this machine's record",
    'sidebar-plan.md',
  ]);
  const panel = (fields, detail = {}) => plain(rows({ progress: { ...progress, ...fields }, ...detail }, true));
  // No percentage for a finished plan: it is the durable record, not 100% of a live task.
  const done = panel({ phase: 'done', slices: counted(4, 4) });
  assert.deepEqual(done, ['📋 Plan: done · 4 slices', '4 of 4 slices marked complete', 'sidebar-plan.md']);
  assert.ok(!done.join('\n').includes('%'), done.join('\n'));
  // The whole-number floor, so a plan one slice short of finished never reads 100%.
  assert.equal(panel({ phase: 'implementing', slices: counted(3, 2) })[1], '2 of 3 slices marked complete (66%)');
  // The count is multiplied before it is divided: dividing first floors 29 of 50 to 57 beside a fraction that reads 58%.
  assert.equal(panel({ phase: 'implementing', slices: counted(50, 29) })[1], '29 of 50 slices marked complete (58%)');
  // Each line only when it holds something: no record read, no slice to count, no plan name.
  assert.deepEqual(panel({ phase: 'implementing', slices: counted(4, 2) }),
    ['📋 Plan: implementing · 2/4 complete', '2 of 4 slices marked complete (50%)', 'sidebar-plan.md']);
  assert.deepEqual(panel({ phase: 'planning', slices: counted(0, 0) }), ['📋 Plan: planning', 'sidebar-plan.md']);
  assert.deepEqual(panel({ plan: null, slices: counted(2, 1), phase: 'implementing' }), ['📋 Plan: implementing · 1/2 complete', '1 of 2 slices marked complete (50%)']);
  // A record whose values the panel may not read drops the line, or the part it could not read.
  const line = fields => panel({}, { review: { ...review, ...fields } })[2];
  assert.equal(line({ maxRounds: null }), "acme/notes#1348 · round 2 · fix_required · 1 owed · this machine's record", 'no cap read, no cap drawn');
  assert.equal(line({ outcome: null }), "acme/notes#1348 · round 2 · this working copy's cap 10 · 1 owed · this machine's record", 'no step recorded an outcome');
  assert.equal(line({ owed: 0 }), "acme/notes#1348 · round 2 · this working copy's cap 10 · fix_required · this machine's record", 'nothing owed');
  assert.equal(line({ round: '2' }), "acme/notes#1348 · this working copy's cap 10 · fix_required · 1 owed · this machine's record", 'a round that is no count is no round');
  // The cap is never written as a denominator of the round: `maxRounds` is this working copy's config, while the
  // engine takes the cap from the base branch and can lift it, so a valid review can hold round 4 under a configured 3,
  // and `round 4 of 3` would read as a broken count rather than as the two independent numbers it is.
  // A `prs` row the forge refused to refresh: the compact row goes quiet (the plugin withholds the stage), and the
  // panel says why, before every number it was read against the last answer's head.
  assert.equal(line({ fresh: false }), "acme/notes#1348 · head not re-read · round 2 · this working copy's cap 10 · fix_required · 1 owed · this machine's record");
  assert.equal(line({ fresh: true }), "acme/notes#1348 · round 2 · this working copy's cap 10 · fix_required · 1 owed · this machine's record");
  for (const fresh of [undefined, null, 'no', 0]) {
    assert.ok(!line({ fresh }).includes('head not re-read'), `only false says so: ${JSON.stringify(fresh)}`);
  }
  const granted = panel({}, { review: { ...review, round: 4, maxRounds: 3 } })[2];
  assert.equal(granted, "acme/notes#1348 · round 4 · this working copy's cap 3 · fix_required · 1 owed · this machine's record");
  for (const fields of [{}, { round: 4, maxRounds: 3 }, { round: 2, maxRounds: 10 }]) {
    assert.doesNotMatch(panel({}, { review: { ...review, ...fields } }).join('\n'), /round \d+ of \d+/u, JSON.stringify(fields));
  }
  for (const pr of [null, 0, '1348', 1.5]) {
    assert.deepEqual(panel({}, { review: { ...review, pr } }).length, 3, `no pull request to name the record by: ${JSON.stringify(pr)}`);
  }
  // The record is named by **repository and number**: a number alone names a different pull request in every
  // repository, and where the two are not the same task this line is the whole of what the panel says about the review.
  const apart = panel({}, { review: { ...review, tied: false } });
  assert.deepEqual(apart, ['📋 Plan: in review · 4/4 complete', '4 of 4 slices marked complete (100%)',
    "acme/notes#1348 · round 2 · this working copy's cap 10 · fix_required · 1 owed · this machine's record", 'sidebar-plan.md'],
  'the compact row keeps the fraction and the panel still names the record, by its own repository and number');
  for (const repo of [null, '', 42, ['acme/notes']]) {
    assert.equal(line({ repo }), "#1348 · round 2 · this working copy's cap 10 · fix_required · 1 owed · this machine's record",
      `a snapshot that named no repository leaves the number bare: ${JSON.stringify(repo)}`);
  }
  assert.equal(line({ repo: 'other/fork' }), "other/fork#1348 · round 2 · this working copy's cap 10 · fix_required · 1 owed · this machine's record");
  for (const value of [null, undefined, 'x', 42, []]) assert.deepEqual(panel({}, { review: value }).length, 3, String(value));
  // The settings key turns the whole row off, the detail lines with it: the review data has no row of its own.
  assert.deepEqual(plain(rows({ progress, review }, true, { progress: false })), []);
});

test('the plan row stands down for no plan, an unnamed phase, the key off, and a snapshot that predates it', () => {
  const base = { tickets: [{ key: '#12' }], audits: { untriaged: 2 } };
  const others = ['Tickets: #12', '🔎 Untriaged findings: 2'];
  assert.deepEqual(plain(rows(base)), others, 'a snapshot with no progress key at all keeps every other row');
  assert.deepEqual(plain(rows({ ...base, progress: null })), others, 'no plan resolved is unsupported, not failed');
  assert.deepEqual(plain(rows({ ...base, progress: { plan: 'p.md', phase: null, slices: counted(0, 0) } })), others);
  // The failed read keeps the plan's name with no counts, and names the section, as the snapshot's two shapes differ.
  assert.deepEqual(plain(rows({ ...base, progress: { plan: 'p.md', phase: null, slices: null }, errors: ['progress'] })),
    ['Unavailable or partial: progress', ...others]);
  const live = { ...base, progress: { plan: 'p.md', phase: 'implementing', slices: counted(4, 2) } };
  assert.deepEqual(plain(rows(live, false, { progress: false })), others, 'the toggle hides the row alone');
  assert.deepEqual(plain(rows(live, true, { progress: false })), others);
  // With no slice the phase word stands alone, so no fraction ever renders without it.
  assert.deepEqual(plain(rows({ progress: { plan: 'p.md', phase: 'done', slices: counted(0, 0) } })), ['📋 Plan: done']);
  assert.equal(preferences({}).progress, true, 'the row is on until a person turns it off');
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

test('readSnapshot passes one --member per id the target`s members give, read at each call', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'cockpit-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = join(directory, 'argv');
  const fake = join(directory, 'aidrian');
  writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\nprintf '{"session":{"id":"${session}"}}\\n'\n`, { mode: 0o755 });
  const argv = () => readFileSync(log, 'utf8').trim().split('\n');
  const head = ['session', 'snapshot', '--session', session, '--json', '--deadline-ms', '4000'];
  const family = [];
  const target = { binary: fake, directory, session, members: () => family };
  // process-proof: the argument list is what the CLI process receives, which only a process records.
  await readSnapshot(target);
  assert.deepEqual(argv(), head, 'no member, no --member');
  family.push('ses_ChildA', 'ses_ChildB');
  // process-proof: the second call reads the grown family, as a later poll does.
  await readSnapshot(target);
  assert.deepEqual(argv(), [...head, '--member', 'ses_ChildA', '--member', 'ses_ChildB']);
});

test('memberIds passes the loaded family without the root, as session ids, at most 64', () => {
  const children = Array.from({ length: 70 }, (_, index) => `ses_Child${index}`);
  assert.deepEqual(memberIds(['ses_Root', 'ses_A', '--help', 'ses_A', 'ses_B'], 'ses_Root'), ['ses_A', 'ses_B']);
  assert.deepEqual(memberIds(['ses_Root', ...children], 'ses_Root'), children.slice(0, 64));
  assert.deepEqual(memberIds(undefined, 'ses_Root'), []);
  // Every id passed must pass the CLI's SESSION_ID, at most 128 characters, or the snapshot exits 1 and the row blanks.
  const [longest, over] = [`ses_${'a'.repeat(124)}`, `ses_${'a'.repeat(125)}`];
  assert.deepEqual([longest.length, over.length], [128, 129]);
  assert.deepEqual(memberIds(['ses_Root', longest, over], 'ses_Root'), [longest]);
});

// OpenCode's `sessions.family` is the order the TUI remembered each session in: a children load lists them newest first,
// and a child created after it goes on the end, so neither end of the list is the newest.
test('memberIds keeps the 64 most recently created of a 70-child family, whatever order the family lists them in', () => {
  const children = Array.from({ length: 70 }, (_, index) => `ses_Child${index}`);
  const created = new Map(children.map((id, index) => [id, 1_000 + index]));
  const createdOf = (id) => created.get(id);
  const newest = children.slice(-64);
  // A load of the first 69, newest first, then the newest child created live, on the end.
  const loaded = [...children.slice(0, 69).toReversed(), children[69]];
  for (const family of [loaded, children, children.toReversed()]) {
    const passed = memberIds(['ses_Root', ...family], 'ses_Root', createdOf);
    assert.ok(passed.includes(children[69]), 'the newest child is passed');
    assert.deepEqual(new Set(passed), new Set(newest), 'the 64 newest, the 6 oldest left out');
  }
  // A session whose created time the TUI has not loaded is passed only after every one it has.
  const unknown = memberIds(['ses_Root', 'ses_Unknown', ...loaded], 'ses_Root', createdOf);
  assert.ok(!unknown.includes('ses_Unknown') && unknown.includes(children[69]));
});

test('memberIds holds the CLI`s own member limits, imported rather than copied', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/snapshot.mjs', import.meta.url), 'utf8');
  assert.match(source, /import \{[^}]*\bSESSION_ID\b[^}]*\} from '\.\.\/aidrian\/lib\/fs\.mjs'/u);
  assert.match(source, /import \{[^}]*\bMAX_MEMBERS\b[^}]*\} from '\.\.\/aidrian\/lib\/session-family\.mjs'/u);
  assert.doesNotMatch(source, /MAX_MEMBERS = |\{1,12\d\}/u, 'no copy of either limit');
  const children = Array.from({ length: MAX_MEMBERS + 1 }, (_, index) => `ses_Child${index}`);
  assert.equal(memberIds(children, 'ses_Root').length, MAX_MEMBERS);
  const over = `ses_${'a'.repeat(125)}`;
  assert.equal(SESSION_ID.test(over), false);
  assert.deepEqual(memberIds([over], 'ses_Root'), [], 'an id SESSION_ID refuses is never passed');
});

test('a family that grows between refreshes keeps the published rows, the key and the poll', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = {};
  const seen = [];
  const start = snapshotRefresh((data, notice) => Object.assign(view, { data, notice }), (target, signal) => {
    seen.push(target.members());
    view.pending = { ...Promise.withResolvers(), signal };
    return view.pending.promise;
  });
  const family = ['ses_ChildA'];
  const base = localTarget(binary, process.cwd(), session);
  let stop = start({ ...base, members: () => [...family] }, { seconds: 60 });
  t.after(() => stop?.());
  const first = { summary: [], details: [] };
  view.pending.resolve(first);
  await Promise.resolve();
  family.push('ses_ChildB');
  t.mock.timers.tick(60000);
  assert.deepEqual(seen, [['ses_ChildA'], ['ses_ChildA', 'ses_ChildB']], 'the running poll reads the grown family');
  assert.equal(view.data, first);
  const polled = view.pending;
  stop();
  assert.ok(polled.signal.aborted);
  stop = start({ ...base, members: () => ['ses_ChildC'] }, { seconds: 60 });
  assert.deepEqual([view.data, view.notice], [first, 'Loading…'], 'another member list is the same target: the rows stay');
});

test('the cockpit passes its loaded family as the snapshot`s members', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  const cockpit = source.slice(source.indexOf('function Cockpit('), source.indexOf('context.ui.slot('));
  assert.match(cockpit, /members: \(\) => untrack\(\(\) => memberIds\(sessions\.family\(root\(\)\), root\(\), id => sessions\.get\(id\)\?\.time\?\.created\)\)/u);
});

// The first poll runs inside the effect that starts it, and readSnapshot calls `members()` before its first await: a
// tracked family read there would restart the poll, and abort its snapshot, each time the TUI loads another child.
test('the cockpit`s first poll reads the family untracked, so a loaded child does not restart it', async () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  const cockpit = source.slice(source.indexOf('function Cockpit('), source.indexOf('context.ui.slot('));
  const effect = cockpit.slice(cockpit.indexOf('createEffect(() => {\n        revision()'), cockpit.indexOf('return (', cockpit.indexOf('revision()')));
  // A fake of Solid's runtime: reads count only while an effect runs and nothing untracks them.
  let tracking = false;
  const tracked = [];
  const read = (name, value) => { if (tracking) tracked.push(name); return value; };
  const createEffect = fn => { tracking = true; try { fn(); } finally { tracking = false; } };
  const untrack = fn => { const was = tracking; tracking = false; try { return fn(); } finally { tracking = was; } };
  const sessions = {
    family: () => read('sessions.family', [session, 'ses_ChildA', 'ses_ChildB']),
    get: id => read('sessions.get', { time: { created: id.length } }),
  };
  const cleanups = [];
  const members = [];
  // The real refresh with readSnapshot's synchronous start: it reads the members before anything awaits.
  const start = snapshotRefresh(() => {}, target => { members.push(target.members()); return new Promise(() => {}); });
  new Function('createEffect', 'untrack', 'revision', 'localTarget', 'context', 'directory', 'root', 'workspace', 'memberIds',
    'sessions', 'start', 'prefs', 'onCleanup', effect)(
    createEffect, untrack, () => read('revision'), localTarget, { options: { binary } }, () => read('directory', process.cwd()),
    () => read('root', session), () => read('workspace'), memberIds, sessions, start, () => read('prefs', { seconds: 60 }),
    fn => cleanups.push(fn));
  for (const stop of cleanups) stop();
  assert.deepEqual(members, [['ses_ChildA', 'ses_ChildB']], 'the first poll read the family');
  assert.deepEqual(tracked.filter(name => name.startsWith('sessions.')), [], 'no family or session read tracked by the effect');
  assert.ok(tracked.includes('root') && tracked.includes('prefs'), 'the effect still tracks what keys the refresh');
});

// The two progress misses traced on real projects (docs/handoff.md#plan-progress), rebuilt in a disposable repository:
// a main checkout with linked worktrees, a state folder apart from it with the plan in its `plans/`, and the mark made by
// `aidrian plan set` under an OpenCode session id. The row is read as the cockpit reads it, through readSnapshot and the
// real CLI, from the main checkout, and each case reads it once before the mark, so the mark is what decides.
function tracedMiss(t, worktrees) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cockpit-traced-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [main, state] = [join(root, 'project'), join(root, 'state')];
  mkdirSync(join(main, '.aidrian'), { recursive: true });
  mkdirSync(join(state, 'plans'), { recursive: true });
  writeFileSync(join(main, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state } }));
  const steps = [['init', '-q', '-b', 'main'], ['add', '.'], ['commit', '-q', '-m', 'start'],
    ...worktrees.map(([branch, name, base = 'main']) => ['worktree', 'add', '-q', '-b', branch, join(root, name), base])];
  // process-proof: the snapshot lists the worktrees with a real `git worktree list`, so they must be real worktrees.
  for (const args of steps) execFileSync('git', args, { cwd: main, stdio: 'ignore' });
  const plan = (name, { branch, worktree }) => {
    const slices = ['complete', 'in_progress', 'pending'].map((status, index) => `### Slice S${index + 1}\n\n\`\`\`yaml\nslice_id: "S${index + 1}"\nstatus: "${status}"\n\`\`\`\n`);
    const decision = ['workspace_decision:', '  mode: "worktree"', `  branch_name: ${JSON.stringify(branch)}`, `  worktree_path: ${JSON.stringify(worktree)}`, '  rationale: "traced"'];
    writeFileSync(join(state, 'plans', name), `---\nstatus: "ready"\n${decision.join('\n')}\n---\n\n# A plan\n\n${slices.join('\n')}`);
    return join(state, 'plans', name);
  };
  const mark = async (file, id) => {
    const { status, stderr } = await cliCall(['plan', 'set', file, 'S2', 'in_progress'], { cwd: main, env: { ...process.env, OPENCODE: '1', OPENCODE_SESSION_ID: id } });
    assert.deepEqual([status, stderr], [0, ''], 'the mark is made and recorded');
  };
  const planRow = async (members) => plain((await readSnapshot({ binary, directory: main, session: rootId, members })).summary)
    .find((line) => line.startsWith('📋 Plan:'));
  return { root, main, state, plan, mark, planRow };
}
const rootId = 'ses_TracedRoot';

test('traced miss 1 renders a plan row', async (t) => {
  // The plan names the worktree's branch without its `feat/` prefix, and the session wrote no links.jsonl.
  const fx = tracedMiss(t, [['feat/hsk3-like-accept', 'hsk3-like-accept']]);
  const file = fx.plan('hsk3-like-plan.md', { branch: 'hsk3-like-accept', worktree: join(fx.root, 'hsk3-like-accept') });
  // process-proof: the unmarked row, from the CLI the cockpit starts, is the baseline the mark must change.
  assert.equal(await fx.planRow(), undefined, 'unmarked, no group names the plan');
  await fx.mark(file, rootId);
  // process-proof: the marked row, from a fresh CLI run, shows the plans.jsonl record `aidrian plan set` wrote reaching the cockpit.
  assert.match(await fx.planRow() ?? '', /^📋 Plan: implementing/u);
});

test('traced miss 2 renders a plan row', async (t) => {
  // The plan names the task worktree, and the root's only links row names a slice worktree branched from it.
  const fx = tracedMiss(t, [['feat/tbl-task', 'tbl-task'], ['feat/tbl-task-s1', 'tbl-task-s1', 'feat/tbl-task']]);
  const file = fx.plan('tbl-task-implementation.md', { branch: 'feat/tbl-task', worktree: join(fx.root, 'tbl-task') });
  // The row shape the ledger's Bash hook writes for an `aidrian worktree new` (lib/session-links-writer.mjs isWorktreeRow).
  const folder = join(fx.state, 'sessions', rootId);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const link = { at: new Date(Date.now() - 60_000).toISOString(), kind: 'worktree', host: null, path: null, branch: 'feat/tbl-task-s1', cwd: join(fx.root, 'tbl-task-s1') };
  assert.ok(isWorktreeRow(link), 'the row is one the ledger writer writes');
  writeFileSync(join(folder, 'links.jsonl'), `${JSON.stringify(link)}\n`, { mode: 0o600 });
  // process-proof: with the links row alone, the real CLI must still find no plan, or the mark would prove nothing.
  assert.equal(await fx.planRow(), undefined, 'unmarked, the slice worktree the row names is not the plan`s');
  await fx.mark(file, rootId);
  // process-proof: after the mark, the CLI the cockpit starts reads plans.jsonl beside that links row and draws the plan.
  assert.match(await fx.planRow() ?? '', /^📋 Plan: implementing/u);
});

test('a child`s mark renders on the root`s row through members', async (t) => {
  const child = 'ses_TracedChild';
  const fx = tracedMiss(t, [['feat/hsk3-like-accept', 'hsk3-like-accept']]);
  const file = fx.plan('hsk3-like-plan.md', { branch: 'hsk3-like-accept', worktree: join(fx.root, 'hsk3-like-accept') });
  // process-proof: before the child marks, even the member's id passed finds no plan through the real CLI.
  assert.equal(await fx.planRow(() => [child]), undefined, 'unmarked, the member names no plan');
  await fx.mark(file, child);
  // process-proof: the root's row without its loaded family must not show the child's mark, read by the real CLI.
  assert.equal(await fx.planRow(), undefined, 'a child`s mark reaches the root only through members');
  // process-proof: the `--member` argument readSnapshot passes is what lets the real CLI read the child's plans.jsonl.
  assert.match(await fx.planRow(() => [child]) ?? '', /^📋 Plan: implementing/u);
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
    ses_named: { agent: coordinator, metadata: { coordinatorProfile: 'claude' } },
    ses_child: { parentID: 'ses_named' }, ses_native: {},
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

// A profile's two halves are recorded apart, and the root's own agent decides which of them governs it: a dispatch from
// another primary is routed from the root's routing record, and only a coordinator root is restricted by
// `coordinatorProfile` (`applyChoices` in orchestration.mjs). A name recorded under the key the other half reads
// governs no dispatch there, so the row answers "what am I using" with no profile rather than naming one.
test('the profile label says whether the profile governs the root or only the agents it spawns', () => {
  const record = { profile: 'openai', models: { 'aidrian-explorer': { model: 'openai/gpt-6.3-astra' } } };
  const applied = { coordinatorProfile: 'openai', aidrianModels: {}, coordinatorProfileApplied: true };
  const label = (agent, metadata) => {
    const root = { id: 'ses_root', agent, metadata };
    return profileLabel({ get: id => id === root.id ? root : undefined, root: id => id }, root.id);
  };
  assert.equal(label('build', { aidrianRouting: record }), 'profile openai · subagents');
  assert.equal(label(coordinator, { coordinatorProfile: 'openai' }), 'profile openai');
  // The root a coordinator apply followed by an agent switch leaves behind: its restriction governs no dispatch now.
  assert.equal(label('build', applied), 'no named profile');
  // The inert mirror: on a coordinator root the record routes nothing, so it names nothing either.
  assert.equal(label(coordinator, { aidrianRouting: record }), 'no named profile');
  assert.equal(label('build', {}), 'no named profile');
  assert.equal(label(coordinator, undefined), 'no named profile');
  assert.equal(profileLabel({ get: () => undefined, root: id => id }, 'ses_root'), 'profile (unavailable)');
  // A root carrying both keys reports the one that routes there, and never the other's name.
  assert.equal(label('build', { ...applied, aidrianRouting: { ...record, profile: 'openai-low' } }),
    'profile openai-low · subagents');
  assert.equal(label(coordinator, { ...applied, aidrianRouting: { ...record, profile: 'openai-low' } }), 'profile openai');
  // A name the gate rejects, and a record no writer of this plugin left, reach the label no more than a routed name does.
  assert.equal(label('build', { aidrianRouting: { ...record, profile: 'private\ntext' } }), 'profile (unavailable)');
  assert.equal(label('build', { aidrianRouting: 'private text' }), 'no named profile');
  // A root started from the configured default agent records no agent, and which half governs it then depends on the
  // caller the hook pairs with that unset value, which no cockpit API reads. So a name under either key says nothing by
  // itself about what governs this root: this row reads no configured default, which the Apply default profile command
  // resolves from the terminal's own data store, and the row reports that rather than asserting one half of a profile.
  for (const agent of [null, undefined]) {
    assert.equal(label(agent, { aidrianRouting: record }), 'profile (unavailable)', String(agent));
    assert.equal(label(agent, { coordinatorProfile: 'openai' }), 'profile (unavailable)', String(agent));
    assert.equal(label(agent, { ...applied, aidrianRouting: { ...record, profile: 'openai-low' } }),
      'profile (unavailable)', String(agent));
    // With neither half named, every reading of such a root agrees that no profile governs it.
    assert.equal(label(agent, {}), 'no named profile', String(agent));
    assert.equal(label(agent, undefined), 'no named profile', String(agent));
    assert.equal(label(agent, { aidrianRouting: 'private text' }), 'no named profile', String(agent));
  }
});

// The slot truncates rather than wraps, and at 100 columns this label is the only cockpit text left on screen
// (docs/providers/opencode.md), so the note is held to a budget rather than to whatever a profile name costs.
test('a routed label stays inside the status row and reads the root once', () => {
  let roots = 0;
  const root = { id: 'ses_root', agent: 'build', metadata: { aidrianRouting: { profile: 'openai' } } };
  const sessions = {
    get: id => id === root.id ? root : undefined,
    root: id => { roots += 1; return id; },
  };
  const widths = Object.keys(templates).map(profile => {
    root.metadata.aidrianRouting = { profile };
    return [...profileLabel(sessions, root.id)].length;
  });
  assert.ok(Math.max(...widths) <= 35, `shipped profile labels run to ${Math.max(...widths)} columns`);
  assert.equal(roots, widths.length);
  // Solid runs in the host: the setting that hides the row is the slot's own gate, so nothing is read while it is off.
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  assert.match(source, /prefs\(\)\.profile \? profileLabel\(sessions, props\.sessionID\) : undefined/u);
});

function mountedLimits(t, { discovery, publication } = {}) {
  const reads = { go: [], codex: [], claude: [] };
  const writes = [];
  const views = [];
  const discoveries = [];
  function read(source, input, signal) {
    const request = { ...Promise.withResolvers(), input, signal };
    reads[source].push(request);
    return request.promise;
  }
  const owner = limitRefresh((groups, loaded) => views.push({ groups, loaded }),
    (location, signal) => read('go', location, signal), {
      findCodex: async () => { discoveries.push('lookup'); return discovery ?? '/fake/discovered'; },
      readCodex: (binary, signal) => read('codex', binary, signal),
      last: source => read('claude', source),
      publish: async (source, limits, at) => { writes.push({ source, limits, at }); return publication; },
    });
  t.after(owner.dispose);
  const sessions = {
    root: () => 'root', family: () => ['child'], get: () => ({}),
    message: { list: id => id === 'root' ? [] : [{ type: 'assistant', model: { providerID: 'openai' } }] },
  };
  function update({ revision = 0, directory = process.cwd(), saved, codex = null, ...config } = {}) {
    const cli = { providerUsage: {
      alwaysShowProviders: ['openai', 'anthropic'], codexBinary: '/fake/codex', shareLimits: true, ...config,
    } };
    const prefs = preferences(cli, saved);
    const options = resolveProviderOptions(cli, prefs.providers, codex);
    const usage = sessionUsage(sessions, 'root', options, prefs.family);
    owner.update(options, revision, { directory }, usage.map(row => row.id));
    return { usage, prefs };
  }
  const counts = () => [reads.go.length, reads.codex.length, reads.claude.length];
  return { ...reads, writes, views, discoveries, update, counts, dispose: owner.dispose };
}

async function settle(view, index, percent) {
  const limit = { kind: 'five_hour', percent, resetsAt: Date.now() + 3600000 };
  view.go[index].resolve({ rolling: limit });
  view.codex[index].resolve([limit]);
  view.claude[index].resolve([{ ...limit, at: Date.now() }]);
  await setImmediate();
}

test('one read per source survives unrelated settings; only the newest revision publishes and polls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = mountedLimits(t);
  view.update();
  assert.deepEqual(view.counts(), [1, 1, 1]);
  assert.deepEqual(view.go[0].input, { directory: process.cwd() });
  assert.equal(view.codex[0].input, '/fake/codex');
  assert.equal(view.claude[0].input, 'anthropic');
  const unrelated = { saved: { prs: false, seconds: 30, showEmpty: false }, showNoSessionUsage: false };
  view.update(unrelated);
  assert.deepEqual(view.counts(), [1, 1, 1]);
  assert.equal(view.go[0].signal.aborted, false);
  assert.equal(view.codex[0].signal.aborted, false);
  assert.deepEqual(view.views, [{ groups: [], loaded: false }]);

  view.update({ revision: 1 });
  assert.deepEqual(view.counts(), [2, 2, 2]);
  assert.ok(view.go[0].signal.aborted && view.codex[0].signal.aborted);
  await settle(view, 1, 42);
  const latest = view.views.at(-1);
  assert.equal(latest.loaded, true);
  assert.deepEqual(latest.groups.map(g => [g.id, g.limits[0].percent]),
    [['openai', 42], ['anthropic', 42], ['opencode-go', 42]]);
  t.mock.timers.tick(60000);
  view.update({ ...unrelated, revision: 1 });
  await settle(view, 0, 7);
  // The manual refresh neither cleared the display nor accepted the superseded reading.
  assert.equal(view.views.length, 2);
  assert.equal(view.views.at(-1), latest);
  assert.deepEqual(view.writes.map(w => [w.source, w.limits[0].percent]), [['openai', 42]]);
  t.mock.timers.tick(59999);
  assert.deepEqual(view.counts(), [2, 2, 2]);
  t.mock.timers.tick(1);
  assert.deepEqual(view.counts(), [3, 3, 3]);
  t.mock.timers.tick(60000);
  assert.deepEqual(view.counts(), [3, 3, 3], 'no poll from the stale read');
  view.dispose();
  assert.ok(view.go[2].signal.aborted && view.codex[2].signal.aborted);
  await settle(view, 2, 90);
  t.mock.timers.tick(240000);
  assert.deepEqual(view.counts(), [3, 3, 3]);
  assert.equal(view.views.length, 2, 'the disposed mount drew nothing more, and no refresh blanked it');
  assert.equal(view.writes.length, 1);
  assert.deepEqual(view.discoveries, []);
});

test('location, saved visibility and ordered IDs invalidate pending limits and clear old rows', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = mountedLimits(t);
  view.update();
  await settle(view, 0, 23);
  view.update({ alwaysShowProviders: ['anthropic', 'openai'] });
  assert.deepEqual(view.counts(), [2, 2, 2]);
  // A reordered provider list restarts the reads and answers for the same accounts, so the readings
  // on display stay until this round replaces them.
  assert.equal(view.views.at(-1).groups[0].limits[0].percent, 23);
  assert.equal(view.views.at(-1).loaded, true);
  assert.deepEqual(view.views.at(-1).groups.map(g => g.id), ['openai', 'anthropic', 'opencode-go']);
  view.update({ directory: '/elsewhere', alwaysShowProviders: ['anthropic', 'openai'] });
  assert.ok(view.go[1].signal.aborted && view.codex[1].signal.aborted);
  await settle(view, 1, 99);
  t.mock.timers.tick(120000);
  assert.deepEqual(view.counts(), [2, 2, 2]);
  view.update({ enabled: false, saved: { providers: true } });
  assert.deepEqual(view.counts(), [3, 3, 3]);
  view.update({ saved: { providers: false } });
  assert.ok(view.go[2].signal.aborted && view.codex[2].signal.aborted);
  await settle(view, 2, 80);
  t.mock.timers.tick(120000);
  assert.deepEqual(view.counts(), [3, 3, 3]);
  assert.equal(view.views.filter(v => v.loaded).length, 1);
  assert.deepEqual(view.views.at(-1), { groups: [], loaded: false });
  assert.equal(view.writes.length, 1);
});

test('Go before usage, family and pin eligibility, saved Codex choice, binary and sharing control reads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = mountedLimits(t);
  view.update({ alwaysShowProviders: [] });
  assert.deepEqual(view.counts(), [1, 0, 0]);
  view.update({ alwaysShowProviders: ['anthropic'], saved: { family: true } });
  assert.deepEqual(view.counts(), [2, 1, 1]);
  assert.ok(view.go[0].signal.aborted);
  view.update({ goLimits: false });
  assert.deepEqual(view.counts(), [2, 2, 2]);
  assert.ok(view.go[1].signal.aborted && view.codex[0].signal.aborted);
  view.update({ goLimits: false, codex: false });
  assert.deepEqual(view.counts(), [2, 2, 3]);
  assert.ok(view.codex[1].signal.aborted);
  view.update({ goLimits: false, codex: false, shareLimits: false });
  await setImmediate();
  assert.deepEqual(view.counts(), [2, 2, 3]);
  assert.deepEqual(view.views.at(-1), { groups: [], loaded: true });
  view.update({ goLimits: false, shareLimits: false });
  view.update({ goLimits: false, shareLimits: false, codexBinary: '/fake/other' });
  assert.deepEqual(view.counts(), [2, 4, 3]);
  assert.ok(view.codex[2].signal.aborted);
  assert.equal(view.codex[3].input, '/fake/other');
  view.codex[3].resolve([{ kind: 'five_hour', percent: 5, resetsAt: Date.now() + 60000 }]);
  await setImmediate();
  assert.equal(view.views.at(-1).groups[0].limits[0].percent, 5);
  assert.deepEqual(view.writes, []);
  assert.deepEqual(view.discoveries, []);
  view.update({ codexBinary: undefined, codex: true, alwaysShowProviders: [] });
  await setImmediate();
  assert.deepEqual(view.discoveries, ['lookup']);
  assert.equal(view.codex[4].input, '/fake/discovered');
  assert.deepEqual(view.counts(), [3, 5, 3]);
  view.update({ codexBinary: undefined, codex: true, alwaysShowProviders: [], revision: 1 });
  view.dispose();
  await setImmediate();
  assert.equal(view.discoveries.length, 2);
  assert.equal(view.codex.length, 5, 'a lookup completing after disposal cannot start Codex');
});

function mockDeadlines(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', ms => {
    const controller = new AbortController();
    deadlines.push({ ms, controller });
    return controller.signal;
  });
  return deadlines;
}

test('a mixed timeout keeps timely sources, rejects late readings and polls once after two minutes', async t => {
  const deadlines = mockDeadlines(t);
  const publication = Promise.withResolvers();
  const view = mountedLimits(t, { publication: publication.promise });
  const limit = { kind: 'five_hour', percent: 42, resetsAt: Date.now() + 3600000 };
  view.update();
  view.claude[0].resolve([{ ...limit, at: Date.now() }]);
  view.codex[0].resolve([limit]);
  await setImmediate();
  assert.equal(view.writes.length, 1, 'sharing started while the reading was current');
  assert.equal(view.views.length, 1);
  assert.equal(deadlines[0].ms, 15000);
  deadlines[0].controller.abort();
  await setImmediate();
  const timely = view.views.at(-1);
  assert.deepEqual(timely.groups.map(g => g.id), ['openai', 'anthropic']);
  assert.equal(timely.loaded, true);
  t.mock.timers.tick(119999);
  assert.deepEqual(view.counts(), [1, 1, 1]);
  t.mock.timers.tick(1);
  assert.deepEqual(view.counts(), [2, 2, 2]);

  view.go[0].resolve({ rolling: limit });
  publication.reject(new Error('cache unavailable'));
  await setImmediate();
  assert.equal(view.views.at(-1), timely);
  assert.deepEqual(timely.groups.map(g => g.id), ['openai', 'anthropic']);
  assert.equal(view.writes.length, 1);
  view.go[1].resolve({ rolling: limit });
  await setImmediate();
  deadlines[1].controller.abort();
  await setImmediate();
  // Go answered this round; the two that timed out keep the readings of the round before, which the
  // sidebar shows with their age rather than dropping to "No account limit reading".
  assert.deepEqual(view.views.at(-1).groups.map(g => g.id), ['opencode-go', 'openai', 'anthropic']);
  view.codex[1].resolve([{ ...limit, percent: 7 }]);
  view.claude[1].resolve([{ ...limit, percent: 7, at: Date.now() }]);
  await setImmediate();
  const kept = view.views.at(-1).groups;
  assert.deepEqual(kept.map(g => g.id), ['opencode-go', 'openai', 'anthropic']);
  assert.deepEqual(kept.filter(g => g.id !== 'opencode-go').map(g => g.limits[0].percent), [42, 42],
    'the late readings are still rejected, and the kept ones are the timely ones, not those');
  assert.equal(view.writes.length, 1);
  t.mock.timers.tick(120000);
  assert.deepEqual(view.counts(), [3, 3, 3]);
  view.claude[2].resolve([{ ...limit, at: Date.now() }]);
  await setImmediate();
  view.dispose();
  view.go[2].resolve({ rolling: limit });
  view.codex[2].resolve([limit]);
  await setImmediate();
  assert.equal(view.views.length, 3, 'disposal discards even the timely part of the batch');
  assert.equal(view.writes.length, 1);
  t.mock.timers.tick(120000);
  assert.deepEqual(view.counts(), [3, 3, 3]);
});

test('a first timeout completes empty for pins; independent mounts keep partial results and cancel their own timers', async t => {
  const deadlines = mockDeadlines(t);
  const first = mountedLimits(t);
  const second = mountedLimits(t);
  const { usage, prefs } = first.update({ showNoSessionUsage: false });
  assert.deepEqual(usage.map(row => [row.id, usageLabel(row, prefs.showEmpty)]), [['openai', ''], ['anthropic', '']]);
  second.update();
  assert.deepEqual(deadlines.map(d => d.ms), [15000, 15000]);
  deadlines[0].controller.abort();
  assert.ok(first.go[0].signal.aborted && first.codex[0].signal.aborted);
  assert.equal(second.go[0].signal.aborted, false);
  await setImmediate();
  assert.deepEqual(first.views, [{ groups: [], loaded: false }, { groups: [], loaded: true }]);
  await settle(first, 0, 90);
  assert.equal(first.views.length, 2);
  assert.deepEqual(first.views.at(-1), { groups: [], loaded: true });
  assert.deepEqual(first.writes, []);
  second.codex[0].reject(new Error('offline'));
  await settle(second, 0, 31);
  assert.deepEqual(second.views.at(-1).groups.map(g => g.id), ['anthropic', 'opencode-go']);
  assert.deepEqual(second.writes, []);
  second.dispose();
  t.mock.timers.tick(120000);
  assert.deepEqual(first.counts(), [2, 2, 2]);
  assert.deepEqual(second.counts(), [1, 1, 1]);
});

test('a source that leaves the eligible list loses its reading, and the others keep theirs', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = mountedLimits(t);
  view.update();
  await settle(view, 0, 23);
  assert.deepEqual(view.views.at(-1).groups.map(g => g.id), ['openai', 'anthropic', 'opencode-go']);
  // Unpinning Anthropic takes it out of the eligible list without changing what the other readings
  // are about: nothing follows that provider now, so its reading goes and the others stay.
  view.update({ alwaysShowProviders: ['openai'] });
  const latest = view.views.at(-1);
  assert.deepEqual(latest.groups.map(g => [g.id, g.limits[0].percent]), [['openai', 23], ['opencode-go', 23]]);
  assert.equal(latest.loaded, true, 'without pretending nothing has been read');
});

test('an empty cache read keeps the reading it cannot replace, with the time it was taken', async t => {
  const deadlines = mockDeadlines(t);
  const view = mountedLimits(t);
  view.update({ codex: false });
  const at = Date.now();
  view.go[0].resolve();
  view.claude[0].resolve([{ kind: 'five_hour', percent: 31, at, resetsAt: at + 3600000 }]);
  await setImmediate();
  assert.equal(view.views.at(-1).groups[0].limits[0].percent, 31);
  t.mock.timers.tick(120000);
  view.claude[1].resolve([]);
  await setImmediate();
  deadlines[1].controller.abort();
  view.go[1].reject(new Error('late'));
  await setImmediate();
  const latest = view.views.at(-1);
  assert.deepEqual(latest.groups.map(g => g.id), ['anthropic'], 'the cache had nothing newer to say');
  assert.equal(latest.groups[0].limits[0].percent, 31, 'so the reading stays on display');
  assert.equal(latest.groups[0].limits[0].at, at, 'with the time it was taken, which dates it in the sidebar');
  assert.equal(latest.loaded, true);
  assert.equal(view.views.length, 3);
  assert.deepEqual(view.writes, []);
});

test('a new location, limit setting or enabled source carries no reading over from the one before', async t => {
  const deadlines = mockDeadlines(t);
  const view = mountedLimits(t);
  view.update({ codex: false });
  const at = Date.now();
  view.go[0].resolve();
  view.claude[0].resolve([{ kind: 'five_hour', percent: 31, at, resetsAt: at + 3600000 }]);
  await setImmediate();
  assert.equal(view.views.at(-1).groups.length, 1);
  // Refresh cockpit restarts the reads and invalidates nothing, so a failed manual refresh after a
  // good one leaves the sidebar as it was rather than emptying it.
  view.update({ codex: false, revision: 1 });
  assert.equal(view.views.at(-1).groups[0].limits[0].percent, 31, 'the refresh did not clear the display');
  view.go[1].reject(new Error('unavailable'));
  view.claude[1].resolve([]);
  await setImmediate();
  assert.equal(view.views.at(-1).groups[0].limits[0].at, at, 'and the failed refresh kept the reading');

  // Turning a source on asks a different question: the earlier reading is not an answer to it.
  view.update({ codex: true });
  assert.deepEqual(view.views.at(-1), { groups: [], loaded: false });
  view.go[2].resolve();
  view.claude[2].resolve([]);
  view.codex[0].resolve([]);
  await setImmediate();
  assert.deepEqual(view.views.at(-1), { groups: [], loaded: true },
    'and the refresh that follows it completes with nothing brought back');
});

test('an already expired batch completes without starting lookups', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
  const view = mountedLimits(t);
  view.update({ codexBinary: undefined, codex: true });
  await setImmediate();
  assert.deepEqual(view.counts(), [0, 0, 0]);
  assert.deepEqual(view.discoveries, []);
  assert.deepEqual(view.views.at(-1), { groups: [], loaded: true });
});

test('stalled discovery cannot hold the next poll or launch Codex after its deadline', async t => {
  const deadlines = mockDeadlines(t);
  const discovery = Promise.withResolvers();
  const view = mountedLimits(t, { discovery: discovery.promise });
  view.update({ codexBinary: undefined, codex: true });
  const limit = { kind: 'five_hour', percent: 12, resetsAt: Date.now() + 3600000 };
  view.go[0].resolve({ rolling: limit });
  view.claude[0].resolve([{ ...limit, at: Date.now() }]);
  await setImmediate();
  deadlines[0].controller.abort();
  await setImmediate();
  const timely = view.views.at(-1);
  assert.deepEqual(timely.groups.map(g => g.id), ['anthropic', 'opencode-go']);
  t.mock.timers.tick(119999);
  assert.deepEqual(view.counts(), [1, 0, 1]);
  assert.equal(view.discoveries.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(view.counts(), [2, 0, 2]);
  assert.equal(view.discoveries.length, 2);
  discovery.resolve('/fake/discovered');
  await setImmediate();
  assert.deepEqual(view.counts(), [2, 1, 2]);
  assert.equal(view.codex[0].signal, view.go[1].signal, 'only the current lookup starts a read');
  assert.equal(view.views.at(-1), timely);
  assert.deepEqual(view.writes, []);
  t.mock.timers.tick(120000);
  assert.deepEqual(view.counts(), [2, 1, 2], 'late discovery cannot schedule another poll');
});

// A row says how long it has been working, and the work it is doing is the ask it was last given: a session asked again
// is working on the newer ask, not on the one it finished with.
test('runStart takes the last ask of a session, and the first message when it has none of its own', () => {
  const at = time => ({ type: 'user', time: { created: time } });
  const reply = time => ({ type: 'assistant', time: { created: time } });
  assert.equal(runStart([at(100), reply(200)]), 100);
  assert.equal(runStart([at(100), reply(200), at(300), reply(400)]), 300, 'the newer ask');
  assert.equal(runStart([{ role: 'user', time: { created: 50 } }]), 50, 'either way a message names its role');
  assert.equal(runStart([reply(200), reply(300)]), null, 'replies alone date nothing: the cache may hold no ask of a long run');
  assert.equal(runStart([]), null, 'messages not loaded yet are no start');
  assert.equal(runStart(undefined), null);
  assert.equal(runStart([{ type: 'user' }, { type: 'user', time: {} }]), null, 'a message with no time is no start');
});

// The host keeps a prompt waiting to be delivered in the same cache as the messages. Counting from one would restart the
// clock on work that never paused: an agent forty minutes into an ask would read as seconds old the moment a follow-up
// was typed.
test('runStart leaves out a prompt that is only queued', () => {
  const messages = [
    { id: 'm1', type: 'user', time: { created: 100 } },
    { id: 'm2', type: 'assistant', time: { created: 200 } },
    { id: 'm3', type: 'user', time: { created: 900 } },
  ];
  assert.equal(runStart(messages), 900, 'with nothing queued, the newest ask is the ask');
  assert.equal(runStart(messages, new Set(['m3'])), 100, 'queued, so the ask it is working on is the older one');
  assert.equal(runStart(messages, new Set(['m1', 'm3'])), null, 'with every ask queued, nothing dates the work');
});

// A duration that counted from when the sidebar first looked would read as the work's age without being it, so a row
// with no start shows none. A clock that moved backwards has no duration either.
test('elapsedLabel reads in seconds, minutes, then hours, and refuses what it cannot date', () => {
  assert.equal(elapsedLabel(0, 0), '0s');
  assert.equal(elapsedLabel(0, 59_000), '59s');
  assert.equal(elapsedLabel(0, 60_000), '1m00s');
  assert.equal(elapsedLabel(0, 192_000), '3m12s');
  assert.equal(elapsedLabel(0, 3_599_000), '59m59s');
  assert.equal(elapsedLabel(0, 3_600_000), '1h00m');
  assert.equal(elapsedLabel(0, 3_900_000), '1h05m');
  assert.equal(elapsedLabel(0, 90_000_000), '25h00m', 'a long run is still hours, not days');
  assert.equal(elapsedLabel(null, 1000), null);
  assert.equal(elapsedLabel(1000, null), null);
  assert.equal(elapsedLabel(2000, 1000), null, 'a start ahead of the clock dates nothing');
});

// The host sums a family's cost for a root session alone, and every agent row is a descendant, so asking it for a row's
// cost gives that row's own and nothing of the agents it dispatched: an agent that spent a little and delegated a lot
// would read as the little.
test('familySpend adds what an agent dispatched to what it spent itself', () => {
  const entries = [
    { id: 'root', parentID: undefined, cost: 1 },
    { id: 'a', parentID: 'root', cost: 2 },
    { id: 'a1', parentID: 'a', cost: 3 },
    { id: 'a1x', parentID: 'a1', cost: 4 },
    { id: 'b', parentID: 'root', cost: 10 },
  ];
  assert.equal(familySpend(entries, 'a'), 9, 'its own, its child`s and its grandchild`s');
  assert.equal(familySpend(entries, 'a1'), 7);
  assert.equal(familySpend(entries, 'a1x'), 4, 'a leaf is its own cost');
  assert.equal(familySpend(entries, 'b'), 10);
  assert.equal(familySpend(entries, 'root'), 20, 'the whole family, when the root is asked for');
  assert.equal(familySpend(entries, 'gone'), null, 'a session the family does not hold is no sum');
  assert.equal(familySpend([], 'a'), null);
  assert.equal(familySpend(undefined, 'a'), null);
});

// Every row of a view reads its total out of one walk: a family of a hundred children is walked once a render, not once
// a row, and no sibling's cost rebuilds the index for the rest.
test('familySpends answers for the whole family in one walk', () => {
  const entries = [{ id: 'root', cost: 1 }, { id: 'a', parentID: 'root', cost: 2 }, { id: 'a1', parentID: 'a', cost: 3 }];
  assert.deepEqual([...familySpends(entries).entries()].sort(), [['a', 5], ['a1', 3], ['root', 6]]);
  assert.deepEqual([...familySpends([]).entries()], []);
  assert.deepEqual([...familySpends(undefined).entries()], []);
  const wide = [{ id: 'root', cost: 0 }, ...Array.from({ length: 500 }, (_, index) => ({ id: `c${index}`, parentID: 'root', cost: 1 }))];
  assert.equal(familySpends(wide).get('root'), 500, 'a wide family is one walk, not one a row');
});

// A session the host prices nothing for counts as nothing rather than stopping the sum, and a parent link that leads
// back into the family is followed once rather than for ever.
test('familySpend counts an unpriced session as nothing and survives a cycle', () => {
  assert.equal(familySpend([{ id: 'a', parentID: 'root' }, { id: 'a1', parentID: 'a', cost: 5 }], 'a'), 5);
  assert.equal(familySpend([{ id: 'a', parentID: 'root', cost: Number.NaN }, { id: 'a1', parentID: 'a', cost: 5 }], 'a'), 5);
  // A parent link that leads back into the family is followed once. Which total a cycle leaves depends on where the walk
  // began, which a session family cannot produce: the host gives a session one parent when it makes it.
  assert.equal(familySpend([{ id: 'a', parentID: 'a1', cost: 1 }, { id: 'a1', parentID: 'a', cost: 2 }], 'a'), 3);
  assert.equal(familySpend([{ id: 'a', parentID: 'root', cost: 1 }, null, 'text', { parentID: 'a', cost: 9 }], 'a'), 1);
});

// The host reports zero both for a model it has no price for and for a run that cost nothing, so a zero says nothing a
// reader can act on and is left out, as the cockpit's provider rows leave it out. A figure too small to write says so
// rather than rounding to nothing, since `$0.0000` would read as free.
test('spendLabel shows money, says when it is too small to write, and shows nothing for a zero', () => {
  // At least this much: the sum covers the sessions the host has loaded, so it can rise and never fall.
  assert.equal(spendLabel(0.1234), '$0.1234+');
  assert.equal(spendLabel(12), '$12.0000+');
  assert.equal(spendLabel(0.00005), '$0.0001+');
  assert.equal(spendLabel(0.00004), '<$0.0001', 'already a bound, so it takes no second mark');
  assert.equal(spendLabel(0), null, 'a reported zero is a price the host does not have, not a free run');
  assert.equal(spendLabel(-1), null);
  assert.equal(spendLabel(null), null);
  assert.equal(spendLabel(undefined), null);
  assert.equal(spendLabel(Number.NaN), null);
});

// The cache a row reads is whatever the host has: history, a page of it, or live events alone, and nothing in it says
// which. Dating from the oldest reply it happens to hold would read as the age of the work without being it, whether
// that cache was paged in during a long run or built from one live step.
test('runStart dates nothing from a cache that holds replies alone', () => {
  const reply = index => ({ id: `m${index}`, type: 'assistant', time: { created: 1000 + index } });
  assert.equal(runStart([reply(0)]), null, 'one live step is no start');
  assert.equal(runStart(Array.from({ length: 20 }, (_, index) => reply(index))), null, 'nor is a page of them');
  assert.equal(runStart([...Array.from({ length: 20 }, (_, index) => reply(index)), { id: 'ask', type: 'user', time: { created: 5000 } }]), 5000);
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

test('agent lists keep work first and idle only in the panel, without inventing outcomes', () => {
  const states = { busy: 'running', wait: 'idle', idle: 'idle', unknown: 'retry' };
  const jobs = ['wait', 'unknown', 'outside', 'busy'].map(sessionID => ({ sessionID, kind: 'shell', status: 'running' }));
  const data = {
    session: {
      family: () => ['root', 'idle', 'unknown', 'wait', 'busy', 'busy'],
      status: id => states[id],
    },
    job: { list: () => jobs },
  };
  const running = { id: 'busy', state: 'running' };
  const waiting = { id: 'wait', state: 'waiting' };
  const idle = { id: 'idle', state: 'idle' };
  assert.deepEqual(agentEntries(data, 'root'), [running, waiting]);
  assert.deepEqual(agentEntries(data, 'root', true), [running, waiting, idle]);
  states.wait = 'running';
  assert.deepEqual(agentEntries(data, 'root'), [{ id: 'wait', state: 'running' }, running]);
  states.busy = 'idle';
  assert.deepEqual(agentEntries(data, 'root'), [{ id: 'wait', state: 'running' }, { id: 'busy', state: 'waiting' }]);
  jobs.length = 0;
  assert.deepEqual(agentEntries(data, 'root'), [{ id: 'wait', state: 'running' }]);
  assert.deepEqual(agentEntries(data, 'root', true), [{ id: 'wait', state: 'running' }, idle, { id: 'busy', state: 'idle' }]);
  data.job.list = () => { throw new Error('unavailable'); };
  assert.deepEqual(agentEntries(data, 'root', true), [{ id: 'wait', state: 'running' }, idle, { id: 'busy', state: 'idle' }]);
  states.wait = 'idle';
  assert.deepEqual(agentEntries(data, 'root'), []);
  assert.deepEqual(agentEntries(data, 'root', true), [idle, { id: 'wait', state: 'idle' }, { id: 'busy', state: 'idle' }]);
});

test('agent animation runs only when needed, shares ticks, resets and cannot outlive disposal', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const start = t.mock.method(globalThis, 'setInterval');
  const clear = t.mock.method(globalThis, 'clearInterval');
  const frames = [];
  const animation = agentAnimation(frame => frames.push(agentStatus('running', frame).glyph));
  animation.update(false);
  assert.equal(start.mock.callCount(), 0);
  animation.update(true);
  animation.update(true);
  assert.equal(start.mock.callCount(), 1, 'another running row shares the clock');
  t.mock.timers.tick(160);
  t.mock.timers.tick(160);
  t.mock.timers.tick(160);
  t.mock.timers.tick(160);
  assert.deepEqual(frames, ['◐', '◓', '◑', '◒', '◐']);
  animation.update(false);
  assert.equal(clear.mock.callCount(), 1);
  const stopped = [...frames];
  t.mock.timers.tick(1600);
  assert.deepEqual(frames, stopped, 'idle, waiting or an empty list leaves no ticking timer');
  animation.update(true);
  assert.equal(start.mock.callCount(), 2);
  t.mock.timers.tick(160);
  assert.equal(frames.at(-1), '◓', 'resuming starts from the first frame');
  animation.dispose();
  animation.dispose();
  animation.update(true);
  assert.equal(clear.mock.callCount(), 2);
  assert.equal(start.mock.callCount(), 2);
  const disposed = [...frames];
  animation.update(false);
  t.mock.timers.tick(1600);
  assert.deepEqual(frames, disposed);
});

test('waiting and idle are distinct nonanimated states, never success', () => {
  for (const frame of [0, 1, 2, 3]) {
    assert.deepEqual(agentStatus('waiting', frame), { glyph: '◷', word: 'waiting', reason: 'shell', tone: 'warning' });
    assert.deepEqual(agentStatus('idle', frame), { glyph: '○', word: 'idle', tone: 'muted' });
    assert.deepEqual(agentStatus(undefined, frame), { glyph: '?', word: 'status unknown', tone: 'muted' });
    assert.equal(agentStatus('running', frame).tone, 'info');
  }
});

// Solid runs in the host; lifecycle behaviour above uses the real controller with a controlled clock.
test('both agent views wire one visible-list clock to reactive rows and mount cleanup', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  const list = source.slice(source.indexOf('function RunningAgents('), source.indexOf('function Cockpit('));
  assert.match(list, /if \(!prefs\(\)\.agents\) return \[\]/u);
  assert.match(list, /agentEntries\(context\.data, root, props\.detail\)/u);
  assert.match(list, /props\.detail \? active\(\) : active\(\)\.slice\(0, 4\)/u);
  assert.match(list, /const animation = agentAnimation\(setFrame\)/u);
  assert.match(list, /createEffect\(\(\) => animation\.update\(shown\(\)\.some\(row => row\.state === "running"\)\)\)/u);
  assert.match(list, /onCleanup\(animation\.dispose\)/u);
  assert.match(list, /<AgentRow id=\{id\} state=\{states\(\)\.get\(id\)!\} frame=\{frame\(\)\} spend=\{spends\(\)\?\.get\(id\)\} \/>/u);
  // One walk of the family for the list, and none at all while the setting is off or nothing is on screen.
  assert.match(list, /const spends = createMemo\(\(\) => prefs\(\)\.agentSpend && shown\(\)\.length/u);
  const row = source.slice(source.indexOf('function AgentRow('), source.indexOf('function RunningAgents('));
  assert.match(row, /agentStatus\(props\.state, props\.frame\)/u);
  // The row's own column, then the glyph and the title, then the state word and the duration together in a wrapping row.
  // Pinned as one shape, so each way the lines could come apart is a change to this case: the duration dropped, stacked
  // under the word, or always absent; the state moved above the title; and the two lines nested side by side, which the
  // column anchor refuses, since a row box there would sit where the title's own text must be. What this cannot read is
  // the rendering, which this repository checks live for no row.
  assert.match(row, /fg=\{shade\(\)\}/u);
  assert.match(row, /feedback\[state\(\)\.tone\]\.base/u);
  assert.match(row, new RegExp([
    '<box flexDirection="column">',
    '<text fg=\\{shade\\(\\)\\}>\\{`\\$\\{state\\(\\)\\.glyph\\} \\$\\{state\\(\\)\\.reason \\? `\\$\\{state\\(\\)\\.reason\\} · ` : ""\\}\\$\\{session\\(\\)\\?\\.title \\|\\| "Agent"\\}`\\}</text>',
    '<box flexDirection="row" flexWrap="wrap">',
    '<text fg=\\{shade\\(\\)\\}>\\{state\\(\\)\\.word\\}</text>',
    '<Show when=\\{elapsed\\(\\)\\}>\\{label => <text fg=\\{context\\.theme\\.text\\.muted\\}>\\{` · \\$\\{label\\(\\)\\}`\\}</text>\\}</Show>',
    '</box>',
  ].join('\\s*'), 'u'));
  assert.match(row, /const elapsed = createMemo\(\(\) => props\.state === "idle" \? null : elapsedLabel\(runStart\(messages\(\), queued\(\)\), now\(\)\)\)/u);
  assert.match(source, /<RunningAgents id=\{props\.sessionID\} \/>/u);
  assert.match(source, /<RunningAgents id=\{panel\.sessionID\} detail \/>/u);
});

// Solid runs in the host. Check the dependency boundary without loading the TUI.
test('limit refresh tracks provider visibility rather than the whole settings object', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  assert.match(source, /const providersEnabled = createMemo\(\(\) => prefs\(\)\.providers\)/u);
  assert.match(source, /resolveProviderOptions\(context\.options, providersEnabled\(\), account\.codex\)/u);
  const refresh = source.slice(source.indexOf('const limits = limitRefresh('), source.indexOf('const visibleGroups'));
  assert.match(refresh, /setGroups\(next\)\s+setLoaded\(ready\)/u);
  assert.match(refresh, /context\.client\.experimental\.usage\.limits\(\{ location \}, \{ signal \}\)/u);
  assert.match(refresh, /onCleanup\(limits\.dispose\)\s+createEffect\(\(\) => \{\s+limits\.update\(/u);
  assert.ok(refresh.includes('limits.update(providerOptions(), revision(), sessions.get(props.id)?.location, providers())'));
  assert.doesNotMatch(refresh, /prefs\(\)/u);
  assert.match(source, /sessionUsage\(sessions, props\.id, providerOptions\(\), prefs\(\)\.family\)/u);
  assert.match(source, /const providers = createMemo\(\(\) => usage\(\)\.map\(row => row\.id\)/u);
  // What each row holds is held by behaviour in `providerGroups`. Here only the live inputs it is handed:
  // a stale `now`, `loaded` or provider list would date nothing and name no missing reading.
  const visible = source.slice(source.indexOf('const visibleGroups'), source.indexOf('<Show when={visibleGroups'));
  for (const input of ['usage: usage()', 'groups: groups()', 'options: providerOptions()',
    'providers: context.data.location.provider.list(sessions.get(props.id)?.location)',
    'showEmpty: prefs().showEmpty', 'loaded: loaded()', 'now: now()']) {
    assert.ok(visible.includes(input), `${input} missing from ${visible}`);
  }
  assert.match(source, /<Show when=\{group\.unavailable\}>[^\n]*No account limit reading/u);
  assert.match(source, /<Show when=\{group\.age\}>\{age => <text [^>]+>\{readingLabel\(age\(\), group\.stale\)\}/u);
  assert.match(source, /<Gauge percent=\{item\.percent\} thresholds=\{usageThresholds\} \/>/u);
  assert.match(source, /<For each=\{visibleGroups\(\)\}>[\s\S]*<Gauge percent=\{item\.percent\}/u);
  // Nothing re-reads the account between polls, so only this clock can age a reading on screen.
  assert.match(source, /const clock = setInterval\(\(\) => setNow\(Date\.now\(\)\), 5000\)/u);
  assert.match(source, /return \(\) => \{\n\s+clearInterval\(clock\)/u);
});

test('gauges apply utilization tones to filled cells and labels independently of freshness', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  const gauge = source.slice(source.indexOf('function Gauge('), source.indexOf('function MeterRow('));
  assert.match(gauge, /meter\(props\.percent, props\.thresholds\)/u);
  assert.match(gauge, /meterTones\(bar\(\)\.level\)/u);
  assert.match(gauge, /<text fg=\{shade\(tones\(\)\.label\)\}>/u);
  assert.match(gauge, /<span style=\{\{ fg: shade\(tones\(\)\.filled\) \}\}>\{bar\(\)\.filled\}/u);
  assert.match(gauge, /<span style=\{\{ fg: shade\(tones\(\)\.empty\) \}\}>\{bar\(\)\.empty\}/u);
  assert.match(gauge, /if \(tone === "muted"\) return muted/u);
  assert.match(gauge, /if \(tone !== "orange"\) return accent\(feedback\[tone\]\.base\)/u);
  assert.match(gauge, /RGBA\.fromValues\(\(a\.r \+ b\.r\) \/ 2, \(a\.g \+ b\.g\) \/ 2, \(a\.b \+ b\.b\) \/ 2\)/u);
});

// Every cockpit action is reached from the keyboard alone, through the palette or `/cockpit`.
test('one global layer carries every palette command, and one Refresh reaches every reader', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  const layer = source.slice(source.indexOf('context.keymap.layer('), source.indexOf('return null'));
  assert.match(layer, /mode: "global"/u);
  for (const part of ['...menu.commands', 'handoffEstimate(context)', '...manual']) {
    assert.ok(layer.includes(part), `${part} is not in the layer`);
  }
  assert.match(source, /const panelName = "aidrian\.cockpit"/u);
  for (const id of ['aidrian.codex-limits', 'panelName', 'aidrian.toggle', 'aidrian.refresh']) {
    assert.match(layer, new RegExp(`id: "?${id}"?, palette: true`, 'u'), id);
  }
  // The panel is also a slash command, and the sidebar stands down while it is open.
  assert.match(layer, /title: "Aidrian: Open cockpit", slash: \{ name: "cockpit" \}, run: \(\) => \{ context\.ui\.panel\.open\(panelName\) \}/u);
  assert.match(source, /<Show when=\{visible\(\) && context\.ui\.panel\.current\(\)\?\.name !== panelName\}>/u);
  assert.match(layer, /title: "Aidrian: Toggle sidebar section", run: \(\) => \{ setVisible\(v => !v\) \}/u);
  // The title names the state the keypress reaches, and the keypress stores that state.
  assert.match(layer, /codexEnabled\(providerOptions\(\)\)\s*\? "Aidrian: Hide Codex limits" : "Aidrian: Show Codex limits"/u);
  assert.match(layer, /state\.codex = !codexEnabled\(providerOptions\(\)\)/u);
  // One signal, and every read in the cockpit takes it: a read that did not would leave
  // Refresh cockpit quietly partial. Compared as a set, so a call site added or dropped is named here
  // rather than counted — the knowledge index arrived as the fourth after this check was written.
  // A read that never asks for the signal is invisible here: no source check decides what is a read.
  assert.match(layer, /title: "Aidrian: Refresh cockpit", run: \(\) => \{ refresh\(n => n \+ 1\) \}/u);
  assert.match(source, /const \[revision, refresh\] = createSignal\(0\)/u);
  const readers = [
    'limits.update(providerOptions(), revision(), sessions.get(props.id)?.location, providers())',
    'revision()',
    'createEffect(() => reader.update(props.id, key(), revision()))',
    'createEffect(() => docsReader.update(directory(), revision()))',
    'binary && ((dir: string) => knowledgeDocs(binary, dir, revision())),',
  ];
  const taken = source.split('\n').map(line => line.trim()).filter(line => line.includes('revision()'));
  assert.ok(taken.length, 'nothing reads the refresh signal');
  assert.deepEqual([...new Set(taken)].sort(), [...readers].sort());
  // The bare read is the snapshot effect's, which takes it for its side effect alone.
  assert.ok(source.includes('revision()\n        const target = localTarget('));
});

// These eight bindings live in the same `mode: "global"` layer as the palette commands, so they are live in every
// ordinary session and only each command's `enabled` keeps them off a session with no panel open. Dropping that
// predicate, or binding an amount the host does not, is a change no other check here would notice: the live reading
// that presses them is an opt-in macOS probe.
test('the panel binds the scrollbar own eight keys, each held to the open panel and scrolling as the host does', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  const layer = source.slice(source.indexOf('context.keymap.layer('), source.indexOf('return null'));
  assert.ok(layer.includes('...scrollCommands'), 'the scroll commands are not in the layer');
  // Each key with the amount and unit OpenCode's own scrollbar handler scrolls it by: a fifth of a viewport for a
  // line, half for a page, and the whole content for an end. A sign flipped here reverses a key in silence.
  const table = source.slice(source.indexOf('const scrollCommands = ['), source.indexOf('context.ui.slot({\n      append: "session.panel"'));
  for (const [name, bind, amount, unit] of [
    ['left', 'left,h', '-0.2', 'viewport'], ['right', 'right,l', '0.2', 'viewport'],
    ['up', 'up,k', '-0.2', 'viewport'], ['down', 'down,j', '0.2', 'viewport'],
    ['page-up', 'pageup', '-0.5', 'viewport'], ['page-down', 'pagedown', '0.5', 'viewport'],
    ['start', 'home', '-1', 'content'], ['end', 'end', '1', 'content'],
  ]) {
    assert.match(table, new RegExp(`scrollCommand\\("${name}", "${bind}", "[^"]+", ${amount}, "${unit}"`, 'u'),
      `${bind} no longer scrolls ${amount} of a ${unit}`);
  }
  // The horizontal pair is bound and inert, as the host's handler is on a vertical bar. Without `across` a numeric
  // `scrollBy` would send them to the vertical bar, so `h` would scroll the panel up.
  for (const name of ['left', 'right']) {
    assert.match(table, new RegExp(`scrollCommand\\("${name}", [^\\n]+, "viewport", true\\)`, 'u'), name);
  }
  for (const name of ['up', 'down', 'page-up', 'page-down', 'start', 'end']) {
    assert.ok(!new RegExp(`scrollCommand\\("${name}", [^\\n]+, true\\)`, 'u').test(table), `${name} must scroll`);
  }
  // Every one of them is held to the panel being open, by the predicate the plugin already reads panel identity with.
  assert.match(source, /enabled: \(\) => onPanel\(\) && \(!across \|\| panelView\?\.scrollX === true\)/u);
  assert.match(source, /const onPanel = \(\) => panelView !== undefined && context\.ui\.panel\.current\(\)\?\.name === panelName/u);
  assert.match(source, /run: \(\) => \{ panelView\?\.scrollBy\(amount, unit\) \}/u);
  // The ref is the whole route to the box, and it is cleared with the branch: the host never calls a ref on unmount,
  // so a closed panel would otherwise leave it pointing at a destroyed scrollbox.
  assert.match(source, /onCleanup\(\(\) => \{ panelView = undefined \}\)/u);
  // Nothing sets `focused`: on 2.6.7 that prop is an imperative focus grab run at mount, not a declaration. Only a
  // prop counts, so the prose above the commands that says why is not mistaken for one.
  assert.match(source, /<scrollbox ref=\{/u);
  const props = [...source.matchAll(/<[a-z][^>]*>/gu)].map(([tag]) => tag);
  assert.ok(props.length > 10, 'the elements of the panel are not being read');
  for (const tag of props) assert.ok(!/\bfocused\b/u.test(tag), `${tag.slice(0, 40)} must not take focus`);
});

test('the guide names every palette command a person is told to press', () => {
  const titles = new Set();
  for (const name of ['tui.tsx', 'settings.mjs', 'handoff-estimate.mjs', 'manual-handoff.mjs']) {
    const source = readFileSync(new URL(`../plugins/aidrian-opencode-mod/${name}`, import.meta.url), 'utf8');
    for (const [, title] of source.matchAll(/['"](Aidrian: [^'"]+)['"]/gu)) titles.add(title);
  }
  for (const required of ['Aidrian: Settings', 'Aidrian: Configure cockpit', 'Aidrian: Open cockpit',
    'Aidrian: Toggle sidebar section', 'Aidrian: Refresh cockpit', 'Aidrian: Show Codex limits',
    'Aidrian: Hide Codex limits', 'Aidrian: Estimate handoff cost']) {
    assert.ok(titles.has(required), `${required} is no longer a command`);
  }
  // The guide wraps and emphasises these titles, so compare them against its text alone.
  const guide = readFileSync(new URL('../docs/providers/opencode.md', import.meta.url), 'utf8')
    .replaceAll('**', '').replace(/\s+/gu, ' ');
  for (const title of titles) assert.ok(guide.includes(title), `the guide never names ${title}`);
});

test('the selected session feeds the outer meter, its token line and its context gauge', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  const meter = source.slice(source.indexOf('function ContextMeter'), source.indexOf('function Subscriptions'));
  assert.match(meter, /const session = \(\) => sessions\.get\(props\.id\)/u);
  assert.match(meter, /const cost = \(\) => sessions\.cost\(props\.id\)/u);
  assert.match(meter, /sessionTokenLabel\(session\(\)\)/u);
  assert.match(meter, /contextUsage\(\s+sessions\.message\.list\(props\.id\)/u);
  assert.match(meter, /<Show when=\{meterVisible\(usage\(\), sessionTokens\(\), cost\(\)\)\}>/u);
  assert.match(meter, /<Show when=\{sessionTokens\(\)\}>\{label => <text [^>]+>\{label\(\)\}/u);
  assert.match(meter, /<Show when=\{usage\(\)\}>[\s\S]*<Gauge percent=\{value\(\)\.percent!\}/u);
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

// A background handoff of the shown session moves this terminal to the new one. The fake context is the v2.7.0 TUI
// context's shape: `data.on` returns an unsubscribe, `router.current()` the route, `router.navigate` and `toast.show`.
const OLD = 'ses_FollowOld';
const NEW = 'ses_FollowNew';
// Waits, on the real clock, until `ready()` holds: the CLI the follow starts answers in a child process.
async function waitFor(ready, ms = 5000) {
  for (const end = Date.now() + ms; !ready() && Date.now() < end;) await new Promise(done => setTimeout(done, 10));
  for (let i = 0; i < 20; i++) await setImmediate();
}

// `layout(base)` may place the session's folder and the state folder elsewhere, as { directory, state }.
function followSetting(t, { route = { type: 'session', sessionID: OLD }, parentID = null, cli, locate, layout } = {}) {
  const base = mkdtempSync(join(realpathSync(tmpdir()), 'cockpit-follow-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const placed = layout?.(base);
  const directory = placed?.directory ?? join(base, 'project');
  const state = placed?.state ?? join(base, 'state');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  mkdirSync(join(state, 'handoffs'), { recursive: true, mode: 0o700 });
  const messages = [];
  // A CLI that prints the state folder for `state --project <directory>` alone, or one that prints it and fails.
  const tool = join(base, 'aidrian');
  const calls = join(base, 'calls');
  writeFileSync(tool, cli === 'failing'
    ? `#!/bin/sh\necho "$@" >> '${calls}'\nprintf '%s\\n' '${state}'\nexit 1\n`
    : `#!/bin/sh\necho "$@" >> '${calls}'\n[ "$1 $2 $3" = 'state --project ${directory}' ] || exit 2\nprintf '%s\\n' '${state}'\n`, { mode: 0o700 });
  const options = cli ? { binary: tool } : { manualHandoff: { directory, state } };
  const handlers = new Map();
  const navigations = [];
  const toasts = [];
  const loads = [];
  const pending = new Map();
  let next = 0;
  // A second ahead of the disk, so a file written during the test is never dated after the clock that reads it.
  let clock = Date.now() + 1000;
  const view = { route };
  const context = {
    options,
    data: {
      on: (type, handler) => {
        handlers.set(type, [...(handlers.get(type) ?? []), handler]);
        return () => handlers.set(type, handlers.get(type).filter(each => each !== handler));
      },
      session: {
        get: id => (id === OLD || id === NEW ? { id, parentID, location: { directory } } : undefined),
        message: { list: id => (id === OLD ? messages : []) },
      },
    },
    ui: {
      router: { current: () => view.route, navigate: to => { navigations.push(to); view.route = to; } },
      toast: { show: value => toasts.push(value) },
    },
  };
  const timers = {
    set: (run, ms) => { assert.equal(ms, FOLLOW_EVERY); pending.set(++next, run); return next; },
    clear: id => pending.delete(id),
  };
  const importer = path => { loads.push(path); return load(path); };
  const dispose = handoffFollow(context, {
    now: () => clock, timers, importer,
    ...(locate ? { locate: (...args) => locate({ advance: ms => { clock += ms; }, state }, ...args) } : {}),
  });
  const settle = async () => { for (let i = 0; i < 20; i++) await setImmediate(); };
  return {
    directory, state, view, navigations, toasts, loads, pending, dispose, handlers, messages,
    now: () => clock,
    advance: ms => { clock += ms; },
    // What the view's route effect does: the route changes and the follow hears of it.
    setRoute: to => { view.route = to; dispose.routed(to); },
    busy: () => { for (const handler of handlers.get('session.status') ?? []) handler({ type: 'session.status', data: { sessionID: OLD, status: { type: 'busy' } } }); },
    // Every timer due runs late, after `ms` passed.
    late: async ms => {
      clock += ms;
      const due = [...pending.values()];
      pending.clear();
      for (const run of due) run();
      await settle();
    },
    calls: () => { try { return readFileSync(calls, 'utf8').trim().split('\n'); } catch { return []; } },
    emit: async (type = 'session.idle', sessionID = OLD) => {
      const data = type === 'session.status' ? { sessionID, status: { type: 'idle' } } : { sessionID };
      for (const handler of handlers.get(type) ?? []) handler({ type, data });
      await settle();
    },
    // Two seconds pass and every timer due by then runs.
    tick: async () => {
      clock += FOLLOW_EVERY;
      const due = [...pending.values()];
      pending.clear();
      for (const run of due) run();
      await settle();
    },
    record: (over = {}, at = clock) => noteStarted(openStore(state, { checkouts: [directory] }), OLD, {
      sha256: 'a'.repeat(64), slug: 'widget', brief: join(state, 'handoffs', '2026-12-31-widget.md'), chain: 1,
      id: 'abcd1234', session: NEW, name: null, cwd: directory, ...over,
    }, { now: at }),
  };
}

test('an idle of the shown session follows a start record that lands after it, once, with one toast', async t => {
  const setting = followSetting(t);
  assert.deepEqual(setting.loads, [], 'the handoff modules wait for the first idle');
  await setting.emit();
  await setting.emit('session.status');
  assert.ok(setting.loads.includes('../aidrian/lib/handoff-markers.mjs'));
  assert.equal(setting.pending.size, 1, 'one watch for the two idle events');
  // An idle of a session this terminal does not show leaves the watch alone.
  await setting.emit('session.idle', NEW);
  assert.equal(setting.pending.size, 1);
  assert.deepEqual(setting.navigations, []);
  assert.ok(setting.record({ name: 'Widget work' }));
  await setting.tick();
  assert.deepEqual(setting.navigations, [{ type: 'session', sessionID: NEW }]);
  assert.equal(setting.toasts.length, 1);
  assert.match(setting.toasts[0].message, /^Handed off: now showing Widget work\.$/u);
  assert.equal(setting.pending.size, 0);
  // The terminal now shows the new session; the old session's record moves nothing again.
  setting.view.route = { type: 'session', sessionID: OLD };
  await setting.emit();
  await setting.tick();
  assert.equal(setting.navigations.length, 1, 'one record switches once');
  assert.equal(setting.toasts.length, 1);
});

test('the toast names the new session by its id when the record holds no name', async t => {
  const setting = followSetting(t);
  setting.record();
  await setting.emit();
  assert.deepEqual(setting.navigations, [{ type: 'session', sessionID: NEW }]);
  assert.equal(setting.toasts[0].message, `Handed off: now showing ${NEW}.`);
});

test('a terminal showing another session, or a child, never follows', async t => {
  const other = followSetting(t, { route: { type: 'session', sessionID: NEW } });
  other.record();
  await other.emit();
  assert.deepEqual(other.navigations, []);
  assert.equal(other.pending.size, 0);
  assert.deepEqual(other.loads, []);
  const child = followSetting(t, { parentID: 'ses_Parent' });
  child.record();
  await child.emit();
  assert.deepEqual(child.navigations, []);
});

test('a route that moves before the record lands stops the watch and switches nothing', async t => {
  const setting = followSetting(t);
  await setting.emit();
  assert.equal(setting.pending.size, 1);
  setting.view.route = { type: 'home' };
  await setting.tick();
  assert.equal(setting.pending.size, 0, 'no timer outlives the route');
  setting.record();
  await setting.tick();
  assert.deepEqual(setting.navigations, []);
});

test('a record from an earlier handoff, another folder, or a short id switches nothing', async t => {
  const stale = followSetting(t);
  stale.record({}, Date.now() - 2 * 60 * 60 * 1000);
  await stale.emit();
  assert.equal(stale.pending.size, 1, 'an old record may still be replaced by this idle`s gate');
  for (let i = 0; i < 40 && stale.pending.size; i++) await stale.tick();
  assert.deepEqual(stale.navigations, []);
  const elsewhere = followSetting(t);
  elsewhere.record({ cwd: join(elsewhere.state, 'other') });
  await elsewhere.emit();
  assert.deepEqual(elsewhere.navigations, []);
  assert.equal(elsewhere.pending.size, 0);
  const short = followSetting(t);
  short.record({ session: null });
  await short.emit();
  assert.deepEqual(short.navigations, []);
  assert.equal(short.pending.size, 0);
});

test('an unreadable store stops the watch', async t => {
  const setting = followSetting(t);
  const store = join(setting.state, 'handoffs', '.continue');
  mkdirSync(store, { recursive: true, mode: 0o700 });
  writeFileSync(join(store, `started-${OLD}.json`), 'not json');
  await setting.emit();
  assert.deepEqual(setting.navigations, []);
  assert.equal(setting.pending.size, 0);
});

test('the watch gives up after a minute, and disposal ends it and its subscriptions', async t => {
  const setting = followSetting(t);
  await setting.emit();
  let ticks = 0;
  while (setting.pending.size) {
    await setting.tick();
    ticks++;
    // A repeated idle of the same session keeps the minute it started.
    if (ticks === 10) await setting.emit('session.status');
    assert.ok(ticks <= FOLLOW_FOR / FOLLOW_EVERY, `still waiting after ${ticks} ticks`);
  }
  assert.equal(ticks, FOLLOW_FOR / FOLLOW_EVERY);
  setting.record();
  await setting.tick();
  assert.deepEqual(setting.navigations, []);
  const disposed = followSetting(t);
  await disposed.emit();
  assert.equal(disposed.pending.size, 1);
  disposed.dispose();
  assert.equal(disposed.pending.size, 0);
  assert.equal([...disposed.handlers.values()].flat().length, 0);
});

test('with no manualHandoff, the configured CLI names the shown session`s store, and the terminal follows', async t => {
  const setting = followSetting(t, { cli: 'working' });
  await setting.emit();
  await waitFor(() => setting.pending.size);
  assert.deepEqual(setting.calls(), [`state --project ${setting.directory}`]);
  assert.equal(setting.pending.size, 1);
  setting.record();
  await setting.tick();
  assert.deepEqual(setting.navigations, [{ type: 'session', sessionID: NEW }]);
  assert.equal(setting.calls().length, 1, 'the folder is read once a watch');
});

test('a CLI that fails switches nothing, shows nothing, and ends the watch', async t => {
  const setting = followSetting(t, { cli: 'failing' });
  setting.record();
  const errors = t.mock.method(console, 'error', () => {});
  await setting.emit();
  await waitFor(() => setting.calls().length === 1);
  await waitFor(() => false, 200);
  await setting.emit('session.status');
  await waitFor(() => setting.calls().length === 2);
  await waitFor(() => false, 200);
  assert.deepEqual(setting.navigations, []);
  assert.deepEqual(setting.toasts, []);
  assert.equal(errors.mock.callCount(), 0);
  assert.equal(setting.pending.size, 0);
});

test('without a CLI, manualHandoff serves only the folder it names', async t => {
  const setting = followSetting(t);
  setting.record();
  const session = { id: OLD, parentID: null, location: { directory: join(setting.state, 'elsewhere') } };
  const context = {
    options: { manualHandoff: { directory: setting.directory, state: setting.state } },
    data: { on: () => () => {}, session: { get: () => session } },
    ui: { router: { current: () => ({ type: 'session', sessionID: OLD }) }, toast: { show: () => {} } },
  };
  let idle;
  context.data.on = (type, handler) => { idle ??= handler; return () => {}; };
  const navigations = [];
  context.ui.router.navigate = to => navigations.push(to);
  handoffFollow(context, { timers: { set: () => 1, clear: () => {} } });
  idle({ type: 'session.idle', data: { sessionID: OLD } });
  for (let i = 0; i < 20; i++) await setImmediate();
  assert.deepEqual(navigations, []);
});

test('the follow module imports only node built-ins, load.mjs and rows.mjs, and the cockpit disposes it', () => {
  const source = readFileSync(new URL('../plugins/aidrian-opencode-mod/handoff-follow.mjs', import.meta.url), 'utf8');
  assert.deepEqual([...source.matchAll(/^import .* from '([^']+)'/gmu)].map(([, path]) => path).filter(path => !path.startsWith('node:')),
    ['./load.mjs', './rows.mjs']);
  const tui = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  assert.match(tui, /const follow = handoffFollow\(context\)/u);
  assert.match(tui, /clearInterval\(clock\)\n\s+follow\(\)/u);
});

test('a final reply that ends the turn minutes after the gate wrote its record still follows', async t => {
  const setting = followSetting(t);
  setting.messages.push({ id: 'msg_ask', role: 'user', time: { created: setting.now() } });
  setting.advance(10000);
  setting.record();
  setting.advance(5 * 60 * 1000);
  await setting.emit();
  assert.deepEqual(setting.navigations, [{ type: 'session', sessionID: NEW }]);
});

test('without a cached ask, the turn starts when the host said the session was busy', async t => {
  const setting = followSetting(t);
  setting.busy();
  setting.advance(10000);
  setting.record();
  setting.advance(5 * 60 * 1000);
  await setting.emit();
  assert.deepEqual(setting.navigations, [{ type: 'session', sessionID: NEW }]);
});

test('a record from before the turn that just ended is an earlier handoff and moves nothing', async t => {
  const setting = followSetting(t);
  setting.record();
  setting.advance(5000);
  setting.messages.push({ id: 'msg_back', role: 'user', time: { created: setting.now() } });
  setting.advance(5000);
  await setting.emit();
  assert.deepEqual(setting.navigations, []);
  assert.equal(setting.pending.size, 1, 'this turn`s gate may still write its own');
});

test('a route away and back between two reads ends the watch', async t => {
  const setting = followSetting(t);
  await setting.emit();
  assert.equal(setting.pending.size, 1);
  setting.setRoute({ type: 'home' });
  setting.setRoute({ type: 'session', sessionID: OLD });
  assert.equal(setting.pending.size, 0);
  setting.record();
  await setting.tick();
  assert.deepEqual(setting.navigations, []);
});

test('a read that runs after the minute, or a lookup that ends after it, follows nothing', async t => {
  const delayed = followSetting(t);
  await delayed.emit();
  delayed.record();
  await delayed.late(FOLLOW_FOR + 1000);
  assert.deepEqual(delayed.navigations, []);
  assert.equal(delayed.pending.size, 0);
  const slow = followSetting(t, { cli: 'working', locate: async ({ advance, state }) => { advance(FOLLOW_FOR + 1000); return state; } });
  slow.record();
  await slow.emit();
  assert.deepEqual(slow.navigations, []);
  assert.equal(slow.pending.size, 0);
});

test('a store in another checkout of the session`s repository is refused, as the gate refuses it', async t => {
  const setting = followSetting(t, {
    layout: base => {
      const main = join(base, 'repo');
      mkdirSync(main, { mode: 0o700 });
      // process-proof: the gate's checkout list is git's own worktree listing, so the sibling must be a real linked worktree.
      execFileSync('/bin/sh', ['-c', 'git init -q && git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m init && git worktree add -q "$1"', 'sh', join(base, 'repo-wt')],
        { cwd: main, stdio: 'ignore' });
      return { directory: join(base, 'repo-wt'), state: join(main, 'state') };
    },
  });
  setting.record();
  await setting.emit();
  assert.deepEqual(setting.navigations, []);
  assert.equal(setting.pending.size, 0);
});

test('a continuation folder another member of the group may write is refused, as the manual handoff refuses it', async t => {
  const setting = followSetting(t);
  setting.record();
  chmodSync(join(setting.state, 'handoffs', '.continue'), 0o770);
  await setting.emit();
  assert.deepEqual(setting.navigations, []);
  assert.equal(setting.pending.size, 0);
});

test('the cockpit tells the follow of every route change', () => {
  const tui = readFileSync(new URL('../plugins/aidrian-opencode-mod/tui.tsx', import.meta.url), 'utf8');
  assert.match(tui, /createEffect\(\(\) => follow\.routed\(context\.ui\.router\.current\(\)\)\)/u);
});
