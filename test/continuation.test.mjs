// The shared continuation object: the formal workflow obligations a session still owes, and the record of the ones it
// already announced, which outlives the host process that supplied them (lib/continuation.mjs, docs/hooks.md#review-loop-check).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { blockedSiblings, OBLIGATION_CAP, obligationOf, pendingObligation, recordObligation } from '../plugins/aidrian/lib/continuation.mjs';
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

// What the hook does when the review-loop check names the obligation in a send-back: it reads the record before the
// checks run, and records only from the branch that fires (hook-stop.mjs). Each call opens the store afresh.
function take(state, session, evidence) {
  const open = store(state);
  const pending = pendingObligation(open, session, evidence);
  if (pending) recordObligation(open, session, pending);
  return pending;
}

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
  assert.deepEqual(take(state, 'ses_root', evidence), evidence);
  // A new store, as the next host process opens one: the record on disk, not the process, refuses the repeat.
  assert.equal(take(state, 'ses_root', evidence), null);
  assert.equal(take(state, 'ses_root', { ...evidence }), null);
  // A distinct pull request, a changed head and a changed stage are each their own obligation.
  for (const next of [{ ...evidence, pr: 43 }, { ...evidence, head: OTHER }, { ...evidence, kind: 'running' }]) {
    assert.deepEqual(take(state, 'ses_root', next), next);
    assert.equal(take(state, 'ses_root', next), null);
  }
  // Another session owes its own obligations.
  assert.deepEqual(take(state, 'ses_other', evidence), evidence);
  assert.equal(take(state, 'ses_other', evidence), null);
  assert.deepEqual(take(state, 'ses_root', evidence), null);
});

test('reading an obligation records nothing', (t) => {
  const state = base(t, 'aidrian-continuation-read-');
  const evidence = { kind: 'dispatch', pr: 42, head: HEAD };
  for (let at = 0; at < 3; at += 1) {
    assert.deepEqual(pendingObligation(store(state), 'ses_root', evidence), evidence);
    assert.equal(readReviewNote(store(state), 'ses_root'), null);
  }
  // Only a recorded obligation stops being pending, and recording it twice adds no second entry.
  assert.ok(recordObligation(store(state), 'ses_root', evidence));
  assert.equal(recordObligation(store(state), 'ses_root', evidence), null);
  assert.equal(pendingObligation(store(state), 'ses_root', evidence), null);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, [evidence]);
  // Evidence that names no obligation is never recorded and never suppressed.
  for (const none of [null, { kind: 'received', pr: 42, head: HEAD }]) {
    assert.equal(recordObligation(store(state), 'ses_root', none), null);
    assert.equal(pendingObligation(store(state), 'ses_root', none), none);
  }
});

test('the obligations a new one does not supersede come back in its order', (t) => {
  const state = base(t, 'aidrian-continuation-siblings-');
  const siblings = (evidence) => blockedSiblings(store(state), 'ses_root', evidence).map((each) => each.pr);
  const evidence = { kind: 'dispatch', pr: 42, head: HEAD };
  // Nothing was recorded yet, so the first obligation of a session has no sibling.
  assert.deepEqual(siblings(evidence), []);
  take(state, 'ses_root', evidence);
  take(state, 'ses_root', { kind: 'dispatch', pr: 7, head: HEAD });
  // The record's own order, so the one named longest ago comes first, and the pull request of the obligation asked
  // about is never its own sibling.
  assert.deepEqual(siblings({ kind: 'dispatch', pr: 43, head: HEAD }), [42, 7]);
  assert.deepEqual(siblings({ kind: 'dispatch', pr: 7, head: OTHER }), [42]);
  // A later stage or head of the same pull request supersedes the entry before it: one sibling a pull request, carrying
  // what the session was told last, and at the place it was told.
  take(state, 'ses_root', { kind: 'running', pr: 42, head: OTHER });
  assert.deepEqual(siblings({ kind: 'dispatch', pr: 43, head: HEAD }), [7, 42]);
  assert.deepEqual(blockedSiblings(store(state), 'ses_root', { kind: 'dispatch', pr: 43, head: HEAD }).at(-1),
    { kind: 'running', pr: 42, head: OTHER });
  // Evidence that names no obligation names no sibling, nor does another session's record, a refused store or one
  // the hook cannot read.
  for (const none of [null, { kind: 'received', pr: 42, head: HEAD }]) assert.deepEqual(siblings(none), []);
  assert.deepEqual(blockedSiblings(store(state), 'ses_other', evidence), []);
  assert.deepEqual(blockedSiblings({ refused: true }, 'ses_root', evidence), []);
});

