// The release of a finding that holds the merge for the Human (findings.mjs holdsMerge): an `aidrian pr attest` that
// lists it as `fixed` by its id. Nothing else an attest records ends one (findings.mjs recordFindings).

import { isObject } from '../fs.mjs';
import { entriesOf, flagged, GROUPS, heldId, holdsMerge, isFindingId, listOf, reportedIn, securitySeverity } from './findings.mjs';
import { FINISHED } from './state.mjs';

// The passes of `state` that hold the merge for finding `id`.
export const holdersOf = (state, id) => Object.entries(isObject(state?.passes) ? state.passes : {})
  .filter(([, result]) => entriesOf(result).some((finding) => holdsMerge(finding) && heldId(finding) === id)).map(([pass]) => pass);

// Ends, in every pass's result, the hold of each finding that `list`, an attest over pass `passId` at `head`, gives as
// fixed by its id, and returns those ids. Throws, before it changes `state`, when one cannot end: the pass does not hold
// it, its id names two findings, a result of the judged head reports it, no step finished its review of `head` or gave
// this pass to an agent there, or it is a security finding and the pass is no security pass of the head's plan. An open
// finding the pass's input listed (`listed`) that only another pass holds is closed as any other is, and ends no hold.
export function releaseHolds(state, passId, head, list, listed) {
  const { outcome, planNote } = state;
  const reviewed = outcome?.head === head && (FINISHED.has(outcome.status) || state.dispatched?.[passId]?.head === head);
  // A clean merge from the base branch runs no reviewer: its review is that of the head it carried from, and after a
  // second such merge that of the head last planned.
  const judged = [head, outcome?.carried_from, planNote?.head].filter(Boolean);
  const results = Object.values(isObject(state.passes) ? state.passes : {});
  const released = new Set();
  for (const fixed of list.filter((each) => each.state === 'fixed' && isFindingId(each.returned_id))) {
    const id = fixed.returned_id;
    const holders = holdersOf(state, id);
    const own = holders.includes(passId);
    if (!holders.length || (!own && listOf(listed).includes(id) && state.index?.[id]?.state === 'open')) continue;
    const copies = holders.flatMap((pass) => entriesOf(state.passes[pass])).filter((finding) => heldId(finding) === id);
    const security = [fixed, ...copies].some((finding) => flagged(finding.security) || securitySeverity(finding.severity));
    const securityPass = listOf(planNote?.current).includes(passId) && planNote.passes?.[passId]?.security === true;
    const reported = results.some((result) => (judged.includes(result?.head) && reportedIn(result).some((finding) => heldId(finding) === id)))
      || copies.some((finding) => judged.includes(finding.attested));
    const why = [
      [!own, `${passId} does not hold it: attest it over ${holders[0]}`],
      [new Set(copies.filter((finding) => finding.id === id).map((finding) => finding.mint)).size > 1, 'the record holds two findings under that id: the merge waits for the Human'],
      [!reviewed, 'no review of this head finished: run `aidrian pr review` until it does, then attest it again'],
      [reported, 'the review of this head reports it: push the fix, run `aidrian pr review` until it finishes, then attest it on that head'],
      [security && !securityPass, `it is a security finding, and ${passId} is no security pass of this head's plan: the merge waits for the Human`],
    ].find(([fails]) => fails)?.[1];
    if (why) throw new Error(`finding ${id} holds the merge and cannot be recorded as fixed, so nothing was recorded: ${why}`);
    released.add(id);
  }
  const ended = (finding) => isObject(finding) && holdsMerge(finding) && released.has(heldId(finding));
  for (const result of results.filter((each) => entriesOf(each).some(ended))) {
    for (const key of GROUPS) if (Array.isArray(result[key])) result[key] = result[key].filter((finding) => !ended(finding));
    result.at = justAfter(result.at);
  }
  return released;
}

// The `at` of a result a release changed: past the one it had, so a step that read the record before the release takes
// the change in (record-merge.mjs keepRecorded), and before now, so a result that step recorded itself since still
// stands. Its `recording` stays: a new one would void each ruling on the pass's violated verdicts (flows.mjs answersFor).
const justAfter = (at) => new Date((Date.parse(at) || 0) + 1).toISOString();
