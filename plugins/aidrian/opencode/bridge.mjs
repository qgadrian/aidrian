// The OpenCode bridge: a server plugin that runs the plugin's hook scripts on OpenCode's hooks, as hooks.json runs them
// on a host that reads it. At setup it reads routes.generated.json, every hooks.json hook as `npm run build` writes it,
// through route-select.mjs, and registers one callback for each OpenCode hook that EVENTS (routes.mjs) maps a standard
// event to, and listens for the `session.deleted` event SessionEnd maps to. On each tool call it reads the tool's
// standard name through lib/hosts/opencode-names.mjs, the one table the adapter reads too, and runs every route of that
// event whose matcher fires on the name, in parallel, as Claude Code runs matching hooks. It sends each script the
// standard hook envelope on stdin, with OpenCode's own tool name, input, and result inside and a top-level `opencode`
// object, { version?, info }, that marks it as OpenCode's and holds the part of the tool's `info` the leaf read, so
// lib/hosts/opencode.mjs maps the payload to the name the bridge picked.
// call.mjs finds the call's folders and who made it, output.mjs turns the scripts' answers into OpenCode's, and
// session-hooks.mjs runs each session's start once and puts the plugin's text where it reaches the model. Through
// environment.mjs it finds Node, writes the trace, and prepends the plugin's bin/ to every shell's PATH, so the `aidrian`
// that reads a record is the copy whose hook wrote it, and to the PATH the start script names commands by. A setup that
// published its guards also gives the start script's own environment the setup identifier, because the start line words
// what this session is told about merging from it; the guards' claim goes to the guards' processes alone.
//
// output.mjs spawns each script, pinned to Node resolved to an absolute file at setup, and reads its bounded answer. A
// script missing when its call checks it, or gone when it exits 1, is a script that does not start: its route stays
// registered, and it refuses the call on a blocking route, a root session's own as much as a subagent's. `setup` never throws. Only an
// execute.before callback rejects, for a refusal (output.mjs); every other callback resolves, and a hook that cannot
// run leaves the call as it would be without the plugin. EVENTS includes the registered root Stop route (routes.mjs);
// tests reach tool guards, prompt, and compaction paths through the `events` seam. Every callback that runs
// routes runs the session's start first (session-hooks.mjs started); the shell's callback, an execute.after registered
// only to deliver a kept PreToolUse context, and a session's end run none.
//
// A tool call's hook context reaches the model at the end of that call's result, once it completed: a PreToolUse
// context is kept from execute.before, under the calling session's id and the event's `id`, in a map cleared whole at
// CONTEXTS_MAX, and taken out by that call's execute.after whatever its status; the PostToolUse context follows it, once
// every after-route read the result as it came (afterCallback). So a routed before-hook registers the after-hook too.
//
// The stop path keeps `stop_hook_active` for each session: true once a Stop route sent that session back with a
// `session.synthetic` message the session admitted, and dropped at the session's next idle, which reads it, and on its
// `session.deleted` event, which also drops its start lines, and which the bridge listens for once it routes a start
// or SessionEnd, or registered the idle hook. That event runs SessionEnd for a root session alone, one with a folder the
// bridge kept from a finished walk and no parent link, in that folder, before the root's state is dropped; a child's end,
// a session whose root-ness the bridge cannot tell, and an archived session run none (call.mjs endCall). This state is one
// setup's: OpenCode 2.4.1 runs setup once for each Location, and again when it loads the plugin anew.
//
// With AIDRIAN_OPENCODE_TRACE naming an absolute file, it appends one JSON line a step, { at, step, script?, status?,
// count? }: `receipt` once at setup, `setup` once, `off` once at setup when it found no Node,
// `unregistered` for a hook OpenCode refused and for a
// route whose script is not on disk, `run` for each script it ran or found `missing`, `skip` for a call it sent
// nothing for, a start's included, `refuse` for a call it refused, and `send-back` for a session it sent back. A call
// whose tool name the leaf cannot read runs no script. Before execution it gets `refuse` with status `unknown`;
// after execution it gets `skip` with status `unguarded` and a running count. Each value is a script's file name, a word, or a number;
// no command, path, payload, or output is ever written there. What the session should be told, that no hook runs, that
// one did not register, or that a route file or script is missing, is kept in `notices`, which the context hook gives
// the model.
//
// The move translator depends only on built-ins and the name table, so it also loads in OpenCode's Bun.

import { spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HELD_BUDGET_MS } from '../lib/deadline.mjs';
import { sessionMove } from '../lib/hosts/opencode-move.mjs';
import { codeModeFlags, codeModeWrapper, configCodeModeFlags, envCodeModeFlags, infoRead, ownToolRefusal, standardToolName } from '../lib/hosts/opencode-names.mjs';
import { readServiceUsage } from '../lib/hosts/opencode-service.mjs';
import { configExperimental } from '../lib/hosts/opencode-setup.mjs';
import { contextSample, firstCallOf, readClientUsage, sessionTokenTotal } from '../lib/hosts/opencode-transcript.mjs';
import { reviewStepTold } from '../lib/stop-review-loop.mjs';
import { callOf, childTurn, endCall, forgetSession, idleContext, lastAssistantText, markOf, reviewDispatch, sessionCall, settledTurn, skipped } from './call.mjs';
import { absolute, addBin, addGuardSetup, clearGuardSetup, guardClaim, newGuardSetup, nodeOf, tracer, withGuardSetup, withoutGuardSetup } from './environment.mjs';
import { briefFor, dropBriefs, launchOf, noteLaunch, rememberBrief } from './briefs.mjs';
import { appendContext, BLOCKING_HOOK, CODEMODE_CONFIG_REFUSAL, CODEMODE_FLAG_REFUSAL, CODEMODE_UNREAD_REFUSAL, isFile, run, sayUnanswered, settle, transform } from './output.mjs';
import { readRoutes, selectRoutes } from './route-select.mjs';
import { admits, DELETED_EVENT, eventsFor, GUARDS } from './routes.mjs';
import { addChecklist, addPromptPart, compactionHook, contextHook, namesHook, noticeHook, promptFields, sessionRoutes, started } from './session-hooks.mjs';

// The OpenCode session hook that runs before a session goes idle, where a Stop route can send it back.
const IDLE_HOOK = 'experimental.idle';
// The OpenCode tool hook that runs once a call ended, completed or not.
const AFTER_HOOK = 'execute.after';
// The OpenCode hooks a call of a tool runs; every other hook of EVENTS is a session hook.
const TOOL_HOOKS = new Set([BLOCKING_HOOK, AFTER_HOOK]);
// How many calls' PreToolUse contexts the bridge keeps at most before it forgets them all.
export const CONTEXTS_MAX = 256;
// Context and compaction always have dedicated handlers. An explicit prompt
// route takes precedence over the native names reminder.
const dedicated = ['context', 'compaction'];
export const SESSION_HOOKS = Object.freeze([...dedicated, 'prompt']);
// A blocking route's script is killed no sooner than this long after its spawn: 1 s past the longest guard budget a
// script gives itself from its start (lib/deadline.mjs), so its own "could not finish in time" refusal comes first.
export const BLOCKING_KILL_MS = HELD_BUDGET_MS + 1000;

// Registers `call`'s hook; false when it throws or rejects, so one registration that fails leaves the others.
async function register(call) {
  try {
    await call();
    return true;
  } catch {
    return false;
  }
}

// The plugin's setup on OpenCode's `context`. The seams stand in for Node's spawn, the process environment, the
// plugin's scripts/ and bin/ folders, the generated route file (`routes`), the Node program (null for none found), the
// event map (`events`), and the list the session's notices go to; OpenCode passes none. It resolves whatever fails.
// It answers `registered` only when this setup published its guards - the blocking tool hook and the shell callback both
// took a callback - and `unregistered` otherwise, including from the catch, which is fail-closed: a setup that threw
// before it knew published nothing, so the installer must deliver the text of a host with no guards.
export async function setup(context, seams) {
  try {
    return await registerAll(context, seams);
  } catch {
    // A plugin that cannot set up leaves OpenCode as it would be without it.
    return 'unregistered';
  }
}

