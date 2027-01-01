// The continuation object: the formal workflow obligations a session still owes, and the record of the ones it was
// already told about. An obligation is what a workflow owes after a step it has taken, read from evidence the session
// itself produced: today, the review step of a draft pull request (lib/review-dispatch.mjs reviewEvidence), as
// `{ kind, pr, head }` and nothing else, so no brief, repository or reviewer name is carried.
//
// Duplicate prevention is the object's whole job here. A host without a transcript reader cannot tell a repeated idle
// from a new turn, so it supplies the same evidence again, and the answer that stops the second send-back lives in that
// host's own process (plugins/aidrian/opencode/bridge.mjs `reviewTurns`), which forgets it when the process restarts or
// the session resumes. The record in the project's continuation store (lib/handoff-markers.mjs `review-<session>.json`)
// backs that answer across a restart; it does not replace it, and the two hold together. A host with a transcript reader
// keeps reading its own send-backs instead (lib/transcript.mjs SENT_BACK), so inside one turn the record decides nothing
// there. Across turns it decides on every host: the obligation of any reason that named a step is recorded, because the
// same obligation can reach the next stop from a `dispatch_owed` row of the log instead of from the turn
// (lib/dispatch-owed.mjs), and one send-back an obligation is the promise. What stays the supplied step's alone is the
// wording the record adds: the blocked siblings and the briefs issued (lib/stop-review-loop.mjs).
//
// An obligation is kept conservatively. A repeat within a day of the same pull request, stage and head is dropped, while
// a changed head, a changed stage or another pull request is its own obligation: a false send-back costs more than a
// missed one (lib/stop-review-loop.mjs). Nothing this module cannot do suppresses an obligation: a record it cannot
// read, a refused store and a write the disk refuses each leave it owed. Reading and recording are two calls, because
// the obligation is recorded only by the check that actually names it in a send-back: a check that runs before the
// review-loop check (hook-stop.mjs) can end the turn first, and a send-back that never mentions the obligation must
// leave it owed.
//
// The object carries one other record of the same shape, for the other thing a session forgets: the dispatches it
// issued. A dispatch is `{ child, marker }`, the child session and the absolute path of the handoff file the brief told
// it to write, and `dispatch-<session>.json` in the same store holds the ones the session was told about. A session
// issues several, so the payload names several and the record keeps several: two dispatches may fall before a single
// idle, and the later one does not retire the earlier one's work, so a send-back that named the later alone would ask
// the parent to retire the wrong set and leave the earlier child running unread. Its whole job
// is to name a brief the session can no longer see: compaction drops the dispatch out of the transcript, a restart
// empties the host's own launch map, and the Stop payload carries no dispatch of its own, so a parent that compacted
// knows that it dispatched and not what it issued. The record is read and written by exactly the same rules as the
// obligation: it is written only by the branch of a check that names it in a send-back, a record it cannot read names
// nothing rather than hiding one, and a refused store or a write the disk refuses leaves the dispatch pending.
// The record never names a parent's receipt of a child's report: that is the child's own stop, which reaches a hook
// only where a host turns its child-idle route on (docs/providers/opencode.md#limits), and there the payload names the
// child and its root itself, so nothing has to be recorded for it.
//
// One other obligation is read and recorded by exactly these rules, in a note of its own: the judge of a pull request
// head whose brief a session reserved and never dispatched (lib/dispatch-owed.mjs), kept in `judge-<session>.json`
// rather than beside the review obligations, because the Stop hook stops each read at its own note's cap and a shared
// note would let either obligation silence the other's reminder (scripts/hook-stop.mjs).
//
// What the object does not do: it holds no owner. Discharging a review obligation needs an agent dispatch, and a
// session cannot dispatch an agent inside its own cycle on every host, so an obligation a session cannot discharge
// itself still has to reach a coordinator by hand. docs/hooks.md#review-loop-check describes the check that reads it.

import { DISPATCH_CAP, isObligation, isSent, noteDispatch, noteDraft, noteHandBack, noteJudge, noteReview, OBLIGATION_CAP,
  OBLIGATION_KINDS, readDispatchNote, readDraftNote, readHandBackNote, readJudgeNote, readReviewNote } from './handoff-markers.mjs';

export { DISPATCH_CAP, OBLIGATION_CAP, OBLIGATION_KINDS };

