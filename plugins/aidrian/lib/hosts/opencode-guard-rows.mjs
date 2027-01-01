// The route rows of the OpenCode bridge, as data alone: no import, so the OpenCode adapter (lib/hosts/opencode.mjs),
// which may import only leaf modules, reads the same rows the bridge runs by. opencode/routes.mjs re-exports them
// beside the event map and the selection they feed. They sit in lib/ so the adapter, which nearly every command loads,
// reaches nothing outside lib/.

// Each entry needs { event, script, fixture } and the prerequisites in docs/providers/opencode.md#limits.
// The build checks the fixture pair. Recording evidence alone never turns a guard on.
//
// Both rows run on `experimental.idle`, so the two together register one callback and no tool call passes through
// either: what the option below costs, a refusal of every Code Mode call before any route runs, is a property of
// `execute.before` and of nothing here. Child idle is the only route that runs `hook-subagent-stop.mjs`, the one caller
// of `deliverHandoffs` (lib/delivery-check.mjs), so with it opt-in a dispatch's `Handoff file:` existed on this host
// only where the agent itself wrote it, and a role with no file tool delivered nothing at all. It is in the default
// registry for that reason, and the six tool rows are not.
export const GUARDS = Object.freeze([
  Object.freeze({ event: 'Stop', script: 'hook-stop.mjs', fixture: 'stop' }),
  Object.freeze({ event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' }),
]);

// Extra checks on identified session tools. Independent shells and later
// plugin changes remain outside the bridge, so this grants no merge capability.
export const SESSION_GUARDS = Object.freeze([
  ...GUARDS,
  Object.freeze({ event: 'PreToolUse', script: 'hook-agent-gates.mjs', fixture: 'agent-gates' }),
  Object.freeze({ event: 'PreToolUse', script: 'hook-bash.mjs', fixture: 'bash' }),
  Object.freeze({ event: 'PreToolUse', script: 'hook-write.mjs', fixture: 'write' }),
  Object.freeze({ event: 'PreToolUse', script: 'hook-mcp-github.mjs', fixture: 'github', additionalFixtures: Object.freeze(['plugin-github']) }),
  Object.freeze({ event: 'PreToolUse', script: 'hook-tracker-pre.mjs', fixture: 'tracker' }),
  Object.freeze({ event: 'PreToolUse', script: 'hook-ask.mjs', fixture: 'ask' }),
]);

// The blocking scripts of hooks.json the bridge runs another way, where they never refuse, so no row routes them and
// no warning names them as a guard that does not run: the prompt hook through the prompt helper
// (opencode/session-hooks.mjs), and the compaction checklist, which the bridge adds on `compaction` itself.
export const STAND_INS = Object.freeze(['hook-prompt.mjs', 'hook-compact.mjs']);