// Registers one callback for each OpenCode hook of `events` that a route runs on, its script on disk or not, the tool
// hooks on `context.tool` and the others on `context.session`, then the PATH hook, then the `context` and `compaction`
// hooks when a start route, a PreCompact route, or a notice gives them something to deliver. The `setup` trace line
// counts the hooks registered. With no Node it registers no hook of a route, and says so once, in the notices.
// It returns this setup's guard registration, `registered` or `unregistered`, the same word the `receipt` trace line
// carries, which is the only thing install.mjs may key a configured delivery on.
async function registerAll(context, seams) {
  const { spawn = nodeSpawn, env = process.env, scripts = fileURLToPath(new URL('../scripts', import.meta.url)),
    bin = fileURLToPath(new URL('../bin', import.meta.url)), node = nodeOf(env),
    routes: routesFile = fileURLToPath(new URL('./routes.generated.json', import.meta.url)), guards = GUARDS,
    events = eventsFor(guards), notices = [] } = seams ?? {};
  const trace = tracer(env);
  // Only tests supplying a synthetic event map may exercise arbitrary scripts.
  const routes = routesOf(routesFile, scripts, events, trace, notices, seams?.events ? null : guards);
  // The environment of a start script: the service's, with bin/ on its PATH as a shell has it, and with any guard
  // variable the service inherited taken out. It is put back below only if this setup publishes one, so a default
  // install, or one whose hooks were refused, can never announce configured merge off a value it was handed.
  const startEnv = withoutGuardSetup(env);
  addBin({ env: startEnv }, bin);
  const runner = {
    // The embedded entry's own message.list, which reads in process. Every other entry reads the running service
    // (usageOf), because the server plugin context has no message list.
    historyClient: typeof seams?.client?.message?.list === 'function' ? seams.client : null,
    // `env` is the guards' own environment, and it starts without an inherited identifier or claim for the same reason:
    // a guard that ran under a setup which published nothing must write no record, and `noteGuardFiring` writes none
    // without both. The publishing path below replaces it with one that carries this setup's own.
    context, env: withoutGuardSetup(env), startEnv, node, spawn, trace, routes, events, notices, bin, unguarded: 0,
    briefs: events.SubagentStop ? new Map() : null,
    observeShellCall: seams?.observeShellCall,
    shellWakeTurn: seams?.shellWakeTurn,
    roots: new Map(), folders: new Map(), contexts: new Map(), stops: new Map(), starts: new Map(), listening: false,
    reviewTurns: new Map(), launched: new Map(), firsts: new Map(),
    // Where the Code Mode flags are read from beside the registry's tool list (codeModeRefusal): the service's own
    // environment, read on each call, and its config documents, read once here for this setup's Location.
    flagEnv: env, configFlags: configFlagsOf(env, context?.location?.directory),
  };
  const hooks = new Set(routes.map((route) => events[route.event]));
  // A PreToolUse context reaches the model with its call's result, so a routed before-hook registers the after-hook too.
  if (hooks.has(BLOCKING_HOOK)) hooks.add(AFTER_HOOK);
  const scriptsOf = (hook) => [...new Set(routes.filter((route) => events[route.event] === hook).map((route) => route.script))];
  let registered = 0;
  const add = async (domain, hook, callback, what) => {
    const accepted = await register(() => domain.hook(hook, callback));
    if (accepted) {
      registered += 1;
      if (hook === IDLE_HOOK) listen(runner);
    } else {
      lost(trace, notices, hook, what === undefined ? scriptsOf(hook) : [], what);
    }
    return accepted;
  };
  // Whether the blocking tool hook took this setup's callback, the one fact about the guards that no file on the
  // machine holds and only this process learns (register above). It is half of what the guard receipt rests on; the
  // other half is the shell callback below, which carries the setup's identifier to the shell a reader runs in.
  let guardHook = false;
  if (!absolute(node)) {
    trace('off', { status: 'node' });
    notices.push('aidrian found no Node program (Node 22 on the PATH of the OpenCode service, or AIDRIAN_NODE as an absolute path), so no aidrian hook runs in this session.');
  } else {
    if (hooks.has('context') || hooks.has(DELETED_EVENT)) listen(runner);
    for (const hook of [...hooks].filter((each) => !dedicated.includes(each) && each !== DELETED_EVENT)) {
      const only = hook === AFTER_HOOK && scriptsOf(hook).length === 0 ? "the context aidrian's hooks give before a tool call does not reach the model" : undefined;
      const accepted = await add(TOOL_HOOKS.has(hook) ? context.tool : context.session, hook, callbackOf(runner, hook), only);
      if (hook === BLOCKING_HOOK) guardHook = accepted;
    }
  }
  const setup = newGuardSetup();
  // The identifier reaches a shell only once this setup published it, below, so a callback registered before that is
  // known hands out nothing in the meantime, and never anything for a setup that published nothing at all.
  let published = false;
  const shellHook = (event) => {
    // Every shell is cleared first: one started from a service that inherited an identifier would otherwise carry it,
    // and read a record of a setup that is not this one as its own. Only then is this setup's own put in, and only
    // where the PATH took `bin`, since a shell that cannot run `aidrian` reaches no reader.
    clearGuardSetup(event);
    if (addBin(event, bin) && published) addGuardSetup(event, setup);
  };
  const injected = await register(() => context.shell.hook('create.before', shellHook));
  if (!injected) lost(trace, notices, 'create.before', [], "aidrian's bin folder is not put on the shell's PATH, so no shell of this session can read a guard receipt as its own");
  // Even Stop alone listens for deletion and can lose the stream after setup.
  const start = absolute(node) && hooks.has('context');
  const compact = absolute(node) && hooks.has('compaction');
  const noticeOnly = !start && (runner.listening || notices.length > 0) ? noticeHook(runner) : null;
  // Whether this session's start lines reach the model: the real start hook registered, not the notice-only stand-in.
  let started = false;
  if (start || noticeOnly) {
    const accepted = await add(context.session, 'context', noticeOnly ?? contextHook(runner), "aidrian's start lines and these notices do not reach the model");
    started = Boolean(start && accepted);
  }
  // The setup's identifier and claim go to the guards' processes only once every half registered: the blocking hook,
  // which judges the calls; the shell callback, without which no shell of this session can read a receipt as its own;
  // and the context hook, which is how the start line reaches the model. Each is a reader or a judge, and a setup
  // missing any of them publishes nothing, writes no receipt, and reads no record of an earlier setup as its own.
  // The start hook is in that set because the configured skill text promises what only the start line always delivers:
  // with it refused, a session would be handed the shared merge steps and the narrowings would reach it on no surface
  // at all, which is the one case a project's own merge skill made unrecoverable. The line is written on every setup,
  // so its absence never has to be interpreted.
  if (guardHook && injected && started) {
    runner.env = withGuardSetup(env, setup, guardClaim(routes, context?.app?.version));
    // The start routes are a SECOND SPAWN SITE: session-hooks.mjs start() runs them with `runner.startEnv`, the copy
    // taken above, and `withGuardSetup` returns a new object, so replacing `runner.env` never reached them. Without
    // this line the session's own start line keys on an identifier no start script ever carries, and tells every
    // session of every install never to merge - the answer the gate stopped giving. It is given the identifier and not
    // the claim, as a shell is: the start script judges no call and writes no receipt, it only words the line.
    // `startEnv` is mutated in place, so a start that already ran before this point carries none and reads the
    // prohibition, which is the fail-closed answer and the same discipline `published` gives the shell callback.
    addGuardSetup({ env: runner.startEnv }, setup);
    published = true;
  }
  const shellLost = guardHook && !injected;
  const startLost = guardHook && injected && !started;
  const receipt = guardHook && injected && started ? 'registered' : 'unregistered';
  trace('receipt', { status: shellLost ? 'shell' : (startLost ? 'start' : receipt) });
  if (start && !hooks.has('prompt')) {
    await add(context.session, 'prompt', namesHook(runner, scripts), 'the names reminder is unavailable');
  }
  if (start || compact) {
    const checklist = compact ? sessionRoutes(runner, 'compaction', 'PreCompact', { apply: addChecklist }) : null;
    await add(context.session, 'compaction', compactionHook(runner, checklist), "aidrian's start lines and compaction checklist do not reach the compaction request");
  } else if (noticeOnly) {
    await add(context.session, 'compaction', noticeOnly, "aidrian's notices do not reach the compaction request");
  }
  trace('setup', { status: registered });
  // The one fact only this process learns, handed back for the installer to key its delivered skill text on: an install
  // that asked for guards whose hook was refused is `unregistered`, like an install that asked for none at all.
  return receipt;
}

