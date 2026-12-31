// The handoff segment's words, shared by the status line (session-snapshot.mjs snapshotLine) and the OpenCode cockpit's
// handoff row (aidrian-opencode-mod/rows.mjs), so both say the same thing for the same numbers. No imports: the cockpit
// hashes every file it imports before it loads (docs/providers/opencode.md#optional-terminal-cockpit).

// What each handoff level shows: the ratio, then, with a break-even, the fewest whole calls the work left must take
// for a handoff to be worth it: the first above the break-even. Offer, due, and reminded share their words; the mod's
// color tells offer from the other two.
export const LEVEL_WORDS = Object.freeze({
  quiet: (ratio) => ratio,
  offer: (ratio, worth) => (worth ? `${ratio} · handoff ${worth}` : ratio),
  due: (ratio, worth) => LEVEL_WORDS.offer(ratio, worth),
  reminded: (ratio, worth) => LEVEL_WORDS.offer(ratio, worth),
  ceiling: () => 'handoff now',
});

// Whether `level` names a row of LEVEL_WORDS: a string first, since Object.hasOwn turns `["due"]` into the key "due".
export const isLevel = (level) => typeof level === 'string' && Object.hasOwn(LEVEL_WORDS, level);

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

// Whether a null `ratio` is the unbounded one session-length.mjs shownStatus records for a fresh session that costs
// nothing, saved at due: an infinite ratio always fires the cost trigger, and a ceiling that fires on the same stop is
// raised past the context before the level is saved. Ceiling is accepted too, as the other level a firing gives,
// though the Stop hook saves none there. At any other level a null ratio is no ratio, as JSON spells NaN.
export const unboundedRatio = (ratio, level) => ratio === null && (level === 'due' || level === 'ceiling');

// The snapshot's `handoff` as one segment, `2.3x · handoff worth it if 38+ calls left · armed 1/3`, or '' with no ratio
// above 0. An unbounded ratio (unboundedRatio) shows as `∞x` at due; at ceiling the words are `handoff now` whatever the
// ratio. Any other null ratio shows nothing. A level the table does not name, or a ratio that is no number, also gives
// '': the level may come from a
// file the Stop hook wrote (docs/handoff.md#the-snapshot), and a segment that cannot be read is none. An armed chain
// shows as `armed <chain>/<maxChain>` while it is within a counted limit, else as `armed <chain>`, as for a maxChain of
// "unlimited", the words the Claude mod's status line uses (aidrian-claude-mod/lib/format.mjs armedWords).
export function handoffSegment(handoff) {
  if (handoff === null || typeof handoff !== 'object') return '';
  const { ratio } = handoff;
  if (!(unboundedRatio(ratio, handoff.level) || (typeof ratio === 'number' && ratio > 0)) || !isLevel(handoff.level)) return '';
  const worth = typeof handoff.breakEven === 'number' ? `worth it if ${Math.floor(handoff.breakEven) + 1}+ calls left` : '';
  const { chain, maxChain } = handoff;
  const within = isCount(maxChain) && chain <= maxChain;
  const armed = handoff.continueArmed === true && isCount(chain) ? ` · armed ${within ? `${chain}/${maxChain}` : chain}` : '';
  return `${LEVEL_WORDS[handoff.level](ratio === null ? '∞x' : `${ratio.toFixed(1)}x`, worth)}${armed}`;
}
