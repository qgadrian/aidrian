// Advisory prompt helper: the lines the UserPromptSubmit hook gives a root session's next prompt, from the payload alone.
// A host with the root session's reply can request them without submitting a prompt: the handoff lines, such as the one
// that names the background session this session handed its work to, then the names reminder (scripts/hook-prompt.mjs).
import { isMain, runHook } from '../lib/hook-io.mjs';
import { promptBody } from './hook-prompt.mjs';

export async function handle(input) {
  if (input.agent_id || typeof input.cwd !== 'string' || !input.cwd) return;
  await promptBody(input);
}

if (isMain(import.meta.url)) await runHook(handle);