// The obligation `evidence` names, as `{ kind, pr, head }`, or null when it names none. The fields are the Stop
// payload's `review_evidence`, which the host adapter fills from a review step's own result, or the three fields a
// reader of the dispatch log reads out of a row (lib/dispatch-owed.mjs).
//
// The three fields are rebuilt into an object of their own and handed to the store's own shape guard, which holds the
// kind list and the head grammar of each kind (lib/handoff-markers.mjs isObligation): one holder, so the contract this
// returns and the contract the note accepts cannot drift, and nothing but those three fields is ever carried. The head
// grammar is per kind — `judge` takes 40 or 64 hex, `dispatch` and `running` 40 — and the reason it is per kind is
// stated beside that guard.
export function obligationOf(evidence) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return null;
  const { kind, pr, head } = evidence;
  const obligation = { kind, pr, head };
  return isObligation(obligation) ? obligation : null;
}

const same = (a, b) => a.kind === b.kind && a.pr === b.pr && a.head === b.head;

// The two notes an obligation may be recorded in, each with its own reader and writer, so neither one's cap counts the
// other's entries: the review note for the obligations of a review step, and the judge note for an undispatched judge
// brief. The functions below take the note they work on, so there is one copy of each rule.
const NOTES = Object.freeze({
  review: { read: readReviewNote, write: noteReview },
  judge: { read: readJudgeNote, write: noteJudge },
  draft: { read: readDraftNote, write: noteDraft },
  // Not an obligation note: the merge hand-back watermark, { file, offset, at }, read and written only by its own two below.
  handback: { read: readHandBackNote, write: noteHandBack },
});

// The obligations the note `note` holds for `session`.
const seenIn = (note, store, session, now) => NOTES[note].read(store, session, { now })?.seen ?? [];

// `evidence` when `session` has not been told about its obligation yet, by the note `note`, and null when it has.
const pendingIn = (note, store, session, evidence, now) => {
  const obligation = obligationOf(evidence);
  if (!obligation) return evidence;
  return seenIn(note, store, session, now).some((each) => same(each, obligation)) ? null : evidence;
};

// Records the obligation `evidence` names in the note `note`, or null when it records nothing.
// `keep` says which earlier entries stay, so a note can drop the ones no longer owed before the cap evicts one that is.
const recordIn = (note, store, session, evidence, now, keep = () => true) => {
  const obligation = obligationOf(evidence);
  if (!obligation) return null;
  const seen = seenIn(note, store, session, now);
  if (seen.some((each) => same(each, obligation))) return null;
  try {
    return NOTES[note].write(store, session, [...seen.filter(keep), obligation], { now });
  } catch {
    return null;
  }
};

// The obligations the review record holds for `session`, and whether `obligation` is among them.
const seenBy = (store, session, now) => seenIn('review', store, session, now);

// `evidence` when the session `session` has not been told about its obligation yet, and null when it has. Reads only:
// an obligation is recorded by recordObligation, once a check names it. `evidence` that names no obligation is returned
// unchanged, so the check that reads it still fires.
export function pendingObligation(store, session, evidence, { now = Date.now() } = {}) {
  return pendingIn('review', store, session, evidence, now);
}

// The obligations `session` was already told about that the obligation `evidence` names does not supersede: those of
// another pull request, one for each, the one the session was told of last. A send-back that names a new obligation
// names these beside it, so one that is blocked, and that the session stopped working on, is not forgotten by the one
// reminder it ever got (lib/stop-review-loop.mjs). No settlement signal exists to read, so none of them is known to be
// unfinished: the send-back asks for the same recheck of each rather than claiming it is still open. A later stage or
// head of the same pull request is that pull request's current obligation, so the two never stand side by side.
// The order is the record's, which is append-ordered, at each pull request's last entry, so the one named longest ago
// and never settled comes first. Reads only, and an empty list wherever the record is empty, refused, unreadable or
// another session's: a sibling is only ever named in a send-back a new obligation already earned.
export function blockedSiblings(store, session, evidence, { now = Date.now() } = {}) {
  const obligation = obligationOf(evidence);
  if (!obligation) return [];
  const byPull = new Map();
  for (const each of seenBy(store, session, now)) {
    if (each.pr === obligation.pr) continue;
    byPull.delete(each.pr);
    byPull.set(each.pr, each);
  }
  return [...byPull.values()];
}

