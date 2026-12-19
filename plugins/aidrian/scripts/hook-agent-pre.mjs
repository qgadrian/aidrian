// PreToolUse hook for the Agent tool: the project's model and effort for this plugin's agents (Claude Code), and a
// subagent's background dispatch moved to the foreground (lib/foreground-dispatch.mjs).
// Prints the rewritten call as `updatedInput` and decides nothing else, so permissions work as before. Then, for a
// stand-in judge's brief that a project run's issue session dispatches, it writes the brief's dispatch log row
// (lib/review/judge-row.mjs).
// Inside a project only; any error lets the call run as the agent wrote it.


import { agentCall } from '../lib/agent-models.mjs';
import { loadConfig } from '../lib/config.mjs';
import { foregroundDispatch } from '../lib/foreground-dispatch.mjs';
import { isMain, print, runHook } from '../lib/hook-io.mjs';
import { detectHost } from '../lib/hosts/index.mjs';
import { findProject } from '../lib/project.mjs';

// The hook's body, for the payload `input` (lib/hook-io.mjs callHook).
export async function handle(input) {
  if (input.tool_name !== 'Agent' && input.tool_name !== 'Task') return;
  const project = findProject(typeof input.cwd === 'string' ? input.cwd : process.cwd());
  if (!project) return;
  const { config } = loadConfig(project);
  const modelled = agentCall(input.tool_input, config.models, process.env);
  // A host whose agent tool has no such field now (capabilities.foregroundFlag) gets none added.
  const taken = detectHost({ input }).capabilities.foregroundFlag?.({ env: process.env }) ?? true;
  const moved = taken ? foregroundDispatch(input, modelled ?? input.tool_input) : null;
  const updatedInput = moved ?? modelled;
  if (updatedInput) print(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput } }));
  // The review's modules load only for a prompt that opens with a brief's mark.
  if (!String(input.tool_input?.prompt ?? '').startsWith('<!-- aidrian-brief: ')) return;
  const { writeJudgeRow } = await import('../lib/review/judge-row.mjs');
  writeJudgeRow(input, project, config);
}

if (isMain(import.meta.url)) await runHook(handle);