// The callback of the OpenCode hook `hook` other than `context` and `compaction`: the idle hook's Stop routes, the
// prompt hook's UserPromptSubmit routes, and any other hook's tool routes.
function callbackOf(runner, hook) {
  if (hook === IDLE_HOOK) return transform(hook, idleSteps(runner, hook));
  if (hook === 'prompt') return sessionRoutes(runner, hook, 'UserPromptSubmit', { fields: promptFields, apply: addPromptPart });
  if (hook === AFTER_HOOK) return afterCallback(runner, hook);
  return transform(hook, toolSteps(runner, hook));
}

// The execute.after callback. First it takes the call's kept PreToolUse context out of the map, whatever the call's
// status and whether or not a route runs on it, then it runs the call's PostToolUse routes, each on the result as it
// came, and only then, on a completed call, appends the kept context and the routes' merged context, in that order, to
// the result (output.mjs appendContext). An errored call's result is left as it was, with one exception: a question
// OpenCode cancelled because nothing attends the run gets the bridge's words for an absent decision in place of
// OpenCode's licence to assume (output.mjs sayUnanswered). It never rejects.
function afterCallback(runner, hook) {
  const given = new WeakMap();
  const routed = runner.routes.some((route) => runner.events[route.event] === hook) ? transform(hook, toolSteps(runner, hook, given)) : null;
  return settle(async (event) => {
    const kept = takeContext(runner, event);
    await routed?.(event);
    if (event?.status !== 'completed') {
      sayUnanswered(event, standardToolName(event?.tool, infoRead(event?.info)));
      return;
    }
    appendContext(event, [kept, given.get(event)]);
  });
}

// The key of a call's kept context: the calling session's id and the event's `id`, or null when either is no string.
const contextKey = (event) => (typeof event?.sessionID === 'string' && typeof event?.id === 'string' ? JSON.stringify([event.sessionID, event.id]) : null);

// Keeps the PreToolUse context `text` of the call `event` until its execute.after, in a map cleared whole once it holds
// CONTEXTS_MAX calls, so a call whose after event never comes costs a bounded amount.
function keepContext(runner, event, text) {
  const key = contextKey(event);
  if (key === null || typeof text !== 'string' || text === '') return;
  if (runner.contexts.size >= CONTEXTS_MAX && !runner.contexts.has(key)) runner.contexts.clear();
  runner.contexts.set(key, text);
}

// The kept PreToolUse context of the call `event`, deleted from the map, or null.
function takeContext(runner, event) {
  const key = contextKey(event);
  if (key === null) return null;
  const text = runner.contexts.get(key) ?? null;
  runner.contexts.delete(key);
  return text;
}

// The routes of `file` whose event `events` names, each with its script's absolute `file`. A route file that cannot be
// read is a `skip` with status `routes`, and a route whose script is not on disk an `unregistered` line with status
// `missing`; each keeps a notice. A missing script's route stays, and each call checks for the script again
// (output.mjs run), so a script restored after setup runs without a restart; until then its call meets the script's
// absence as a script that does not start: a blocking route refuses the call, whoever made it, and a record-only one records
// nothing.
function routesOf(file, scripts, events, trace, notices, guards) {
  const read = readRoutes(file);
  if (read === null) {
    trace('skip', { status: 'routes' });
    notices.push("aidrian could not read its route list, routes.generated.json, so no aidrian hook runs in this session.");
  }
  const routes = (read ?? []).filter((route) => Object.hasOwn(events, route.event) && (guards === null || admits(route, guards)))
    .map((route) => ({ ...route, file: path.join(scripts, route.script) }));
  const missing = [...new Set(routes.filter((route) => !isFile(route.file)).map((route) => route.script))];
  for (const script of missing) trace('unregistered', { script, status: 'missing' });
  if (missing.length > 0) notices.push(`aidrian's hook scripts not on disk at setup run nothing until restored, as each call checks again, and a script missing when its call checks it, or gone when it exits 1, refuses the call on a blocking route, a root session's own as much as a subagent's: ${missing.join(', ')}.`);
  return routes;
}

