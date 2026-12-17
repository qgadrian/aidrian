// Bash rule: no agent runs `aidrian sessions prune --yes`. It stops background sessions, which only a person decides, so
// the person runs it, in a terminal or with the `!` prefix, which no hook sees (docs/handoff.md#pruning-finished-sessions).
// It holds for every agent call, a subagent's, an unattended session's, and the main session's, in any folder. The list,
// `aidrian sessions prune` with no --yes, runs. It reads the command as the shell-init-install rule does: run as
// `aidrian` or the plugin's cli.mjs wherever it runs (shell-lex walkCommands), in a shell fed text it cannot read when
// that text names the command, and carried by a program that runs its arguments (shell-lex CARRIERS). Out of sight, as
// for every rule: a flag behind a variable, a script file or an interpreter that runs the command, and an alias.

import { aidrianArgs, CARRIERS, walkCommands } from '../shell-lex.mjs';

export const REASON =
  'Blocked: `aidrian sessions prune --yes` stops background sessions, which only a person decides. ' +
  'Run `aidrian sessions prune` to list them, then hand the person the command with the `!` prefix, `! aidrian sessions prune --yes`, which runs it in this session as their own; never run it for them.';

const YES = /^--yes$/u;
const UNREAD = /\bsessions\b[^\n;|&]*\bprune\b[^\n;|&]*--yes\b/u;
const COMMAND_TEXT = /(?:^|[\s;&|(`'"])(?:\S*\/)?(?:aidrian|cli\.mjs)\s[^\n;|&]*\bsessions\s+prune\b[^\n;|&]*--yes\b/u;
const AIDRIAN_WORD = /(?:^|\/)(?:aidrian|cli\.mjs)$/u;

// The deny reason for `command`, or null.
export function check(command) {
  for (const { invocation, unread } of walkCommands(command, null)) {
    if (unread !== undefined && UNREAD.test(unread)) return REASON;
    const words = aidrianArgs(invocation);
    if (words && words[0]?.text === 'sessions' && words[1]?.text === 'prune' && words.slice(2).some((word) => YES.test(word.text))) return REASON;
    if (CARRIERS.has(invocation.program) && carries(invocation.args.map((token) => token.text))) return REASON;
  }
  return null;
}

// Whether the words a carrier runs hold the command: as words of their own, `aidrian sessions prune` and --yes, or as
// one string, such as `watch 'aidrian sessions prune --yes'`.
function carries(words) {
  const start = words.findIndex((word) => AIDRIAN_WORD.test(word));
  if (start !== -1 && words[start + 1] === 'sessions' && words[start + 2] === 'prune' && words.slice(start + 3).some((word) => YES.test(word))) return true;
  return words.some((word) => COMMAND_TEXT.test(word));
}
