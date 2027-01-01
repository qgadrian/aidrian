// The shared continuation object: the formal workflow obligations a session still owes, and the record of the ones it
// already announced, which outlives the host process that supplied them (lib/continuation.mjs, docs/hooks.md#review-loop-check).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync,
  writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { blockedSiblings, DISPATCH_CAP, dispatchesOf, dispatchOf, earlierDispatches, judgeObligationsHeld,
  OBLIGATION_CAP, OBLIGATION_KINDS, obligationOf, obligationsHeld, pendingDispatches, pendingJudgeObligation,
  pendingObligation, recordDispatches, recordJudgeObligation, recordObligation } from '../plugins/aidrian/lib/continuation.mjs';
import { MARKER_CAP, noteDraft, noteHandBack, noteJudge, noteReview, openStore, readDispatchNote, readHandBackNote, readJudgeNote,
  readReviewNote, sweep } from '../plugins/aidrian/lib/handoff-markers.mjs';
import claudeCode from '../plugins/aidrian/lib/hosts/claude-code.mjs';
import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { JUDGE_BRIEF_LEAD, judgeBriefDue, judgeBriefOwed } from '../plugins/aidrian/lib/stop-judge-brief.mjs';
import { reviewStepFeedback, reviewStepTold } from '../plugins/aidrian/lib/stop-review-loop.mjs';
import { hookCall } from './hook-call.mjs';

const HOOK = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/hook-stop.mjs');
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
// The 64-hex head a judge mark admits beside a 40-hex one (lib/review/judge-mark.mjs MARK).
const LONG = 'c'.repeat(64);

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

// The same, over the judge note: what the judge-brief check does when its own send-back names the obligation.
function takeJudge(state, session, evidence) {
  const open = store(state);
  const pending = pendingJudgeObligation(open, session, evidence);
  if (pending) recordJudgeObligation(open, session, pending);
  return pending;
}

const noteFile = (state, name) => path.join(state, 'handoffs', '.continue', name);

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

// The head grammar of the obligation, per kind (lib/handoff-markers.mjs isObligation). A judge brief's mark admits a
// 40 or a 64 hex head, so the judge obligation takes both; `dispatch` and `running` keep 40, because the owed walk
// refuses a 64-hex row above its own supersession and a row it refuses must stay invisible
// (test/dispatch-owed.test.mjs holds that half). The kinds are read from the module rather than listed here, so a kind
// added without a head pattern of its own fails on its own refusal instead of inheriting one.
test('the obligation head is checked per kind: judge takes 40 or 64 hex, dispatch and running 40', () => {
  assert.deepEqual(obligationOf({ kind: 'judge', pr: 42, head: LONG }), { kind: 'judge', pr: 42, head: LONG });
  assert.deepEqual(obligationOf({ kind: 'judge', pr: 1, head: HEAD }), { kind: 'judge', pr: 1, head: HEAD });
  for (const kind of ['dispatch', 'running']) assert.equal(obligationOf({ kind, pr: 42, head: LONG }), null);
  assert.deepEqual([...OBLIGATION_KINDS].sort(), ['dispatch', 'draft', 'judge', 'running']);
  // A draft carries no head at all, and every other kind refuses one that is missing.
  assert.deepEqual(obligationOf({ kind: 'draft', pr: 12, head: null }), { kind: 'draft', pr: 12, head: null });
  for (const kind of ['dispatch', 'running', 'judge']) assert.equal(obligationOf({ kind, pr: 12, head: null }), null);
  assert.equal(obligationOf({ kind: 'draft', pr: 12 }), null);
  // What no kind takes: a head of the wrong length, one in upper case, a pull request that is no positive integer, and
  // a kind the list does not hold, including one inherited from Object's own prototype.
  for (const kind of OBLIGATION_KINDS) {
    for (const head of ['', 'short', 'a'.repeat(39), 'a'.repeat(41), 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(40),
      HEAD.toUpperCase(), LONG.toUpperCase(), ` ${HEAD}`, `${HEAD}\n`]) {
      assert.equal(obligationOf({ kind, pr: 42, head }), null, `${kind} must refuse ${JSON.stringify(head)}`);
    }
    for (const pr of [0, -1, 1.5, '42', null, Number.MAX_SAFE_INTEGER + 2]) {
      assert.equal(obligationOf({ kind, pr, head: HEAD }), null);
    }
  }
  for (const kind of ['merge', 'constructor', 'toString', '__proto__', '', null, 42]) {
    assert.equal(obligationOf({ kind, pr: 42, head: HEAD }), null);
    assert.equal(obligationOf({ kind, pr: 42, head: LONG }), null);
  }
  // Still the three fields alone, whatever else the evidence carried.
  assert.deepEqual(Object.keys(obligationOf({ kind: 'judge', pr: 42, head: LONG, repo: 'private/repo',
    brief: 'private brief' })), ['kind', 'pr', 'head']);
});

// The judge obligation's own note, and the one rule it exists for: each note is counted on its own, so a session full
// of one kind still hears the other. A shared note would let the cap the Stop hook stops each read at
// (scripts/hook-stop.mjs) be reached by entries of the other kind, and would let one kind's entries evict the other's.
test('a judge obligation is recorded in a note of its own, and neither note is counted against the other', (t) => {
  const state = base(t, 'aidrian-continuation-judge-');
  const judge = { kind: 'judge', pr: 42, head: LONG };
  assert.deepEqual(takeJudge(state, 'ses_root', judge), judge);
  assert.equal(takeJudge(state, 'ses_root', judge), null, 'the note on disk refuses the repeat');
  assert.deepEqual(readJudgeNote(store(state), 'ses_root').seen, [judge]);
  assert.ok(existsSync(noteFile(state, 'judge-ses_root.json')));
  // The review note was neither written nor read for it, and the two reminders are independent of each other.
  assert.equal(readReviewNote(store(state), 'ses_root'), null);
  assert.deepEqual(take(state, 'ses_root', { kind: 'dispatch', pr: 42, head: HEAD }),
    { kind: 'dispatch', pr: 42, head: HEAD });
  assert.deepEqual(readJudgeNote(store(state), 'ses_root').seen, [judge]);
  assert.equal(judgeObligationsHeld(store(state), 'ses_root'), 1);
  assert.equal(obligationsHeld(store(state), 'ses_root'), 1);
  // A note filled to the cap with one kind leaves the other kind's count at what that kind put there: the read the
  // hook gates on that count is therefore still open for the other obligation.
  for (let pr = 1; pr <= OBLIGATION_CAP + 1; pr += 1) takeJudge(state, 'ses_root', { kind: 'judge', pr, head: LONG });
  assert.equal(judgeObligationsHeld(store(state), 'ses_root'), OBLIGATION_CAP);
  assert.equal(obligationsHeld(store(state), 'ses_root'), 1, 'judge entries are not counted as review ones');
  assert.deepEqual(take(state, 'ses_root', { kind: 'dispatch', pr: 99, head: HEAD }),
    { kind: 'dispatch', pr: 99, head: HEAD });
  for (let pr = 1; pr <= OBLIGATION_CAP + 1; pr += 1) take(state, 'ses_root', { kind: 'dispatch', pr, head: OTHER });
  assert.equal(obligationsHeld(store(state), 'ses_root'), OBLIGATION_CAP);
  assert.equal(judgeObligationsHeld(store(state), 'ses_root'), OBLIGATION_CAP, 'review entries evicted no judge entry');
  assert.deepEqual(takeJudge(state, 'ses_other', judge), judge, 'and another session owes its own');
  assert.equal(judgeObligationsHeld(store(state), 'ses_other'), 1);
});