// How many obligations the record holds for `session`, at most OBLIGATION_CAP. A caller that would earn one more
// reminder than the record can hold reads this first: noteReview keeps the newest OBLIGATION_CAP entries, so recording
// another drops the oldest, and an obligation no longer in the record reads as never told and can be named again, each
// reminder costing another still-open entry. Reads only, and 0 wherever the record is empty, refused, unreadable or
// another session's, so a record it cannot read holds nothing back.
export const obligationsHeld = (store, session, { now = Date.now() } = {}) => seenBy(store, session, now).length;

// Records the obligation `evidence` names as one `session` has now been told about, so no later idle names it again.
// Returns the file, or null when it records nothing: evidence that names no obligation, one already recorded, a refused
// store, or a write the disk refuses, which leaves the obligation owed rather than costing the turn its send-back.
export function recordObligation(store, session, evidence, { now = Date.now() } = {}) {
  return recordIn('review', store, session, evidence, now);
}

// The same three reads and writes over the judge note, for the obligation an undispatched judge brief names
// (lib/dispatch-owed.mjs). They are separate calls rather than a kind test inside the three above, because the note is
// what has to be separate: the Stop hook stops each read at its own note's cap, so a judge obligation can neither
// silence the review-loop reminder nor be silenced by it, and no entry of one kind evicts an entry of the other.
// Every other rule is the review note's: one send-back an obligation, a record read before a check names it and
// written only by the branch that names it, and a note the hook cannot read or write leaving the obligation owed.
export function pendingJudgeObligation(store, session, evidence, { now = Date.now() } = {}) {
  return pendingIn('judge', store, session, evidence, now);
}

export function recordJudgeObligation(store, session, evidence, { now = Date.now() } = {}) {
  return recordIn('judge', store, session, evidence, now);
}

// How many judge obligations the judge note holds for `session`, at most OBLIGATION_CAP, by obligationsHeld's own rule
// and over the judge note alone, so a full review note holds nothing back here and a full judge note holds nothing
// back there.
export const judgeObligationsHeld = (store, session, { now = Date.now() } = {}) =>
  seenIn('judge', store, session, now).length;

// The same three over the draft note, for a draft a host with no transcript recorded and no review closed
// (lib/dispatch-owed.mjs draftObligation), by the judge note's rules and in a note of its own for the judge note's reason.
export function pendingDraftObligation(store, session, evidence, { now = Date.now() } = {}) {
  return pendingIn('draft', store, session, evidence, now);
}

// `open`, the drafts still owed (lib/dispatch-owed.mjs draftObligation), makes both count and keep only the entries of
// those drafts, so a settled draft never uses up the cap and a new draft after OBLIGATION_CAP settled ones is told.
const stillOpen = (open) => (each) => !open || open.some((one) => one.pr === each.pr);
export function recordDraftObligation(store, session, evidence, { now = Date.now(), open } = {}) {
  return recordIn('draft', store, session, evidence, now, stillOpen(open));
}

export const draftObligationsHeld = (store, session, { now = Date.now(), open } = {}) =>
  seenIn('draft', store, session, now).filter(stillOpen(open)).length;

// The merge hand-back watermark of `session` on a host that reads no transcript, as `{ file, offset }`: the log file and
// the byte offset where the read of the last settled stop that judged its rows stopped (lib/dispatch-owed.mjs
// handBackActions `cursor`), null when the note is missing or cannot be read, which judges the day's rows again, once.
// It holds no obligation, so it reads none of the rules above.
export function handBackAfter(store, session, { now = Date.now() } = {}) {
  return handBackNote(store, session, { now })?.after ?? null;
}

// The same watermark with the time its note was written, as `{ after, written }`, or null: handBackActions tells a
// newer stop's watermark from a truncated file's by that time, which is that stop's clock after its read, so mostly.
export function handBackNote(store, session, { now = Date.now() } = {}) {
  const note = NOTES.handback.read(store, session, { now });
  return note ? { after: { file: note.file, offset: note.offset }, written: note.at } : null;
}

// Records `cursor` as that watermark, or null when the store or the disk refuses it, or it is no cursor: a missed
// retirement, which the rows' own day bounds.
export function recordHandBack(store, session, cursor, { now = Date.now() } = {}) {
  try {
    return NOTES.handback.write(store, session, cursor, { now });
  } catch {
    return null;
  }
}

