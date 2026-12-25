// The shared continuation object: the formal workflow obligations a session still owes, and the record of the ones it
// already announced, which outlives the host process that supplied them (lib/continuation.mjs, docs/hooks.md#review-loop-check).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { OBLIGATION_CAP, obligationOf, takeObligation } from '../plugins/aidrian/lib/continuation.mjs';
import { openStore, readReviewNote } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { hookCall } from './hook-call.mjs';

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-stop.mjs');
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

function base(t, prefix) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A store of its own, as a fresh host process opens one.
const store = (state) => openStore(state, { checkouts: [], maxChain: 10 });

test('an obligation is read from the review evidence alone', () => {
  assert.deepEqual(obligationOf({ kind: 'dispatch', pr: 42, head: HEAD }), { kind: 'dispatch', pr: 42, head: HEAD });
  assert.deepEqual(obligationOf({ kind: 'running', pr: 1, head: OTHER }), { kind: 'running', pr: 1, head: OTHER });
  for (const evidence of [null, undefined, 'dispatch', { kind: 'received', pr: 42, head: HEAD },
    { kind: 'dispatch', pr: 0, head: HEAD }, { kind: 'dispatch', pr: 1.5, head: HEAD },
    { kind: 'dispatch', pr: '42', head: HEAD }, { kind: 'dispatch', pr: 42, head: HEAD.toUpperCase() },
    { kind: 'dispatch', pr: 42, head: 'short' }, { kind: 'dispatch', pr: 42 }]) {
    assert.equal(obligationOf(evidence), null);
  }
  // Nothing but the three fields of the obligation is carried into the record.
  assert.deepEqual(obligationOf({ kind: 'dispatch', pr: 42, head: HEAD, repo: 'private/repo', brief: 'private brief' }),
    { kind: 'dispatch', pr: 42, head: HEAD });
});

test('the same obligation is taken once, and a fresh store still refuses it', (t) => {
  const state = base(t, 'aidrian-continuation-take-');
  const evidence = { kind: 'dispatch', pr: 42, head: HEAD };
  assert.deepEqual(takeObligation(store(state), 'ses_root', evidence), evidence);
  // A new store, as the next host process opens one: the record on disk, not the process, refuses the repeat.
  assert.equal(takeObligation(store(state), 'ses_root', evidence), null);
  assert.equal(takeObligation(store(state), 'ses_root', { ...evidence }), null);
  // A distinct pull request, a changed head and a changed stage are each their own obligation.
  for (const next of [{ ...evidence, pr: 43 }, { ...evidence, head: OTHER }, { ...evidence, kind: 'running' }]) {
    assert.deepEqual(takeObligation(store(state), 'ses_root', next), next);
    assert.equal(takeObligation(store(state), 'ses_root', next), null);
  }
  // Another session owes its own obligations.
  assert.deepEqual(takeObligation(store(state), 'ses_other', evidence), evidence);
  assert.equal(takeObligation(store(state), 'ses_other', evidence), null);
  assert.deepEqual(takeObligation(store(state), 'ses_root', evidence), null);
});

test('the record stays bounded and never grows past its cap', (t) => {
  const state = base(t, 'aidrian-continuation-cap-');
  const file = path.join(state, 'handoffs', '.continue', 'review-ses_root.json');
  const taken = [];
  for (let pr = 1; pr <= OBLIGATION_CAP + 2; pr += 1) {
    const evidence = { kind: 'dispatch', pr, head: HEAD };
    taken.push(takeObligation(store(state), 'ses_root', evidence));
    assert.equal(takeObligation(store(state), 'ses_root', evidence), null);
  }
  assert.equal(taken.filter(Boolean).length, OBLIGATION_CAP + 2);
  const note = readReviewNote(store(state), 'ses_root');
  assert.equal(note.seen.length, OBLIGATION_CAP);
  assert.deepEqual(note.seen.map((each) => each.pr), Array.from({ length: OBLIGATION_CAP }, (each, at) => at + 3));
  assert.ok(readFileSync(file, 'utf8').length < 4096);
  // The oldest obligation left the record, so it is owed again rather than remembered for ever.
  assert.deepEqual(takeObligation(store(state), 'ses_root', { kind: 'dispatch', pr: 1, head: HEAD }),
    { kind: 'dispatch', pr: 1, head: HEAD });
});

test('an unusable record never suppresses an obligation', (t) => {
  const state = base(t, 'aidrian-continuation-broken-');
  const dir = path.join(state, 'handoffs', '.continue');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'review-ses_root.json');
  const evidence = { kind: 'dispatch', pr: 42, head: HEAD };
  for (const text of ['', 'not json', '{}', JSON.stringify({ seen: [], at: Date.now() }),
    JSON.stringify({ seen: [{ kind: 'dispatch', pr: 42, head: HEAD }] }),
    JSON.stringify({ seen: [{ kind: 'merge', pr: 42, head: HEAD }], at: Date.now() }),
    JSON.stringify({ seen: [{ kind: 'dispatch', pr: 42, head: HEAD }], at: Date.now() - 3 * 24 * 60 * 60 * 1000 })]) {
    writeFileSync(file, text);
    assert.deepEqual(takeObligation(store(state), 'ses_root', evidence), evidence);
    rmSync(file, { force: true });
  }
  // A refused store keeps the obligation too: a session that cannot record one still hears about it.
  assert.deepEqual(takeObligation({ refused: true }, 'ses_root', evidence), evidence);
  assert.equal(takeObligation(store(state), '../escape', evidence), evidence);
});

// The payload an OpenCode root idle sends: no transcript to read, so the review step comes from the evidence alone.
function project(t) {
  const dir = base(t, 'aidrian-continuation-hook-');
  const cwd = path.join(dir, 'project');
  mkdirSync(path.join(cwd, '.aidrian'), { recursive: true });
  const state = path.join(dir, 'state');
  writeFileSync(path.join(cwd, '.aidrian/config.json'), JSON.stringify({ version: 1,
    names: { human: 'Adrian', ai: 'HAL9K' }, state: { dir: state }, github: { reviewLoop: 'auto' } }));
  const env = { ...process.env, TMPDIR: path.join(dir, 'tmp') };
  mkdirSync(env.TMPDIR);
  delete env.AIDRIAN_SHELL_PID;
  const stop = (review_evidence) => hookCall(HOOK, { cwd, env, input: JSON.stringify({ hook_event_name: 'Stop',
    session_id: 'ses_root', cwd, stop_hook_active: false, background: [], review_evidence }) });
  return { stop, state };
}

test('the Stop hook reminds a session of a review obligation once, across host restarts', async (t) => {
  const { stop, state } = project(t);
  const evidence = { kind: 'running', pr: 42, head: HEAD };
  const first = await stop(evidence);
  assert.equal(first.status, 2);
  assert.match(first.stderr, /unfinished split review for #42/u);
  assert.match(first.stderr, new RegExp(HEAD, 'u'));
  // The host supplies the same evidence again after a restart; the record, not the host, keeps the reminder single.
  const again = await stop(evidence);
  assert.deepEqual([again.status, again.stderr], [0, '']);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, [evidence]);
  // A review of another pull request in the same session is a new obligation, not a repeat.
  const other = await stop({ ...evidence, pr: 43 });
  assert.equal(other.status, 2);
  assert.match(other.stderr, /unfinished split review for #43/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen.map((each) => each.pr), [42, 43]);
});