// The separation the two notes exist for is held by each note's own shape, not by its callers: a write of the wrong
// kind into either note would spend one obligation's entries on the other's and recreate the starvation at the cap,
// which is what the two notes answer. Every kind belongs to exactly one note, asked of the guards themselves, so a
// kind added to no note is refused by both rather than quietly sharing one.
test('each note takes its own kinds alone, so a write of the other kind fails closed', (t) => {
  const state = base(t, 'aidrian-continuation-note-kinds-');
  const open = store(state);
  const judge = { kind: 'judge', pr: 42, head: HEAD };
  const dispatch = { kind: 'dispatch', pr: 42, head: HEAD };
  assert.equal(noteJudge(open, 'ses_root', [dispatch]), null, 'a review obligation is no judge note entry');
  assert.equal(noteJudge(open, 'ses_root', [judge, dispatch]), null, 'nor beside one that is');
  assert.equal(noteReview(open, 'ses_root', [judge]), null, 'a judge obligation is no review note entry');
  assert.equal(noteReview(open, 'ses_root', [dispatch, judge]), null);
  const dir = path.join(state, 'handoffs', '.continue');
  assert.deepEqual(existsSync(dir) ? readdirSync(dir)
    .filter((name) => name.startsWith('judge-') || name.startsWith('review-')) : [], [], 'and nothing was written');
  // Each kind the contract holds belongs to exactly one of the two notes, derived from the guards and not from a list
  // written here: the obligation of a new kind has a note or it has none, never half of one.
  for (const kind of OBLIGATION_KINDS) {
    const entry = [{ kind, pr: 42, head: kind === 'draft' ? null : HEAD }];
    const notes = [noteJudge(open, `ses_${kind}`, entry), noteReview(open, `ses_${kind}`, entry),
      noteDraft(open, `ses_${kind}`, entry)].filter(Boolean);
    assert.equal(notes.length, 1, `${kind} belongs to exactly one note`);
  }
  // A note on disk holding the other kind's entry is read as no note at all, so it suppresses nothing: the entries
  // counted against a cap are only ever that note's own.
  const file = noteFile(state, 'judge-ses_mixed.json');
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify({ seen: [dispatch], at: Date.now() })}\n`);
  assert.equal(readJudgeNote(store(state), 'ses_mixed'), null);
  assert.equal(judgeObligationsHeld(store(state), 'ses_mixed'), 0);
  assert.deepEqual(takeJudge(state, 'ses_mixed', judge), judge);
});

test('an unusable judge note never suppresses a judge obligation', (t) => {
  const state = base(t, 'aidrian-continuation-judge-broken-');
  const dir = path.join(state, 'handoffs', '.continue');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'judge-ses_root.json');
  const judge = { kind: 'judge', pr: 42, head: LONG };
  for (const text of ['', 'not json', '{}', JSON.stringify({ seen: [], at: Date.now() }),
    JSON.stringify({ seen: [judge] }), JSON.stringify({ seen: [{ kind: 'merge', pr: 42, head: LONG }], at: Date.now() }),
    JSON.stringify({ seen: [judge], at: Date.now() - 3 * 24 * 60 * 60 * 1000 })]) {
    writeFileSync(file, text);
    assert.deepEqual(takeJudge(state, 'ses_root', judge), judge);
    rmSync(file, { force: true });
  }
  assert.deepEqual(pendingJudgeObligation({ refused: true }, 'ses_root', judge), judge);
  assert.equal(judgeObligationsHeld({ refused: true }, 'ses_root'), 0);
  assert.equal(takeJudge(state, '../escape', judge), judge);
});

// The note lives a day like the review note, so the sweep that removes the one removes the other: a store file the
// sweep does not know is one that outlives its own obligation and is never cleared.
test('the sweep removes a judge note past its day and leaves a fresh one', (t) => {
  const state = base(t, 'aidrian-continuation-judge-sweep-');
  takeJudge(state, 'ses_old', { kind: 'judge', pr: 42, head: LONG });
  takeJudge(state, 'ses_new', { kind: 'judge', pr: 43, head: LONG });
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  utimesSync(noteFile(state, 'judge-ses_old.json'), old, old);
  sweep(store(state));
  assert.deepEqual(readdirSync(path.join(state, 'handoffs', '.continue')).filter((name) => name.startsWith('judge-')),
    ['judge-ses_new.json']);
});

// The draft note lives a day like the judge note, so the same sweep removes it and a temporary file a write left behind.
test('the sweep removes a draft note past its day, and its leftover temporary file, beside a judge note', (t) => {
  const state = base(t, 'aidrian-continuation-draft-sweep-');
  const draft = [{ kind: 'draft', pr: 42, head: null }];
  assert.ok(noteDraft(store(state), 'ses_old', draft));
  assert.ok(noteDraft(store(state), 'ses_new', draft));
  takeJudge(state, 'ses_old', { kind: 'judge', pr: 42, head: LONG });
  const leftover = noteFile(state, `.draft-ses_old.json.${process.pid}.${'a'.repeat(12)}.tmp`);
  writeFileSync(leftover, '{}\n');
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  for (const name of ['draft-ses_old.json', 'judge-ses_old.json']) utimesSync(noteFile(state, name), old, old);
  utimesSync(leftover, old, old);
  sweep(store(state));
  assert.deepEqual(readdirSync(path.join(state, 'handoffs', '.continue'))
    .filter((name) => /^\.?(?:draft|judge)-/u.test(name)).sort(), ['draft-ses_new.json']);
});

// The merge hand-back watermark lives a day as the rows it retires do, so the same sweep removes it past its day.
test('the handback watermark note reads back its cursor, refuses a wrong shape, and the sweep removes it past its day', (t) => {
  const state = base(t, 'aidrian-continuation-handback-');
  const now = Date.now();
  const cursor = { file: '16777232:123456:1700000000000000000', offset: 4096 };
  assert.ok(noteHandBack(store(state), 'ses_old', { ...cursor, offset: 10 }, { now }));
  assert.ok(noteHandBack(store(state), 'ses_new', cursor, { now }));
  assert.deepEqual(readHandBackNote(store(state), 'ses_new'), { ...cursor, at: now });
  assert.equal(noteHandBack(store(state), 'ses_bad', { file: cursor.file, offset: -1 }), null, 'a watermark that is no cursor');
  writeFileSync(noteFile(state, 'handback-ses_bad.json'), `${JSON.stringify({ ...cursor, at: now, extra: 1 })}\n`);
  assert.equal(readHandBackNote(store(state), 'ses_bad'), null, 'a note with another field');
  const old = new Date(now - 25 * 60 * 60 * 1000);
  utimesSync(noteFile(state, 'handback-ses_old.json'), old, old);
  sweep(store(state));
  assert.deepEqual(readdirSync(path.join(state, 'handoffs', '.continue')).filter((name) => name.startsWith('handback-')).sort(),
    ['handback-ses_bad.json', 'handback-ses_new.json']);
});

// What the hook does when the review-loop check names the dispatches in a send-back. Each call opens the store afresh,
// as a fresh host process does.
function tell(state, session, evidence) {
  const open = store(state);
  const pending = pendingDispatches(open, session, evidence);
  if (pending.length) recordDispatches(open, session, pending);
  return pending;
}

const SENT = { child: 'ses_child', marker: '/state/dispatch/587-one.json' };

test('a dispatch is read from the child session and the handoff file alone', () => {
  assert.deepEqual(dispatchOf(SENT), SENT);
  for (const evidence of [null, undefined, 'ses_child', [SENT], { child: 'ses_child' }, { marker: SENT.marker },
    { child: '../escape', marker: SENT.marker }, { child: 'ses_child', marker: 'relative/path.json' },
    { child: 'ses_child', marker: '' }, { child: 'ses_child', marker: '/a\nb.json' },
    { child: 'ses_child', marker: `/${'a'.repeat(4096)}.json` }, { child: 'ses_child', marker: 42 }]) {
    assert.equal(dispatchOf(evidence), null, JSON.stringify(evidence) ?? String(evidence));
  }
  // Nothing but the two fields that name the dispatch is carried into the record: no prompt, role or report text.
  assert.deepEqual(dispatchOf({ ...SENT, prompt: 'the whole brief', role: 'harness-mechanic' }), SENT);
});

const SECOND = { child: 'ses_second', marker: '/state/dispatch/587-two.json' };

test('a payload names as many dispatches as the session made before the idle', () => {
  // One dispatch reaches the payload as the object itself, several as the list the bridge kept, oldest mention first.
  assert.deepEqual(dispatchesOf(SENT), [SENT]);
  assert.deepEqual(dispatchesOf([SENT, SECOND]), [SENT, SECOND]);
  for (const evidence of [null, undefined, [], [null], 'ses_child', [{ child: 'ses_child' }], { marker: SENT.marker }]) {
    assert.deepEqual(dispatchesOf(evidence), [], JSON.stringify(evidence) ?? String(evidence));
  }
  // A member the record could not hold drops out alone: the dispatches beside it are still named.
  assert.deepEqual(dispatchesOf([SENT, { child: 'ses_x', marker: 'relative.json' }, SECOND]), [SENT, SECOND]);
  // A dispatch mentioned twice in one payload is one dispatch, at its last mention.
  assert.deepEqual(dispatchesOf([SENT, SECOND, { ...SENT }]), [SECOND, SENT]);
  // No payload may carry more than the record holds: the newest survive, so the list cannot outgrow the note.
  const many = Array.from({ length: DISPATCH_CAP + 3 }, (each, at) => ({ child: `ses_c${at}`, marker: `/d/${at}.json` }));
  assert.deepEqual(dispatchesOf(many).map((each) => each.child), many.slice(3).map((each) => each.child));
});

test('the same dispatch is told of once, and a fresh store still refuses it', (t) => {
  const state = base(t, 'aidrian-continuation-dispatch-');
  assert.deepEqual(tell(state, 'ses_root', SENT), [SENT]);
  // A new store, as the next host process opens one: the record on disk, not the bridge's launch map, refuses it.
  assert.deepEqual(tell(state, 'ses_root', { ...SENT }), []);
  // Another child, or the same child with another handoff file, is its own dispatch.
  for (const next of [{ ...SENT, child: 'ses_other' }, { ...SENT, marker: '/state/dispatch/587-two.json' }]) {
    assert.deepEqual(tell(state, 'ses_root', next), [next]);
    assert.deepEqual(tell(state, 'ses_root', next), []);
  }
  // Another root session has its own dispatches.
  assert.deepEqual(tell(state, 'ses_second', SENT), [SENT]);
  assert.deepEqual(tell(state, 'ses_root', SENT), []);
});

test('several dispatches before one idle are all recorded, and only the ones not told of yet', (t) => {
  const state = base(t, 'aidrian-continuation-dispatch-many-');
  // Two dispatches with one idle between them: both are pending, and one write records both, oldest first.
  assert.deepEqual(tell(state, 'ses_root', [SENT, SECOND]), [SENT, SECOND]);
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [SENT, SECOND]);
  // The host supplies both again, as its launch map still holds them: neither is named a second time.
  assert.deepEqual(tell(state, 'ses_root', [SENT, SECOND]), []);
  // A third dispatch arrives beside the two already recorded: only it is named, and only it is added.
  const third = { child: 'ses_third', marker: '/state/dispatch/587-three.json' };
  assert.deepEqual(tell(state, 'ses_root', [SENT, SECOND, third]), [third]);
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [SENT, SECOND, third]);
  // The briefs issued before a payload's dispatches exclude every child that payload names, not just the newest.
  const earlier = (dispatches) => earlierDispatches(store(state), 'ses_root', dispatches).map((each) => each.child);
  assert.deepEqual(earlier([SECOND, third]), ['ses_child']);
  assert.deepEqual(earlier([SENT, SECOND, third]), []);
  // Reading records nothing, and no dispatch, a refused store and another session's record name nothing.
  assert.deepEqual(pendingDispatches(store(state), 'ses_root', [third, SENT]), []);
  assert.deepEqual(earlier([]), []);
  assert.deepEqual(earlierDispatches({ refused: true }, 'ses_root', [third]), []);
});

test('reading a dispatch records nothing, and the briefs issued before it come back in order', (t) => {
  const state = base(t, 'aidrian-continuation-issued-');
  for (let at = 0; at < 3; at += 1) {
    assert.deepEqual(pendingDispatches(store(state), 'ses_root', SENT), [SENT]);
    assert.equal(readDispatchNote(store(state), 'ses_root'), null);
  }
  const earlier = (dispatch) => earlierDispatches(store(state), 'ses_root', [dispatch]).map((each) => each.child);
  // The first dispatch of a session has no brief before it.
  assert.deepEqual(earlier(SENT), []);
  tell(state, 'ses_root', SENT);
  tell(state, 'ses_root', { child: 'ses_two', marker: '/state/dispatch/two.json' });
  const third = { child: 'ses_three', marker: '/state/dispatch/three.json' };
  // The record's own order, so the brief named longest ago comes first, and a dispatch is never its own predecessor.
  assert.deepEqual(earlier(third), ['ses_child', 'ses_two']);
  // A newer brief for a child already launched does not drop that child's earlier brief out of the sentence: the file
  // it superseded is the work the parent has to retire, and only the payload's own dispatches, by child and file
  // together, are left out as already named (#587 criterion 9).
  assert.deepEqual(earlier({ ...SENT, marker: '/state/dispatch/again.json' }), ['ses_child', 'ses_two']);
  assert.deepEqual(earlierDispatches(store(state), 'ses_root', [{ ...SENT, marker: '/state/dispatch/again.json' }])[0], SENT);
  assert.deepEqual(earlier(SENT), ['ses_two'], 'the payload\'s own dispatch is never its own predecessor');
  // A newer brief for the same child supersedes the entry before it: one entry a child, at the place it was told.
  tell(state, 'ses_root', { ...SENT, marker: '/state/dispatch/again.json' });
  assert.deepEqual(earlier(third), ['ses_two', 'ses_child']);
  assert.deepEqual(earlierDispatches(store(state), 'ses_root', [third]).at(-1),
    { child: 'ses_child', marker: '/state/dispatch/again.json' });
  // No dispatch, another session's record, a refused store and a record the hook cannot read name nothing.
  assert.deepEqual(earlierDispatches(store(state), 'ses_root', null), []);
  assert.deepEqual(earlierDispatches(store(state), 'ses_other', [third]), []);
  assert.deepEqual(earlierDispatches({ refused: true }, 'ses_root', [third]), []);
});

test('the dispatch record stays bounded and never grows past its cap', (t) => {
  const state = base(t, 'aidrian-continuation-dispatch-cap-');
  const file = path.join(state, 'handoffs', '.continue', 'dispatch-ses_root.json');
  for (let at = 1; at <= DISPATCH_CAP + 2; at += 1) {
    const sent = { child: `ses_child${at}`, marker: `/state/dispatch/${at}.json` };
    assert.deepEqual(tell(state, 'ses_root', sent), [sent]);
    assert.deepEqual(tell(state, 'ses_root', sent), []);
  }
  const note = readDispatchNote(store(state), 'ses_root');
  assert.equal(note.sent.length, DISPATCH_CAP);
  assert.deepEqual(note.sent.map((each) => each.child),
    Array.from({ length: DISPATCH_CAP }, (each, at) => `ses_child${at + 3}`));
  assert.ok(readFileSync(file, 'utf8').length < MARKER_CAP, 'the note stays readable under the marker cap');
  // The oldest dispatch left the record, so it is named again rather than remembered for ever.
  const gone = { child: 'ses_child1', marker: '/state/dispatch/1.json' };
  assert.deepEqual(tell(state, 'ses_root', gone), [gone]);
  // A whole payload of fresh dispatches cannot push the note past its cap either.
  const many = Array.from({ length: DISPATCH_CAP + 2 }, (each, at) => ({ child: `ses_fresh${at}`, marker: `/d/${at}.json` }));
  tell(state, 'ses_root', many);
  assert.equal(readDispatchNote(store(state), 'ses_root').sent.length, DISPATCH_CAP);
});

test('an unusable dispatch record never hides a brief', (t) => {
  const state = base(t, 'aidrian-continuation-dispatch-broken-');
  const dir = path.join(state, 'handoffs', '.continue');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'dispatch-ses_root.json');
  for (const text of ['', 'not json', '{}', JSON.stringify({ sent: [], at: Date.now() }),
    JSON.stringify({ sent: [SENT] }), JSON.stringify({ sent: [{ child: 'ses_child' }], at: Date.now() }),
    JSON.stringify({ sent: [SENT], at: Date.now() - 3 * 24 * 60 * 60 * 1000 })]) {
    writeFileSync(file, text);
    assert.deepEqual(tell(state, 'ses_root', [SENT, SECOND]), [SENT, SECOND], text);
    rmSync(file, { force: true });
  }
  // A refused store and a session the store cannot name keep the dispatch pending too.
  assert.deepEqual(pendingDispatches({ refused: true }, 'ses_root', [SENT, SECOND]), [SENT, SECOND]);
  assert.deepEqual(tell(state, '../escape', SENT), [SENT]);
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

test('the Stop hook names the brief a session issued, once, across compaction and host restarts', async (t) => {
  const { stop, state } = project(t);
  const evidence = { kind: 'running', pr: 42, head: HEAD };
  const sent = readDispatchNote(store(state), 'ses_root');
  assert.equal(sent, null, 'nothing is recorded before a send-back names it');
  const first = await stop(evidence, { dispatch_evidence: SENT });
  assert.equal(first.status, 2);
  assert.match(first.stderr, new RegExp(`dispatched ses_child \\(${SENT.marker}\\)`, 'u'));
  assert.match(first.stderr, /retire the work a newer brief superseded/u);
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [SENT]);
  // The host's launch map is empty after a restart, and compaction dropped the dispatch from the transcript, so the
  // record is the only thing that still knows which brief this session issued. The same brief is named no second time.
  const second = await stop({ ...evidence, pr: 43 }, { dispatch_evidence: SENT });
  assert.equal(second.status, 2);
  assert.doesNotMatch(second.stderr, /dispatched ses_child/u);
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [SENT]);
  // A new brief names the one it may supersede beside it, by child session and handoff file, so the parent can retire it.
  const next = { child: 'ses_second', marker: '/state/dispatch/587-two.json' };
  const third = await stop({ ...evidence, pr: 44 }, { dispatch_evidence: next });
  assert.equal(third.status, 2);
  assert.match(third.stderr, new RegExp(`dispatched ses_child \\(${SENT.marker}\\) and ses_second \\(${next.marker}\\)`, 'u'));
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent.map((each) => each.child), ['ses_child', 'ses_second']);
});

test('two briefs issued before one idle are both named and both recorded', async (t) => {
  const { stop, state } = project(t);
  const evidence = { kind: 'running', pr: 42, head: HEAD };
  // The session dispatched twice before this idle. Retiring the work a newer brief superseded is exactly the case
  // where more than one brief exists, so a send-back that named only the later one would name the wrong set.
  const both = await stop(evidence, { dispatch_evidence: [SENT, SECOND] });
  assert.equal(both.status, 2);
  assert.match(both.stderr, new RegExp(`dispatched ses_child \\(${SENT.marker}\\) and ses_second \\(${SECOND.marker}\\)`, 'u'));
  assert.match(both.stderr, /Read the handoff file of each/u);
  // Both were named, so both are recorded by that one send-back, and neither comes back at the next idle.
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [SENT, SECOND]);
  const again = await stop({ ...evidence, pr: 43 }, { dispatch_evidence: [SENT, SECOND] });
  assert.equal(again.status, 2);
  assert.doesNotMatch(again.stderr, /dispatched ses_/u);
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [SENT, SECOND]);
  // A third brief beside the two already told of names all three, oldest mention first, and records only itself.
  const third = { child: 'ses_third', marker: '/state/dispatch/587-three.json' };
  const more = await stop({ ...evidence, pr: 44 }, { dispatch_evidence: [SENT, SECOND, third] });
  assert.equal(more.status, 2);
  assert.match(more.stderr, new RegExp(`dispatched ses_child \\(${SENT.marker}\\), ses_second \\(${SECOND.marker}\\) and ses_third \\(${third.marker}\\)`, 'u'));
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [SENT, SECOND, third]);
});

// #587 criterion 9, driven through the hook, because the sentence the session reads is what has to carry the
// reconciliation: a brief replaced by resuming the child it was already given to, a correction interrupted before the
// child wrote anything, and the parent's own compaction between the two idles. The host supplies both briefs of the one
// child, since scripts/opencode-interrupted-correction-proof.mjs showed a resume leaves the child's original launch
// marker in place; nothing here reads either file, so a file that was never written leaves its work owed.
test('a brief replaced by resuming its child is named beside the file it superseded, once', async (t) => {
  const { stop, state } = project(t);
  const evidence = { kind: 'running', pr: 42, head: HEAD };
  const initial = { child: 'ses_child', marker: '/state/dispatch/initial-architect.json' };
  const replacement = { child: 'ses_child', marker: '/state/dispatch/replacement-architect.json' };
  const first = await stop(evidence, { dispatch_evidence: initial });
  assert.equal(first.status, 2);
  assert.match(first.stderr, new RegExp(`dispatched ses_child \\(${initial.marker}\\)`, 'u'));
  assert.doesNotMatch(first.stderr, /resumed with a newer brief/u, 'one brief supersedes nothing');
  // The correction was interrupted and the parent compacted, so its own memory of the first brief is gone. The host
  // still holds both dispatches of the child it resumed, and the record holds the first.
  const next = await stop({ ...evidence, pr: 43 }, { dispatch_evidence: [initial, replacement] });
  assert.equal(next.status, 2);
  assert.match(next.stderr,
    new RegExp(`dispatched ses_child \\(${initial.marker}\\) and ses_child \\(${replacement.marker}\\)\\.`, 'u'));
  assert.match(next.stderr, /retire the work a newer brief superseded/u);
  // The resumed child still owes the file its own launch named, so the replacement work needs a child of its own.
  assert.match(next.stderr, /resumed with a newer brief[\s\S]*fresh child/u);
  // Only the brief this send-back brought is recorded; the superseded one was already in the record.
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [initial, replacement]);
  // The same pair at the next idle names neither: a replaced brief earns no second correction of the same work.
  const again = await stop({ ...evidence, pr: 44 }, { dispatch_evidence: [initial, replacement] });
  assert.equal(again.status, 2);
  assert.doesNotMatch(again.stderr, /dispatched ses_/u);
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [initial, replacement]);
  // A third brief, to a fresh child, names the resumed child once, as the session was last told of it, and carries no
  // resumed-child clause of its own: nothing was replaced this time.
  const fresh = { child: 'ses_fresh', marker: '/state/dispatch/fresh-architect.json' };
  const third = await stop({ ...evidence, pr: 45 }, { dispatch_evidence: [initial, replacement, fresh] });
  assert.equal(third.status, 2);
  assert.match(third.stderr,
    new RegExp(`dispatched ses_child \\(${replacement.marker}\\) and ses_fresh \\(${fresh.marker}\\)\\.`, 'u'));
  assert.doesNotMatch(third.stderr, /resumed with a newer brief/u);
});

test('a dispatch is recorded only by the send-back that names it', async (t) => {
  const { stop, state } = project(t);
  const evidence = { kind: 'running', pr: 42, head: HEAD };
  // The announce check comes before the review-loop check, so this turn's send-back names no brief, whether the
  // session issued one or several: not one of them may be consumed by a send-back that never mentioned it.
  const announced = await stop(evidence, { dispatch_evidence: [SENT, SECOND], last_assistant_message: 'I will start the review loop now.' });
  assert.equal(announced.status, 2);
  assert.doesNotMatch(announced.stderr, /dispatched ses_/u);
  assert.equal(readDispatchNote(store(state), 'ses_root'), null);
  // A stop with no review step earns no send-back at all, so it records no dispatch either.
  const quiet = await stop(undefined, { dispatch_evidence: SENT });
  assert.deepEqual([quiet.status, quiet.stderr], [0, '']);
  assert.equal(readDispatchNote(store(state), 'ses_root'), null);
  // A stop a hook caused never reads the evidence, so it records nothing.
  const caused = await stop(evidence, { dispatch_evidence: SENT, stop_hook_active: true });
  assert.equal(readDispatchNote(store(state), 'ses_root'), null);
  assert.equal(caused.status, 0);
  // The next settled idle, with nothing left to preempt it, names the review step and the brief together.
  const owed = await stop(evidence, { dispatch_evidence: SENT });
  assert.equal(owed.status, 2);
  assert.match(owed.stderr, /unfinished split review for #42/u);
  assert.match(owed.stderr, /dispatched ses_child/u);
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [SENT]);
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
  const refused = await stop(evidence, { dispatch_evidence: SENT });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /requested a reviewer for #42/u);
  assert.match(refused.stderr, /dispatched ses_child/u);
  assert.equal(readReviewNote(store(state), 'ses_root'), null);
  assert.equal(readDispatchNote(store(state), 'ses_root'), null);
  // With the folder writable again the same obligation is still owed, and recorded once, and so is the brief.
  chmodSync(handoffs, 0o700);
  const written = await stop(evidence, { dispatch_evidence: SENT });
  assert.equal(written.status, 2);
  assert.match(written.stderr, /requested a reviewer for #42/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, [evidence]);
  assert.deepEqual(readDispatchNote(store(state), 'ses_root').sent, [SENT]);
});

// The stall this mechanism exists for: `aidrian pr review` named a reviewer in an earlier turn, the session wrote a
// sentence about it and ended the turn, and the check that reads the current turn alone sees nothing. The obligation
// reaches it as an open `dispatch_owed` row of the same session instead (lib/dispatch-owed.mjs). The checkout carries a
// `.git` written by hand rather than by `git init`, because the reader joins on the repository the origin names and no
// case here needs a commit.
// `github` is merged over the two switches the Stop hook's log-backed checks read, so a case can turn one off and leave
// the other as it ships: `github.reviewLoop` "auto" for the owed read, and `github.judgeBrief` "on", the default the
// config fills in, for the judge-brief check (docs/config.md#keys).
function owedProject(t, { repository = 'https://github.com/acme/notes.git', github = {} } = {}) {
  const dir = base(t, 'aidrian-continuation-owed-');
  const cwd = path.join(dir, 'project');
  mkdirSync(path.join(cwd, '.aidrian'), { recursive: true });
  mkdirSync(path.join(cwd, '.git', 'objects'), { recursive: true });
  mkdirSync(path.join(cwd, '.git', 'refs', 'heads'), { recursive: true });
  writeFileSync(path.join(cwd, '.git/HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(path.join(cwd, '.git/config'),
    `[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = ${repository}\n`);
  const state = path.join(dir, 'state');
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(cwd, '.aidrian/config.json'), JSON.stringify({ version: 1,
    names: { human: 'Adrian', ai: 'HAL9K' }, state: { dir: state }, github: { reviewLoop: 'auto', ...github } }));
  // The host is named, because the owed read happens only on a host whose adapter declares it records the `dispatch`
  // row that closes an owed one (lib/hosts/*.mjs `dispatchRows`). Claude Code declares it; Codex declares it false.
  const env = { ...process.env, TMPDIR: path.join(dir, 'tmp'), CLAUDECODE: '1' };
  mkdirSync(env.TMPDIR);
  delete env.AIDRIAN_SHELL_PID;
  const log = (...rows) => writeFileSync(path.join(state, 'dispatch-log.jsonl'),
    rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  let turns = 0;
  const transcript = (...entries) => {
    turns += 1;
    const file = path.join(dir, `session-${turns}.jsonl`);
    writeFileSync(file, `${entries.map((each) => JSON.stringify(each)).join('\n')}\n`);
    return file;
  };
  // A settled stop of the main session that carries no review step of its own, as every host sends one.
  const stop = (fields = {}) => hookCall(HOOK, { cwd, env, input: JSON.stringify({ hook_event_name: 'Stop',
    session_id: 'ses_root', cwd, stop_hook_active: false, background: [], ...fields }) });
  return { stop, state, log, transcript };
}

const owedRowOf = (fields = {}) => ({ event: 'dispatch_owed', ts: new Date().toISOString(), session_id: 'ses_root',
  main_thread: true, repo: 'acme/notes', pr: 42, head: HEAD, ...fields });
const dispatchRowOf = (fields = {}) => ({ event: 'dispatch', ts: new Date().toISOString(), session_id: 'ses_root',
  main_thread: true, resumed: false, agent_id: 'agent-1', agent_type: 'aidrian:code-reviewer', ...fields });
const OWES = [{ kind: 'dispatch', pr: 42, head: HEAD }];
// A folded turn of a host that reads a transcript: the Human's prompt and the reply the turn ended on, which is what
// turnActions leaves as the last action when the turn holds no review step of its own.
const REPLIED = [{ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: 'ship it' } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'The reviewer is up next.' }] } }];
// The same turn with the review command in it, so turnActions appends the step the command printed and the turn's own
// last action is that step rather than the reply.
const call = (id, name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, content) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: false }] } });
const RAN_REVIEW = (pr = 42) => [REPLIED[0],
  call('k', 'Skill', { skill: 'aidrian:pr-review-loop' }), result('k', 'Launching skill: aidrian:pr-review-loop'),
  call('r', 'Bash', { command: `aidrian pr review ${pr}` }),
  result('r', JSON.stringify({ status: 'dispatch', pr, repo: 'acme/notes', head: HEAD,
    dispatch: [{ pr, repo: 'acme/notes', head: HEAD, agent: 'code-reviewer', pass: 'local' }] })),
  REPLIED[1]];

test('an owed row of an earlier turn reaches the Stop hook as this turn\'s review step', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(owedRowOf());
  const first = await stop();
  assert.equal(first.status, 2, 'the turn-local check sees nothing; the row is what names the obligation');
  assert.match(first.stderr, /^The review workflow requested a reviewer for #42\./u);
  assert.match(first.stderr, new RegExp(`current head against ${HEAD}`, 'u'));
  assert.match(first.stderr, /Never repeat a dispatch\./u);
  // Nothing the row carries reaches the session as words: no repository name, and the row has no text field to leak.
  assert.doesNotMatch(first.stderr, /acme|notes/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, OWES);
  // Told once: the second stop on the unchanged log is silent, and the record still holds the one obligation.
  const again = await stop();
  assert.deepEqual([again.status, again.stderr], [0, '']);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, OWES);
});

test('a dispatch of the session\'s main thread after the owed row discharges it', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(owedRowOf(), dispatchRowOf());
  const quiet = await stop();
  assert.deepEqual([quiet.status, quiet.stderr], [0, '']);
  assert.equal(readReviewNote(store(state), 'ses_root'), null, 'nothing was named, so nothing was recorded');
  // A dispatch that closes nothing leaves the session reminded: a subagent's, and a resumed agent's.
  for (const fields of [{ main_thread: false }, { resumed: true }]) {
    const { stop: next, log: rows } = owedProject(t);
    rows(owedRowOf(), dispatchRowOf(fields));
    assert.equal((await next()).status, 2, JSON.stringify(fields));
  }
  // The state folder is shared by every worktree on this machine, so a row of another repository names nothing here.
  const elsewhere = owedProject(t, { repository: 'https://github.com/other/repo.git' });
  elsewhere.log(owedRowOf());
  const other = await elsewhere.stop();
  assert.deepEqual([other.status, other.stderr], [0, '']);
});

// Which stop names an obligation another check preempted, and which does not (docs/hooks.md#the-continuation-object).
// The stop that send-back causes names nothing, for two reasons this fixture holds both of: a caused stop runs a check
// only where the turn's transcript shows which check already sent it back, and there is no transcript here, so none
// runs; and this check names no review step on a caused stop in any case. A later settled stop names it here because
// the source is an open row, which outlives the turn; a step only a turn or a payload held is no such promise, and the
// doc says so rather than this case standing for one.
test('the stop an announce send-back caused names no obligation, and the next settled stop does', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(owedRowOf());
  const announced = await stop({ last_assistant_message: 'I will start the review loop now.' });
  assert.equal(announced.status, 2);
  assert.match(announced.stderr, /announces work/u);
  // The session replies again without dispatching, and the host fires Stop with the chain's own mark. Nothing is read
  // or recorded there, and no reminder goes out, however the session replied.
  const caused = await stop({ stop_hook_active: true, last_assistant_message: 'Still thinking about it.' });
  assert.deepEqual([caused.status, caused.stderr], [0, '']);
  assert.equal(readReviewNote(store(state), 'ses_root'), null, 'nothing is consumed on a caused stop either');
  // The row is untouched and this stop is given nothing else, so it reads the log and names it. That is this fixture's
  // own path and no promise of a later naming: a stop given a step still pending reads no log, once the record is full
  // that read still happens and withholds every row it finds, and a session that goes idle inside that turn may reach
  // no further stop at all.
  const settled = await stop();
  assert.equal(settled.status, 2);
  assert.match(settled.stderr, /requested a reviewer for #42\./u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, OWES);
});

test('a check before the review-loop one leaves the owed row for the next stop', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(owedRowOf());
  // The announce check fires on the last message alone and comes first, so this send-back names no obligation, and
  // an obligation the session never heard of must not be consumed.
  const announced = await stop({ last_assistant_message: 'I will start the review loop now.' });
  assert.equal(announced.status, 2);
  assert.match(announced.stderr, /announces work/u);
  assert.doesNotMatch(announced.stderr, /#42/u);
  assert.equal(readReviewNote(store(state), 'ses_root'), null);
  // The next stop reads the same row again, because nothing consumed it, and names it.
  const owed = await stop();
  assert.equal(owed.status, 2);
  assert.match(owed.stderr, /requested a reviewer for #42/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, OWES);
});

test('the same owed row names the obligation on a host whose transcript the check folds', async (t) => {
  const { stop, state, log, transcript } = owedProject(t);
  log(owedRowOf());
  // The turn holds a Human prompt and one assistant reply, so turnActions folds a `reply` action and the turn's last
  // action is that reply. A step taken from the turn's last action alone would never reach the check here.
  const first = await stop({ transcript_path: transcript(...REPLIED) });
  assert.equal(first.status, 2, 'the payload step is no longer shadowed by the turn\'s reply');
  assert.match(first.stderr, /^The review workflow requested a reviewer for #42\./u);
  // The record governs supplied evidence, so the obligation is recorded exactly when the reason named it, and the
  // next settled stop on the unchanged state is silent.
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, OWES);
  const again = await stop({ transcript_path: transcript(...REPLIED) });
  assert.deepEqual([again.status, again.stderr], [0, '']);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, OWES);
});

// One send-back an obligation, whichever source named the step (docs/hooks.md#the-continuation-object). The turn and the
// open row name the same obligation here, the turn's step wins the wording, and the obligation is recorded all the same:
// a reminder that went out unrecorded would come back from that row at the next stop whose turn names no step.
test('a step the turn itself named records its obligation, so the row behind it fires no second time', async (t) => {
  // Attribution first: with no row in the log at all, this turn still earns the send-back, so the step under test
  // comes from the transcript and not from a row. The record holds it even there, and the same turn is silent next
  // time: the record governs the obligation on every stop where a step can be named, whichever source names it.
  const bare = owedProject(t);
  const alone = await bare.stop({ transcript_path: bare.transcript(...RAN_REVIEW()) });
  assert.equal(alone.status, 2, 'the turn itself names the review step');
  assert.match(alone.stderr, /^The review workflow requested a reviewer for #42\./u);
  assert.deepEqual(readReviewNote(store(bare.state), 'ses_root').seen, OWES);
  const twice = await bare.stop({ transcript_path: bare.transcript(...RAN_REVIEW()) });
  assert.deepEqual([twice.status, twice.stderr], [0, ''], 'one send-back an obligation, with no row in the log at all');
  const { stop, state, log, transcript } = owedProject(t);
  log(owedRowOf());
  const first = await stop({ transcript_path: transcript(...RAN_REVIEW()) });
  assert.equal(first.status, 2);
  assert.match(first.stderr, /^The review workflow requested a reviewer for #42\./u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, OWES, 'the turn named it, so the record holds it');
  // The reviewer stayed undispatched, so the row is still open, and the next turn names no step of its own. Before this
  // was recorded the row produced a second reminder for the one obligation.
  const next = await stop({ transcript_path: transcript(...REPLIED) });
  assert.deepEqual([next.status, next.stderr], [0, '']);
  // A payload step of the same obligation is just as silent: the record, not the source, is what bounds it.
  const payload = await stop({ review_evidence: { kind: 'dispatch', pr: 42, head: HEAD } });
  assert.deepEqual([payload.status, payload.stderr], [0, '']);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, OWES);
});

// The reverse order of the case above, which it did not cover: the row is named first, and the turn names the same step
// afterwards. The record holds the obligation either way, so the second source is silent either way — a record that
// bound the supplied step alone would send a second reminder for the one obligation here (docs/hooks.md#the-continuation-object).
test('an obligation named from the log is not named again by a later turn that holds the same step', async (t) => {
  const { stop, state, log, transcript } = owedProject(t);
  log(owedRowOf());
  const first = await stop();
  assert.equal(first.status, 2, 'the row names it first');
  assert.match(first.stderr, /requested a reviewer for #42\./u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, OWES);
  // The reviewer is still undispatched, so the row is still open and this turn runs the command again and ends on its
  // step. Both sources now name the one obligation, and the session has already been told of it.
  const again = await stop({ transcript_path: transcript(...RAN_REVIEW()) });
  assert.deepEqual([again.status, again.stderr], [0, ''], 'the turn names what the record already holds');
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen, OWES, 'and nothing is recorded twice');
  // A step of another pull request from the same turn is its own obligation and is still named, so what the record
  // suppresses is the obligation and not the source.
  const other = await stop({ transcript_path: transcript(...RAN_REVIEW(43)) });
  assert.equal(other.status, 2);
  assert.match(other.stderr, /requested a reviewer for #43\./u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen.map((each) => each.pr), [42, 43]);
});

// With rows open for two pull requests, every stop but the first used to read the same newest row and suppress it, so
// the older obligation stayed hidden until the newer left the window, while docs/dispatch-log.md promises deferral.
test('a second stop names the obligation the first one deferred, not the one it already named', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(owedRowOf({ pr: 42, ts: new Date(Date.now() - 600_000).toISOString() }), owedRowOf({ pr: 43 }));
  const first = await stop();
  assert.equal(first.status, 2);
  assert.match(first.stderr, /requested a reviewer for #43\./u, 'the newest obligation first');
  const second = await stop();
  assert.equal(second.status, 2, 'the deferred obligation reaches the session at a later stop');
  assert.match(second.stderr, /requested a reviewer for #42\./u);
  // #43 was told of first and nothing says it finished, so the send-back that names #42 names it beside it, by number.
  assert.match(second.stderr, /told of #43 earlier/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen.map((each) => each.pr), [43, 42]);
  // Both are now recorded, so a third stop on the unchanged log is silent.
  const third = await stop();
  assert.deepEqual([third.status, third.stderr], [0, '']);
});

// At capacity the record evicts its oldest entry, and an evicted obligation reads as never told. Driven through the
// real hook and the real record, because the cycling is a property of the two together: the log keeps every row, so an
// evicted one would be selected again and each reminder would cost another still-open entry.
test('a record at capacity is read as owing nothing more from the log, so no announced row comes round again', async (t) => {
  const { stop, state, log } = owedProject(t);
  const open = OBLIGATION_CAP + 1;
  // One open row a pull request, oldest first, so the newest is the highest number and the stops walk down.
  log(...Array.from({ length: open }, (each, at) =>
    owedRowOf({ pr: at + 1, ts: new Date(Date.now() - (open - at) * 60_000).toISOString() })));
  const named = [];
  for (let at = 0; at < open; at += 1) {
    const answer = await stop();
    const shown = /requested a reviewer for #(\d+)\./u.exec(answer.stderr)?.[1];
    if (shown) named.push(Number(shown));
    else assert.deepEqual([answer.status, answer.stderr], [0, ''], `stop ${at + 1} named nothing`);
  }
  // Eight reminders, one a pull request, newest first; the ninth stop is silent rather than evicting #9's entry to
  // name #1, which is what let an already announced row be named again.
  assert.deepEqual(named, Array.from({ length: OBLIGATION_CAP }, (each, at) => open - at));
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen.map((each) => each.pr), named);
  assert.equal(readReviewNote(store(state), 'ses_root').seen.length, OBLIGATION_CAP);
  // And it stays silent: no row is named a second time while the record is full.
  const after = await stop();
  assert.deepEqual([after.status, after.stderr], [0, '']);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen.map((each) => each.pr), named);
});

// Two sources naming different pull requests, where the one the check prefers was already announced. Each candidate is
// asked whether it is still pending before it may exclude the next source, so the obligation nothing has told the
// session of is the one that reaches it; before that order, the announced candidate won the stop and was then cleared,
// and the unseen one went unreported for as long as its rival kept being supplied.
test('an announced payload step does not hide an unseen owed row of another pull request', async (t) => {
  const { stop, state, log } = owedProject(t);
  const step = { kind: 'dispatch', pr: 77, head: OTHER };
  // The session was told of #77 at an earlier stop, and that is the step the host keeps supplying.
  const first = await stop({ review_evidence: step });
  assert.equal(first.status, 2);
  assert.match(first.stderr, /requested a reviewer for #77\./u);
  // Now a command of a later turn leaves an owed row for #42, which nothing has told the session of.
  log(owedRowOf());
  const next = await stop({ review_evidence: step });
  assert.equal(next.status, 2, 'the unseen obligation reaches the session, not the announced one');
  assert.match(next.stderr, /requested a reviewer for #42\./u);
  assert.doesNotMatch(next.stderr, /reviewer for #77/u);
  // #77 was told of first, so it rides along as a blocked sibling, by number, and both are now recorded once each.
  assert.match(next.stderr, /told of #77 earlier/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen.map((each) => each.pr), [77, 42]);
  // With both told of, the same pair of sources is silent again.
  const quiet = await stop({ review_evidence: step });
  assert.deepEqual([quiet.status, quiet.stderr], [0, '']);
});

test('an announced step the turn named does not hide an unseen owed row of another pull request', async (t) => {
  const { stop, state, log, transcript } = owedProject(t);
  // The session was told of #43 from its own turn at an earlier stop.
  const first = await stop({ transcript_path: transcript(...RAN_REVIEW(43)) });
  assert.equal(first.status, 2);
  assert.match(first.stderr, /requested a reviewer for #43\./u);
  // A later turn runs the command for #43 again, so the turn still ends on that step, while an owed row for #42 waits.
  log(owedRowOf());
  const next = await stop({ transcript_path: transcript(...RAN_REVIEW(43)) });
  assert.equal(next.status, 2, 'the told step of the turn no longer ends the check before the row is read');
  assert.match(next.stderr, /requested a reviewer for #42\./u);
  assert.doesNotMatch(next.stderr, /reviewer for #43/u);
  assert.deepEqual(readReviewNote(store(state), 'ses_root').seen.map((each) => each.pr), [43, 42]);
  // And once both are told of, the same turn and the same row are silent.
  const quiet = await stop({ transcript_path: transcript(...RAN_REVIEW(43)) });
  assert.deepEqual([quiet.status, quiet.stderr], [0, '']);
});

// A host that records no `dispatch` row can never close an owed one, so reading the log there would remind a session
// that had dispatched its reviewer: a false reminder, which costs more than a missed one. The gate is the capability
// the host adapter declares, never the host's name (docs/providers/codex.md#no-dispatch-rows-so-no-owed-review-reminder).
test('a host that records no dispatch row is never reminded from the log', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(owedRowOf());
  // Codex, which its payload's own `turn_id` names (lib/hosts/codex.mjs payloadMark), declares `dispatchRows` false.
  const codex = await stop({ turn_id: 'turn-7', last_assistant_message: 'The review step is recorded.' });
  assert.deepEqual([codex.status, codex.stderr], [0, ''], 'no owed read, so no reminder and nothing recorded');
  assert.equal(readReviewNote(store(state), 'ses_root'), null);
  // The same store, the same row, the same session: only the host differs, so the declared capability is what decided
  // it. Claude Code records the closing row, so there the obligation is named.
  const claude = await stop();
  assert.equal(claude.status, 2);
  assert.match(claude.stderr, /requested a reviewer for #42/u);
  // A payload that carries a step is still handled on such a host, so the gate takes nothing away from a host that
  // supplies one. This proves the handling and not the delivery: the field is injected here, and on Codex nothing
  // fills it, since only OpenCode's bridge does and that adapter reads no transcript either
  // (docs/providers/codex.md#no-dispatch-rows-so-no-owed-review-reminder).
  const { stop: other } = owedProject(t);
  const supplied = await other({ turn_id: 'turn-8', review_evidence: { kind: 'dispatch', pr: 42, head: HEAD } });
  assert.equal(supplied.status, 2);
  assert.match(supplied.stderr, /requested a reviewer for #42/u);
});

// The judge-brief check (docs/hooks.md#judge-brief-check): the stall an open `judge_brief` row names. The session ran
// `aidrian pr file-residuals <PR> --brief`, which reserved the one judge of that head and wrote the row before it
// printed the brief, and then ended the turn without dispatching the judge. The row is the only durable record of the
// reservation, and before this check nothing read it.
//
// Which session that is: one the command wrote a row for, which is every session but a project run's confined issue
// session. There the sandbox lets the command write no log, so `--brief` prints with no row and the hook before the
// Agent call writes one at the dispatch instead (lib/review/judge-row.mjs), and a brief printed and never dispatched
// leaves this check nothing to read. These cases are the covered mode, and the limit is stated in docs/hooks.md.
const MARK = `residual-judge acme/notes#42 ${HEAD}`;
const judgeRowOf = (fields = {}) => ({ event: 'judge_brief', ts: new Date().toISOString(), session_id: 'ses_root',
  main_thread: true, brief_mark: MARK, prompt_sha256: 'f'.repeat(64), ...fields });
const JUDGE_OWES = [{ kind: 'judge', pr: 42, head: HEAD }];
// A Stop send-back as Claude Code writes it into the transcript, by which the hook knows which check is spent.
const sentBack = (reason) => ({ type: 'user', isMeta: true,
  message: { role: 'user', content: `Stop hook feedback:\n[node hook-stop.mjs]: ${reason}` } });
const ITEMS = '**For Adrian**\n- #42 needs a look.';

// The switch and the capability, read from the function rather than from the doc that describes it. The hook asks this
// before it reads the log, opens the store or calls git, which is what makes "off" free; the mutation named in the
// slice's verification path takes the gate away and watches the "off" case below fire.
test('the judge-brief check is due only with its switch on and a host whose own CLI can issue the brief', () => {
  const host = { capabilities: { judgeDispatch: true, dispatchRows: true } };
  assert.equal(judgeBriefDue({ github: { judgeBrief: 'on' } }, host), true);
  assert.equal(judgeBriefDue({ github: { judgeBrief: 'off' } }, host), false);
  // The gate is `judgeDispatch`, the capability `--brief` itself is gated on, and not `dispatchRows`: a host
  // declaring the second alone, as OpenCode's adapter does, refuses the brief before it reserves anything
  // (review/waiver-stand.mjs judgeHostProblem), so it can hold no row of its own session and a check due there would
  // read the log for a reminder that can never fire.
  assert.equal(judgeBriefDue({ github: { judgeBrief: 'on' } }, { capabilities: { dispatchRows: true } }), false,
    'dispatch rows alone are not enough: that host cannot issue the brief');
  for (const capabilities of [{ judgeDispatch: false }, { judgeDispatch: 'yes' }, { dispatchRows: false }, {}]) {
    assert.equal(judgeBriefDue({ github: { judgeBrief: 'on' } }, { capabilities }), false, JSON.stringify(capabilities));
  }
  // Claude Code, the one adapter that declares it, is still due, and OpenCode is not: read from the adapters
  // themselves, so a host that gains or loses the capability decides this case rather than a literal here.
  assert.equal(claudeCode.capabilities.judgeDispatch, true);
  assert.equal(judgeBriefDue({ github: { judgeBrief: 'on' } }, claudeCode), true);
  assert.notEqual(opencode.capabilities.judgeDispatch, true, 'OpenCode declares none, though it records dispatch rows');
  assert.equal(opencode.capabilities.dispatchRows, true);
  assert.equal(judgeBriefDue({ github: { judgeBrief: 'on' } }, opencode), false);
  // It is its own switch: `github.reviewLoop` never names this obligation and is not consulted for it.
  assert.equal(judgeBriefDue({ github: { judgeBrief: 'on', reviewLoop: 'ask' } }, host), true);
  assert.equal(judgeBriefDue({ github: { reviewLoop: 'auto' } }, host), false, 'no key of its own is no');
});

// The wording, keyed to the reason the function returns and narrowed to the clause that carries each rule: the reason
// names `pr-review-loop` in order to rule it out and names a printed brief in order to deny it, so a check over the
// whole text would be satisfied, or defeated, by a neighbouring clause (docs/test-practice.md).
test('the judge-brief reason asks for one fresh judge with the printed brief\'s own prompt and asserts no print', () => {
  const reason = judgeBriefOwed({ stop_hook_active: false },
    { obligation: { kind: 'judge', pr: 42, head: HEAD }, human: 'Adrian' });
  assert.ok(reason.startsWith(JUDGE_BRIEF_LEAD), reason);
  assert.match(reason, new RegExp(`Recheck #42 at head ${HEAD} in this machine's own review record first`, 'u'));
  // It claims no print, and names a judge no dispatch is owed for: both only as what the row does not show.
  assert.match(reason, /never that a brief was printed and never that a judge is owed a dispatch/u);
  assert.doesNotMatch(reason, /(?<!never that )a brief was printed/u);
  assert.doesNotMatch(reason, /(?<!never that a judge is owed )a dispatch is owed/u);
  // The dispatch it names: one fresh judge, that brief's own prompt, and no reconstruction of it.
  assert.match(reason, /dispatch one fresh judge from this session's main thread, in the foreground, with that brief's own prompt/u);
  assert.match(reason, /never re-rendered, re-run or reconstructed from the record/u);
  assert.match(reason, /never a second judge: the head's one judge is spent the moment the mark is taken/u);
  // The unprinted case re-runs the command; the prompt itself is never re-rendered, so the two cannot be confused.
  // The retry carries the reserved head, because `--brief` with no `--head` takes the head the forge gives for the
  // pull request (review/delegation.mjs readCurrent, `view.headRefOid`), not the checkout's: a push
  // between the recheck and the retry would otherwise spend the new head's own one judge, which no later run can give
  // back (docs/hooks.md: the head's one judge is spent the moment the mark is taken, even on a failed append).
  assert.match(reason, new RegExp(`Where the reservation is unprinted, run \`aidrian pr file-residuals 42 --brief --head ${HEAD}\` again`, 'u'));
  assert.doesNotMatch(reason, /--brief` again/u, 'no retry is printed without the head bound');
  assert.match(reason, /spend that head's one judge instead/u);
  // A 64-hex head is refused by the command's own argument check and again by the head it reads from the forge, so
  // there is no unbound retry to offer: the reason says the reservation cannot be reached and routes to the Human
  // instead of a recovery that fails. Both refusals are held by a case of their own rather than read from the source
  // — test/residual-filed.test.mjs, "a 64-hex head is refused as an argument and as the head the forge gives" — so a
  // change that let the command take such a head fails there and this wording is re-read.
  assert.match(reason, /sha256[\s\S]*dropping `--head` recovers nothing\. End the turn there and leave it to Adrian/u);
  assert.doesNotMatch(reason, /run it without `--head`/u, 'no recovery is offered that the CLI refuses');
  // The repository caution, composed from the three fields alone: with no `--repo` the command takes the repository
  // the forge calls default (review-gate.mjs prRepo), which in a fork checkout is not this one, so an unflagged retry
  // can spend another repository's head. It asks the session to pass or confirm, and names no repository itself,
  // since the obligation carries none and nothing a row holds may reach the model as words.
  assert.match(reason, /Pass the same `--repo` that reservation was made with, or confirm first/u);
  // The cost is stated conditionally, because the head bound above is checked against that pull request's own head
  // first (review/residual-filed.mjs sameCommit) and its record is checked after: the spend needs both to pass, and
  // a caution that asserted it outright would warn about a cost the command usually refuses to let anyone pay.
  assert.match(reason, /is refused before it spends anything unless that pull request stands at the very head bound above/u);
  assert.match(reason, /where both hold, it spends that head's one judge — a budget belonging to a project this session is not acting for/u);
  assert.doesNotMatch(reason, /acme|notes|upstream\/|origin\//u, 'and it names no repository at all');
  // The exit where the printed brief is gone, and the Human it is left to, named as config.json `names` gives them.
  assert.match(reason, /no longer at hand in this session[\s\S]*end the turn again and leave it to Adrian/u);
  assert.doesNotMatch(reason, /\byou\b|\byour\b/u);
  // It names that skill only to rule it out, and asks for it nowhere.
  assert.match(reason, /This is not the `pr-review-loop` skill, and no second judge\.$/u);
  assert.doesNotMatch(reason, /run the `pr-review-loop`|start the `pr-review-loop`/u);
  // Nothing the row carries beyond the three fields reaches the session: no repository, no mark, no prompt hash.
  assert.doesNotMatch(reason, /acme|notes|residual-judge|f{10}/u);
  // A caused stop, another kind's obligation and no obligation at all each yield nothing.
  assert.equal(judgeBriefOwed({ stop_hook_active: true }, { obligation: { kind: 'judge', pr: 42, head: HEAD } }), null);
  assert.equal(judgeBriefOwed({ stop_hook_active: false }, { obligation: { kind: 'dispatch', pr: 42, head: HEAD } }), null);
  assert.equal(judgeBriefOwed({ stop_hook_active: false }, {}), null);
  // A record that already holds it is silent, so the branch that names it and the branch that records it agree.
  assert.equal(judgeBriefOwed({ stop_hook_active: false },
    { obligation: { kind: 'judge', pr: 42, head: HEAD }, told: () => true }), null);
});

// The new lead is no review step, so a host that keeps a once-a-turn review map does not commit it on this send-back
// (lib/stop-review-loop.mjs reviewStepTold, opencode/bridge.mjs). Derived from those functions, not from their text.
test('the judge-brief send-back is no review step', () => {
  const reason = judgeBriefOwed({ stop_hook_active: false }, { obligation: { kind: 'judge', pr: 42, head: HEAD } });
  assert.equal(reviewStepTold(reason), false);
  assert.equal(reviewStepFeedback(reason), false);
  assert.equal(reviewStepFeedback(JUDGE_BRIEF_LEAD), false);
});

test('an open judge_brief row of an earlier turn sends a settled stop back once, through the Stop hook', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(judgeRowOf());
  // No transcript at all, which is the host shape this check exists for: nothing re-derives the reservation from the
  // turn, so the row is the only thing that names it.
  const first = await stop();
  assert.equal(first.status, 2, 'the row is what names the obligation');
  assert.ok(first.stderr.includes(JUDGE_BRIEF_LEAD), first.stderr);
  assert.match(first.stderr, new RegExp(`Recheck #42 at head ${HEAD} `, 'u'));
  // The pull request and the head were read out of `brief_mark`, and nothing else of the row reaches the session.
  assert.doesNotMatch(first.stderr, /acme|notes|residual-judge/u);
  assert.doesNotMatch(first.stderr, /run the `pr-review-loop`/u);
  assert.deepEqual(readJudgeNote(store(state), 'ses_root').seen, JUDGE_OWES);
  // Its own note, not the review one: the review-loop check named nothing here.
  assert.equal(readReviewNote(store(state), 'ses_root'), null);
  // Told once: a second settled stop on the unchanged log is silent, and the note still holds the one obligation.
  const again = await stop();
  assert.deepEqual([again.status, again.stderr], [0, '']);
  assert.deepEqual(readJudgeNote(store(state), 'ses_root').seen, JUDGE_OWES);
});

test('the judge\'s own dispatch closes the row, and another session\'s or another repository\'s row names nothing', async (t) => {
  const closed = owedProject(t);
  closed.log(judgeRowOf(), dispatchRowOf({ brief_mark: MARK }));
  const quiet = await closed.stop();
  assert.deepEqual([quiet.status, quiet.stderr], [0, ''], 'the judge was dispatched, so nothing is owed');
  assert.equal(readJudgeNote(store(closed.state), 'ses_root'), null, 'nothing named, so nothing recorded');
  // A dispatch with another mark, with none at all, or of another session leaves the reservation open.
  for (const fields of [{ brief_mark: `residual-judge acme/notes#42 ${OTHER}` }, {}, { brief_mark: MARK, session_id: 'ses_other' }]) {
    const open = owedProject(t);
    open.log(judgeRowOf(), dispatchRowOf(fields));
    assert.equal((await open.stop()).status, 2, JSON.stringify(fields));
  }
  // A subagent's row, and a row of a pull request in another repository that shares this machine's state folder.
  const subagent = owedProject(t);
  subagent.log(judgeRowOf({ main_thread: false }));
  assert.deepEqual([(await subagent.stop()).status, (await subagent.stop()).stderr], [0, '']);
  const elsewhere = owedProject(t, { repository: 'https://github.com/other/repo.git' });
  elsewhere.log(judgeRowOf());
  assert.equal((await elsewhere.stop()).status, 0);
});

// The switch, through the hook and on a row that fires without it.
//
// What this case does **not** pin, stated here because a reader would otherwise take it for more: the order of the
// switch against the reads. Silence, an empty judge note and an empty `handoffs/` folder are all equally true of a
// build that reads the log's tail, opens the store and calls git first and consults the switch afterwards —
// `openStore` computes paths and reads, and writes nothing at all, so opening the store creates no folder (proven by
// calling `projectStore` on a fixture of this shape and listing its state folder, and by mutating the store thunk in
// `hook-stop.mjs` to an eager open, which this case survived). What holds the order is `judgeBriefDue`'s own case
// above, which reads the gate from the function, and the mutation in the slice's verification path, which shows the
// gate is load-bearing. That the gate is asked *before* the read is held by code review and by the resolution trace
// the security review ran, not by any case in this suite: see the residual in the pull request body.
test('github.judgeBrief "off" silences the check, and github.reviewLoop "ask" does not', async (t) => {
  const off = owedProject(t, { github: { judgeBrief: 'off' } });
  off.log(judgeRowOf());
  const silent = await off.stop();
  assert.deepEqual([silent.status, silent.stderr], [0, ''], 'the switch is off, so nothing fires');
  assert.equal(existsSync(path.join(off.state, 'handoffs')), false, 'and the hook wrote no note of any name');
  assert.equal(readJudgeNote(store(off.state), 'ses_root'), null, 'and no continuation marker was left behind');
  // The same row with the review loop off instead: this check has a switch of its own, and `github.reviewLoop` is not it.
  const asked = owedProject(t, { github: { reviewLoop: 'ask' } });
  asked.log(judgeRowOf());
  const loud = await asked.stop();
  assert.equal(loud.status, 2, 'the review loop being off takes nothing away from this check');
  assert.ok(loud.stderr.includes(JUDGE_BRIEF_LEAD), loud.stderr);
  assert.deepEqual(readJudgeNote(store(asked.state), 'ses_root').seen, JUDGE_OWES);
  // And both off together: the row still names nothing.
  const both = owedProject(t, { github: { reviewLoop: 'ask', judgeBrief: 'off' } });
  both.log(judgeRowOf());
  assert.deepEqual([(await both.stop()).status, (await both.stop()).stderr], [0, '']);
});

// A host whose adapter does not declare `judgeDispatch` can issue no brief at all: `--brief` refuses before it
// reserves anything or writes a row (review/waiver-stand.mjs judgeHostProblem), so no session there holds a row of its
// own and the check is not due. Codex declares neither that nor `dispatchRows`. The gate is the capability the adapter
// declares, never the host's name.
test('a host whose CLI cannot issue the brief is never reminded of a judge brief', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(judgeRowOf());
  const codex = await stop({ turn_id: 'turn-7', last_assistant_message: 'The brief is printed.' });
  assert.deepEqual([codex.status, codex.stderr], [0, ''], 'no read, so no reminder and nothing recorded');
  assert.equal(readJudgeNote(store(state), 'ses_root'), null);
  // The same store, the same row, the same session: only the host differs.
  const claude = await stop();
  assert.equal(claude.status, 2);
  assert.ok(claude.stderr.includes(JUDGE_BRIEF_LEAD), claude.stderr);
});

// The order, and what a check before this one costs the obligation. The review-loop check comes first and the
// judge-brief one follows at the next stop, so one settled stop never carries both.
test('the review-loop check is named first, and the judge brief at the next stop', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(owedRowOf(), judgeRowOf());
  const first = await stop();
  assert.equal(first.status, 2);
  assert.match(first.stderr, /^The review workflow requested a reviewer for #42\./u, first.stderr);
  assert.ok(!first.stderr.includes(JUDGE_BRIEF_LEAD), 'one send-back a stop, and the earlier workflow step wins it');
  assert.equal(readJudgeNote(store(state), 'ses_root'), null, 'so the judge obligation is still owed');
  // The reviewer stayed undispatched and the record now holds that obligation, so this stop names the judge brief.
  const next = await stop();
  assert.equal(next.status, 2);
  assert.ok(next.stderr.includes(JUDGE_BRIEF_LEAD), next.stderr);
  assert.deepEqual(readJudgeNote(store(state), 'ses_root').seen, JUDGE_OWES);
  // Both told of, nothing else named: the third stop is silent.
  const third = await stop();
  assert.deepEqual([third.status, third.stderr], [0, '']);
});

test('a check before the judge-brief one leaves the reservation owed, and a caused stop names nothing', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(judgeRowOf());
  // The announce check fires on the last message alone and comes first, so this send-back names no reservation.
  const announced = await stop({ last_assistant_message: 'I will dispatch the judge now.' });
  assert.equal(announced.status, 2);
  assert.match(announced.stderr, /announces work/u);
  assert.doesNotMatch(announced.stderr, /#42/u);
  assert.equal(readJudgeNote(store(state), 'ses_root'), null, 'an obligation the session never heard is not consumed');
  // A stop a hook caused reads no row at all, so it records nothing either.
  const caused = await stop({ stop_hook_active: true, last_assistant_message: 'Still thinking about it.' });
  assert.deepEqual([caused.status, caused.stderr], [0, '']);
  assert.equal(readJudgeNote(store(state), 'ses_root'), null);
  // The next settled stop reads the same row again and names it.
  const owed = await stop();
  assert.equal(owed.status, 2);
  assert.ok(owed.stderr.includes(JUDGE_BRIEF_LEAD), owed.stderr);
  assert.deepEqual(readJudgeNote(store(state), 'ses_root').seen, JUDGE_OWES);
});

// The lead is one of the marks the hook reads its own send-backs by (hook-stop.mjs MARKS), so after its send-back the
// check reads as spent and the checks after it still run on the stop that send-back caused. With the lead missing from
// that list the hook would recognise no check in the transcript and run none of them, so this stop would be silent.
test('the judge-brief send-back marks its own check spent, and the checks after it still run', async (t) => {
  const { stop, log, transcript } = owedProject(t);
  log(judgeRowOf());
  const first = await stop();
  assert.equal(first.status, 2);
  const file = transcript(REPLIED[0], sentBack(first.stderr.trim()),
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: ITEMS }] } });
  const caused = await stop({ stop_hook_active: true, transcript_path: file, last_assistant_message: ITEMS });
  assert.equal(caused.status, 2, 'the hand-back check, which comes after this one, still runs');
  assert.match(caused.stderr, /^The last message lists /mu);
  assert.ok(!caused.stderr.includes(JUDGE_BRIEF_LEAD), 'and this check is spent, so it sends nothing back again');
});

