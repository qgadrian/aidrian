// A host with the root session's reply can request the reminder without submitting a prompt.
import { isMain, print, runHook } from '../lib/hook-io.mjs';
import { detectHost } from '../lib/hosts/index.mjs';
import { namesReminder } from '../lib/names-reminder.mjs';
import { findProject } from '../lib/project.mjs';

export function handle(input) {
  if (input.agent_id || typeof input.cwd !== 'string' || !input.cwd) return;
  const project = findProject(input.cwd);
  if (!project) return;
  const reminder = namesReminder(input.last_assistant_message, project, detectHost({ input }));
  if (reminder) print(reminder);
}

if (isMain(import.meta.url)) await runHook(handle);
