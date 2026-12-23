// The review bot's status card on a pull request, read the same way by `aidrian pr await-review` (pr-await-review.mjs) and
// by merge trust (merge-trust.mjs). Kept apart, with no import, so a hook rule that reads it loads nothing that runs gh.

// The bot's review-summary status card. It is created once per pull request and edited in place as runs progress, and
// its "Completed" edit lands after the real signal, so it is never the signal at any status. Created at or after a
// trigger, it does say the bot started, so `acknowledgement` reads it then. Matched on the stable machine marker.
export const REVIEW_SUMMARY_CARD_MARKER = '<!-- codex-pull-request-review-summary -->';
export const isReviewSummaryCard = (body) => typeof body === 'string' && body.includes(REVIEW_SUMMARY_CARD_MARKER);

// A bot's login as both GitHub APIs give it, compared: REST adds `[bot]`, GraphQL does not.
const botName = (login) => (typeof login === 'string' ? login.toLowerCase().replace(/\[bot\]$/u, '') : null);
export const sameBot = (login, reviewer) => botName(login) !== null && botName(login) === botName(reviewer);

// Whether all a card's code review still holds is its record of an earlier finding: `has_any_findings` true beside
// `has_unresolved_findings` false. The card of a pull request the bot commented on can stay so on every later head. What
// clears either flag is not known (docs/review.md). Any other value, a missing one included, is not this.
export const recordsEarlierOnly = (review) => review?.has_any_findings === true && review.has_unresolved_findings === false;

// The status card's machine state, `<!-- codex-review-state:v1 {...} -->`: its `code_review` names the commit the review
// ran on, its status, and whether it left unresolved findings. Null when the card carries none or it does not parse.
const REVIEW_STATE_PATTERN = /<!--\s*codex-review-state:v1\s+(.*?)\s*-->/su;
export const cardState = (body) => {
  const json = typeof body === 'string' ? body.match(REVIEW_STATE_PATTERN)?.[1] : null;
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
};