// Traces and keeps a notice for the OpenCode hook `hook` that did not register, attributed to the `scripts` the caller
// could name, and `what` is lost when it says more than that they do not run. A caller that gives `what` gives no
// scripts, so the row carries the hook alone even where the refused callback would have run one, such as the session's
// start script on `context`: the attribution is optional, and only the hook identifies such a row.
function lost(trace, notices, hook, scripts, what) {
  if (scripts.length === 0) trace('unregistered', { status: hook });
  for (const script of scripts) trace('unregistered', { script, status: hook });
  const said = what ?? `${scripts.join(', ')} ${scripts.length === 1 ? 'does' : 'do'} not run`;
  notices.push(`OpenCode did not register aidrian's ${hook} hook, so ${said} in this session.`);
}

// The Code Mode flags the config documents for the Location at `root` turn on, { flags, unread }, or null when the
// read itself failed, which codeModeRefusal reads as unreadable.
function configFlagsOf(env, root) {
  try {
    const { experimental, unread } = configExperimental({ env, root });
    return { flags: [...new Set(experimental.flatMap(configCodeModeFlags))].sort(), unread };
  } catch {
    return null;
  }
}

// The longest the bridge waits on the registry's tool list before it reads the list as unreadable.
const TOOL_LIST_MS = 5000;

// The refusal of Code Mode's outer `execute` on the blocking hook, or null when it may run: it runs only while no source
// shows a Code Mode flag on. A flag is on when any source shows it: the registry's tool list, read on every call so a
// flag turned on mid-session counts (codeModeFlags), OPENCODE_FLAGS in the service's environment (envCodeModeFlags),
// or a config document read at setup (codeModeConfigFlags), since another plugin's tool transform can take a flag's
// tool out of the list while the flag stays on. A list that cannot be read in time, or a config document that
// cannot be read, is read as both on, so the wrapper fails closed.
async function codeModeRefusal(runner) {
  let timer;
  try {
    const list = runner.context?.tool?.list;
    const tools = typeof list === 'function' ? await Promise.race([
      Promise.resolve().then(() => list.call(runner.context.tool)),
      new Promise((resolve) => { timer = setTimeout(resolve, TOOL_LIST_MS, null); timer.unref?.(); }),
    ]) : null;
    const listed = codeModeFlags(tools);
    if (listed === null) return { status: 'codemode', reason: CODEMODE_UNREAD_REFUSAL };
    const config = runner.configFlags;
    if (!config || config.unread.length > 0) return { status: 'codemode', reason: CODEMODE_CONFIG_REFUSAL };
    const flags = [...new Set([...listed, ...envCodeModeFlags(runner.flagEnv?.OPENCODE_FLAGS), ...config.flags])].sort();
    return flags.length ? { status: 'codemode', reason: CODEMODE_FLAG_REFUSAL(flags) } : null;
  } catch {
    return { status: 'codemode', reason: CODEMODE_UNREAD_REFUSAL };
  } finally {
    clearTimeout(timer);
  }
}

async function refuseMove(runner, event) {
  // sessionCall verifies the caller id and supplies no fallback directory.
  // Even a literal directory change has no permission verdict for the native tool.
  let reason = 'Blocked: cannot verify a move of the calling session.';
  try {
    const { dir, skip } = await sessionCall(runner, event.sessionID);
    if (!skip) {
      const session = { id: event.sessionID, location: { directory: dir } };
      reason = sessionMove(event, session).refusal ?? 'Blocked: aidrian cannot check all permissions for an OpenCode session move.';
    }
  } catch {
    // A failed translation must still refuse the call.
  }
  return { refusal: { status: 'move', reason } };
}

