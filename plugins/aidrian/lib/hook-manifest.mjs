// The one reading of this plugin's hooks.json: which events, groups, matchers, handlers and commands it may hold, and
// the route each hook is. The build writes OpenCode's routes.generated.json from it (scripts/build.mjs renderRoutes),
// and `aidrian check` reads the guard inventory through it (lib/tracker-check.mjs), so a manifest the build refuses is
// one the check names as unreadable, and never the other way round. Every piece of manifest text a refusal repeats, an
// event name, a command, a matcher or a field name, is quoted (quoteName), so no key or value can write a raw control
// character or line break into either command's output.

import { quoteName } from './fs.mjs';

// The events a hooks.json of this plugin may name: the standard hook events its readers know.
export const HOOK_EVENTS = Object.freeze(new Set(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied', 'Notification', 'Stop', 'SubagentStart', 'SubagentStop', 'PreCompact']));

// The one hooks.json command form a bridge can run without a shell: node on a script in scripts/, then literal flags.
export const HOOK_COMMAND = /^node "\$CLAUDE_PLUGIN_ROOT\/scripts\/([a-z0-9-]+\.mjs)"((?: --[a-z][a-z0-9-]*)*)$/;

// The events whose matcher is tested on a tool name. Claude Code runs a group of one of these with no matcher on every
// tool, which a null route matcher would never fire on, so such a group must say "*".
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied']);

// A matcher Claude Code reads as a list of exact names: only letters, digits, _, -, and |. It reads any other as a
// regular expression that may match anywhere in the name (code.claude.com/docs/en/hooks, Matcher patterns).
const NAME_LIST = /^[A-Za-z0-9_|-]+$/u;

// Syntax JavaScript takes and Rust's regex crate, which compiles each hooks.json matcher on Codex, does not: lookahead,
// lookbehind, and backreferences. Codex skips a matcher it cannot compile, so its hook would never run there.
const RUST_UNSUPPORTED = /\(\?<?[=!]|\\[1-9]|\\k</u;

// The fields a route carries. Any other, such as a handler's `if`, `async`, or `statusMessage`, changes when or how the
// host runs the hook, and a route that dropped it would run the hook where the host does not.
const GROUP_FIELDS = new Set(['matcher', 'hooks']);
const HANDLER_FIELDS = new Set(['type', 'command', 'timeout']);

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// A hooks.json matcher as a route matches it, which route-select.mjs tests unanchored with the u flag, so the route fires
// where Claude Code fires the hook: null for a group with none, "*" for any tool, a list of names as the anchored
// ^(?:A|B)$, since none of its characters means anything else in a pattern, and any other matcher as its own source,
// once it compiles. One with a comma or whitespace throws: Claude Code reads "Edit, Write" as a list of names, and a
// pattern as one name, so "|" separates names here.
export function routeMatcher(matcher) {
  if (matcher === undefined || matcher === null) return null;
  if (matcher === '*') return '*';
  if (typeof matcher !== 'string' || matcher === '') throw new Error(`matcher ${quoteName(matcher)} is not a pattern; use "*" for every tool`);
  // Accepted residual: a comma or a space inside a character class is legal there and still refused here; that fails
  // safe, by refusing the build, and no hooks.json matcher needs one.
  if (/[\s,]/u.test(matcher)) throw new Error(`matcher ${quoteName(matcher)} holds a comma or whitespace, which a host may read as a list; separate names with "|"`);
  if (NAME_LIST.test(matcher)) return `^(?:${matcher})$`;
  // Accepted residuals: only the forms known to differ are refused, so a rare matcher Codex's Rust regex rejects or reads
  // otherwise may still pass; no hooks.json matcher uses one, and emulating that regex in full costs more than the gap.
  // And a lookahead opener inside a character class is legal there and still refused here, which fails safe.
  if (RUST_UNSUPPORTED.test(matcher)) {
    throw new Error(`matcher ${quoteName(matcher)} holds a lookaround or a backreference, which Codex's Rust regex, that reads hooks.json too, rejects`);
  }
  // The engine's own message repeats the pattern raw, so it is never passed on: only the quoted matcher is.
  try {
    new RegExp(matcher, 'u');
  } catch {
    throw new SyntaxError(`matcher ${quoteName(matcher)} is no regular expression this host can compile`);
  }
  return matcher;
}

function routeCommand(event, hook) {
  const command = hook?.command;
  const refuse = (why) => new Error(`${event} hook ${quoteName(command)}: ${why}`);
  if (hook?.type !== 'command') throw refuse(`type must be "command", not ${quoteName(hook?.type)}`);
  const extra = Object.keys(hook).find((field) => !HANDLER_FIELDS.has(field));
  if (extra !== undefined) throw refuse(`field ${quoteName(extra)} is one the OpenCode bridge cannot honour`);
  const match = typeof command === 'string' ? HOOK_COMMAND.exec(command) : null;
  if (!match) throw refuse('the OpenCode bridge runs only node "$CLAUDE_PLUGIN_ROOT/scripts/<name>.mjs", then --flag arguments');
  // Rounded to whole milliseconds: a timer takes those, up to 2**31 - 1, and past that Node fires it at once.
  const timeoutMs = typeof hook.timeout === 'number' ? Math.round(hook.timeout * 1000) : NaN;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2 ** 31 - 1) {
    throw refuse('timeout must be a positive number of seconds, at most 2147483.647');
  }
  return { script: match[1], args: match[2].split(' ').filter(Boolean), timeoutMs };
}

// The routes of the event map `hooks`, a hooks.json's "hooks", in its order: each { event, matcher, script, args,
// timeoutMs }. Throws, naming what it refuses, for any hook a bridge could not run as a route: a hook skipped here would
// run on Claude Code and Codex and never on OpenCode. An event is named only once it is known to be one of HOOK_EVENTS,
// so every other event text in a message is a fixed name.
export function manifestRoutes(hooks) {
  if (!isPlainObject(hooks)) throw new Error('"hooks" must be an object of events');
  return Object.entries(hooks).flatMap(([event, groups]) => {
    if (!HOOK_EVENTS.has(event)) throw new Error(`${quoteName(event)} is no hook event this plugin knows (lib/hook-manifest.mjs HOOK_EVENTS)`);
    if (!Array.isArray(groups)) throw new Error(`${event} must be a list of hook groups`);
    return groups.flatMap((group) => {
      if (!isPlainObject(group) || !Array.isArray(group.hooks)) throw new Error(`${event}: a group needs a "hooks" list`);
      const extra = Object.keys(group).find((field) => !GROUP_FIELDS.has(field));
      if (extra !== undefined) {
        const commands = group.hooks.map((hook) => quoteName(hook?.command)).join(', ');
        throw new Error(`${event} group of ${commands}: field ${quoteName(extra)} is one the OpenCode bridge cannot honour`);
      }
      if (TOOL_EVENTS.has(event) && (group.matcher === undefined || group.matcher === null)) {
        throw new Error(`${event}: a group with no matcher runs on every tool on Claude Code and on none on OpenCode; say "*" to mean every tool`);
      }
      let matcher;
      try {
        matcher = routeMatcher(group.matcher);
      } catch (error) {
        throw new Error(`${event}: ${error.message}`, { cause: error });
      }
      return group.hooks.map((hook) => ({ event, matcher, ...routeCommand(event, hook) }));
    });
  });
}
