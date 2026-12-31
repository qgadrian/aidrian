// Bash rule: a subagent never settles a decision. `aidrian decisions set` and `aidrian decisions undo` carry out the
// Human's answer on a decision an agent made alone, so a subagent that ran one would answer for the Human. The main
// session, which has no `agent_id`, runs them on the Human's word. It denies each command run as `aidrian`, or as a node
// script that is the plugin's cli.mjs or bin/aidrian, wherever it runs (shell-lex walkCommands): in a substitution,
// `sh -c`, `eval`, or a heredoc fed to a shell. A shell fed text the rule cannot read as commands, such as a pipe into
// `bash`, is refused when that text names the command, and so is a command the word pass does not read whose text names
// it: an interpreter's code or input, such as an inline node or bun script that imports the CLI or decisions-cli.mjs,
// xargs, or npx (product-feedback-answer.mjs textDenial). A refusal for an interpreter's text opens with the file-tool
// route, for text that only quotes the command (textRefusal). Anything else it cannot read runs. A host that sends no `agent_id` for a
// subagent passes it.

import { aidrianArgs, walkCommands } from '../shell-lex.mjs';
import { findProject } from '../project.mjs';
import { namesCall, textRefusal, textRoute } from './product-feedback-answer.mjs';

export const REASON =
  'Blocked: `aidrian decisions set` and `aidrian decisions undo` carry out the Human\'s answer on a decision, and a subagent never gives that answer. ' +
  'Return the decision in the handoff; the main session asks the Human and runs the command.';

// The deny reason for `command`, or null. On only inside a project, and only for a call with an `agent_id`.
export function check(command, { cwd = process.cwd(), input = {} } = {}) {
  if (typeof input.agent_id !== 'string' || input.agent_id === '' || !findProject(cwd)) return null;
  const entries = walkCommands(command, null);
  const judged = new Set();
  for (const entry of entries) {
    const { invocation, unread } = entry;
    if (unread !== undefined && /\bdecisions\s+(?:set|undo)\b/u.test(unread)) return REASON;
    const words = aidrianArgs(invocation);
    if (!words) continue;
    judged.add(entry);
    if (words[0]?.text === 'decisions' && ['set', 'undo'].includes(words[1]?.text)) return REASON;
  }
  return textRefusal(entries, judged, REASON, (text) => namesCall(text, ['decisions', '(?:set|undo)'], 'decisions-cli.mjs'), ROUTE);
}

// The file-tool route a call named only in an interpreter's text opens with (product-feedback-answer.mjs textRoute).
const ROUTE = { text: textRoute('`aidrian decisions set` or `undo`', 'it settles no decision'), meant: 'settle or undo a decision' };
