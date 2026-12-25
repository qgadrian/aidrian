// The continuation object: the formal workflow obligations a session still owes, and the record of the ones it was
// already told about. An obligation is what a workflow owes after a step it has taken, read from evidence the session
// itself produced: today, the review step of a draft pull request (lib/review-dispatch.mjs reviewEvidence), as
// `{ kind, pr, head }` and nothing else, so no brief, repository or reviewer name is carried.
//
// Duplicate prevention is the object's whole job here. A host without a transcript reader cannot tell a repeated idle
// from a new turn, so it supplies the same evidence again, and a host that keeps that answer in its own process
// (plugins/aidrian/opencode/bridge.mjs `reviewTurns`) forgets it when the process restarts or the session resumes.
// The record in the project's continuation store (lib/handoff-markers.mjs `review-<session>.json`) outlives both, so
// an obligation sends the session back once and a restart does not repeat it. A host with a transcript reader keeps
// reading its own send-backs instead (lib/transcript.mjs SENT_BACK): the record only governs supplied evidence.
//
// An obligation is kept conservatively. A record this module cannot read suppresses nothing, and a repeat within a day
// of the same pull request, stage and head is dropped, while a changed head, a changed stage or another pull request is
// its own obligation: a false send-back costs more than a missed one (lib/stop-review-loop.mjs).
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

// `evidence` when the session `session` has not been told about its obligation yet, and null when it has. Recording it
// is the taking: a later call of any process reads the record and returns null. `evidence` that names no obligation,
// and one the record cannot be written for, are returned unchanged, so the check that reads it still fires.
export function takeObligation(store, session, evidence, { now = Date.now() } = {}) {
  const obligation = obligationOf(evidence);
  if (!obligation) return evidence;
  const note = readReviewNote(store, session, { now });
  const seen = note?.seen ?? [];
  if (seen.some((each) => same(each, obligation))) return null;
  noteReview(store, session, [...seen, obligation], { now });
  return evidence;
}
