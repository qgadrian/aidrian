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
// keeps reading its own send-backs instead (lib/transcript.mjs SENT_BACK): the record only governs supplied evidence.
//
// An obligation is kept conservatively. A repeat within a day of the same pull request, stage and head is dropped, while
// a changed head, a changed stage or another pull request is its own obligation: a false send-back costs more than a
// missed one (lib/stop-review-loop.mjs). Nothing this module cannot do suppresses an obligation: a record it cannot
// read, a refused store and a write the disk refuses each leave it owed. Reading and recording are two calls, because
// the obligation is recorded only by the check that actually names it in a send-back: a check that runs before the
// review-loop check (hook-stop.mjs) can end the turn first, and a send-back that never mentions the obligation must
// leave it owed.
//
// What the object does not do: it holds no owner. Discharging a review obligation needs an agent dispatch, and a
// session cannot dispatch an agent inside its own cycle on every host, so an obligation a session cannot discharge
// itself still has to reach a coordinator by hand. docs/hooks.md#review-loop-check describes the check that reads it.

import { OBLIGATION_CAP, noteReview, readReviewNote } from './handoff-markers.mjs';

export { OBLIGATION_CAP };

// The obligation `evidence` names, as `{ kind, pr, head }`, or null when it names none. The fields are the Stop
// payload's `review_evidence`, which the host adapter fills from a review step's own result.
export function obligationOf(evidence) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return null;
  const { kind, pr, head } = evidence;
  if (kind !== 'dispatch' && kind !== 'running') return null;
  if (!Number.isSafeInteger(pr) || pr < 1) return null;
  if (typeof head !== 'string' || !/^[a-f0-9]{40}$/u.test(head)) return null;
  return { kind, pr, head };
}

const same = (a, b) => a.kind === b.kind && a.pr === b.pr && a.head === b.head;

// The obligations the record holds for `session`, and whether `obligation` is among them.
const seenBy = (store, session, now) => readReviewNote(store, session, { now })?.seen ?? [];

// `evidence` when the session `session` has not been told about its obligation yet, and null when it has. Reads only:
// an obligation is recorded by recordObligation, once a check names it. `evidence` that names no obligation is returned
// unchanged, so the check that reads it still fires.
export function pendingObligation(store, session, evidence, { now = Date.now() } = {}) {
  const obligation = obligationOf(evidence);
  if (!obligation) return evidence;
  return seenBy(store, session, now).some((each) => same(each, obligation)) ? null : evidence;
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

// Records the obligation `evidence` names as one `session` has now been told about, so no later idle names it again.
// Returns the file, or null when it records nothing: evidence that names no obligation, one already recorded, a refused
// store, or a write the disk refuses, which leaves the obligation owed rather than costing the turn its send-back.
export function recordObligation(store, session, evidence, { now = Date.now() } = {}) {
  const obligation = obligationOf(evidence);
  if (!obligation) return null;
  const seen = seenBy(store, session, now);
  if (seen.some((each) => same(each, obligation))) return null;
  try {
    return noteReview(store, session, [...seen, obligation], { now });
  } catch {
    return null;
  }
}
