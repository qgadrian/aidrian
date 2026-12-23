// The review bot's settled answer on a review record: a clean receipt the review loop took although the bot's status
// card still records an earlier finding (pr-await-review.mjs latestBotSignal), kept on its pass as `bot.settled_finding`.
// The loop and merge trust differ on that card, so whatever counts the answer says the Human merges.

import { isObject } from '../fs.mjs';
import { sameCommit } from './state.mjs';

// The line for a settled answer among `results`, pass results that count for one head, or null: the step's
// `human_merge`, and why auto-merge refuses. It speaks of the bot's answer alone: other work may still be open.
export function humanMerge(results) {
  const settled = results.find((each) => each?.bot?.settled_finding === true);
  return settled ? `the review bot's status card of ${String(settled.bot.of ?? settled.head).slice(0, 7)} still records an earlier finding, though nothing on it is unresolved and the bot's threads are resolved: the bot has nothing left to fix, but a merge no Human asks for refuses this card, so the Human merges` : null;
}

// Marks each answer of the bot among `state.passes` that the step on `head` would use, whether or not its plan names the
// bot, as counting for that head too (`bot.counts_for`): a later step's plan leaves the bot out when it is not asked for,
// and the answer it gave stays the last one, which an attest on that head may then add to (record.mjs writePass). `resultFor(pass)` is the step's own rule for reusing a result (step.mjs).
export function noteAnswers(state, head, resultFor) {
  for (const [id, result] of Object.entries(state.passes)) {
    if (result?.bot && resultFor({ id })) result.bot = { ...result.bot, counts_for: head };
  }
}

// The pass results of `state` that count for `head`, read from the record alone: those of that commit, by their own
// head or by noteAnswers, whatever plan ran last, and, when `outcome` is of that head, those of the head its review
// carried from and of the head last planned (a second clean base merge names only the first merge).
export function countedFor(state, head, outcome = state.outcome) {
  const heads = sameCommit(outcome?.head, head) ? [head, outcome.carried_from, state.planNote?.head] : [head];
  return Object.values(isObject(state.passes) ? state.passes : {}).filter((result) => heads.some((each) => sameCommit(result?.head, each) || sameCommit(result?.bot?.counts_for, each)));
}