// The steps (output.mjs transform) of the OpenCode tool hook `hook`, for one tool event: the session's start, the
// routes it selects for the leaf's name, the call they are sent, read once before any spawn under its own cap
// (call.mjs), and each script under its own time from its own spawn. On execute.before it first drops any context kept
// under the call's key, then a PreToolUse context of a call no hook refused is kept for that call's execute.after
// (keepContext); a PostToolUse context goes into `given`, keyed by the event, for afterCallback to append once every
// route ran. Neither blocks, and neither changes the call before then.
function toolSteps(runner, hook, given) {
  const blocking = hook === BLOCKING_HOOK;
  return {
    async select(event) {
      // A context kept for an earlier call of the same key, whose execute.after never came, never reaches this one.
      if (blocking) takeContext(runner, event);
      await started(runner, event?.sessionID);
      // One read of info, which picks the routes and reaches the scripts, so the adapter reads the name the bridge picked.
      const info = infoRead(event?.info);
      const name = standardToolName(event?.tool, info);
      if (name === null) {
        // Code Mode's wrapper is judged by the tool calls its program makes, each of which reaches this hook on its own,
        // and runs only while no flag gives the program a way past the hooks (codeModeRefusal).
        if (codeModeWrapper(event?.tool, event?.info, event?.codemode)) {
          const refusal = blocking ? await codeModeRefusal(runner) : null;
          if (refusal) return { refusal };
          runner.trace('skip', { status: 'wrapper' });
          return null;
        }
        if (blocking && event?.tool === 'opencode_session_move') return refuseMove(runner, event);
        // OpenCode's own session and worktree tools are refused by name, each with the guarded way to do its job.
        const own = blocking ? ownToolRefusal(event?.tool, event?.info) : null;
        if (own) return { refusal: own };
        if (blocking) return { refusal: { status: 'unknown', reason: 'Blocked: aidrian cannot identify this OpenCode tool to check its permissions.' } };
        runner.unguarded += 1;
        runner.trace('skip', { status: 'unguarded', count: runner.unguarded });
        return null;
      }
      return { routes: selectRoutes(runner.routes, runner.events, hook, name), name, info };
    },
    async call(event, { routes, name, info }) {
      const call = await callOf(runner, { blocking, name, event, info });
      if (call.skip) return skipped(runner, routes, call);
      if (!blocking && event.tool === 'shell') runner.observeShellCall?.(call);
      if (!blocking && name === 'Agent' && event.tool === 'subagent') {
        noteLaunch(runner, call, CONTEXTS_MAX);
        if (runner.briefs) await rememberBrief(runner, call).catch(() => {});
      }
      return { ...call, payload: (route) => toolPayload(runner.context, route, call) };
    },
    run: (route, call) => run(runner, route, call, blocking ? Math.max(route.timeoutMs, BLOCKING_KILL_MS) : route.timeoutMs),
    apply(event, verdict) {
      if (blocking) keepContext(runner, event, verdict.context);
      else if (typeof verdict.context === 'string') given?.set(event, verdict.context);
    },
    trace: runner.trace,
  };
}

// The root session's usage as the JSON Lines the Stop hook's spend engine reads, or null when the read answered nothing.
// A supplied client reads in process (readClientUsage). Without one, the running service's message route is read
// (opencode-service.mjs readServiceUsage), with that route's ten-second deadline rather than the in-process one second,
// and its record is found from the service's own environment alone: one with neither a state folder nor a home names
// no record, so it reads none rather than the account's. Every failed read is null, never zero usage, and its reason
// goes no further: the caller sends the context sample instead, and a payload carries no word of the service's.
// Either source is read only for the idle's own reply (idleReply), and its lines count only when their final projected
// row (the reader omits user messages and pending replies) is that reply: a history that ends on anything else, an
// earlier reply, a newer one, or a compaction boundary that landed while the pages were read, would hand Stop a call
// or a boundary this idle did not see, so it is null as a failed read is, and the caller sends the idle's sample.
// Accepted residual: this read runs on every such root idle, before Stop's own earlier exits, bounded by the route's
// ten-second deadline and the reader's 8 MiB budget; it is not yet conditional on an enabled handoff check.
async function usageOf(runner, sessionID, replyID) {
  // The first page's first call, heard as the read passes it, holds whether or not a later page fails; a complete
  // read's first call holds whichever reply it ends on. Either prices a later sample of this root.
  const onFirst = (first) => { if (first !== null) runner.firsts.set(sessionID, first); };
  const lines = runner.historyClient ? await readClientUsage(runner.historyClient, sessionID, { onFirst })
    : await serviceLines(runner, sessionID, onFirst);
  onFirst(lines ? firstCallOf(lines) : null);
  return lines && finalCallOf(lines) === replyID ? lines : null;
}

async function serviceLines(runner, sessionID, onFirst) {
  const { env } = runner;
  const named = (value) => typeof value === 'string' && value !== '';
  if (!named(env.XDG_STATE_HOME) && !named(env.HOME)) return null;
  const read = await readServiceUsage(sessionID, { env, onFirst, ...(named(env.HOME) ? { home: env.HOME } : {}) });
  return read.status === 'read' ? read.lines : null;
}

// The idle's sample as Stop prices it when the whole read answered nothing: with `first`, the first call's context of
// the root, when this process learned it from a whole read (usageOf), complete or not past its first page. No read of
// its own, so a stalled source delays Stop once at most. Stop prefers the first a whole read saved in its marker
// (session-length.mjs sampleReminder); the bridge cannot read that marker, since it loads no module beyond the lib
// leaves, so it keeps its own per root, dropped with the session. A read that failed on its first page, a refused row
// on that page, such as a finished reply with no usage (an errored one with no tokens), or a page with no call adds no
// `first` of its own: a first this process cached from an earlier read still goes, and Stop applies the token ceiling
// alone only when neither that nor the marker's saved first exists.
function pricedSample(runner, sessionID, sample) {
  const first = runner.firsts.get(sessionID);
  return first === undefined ? sample : { ...sample, first };
}

// The message id of the reader's own final JSON Lines row when that row is a call, else null.
function finalCallOf(lines) {
  const row = JSON.parse(lines.trimEnd().split('\n').at(-1));
  return row.type === 'assistant' ? row.message.id : null;
}