// The dispatch `evidence` names, as `{ child, marker }`, or null when it names none. Its two fields are checked by the
// store's own shape, so a dispatch this names is one the store can hold.
export function dispatchOf(evidence) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return null;
  const { child, marker } = evidence;
  return isSent({ child, marker }) ? { child, marker } : null;
}

// The dispatches `evidence` names, oldest mention first, and an empty list when it names none. The field is the Stop
// payload's `dispatch_evidence`, which the host adapter fills from the dispatches the session itself made: the object
// alone where it made one, and the list of them where it made several before this idle, which is the case a parent has
// to retire superseded work in. A member the store could not hold drops out alone rather than voiding the ones beside
// it, a dispatch mentioned twice collapses to its last mention, and at most DISPATCH_CAP survive, the newest, since the
// record holds no more than that and naming a brief it then drops would have the session hear that brief again.
export function dispatchesOf(evidence) {
  const byMention = new Map();
  for (const each of Array.isArray(evidence) ? evidence : [evidence]) {
    const dispatch = dispatchOf(each);
    if (!dispatch) continue;
    const key = `${dispatch.child}\u0000${dispatch.marker}`;
    byMention.delete(key);
    byMention.set(key, dispatch);
  }
  return [...byMention.values()].slice(-DISPATCH_CAP);
}

const sameSent = (a, b) => a.child === b.child && a.marker === b.marker;

// The dispatches the record holds for `session`.
const sentBy = (store, session, now) => readDispatchNote(store, session, { now })?.sent ?? [];

// The dispatches `evidence` names that `session` has not been told about yet, oldest mention first, and an empty list
// when it has been told of every one, or the evidence names none. The host supplies the dispatches it still holds on
// every idle, so the ones already recorded drop out here and the rest are named together. Reads only: a dispatch is
// recorded by recordDispatches, once a check names it.
export function pendingDispatches(store, session, evidence, { now = Date.now() } = {}) {
  const dispatches = dispatchesOf(evidence);
  if (!dispatches.length) return [];
  const sent = sentBy(store, session, now);
  return dispatches.filter((each) => !sent.some((was) => sameSent(was, each)));
}

// The dispatches `session` was already told about that none of `dispatches` is: one for each child, as the session was
// last told of it, minus the payload's own, which that send-back names itself. The order is the record's, which is
// append-ordered, at each child's last entry, so the brief named longest ago comes first. A send-back that names a new
// dispatch names these beside it, so a parent that compacted can tell which of its briefs the newer ones superseded and
// retire that work rather than leaving it running. A dispatch drops out by child and handoff file together, never by
// child alone: a replacement brief is delivered by resuming the child that already has one, and that resume replaces
// neither the file the child's own launch named nor the work owed at it, so the superseded file is exactly what the
// parent has to retire and it stays named beside its replacement (docs/hooks.md#the-dispatch-record). Reads only, and
// an empty list wherever the record is empty, refused, unreadable or another session's: an earlier dispatch is only
// ever named in a send-back a new one already earned.
export function earlierDispatches(store, session, dispatches, { now = Date.now() } = {}) {
  if (!Array.isArray(dispatches) || !dispatches.length) return [];
  const byChild = new Map();
  for (const each of sentBy(store, session, now)) {
    if (dispatches.some((one) => one && sameSent(one, each))) continue;
    byChild.delete(each.child);
    byChild.set(each.child, each);
  }
  return [...byChild.values()];
}

// Records `dispatches` as the ones `session` has now been told about, so no later idle names them again. One write
// holds them all, so a disk that refuses it leaves every one of them pending together. Returns the file, or null when
// it records nothing: no dispatch, every one already recorded, a refused store, or a write the disk refuses, which
// leaves them pending rather than costing the turn its send-back.
export function recordDispatches(store, session, dispatches, { now = Date.now() } = {}) {
  const named = dispatchesOf(dispatches);
  if (!named.length) return null;
  const sent = sentBy(store, session, now);
  const added = named.filter((each) => !sent.some((was) => sameSent(was, each)));
  if (!added.length) return null;
  try {
    return noteDispatch(store, session, [...sent, ...added], { now });
  } catch {
    return null;
  }
}
