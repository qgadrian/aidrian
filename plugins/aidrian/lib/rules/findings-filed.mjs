// Bash rule: a subagent never records full autonomy's stand-ins. `aidrian pr file-findings`
// (lib/review/round-cap-filed.mjs) records that a review stopped at its round limit merges with its open findings filed
// as one follow-up issue, in place of the Human's answer, and `aidrian pr file-residuals` (lib/review/residual-filed.mjs)
// that the residuals the review step accepted merge, filed and judged, so the session that owns the pull request runs
// each, never a subagent it dispatched; a subagent that runs `file-residuals --brief` is refused too, since the session
// that dispatches the judge prints its brief. The main session, which has no `agent_id`, runs it. It denies the command run as `aidrian`, or
// as a node script that is the plugin's cli.mjs or bin/aidrian, wherever it runs (shell-lex walkCommands): in a
// substitution, `sh -c`, `eval`, or a heredoc fed to a shell, and a call whose `pr` subcommand the shell builds at run
// time. A shell fed text the rule cannot read as commands, such as a pipe into `bash`, is refused when that text names
// the command, and so is a program that runs its words as one, such as `xargs`, `find -exec`, or `npx`, as the delegate
// rule reads it (review-delegate.mjs). A host that sends no `agent_id` for a subagent passes it, as lib/rules/decisions-set.mjs does.

import { aidrianArgs, carriedText, walkCommands } from '../shell-lex.mjs';
import { fillsSubcommand } from './review-delegate.mjs';
import { findProject } from '../project.mjs';

export const REASON =
  'Blocked: `aidrian pr file-findings` records the stand-in for the Human\'s answer at the round cap, and a subagent never records it. ' +
  'Return the follow-up issue in the handoff; the session that owns the pull request runs the command.';

export const RESIDUAL_REASON =
  'Blocked: `aidrian pr file-residuals` records the stand-in for the Human\'s answer on a review\'s residuals, and a subagent never records it or dispatches its judge. ' +
  'Return the residuals in the handoff; the session that owns the pull request runs the command.';

// The deny reason for `command`, or null. On only inside a project, and only for a call with an `agent_id`.
export function check(command, { cwd = process.cwd(), input = {} } = {}) {
  if (typeof input?.agent_id !== 'string' || input.agent_id === '' || !findProject(cwd)) return null;
  for (const { invocation, unread } of walkCommands(command, null)) {
    if (unread !== undefined && /\bfile-findings\b/u.test(unread)) return REASON;
    if (unread !== undefined && /\bfile-residuals\b/u.test(unread)) return RESIDUAL_REASON;
    // A program that runs its words as a command (shell-lex carriedText), as `xargs` or `npx`, carrying either command,
    // or filling in the `pr` subcommand at run time (review-delegate.mjs fillsSubcommand), as the delegate rule reads it.
    const carried = invocation ? carriedText(invocation) : null;
    if (carried !== null && /\bfile-residuals\b/u.test(carried)) return RESIDUAL_REASON;
    if (carried !== null && (/\bfile-findings\b/u.test(carried) || fillsSubcommand(invocation.program, invocation.args.map((token) => token.text)))) return REASON;
    const words = aidrianArgs(invocation);
    if (!words?.length) continue;
    if (words[0].text === 'pr' && (words[1]?.dynamic || words[1]?.text === 'file-findings')) return REASON;
    if (words[0].text === 'pr' && words[1]?.text === 'file-residuals') return RESIDUAL_REASON;
  }
  return null;
}
