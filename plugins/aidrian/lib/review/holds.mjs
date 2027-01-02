// The release of a finding that holds the merge for the Human (findings.mjs holdsMerge): an `aidrian pr attest` that
// lists it as `fixed` by its id. Nothing else an attest records ends one (findings.mjs recordFindings).

import { isObject } from '../fs.mjs';
import { entriesOf, flagged, heldId, holdsMerge, isFindingId, listOf, reportedIn, RESTART_HOLDS, securitySeverity } from './findings.mjs';
import { FINISHED } from './state.mjs';

// The passes of `state` that hold the merge for finding `id`. Not the holds a review restart kept (RESTART_HOLDS): no
// pass runs under that id, so no attest releases a hold only it keeps, which waits for the Human.
export const holdersOf = (state, id) => Object.entries(isObject(state?.passes) ? state.passes : {})
  .filter(([pass, result]) => pass !== RESTART_HOLDS && entriesOf(result).some((finding) => holdsMerge(finding) && heldId(finding) === id)).map(([pass]) => pass);

// The findings whose hold `list`, an attest over pass `passId` at `head`, ends by giving them as fixed by their id: a Map
// from each id to the `at` of every pass result that held it, by pass, which recordFindings notes as the release
// (findings.mjs endReleased). Changes nothing, and throws when one cannot end: the pass does not hold it, its id names
// two findings, a result of the judged head reports it, no step finished its review of `head` or gave this pass to an
// agent there, or it is a security finding and the pass is no security pass of the head's plan. An open finding the
// pass's input listed (`listed`) that only another pass holds is closed as any other is, and ends no hold.
export function releaseHolds(state, passId, head, list, listed) {
  const { outcome, planNote } = state;
  const reviewed = outcome?.head === head && (FINISHED.has(outcome.status) || state.dispatched?.[passId]?.head === head);
  // A clean merge from the base branch runs no reviewer: its review is that of the head it carried from, and after a
  // second such merge that of the head last planned.
  const judged = [head, outcome?.carried_from, planNote?.head].filter(Boolean);
  const results = Object.values(isObject(state.passes) ? state.passes : {});
  const released = new Map();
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
    released.set(id, Object.fromEntries(holders.map((pass) => [pass, state.passes[pass].at ?? null])));
  }
  return released;
}
