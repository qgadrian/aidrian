// The review bot's settled answer on a review record: a clean receipt the review loop took although the bot's status
// card still records an earlier finding (pr-await-review.mjs latestBotSignal), kept on its pass as `bot.settled_finding`.
// The loop and merge trust differ on that card, so whatever counts the answer says the Human merges.

import { isObject } from '../fs.mjs';
import { notedPlan } from './findings.mjs';
import { FINISHED, sameCommit } from './state.mjs';

// The line for a settled answer among `results`, pass results that count for one head, or null: the step's
// `human_merge`, and why auto-merge refuses. It speaks of the bot's answer alone: other work may still be open.
export function humanMerge(results) {
  const settled = results.find((each) => each?.bot?.settled_finding === true);
  return settled ? `the review bot's status card of ${String(settled.head).slice(0, 7)} still records an earlier finding, though nothing on it is unresolved and the bot's threads are resolved: the bot has nothing left to fix, but a merge no Human asks for refuses this card, so the Human merges` : null;
}

// The pass results of `state` that count for `head`, read from the record alone: those of that commit, whatever plan ran
// last, and, when `outcome` is of that head, those of the head its review carried from and of the head last planned (a
// second clean base merge names only the first merge), and, for a finished review, every pass of the noted plan, since
// the step reuses an earlier result the change since does not touch.
export function countedFor(state, head, outcome = state.outcome) {
  const passes = isObject(state.passes) ? state.passes : {};
  const own = sameCommit(outcome?.head, head);
  const heads = own ? [head, outcome.carried_from, state.planNote?.head] : [head];
  const planned = own && FINISHED.has(outcome.status) ? notedPlan(state)?.map((pass) => pass.id) ?? Object.keys(passes) : [];
  return Object.entries(passes).filter(([id, result]) => planned.includes(id) || heads.some((each) => sameCommit(result?.head, each))).map(([, result]) => result);
}