// The idle's own measured reply, `{ id, sample }`, or null when the idle ends on no reply whose usage belongs to it:
// a compaction alone, a reply cut off before it reported usage, or an errored reply, any of which would hand Stop an
// earlier idle's call or one the provider document sends nothing for, so no history is read and Stop gets neither.
// contextSample is the one gate, unchanged: a reply that reached its output limit (`length`) is terminal and reports
// its tokens as a `stop` reply does, so it is measured as one, and its sample is the same input and cache total.
function idleReply(messages) {
  const last = messages?.at(-1);
  const sample = contextSample(last?.finish === 'length' ? [...messages.slice(0, -1), { ...last, finish: 'stop' }] : messages);
  return sample && { id: last.id, sample };
}

// Share one ancestry walk with startup. Only a completed walk selects a stop event;
// correction state and assistant text belong to the session that went idle.
function idleSteps(runner, hook) {
  const idle = runner.routes.filter((route) => runner.events[route.event] === hook);
  return {
    async select(event) {
      const sessionID = event?.sessionID;
      const previous = runner.stops.get(sessionID);
      // Root and unscoped corrections apply once. A verified child turn survives
      // repeated idle notifications, including a failed ancestry read.
      if (previous === true) runner.stops.delete(sessionID);
      const who = await sessionCall(runner, sessionID, sessionTokenTotal);
      await started(runner, sessionID, who);
      if (who.skip) return skipped(runner, idle, { skip: who.skip === 'read' ? 'subagent' : who.skip });
      const name = who.agent === null ? 'Stop' : 'SubagentStop';
      const routes = idle.filter((route) => route.event === name);
      if (!routes.length && who.agent !== null) return skipped(runner, idle, { skip: 'subagent' });
      if (who.rootDir === null || who.dir === null) return skipped(runner, routes, { skip: 'cwd' });
      return { routes, who, previous };
    },
    async call({ sessionID, background }, { who, previous }) {
      const messages = await idleContext(runner.context, sessionID);
      const turn = who.agent ? (childTurn(messages) ?? runner.shellWakeTurn?.(who, messages, background) ?? null) : null;
      // Only a verified new turn can supersede an interrupted child correction.
      const active = previous !== undefined && (!turn || previous === true || previous === turn);
      if (!active && previous !== undefined && runner.stops.get(sessionID) === previous) runner.stops.delete(sessionID);
      const measure = who.agent === null && !active;
      const reply = measure ? idleReply(messages) : null;
      const usage = reply && await usageOf(runner, sessionID, reply.id);
      const message = lastAssistantText(messages);
      // The ceiling, never silence, when the usage read answers nothing: the reader returns null rather than a
      // partial past visitMessages' byte budget or its deadline, and a stopped service, a refused credential, a
      // session with no service file, a history holding an errored reply with no tokens, and a history whose final
      // projected row (the reader omits user messages and pending replies) is not this idle's reply read the same way.
      // hook-stop.mjs returns when it has neither the lines nor a sample, so keying the sample to the read's source
      // would cost the longest sessions the only trigger they have today. Stop prices the sample by the token ceiling and,
      // with a first call's context (pricedSample), by the cost trigger; the spend figure is unreachable without the lines.
      const sample = usage || !reply ? null : pricedSample(runner, sessionID, reply.sample);
      // A background task of this root's own is no reason to withhold the step: the idle where several task results land
      // at once is the one the review-loop check exists for, and reviewDispatch already narrows this to a turn that ran
      // the loop's own command and ended on text. reviewTurns below supplies it once a turn, busy or quiet.
      const dispatch = measure && reviewDispatch(messages);
      // Repeated idle events can outlive the one-shot stop_hook_active flag.
      const review = {};
      // The map is committed in apply, once the review-loop check's own send-back told the session, never on supply
      // alone: another check may win the stop, and nothing here re-derives the step from the turn, so committing on
      // supply dropped the obligation for the rest of the turn. The continuation record still bounds it either way.
      const reviewTurn = dispatch && runner.reviewTurns.get(sessionID) !== dispatch.turn ? dispatch.turn : null;
      if (reviewTurn !== null) review.review_evidence = dispatch.evidence;
      // The briefs this root issued, oldest first, for the Stop hook to record in the continuation store, which
      // outlives this process. Every one the bridge still holds is supplied on every settled root idle, because two
      // dispatches may fall before a single idle and the later one does not retire the earlier one's work: the record,
      // not this map, keeps the session from hearing any of them twice.
      const launch = measure ? launchOf(runner, sessionID) : null;
      if (launch) review.dispatch_evidence = launch;
      if (!Array.isArray(background)) background = [];
      const call = { base: who.dir, cwd: who.dir, root: who.root, agent: who.agent, dispatcher: who.dispatcher, childTokens: who.childTokens };
      const brief = who.agent ? briefFor(runner, who, { settled: settledTurn(messages) }) : {};
      return { ...call, turn, reviewTurn, payload: (route) => ({ ...stopPayload(runner.context, route, call, { active, message, background, usage, sample, turn }),
        ...review, ...brief }) };
    },
    run: (route, call) => run(runner, route, call, route.timeoutMs),
    async apply(event, verdict, call) {
      if (!verdict.block) return;
      await runner.context.session.synthetic({ sessionID: event.sessionID, text: verdict.reason });
      // Only now is the step told: before the synthetic message landed, nothing reached the session.
      if (call.reviewTurn !== null && reviewStepTold(verdict.reason)) runner.reviewTurns.set(event.sessionID, call.reviewTurn);
      runner.stops.set(event.sessionID, call.turn ?? true);
      runner.trace('send-back', { status: 'stop' });
    },
    trace: runner.trace,
  };
}

