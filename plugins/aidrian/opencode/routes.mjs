// The standard hook events the OpenCode bridge (bridge.mjs) runs, each to the OpenCode hook it runs on. The hooks
// themselves are routes.generated.json, every hooks.json hook as `npm run build` writes it; the bridge runs those whose
// event EVENTS names, a tool event's only where its matcher fires on the call's standard tool name.
//
// HOOKS is each standard event the bridge has an OpenCode hook or event for. SessionStart and SubagentStart have none of their
// own: they run once a session, in the first awaited callback that names it, and their lines reach the model on
// `context`, so they map there. Stop and SubagentStop share idle, selected by session ancestry. SessionEnd has
// no hook either: it maps to OpenCode's `session.deleted` event (DELETED_EVENT), which the bridge reads from the event
// stream and runs for a root session alone.
//
// EVENTS selects callbacks. admits selects individual scripts before any callback sees the generated list.

import { canBlock } from '../lib/hook-result.mjs';

// The OpenCode event, not a hook, that SessionEnd runs on.
export const DELETED_EVENT = 'session.deleted';

export const HOOKS = Object.freeze({
  SessionStart: 'context',
  SubagentStart: 'context',
  UserPromptSubmit: 'prompt',
  PreToolUse: 'execute.before',
  PostToolUse: 'execute.after',
  PreCompact: 'compaction',
  Stop: 'experimental.idle',
  SubagentStop: 'experimental.idle',
  SessionEnd: DELETED_EVENT,
});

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

export function eventsFor(guards) {
  return Object.freeze(Object.fromEntries(Object.entries(HOOKS).filter(([event]) =>
    !canBlock(event) || guards.some((row) => row.event === event))));
}

export function admits(route, guards = GUARDS) {
  return Object.hasOwn(HOOKS, route.event) && (!canBlock(route.event) || guards.some((row) =>
    row.event === route.event && row.script === route.script && /^[a-z0-9-]+$/u.test(row.fixture ?? '')));
}

export const EVENTS = eventsFor(GUARDS);
