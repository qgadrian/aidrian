// How `aidrian handoff` (lib/handoff-brief.mjs) reads its arguments, held in one place so a guard reads a command line as
// the command itself does: the agent gates hook (lib/handoff-guard.mjs) and the Stop hook's check of the last hop's
// request (lib/terminal-replace.mjs ranLastHop) read its action. It imports nothing but Node, so a hook that loads it
// loads nothing more.

// The options `aidrian handoff` takes, as parseArgs reads them: each takes a value.
export const HANDOFF_OPTIONS = Object.freeze({ from: { type: 'string' }, prior: { type: 'string' }, route: { type: 'string' } });
// The words that take the next word as their value.
const HANDOFF_VALUES = new Set(Object.keys(HANDOFF_OPTIONS).map((name) => `--${name}`));

// The action the words after `aidrian handoff`, lexed tokens { text, dynamic }, give as its parseArgs reads them: the
// first word that is no option and no option's value, or the word after `--`; '' when none is; null when a word before
// it is built by an expansion, so it cannot be read.
export function handoffAction(words) {
  for (let at = 0; at < words.length; at += 1) {
    const token = words[at];
    if (token.dynamic) return null;
    if (token.text === '--') return words[at + 1]?.dynamic ? null : words[at + 1]?.text ?? '';
    if (HANDOFF_VALUES.has(token.text)) at += 1;
    else if (!token.text.startsWith('-')) return token.text;
  }
  return '';
}
