// Bash rule: no agent runs `aidrian sessions prune --yes`. It stops background sessions, which only a person decides, so
// the person runs it, in a terminal or with the `!` prefix, which no hook sees (docs/handoff.md#pruning-finished-sessions).
// It holds for every agent call, a subagent's, an unattended session's, and the main session's, in any folder. The list,
// `aidrian sessions prune` with no --yes, runs. It reads the words after `sessions` with the command's own parser
// (command-args.mjs sessionsArgs), so --yes counts before or after `prune`, among other options, and before `--`; a word
// built by an expansion, which may be either, counts as both. It finds the command as the shell-init-install rule does:
// run as `aidrian` or the plugin's cli.mjs wherever it runs (shell-lex walkCommands), in a shell fed text it cannot read
// when that text names `sessions`, `prune`, and `--yes` in any order, and carried by a program that runs its arguments
// (shell-lex CARRIERS). Out of sight, as for every rule: a command word behind a variable, a script file or an
// interpreter that runs the command, and an alias.

import { sessionsArgs } from '../command-args.mjs';
import { aidrianArgs, CARRIERS, walkCommands } from '../shell-lex.mjs';

export const REASON =
  'Blocked: `aidrian sessions prune --yes` stops background sessions, which only a person decides. ' +
  'Run `aidrian sessions prune` to list them, then hand the person the command with the `!` prefix, `! aidrian sessions prune --yes`, which runs it in this session as their own; never run it for them.';

// One command of a text no lexer reads that names `sessions`, `prune`, and `--yes`, in any order.
const ALL_THREE = String.raw`(?=[^\n;|&]*\bsessions\b)(?=[^\n;|&]*\bprune\b)(?=[^\n;|&]*--yes\b)`;
const UNREAD = new RegExp(String.raw`(?:^|[\n;|&])${ALL_THREE}`, 'u');
// A string a carrier runs that holds the command: aidrian, then the three words in any order.
const COMMAND_TEXT = new RegExp(String.raw`(?:^|[\s;&|(${'`'}'"])(?:\S*\/)?(?:aidrian|cli\.mjs)\s${ALL_THREE}`, 'u');
const AIDRIAN_WORD = /(?:^|\/)(?:aidrian|cli\.mjs)$/u;

// The deny reason for `command`, or null.
export function check(command) {
  for (const { invocation, unread } of walkCommands(command, null)) {
    if (unread !== undefined && UNREAD.test(unread)) return REASON;
    const words = aidrianArgs(invocation);
    if (words && words[0]?.text === 'sessions' && stops(words.slice(1))) return REASON;
    if (CARRIERS.has(invocation.program) && carries(invocation.args.map((token) => token.text))) return REASON;
  }
  return null;
}

// Whether `aidrian sessions` with the lexed words `words` after it may stop sessions: the command's parser reads them as
// `prune` with --yes, or a word is built by an expansion, so it cannot be read.
function stops(words) {
  if (words.some((word) => word.dynamic)) return true;
  const read = sessionsArgs(words.map((word) => word.text));
  return read?.action === 'prune' && read.yes;
}

// Whether the words a carrier runs hold the command: as words of their own, `aidrian sessions` and words its parser
// reads as `prune` with --yes, or as one string, such as `watch 'aidrian sessions --yes prune'`.
function carries(words) {
  const start = words.findIndex((word) => AIDRIAN_WORD.test(word));
  if (start !== -1 && words[start + 1] === 'sessions') {
    const read = sessionsArgs(words.slice(start + 2));
    if (read?.action === 'prune' && read.yes) return true;
  }
  return words.some((word) => COMMAND_TEXT.test(word));
}
