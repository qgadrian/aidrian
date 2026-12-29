// PreToolUse hook for the Agent tool: the host's defaults for this plugin's agents, and a
// subagent's background dispatch moved to the foreground (lib/foreground-dispatch.mjs).
// Prints the rewritten call as `updatedInput` and decides nothing else, so permissions work as before. Then, for a
// stand-in judge's brief that a project run's issue session dispatches, it writes the brief's dispatch log row
// (lib/review/judge-row.mjs). It refuses that one dispatch, exit 2, only when the forge did not answer the read the row
// needs: nothing is spent yet, and a judge with no row would spend the head's one. No refusal is recorded, since the
// cause is the forge or the machine's load.
// Inside a project only; any error lets the call run as the agent wrote it.


import { agentCall } from '../lib/agent-models.mjs';
import { loadConfig } from '../lib/config.mjs';
import { foregroundDispatch } from '../lib/foreground-dispatch.mjs';
import { deny, isMain, print, runHook } from '../lib/hook-io.mjs';
import { detectHost } from '../lib/hosts/index.mjs';
import { findProject } from '../lib/project.mjs';

// The hook's body, for the payload `input`; `start` is when the call began, 0 for the hook's own process (lib/hook-io.mjs
// callHook).
import { withAttemptWarning } from '../lib/hook-attempt-warning.mjs';
async function body(input, { start = 0 } = {}) {
  if (input.tool_name !== 'Agent' && input.tool_name !== 'Task') return;
  const project = findProject(typeof input.cwd === 'string' ? input.cwd : process.cwd());
  if (!project) return;
  const { config } = loadConfig(project);
  const host = detectHost({ input });
  const modelled = agentCall(input.tool_input, config.models, process.env, host);
  // A host whose agent tool has no such field now (capabilities.foregroundFlag) gets none added.
  const taken = host.capabilities.foregroundFlag?.({ env: process.env }) ?? true;
  const moved = taken ? foregroundDispatch(input, modelled ?? input.tool_input) : null;
  const updatedInput = moved ?? modelled;
  if (updatedInput) print(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput } }));
  // The review's modules load only for a prompt that opens with a brief's mark.
  if (!String(input.tool_input?.prompt ?? '').startsWith('<!-- aidrian-brief: ')) return;
  const { FORGE_DEADLINE_MS, writeJudgeRow } = await import('../lib/review/judge-row.mjs');
  if (writeJudgeRow(input, project, config, { deadline: start + FORGE_DEADLINE_MS }) !== 'unread') return;
  deny(`Blocked: the forge did not answer whether this pull request is the issue's own, which the judge's one dispatch needs. Nothing is spent: run the same dispatch again, with the prompt unchanged. After a third refusal, leave the findings for ${config.names.human}.`);
}

export const handle = withAttemptWarning('PreToolUse', body);
if (isMain(import.meta.url)) await runHook(handle);
