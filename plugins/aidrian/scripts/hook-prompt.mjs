// UserPromptSubmit hook (Claude Code): the names reminder. When the main session's last reply said "I", "me", "my",
// "you", or "your" outside code and quotes, the next turn starts with one line that names the words and both names.
// The human has already read that reply, so a block could not undo it and would only show the reply twice; a nudge on
// the next turn stops the drift without a retry loop. lib/names.mjs finds the words.
// First, on a host with a continuation route, the handoff lines (lib/handoff-continue.mjs promptLines): a prompt in a
// session that armed a `clear` handoff continuation cancels it with one line, unless the prompt is the host's own clear
// or compact command, and a prompt in a session that handed its work to a background session gets one line naming it.

import { loadConfig } from '../lib/config.mjs';
import { isMain, print, runHook } from '../lib/hook-io.mjs';
import { continueRoutes, detectHost } from '../lib/hosts/index.mjs';
import { lastReply } from '../lib/names.mjs';
import { namesReminder } from '../lib/names-reminder.mjs';
import { findProject } from '../lib/project.mjs';
import { readText } from '../lib/transcript.mjs';

// The hook's body, for the payload `input` (lib/hook-io.mjs callHook). scripts/names-reminder.mjs, OpenCode's advisory
// prompt helper, runs it as it is, without the attempt warning, on every root prompt: there the handoff lines come
// whatever the turn before ended in, and the names reminder only when a completed reply came with the payload.
import { withAttemptWarning } from '../lib/hook-attempt-warning.mjs';
export async function promptBody(input) {
  if (input.agent_id) return;
  const project = findProject(typeof input.cwd === 'string' ? input.cwd : process.cwd());
  if (!project) return;
  const host = detectHost({ input });
  const out = [];
  out.push(...await handoffLines(input, project, host));
  const text = typeof input.transcript_path !== 'string' || host.capabilities.transcripts === false ? null : readText(input.transcript_path);
  const reply = text ? lastReply(text) : host.capabilities.promptReply === true ? input.last_assistant_message : null;
  const reminder = namesReminder(reply, project, host);
  if (reminder) out.push(reminder);
  if (out.length) print(out.join('\n'));
}

export const handle = withAttemptWarning('UserPromptSubmit', promptBody);
if (isMain(import.meta.url)) await runHook(handle);

// The handoff lines, or none. Never throws: a store it cannot read leaves the prompt as it is.
async function handoffLines(input, project, host) {
  try {
    if (!continueRoutes(host).length) return [];
    const { promptLines, projectStore } = await import('../lib/handoff-continue.mjs');
    return promptLines(projectStore(project, loadConfig(project).config), host, { session: input.session_id, prompt: input.prompt });
  } catch {
    return [];
  }
}
