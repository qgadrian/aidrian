// The characters no display text keeps: every character of the Unicode categories Cc, Cf, Zl, Zp, and Cs, which are C0,
// C1, DEL, the line and paragraph separators, the bidi controls and marks, zero-width and tag characters, and lone
// surrogates. One pattern for the snapshot and `aidrian wait`, which remove them (session-snapshot.mjs displayText,
// wait-cli.mjs), and the session ledger, which writes no row holding one (session-prs.mjs, forges/github.mjs changeRef).
// No dependencies: hooks load it.

const HIDDEN_CLASS = String.raw`[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]`;

// Every hidden character, for a replace.
export const HIDDEN = new RegExp(HIDDEN_CLASS, 'gu');
const ANY_HIDDEN = new RegExp(HIDDEN_CLASS, 'u');

// Whether `text` holds a hidden character. A non-global pattern, so no call leaves state for the next.
export const hasHidden = (text) => ANY_HIDDEN.test(text);

// `text` with each hidden character written as its JSON escape, such as \u001b, for a value a message shows that a
// person should still be able to read back, such as a path from a settings file.
export const escapeHidden = (text) => String(text).replace(HIDDEN, (each) => `\\u${each.codePointAt(0).toString(16).padStart(4, '0')}`);

// `text` when it is a string with something besides spaces and no hidden character, else null: the one test for a
// line a host or a file gives that a person reads as it is.
export const plainLine = (text) => (typeof text === 'string' && text.trim() !== '' && !hasHidden(text) ? text : null);