// On a session's `session.deleted` event, waits for its start when one still runs, bounded by the start scripts' own
// timeouts, so what that start saves goes with the end, then runs its SessionEnd routes when it is a root (endSteps), then
// drops its `stop_hook_active`, its start lines, and its kept folder, for as long as OpenCode's event stream
// runs, listening once a setup. Events are read one at a time, so a root's end has run before the next event is read.
// Only `session.deleted` runs anything. Normal stream completion at shutdown needs no notice.
function listen(runner) {
  if (runner.listening) return;
  runner.listening = true;
  const end = transform(DELETED_EVENT, endSteps(runner));
  const drop = settle(async (event) => {
    if (event?.type !== DELETED_EVENT) return;
    const sessionID = event.data?.sessionID;
    // A start still reading its session is not here yet, so it is not waited for: what it saves waits for the 30-day sweep.
    await runner.starts.get(sessionID);
    await end(event);
    runner.stops.delete(sessionID);
    runner.reviewTurns.delete(sessionID);
    runner.firsts.delete(sessionID);
    runner.starts.delete(sessionID);
    // dropBriefs clears this session's own launch record too.
    dropBriefs(runner, sessionID);
    forgetSession(runner, sessionID);
  });
  (async () => {
    const stream = await runner.context.event.subscribe({ types: [DELETED_EVENT] });
    for await (const event of stream) await drop(event);
  })().catch(() => {
    runner.trace('unregistered', { status: DELETED_EVENT });
    runner.notices.push('OpenCode’s session.deleted stream is unavailable. SessionEnd cleanup will not run for the rest of this setup.');
  });
}

// The steps of a session's end, on its `session.deleted` event: the SessionEnd routes of `events`, sent the deleted
// session's id and its last known folder, for a root alone, by what the bridge kept of it (call.mjs endCall). The
// session may no longer be readable, so no start runs and only its children are queried. Its payload carries no `reason`, since
// the event gives none, and no `transcript_path`.
function endSteps(runner) {
  return {
    select: () => ({ routes: runner.routes.filter((route) => route.event === 'SessionEnd' && runner.events[route.event] === DELETED_EVENT) }),
    async call(event, { routes }) {
      const call = await endCall(runner, event?.data?.sessionID);
      if (call.skip) return skipped(runner, routes, call);
      const mark = markOf(runner.context, {});
      return { ...call, payload: (route) => ({ hook_event_name: route.event, opencode: mark, session_id: call.root, cwd: call.cwd }) };
    },
    run: (route, call) => run(runner, route, call, route.timeoutMs),
    trace: runner.trace,
  };
}

// The standard envelope of the call for `route`: a subagent's call carries its root as session_id and its own id as
// agent_id, so its records land in the root session's folder, as a subagent's do on a host that reads hooks.json.
// `tool_name` is OpenCode's own, which the adapter maps through the same leaf, reading `opencode.info`.
function toolPayload(context, route, { cwd, event, root, agent, dispatcher, info, identity, turn, started }) {
  const callId = typeof event.id === 'string' ? { tool_use_id: event.id } : {};
  // Naming a caller for an agent gate would narrow its restrictions. Only the dispatch log gets a role.
  const attribution = dispatcher && route.event === 'PostToolUse' && route.script === 'hook-agent-post.mjs'
    ? { agent_type: dispatcher } : {};
  return {
    hook_event_name: route.event, opencode: markOf(context, { info, ...identity, ...(started === undefined ? {} : { started_at: started }) }), session_id: root, ...(agent ? { agent_id: agent } : {}), cwd,
    tool_name: event.tool, tool_input: event.input, tool_response: event.result, ...callId, ...attribution,
    ...(turn && route.script === 'hook-bash-post.mjs' ? { evidence_turn_id: turn } : {}),
  };
}

// The standard envelope of a session's stop: `stop_hook_active` the bridge's own state, the last assistant
// message when the read gave one, and the idle hook's `background` under the mark, as OpenCode gives it, for the
// adapter to map to `background_tasks`.
function stopPayload(context, route, { cwd, root, agent, dispatcher, childTokens }, { active, message, background, usage, sample, turn }) {
  return {
    hook_event_name: route.event, opencode: markOf(context, { background }), session_id: root, cwd, stop_hook_active: active,
    ...(agent === null ? {} : { agent_id: agent, agent_type: dispatcher, evidence_turn_id: turn }),
    ...(agent && childTokens != null && { child_token_total: childTokens }),
    ...(message === null ? {} : { last_assistant_message: message }),
    ...(usage ? { usage_lines: usage } : {}),
    ...(sample ? { context_sample: sample } : {}),
  };
}
