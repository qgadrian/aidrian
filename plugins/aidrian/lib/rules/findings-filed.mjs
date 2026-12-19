// Bash rule: a subagent never records full autonomy's stand-ins. `aidrian pr file-findings`
// (lib/review/round-cap-filed.mjs) records that a review stopped at its round limit merges with its open findings filed
// as one follow-up issue, in place of the Human's answer, and `aidrian pr file-residuals` (lib/review/residual-filed.mjs)
// that the residuals the review step accepted, or with `--security` its security findings, merge, filed and judged, so the session that owns the pull request runs
// each, never a subagent it dispatched; a subagent that runs `file-residuals --brief` is refused too, since the session
// that dispatches the judge prints its brief. The main session, which has no `agent_id`, runs it. It denies the command run as `aidrian`, or
// as a node script that is the plugin's cli.mjs or bin/aidrian, wherever it runs (shell-lex walkCommands): in a
// substitution, `sh -c`, `eval`, or a heredoc fed to a shell, and a call whose `pr` subcommand the shell builds at run
// time. A shell fed text the rule cannot read as commands, such as a pipe into `bash`, is refused when that text names
// the command, and so is a program that runs its words as one, such as `xargs`, `find -exec`, or `npx`, as the delegate
// rule reads it (review-delegate.mjs): where its words run the command (carriedFiling), not where one only names it, as a
// search for a file of that name does. A host that sends no `agent_id` for a subagent passes it, as
// lib/rules/decisions-set.mjs does.

import { aidrianArgs, carriedText, walkCommands } from '../shell-lex.mjs';
import { AIDRIAN_WORD, fillsSubcommand } from './review-delegate.mjs';
import { findProject } from '../project.mjs';

export const REASON =
  'Blocked: `aidrian pr file-findings` records the stand-in for the Human\'s answer at the round cap, and a subagent never records it. ' +
  'Return the follow-up issue in the handoff; the session that owns the pull request runs the command.';

export const RESIDUAL_REASON =
  'Blocked: `aidrian pr file-residuals` records the stand-in for the Human\'s answer on a review\'s residuals, and a subagent never records it or dispatches its judge. ' +
  'Return the residuals in the handoff; the session that owns the pull request runs the command.';

const FILING = /^file-(?:findings|residuals)$/u;
const NAMED = /\bfile-(findings|residuals)\b/u;
const reasonOf = (text) => ({ findings: REASON, residuals: RESIDUAL_REASON })[NAMED.exec(text)?.[1]] ?? null;

// The deny reason for a program that runs its words as a command (shell-lex carriedText), as `xargs` or `npx`, or null.
// A filing command is one of its words after `pr`, with aidrian before that; or after a word the shell builds at run
// time, which may be either, the program word included. A word that is itself a command or code, as in `xargs sh -c '…'`
// or `node -e '…'`, is refused when it names both aidrian and a filing command, however it joins them, and else read as
// a command line of its own. A word that only names the command, such as a file to search for, runs nothing.
function carriedFiling(invocation) {
  if (carriedText(invocation) === null) return null;
  const { program, dynamic = false, args } = invocation;
  const tokens = [{ text: program ?? '', dynamic }, ...args];
  for (const [i, { text }] of tokens.entries()) {
    if (i === 0) continue;
    const before = tokens[i - 1];
    const runs = before.dynamic || (before.text === 'pr' && (tokens[i - 2]?.dynamic || AIDRIAN_WORD.test(tokens[i - 2]?.text ?? '')));
    if (FILING.test(text) && runs) return reasonOf(text);
    if (!/[\s'"`(]/u.test(text)) continue;
    const reason = (/\b(?:aidrian|cli\.mjs)\b/u.test(text) ? reasonOf(text) : null) ?? filing(text);
    if (reason) return reason;
  }
  return fillsSubcommand(program, args.map((token) => token.text)) ? REASON : null;
}

// The deny reason for the filing command `command` runs, or null.
function filing(command) {
  for (const { invocation, unread } of walkCommands(command, null)) {
    if (unread !== undefined && NAMED.test(unread)) return reasonOf(unread);
    const carried = invocation ? carriedFiling(invocation) : null;
    if (carried) return carried;
    const words = aidrianArgs(invocation);
    if (words?.[0]?.text !== 'pr') continue;
    if (words[1]?.dynamic) return REASON;
    if (FILING.test(words[1]?.text ?? '')) return reasonOf(words[1].text);
  }
  return null;
}

// The deny reason for `command`, or null. On only inside a project, and only for a call with an `agent_id`.
export function check(command, { cwd = process.cwd(), input = {} } = {}) {
  if (typeof input?.agent_id !== 'string' || input.agent_id === '' || !findProject(cwd)) return null;
  return filing(command);
}
