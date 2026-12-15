// Applies a project's `models` config (docs/config.md#models) to this plugin's agents, one way per host.
//   Claude Code: a PreToolUse hook rewrites the Agent tool call, whose `model` and `effort` win over the agent file's,
//   and a start line names the values, so a session that passes them has its call run as written (agentCallLine).
//   The hook reads the config at each call and the line at its print alone, so a session passes what its line named until
//   the line prints again, at a compaction or a resume, and a subagent until it ends.
//   Codex: install-agents.mjs writes `model` and `model_reasoning_effort` into the role it installs into a project.
// No dependencies: this file runs from the installed plugin.

import { agentOverrides } from './hosts/claude-code-agents.mjs';

const PLUGIN = 'aidrian:';

// The Agent tool input with the project's model and effort for this plugin's agent, or null when nothing changes.
// A model or effort the call already carries was chosen for that one dispatch, so it stays, and a value the agent's own
// file already sets, or a field the host's tool does not take under `env`, is not added.
export function agentCall(toolInput, models, env = {}) {
  const type = toolInput?.subagent_type;
  if (typeof type !== 'string' || !type.startsWith(PLUGIN)) return null;
  const added = Object.entries(agentOverrides(models, type.slice(PLUGIN.length), env)).filter(([field]) => toolInput[field] === undefined);
  return added.length ? { ...toolInput, ...Object.fromEntries(added) } : null;
}

// The start line that names what the Agent hook would add to this session's or subagent's calls, as the whole list, so it
// replaces one an earlier start printed; null on a host that declares no `capabilities.agentCallValues`. With nothing to
// add it is null too, or, where the start keeps an earlier line in the context (`again`), a line that drops its values.
// The values come from the checked config, so each is a name the host lists. `ask` is the capability's: { input, env,
// checkouts, models, subagent, again }.
export function agentCallLine(host, ask) {
  const given = host.capabilities.agentCallValues?.(ask);
  if (!given) return null;
  const named = (values) => Object.entries(values).map(([field, value]) => `${field} ${value}`).join(', ');
  const parts = [
    ...(given.foreground ? ['`run_in_background: false` on every call'] : []),
    ...(given.agents.length ? [`for these \`${PLUGIN}\` agents, unless the call needs another value: ${given.agents.map(([name, values]) => `${name} (${named(values)})`).join('; ')}`] : []),
  ];
  if (!parts.length) return 'Agent calls: no values to set; drop any an earlier start line named.';
  return `Agent calls: set these, the whole list, on the call, since the host may refuse one a hook fills in: ${parts.join('; ')}.`;
}

// A generated Codex role with the project's model and effort for its agent. scripts/build.mjs writes the lines this edits:
// the second comment line, which says where the model comes from, and the keys above `developer_instructions`.
// A key the role already has is replaced; a missing one goes in, `model` before `model_reasoning_effort`.
export function codexRole(text, { model, effort } = {}) {
  // Edit only the keys above the instructions, so a line in the instructions that looks like a key stays as it is.
  const at = text.search(/^developer_instructions = /m);
  if (at < 0 || (model === undefined && effort === undefined)) return text;
  let head = text.slice(0, at);
  if (effort !== undefined) head = setKey(head, 'model_reasoning_effort', effort);
  if (model !== undefined) {
    head = setKey(head, 'model', model, 'model_reasoning_effort')
      .replace(/^# .*\bmodel\.$/m, "# The project's aidrian config sets this role's model.");
  }
  return head + text.slice(at);
}

// `key = value` in a role's head: in place of the key's line, else before `before`'s line, else at the end.
function setKey(head, key, value, before) {
  const line = `${key} = ${JSON.stringify(value)}\n`;
  const own = new RegExp(`^${key} = .*\n`, 'm');
  if (own.test(head)) return head.replace(own, line);
  const next = before === undefined ? -1 : head.search(new RegExp(`^${before} = `, 'm'));
  return next < 0 ? head + line : head.slice(0, next) + line + head.slice(next);
}
