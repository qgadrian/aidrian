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

// The snapshot's `handoff` as one segment, `2.3x · handoff worth it if 38+ calls left · armed 1/3`, or '' with no ratio
// above 0. A level the table does not name, or a ratio that is no number, also gives '': the level may come from a
// file the Stop hook wrote (docs/handoff.md#the-snapshot), and a segment that cannot be read is none.
export function handoffSegment(handoff) {
  if (!(typeof handoff?.ratio === 'number' && handoff.ratio > 0) || !Object.hasOwn(LEVEL_WORDS, handoff.level)) return '';
  const worth = typeof handoff.breakEven === 'number' ? `worth it if ${Math.floor(handoff.breakEven) + 1}+ calls left` : '';
  const armed = handoff.continueArmed ? ` · armed ${handoff.chain}/${handoff.maxChain}` : '';
  return `${LEVEL_WORDS[handoff.level](`${handoff.ratio.toFixed(1)}x`, worth)}${armed}`;
}