test('the record stays bounded and never grows past its cap', (t) => {
  const state = base(t, 'aidrian-continuation-cap-');
  const file = path.join(state, 'handoffs', '.continue', 'review-ses_root.json');
  const taken = [];
  for (let pr = 1; pr <= OBLIGATION_CAP + 2; pr += 1) {
    const evidence = { kind: 'dispatch', pr, head: HEAD };
    taken.push(take(state, 'ses_root', evidence));
    assert.equal(take(state, 'ses_root', evidence), null);
  }
  assert.equal(taken.filter(Boolean).length, OBLIGATION_CAP + 2);
  const note = readReviewNote(store(state), 'ses_root');
  assert.equal(note.seen.length, OBLIGATION_CAP);
  assert.deepEqual(note.seen.map((each) => each.pr), Array.from({ length: OBLIGATION_CAP }, (each, at) => at + 3));
  assert.ok(readFileSync(file, 'utf8').length < 4096);
  // The oldest obligation left the record, so it is owed again rather than remembered for ever.
  assert.deepEqual(take(state, 'ses_root', { kind: 'dispatch', pr: 1, head: HEAD }),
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
    assert.deepEqual(take(state, 'ses_root', evidence), evidence);
    rmSync(file, { force: true });
  }
  // A refused store keeps the obligation too: a session that cannot record one still hears about it.
  assert.deepEqual(pendingObligation({ refused: true }, 'ses_root', evidence), evidence);
  assert.equal(take(state, '../escape', evidence), evidence);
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
  const stop = (review_evidence, fields = {}) => hookCall(HOOK, { cwd, env, input: JSON.stringify({ hook_event_name: 'Stop',
    session_id: 'ses_root', cwd, stop_hook_active: false, background: [], review_evidence, ...fields }) });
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
  // The obligation of #42 was never discharged, and no signal says it was, so the send-back that names #43 names it
  // beside it rather than leaving the blocked sibling to be forgotten. It is named by number alone.
  assert.match(other.stderr, /told of #42 earlier/u);
  assert.doesNotMatch(other.stderr, new RegExp(`${HEAD}[\\s\\S]*${HEAD}`, 'u'));
  // Naming a sibling records nothing: #42 stays recorded once, and #44 arrives with both of its siblings in order.
  const third = await stop({ ...evidence, pr: 44 });
  assert.match(third.stderr, /told of #42 and #43 earlier/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen.map((each) => each.pr), [42, 43, 44]);
  // An obligation already recorded sends nothing back, so no sibling of it is named either.
  const repeat = await stop({ ...evidence, pr: 44 });
  assert.deepEqual([repeat.status, repeat.stderr], [0, '']);
});

// Two children a session dispatched for #42 and then #43, whose review steps reach the root in the opposite order:
// #43's first. Nothing in the record is keyed to the dispatch, so the order the reminders claim is the order the session
// was told, which here is neither the dispatch order nor the numeric one. Driven through the hook, because the sentence
// the session reads, not the list behind it, is what has to carry that order (lib/stop-review-loop.mjs besides).
test('children reporting in the opposite order to their dispatch are named in the order the session was told', async (t) => {
  const { stop, state } = project(t);
  // The child dispatched second reports first, and the first obligation of a session has no sibling to name.
  const second = await stop({ kind: 'dispatch', pr: 43, head: HEAD });
  assert.equal(second.status, 2);
  assert.match(second.stderr, /requested a reviewer for #43/u);
  assert.doesNotMatch(second.stderr, /told of/u);
  // The child dispatched first reports last. Its own send-back names #43 beside it, by number alone.
  const first = await stop({ kind: 'dispatch', pr: 42, head: HEAD });
  assert.equal(first.status, 2);
  assert.match(first.stderr, /requested a reviewer for #42/u);
  assert.match(first.stderr, /told of #43 earlier/u);
  assert.doesNotMatch(first.stderr, /#42 earlier/u);
  // A third obligation names both, oldest mention first: #43 before #42, against the order they were dispatched in and
  // against their numbers.
  const third = await stop({ kind: 'running', pr: 44, head: OTHER });
  assert.equal(third.status, 2);
  assert.match(third.stderr, /told of #43 and #42 earlier/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen.map((each) => each.pr), [43, 42, 44]);
  // Each is recorded once, so a child whose report arrives again earns no second send-back: the reversed order grants
  // no permission to dispatch anything again.
  for (const pr of [43, 42]) {
    const repeat = await stop({ kind: 'dispatch', pr, head: HEAD });
    assert.deepEqual([repeat.status, repeat.stderr], [0, '']);
  }
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen.map((each) => each.pr), [43, 42, 44]);
});

// The invariant the record rests on: an obligation is recorded exactly when the reason that reaches the session names
// it. The three rows are a check before the review-loop one in hook-stop.mjs's order, no check before it, and a check
// after it, so inserting an unrelated check on either side of it cannot record an obligation the session never heard.
test('an obligation is recorded only when the reason that reaches the session names it', async (t) => {
  const { stop, state } = project(t);
  const evidence = { kind: 'running', pr: 42, head: HEAD };
  // The announce check comes before the review-loop check and fires on the last message alone, so this turn's
  // send-back never mentions the review. The obligation is not the one that was announced.
  const announced = await stop(evidence, { last_assistant_message: 'I will start the review loop now.' });
  assert.equal(announced.status, 2);
  assert.match(announced.stderr, /announces work/u);
  assert.doesNotMatch(announced.stderr, /#42/u);
  assert.equal(readReviewNote(store(state), 'ses_root'), null);
  // The next idle, with nothing left to preempt it, still names the unfinished split review, and records it.
  const owed = await stop(evidence);
  assert.equal(owed.status, 2);
  assert.match(owed.stderr, /unfinished split review for #42/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, [evidence]);
  // The hand-back check comes after the review-loop check and would fire on this message on its own, from the last
  // message alone as the announce check does. The review-loop check still wins the send-back, so the obligation it
  // names is the one recorded, and the hand-back reason is not in it.
  const next = { kind: 'running', pr: 43, head: HEAD };
  const later = await stop(next, { last_assistant_message: '**For Adrian**\n- #43 needs a look.' });
  assert.equal(later.status, 2);
  assert.match(later.stderr, /unfinished split review for #43/u);
  assert.doesNotMatch(later.stderr, /^The last message lists /mu);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, [evidence, next]);
});

test('a store that cannot be written costs the reminder nothing', async (t) => {
  const { stop, state } = project(t);
  const evidence = { kind: 'dispatch', pr: 42, head: HEAD };
  const handoffs = path.join(state, 'handoffs');
  mkdirSync(handoffs, { recursive: true, mode: 0o700 });
  chmodSync(handoffs, 0o500);
  // Restored below; this only keeps a failed assertion from leaving a folder the cleanup cannot empty.
  t.after(() => { try { chmodSync(handoffs, 0o700); } catch { /* already removed */ } });
  // The record is the first write of the hook, so a write the disk refuses must cost neither this reminder nor the
  // checks after it.
  const refused = await stop(evidence);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /requested a reviewer for #42/u);
  assert.equal(readReviewNote(store(state), 'ses_root'), null);
  // With the folder writable again the same obligation is still owed, and recorded once.
  chmodSync(handoffs, 0o700);
  const written = await stop(evidence);
  assert.equal(written.status, 2);
  assert.match(written.stderr, /requested a reviewer for #42/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, [evidence]);
});
