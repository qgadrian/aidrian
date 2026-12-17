// How two commands read their arguments, held in one place so a guard reads a command line as the command itself does:
// `aidrian sessions` (lib/sessions-cli.mjs), whose stop the Bash rule `sessions-prune` keeps from every agent call, and
// `aidrian handoff` (lib/handoff-brief.mjs), whose action the agent gates hook (lib/handoff-guard.mjs) and the Stop hook's
// check of the last hop's request (lib/terminal-replace.mjs ranLastHop) read. It imports nothing but Node, so a hook
// that loads it loads nothing more.

import { parseArgs } from 'node:util';

// The options `aidrian sessions` takes, as parseArgs reads them: no short form, and no value.
export const SESSIONS_OPTIONS = Object.freeze({ json: { type: 'boolean' }, yes: { type: 'boolean' } });

// `aidrian sessions <words>` as the command reads it: { action, json, yes, extra } with `action` its first positional,
// or null, and `extra` the positionals after it. Options may come before or after the action, and a word after `--` is
// a positional. It throws parseArgs's own error, whose code starts ERR_PARSE_ARGS, on an option it does not know or a
// value given to a flag (`--yes=true`), which ends the command with its usage (lib/cli.mjs runCli).
export function readSessions(words) {
  const { values, positionals } = parseArgs({ args: [...words], allowPositionals: true, strict: true, options: SESSIONS_OPTIONS });
  const [action = null, ...extra] = positionals;
  return { action, json: values.json === true, yes: values.yes === true, extra };
}

// readSessions's answer, or null where it throws, as the Bash rule `sessions-prune` reads a command line.
export function sessionsArgs(words) {
  try {
    return readSessions(words);
  } catch {
    return null;
  }
}

// The options `aidrian handoff` takes, as parseArgs reads them: each takes a value.
export const HANDOFF_OPTIONS = Object.freeze({ prior: { type: 'string' }, route: { type: 'string' } });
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