// Each note is counted on its own, so neither obligation can starve the other at the cap (lib/continuation.mjs). Driven
// through the hook and the real notes, because the starving is a property of the two reads and the one hook together.
test('a full review note still lets a judge brief through, and a full judge note still lets an owed row through', async (t) => {
  const full = owedProject(t);
  for (let pr = 1; pr <= OBLIGATION_CAP; pr += 1) take(full.state, 'ses_root', { kind: 'dispatch', pr, head: HEAD });
  assert.equal(obligationsHeld(store(full.state), 'ses_root'), OBLIGATION_CAP);
  full.log(owedRowOf({ pr: 99 }), judgeRowOf());
  const judged = await full.stop();
  assert.equal(judged.status, 2, 'the review note is full, so the owed read withholds its row');
  assert.ok(judged.stderr.includes(JUDGE_BRIEF_LEAD), judged.stderr);
  assert.deepEqual(readJudgeNote(store(full.state), 'ses_root').seen, JUDGE_OWES);
  // The reverse: a judge note at its cap holds nothing back from the review-loop check.
  const other = owedProject(t);
  for (let pr = 1; pr <= OBLIGATION_CAP; pr += 1) takeJudge(other.state, 'ses_root', { kind: 'judge', pr, head: LONG });
  assert.equal(judgeObligationsHeld(store(other.state), 'ses_root'), OBLIGATION_CAP);
  other.log(judgeRowOf(), owedRowOf({ pr: 99 }));
  const reviewed = await other.stop();
  assert.equal(reviewed.status, 2);
  assert.match(reviewed.stderr, /requested a reviewer for #99\./u);
  assert.equal(obligationsHeld(store(other.state), 'ses_root'), 1, 'the review note holds its own entry alone');
  assert.equal(judgeObligationsHeld(store(other.state), 'ses_root'), OBLIGATION_CAP, 'and no judge entry was evicted');
});

test('a judge note the hook cannot write leaves the reservation owed rather than costing the send-back', async (t) => {
  const { stop, state, log } = owedProject(t);
  log(judgeRowOf());
  const handoffs = path.join(state, 'handoffs');
  mkdirSync(handoffs, { recursive: true, mode: 0o700 });
  chmodSync(handoffs, 0o500);
  t.after(() => { try { chmodSync(handoffs, 0o700); } catch { /* already removed */ } });
  const refused = await stop();
  assert.equal(refused.status, 2, 'the write the disk refused costs this reminder nothing');
  assert.ok(refused.stderr.includes(JUDGE_BRIEF_LEAD), refused.stderr);
  assert.equal(readJudgeNote(store(state), 'ses_root'), null);
  // With the folder writable again the same reservation is still owed, and recorded once.
  chmodSync(handoffs, 0o700);
  const written = await stop();
  assert.equal(written.status, 2);
  assert.deepEqual(readJudgeNote(store(state), 'ses_root').seen, JUDGE_OWES);
});
