// The OpenCode bridge (plugins/aidrian/opencode/): on a fake OpenCode context and a fake spawn, what each tool event
// sends a hook script, how the spawn is pinned, and that no failure reaches OpenCode; then, with the real spawn and this
// Node, a completed `gh pr create` filed in the session ledger, and a call in a removed folder that leaves spawning on;
// through the `events` seam, a blocking (execute.before) route that skips no call the call's input could make it skip,
// with hook-bash.mjs run in this process on what the bridge sent;
// that the routes it picks from the generated list by the leaf's standard name are the ones hooks.json fires on the
// name the adapter reads; and that docs/providers/opencode.md and the README say what runs on OpenCode and that no
// guard holds a session there.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import fs, { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { manualSkills } from '../plugins/aidrian/lib/handoff-brief.mjs';
import { DISPATCH_CAP, noteStarted } from '../plugins/aidrian/lib/handoff-markers.mjs';
import { LAUNCH_CAP } from '../plugins/aidrian/opencode/briefs.mjs';
import { shownDescription } from '../plugins/aidrian/opencode/install.mjs';
import { absent, attended, checkNotice, excluded, limited, offeredSkills, unavailableSkills } from './opencode-skill-catalog-fixture.mjs';
import { HOSTS } from '../plugins/aidrian/lib/hosts/index.mjs';
import opencode from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { MAX_BYTES as SERVICE_MAX_BYTES, READ_MS as SERVICE_READ_MS, readServiceUsage } from '../plugins/aidrian/lib/hosts/opencode-service.mjs';
import { infoRead, RAW_NAMES, STANDARD_NAMES, standardToolName } from '../plugins/aidrian/lib/hosts/opencode-names.mjs';
import { HELD_BUDGET_MS } from '../plugins/aidrian/lib/deadline.mjs';
import { sectionLines } from '../plugins/aidrian/lib/markdown-sections.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { projectStore } from '../plugins/aidrian/lib/handoff-continue.mjs';
import { emptyState, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { canBlock, OVERFLOW_REASON, REWRITE_CONFLICT } from '../plugins/aidrian/lib/hook-result.mjs';
import { summaryContext } from '../plugins/aidrian/lib/summary-context.mjs';
import { ANNOUNCE_LEAD } from '../plugins/aidrian/lib/stop-announce.mjs';
import { reviewStepTold } from '../plugins/aidrian/lib/stop-review-loop.mjs';
import { snapshotPath } from '../plugins/aidrian/lib/gate-snapshot.mjs';
import { attributionHint, currentAuthor, expectedTrailers } from '../plugins/aidrian/lib/attribution.mjs';
import { BLOCKING_KILL_MS, CONTEXTS_MAX, setup } from '../plugins/aidrian/opencode/bridge.mjs';
import { childTurn, folderOf, idleContext, lastAssistantText, READ_MS, reviewDispatch, settledTurn } from '../plugins/aidrian/opencode/call.mjs';
import { briefFor, dropBriefs, rememberBrief } from '../plugins/aidrian/opencode/briefs.mjs';
import { nodeOf } from '../plugins/aidrian/opencode/environment.mjs';
import { normalizeHookInput } from '../plugins/aidrian/lib/hosts/index.mjs';
import { CANCELLED_QUESTION, CAPTURE_BYTES, capture, CODEMODE_CONFIG_REFUSAL, CODEMODE_FLAG_REFUSAL, CODEMODE_UNREAD_REFUSAL, settle as resolving, SPAWN_REFUSAL, transform, UNANSWERED_QUESTION } from '../plugins/aidrian/opencode/output.mjs';
import { selectRoutes } from '../plugins/aidrian/opencode/route-select.mjs';
import { admits, EVENTS, eventsFor, GUARDS, SESSION_GUARDS, HOOKS as OPENCODE_HOOKS } from '../plugins/aidrian/opencode/routes.mjs';
import server from '../plugins/aidrian/opencode/server.mjs';
import { createEmbeddedPlugin } from '../plugins/aidrian/opencode/embedded.mjs';

import { handoffCost, shownPath, stopMarkerPath } from '../plugins/aidrian/lib/session-length.mjs';
import { readTranscript } from '../plugins/aidrian/lib/hosts/opencode-transcript.mjs';
import { hookCall } from './hook-call.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';


const REPO = path.resolve(import.meta.dirname, '..');
const PLUGIN = path.join(REPO, 'plugins/aidrian');
const HOOK = path.join(PLUGIN, 'scripts/hook-bash-post.mjs');
const WITHOUT_POSIX = process.platform === 'win32' && `${SKIP_REQUIRES}a POSIX platform`;
const BIN = path.join(PLUGIN, 'bin');
const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-opencode-bridge-')));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const PROJECT_DIR = path.join(ROOT, 'work');
const SESSION_DIR = path.join(ROOT, 'session-folder');
const OWN_DIR = path.join(ROOT, 'plugin-folder');
for (const dir of [PROJECT_DIR, SESSION_DIR, OWN_DIR]) mkdirSync(dir, { recursive: true });

const ENV = Object.freeze({ PATH: '/usr/bin:/bin', HOME: ROOT });
const GENERATED = JSON.parse(readFileSync(path.join(PLUGIN, 'opencode/routes.generated.json'), 'utf8'));
const HOOKS = JSON.parse(readFileSync(path.join(PLUGIN, 'hooks/hooks.json'), 'utf8')).hooks;

const settle = () => new Promise((resolve) => setImmediate(resolve));

// A child process the fake spawn returns: `behave(child, call)` runs once the payload is written, by default a close with 0.
const closes = (code = 0) => (child) => queueMicrotask(() => child.emit('close', code, null));
// Has `child` write a hook's { status, stdout, stderr } and close with its status, as a script's process does.
const answers = (child, { status, stdout = '', stderr = '' }) => queueMicrotask(() => {
  if (stdout) child.stdout.emit('data', Buffer.from(stdout));
  if (stderr) child.stderr.emit('data', Buffer.from(stderr));
  child.emit('close', status, null);
});
// A child that answers `answer` once its payload is written.
const writes = (answer) => (child) => answers(child, answer);

// A fake spawn that records each call { program, args, options, stdin, killed, child } and returns a child, with stdout
// and stderr emitters, that `behave` drives.
function fakeSpawn(behave = closes()) {
  const calls = [];
  const spawn = (program, args, options) => {
    const call = { program, args, options, stdin: '', killed: [] };
    calls.push(call);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { end: (text) => { call.stdin += text; behave(child, call); } });
    child.kill = (signal) => call.killed.push(signal);
    call.child = child;
    return child;
  };
  return { spawn, calls };
}

// What a fake session.get gives exactly as written, with no `id` added: `asGiven({})` is a read of an object that is no
// session.
const AS_GIVEN = Symbol('as given');
const asGiven = (value) => ({ [AS_GIVEN]: value });

// A fake OpenCode context: `sessions` maps an id to what session.get gives, to an Error it throws, or to a function
// whose result it gives on each read (an id it does not hold reads as a root session in SESSION_DIR). A session object
// with no `id` of its own is given with the id asked for, as OpenCode 2.4.1's Session.Info always carries one;
// `asGiven(value)` gives value as it is. `app` is 2.4.0's { name, version, channel }; `reads` lists the ids it was
// asked for, and `hooks` each registration by its name.
// `toolList` is the registry's tool list, `tool.list()`: by default one with no tool a Code Mode flag registers, and none
// at all when it is null.
function fakeContext({ sessions = {}, app, location = { directory: OWN_DIR }, toolHook, shellHook, sessionHook, messages = {}, synthetic, subscribe,
  toolList = async () => [{ name: 'shell' }, { name: 'execute' }, { name: 'interrupt', options: { namespace: 'opencode.session' } }] } = {}) {
  const hooks = {};
  const reads = [];
  const synthetics = [];
  const keep = (name, callback) => { hooks[name] = callback; };
  return {
    ...(app === undefined ? {} : { app }),
    location,
    tool: { hook: toolHook ?? keep, ...(toolList === null ? {} : { list: toolList }) },
    shell: { hook: shellHook ?? keep },
    event: { subscribe: subscribe ?? (() => ({ async *[Symbol.asyncIterator]() {} })) },
    session: {
      list: async () => ({ data: [], cursor: {} }),
      // `sessionHook` is asked first for each session hook, and what it throws or rejects with refuses that one.
      hook: async (name, callback) => { await sessionHook?.(name); keep(name, callback); },
      // `messages` maps an id to what session.context gives, an Error it throws, or a function whose result it gives.
      context: async ({ sessionID }) => {
        const entry = messages[sessionID];
        const value = typeof entry === 'function' ? await entry() : entry;
        if (value instanceof Error) throw value;
        return value ?? [];
      },
      synthetic: synthetic ?? (async (input) => { synthetics.push(input); return { id: `syn_${synthetics.length}` }; }),
      get: async ({ sessionID }) => {
        reads.push(sessionID);
        const entry = sessions[sessionID];
        const session = typeof entry === 'function' ? await entry() : entry;
        if (session instanceof Error) throw session;
        if (!Object.hasOwn(sessions, sessionID)) return { id: sessionID, location: { directory: SESSION_DIR } };
        if (typeof session === 'object' && session !== null && Object.hasOwn(session, AS_GIVEN)) return session[AS_GIVEN];
        const plain = typeof session === 'object' && session !== null && !Array.isArray(session) && !Object.hasOwn(session, 'id');
        return plain ? { id: sessionID, ...session } : session;
      },
    },
    hooks,
    reads,
    synthetics,
  };
}

// The execute.after event of a shell call, as @opencode/plugin@2.4.0 types it.
const shellEvent = (fields = {}) => ({
  tool: 'shell',
  sessionID: 'ses_root',
  id: 'call_1',
  input: { command: 'gh pr create --draft', workdir: PROJECT_DIR },
  status: 'completed',
  result: { output: { output: 'https://github.com/acme/widgets/pull/12\n', exitCode: 0 }, content: [], metadata: { status: 'completed' } },
  ...fields,
});

// A route list written to `name` under ROOT, for the `routes` seam: the routes as JSON, or `text` as it is.
const routesFile = (name, routes) => {
  const file = path.join(ROOT, name);
  writeFileSync(file, typeof routes === 'string' ? routes : JSON.stringify(routes));
  return file;
};
// A scripts folder holding `names`, empty files, for routes that name scripts of their own.
const scriptsFolder = (name, names) => {
  const dir = path.join(ROOT, name);
  mkdirSync(dir, { recursive: true });
  for (const each of names) writeFileSync(path.join(dir, each), '');
  return dir;
};
const bashRoute = (script, fields = {}) => ({ event: 'PostToolUse', matcher: '^(?:Bash)$', script, args: [], timeoutMs: 5000, ...fields });

// A blocking route, as a PreToolUse route on execute.before would be: EVENTS names none in this version, so the tests set
// the bridge up with the `events` seam.
const HOOK_BASH = path.join(PLUGIN, 'scripts/hook-bash.mjs');
const BLOCKING = Object.freeze({ PreToolUse: 'execute.before' });
const preRoute = (fields = {}) => ({ event: 'PreToolUse', matcher: '^(?:Bash)$', script: 'hook-bash.mjs', args: [], timeoutMs: 5000, ...fields });
const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const MERGE = `gh pr merge 7 --squash --match-head-commit ${SHA}`;
// The execute.before event of a shell call: no status and no result, since the call has not run.
const beforeEvent = (fields = {}) => ({ tool: 'shell', sessionID: 'ses_main', id: 'call_b', input: { command: MERGE }, ...fields });

// The tool events of EVENTS alone, which the tests of the tool routes set the bridge up with, so no session start runs
// before their calls; the start's own tests use EVENTS.
const AFTER_ONLY = Object.freeze(Object.fromEntries(Object.entries(EVENTS).filter(([, hook]) => hook.startsWith('execute.'))));

// The bridge set up on a fake context and spawn, with the tool events alone unless `events` says otherwise: `fire(event)`
// runs its execute.after callback.
async function bridge({ context = fakeContext(), spawn = fakeSpawn(), env = ENV, events = AFTER_ONLY, ...seams } = {}) {
  // Setup answers this setup's guard registration, the word install.mjs keys its delivered skill text on. Which of the
  // two it is turns on what each case routes and refuses, so here it is only held to being one of them, never to
  // nothing: the word's own meaning is pinned in test/guard-receipt-bridge.test.mjs, against the trace line that
  // carries the same fact, and test/configured-merge.test.mjs holds what each answer is delivered.
  const registration = await setup(context, { spawn: spawn.spawn, env, node: '/opt/node22/bin/node', events, ...seams });
  assert.ok(['registered', 'unregistered'].includes(registration), `setup answered ${JSON.stringify(registration)}`);
  const fire = (event) => context.hooks['execute.after'](event);
  return { context, calls: spawn.calls, fire, registration };
}

const sent = (call) => JSON.parse(call.stdin);
const APP = Object.freeze({ name: 'opencode', version: '2.4.0', channel: 'latest' });
const ENOENT = () => Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' });
// Every trace line but the setup's one `receipt` line, which says whether this setup published what a guard receipt is
// read against: test/guard-receipt-bridge.test.mjs holds that line, its three statuses, and what each publishes, so the
// assertions here stay about the routes and the runs.
const traceLines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter(({ step }) => step !== 'receipt') : []);

test('only registered guards add callbacks to the nonblocking events', () => {
  assert.deepEqual(GUARDS, [{ event: 'Stop', script: 'hook-stop.mjs', fixture: 'stop' },
    { event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' }]);
  // Both default blocking routes run on one callback, and no tool call reaches it: that is why child idle is here and
  // the six tool routes of SESSION_GUARDS are not. A row added to GUARDS on another callback fails this.
  assert.deepEqual([...new Set(GUARDS.map((row) => OPENCODE_HOOKS[row.event]))], ['experimental.idle']);
  assert.deepEqual([...new Set(SESSION_GUARDS.filter((row) => !GUARDS.includes(row)).map((row) => OPENCODE_HOOKS[row.event]))], ['execute.before']);
  assert.deepEqual(EVENTS, { SessionStart: 'context', SubagentStart: 'context', PostToolUse: 'execute.after', Stop: 'experimental.idle', SubagentStop: 'experimental.idle', SessionEnd: 'session.deleted' });
  assert.deepEqual(eventsFor([]), Object.fromEntries(Object.entries(OPENCODE_HOOKS).filter(([event]) => !canBlock(event))), 'hook-result is the one source');
  for (const event of ['PreToolUse', 'UserPromptSubmit', 'PreCompact']) {
    assert.ok(Object.hasOwn(OPENCODE_HOOKS, event) && !Object.hasOwn(EVENTS, event), `${event} has a hook and stays unrouted`);
  }
  assert.ok(Object.isFrozen(EVENTS) && Object.isFrozen(OPENCODE_HOOKS));
  assert.deepEqual(Object.keys(OPENCODE_HOOKS).filter((event) => !Object.hasOwn(HOOKS, event)), [], 'each event of HOOKS is a hooks.json event');
});

test('registering Bash alone excludes the wildcard agent guard on the same before callback', async () => {
  const guards = [{ event: 'PreToolUse', script: 'hook-bash.mjs', fixture: 'bash' }];
  const context = fakeContext();
  const spawn = fakeSpawn();
  const routes = GENERATED.filter((route) => route.event === 'PreToolUse');
  assert.ok(routes.some((route) => route.matcher === '*'));
  await setup(context, { spawn: spawn.spawn, env: ENV, node: '/opt/node22/bin/node', guards,
    routes: routesFile('only-bash.json', routes) });
  await context.hooks['execute.before'](beforeEvent());
  assert.deepEqual(spawn.calls.map((call) => call.args[0]), [HOOK_BASH]);
  assert.equal(admits(preRoute(), guards), true);
  assert.equal(admits(preRoute({ event: 'Stop' }), guards), false);
  assert.equal(admits(preRoute()), false);
});

test('a completed shell call runs hook-bash-post.mjs alone of the generated routes', async () => {
  assert.deepEqual(selectRoutes(GENERATED, EVENTS, 'execute.after', 'Bash').map((route) => route.script), ['hook-bash-post.mjs']);
  const { context, calls, fire } = await bridge();
  assert.deepEqual(Object.keys(context.hooks).sort(), ['create.before', 'execute.after']);
  await fire(shellEvent());
  assert.deepEqual(calls.map((call) => call.args), [[HOOK]]);
});

test('selectRoutes takes the routes of the hook`s events whose matcher fires on the name, in order, and none for a null name', () => {
  const routes = [
    { event: 'PostToolUse', matcher: '*', script: 'all.mjs' },
    { event: 'PostToolUse', matcher: '^(?:Bash|Edit)$', script: 'bash.mjs' },
    { event: 'PostToolUse', matcher: '^(?:Bas)$', script: 'prefix.mjs' },
    { event: 'PostToolUse', matcher: 'ash.*', script: 'pattern.mjs' },
    { event: 'PostToolUse', matcher: null, script: 'none.mjs' },
    { event: 'PostToolUse', matcher: '(', script: 'broken.mjs' },
    { event: 'PreToolUse', matcher: '*', script: 'pre.mjs' },
    { event: 'toString', matcher: '*', script: 'proto.mjs' },
  ];
  const scripts = (hook, name, events = EVENTS) => selectRoutes(routes, events, hook, name).map((route) => route.script);
  assert.deepEqual(scripts('execute.after', 'Bash'), ['all.mjs', 'bash.mjs', 'pattern.mjs'], 'a pattern matches anywhere in the name');
  assert.deepEqual(scripts('execute.after', 'bash'), ['all.mjs', 'pattern.mjs'], 'a list of names is case-sensitive');
  assert.deepEqual(scripts('execute.before', 'Bash'), []);
  assert.deepEqual(scripts('execute.before', 'Bash', { PreToolUse: 'execute.before' }), ['pre.mjs']);
  assert.deepEqual(scripts('execute.after', null), []);
  assert.deepEqual(selectRoutes(null, EVENTS, 'execute.after', 'Bash'), []);
});

test('before execution an unidentified tool is refused even without a matching route or caller identity', async () => {
  const { context, calls } = await bridge({ events: BLOCKING, routes: routesFile('unknown-before.json', [preRoute()]) });
  for (const tool of ['linear_save_issue', 'opencode_models', 'frobnicate', null]) {
    for (const sessionID of ['ses_main', undefined]) {
      await assert.rejects(context.hooks['execute.before'](beforeEvent({ tool, sessionID })), /cannot identify this OpenCode tool/u);
    }
  }
  assert.equal(calls.length, 0);
});

// OpenCode's own session and worktree tools, as OpenCode 2.7.0 names them in code mode (scripts/opencode-codemode-proof.mjs
// and the registry reading in test/opencode-names.test.mjs): each is refused by name, with the guarded way to do its
// job, whoever calls it, before any route runs, a `*` one included; only its own name and info together identify it.
test('before execution OpenCode`s session and worktree tools are refused by name, with the guarded way to do each', async () => {
  const trace = path.join(ROOT, 'trace-own-tools.jsonl');
  const { context, calls } = await bridge({ events: BLOCKING, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace },
    routes: routesFile('own-before.json', [preRoute({ matcher: '*', script: 'hook-agent-gates.mjs' })]) });
  const own = (namespace, name) => ({ tool: `${namespace.replace('.', '_')}_${name}`, info: { name, options: { namespace } } });
  const expected = [
    [own('opencode.session', 'create'), /`opencode_session_create`.*reserved for the Human.*aidrian handoff continue/u],
    [own('opencode.session', 'prompt'), /`opencode_session_prompt` where session guards are on: prompting another session is reserved for the Human, who types the message into that session\.$/u],
    [own('opencode.session', 'interrupt'), /`opencode_session_interrupt`.*reserved for the Human/u],
    [own('opencode.session', 'rename'), /`opencode_session_rename`.*reserved for the Human/u],
    [own('opencode.session', 'read'), /`opencode_session_read`.*reserved for the Human/u],
    [own('opencode.session', 'search'), /`opencode_session_search`.*reserved for the Human/u],
    [own('opencode', 'worktree_create'), /`opencode_worktree_create`.*aidrian worktree new/u],
    [own('opencode', 'worktree_list'), /`opencode_worktree_list`.*git worktree list/u],
    [own('opencode', 'worktree_remove'), /`opencode_worktree_remove`.*`aidrian worktree cleanup plan --only <path>`, then `aidrian worktree cleanup execute --only <path>`, following the worktree-cleanup skill/u],
  ];
  for (const [fields, reason] of expected) {
    for (const sessionID of ['ses_main', undefined]) {
      for (const codemode of [true, false]) {
        await assert.rejects(context.hooks['execute.before'](beforeEvent({ ...fields, sessionID, codemode, input: {} })), reason, fields.tool);
      }
    }
  }
  assert.equal(calls.length, 0, 'no route ran for any of them');
  const refused = traceLines(trace).filter((line) => line.step === 'refuse').map((line) => line.status);
  assert.deepEqual(refused, Array(expected.length * 4).fill('reserved'));
  // The name alone, the info of another tool, or an unlisted tool of the same namespace identifies none of them.
  for (const fields of [{ tool: 'opencode_session_create' }, { tool: 'opencode_session_create', info: { name: 'prompt', options: { namespace: 'opencode.session' } } },
    { tool: 'opencode_worktree_list', info: { name: 'worktree_list', options: { namespace: 'opencode.session' } } }, own('opencode', 'models')]) {
    await assert.rejects(context.hooks['execute.before'](beforeEvent({ ...fields, codemode: true, input: {} })), /cannot identify this OpenCode tool/u, JSON.stringify(fields));
  }
  assert.equal(calls.length, 0);
});

// What OpenCode 2.7.0 hands execute.before for Code Mode's own `execute` (scripts/opencode-codemode-proof.mjs).
const WRAPPER_INFO = Object.freeze({ name: 'execute', description: 'Run JavaScript', options: {} });
const wrapperEvent = (fields = {}) => beforeEvent({ tool: 'execute', codemode: false, info: WRAPPER_INFO, input: { code: 'return "x"' }, ...fields });

// Code Mode's `execute` does no job of its own: each tool its program calls reaches execute.before itself, in code mode,
// and is judged there (scripts/opencode-codemode-proof.mjs). So the wrapper runs no route, a `*` one included, while
// anything that only spells its name stays an unidentified tool: no info, another tool's, a namespace, or code mode.
test('before execution, with no Code Mode flag on, the wrapper runs no route, and a call that only spells its name is refused', async () => {
  const trace = path.join(ROOT, 'trace-wrapper-before.jsonl');
  const { context, calls } = await bridge({ events: BLOCKING, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace },
    routes: routesFile('wrapper-before.json', [preRoute({ matcher: '*', script: 'hook-agent-gates.mjs' })]) });
  const fire = (fields) => context.hooks['execute.before'](wrapperEvent(fields));
  for (const fields of [{}, { codemode: undefined }, { info: { name: 'execute' } }, { sessionID: undefined }]) await fire(fields);
  assert.equal(calls.length, 0, 'the wrapper sent nothing to any route');
  assert.deepEqual(traceLines(trace).filter((line) => line.step !== 'setup').map(({ step, status }) => [step, status]),
    Array(4).fill(['skip', 'wrapper']));
  const shellInfo = { name: 'shell', description: 'Run a shell command', options: {} };
  for (const fields of [{ info: undefined }, { info: null }, { info: {} }, { info: shellInfo }, { info: { name: 'Execute', options: {} } },
    { codemode: true }, { info: { name: 'execute', options: { namespace: 'srv' } } }]) {
    await assert.rejects(fire(fields), /cannot identify this OpenCode tool/u, JSON.stringify(fields));
  }
  // A native call another plugin renamed to `execute` keeps its own info, so it is refused rather than skipped.
  await assert.rejects(context.hooks['execute.before'](beforeEvent({ tool: 'execute', info: shellInfo })), /cannot identify this OpenCode tool/u);
  assert.equal(calls.length, 0);
});

// The wrapper runs only while the registry shows no Code Mode flag that gives a program calls no hook sees: agent(),
// agent.start() and llm() behind `codemode_agents`, which registers `structured_output`, and the rest of the runtime
// behind `full_codemode`, which registers `cancel`. A list that cannot be read is read as both on.
test('the Code Mode wrapper is refused while the registry shows codemode_agents or full_codemode on, or cannot be read', async (t) => {
  const tools = (...extra) => async () => [{ name: 'shell' }, { name: 'execute' }, ...extra];
  const cases = [
    [tools({ name: 'structured_output', options: { codemode: false } }), CODEMODE_FLAG_REFUSAL(['codemode_agents'])],
    [tools({ name: 'cancel', options: {} }), CODEMODE_FLAG_REFUSAL(['full_codemode'])],
    [tools({ name: 'cancel' }, { name: 'structured_output' }), CODEMODE_FLAG_REFUSAL(['codemode_agents', 'full_codemode'])],
    [async () => { throw new Error('registry gone'); }, CODEMODE_UNREAD_REFUSAL],
    [() => { throw new Error('registry gone'); }, CODEMODE_UNREAD_REFUSAL],
    [async () => ({ tools: [] }), CODEMODE_UNREAD_REFUSAL],
    [async () => [null], CODEMODE_UNREAD_REFUSAL],
    [null, CODEMODE_UNREAD_REFUSAL],
  ];
  for (const [toolList, message] of cases) {
    const trace = path.join(ROOT, `trace-wrapper-flags-${cases.findIndex(([list]) => list === toolList)}.jsonl`);
    const { context, calls } = await bridge({ context: fakeContext({ toolList }), events: BLOCKING, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace },
      routes: routesFile('wrapper-flags.json', [preRoute({ matcher: '*', script: 'hook-agent-gates.mjs' })]) });
    await assert.rejects(context.hooks['execute.before'](wrapperEvent()), { message }, message);
    assert.equal(calls.length, 0);
    assert.deepEqual(traceLines(trace).filter((line) => line.step === 'refuse').map(({ status }) => status), ['codemode']);
  }
  // An MCP server's own tool that shares a flag tool's name is no sign of the flag, and the wrapper runs.
  const mcp = await bridge({ context: fakeContext({ toolList: tools({ name: 'structured_output', options: { namespace: 'srv' } }) }), events: BLOCKING,
    routes: routesFile('wrapper-flags-mcp.json', [preRoute()]) });
  await mcp.context.hooks['execute.before'](wrapperEvent());
  // A list that never answers is read as unreadable once its wait is up.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hung = await bridge({ context: fakeContext({ toolList: () => new Promise(() => {}) }), events: BLOCKING,
    routes: routesFile('wrapper-flags-hung.json', [preRoute()]) });
  const waiting = assert.rejects(hung.context.hooks['execute.before'](wrapperEvent()), { message: CODEMODE_UNREAD_REFUSAL });
  for (let tick = 0; tick < 20; tick += 1) { await settle(); t.mock.timers.tick(500); }
  await waiting;
});

// Another plugin's tool transform can take a flag's tool out of the registry's list while the flag stays on, so the list
// is one source of three: OPENCODE_FLAGS in the service's environment and the config documents read at setup count too.
test('the Code Mode wrapper is refused when the list lacks the flag`s tool but the environment or a config turns the flag on', async () => {
  const route = () => routesFile('wrapper-sources.json', [preRoute({ matcher: '*', script: 'hook-agent-gates.mjs' })]);
  const fireWith = async (env, toolList) => {
    const { context, calls } = await bridge({ context: fakeContext(toolList ? { toolList } : {}), events: BLOCKING, env, routes: route() });
    const result = context.hooks['execute.before'](wrapperEvent());
    return { result, calls };
  };
  for (const [flags, expected] of [['codemode_agents', ['codemode_agents']], ['full_codemode', ['full_codemode']],
    [' all ', ['codemode_agents', 'full_codemode']], ['all,-full_codemode', ['codemode_agents']], ['todo,codemode_agents,-codemode_agents,full_codemode', ['full_codemode']]]) {
    const { result, calls } = await fireWith({ ...ENV, OPENCODE_FLAGS: flags });
    await assert.rejects(result, { message: CODEMODE_FLAG_REFUSAL(expected) }, flags);
    assert.equal(calls.length, 0);
  }
  // The list and the environment together: each names one flag, and the refusal names both.
  const both = await fireWith({ ...ENV, OPENCODE_FLAGS: 'full_codemode' }, async () => [{ name: 'execute' }, { name: 'structured_output' }]);
  await assert.rejects(both.result, { message: CODEMODE_FLAG_REFUSAL(['codemode_agents', 'full_codemode']) });
  // A flag turned off in the environment, or another flag only, leaves the wrapper running.
  for (const flags of ['', '-codemode_agents,-full_codemode', 'all,-codemode_agents,-full_codemode', 'todo,model_speeds']) {
    await (await fireWith({ ...ENV, OPENCODE_FLAGS: flags })).result;
  }
  // A config document's experimental flags, read at setup from the global config.
  const home = realpathSync(mkdtempSync(path.join(ROOT, 'flag-home-')));
  const write = (experimental) => {
    mkdirSync(path.join(home, '.config/opencode'), { recursive: true });
    writeFileSync(path.join(home, '.config/opencode/opencode.json'), typeof experimental === 'string' ? experimental : JSON.stringify({ experimental }));
  };
  const homeEnv = { ...ENV, HOME: home };
  for (const [experimental, expected] of [[{ codemode_agents: true }, ['codemode_agents']], [{ all_flags: true }, ['codemode_agents', 'full_codemode']],
    [{ all_flags: true, codemode_agents: false }, ['full_codemode']]]) {
    write(experimental);
    await assert.rejects((await fireWith(homeEnv)).result, { message: CODEMODE_FLAG_REFUSAL(expected) }, JSON.stringify(experimental));
  }
  await assert.rejects((await fireWith({ ...ENV, OPENCODE_CONFIG_CONTENT: '{"experimental":{"full_codemode":true}}' })).result,
    { message: CODEMODE_FLAG_REFUSAL(['full_codemode']) }, 'the inline config document');
  write('{ "experimental": ');
  await assert.rejects((await fireWith(homeEnv)).result, { message: CODEMODE_CONFIG_REFUSAL }, 'a config document it cannot read');
  write({ codemode_agents: false, video_generate: true });
  await (await fireWith(homeEnv)).result;
});

test('after a call the Code Mode wrapper is skipped without a read of the registry', async () => {
  let read = 0;
  const { calls, fire } = await bridge({ context: fakeContext({ toolList: async () => { read += 1; return [{ name: 'structured_output' }]; } }) });
  await fire(shellEvent({ tool: 'execute', info: WRAPPER_INFO, input: { code: 'return 1' } }));
  assert.deepEqual([calls.length, read], [0, 0]);
});

test('a direct MCP tool sharing the move spelling reaches its own permission route', async () => {
  const route = preRoute({ matcher: '^mcp__opencode_session__move$', script: 'hook-agent-gates.mjs' });
  const { context, calls } = await bridge({ events: BLOCKING, routes: routesFile('move-mcp.json', [route]) });
  await context.hooks['execute.before'](beforeEvent({ tool: 'opencode_session_move', codemode: false,
    info: { name: 'move', options: { namespace: 'opencode_session' } }, input: {} }));
  assert.equal(calls.length, 1);
});

test('direct moves require a verified caller and destination and still lack permission', async () => {
  const context = fakeContext({ sessions: { ses_lost: new Error('gone'), ses_wrong: { id: 'ses_other' } } });
  const { calls } = await bridge({ context, events: BLOCKING, routes: routesFile('move-before.json', [preRoute()]) });
  const move = (fields) => context.hooks['execute.before'](beforeEvent({
    tool: 'opencode_session_move', codemode: true, info: { name: 'move', options: { namespace: 'opencode.session' } },
    input: { directory: '.' }, ...fields,
  }));
  for (const sessionID of ['ses_lost', 'ses_wrong', undefined]) {
    await assert.rejects(move({ sessionID }), /cannot verify a move of the calling session/u);
  }
  await assert.rejects(move({ input: { sessionID: 'ses_other', directory: '.' } }), /cannot verify a move/u);
  await assert.rejects(move({ input: { directory: 'missing' } }), /cannot resolve the session move destination/u);
  await assert.rejects(move({ codemode: false }), /cannot identify a native OpenCode session move/u);
  await assert.rejects(move({}), /cannot check all permissions/u);
  assert.equal(context.reads.includes('ses_other'), false);
  assert.equal(calls.length, 0);
});

test('a call whose tool name the leaf cannot read spawns nothing, and the trace counts it unguarded', async () => {
  const trace = path.join(ROOT, 'trace-unguarded.jsonl');
  const { calls, fire } = await bridge({ env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  await fire(shellEvent({ tool: 'linear_save_issue', input: { title: 'x' } }));
  await fire(shellEvent({ tool: 'execute', info: { name: 'execute', options: {} }, input: {} }));
  await fire(shellEvent({ tool: 'opencode_models', input: {} }));
  assert.equal(calls.length, 0);
  assert.deepEqual(traceLines(trace).map(({ at, ...rest }) => rest), [
    { step: 'setup', status: 1 }, { step: 'skip', status: 'unguarded', count: 1 },
    { step: 'skip', status: 'wrapper' }, { step: 'skip', status: 'unguarded', count: 2 },
  ], 'the Code Mode wrapper is no unguarded call: the calls its program makes are each their own');
});

test('two matching routes start together, each under its own timeout from its spawn: the one that outlives it is killed', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const trace = path.join(ROOT, 'trace-parallel.jsonl');
  const scripts = scriptsFolder('parallel-scripts', ['hook-slow.mjs', 'hook-fast.mjs']);
  const routes = routesFile('parallel.json', [bashRoute('hook-slow.mjs', { timeoutMs: 1000, args: ['--subagent'] }), bashRoute('hook-fast.mjs', { timeoutMs: 3000 })]);
  const spawn = fakeSpawn(() => {});
  const { fire } = await bridge({ spawn, scripts, routes, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  let resolved = false;
  const running = fire(shellEvent()).then(() => { resolved = true; });
  while (spawn.calls.length < 2) await settle();
  assert.deepEqual(spawn.calls.map((call) => call.args), [[path.join(scripts, 'hook-slow.mjs'), '--subagent'], [path.join(scripts, 'hook-fast.mjs')]], 'both started, the flags as given');
  assert.deepEqual(spawn.calls.map((call) => sent(call).hook_event_name), ['PostToolUse', 'PostToolUse']);
  t.mock.timers.tick(999);
  await settle();
  assert.deepEqual(spawn.calls.map((call) => call.killed), [[], []]);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(spawn.calls.map((call) => call.killed), [['SIGKILL'], []], 'the slow one killed at its own 1000 ms');
  assert.equal(resolved, false, 'the callback waits for the other');
  t.mock.timers.tick(1500);
  await settle();
  assert.deepEqual(spawn.calls[1].killed, []);
  spawn.calls[1].child.emit('close', 0, null);
  await running;
  assert.deepEqual(traceLines(trace).map(({ step, script, status }) => [step, script, status]), [
    ['setup', undefined, 1], ['run', 'hook-slow.mjs', 'timeout'], ['run', 'hook-fast.mjs', 0],
  ]);
});

test('the session reads that outlast a route`s timeout still spawn it, and each script then has its own from its spawn', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scripts = scriptsFolder('deadline-scripts', ['hook-one.mjs', 'hook-three.mjs']);
  const routes = routesFile('deadline.json', [bashRoute('hook-one.mjs', { timeoutMs: 1000 }), bashRoute('hook-three.mjs', { timeoutMs: 3000 })]);
  const slow = () => new Promise((resolve) => setTimeout(() => resolve({}), 1500));
  const context = fakeContext({ sessions: { ses_slow: slow } });
  const spawn = fakeSpawn(() => {});
  const { fire } = await bridge({ context, spawn, scripts, routes });
  const running = fire(shellEvent({ sessionID: 'ses_slow' }));
  while (context.reads.length === 0) await settle();
  t.mock.timers.tick(1500);
  while (spawn.calls.length < 2) await settle();
  t.mock.timers.tick(999);
  await settle();
  assert.deepEqual(spawn.calls.map((call) => call.killed), [[], []], 'reads past the shorter timeout still spawn both, and do not count against it');
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(spawn.calls.map((call) => call.killed), [['SIGKILL'], []]);
  t.mock.timers.tick(2000);
  await running;
  assert.deepEqual(spawn.calls.map((call) => call.killed), [['SIGKILL'], ['SIGKILL']]);
});

test('a route list that is missing, no JSON, or no list registers no tool hook, keeps the PATH hook and the notices` hooks, and is traced', async () => {
  const cases = { missing: path.join(ROOT, 'no-routes.json'), garbage: routesFile('garbage.json', '{ not json'), object: routesFile('object.json', { PostToolUse: [] }) };
  for (const [name, routes] of Object.entries(cases)) {
    const trace = path.join(ROOT, `trace-routes-${name}.jsonl`);
    const context = fakeContext();
    // No route list is no guards, so the registration it answers with is the refusing one.
    assert.equal(await setup(context, { spawn: fakeSpawn().spawn, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace }, routes }), 'unregistered', name);
    assert.deepEqual(Object.keys(context.hooks), ['create.before', 'context', 'compaction'], name);
    assert.deepEqual(traceLines(trace).map(({ step, status }) => [step, status]), [['skip', 'routes'], ['setup', 2]], name);
  }
  const notices = [];
  await setup(fakeContext(), { spawn: fakeSpawn().spawn, env: ENV, routes: cases.garbage, notices });
  assert.deepEqual(notices, ['aidrian could not read its route list, routes.generated.json, so no aidrian hook runs in this session.']);
});

test('a generated route the bridge cannot spawn as it is, such as one whose flag is no literal --flag, is left out', async () => {
  const scripts = scriptsFolder('odd-scripts', ['hook-ok.mjs']);
  const odd = [
    bashRoute('hook-ok.mjs', { args: ['; rm -rf /'] }), bashRoute('hook-ok.mjs', { args: '--x' }), bashRoute('../hook-ok.mjs'),
    bashRoute('hook-ok.mjs', { timeoutMs: 0 }), bashRoute('hook-ok.mjs', { timeoutMs: 1.5 }), bashRoute('hook-ok.mjs', { matcher: 7 }), null, 'hook-ok.mjs',
  ];
  const { context } = await bridge({ scripts, routes: routesFile('odd.json', odd) });
  assert.deepEqual(Object.keys(context.hooks), ['create.before']);
  const kept = await bridge({ scripts, routes: routesFile('odd-kept.json', [...odd, bashRoute('hook-ok.mjs', { args: ['--subagent'] })]) });
  await kept.fire(shellEvent());
  assert.deepEqual(kept.calls.map((call) => call.args), [[path.join(scripts, 'hook-ok.mjs'), '--subagent']], 'the one usable route alone runs');
});

test('a completed shell call spawns node once with the hook`s absolute path and the standard envelope on stdin', async () => {
  const { calls, fire } = await bridge({ context: fakeContext({ app: APP }) });
  const event = shellEvent();
  assert.equal(await fire(event), undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].program, '/opt/node22/bin/node');
  assert.deepEqual(calls[0].args, [HOOK]);
  assert.deepEqual(sent(calls[0]), {
    hook_event_name: 'PostToolUse', opencode: { version: '2.4.0', info: {} }, session_id: 'ses_root', cwd: PROJECT_DIR,
    tool_name: 'shell', tool_input: event.input, tool_response: event.result, tool_use_id: 'call_1',
  });
});

test('a call of another tool, an errored or stopped call, and a call with no string command spawn nothing', async () => {
  const { calls, fire } = await bridge();
  await fire(shellEvent({ tool: 'execute' }));
  await fire(shellEvent({ tool: 'read' }));
  await fire(shellEvent({ status: 'error' }));
  await fire(shellEvent({ status: 'running' }));
  await fire(shellEvent({ input: { command: ['gh', 'pr', 'create'], workdir: PROJECT_DIR } }));
  await fire(shellEvent({ input: null }));
  await fire(shellEvent({ sessionID: 42 }));
  await fire(shellEvent({ sessionID: undefined }));
  await fire(null);
  assert.equal(calls.length, 0);
});

test('the spawn is pinned: one argument, cwd env stdio and no shell, env as given, the command on stdin alone', async () => {
  const nasty = `it's "a" $HOME; rm -rf /tmp/x\n$(whoami) \`id\``;
  const dir = path.join(ROOT, `q'u "o" $t;e\nd`);
  mkdirSync(dir, { recursive: true });
  const env = { ...ENV, AIDRIAN_NODE: '/ignored/by/the/seam' };
  const given = { ...env };
  const { calls, fire } = await bridge({ env });
  await fire(shellEvent({ input: { command: `gh pr create --title ${nasty}`, workdir: dir }, result: { output: { output: nasty, exitCode: 0 } } }));
  const [call] = calls;
  assert.equal(call.program, '/opt/node22/bin/node');
  assert.deepEqual(call.args, [HOOK]);
  assert.deepEqual(Object.keys(call.options).sort(), ['cwd', 'env', 'stdio']);
  assert.equal(call.options.cwd, SESSION_DIR, 'spawned in the session`s folder');
  assert.equal(sent(call).cwd, dir, 'the payload names the folder the call ran in');
  // A filtered copy, not the object itself: the bridge builds the guards' environment without any guard variable the
  // service inherited, so a setup that published nothing writes no record off a value handed down to it
  // (test/guard-receipt-bridge.test.mjs). Everything else of the service's environment is passed through untouched.
  assert.notEqual(call.options.env, env, 'the guards are run with the service object itself, so an inherited identifier survives');
  assert.deepEqual(call.options.env, given, 'no key added to the environment');
  assert.deepEqual(Object.keys(call.options.env).sort(), Object.keys(given).sort(), 'and none removed that the service set');
  assert.deepEqual(call.options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.ok(call.stdin.includes(JSON.stringify(nasty).slice(1, -1)));
  assert.equal(sent(call).tool_input.command, `gh pr create --title ${nasty}`);
  for (const value of [...call.args, ...Object.values(call.options.env)]) assert.ok(!value.includes('rm -rf') && !value.includes('whoami'), value);
});

// A folder holding an executable `node`, and a folder holding one that is not executable.
const nodeFolder = (name, mode = 0o755) => {
  const dir = path.join(ROOT, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'node'), '#!/bin/sh\n');
  chmodSync(path.join(dir, 'node'), mode);
  return dir;
};

test('the node program is resolved at setup to an absolute file: AIDRIAN_NODE, this process`s Node, or node on an absolute PATH entry', async () => {
  const onPath = nodeFolder('node-on-path');
  const unrunnable = nodeFolder('node-unrunnable', 0o644);
  const own = path.join(onPath, 'node');
  const bun = '/opt/opencode/bin/bun';
  const cases = [
    [{ AIDRIAN_NODE: own, PATH: '' }, bun, own],
    [{ PATH: '' }, process.execPath, process.execPath],
    [{ PATH: ['relative/bin', unrunnable, onPath].join(path.delimiter) }, bun, own],
    [{ AIDRIAN_NODE: 'bin/node', PATH: onPath }, bun, own],
    [{ AIDRIAN_NODE: path.join(ROOT, 'no-such-node'), PATH: onPath }, bun, own],
    [{ PATH: `relative/bin${path.delimiter}${unrunnable}` }, bun, null],
    [{}, bun, null],
  ];
  for (const [env, execPath, program] of cases) assert.equal(nodeOf(env, execPath), program, JSON.stringify(env));
  const spawn = fakeSpawn();
  const context = fakeContext();
  await setup(context, { spawn: spawn.spawn, env: { ...ENV, AIDRIAN_NODE: own }, events: AFTER_ONLY });
  await context.hooks['execute.after'](shellEvent());
  assert.equal(spawn.calls[0].program, own, 'the seam left out, setup resolves it');
});

test('with no Node found, setup registers no route hook, traces off once, and gives the session its one notice on every request', async () => {
  const trace = path.join(ROOT, 'trace-no-node.jsonl');
  const notices = [];
  const context = fakeContext();
  await setup(context, { spawn: fakeSpawn().spawn, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace }, node: null, notices });
  assert.deepEqual(Object.keys(context.hooks), ['create.before', 'context', 'compaction'], 'the PATH hook and the notices` hooks still register');
  assert.deepEqual(traceLines(trace).map(({ at, ...rest }) => rest), [{ step: 'off', status: 'node' }, { step: 'setup', status: 2 }]);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /no Node program .* so no aidrian hook runs in this session/u);
  for (const hook of ['context', 'compaction']) {
    const request = { sessionID: 'ses_main', system: [{ type: 'text', text: 'OpenCode' }], messages: [] };
    assert.equal(await context.hooks[hook](request), undefined);
    assert.deepEqual(request.system, [{ type: 'text', text: 'OpenCode' }, { type: 'text', text: notices[0], metadata: { aidrian: 'notice' } }], hook);
  }
  assert.deepEqual(context.reads, [], 'no start, so no session read');
});

test('once the installed copy`s bin/ folder is removed under a running setup, every request carries one notice naming the folder, the unavailable command, and the way back, until it is restored', async () => {
  const bin = path.join(ROOT, 'evicted-copy', 'bin');
  mkdirSync(bin, { recursive: true });
  const context = fakeContext();
  await setup(context, { spawn: fakeSpawn().spawn, env: ENV, node: null, bin });
  const systemOf = async (hook) => {
    const request = { sessionID: 'ses_main', system: [{ type: 'text', text: 'OpenCode' }], messages: [] };
    await context.hooks[hook](request);
    return request.system.slice(1).map((part) => part.text).join('\n');
  };
  assert.doesNotMatch(await systemOf('context'), /gone from disk/u, 'no such notice while the folder is there');
  rmSync(path.dirname(bin), { recursive: true });
  for (const hook of ['context', 'compaction']) {
    const text = await systemOf(hook);
    assert.ok(text.includes(`installed bin/ folder is gone from disk (${bin})`), hook);
    assert.match(text, /This session's own aidrian command is unavailable, so a bare aidrian may run another copy on the PATH\./u, hook);
    assert.match(text, /exact path.*opencode service restart/su);
    assert.doesNotMatch(text, /hooks|references\/|steps\/|unverified|cache cleaner/u, `${hook}: the notice claims nothing the bridge did not check`);
    assert.match(text, /vendors the plugin runs \.\/plugins\/aidrian\/bin\/aidrian for the command alone, unless session guards are on, their blocking route \(execute\.before\) registered, and their scripts are gone too, which then refuse it\./u,
      `${hook}: the vendored copy is offered with the one condition that refuses it`);
  }
  mkdirSync(bin, { recursive: true });
  assert.doesNotMatch(await systemOf('context'), /gone from disk/u, 'restored at the same path, the notice goes');
});

test('the payload holds no turn_id, and its opencode mark is an object: app.version when a string, and the info the leaf read', async () => {
  const cases = [[APP, { version: '2.4.0', info: {} }], [undefined, { info: {} }], [{ ...APP, version: 24 }, { info: {} }], [{ name: 'opencode' }, { info: {} }], [null, { info: {} }]];
  for (const [app, mark] of cases) {
    const { calls, fire } = await bridge({ context: fakeContext({ app }) });
    await fire(shellEvent());
    const payload = sent(calls[0]);
    assert.deepEqual(payload.opencode, mark);
    assert.equal(Object.hasOwn(payload, 'turn_id'), false);
  }
  const topLevel = await bridge({ context: { ...fakeContext(), version: '2.4.0' } });
  await topLevel.fire(shellEvent());
  assert.deepEqual(sent(topLevel.calls[0]).opencode, { info: {} }, 'a version outside app is not 2.4.0`s field');
  const withInfo = await bridge();
  await withInfo.fire(shellEvent({ info: { namespace: 'x', secret: 'hush' } }));
  assert.deepEqual(sent(withInfo.calls[0]).opencode, { info: infoRead({ namespace: 'x' }) }, 'only what the leaf reads of info is sent');
});

test('cwd on execute.after: the script runs in the session`s folder, and the payload names the folder the call ran in, else the call records nothing', async () => {
  mkdirSync(path.join(SESSION_DIR, 'work'), { recursive: true });
  mkdirSync(path.join(SESSION_DIR, 'ab:x'), { recursive: true });
  mkdirSync(path.join(ROOT, 'home-work'), { recursive: true });
  const trace = path.join(ROOT, 'trace-cwd.jsonl');
  const cwdOf = async (event, contextOptions = {}) => {
    const { calls, fire } = await bridge({ context: fakeContext(contextOptions), env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
    await fire(event);
    return calls.map((call) => [call.options.cwd, sent(call).cwd]);
  };
  const at = (workdir) => shellEvent({ input: { command: 'gh pr create', workdir } });
  assert.deepEqual(await cwdOf(shellEvent()), [[SESSION_DIR, PROJECT_DIR]], 'an absolute workdir');
  assert.deepEqual(await cwdOf(shellEvent({ input: { command: 'gh pr create' } })), [[SESSION_DIR, SESSION_DIR]]);
  assert.deepEqual(await cwdOf(shellEvent(), { sessions: { ses_root: new Error('gone') } }), [[OWN_DIR, PROJECT_DIR]], 'a failed read: an absolute workdir is known, and the script runs in the plugin`s own');
  assert.deepEqual(await cwdOf(at('~/home-work'), { sessions: { ses_root: new Error('gone') } }), [[OWN_DIR, path.join(ROOT, 'home-work')]], 'a failed read: a ~ workdir is known too');
  for (const workdir of ['work', './work', 'work/', '../session-folder/work', 'ab:x/../work']) assert.deepEqual(await cwdOf(at(workdir)), [[SESSION_DIR, path.join(SESSION_DIR, 'work')]], workdir);
  assert.deepEqual(await cwdOf(at('ab:x')), [[SESSION_DIR, path.join(SESSION_DIR, 'ab:x')]], 'a local folder named like name:part is that folder');
  assert.deepEqual(await cwdOf(at('..')), [[SESSION_DIR, ROOT]], 'a relative workdir may climb out of the session`s folder');
  assert.deepEqual(await cwdOf(at(`${PROJECT_DIR}/../work`)), [[SESSION_DIR, PROJECT_DIR]], 'an absolute workdir`s dot segments are normalized');
  // ENV's HOME is ROOT.
  assert.deepEqual(await cwdOf(at('~')), [[SESSION_DIR, ROOT]]);
  assert.deepEqual(await cwdOf(at('~/home-work/')), [[SESSION_DIR, path.join(ROOT, 'home-work')]]);
  assert.deepEqual(await cwdOf(at('')), [[SESSION_DIR, SESSION_DIR]], 'an empty workdir is none');
  rmSync(trace, { force: true });
  const skipped = ['gpu:/srv/work', 42, { dir: PROJECT_DIR }, path.join(ROOT, 'never-made'), 'never-made', '~/never-made'];
  for (const workdir of skipped) assert.deepEqual(await cwdOf(at(workdir)), [], `${JSON.stringify(workdir)}: on another machine, of another type, or no folder`);
  assert.deepEqual(traceLines(trace).filter((line) => line.step === 'skip').map(({ script, status }) => [script, status]), Array(skipped.length).fill(['hook-bash-post.mjs', 'cwd']));
});

test('cwd on execute.before: a workdir that names no folder sends the call with the session`s folder, never a skip', async () => {
  const scripts = scriptsFolder('before-cwd-scripts', ['hook-pre.mjs']);
  const routes = routesFile('before-cwd.json', [preRoute({ script: 'hook-pre.mjs' })]);
  const { context, calls } = await bridge({ scripts, routes, events: BLOCKING, context: fakeContext({ sessions: { ses_main: { location: { directory: SESSION_DIR } } } }) });
  const workdirs = ['gpu:/srv/work', 42, { dir: PROJECT_DIR }, path.join(ROOT, 'never-made'), 'never-made', '~/never-made'];
  for (const workdir of workdirs) await context.hooks['execute.before'](beforeEvent({ input: { command: MERGE, workdir } }));
  assert.deepEqual(calls.map((call) => [call.options.cwd, sent(call).cwd]), Array(workdirs.length).fill([SESSION_DIR, SESSION_DIR]));
});

test('a workdir is read from a Bash call alone: an edit`s or an MCP call`s input chooses no folder, before the call or after it', async () => {
  const scripts = scriptsFolder('workdir-scripts', ['hook-any.mjs']);
  const any = (event) => ({ event, matcher: '*', script: 'hook-any.mjs', args: [], timeoutMs: 5000 });
  const routes = routesFile('workdir.json', [any('PreToolUse'), any('PostToolUse')]);
  const { context, calls } = await bridge({ scripts, routes, events: { ...BLOCKING, ...AFTER_ONLY } });
  const tools = [
    { tool: 'edit', input: { path: 'a.md', oldString: 'a', newString: 'b', workdir: PROJECT_DIR } },
    { tool: 'linear_save_issue', input: { title: 'x', workdir: PROJECT_DIR }, info: { name: 'save_issue', options: { namespace: 'linear' } } },
    { tool: 'linear_save_issue', input: { title: 'x', workdir: 'never-made' }, info: { name: 'save_issue', options: { namespace: 'linear' } } },
  ];
  for (const fields of tools) {
    for (const hook of ['execute.before', 'execute.after']) await context.hooks[hook](shellEvent(fields));
  }
  assert.deepEqual(calls.map((call) => [call.options.cwd, sent(call).cwd]), Array(tools.length * 2).fill([SESSION_DIR, SESSION_DIR]));
  await context.hooks['execute.before'](shellEvent());
  assert.equal(sent(calls.at(-1)).cwd, PROJECT_DIR, 'a shell call`s still does');
});

test('folderOf resolves a workdir by path as OpenCode`s shell does, and gives null for one that is no text or names no folder', () => {
  mkdirSync(path.join(SESSION_DIR, 'work'), { recursive: true });
  mkdirSync(path.join(SESSION_DIR, 'ab:x'), { recursive: true });
  mkdirSync(path.join(ROOT, 'home-work'), { recursive: true });
  const cases = [
    ['work', path.join(SESSION_DIR, 'work')], ['~', ROOT], ['~/home-work/', path.join(ROOT, 'home-work')], [PROJECT_DIR, PROJECT_DIR],
    [`${PROJECT_DIR}/../work`, PROJECT_DIR], ['ab:x', path.join(SESSION_DIR, 'ab:x')], ['ab:x/../work', path.join(SESSION_DIR, 'work')],
  ];
  for (const [workdir, folder] of cases) assert.equal(folderOf(workdir, SESSION_DIR, ROOT), folder, workdir);
  for (const workdir of [null, 42, ['work'], 'gpu:/srv/work', 'never-made', '~never-made']) assert.equal(folderOf(workdir, SESSION_DIR, ROOT), null, JSON.stringify(workdir));
});

test('the session`s folder is read on every call, so a session that moves is followed by the spawn and the payload alike', async () => {
  let at = SESSION_DIR;
  const context = fakeContext({ sessions: { ses_mover: () => ({ location: { directory: at } }) } });
  const { calls, fire } = await bridge({ context });
  await fire(shellEvent({ sessionID: 'ses_mover', input: { command: 'gh pr create' } }));
  at = PROJECT_DIR;
  await fire(shellEvent({ sessionID: 'ses_mover', input: { command: 'gh pr create' } }));
  assert.deepEqual(calls.map((call) => [call.options.cwd, sent(call).cwd]), [[SESSION_DIR, SESSION_DIR], [PROJECT_DIR, PROJECT_DIR]]);
  assert.deepEqual(context.reads, ['ses_mover', 'ses_mover']);
});

test('a child session`s call carries the root as session_id and itself as agent_id; a failed read sends it as a subagent`s, never the root`s', async () => {
  const sessions = { ses_grandchild: { parentID: 'ses_child' }, ses_child: { parentID: 'ses_root' }, ses_root: {} };
  const context = fakeContext({ sessions });
  const { calls, fire } = await bridge({ context });
  await fire(shellEvent({ sessionID: 'ses_grandchild' }));
  assert.deepEqual([sent(calls[0]).session_id, sent(calls[0]).agent_id], ['ses_root', 'ses_grandchild']);
  const reads = context.reads.length;
  await fire(shellEvent({ sessionID: 'ses_grandchild' }));
  assert.deepEqual(context.reads.slice(reads), ['ses_grandchild', 'ses_child', 'ses_root'], 'its parents are read again on every call');
  await fire(shellEvent({ sessionID: 'ses_root' }));
  assert.equal(Object.hasOwn(sent(calls[2]), 'agent_id'), false);

  const failing = await bridge({ context: fakeContext({ sessions: { ses_sub: { parentID: 'ses_top' }, ses_top: new Error('read failed'), ses_main: new Error('read failed'), ses_null: null, ses_text: 'ses' } }) });
  await failing.fire(shellEvent({ sessionID: 'ses_sub' }));
  assert.deepEqual([sent(failing.calls[0]).session_id, sent(failing.calls[0]).agent_id], ['ses_top', 'ses_sub'], 'the walk stops where the read failed');
  for (const id of ['ses_main', 'ses_null', 'ses_text']) {
    await failing.fire(shellEvent({ sessionID: id }));
    assert.deepEqual([sent(failing.calls.at(-1)).session_id, sent(failing.calls.at(-1)).agent_id], [id, id], `${id}: a first read that fails or gives no session sets agent_id`);
  }
  const before = failing.context.reads.length;
  await failing.fire(shellEvent({ sessionID: 'ses_null' }));
  assert.deepEqual(failing.context.reads.slice(before), ['ses_null'], 'a read that gave no object is not kept');
  assert.equal(sent(failing.calls.at(-1)).agent_id, 'ses_null');
});

// Has every read of the sessions `ids` fail.
function misread(context, ...ids) {
  const { get } = context.session;
  context.session.get = async (input) => { if (ids.includes(input.sessionID)) throw new Error('read'); return get(input); };
}

test('past 256 kept links the least recently used one goes: the oldest is lost, one followed lately and the walker`s own are kept', async () => {
  const sessions = { ses_top: {} };
  for (let n = 0; n <= 256; n += 1) sessions[`ses_kid${n}`] = { parentID: 'ses_top' };
  const context = fakeContext({ sessions });
  const { calls, fire } = await bridge({ context });
  for (let n = 0; n < 256; n += 1) await fire(shellEvent({ sessionID: `ses_kid${n}` }));
  misread(context, 'ses_kid0');
  await fire(shellEvent({ sessionID: 'ses_kid0' }));
  assert.deepEqual([sent(calls.at(-1)).session_id, sent(calls.at(-1)).agent_id], ['ses_top', 'ses_kid0'], 'with 256 links kept, the first`s is still known');
  await fire(shellEvent({ sessionID: 'ses_kid256' }));
  misread(context, 'ses_kid1', 'ses_kid2', 'ses_kid256');
  for (const [sessionID, root, why] of [
    ['ses_kid1', 'ses_kid1', 'the oldest not used since is gone'], ['ses_kid0', 'ses_top', 'followed lately'], ['ses_kid2', 'ses_top', 'one link past the bound drops one'], ['ses_kid256', 'ses_top', 'the walker`s own'],
  ]) {
    await fire(shellEvent({ sessionID }));
    assert.deepEqual([sent(calls.at(-1)).session_id, sent(calls.at(-1)).agent_id], [root, sessionID], why);
  }
});

// The bridge with the record-only shell route and the SessionEnd route, on ses_top, ses_mid with the parent `parent()` gives
// on each read, ses_low, a child of ses_mid, and the cycle of ses_a and ses_b; `topParent()` gives ses_top's parent. `prompt` fires the prompt hook,
// `last()` is the last call's [session_id, agent_id], and `skips()` each skip traced, [script, status].
async function middleBridge(name, parent, topParent = () => undefined) {
  const stream = eventStream();
  const at = { location: { directory: PROJECT_DIR } };
  const kids = Object.fromEntries(Array.from({ length: 257 }, (_, n) => [`ses_kid${n}`, { parentID: 'ses_top', ...at }]));
  const sessions = { ses_top: () => ({ parentID: topParent(), ...at }), ses_mid: () => ({ parentID: parent(), ...at }), ses_low: { parentID: 'ses_mid', ...at }, ses_a: { parentID: 'ses_b', ...at }, ses_b: { parentID: 'ses_a', ...at }, ...kids };
  const context = fakeContext({ sessions, subscribe: () => stream.iterable });
  const trace = path.join(ROOT, `trace-${name}.jsonl`);
  const events = { PostToolUse: EVENTS.PostToolUse, SessionEnd: EVENTS.SessionEnd, UserPromptSubmit: 'prompt' };
  const { calls, fire } = await startBridge(name, { context, routes: [END_ROUTE, PROMPT_ROUTE], events, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  const skips = () => traceLines(trace).filter((line) => line.step === 'skip').map(({ script, status }) => [script, status]);
  const call = (sessionID) => fire(shellEvent({ sessionID }));
  const remove = (sessionID) => stream.send([{ type: 'session.deleted', data: { sessionID } }]);
  const last = () => [sent(calls.at(-1)).session_id, sent(calls.at(-1)).agent_id ?? null];
  const prompt = (sessionID) => context.hooks.prompt({ sessionID, messageID: 'msg_1', prompt: { text: 'x' }, delivery: 'steer' });
  return { call, calls, context, last, prompt, remove, skips };
}

test('a session answered as a root is a subagent once its own read names a parent', async () => {
  let parentID;
  const { call, last } = await middleBridge('root-then-child', () => parentID);
  await call('ses_mid');
  assert.deepEqual(last(), ['ses_mid', null]);
  parentID = 'ses_top';
  await call('ses_mid');
  assert.deepEqual(last(), ['ses_top', 'ses_mid']);
});

test('a linked child stays a child when a later read names no parent for it, its walker goes on to its root, and its delete runs nothing', { timeout: 10_000 }, async () => {
  for (const others of [0, 257]) {
    let parentID = 'ses_top';
    const { call, calls, last, remove } = await middleBridge(`kept-child-${others}`, () => parentID);
    await call('ses_mid');
    parentID = undefined;
    await call('ses_low');
    assert.deepEqual(last(), ['ses_top', 'ses_low'], 'the grandchild is the top`s');
    await call('ses_mid');
    assert.deepEqual(last(), ['ses_top', 'ses_mid']);
    // Past the 256 links the child is forgotten, and its read of no parent left no folder for its end to run in.
    for (let n = 0; n < others; n += 1) await call(`ses_kid${n}`);
    await remove('ses_mid');
    assert.deepEqual(ends(calls), [], `${others} others`);
  }
});

test('a session a grandchild`s walk reached with no parent read, whose own call reads one, is sent as a subagent`s under the root, and its delete runs nothing', { timeout: 10_000 }, async () => {
  for (const others of [0, 257]) {
    let parentID;
    const { call, calls, context, last, prompt, remove } = await middleBridge(`late-parent-${others}`, () => parentID);
    await call('ses_low');
    assert.deepEqual(last(), ['ses_mid', 'ses_low']);
    parentID = 'ses_top';
    await call('ses_mid');
    assert.deepEqual(last(), ['ses_top', 'ses_mid']);
    // The grandchild goes on to the top, on a tool call and on a session hook.
    await call('ses_low');
    assert.deepEqual(last(), ['ses_top', 'ses_low'], 'a tool call');
    await prompt('ses_low');
    assert.deepEqual(last(), ['ses_top', 'ses_low'], 'a session hook');
    const { get } = context.session;
    misread(context, 'ses_low');
    await call('ses_low');
    assert.deepEqual(last(), ['ses_top', 'ses_low'], 'a call whose read fails');
    context.session.get = get;
    // Past the 256 links the middle session is forgotten, and so is the folder kept while it read as a root.
    for (let n = 0; n < others; n += 1) await call(`ses_kid${n}`);
    await remove('ses_mid');
    assert.deepEqual(ends(calls), [], `${others} others`);
  }
});

test('a walk that fails above a learned link is sent under where the link leads, and the session hooks skip it', async () => {
  const { call, calls, context, last, prompt, skips } = await middleBridge('link-above', () => 'ses_top');
  await call('ses_low');
  misread(context, 'ses_mid');
  await call('ses_low');
  assert.deepEqual(last(), ['ses_top', 'ses_low']);
  const before = calls.length;
  await prompt('ses_low');
  assert.equal(calls.length, before);
  assert.deepEqual(skips(), [['hook-prompt.mjs', 'read']]);
  const unlearned = await middleBridge('no-link-above', () => 'ses_top');
  misread(unlearned.context, 'ses_mid');
  await unlearned.call('ses_low');
  assert.deepEqual(unlearned.last(), ['ses_mid', 'ses_low'], 'with no link above, the last id a read named');
});

test('a walk that ends at a linked session is unfinished: a subagent`s call, no session hook, and no end', { timeout: 10_000 }, async () => {
  let [parentID, topParent] = ['ses_top', undefined];
  const { call, calls, last, prompt, remove, skips } = await middleBridge('ends-at-link', () => parentID, () => topParent);
  await call('ses_mid');
  [parentID, topParent] = [undefined, 'ses_mid'];
  await call('ses_top');
  assert.deepEqual(last(), ['ses_top', 'ses_top']);
  const before = calls.length;
  await prompt('ses_top');
  assert.equal(calls.length, before);
  await remove('ses_top');
  assert.deepEqual(ends(calls), []);
  assert.deepEqual(skips(), [['hook-prompt.mjs', 'read'], ['hook-session-end.mjs', 'subagent']]);
});

test('a walk that meets the 256-link bound loses none of its own links', async () => {
  for (const links of [254, 255, 256]) {
    const { call, context, last } = await middleBridge(`links-${links}`, () => 'ses_top');
    for (let n = 0; n < links; n += 1) await call(`ses_kid${n}`);
    await call('ses_low');
    misread(context, 'ses_low', 'ses_mid', 'ses_kid0', 'ses_kid1');
    // The next call, since each call drops what is past the bound.
    await call('ses_kid1');
    assert.deepEqual(last(), [links === 256 ? 'ses_kid1' : 'ses_top', 'ses_kid1'], `${links} links: two past the bound drop two`);
    for (const sessionID of ['ses_low', 'ses_mid']) {
      await call(sessionID);
      assert.deepEqual(last(), ['ses_top', sessionID], `${links} links`);
    }
    await call('ses_kid0');
    assert.deepEqual(last(), [links === 254 ? 'ses_top' : 'ses_kid0', 'ses_kid0'], `${links} links`);
  }
});

test('a call of a child already linked, with 256 links kept, clears none: another child`s link still leads to its root', async () => {
  const { call, context, last } = await middleBridge('full-of-links', () => 'ses_top');
  for (let n = 0; n < 256; n += 1) await call(`ses_kid${n}`);
  await call('ses_kid0');
  misread(context, 'ses_kid1');
  await call('ses_kid1');
  assert.deepEqual(last(), ['ses_top', 'ses_kid1']);
  // The first child's second walk stored its link anew, so the next link drops the third child's.
  await call('ses_kid256');
  misread(context, 'ses_kid0', 'ses_kid2');
  for (const [sessionID, root] of [['ses_kid0', 'ses_top'], ['ses_kid2', 'ses_kid2']]) {
    await call(sessionID);
    assert.deepEqual(last(), [root, sessionID]);
  }
});

test('with 256 links kept, a new descendant`s walk that ends at a linked child goes to that child`s root, and the child`s delete runs nothing', { timeout: 10_000 }, async () => {
  let parentID = 'ses_top';
  const { call, calls, last, remove, skips } = await middleBridge('descendant-at-bound', () => parentID);
  await call('ses_mid');
  for (let n = 0; n < 255; n += 1) await call(`ses_kid${n}`);
  parentID = undefined;
  await call('ses_low');
  assert.deepEqual(last(), ['ses_top', 'ses_low']);
  await call('ses_low');
  assert.deepEqual(last(), ['ses_top', 'ses_low'], 'its next callback too');
  await remove('ses_mid');
  assert.deepEqual(ends(calls), []);
  assert.deepEqual(skips(), [['hook-session-end.mjs', 'subagent']], 'its link was used last, so it stays');
});

test('a two-session cycle`s links count once: with 254 links kept, its walk clears none', async () => {
  const { call, context, last } = await middleBridge('cycle-at-bound', () => 'ses_top');
  for (let n = 0; n < 254; n += 1) await call(`ses_kid${n}`);
  await call('ses_a');
  assert.deepEqual(last(), ['ses_a', 'ses_a']);
  misread(context, 'ses_kid0');
  await call('ses_kid0');
  assert.deepEqual(last(), ['ses_top', 'ses_kid0']);
});

test('a deleted middle child`s link stays: its late call and its child`s go to the top, and a replayed delete runs nothing', { timeout: 10_000 }, async () => {
  const { call, calls, context, last, remove, skips } = await middleBridge('deleted-middle', () => 'ses_top');
  await call('ses_low');
  await call('ses_mid');
  await remove('ses_mid');
  misread(context, 'ses_mid');
  for (const sessionID of ['ses_mid', 'ses_low']) {
    await call(sessionID);
    assert.deepEqual(last(), ['ses_top', sessionID]);
  }
  await remove('ses_mid');
  assert.deepEqual(ends(calls), []);
  assert.deepEqual(skips(), Array(2).fill(['hook-session-end.mjs', 'subagent']));
});

test('a session hook makes one walk, and reads the root once', async () => {
  const { context, last, prompt } = await middleBridge('one-walk', () => 'ses_top');
  await prompt('ses_low');
  assert.deepEqual(last(), ['ses_top', 'ses_low']);
  assert.deepEqual(context.reads, ['ses_low', 'ses_mid', 'ses_top']);
});

test('a failed parent read is not kept: the next call of that session reads again and finds its root', async () => {
  let failures = 1;
  const parent = () => {
    if (failures === 0) return { parentID: 'ses_top' };
    failures -= 1;
    return new Error('read failed');
  };
  const { calls, fire } = await bridge({ context: fakeContext({ sessions: { ses_sub: parent, ses_top: {} } }) });
  await fire(shellEvent({ sessionID: 'ses_sub' }));
  await fire(shellEvent({ sessionID: 'ses_sub' }));
  assert.deepEqual(calls.map((call) => [sent(call).session_id, sent(call).agent_id ?? null]), [['ses_sub', 'ses_sub'], ['ses_top', 'ses_sub']]);
});

// The ways a session read fails, each the value the fake's read gives: a throw, no object, and a read that never settles.
const MISREADS = Object.freeze({ rejects: () => new Error('read failed'), 'gives none': () => null, 'gives another session': () => ({ id: 'ses_other' }), 'comes late': () => new Promise(() => {}) });
// Runs `fire` and ends its session reads at their cap, once the first read of it started.
async function capped(t, context, fire) {
  const before = context.reads.length;
  const running = fire();
  while (context.reads.length === before) await settle();
  t.mock.timers.tick(READ_MS);
  return running;
}

test('a kept root answers only a call whose own read gave the session: one that fails, comes late, or gives none sends agent_id, and its idle runs no Stop route', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let read = () => ({ location: { directory: SESSION_DIR } });
  const context = fakeContext({ sessions: { ses_main: () => read() } });
  const { calls, fire } = await bridge({ context });
  await capped(t, context, () => fire(shellEvent({ sessionID: 'ses_main' })));
  assert.equal(Object.hasOwn(sent(calls[0]), 'agent_id'), false, 'the root`s own call, whose root is now kept');
  for (const [name, misread] of Object.entries(MISREADS)) {
    read = misread;
    await capped(t, context, () => fire(shellEvent({ sessionID: 'ses_main' })));
    assert.deepEqual([sent(calls.at(-1)).session_id, sent(calls.at(-1)).agent_id], ['ses_main', 'ses_main'], name);
  }
  read = () => ({ location: { directory: SESSION_DIR } });
  await capped(t, context, () => fire(shellEvent({ sessionID: 'ses_main' })));
  assert.equal(Object.hasOwn(sent(calls.at(-1)), 'agent_id'), false, 'a read that gives the session again is the root`s own call');

  const trace = path.join(ROOT, 'trace-stop-kept.jsonl');
  let stopRead = () => ({ location: { directory: SESSION_DIR } });
  const stopContext = fakeContext({ sessions: { ses_main: () => stopRead() } });
  const stop = await stopBridge('stop-kept', { context: stopContext, spawn: fakeSpawn(), env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  await capped(t, stopContext, () => stop.idle('ses_main'));
  assert.equal(stop.calls.length, 1, 'the root`s idle runs its Stop route, and its root is now kept');
  for (const [name, misread] of Object.entries(MISREADS)) {
    stopRead = misread;
    await capped(t, stopContext, () => stop.idle('ses_main'));
    assert.equal(stop.calls.length, 1, `${name}: no Stop route`);
  }
  assert.deepEqual(traceLines(trace).filter((line) => line.step === 'skip').map(({ script, status }) => [script, status]), Array(4).fill(['hook-stop.mjs', 'subagent']));
});

test('a kept child`s call whose own read fails, comes late, or gives none keeps its kept root as session_id and itself as agent_id', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let read = () => ({ parentID: 'ses_top', location: { directory: SESSION_DIR } });
  const context = fakeContext({ sessions: { ses_kid: () => read(), ses_top: {} } });
  const { calls, fire } = await bridge({ context });
  await capped(t, context, () => fire(shellEvent({ sessionID: 'ses_kid' })));
  assert.deepEqual([sent(calls[0]).session_id, sent(calls[0]).agent_id], ['ses_top', 'ses_kid'], 'the child`s root is now kept');
  for (const [name, misread] of Object.entries(MISREADS)) {
    read = misread;
    await capped(t, context, () => fire(shellEvent({ sessionID: 'ses_kid' })));
    assert.deepEqual([sent(calls.at(-1)).session_id, sent(calls.at(-1)).agent_id], ['ses_top', 'ses_kid'], name);
  }
  assert.deepEqual(context.reads, ['ses_kid', 'ses_top', 'ses_kid', 'ses_kid', 'ses_kid', 'ses_kid'], 'a failed read walks no parent: the kept link answers');
});

test('a read that gives no session of the id asked for, {} or another id`s, on a child`s first call or mid-walk, sends agent_id, and the next call reads again', async () => {
  const NOT_SESSIONS = Object.freeze({ 'an empty object': () => asGiven({}), 'another id`s session': () => ({ id: 'ses_other' }), 'an error object': () => asGiven({ error: 'not found' }) });
  for (const [name, misread] of Object.entries(NOT_SESSIONS)) {
    let first = misread;
    const context = fakeContext({ sessions: { ses_kid: () => first(), ses_top: {} } });
    const { calls, fire } = await bridge({ context });
    await fire(shellEvent({ sessionID: 'ses_kid' }));
    first = () => ({ parentID: 'ses_top' });
    await fire(shellEvent({ sessionID: 'ses_kid' }));
    assert.deepEqual(calls.map((call) => [sent(call).session_id, sent(call).agent_id ?? null]), [['ses_kid', 'ses_kid'], ['ses_top', 'ses_kid']], `first read, ${name}`);

    let middle = misread;
    const walk = fakeContext({ sessions: { ses_kid: { parentID: 'ses_mid' }, ses_mid: () => middle(), ses_top: {} } });
    const walked = await bridge({ context: walk });
    await walked.fire(shellEvent({ sessionID: 'ses_kid' }));
    middle = () => ({ parentID: 'ses_top' });
    await walked.fire(shellEvent({ sessionID: 'ses_kid' }));
    assert.deepEqual(walked.calls.map((call) => [sent(call).session_id, sent(call).agent_id ?? null]), [['ses_mid', 'ses_kid'], ['ses_top', 'ses_kid']], `mid-walk, ${name}`);
    assert.deepEqual(walk.reads, ['ses_kid', 'ses_mid', 'ses_kid', 'ses_mid', 'ses_top'], `mid-walk, ${name}: the next call walks again`);
  }
});

test(`session reads that never settle end at their own ${READ_MS} ms cap, and the call is sent as a subagent's from the plugin's folder`, { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const trace = path.join(ROOT, 'trace-stalled.jsonl');
  const stalled = () => new Promise(() => {});
  const context = fakeContext({ sessions: { ses_child: stalled } });
  const spawn = fakeSpawn(() => {});
  const { calls, fire } = await bridge({ context, spawn, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  const event = shellEvent({ sessionID: 'ses_child', input: { command: 'gh pr create', workdir: PROJECT_DIR } });
  const before = structuredClone(event.result);
  const running = fire(event);
  while (context.reads.length === 0) await settle();
  t.mock.timers.tick(READ_MS - 1);
  await settle();
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  while (calls.length === 0) await settle();
  assert.deepEqual([sent(calls[0]).session_id, sent(calls[0]).agent_id, calls[0].options.cwd, sent(calls[0]).cwd], ['ses_child', 'ses_child', OWN_DIR, PROJECT_DIR], 'a late read is no skip');
  calls[0].child.emit('close', 0, null);
  await running;
  assert.deepEqual(traceLines(trace).map(({ step, status }) => [step, status]), [['setup', 1], ['run', 0]]);
  assert.deepEqual(event.result, before);
});

test(`the reads have their own ${READ_MS} ms cap, whatever the routes' timeouts, and the script its own timeout from its spawn`, { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = () => new Promise((resolve) => setTimeout(() => resolve({}), 3000));
  const context = fakeContext({ sessions: { ses_slow: slow } });
  const spawn = fakeSpawn(() => {});
  const { fire } = await bridge({ context, spawn });
  let resolved = false;
  const running = fire(shellEvent({ sessionID: 'ses_slow' })).then(() => { resolved = true; });
  while (context.reads.length === 0) await settle();
  t.mock.timers.tick(READ_MS);
  while (spawn.calls.length === 0) await settle();
  assert.equal(sent(spawn.calls[0]).agent_id, 'ses_slow', 'a read past the cap is a late read');
  t.mock.timers.tick(4999);
  await settle();
  assert.deepEqual([resolved, spawn.calls[0].killed], [false, []], 'not killed at 4999 ms after its spawn');
  t.mock.timers.tick(1);
  await running;
  assert.deepEqual(spawn.calls[0].killed, ['SIGKILL'], 'killed at 5000 ms after its spawn');
});

test('the parent walk stops at 8 reads, on a chain longer than that and on a cycle, and sends the call as a subagent`s, on every call', async () => {
  const chain = Object.fromEntries(Array.from({ length: 20 }, (_, n) => [`ses_${n}`, { parentID: `ses_${n + 1}` }]));
  const cycle = { ses_a: { parentID: 'ses_b' }, ses_b: { parentID: 'ses_a' } };
  for (const [sessions, start, root] of [[chain, 'ses_0', 'ses_8'], [cycle, 'ses_a', 'ses_a']]) {
    const context = fakeContext({ sessions });
    const { calls, fire } = await bridge({ context });
    await fire(shellEvent({ sessionID: start }));
    assert.equal(context.reads.length, 8);
    assert.deepEqual([sent(calls[0]).session_id, sent(calls[0]).agent_id], [root, start], start);
    await fire(shellEvent({ sessionID: start }));
    assert.equal(context.reads.length, 16, `${start}: the next call walks again`);
  }
});

test('the callback resolves, and leaves the result as it was, whatever the child does', async (t) => {
  const behaviours = {
    'spawn throws': null,
    'the child emits error': (child) => queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }))),
    'stdin emits EPIPE': (child) => queueMicrotask(() => {
      child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      child.emit('close', 0, null);
    }),
    'the child exits 2': closes(2),
  };
  for (const [name, behave] of Object.entries(behaviours)) {
    const spawn = behave ? fakeSpawn(behave) : { spawn: () => { throw new Error('spawn failed'); }, calls: [] };
    const { fire } = await bridge({ spawn });
    const event = shellEvent();
    const before = structuredClone(event.result);
    const result = event.result;
    assert.equal(await fire(event), undefined, name);
    assert.equal(event.result, result, name);
    assert.deepEqual(event.result, before, name);
  }

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const spawn = fakeSpawn(() => {});
  const { fire } = await bridge({ spawn });
  const event = shellEvent();
  const before = structuredClone(event.result);
  let resolved = false;
  const running = fire(event).then(() => { resolved = true; });
  while (spawn.calls.length === 0) await settle();
  t.mock.timers.tick(4999);
  await settle();
  assert.deepEqual([resolved, spawn.calls[0].killed], [false, []]);
  t.mock.timers.tick(1);
  await running;
  assert.deepEqual(spawn.calls[0].killed, ['SIGKILL'], 'killed at the route`s timeoutMs');
  assert.deepEqual(event.result, before);
});


test('a spawn error, an ENOENT included, ends that call alone: every later call still spawns', async () => {
  const trace = path.join(ROOT, 'trace-enoent.jsonl');
  let failures = 2;
  const spawn = fakeSpawn((child) => queueMicrotask(() => {
    if (failures-- > 0) child.emit('error', ENOENT());
    else child.emit('close', 0, null);
  }));
  const { calls, fire } = await bridge({ spawn, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  await fire(shellEvent());
  await fire(shellEvent());
  await fire(shellEvent());
  assert.equal(calls.length, 3);
  assert.deepEqual(traceLines(trace).map(({ step, status }) => [step, status]), [['setup', 1], ['run', 'ENOENT'], ['run', 'ENOENT'], ['run', 0]]);
});

test('a workdir that is gone skips a record-only call, and sends a blocking one from the session`s folder, which exists', async () => {
  const gone = path.join(ROOT, 'removed');
  mkdirSync(gone);
  const after = shellEvent({ input: { command: 'gh pr create', workdir: gone } });
  const before = beforeEvent({ input: { command: MERGE, workdir: gone } });
  rmSync(gone, { recursive: true });
  const trace = path.join(ROOT, 'trace-gone.jsonl');
  const recorded = await bridge({ env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  await recorded.fire(after);
  assert.deepEqual([recorded.calls.length, traceLines(trace).map(({ step, status }) => [step, status])], [0, [['setup', 1], ['skip', 'cwd']]]);
  const scripts = scriptsFolder('gone-scripts', ['hook-pre.mjs']);
  const blocking = await bridge({ scripts, routes: routesFile('gone.json', [preRoute({ script: 'hook-pre.mjs' })]), events: BLOCKING });
  await blocking.context.hooks['execute.before'](before);
  assert.deepEqual(blocking.calls.map((call) => [call.options.cwd, sent(call).cwd]), [[SESSION_DIR, SESSION_DIR]]);
});

test('a record-only call whose session folder is gone or could not be read, with no absolute workdir, is skipped, never recorded under the plugin`s folder', async () => {
  const gone = path.join(ROOT, 'removed-session');
  mkdirSync(path.join(gone, 'work'), { recursive: true });
  rmSync(gone, { recursive: true });
  const sessions = { ses_root: { location: { directory: gone } }, ses_main: { location: { directory: gone } }, ses_unread: new Error('read failed') };
  const trace = path.join(ROOT, 'trace-session-gone.jsonl');
  const recorded = await bridge({ context: fakeContext({ sessions }), env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  const events = [
    shellEvent({ input: { command: 'gh pr create' } }), shellEvent({ input: { command: 'gh pr create', workdir: 'work' } }),
    shellEvent({ input: { command: 'gh pr create', workdir: '..' } }), shellEvent({ sessionID: 'ses_unread', input: { command: 'gh pr create' } }),
    shellEvent({ sessionID: 'ses_unread', input: { command: 'gh pr create', workdir: '.' } }),
  ];
  for (const event of events) await recorded.fire(event);
  assert.equal(recorded.calls.length, 0, 'nothing spawned');
  assert.deepEqual(traceLines(trace).filter((line) => line.step === 'skip').map(({ script, status }) => [script, status]), Array(events.length).fill(['hook-bash-post.mjs', 'cwd']));
  await recorded.fire(shellEvent());
  assert.deepEqual(recorded.calls.map((call) => [call.options.cwd, sent(call).cwd]), [[OWN_DIR, PROJECT_DIR]], 'an absolute workdir is known: recorded');
  const scripts = scriptsFolder('session-gone-scripts', ['hook-pre.mjs']);
  const blocking = await bridge({ context: fakeContext({ sessions }), scripts, routes: routesFile('session-gone.json', [preRoute({ script: 'hook-pre.mjs' })]), events: BLOCKING });
  for (const sessionID of ['ses_main', 'ses_unread']) await blocking.context.hooks['execute.before'](beforeEvent({ sessionID }));
  assert.deepEqual(blocking.calls.map((call) => [call.options.cwd, sent(call).cwd]), [[OWN_DIR, OWN_DIR], [OWN_DIR, OWN_DIR]], 'a blocking route still sends both, from the plugin`s folder');
});

// fs.statSync, as call.mjs's own `statSync` import sees it, with the session's folder gone on the looks `gone(n)` names:
// the n-th look at SESSION_DIR, from 1, and every look at any other path, ask the disk.
async function withSessionLooks(t, gone, body) {
  const real = fs.statSync;
  let looks = 0;
  t.mock.method(fs, 'statSync', (file, ...rest) => {
    if (file === SESSION_DIR && gone(++looks)) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
    return real(file, ...rest);
  });
  syncBuiltinESMExports();
  try {
    return await body();
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
}

test('a record-only call looks at its session`s folder once: one that comes back after that look is not recorded under the plugin`s folder, and one gone after it is still recorded', async (t) => {
  const looks = async (gone) => withSessionLooks(t, gone, async () => {
    const { calls, fire } = await bridge();
    await fire(shellEvent({ input: { command: 'gh pr create' } }));
    return calls.map((call) => [call.options.cwd, sent(call).cwd]);
  });
  assert.deepEqual(await looks((look) => look === 1), [], 'gone on the first look, back after it: skipped, never sent from the plugin`s folder');
  assert.deepEqual(await looks((look) => look > 1), [[SESSION_DIR, SESSION_DIR]], 'there on the first look, gone after it: recorded, never dropped');
  assert.deepEqual(await looks(() => false), [[SESSION_DIR, SESSION_DIR]], 'there on every look');
});

test('setup resolves when one registration rejects, still makes the other, and traces and keeps a notice naming the one lost', async () => {
  const rejects = async () => { throw new Error('no hooks here'); };
  const trace = path.join(ROOT, 'trace-unregistered.jsonl');
  const notices = [];
  const toolFails = fakeContext({ toolHook: rejects });
  await bridge({ context: toolFails, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace }, notices });
  assert.deepEqual(Object.keys(toolFails.hooks), ['create.before', 'context', 'compaction'], 'the notice`s hooks register');
  const lostScripts = [...new Set(GENERATED.filter((route) => route.event === 'PostToolUse').map((route) => route.script))];
  assert.ok(lostScripts.includes('hook-bash-post.mjs'));
  assert.deepEqual(traceLines(trace).map(({ at, ...rest }) => rest), [...lostScripts.map((script) => ({ step: 'unregistered', script, status: 'execute.after' })), { step: 'setup', status: 2 }]);
  assert.deepEqual(notices, [`OpenCode did not register aidrian's execute.after hook, so ${lostScripts.join(', ')} do not run in this session.`]);
  const one = [];
  await bridge({ context: fakeContext({ toolHook: rejects }), scripts: scriptsFolder('lost-scripts', ['hook-one.mjs']), routes: routesFile('lost.json', [bashRoute('hook-one.mjs'), bashRoute('hook-one.mjs', { args: ['--x'] })]), notices: one });
  assert.deepEqual(one, ["OpenCode did not register aidrian's execute.after hook, so hook-one.mjs does not run in this session."], 'a script named once');
  const shellTrace = path.join(ROOT, 'trace-unregistered-shell.jsonl');
  const shellNotices = [];
  const shellFails = fakeContext({ shellHook: rejects });
  await bridge({ context: shellFails, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: shellTrace }, notices: shellNotices });
  assert.deepEqual(Object.keys(shellFails.hooks), ['execute.after', 'context', 'compaction']);
  assert.deepEqual(traceLines(shellTrace).map(({ at, ...rest }) => rest), [{ step: 'unregistered', status: 'create.before' }, { step: 'setup', status: 3 }]);
  assert.match(shellNotices.join('\n'), /create\.before hook, so aidrian's bin folder is not put on the shell's PATH/u);
  // The context hook lost: the trace says so, the start still runs from the other callbacks, and the notice of it goes
  // to the compaction request, the one place left.
  const contextTrace = path.join(ROOT, 'trace-unregistered-context.jsonl');
  const lostStream = eventStream();
  const contextFails = fakeContext({ subscribe: () => lostStream.iterable, sessionHook: (name) => (name === 'context' ? rejects() : undefined) });
  const contextNotices = [];
  const lostContext = await startBridge('lost-context', { context: contextFails, notices: contextNotices, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: contextTrace } });
  assert.deepEqual(Object.keys(contextFails.hooks), ['execute.after', 'create.before', 'prompt', 'compaction']);
  assert.deepEqual(traceLines(contextTrace).map(({ at, ...rest }) => rest), [{ step: 'unregistered', status: 'context' }, { step: 'setup', status: 3 }]);
  assert.match(contextNotices.join('\n'), /context hook, so aidrian's start lines and these notices do not reach the model/u);
  const compacted = request('ses_main');
  await contextFails.hooks.compaction(compacted);
  assert.deepEqual(compacted.system.slice(1), [startPart(contextNotices[0], 'notice'), startPart(ROOT_LINES),
    startPart(summaryContext(), 'compaction')]);
  assert.deepEqual(ran(lostContext.calls), [['hook-session-start.mjs']]);
  lostStream.push({ type: 'session.deleted', data: { sessionID: 'ses_main' } });
  await settle();
  await contextFails.hooks.compaction(request('ses_main'));
  assert.equal(lostContext.calls.length, 2, 'a deleted session drops its start with no context hook too');
  // A setup that cannot run answers the refusing registration rather than nothing: the installer keys the delivered
  // merge text on this word, so a setup that threw before it knew must read as a host with no guards.
  assert.equal(await setup(null, { spawn: fakeSpawn().spawn, env: ENV }), 'unregistered', 'not even a context');
  assert.equal(await setup(fakeContext(), null), 'unregistered', 'no seams');
  const throwing = { get scripts() { throw new Error('no scripts here'); } };
  for (const seams of [throwing, { spawn: fakeSpawn().spawn, env: ENV, scripts: 42 }, { env: ENV, scripts: null }]) {
    assert.equal(await setup(fakeContext(), seams), 'unregistered', 'a scripts seam that throws or is no string');
  }
});

test('a route whose script is not a file in the scripts folder is traced missing with a notice naming it, and its call records nothing', async () => {
  const context = fakeContext();
  const trace = path.join(ROOT, 'trace-missing.jsonl');
  const notices = [];
  const { calls, fire } = await bridge({ context, scripts: path.join(ROOT, 'no-scripts'), env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace }, notices });
  assert.deepEqual(Object.keys(context.hooks), ['execute.after', 'create.before', 'context', 'compaction'], 'its route stays registered');
  const lost = [...new Set(GENERATED.filter((route) => route.event === 'PostToolUse').map((route) => route.script))];
  assert.deepEqual(traceLines(trace).map(({ at, ...rest }) => rest), [...lost.map((script) => ({ step: 'unregistered', script, status: 'missing' })), { step: 'setup', status: 3 }]);
  assert.deepEqual(notices, [`aidrian's hook scripts not on disk at setup run nothing until restored, as each call checks again, and a script missing when its call checks it, or gone when it exits 1, refuses the call on a blocking route, a root session's own as much as a subagent's: ${lost.join(', ')}.`]);
  const event = shellEvent();
  const before = structuredClone(event);
  assert.equal(await fire(event), undefined);
  assert.deepEqual([calls.length, event], [0, before], 'nothing spawned, and the call stays as it was');
  assert.deepEqual(traceLines(trace).map(({ at, ...rest }) => rest).at(-1), { step: 'run', script: 'hook-bash-post.mjs', status: 'missing' });
  const scripts = scriptsFolder('half-scripts', ['hook-here.mjs', 'hook-later.mjs']);
  const half = await bridge({ scripts, routes: routesFile('half.json', [bashRoute('hook-here.mjs'), bashRoute('hook-gone.mjs'), bashRoute('hook-later.mjs'), bashRoute('hook-gone.mjs', { args: ['--x'] })]), notices: [] });
  rmSync(path.join(scripts, 'hook-later.mjs'));
  assert.equal(await half.fire(shellEvent()), undefined);
  assert.deepEqual(half.calls.map((call) => path.basename(call.args[0])), ['hook-here.mjs'], 'the script on disk still runs; one gone at setup or since spawns nothing');
});

// A blocking route whose script is gone, at setup (`at`) or after it (`since`): the call is refused, a root session's own,
// which carries no agent, as much as a subagent's.
for (const when of ['at', 'since']) {
  test(`a blocking route whose script is gone ${when} setup refuses the call, a root session's own as much as a subagent's, and spawns nothing`, async () => {
    const scripts = scriptsFolder(`gone-${when}-setup-scripts`, when === 'since' ? ['hook-pre.mjs'] : []);
    const trace = path.join(ROOT, `trace-gone-${when}-setup.jsonl`);
    const context = fakeContext({ sessions: { ses_child: { parentID: 'ses_main', location: { directory: SESSION_DIR } } } });
    const { calls } = await bridge({ context, scripts, routes: routesFile(`gone-${when}-setup.json`, [preRoute({ script: 'hook-pre.mjs' })]), events: BLOCKING, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
    const noticed = when === 'at' ? ['context', 'compaction'] : [];
    assert.deepEqual(Object.keys(context.hooks), ['execute.before', 'execute.after', 'create.before', ...noticed], 'its route stays registered, with the after-hook its context reaches the model on, and a missing script`s notice is given');
    if (when === 'since') rmSync(path.join(scripts, 'hook-pre.mjs'));
    await assert.rejects(context.hooks['execute.before'](beforeEvent({ sessionID: 'ses_child' })), { message: SPAWN_REFUSAL });
    await assert.rejects(context.hooks['execute.before'](beforeEvent()), { message: SPAWN_REFUSAL }, 'the root session`s call, which carries no agent, is refused too');
    assert.equal(calls.length, 0, 'nothing spawned');
    const steps = traceLines(trace).map(({ at, ...rest }) => rest).filter((line) => line.step !== 'setup');
    const missing = { step: 'run', script: 'hook-pre.mjs', status: 'missing' };
    const refuse = { step: 'refuse', status: 'spawn' };
    assert.deepEqual(steps, [...(when === 'at' ? [{ step: 'unregistered', script: 'hook-pre.mjs', status: 'missing' }] : []), missing, refuse, missing, refuse]);
  });
}

// A blocking route whose script exits 1, once removed after the call's check (`gone`, as Node exits on a script it cannot
// load) or still on disk (`kept`, a hook error).
test('a blocking route`s script gone when it exits 1 refuses the call, a root session`s own as much as a subagent`s; one still there is a hook error', async () => {
  const scripts = scriptsFolder('exit-one-scripts', ['hook-pre.mjs']);
  const file = path.join(scripts, 'hook-pre.mjs');
  const exitsOne = (gone) => fakeSpawn((child, call) => {
    if (gone) rmSync(call.args[0], { force: true });
    queueMicrotask(() => {
      child.emit('exit', 1, null);
      child.emit('close', 1, null);
    });
  });
  const runs = async (gone, name) => {
    const trace = path.join(ROOT, `trace-exit-one-${name}.jsonl`);
    const spawn = exitsOne(gone);
    const context = fakeContext({ sessions: { ses_child: { parentID: 'ses_main', location: { directory: SESSION_DIR } } } });
    const routes = routesFile(`exit-one-${name}.json`, [preRoute({ script: 'hook-pre.mjs' })]);
    await bridge({ context, spawn, scripts, routes, events: BLOCKING, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
    const steps = () => traceLines(trace).map(({ at, ...rest }) => rest).filter((line) => line.step !== 'setup');
    return { fire: context.hooks['execute.before'], spawn, steps };
  };
  const gone = await runs(true, 'gone');
  await assert.rejects(gone.fire(beforeEvent({ sessionID: 'ses_child' })), { message: SPAWN_REFUSAL });
  writeFileSync(file, '');
  await assert.rejects(gone.fire(beforeEvent()), { message: SPAWN_REFUSAL }, 'the root session`s call, which carries no agent, is refused too');
  assert.equal(gone.spawn.calls.length, 2, 'each call spawned the script, which was gone by its exit');
  const missing = { step: 'run', script: 'hook-pre.mjs', status: 'missing' };
  assert.deepEqual(gone.steps(), [missing, { step: 'refuse', status: 'spawn' }, missing, { step: 'refuse', status: 'spawn' }]);
  writeFileSync(file, '');
  const kept = await runs(false, 'kept');
  const call = kept.fire(beforeEvent({ sessionID: 'ses_child' }));
  assert.equal(await call, undefined, 'an exit 1 of a script still on disk is a hook error, and the call runs');
  assert.deepEqual(kept.steps(), [{ step: 'run', script: 'hook-pre.mjs', status: 1 }]);
});

test('create.before prepends bin once, leaves a PATH that holds it, and leaves a shell with no PATH of its own as it is', async () => {
  const { context } = await bridge({ bin: BIN });
  const shell = (env) => {
    const event = { command: 'ls', cwd: PROJECT_DIR, timeout: 1, shell: '/bin/sh', env };
    assert.equal(context.hooks['create.before'](event), undefined);
    return event.env;
  };
  const once = shell({ PATH: '/usr/local/bin:/usr/bin' });
  assert.equal(once.PATH, `${BIN}:/usr/local/bin:/usr/bin`);
  assert.equal(shell({ ...once }).PATH, once.PATH, 'a PATH that holds bin is left as it is');
  assert.deepEqual(shell({ PATH: `/usr/bin:${BIN}` }), { PATH: `/usr/bin:${BIN}` });
  // A shell on another machine has no PATH in the event: the server's PATH is not that machine's.
  assert.deepEqual(shell({ TERM: 'dumb' }), { TERM: 'dumb' }, 'a shell with no PATH of its own is left as it is');
  assert.equal(context.hooks['create.before']({ command: 'ls' }), undefined, 'an event with no env changes nothing');
});

test('create.before changes nothing when bin is relative or holds the path delimiter', async () => {
  for (const bin of ['plugins/aidrian/bin', `${BIN}${path.delimiter}/tmp/evil`]) {
    const { context } = await bridge({ bin });
    for (const env of [{ PATH: '/usr/bin' }, { TERM: 'dumb' }]) {
      const before = structuredClone(env);
      context.hooks['create.before']({ command: 'ls', env });
      assert.deepEqual(env, before, bin);
    }
  }
});

test('create.before changes nothing when the shell has no PATH, an empty one, or one that is no text', async () => {
  const { context } = await bridge({ bin: BIN, env: { HOME: ROOT } });
  for (const env of [{ TERM: 'dumb' }, { PATH: '' }, { PATH: 7 }]) {
    const event = { command: 'ls', env };
    const before = structuredClone(event);
    context.hooks['create.before'](event);
    assert.deepEqual(event, before, JSON.stringify(env));
  }
});

test('the trace holds setup and each run with no command, payload, or output; unset or relative, nothing is written', async () => {
  const trace = path.join(ROOT, 'trace.jsonl');
  const { fire } = await bridge({ env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  await fire(shellEvent({ sessionID: 'ses_secret_9', input: { command: 'gh pr create --title hush', workdir: PROJECT_DIR } }));
  await fire(shellEvent({ status: 'error' }));
  const text = readFileSync(trace, 'utf8');
  for (const word of ['hush', 'ses_secret_9', 'pull/12', PROJECT_DIR, 'call_1']) assert.ok(!text.includes(word), word);
  const lines = traceLines(trace);
  assert.deepEqual(lines.map(({ at, ...rest }) => rest), [
    { step: 'setup', status: 1 }, { step: 'run', script: 'hook-bash-post.mjs', status: 0 }, { step: 'skip', script: 'hook-bash-post.mjs', status: 'status' },
  ]);
  for (const { at } of lines) assert.match(at, /^\d{4}-\d\d-\d\dT/u);

  const relative = `aidrian-trace-${process.pid}.jsonl`;
  const cwdBefore = readdirSync(process.cwd()).sort();
  for (const env of [ENV, { ...ENV, AIDRIAN_OPENCODE_TRACE: relative }, { ...ENV, AIDRIAN_OPENCODE_TRACE: '' }]) {
    const quiet = await bridge({ env });
    await quiet.fire(shellEvent());
  }
  assert.deepEqual(readdirSync(process.cwd()).sort(), cwdBefore, 'no relative trace file written');
});

// Every module a file names: static and re-export `from`, bare side-effect imports, and dynamic import().
const specifiersOf = (text) => [...text.matchAll(/^\s*(?:import|export)\b[^'"]*?\bfrom\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]|\bimport\(\s*['"`]([^'"`]+)/gmu)].map((match) => match[1] ?? match[2] ?? match[3]);
// The lib files the bridge may import, each a leaf that imports node: built-ins alone, so the bridge loads in Bun with
// no other lib file: the name table, usage reader, the hook-result reader, which output.mjs reads each script's answer with, and
// lib/deadline.mjs, the one source of the held guard budget a blocking route's kill time is counted from.
const LIB_LEAVES = ['lib/merge-narrowings.mjs', 'lib/linked-checkout.mjs', 'lib/hosts/opencode-names.mjs', 'lib/hosts/opencode-transcript.mjs', 'lib/hook-result.mjs', 'lib/deadline.mjs', 'lib/summary-context.mjs',
  'lib/hosts/opencode-dispatch.mjs', 'lib/brief-markers.mjs', 'lib/review-dispatch.mjs',
  // The route rows, which the OpenCode adapter reads as well, and an adapter imports only leaf modules.
  'lib/hosts/opencode-guard-rows.mjs',
  // The bridge reads `reviewStepTold` from the review-loop check itself, so one module owns the leads a send-back is
  // known by. It qualifies because the check is pure and imports nothing; the next test holds it to that.
  'lib/stop-review-loop.mjs',
  // The bridge reads the config documents' `experimental` for the Code Mode flags through the setup reader, which reads
  // OpenCode's config files with built-ins alone.
  'lib/hosts/opencode-setup.mjs',
  // The request's host version is judged by the check the commit guard and the start text use, so one module owns it.
  'lib/attribution-value.mjs'];

test('the bridge imports only built-ins, local files, the move translator and the lib leaves', () => {
  const dir = path.join(PLUGIN, 'opencode');
  const entries = readdirSync(dir, { withFileTypes: true });
  // `skill-bodies` holds Markdown the installer delivers in place of a shared skill's steps, and no code:
  // test/opencode-merge-bodies.test.mjs holds its contents and keeps it in step with the registration.
  assert.deepEqual(entries.filter(entry => entry.isDirectory()).map(entry => entry.name), ['agents', 'skill-bodies']);
  assert.deepEqual(readdirSync(path.join(dir, 'skill-bodies')).filter(name => !/\.(?:md|description)$/u.test(name)), [],
    'skill-bodies holds a body and its shown description, and no code');
  const files = entries.filter(entry => !entry.isDirectory()).map(entry => entry.name).sort();
  assert.deepEqual(files, ['agent-export.mjs', 'agents.generated.json', 'agents.mjs', 'bridge.mjs', 'briefs.mjs', 'call.mjs', 'embedded.mjs', 'environment.mjs', 'install.mjs',
    'orchestration.mjs', 'output.mjs', 'route-select.mjs', 'routes.generated.json', 'routes.mjs', 'server.mjs', 'session-hooks.mjs', 'skill-catalog.mjs', 'triage-confirm.mjs']);
  const allowed = new Set([...files.map((name) => `./${name}`), ...LIB_LEAVES.map((leaf) => `../${leaf}`)]);
  allowed.add('../lib/hosts/opencode-move.mjs');
  // The service reader, which imports the usage reader leaf and the write grant leaf beside node: built-ins and nothing
  // else, held below.
  allowed.add('../lib/hosts/opencode-service.mjs');
  allowed.delete('./agent-export.mjs');
  // Only the standalone Node check loads project settings, never the bridge.
  allowed.delete('./triage-confirm.mjs');
  assert.deepEqual(specifiersOf(readFileSync(path.join(dir, 'agent-export.mjs'), 'utf8'))
    .filter(each => !each.startsWith('node:')), ['./agents.mjs']);
  for (const name of files.filter((each) => each.endsWith('.mjs'))) {
    const text = readFileSync(path.join(dir, name), 'utf8');
    if (name === 'triage-confirm.mjs') {
      assert.deepEqual(specifiersOf(text), ['node:crypto', 'node:fs', 'node:path', '../lib/config.mjs', '../lib/project.mjs', '../lib/fs.mjs']);
    } else {
      for (const specifier of specifiersOf(text)) assert.ok(specifier.startsWith('node:') || allowed.has(specifier), `${name} imports ${specifier}`);
    }
    assert.doesNotMatch(text, /\brequire\(/u, name);
  }
  assert.deepEqual(specifiersOf(readFileSync(path.join(dir, 'bridge.mjs'), 'utf8')).filter((each) => !each.startsWith('node:')),
    ['../lib/deadline.mjs', '../lib/hosts/opencode-move.mjs', '../lib/hosts/opencode-names.mjs', '../lib/hosts/opencode-service.mjs', '../lib/hosts/opencode-setup.mjs', '../lib/hosts/opencode-transcript.mjs', '../lib/stop-review-loop.mjs', './call.mjs', './environment.mjs', './briefs.mjs', './output.mjs', './route-select.mjs', './routes.mjs', './session-hooks.mjs']);
  const translator = readFileSync(path.join(dir, '../lib/hosts/opencode-move.mjs'), 'utf8');
  assert.deepEqual(specifiersOf(translator).filter((each) => !each.startsWith('node:')), ['./opencode-names.mjs']);
  assert.doesNotMatch(translator, /\brequire\(/u);
  const service = readFileSync(path.join(dir, '../lib/hosts/opencode-service.mjs'), 'utf8');
  assert.deepEqual(specifiersOf(service).filter((each) => !each.startsWith('node:')), ['../write-grant.mjs', './opencode-grants.mjs', './opencode-transcript.mjs']);
  // The grants' keys, which the service module checks a grant against: no import at all.
  assert.deepEqual(specifiersOf(readFileSync(path.join(dir, '../lib/hosts/opencode-grants.mjs'), 'utf8')), []);
  assert.doesNotMatch(service, /\brequire\(/u);
  // The compact write's grant, which the service module takes before it reads the record: node: built-ins alone.
  const grant = readFileSync(path.join(dir, '../lib/write-grant.mjs'), 'utf8');
  assert.deepEqual(specifiersOf(grant).filter((each) => !each.startsWith('node:')), []);
  assert.doesNotMatch(grant, /\brequire\(/u);
  assert.deepEqual(specifiersOf(readFileSync(path.join(dir, 'output.mjs'), 'utf8')).filter((each) => !each.startsWith('node:')), ['../lib/hook-result.mjs']);
  assert.deepEqual(specifiersOf(readFileSync(path.join(dir, 'call.mjs'), 'utf8')).filter(each => !each.startsWith('node:')), ['../lib/review-dispatch.mjs']);
  // The route rows, which the OpenCode adapter reads as well, and an adapter imports only leaf modules: no import at all.
  assert.deepEqual(specifiersOf(readFileSync(path.join(PLUGIN, 'lib/hosts/opencode-guard-rows.mjs'), 'utf8')), []);
  for (const half of ['agents.mjs', 'route-select.mjs', 'skill-catalog.mjs']) {
    assert.deepEqual(specifiersOf(readFileSync(path.join(dir, half), 'utf8')).filter((each) => !each.startsWith('node:')), [], `${half} imports node: built-ins alone`);
  }
});

test('each lib leaf the bridge may import imports node: built-ins alone', () => {
  for (const leaf of LIB_LEAVES) {
    const text = readFileSync(path.join(PLUGIN, leaf), 'utf8');
    for (const specifier of specifiersOf(text)) assert.match(specifier, /^node:/u, `${leaf} imports ${specifier}`);
    assert.doesNotMatch(text, /\brequire\(/u, leaf);
  }
  assert.deepEqual(specifiersOf("import { x } from '../y.mjs';\nimport './side.mjs';\nawait import('z');"), ['../y.mjs', './side.mjs', 'z'], 'the scan sees each form');
});

test('OpenCode classifies every shipped skill exactly once', () => {
  for (const [id, reason] of excluded) assert.match(reason, /\S/u, id);

  const root = path.join(PLUGIN, 'skills');
  const shipped = readdirSync(root).filter(id => existsSync(path.join(root, id, 'SKILL.md')));
  const classified = [...offeredSkills, ...unavailableSkills];
  assert.deepEqual([offeredSkills.length, manualSkills().size, excluded.length, attended.length, unavailableSkills.length], [39, 8, 0, 10, 1]);
  assert.deepEqual(classified.sort(), shipped.sort());
});

// A skill left out needs a reason that outlives the session that left it out, and the only reason that holds is a
// capability this host does not deliver. Prose in a doc drifts; a key of `capabilities` does not, so each entry names
// one and the field is read from the adapter rather than restated. Without this case an absence is a judgement call
// nobody can re-check, which is how `lesson-triage` sat out of the catalog with no stated reason at all.
// A skill left out needs a reason that outlives the session that left it out, and the only reason that holds is a
// capability this host does not deliver. An earlier version of this case demanded that every entry name a field the
// adapter *has*, then exempted the one name in the list - for its only member it reduced to a string equal to itself.
// The structure was inverted as well: an absence decided by a field the adapter does not declare can never satisfy a
// presence test, so every future entry of that kind would have needed another exemption. So an entry says how its
// capability decides - `value`, a field whose contents state the position, or `absence`, a field the adapter does not
// declare at all - and each is checked the way it claims, with nothing exempted.
test('every skill OpenCode is not offered names a capability of this host that decides it', async () => {
  const { default: opencode } = await import('../plugins/aidrian/lib/hosts/opencode.mjs');
  assert.deepEqual(absent.map(([id]) => id).sort(), [...unavailableSkills].sort(),
    'the stated absences are exactly the skills the catalog leaves out');
  assert.ok(absent.length > 0, 'there is at least one absence to check');
  for (const [id, capability, by, why] of absent) {
    assert.ok(['value', 'absence'].includes(by), `${id}: ${by} is not how a capability can decide`);
    const declared = Object.hasOwn(opencode.capabilities, capability);
    if (by === 'value') assert.ok(declared, `${id}: capabilities.${capability} is not a field of the OpenCode adapter`);
    else assert.ok(!declared, `${id}: capabilities.${capability} is declared, so its absence cannot be the reason`);
    assert.ok(why.length > 80, `${id}: the reason is too short to be read as one`);
    assert.ok(!offeredSkills.includes(id), id);
  }
  // Both limbs really discriminate, checked against this adapter: a declared field fails the absence test and an
  // undeclared one fails the presence test, so neither reduces to a name equal to itself.
  assert.ok(Object.hasOwn(opencode.capabilities, 'mergeGuard') && !Object.hasOwn(opencode.capabilities, 'projectStart'),
    'the adapter declares one of these and not the other, so the two limbs are told apart');
  // `mergeGuard` is what makes `autopilot` stop at the draft rather than what keeps it out: it is offered, with a body
  // that keeps the phases needing nothing absent. The reading that once excluded it - `unguarded` then ending "Never run
  // unattended" - is retracted, because attendance is the condition every offered skill here already runs under, so it
  // is asserted below as the condition the body runs under and never as a reason to exclude anything.
  assert.equal(opencode.capabilities.mergeGuard, false, 'this host delivers no merge guard, so a body stops before a merge');
  assert.match(opencode.capabilities.unguarded.what, /Its skills run with a Human attending;/u,
    'and states the attendance condition every offered skill here runs under');
  for (const id of ['autopilot', 'pr-merge-when-green', 'pr-auto-merge']) {
    assert.ok(offeredSkills.includes(id), `${id} is offered despite that flag, which is why it is not an absence`);
  }
});

test('knowledge update researchers named by the evidence guide are exportable on OpenCode', async () => {
  const { agentSnippet } = await import('../plugins/aidrian/opencode/agent-export.mjs');
  const guide = readFileSync(path.join(PLUGIN, 'skills/knowledge-update/references/evidence.md'), 'utf8');
  const ids = [...guide.matchAll(/Dispatch `([\w-]+)`/gu)].map(match => `aidrian-${match[1]}`);
  assert.deepEqual(ids, ['aidrian-explorer', 'aidrian-github-archaeologist']);
  assert.deepEqual(Object.keys(agentSnippet(ids).agents), ids);
});

test('the published OpenCode skill list matches the registered catalog', () => {
  const guide = readFileSync(path.join(PLUGIN, '../../docs/agents-and-skills.md'), 'utf8');
  const list = guide.match(/On \[OpenCode\]\(providers\/opencode\.md#limits\), the plugin offers ([^.]+)\./u);
  assert.ok(list);
  assert.deepEqual([...list[1].matchAll(/`([\w-]+)`/gu)].map(match => match[1]), offeredSkills);
  // The same sentence names which of them load only by ID, in the order the catalog offers them.
  const request = list[1].match(/and by explicit request (.+)$/su);
  assert.ok(request, 'the list says which skills load only by explicit request');
  assert.deepEqual([...request[1].matchAll(/`([\w-]+)`/gu)].map(match => match[1]), attended);
});

// Three counts a reader acts on, so none of them is prose a check skips. The absent skills are the ones a person
// can start on another host and OpenCode never registers; both merge skills left that set when the catalog
// started offering them, which granted no authority and is why the sentence says so.
test('the published OpenCode counts are the catalog it describes', () => {
  const guide = readFileSync(path.join(PLUGIN, '../../docs/agents-and-skills.md'), 'utf8');
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const initial = offeredSkills.length - attended.length;
  const total = offeredSkills.length + unavailableSkills.length;
  // The last clause agrees with its own count: one absence is "one is absent", and the sentence a reader meets must be
  // English, not a template. The count is still the catalog's, which is what this case is for.
  const absences = unavailableSkills.length === 1 ? 'one is absent' : `${words[unavailableSkills.length]} are absent`;
  assert.ok(guide.includes(`Of ${total} skills, ${initial} appear initially, ${words[attended.length]} load only by ID ` +
    `and ${absences}.`), 'the counts in docs/agents-and-skills.md follow the catalog');
  const host = readFileSync(path.join(PLUGIN, '../../docs/providers/opencode.md'), 'utf8');
  const row = host.match(/^\| Startup and skills \|.*$/mu);
  assert.ok(row && row[0].includes(`${words[attended.length][0].toUpperCase()}${words[attended.length].slice(1)} skills load by explicit ID`), row?.[0]);
  for (const id of ['pr-auto-merge', 'pr-merge-when-green']) {
    assert.ok(host.includes(`- \`${id}\`: `), `the attended-skills section states ${id}'s limits`);
    assert.ok(host.includes(`A project \`${id}\` wins over the plugin's`), `${id}'s project override is disclosed`);
  }
});

test('registered plan-review leads to shared quorum triggers and role resolution without running Codex', async t => {
  const { cli, project, write } = await import('./quorum-fixture.mjs');
  const { root } = project(t);
  const skills = new Map();
  await server.setup({ ...fakeContext(), skill: { transform(apply) {
    apply({ get: id => skills.get(id), add: entry => skills.set(entry.id, entry) });
  } } });
  const review = skills.get('plan-review').content;
  assert.match(review, /`--quorum`: run step 3b on any plan\. `--no-quorum`: skip it/u);
  assert.match(review, /When a gate in step 3 ran, or the plan names a decision-record path or the `adr-writer` skill, load the `quorum` skill/u);
  assert.match(review, /`references\/ledger\.md` § Under plan-review/u);
  const quorum = skills.get('quorum');
  assert.match(quorum.content, /the plan `plan-review` passes[^|\n]*\| `plan`/u);
  assert.match(quorum.content, /once a `codex` call exits non-zero, that run and\nevery later run of the role go to the fallback agent/u);
  const ref = quorum.content.match(/\]\((references\/ledger\.md)\)/u)[1];
  const ledger = readFileSync(path.resolve(path.dirname(quorum.path), ref), 'utf8');
  const triggers = ledger.split('## Under plan-review\n')[1].split('\n## ')[0];
  for (const phrase of ['`critical flow gate` or `security gate`', 'decision-record path or the `adr-writer` skill',
    'passed `--quorum`', '`--no-quorum`, a missing `quorum` skill, or no trigger skips the run']) {
    assert.ok(triggers.includes(phrase), phrase);
  }
  const roles = async () => {
    const result = await cli(['quorum', 'roles', 'plan'], { cwd: root });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const defaults = await roles();
  assert.deepEqual(defaults.roles.A, { provider: 'agent', agent: 'code-reviewer', fallback: null });
  assert.deepEqual(defaults.roles.B, { provider: 'codex', agent: null, fallback: 'product-manager' });
  assert.deepEqual(defaults.judge, { agent: 'architect' });
  write(root, '.aidrian/config.json', JSON.stringify({ version: 1, quorum: { plan: { b: { provider: 'agent' } } } }));
  const configured = await roles();
  assert.deepEqual(configured.roles.B, { provider: 'agent', agent: defaults.roles.B.fallback, fallback: null });
  assert.deepEqual(configured.roles.A, defaults.roles.A);
  assert.deepEqual(configured.judge, defaults.judge);
});

test('a deferred skill transform survives a rejected entry and preserves a project definition', async () => {
  let apply;
  await server.setup({ ...fakeContext(), skill: { transform(fn) { apply = fn; } } });
  const added = [];
  const existing = ['lesson', ...limited];
  apply({ get: (id) => existing.includes(id), add({ id }) {
    if (id === 'adr-writer') throw new Error('unavailable');
    added.push(id);
  } });
  assert.deepEqual(added, offeredSkills.filter(id => !existing.includes(id) && id !== 'adr-writer'));
});

test('the server offers knowledge with its own references, preserves existing skills and tolerates registration failures', async () => {
  const context = fakeContext();
  const skills = new Map();
  const editor = { get: (name) => skills.get(name), add: (skill) => skills.set(skill.id, skill) };
  context.skill = { transform: (apply) => apply(editor) };
  await server.setup(context);
  assert.deepEqual([...skills.keys()], offeredSkills);
  const writer = skills.get('agent-issue-writer');
  assert.match(writer.content, /draft_only/u);
  for (const ref of ['issue-body.md', 'action-plan.md', 'linear.md']) {
    assert.ok(readFileSync(path.join(path.dirname(writer.path), 'references', ref), 'utf8').trim());
  }
  const quorum = skills.get('quorum');
  for (const ref of ['modes/plan.md', 'references/briefs.md', 'references/ledger.md']) {
    assert.ok(quorum.content.includes(ref));
    assert.ok(readFileSync(path.join(path.dirname(quorum.path), ref), 'utf8').trim());
  }
  const design = skills.get('design-import');
  const update = skills.get('knowledge-update');
  for (const ref of ['steps/extend.md', 'steps/generate.md', 'steps/refresh.md', 'references/evidence.md']) {
    assert.ok(update.content.includes(ref));
    assert.ok(readFileSync(path.join(path.dirname(update.path), ref), 'utf8').trim());
  }
  assert.match(update.content, /Write nothing before the user approves/u);
  assert.match(update.content, /asks before it commits/u);
  for (const name of ['explorer-outcomes', 'plan-requirements', 'final-report']) {
    const ref = `references/${name}.md`;
    assert.ok(design.content.includes(ref));
    assert.ok(readFileSync(path.join(path.dirname(design.path), ref), 'utf8').trim());
  }
  const feedback = skills.get('pr-product-feedback');
  assert.match(feedback.content, /read-only `product-manager`/u);
  assert.match(feedback.content, /never run `--by human` or post a limited comment/u);
  for (const name of ['comment-format', 'recheck-run', 'in-a-flow', 'post-and-ask']) {
    assert.ok(existsSync(path.join(path.dirname(feedback.path), `references/${name}.md`)));
  }
  // Both merge skills are registered, each behind a notice that states the host refusal. Registration is not authority:
  // test/merge-host-capabilities.test.mjs holds the gate's verdict on OpenCode beside this.
  for (const id of ['pr-auto-merge', 'pr-merge-when-green']) {
    assert.equal(skills.get(id).autoinvoke, false, id);
    assert.match(skills.get(id).content, /^OpenCode: explicit Human request only\./u, id);
    assert.match(skills.get(id).content, /delivers no merge guard/u, id);
  }
  assert.match(skills.get('worktree-integrate').content, /Dispatch `integrator`/u);
  const manual = manualSkills();
  for (const [id, entry] of skills) {
    // A skill only a person can start is registered only as an attended one; a notice may restrict it further.
    if (manual.has(id)) assert.ok(attended.includes(id), id);
    assert.equal(entry.autoinvoke, attended.includes(id) ? false : undefined, id);
    const restriction = manual.has(id) ? 'disable-model-invocation: true\n' : '';
    assert.equal(entry.path, path.join(PLUGIN, 'skills', id, 'SKILL.md'));
    // A merge skill's description is replaced for this host too, for the same reason as its body: a human-facing
    // surface renders it when the ID is named, so the shared one would advertise a capability this host lacks.
    // Only the replaced ids are compared here: falling back to the entry's own value made the expectation the actual
    // for the other 35, an assertion that reads as covering every skill while testing nothing. The rest are covered by
    // the header comparison below, which takes the description from the file.
    const shown = shownDescription(id);
    if (shown !== null) assert.equal(entry.description, shown, id);
    const sharedDescription = shown === null ? entry.description
      : readFileSync(entry.path, 'utf8').match(/^description: (.+)$/mu)[1];
    const header = `---\nname: ${entry.name}\ndescription: ${sharedDescription}\n${restriction}---\n\n`;
    const source = readFileSync(entry.path, 'utf8').replaceAll('\r\n', '\n');
    assert.ok(source.startsWith(header));
    // A merge skill's steps are replaced for this host, by a file of its own name, so the delivered body is that file
    // and not the shared one. The path stays the shared SKILL.md: the host takes the skill's base directory from it.
    const replaced = path.join(PLUGIN, 'opencode/skill-bodies', `${id}.md`);
    const body = existsSync(replaced) ? readFileSync(replaced, 'utf8').replaceAll('\r\n', '\n') : source.slice(header.length);
    if (!limited.includes(id)) assert.equal(entry.content, body);
    else {
      assert.ok(entry.content.endsWith(`\n\n${body}`));
      checkNotice(id, entry.content.slice(0, -body.length));
      const other = limited.find(name => name !== id);
      assert.throws(() => checkNotice(other, entry.content.slice(0, -body.length)));
    }
  }
  const skill = skills.get('knowledge');
  assert.equal(skill.path, path.join(PLUGIN, 'skills/knowledge/SKILL.md'));
  assert.match(skill.description, /project's rules/u);
  assert.match(skill.content, /^# Project knowledge/u);
  assert.ok(existsSync(path.join(path.dirname(skill.path), 'references/code-style.md')));
  skills.set('knowledge', { name: 'existing' });
  const projectImport = { name: 'project import' };
  skills.set('design-import', projectImport);
  const projectUpdate = { name: 'project update' };
  skills.set('knowledge-update', projectUpdate);
  const projectScreenshot = { name: 'project screenshot' };
  skills.set('pr-screenshot', projectScreenshot);
  await server.setup({ ...fakeContext(), skill: context.skill });
  assert.equal(skills.get('pr-screenshot'), projectScreenshot);
  assert.equal(skills.get('knowledge-update'), projectUpdate);
  assert.equal(skills.get('design-import'), projectImport);
  assert.equal(skills.get('knowledge').name, 'existing');
  const failed = fakeContext();
  failed.skill = { transform: async () => { throw new Error('unavailable'); } };
  await server.setup(failed);
  assert.ok(failed.hooks.context);
});

test('only boolean true enables session guards and plugin options cannot replace the registry', async () => {
  for (const sessionGuards of [undefined, false, 'true', 1, {}, true]) {
    const context = fakeContext();
    context.options = { sessionGuards, guards: [], events: BLOCKING, node: null };
    await server.setup(context);
    assert.equal(Object.hasOwn(context.hooks, 'execute.before'), sessionGuards === true);
    assert.ok(context.hooks['experimental.idle']);
  }
});

// Offering the session guards is not enabling them. The offer itself is text in the `harness-setup` skill, which
// test/config-recipes.test.mjs holds to its words; this case holds the other half, that an offer declined, or never
// answered because nobody was there, leaves exactly the install a consumer who was never offered the choice has. It
// runs the published entry for every shape such an answer leaves on it, and pins both the callbacks it registers and
// the scripts they run. Only the boolean the plugin consumes adds the blocking callback.
test('a declined or unasked session-guard offer delivers the default install`s routes, and only true adds the blocking one', async () => {
  const delivered = async (options) => {
    const context = fakeContext();
    if (options !== undefined) context.options = options;
    await server.setup(context);
    return Object.keys(context.hooks).sort();
  };
  const unoffered = ['compaction', 'context', 'create.before', 'execute.after', 'experimental.idle', 'prompt'];
  assert.deepEqual(await delivered(undefined), unoffered, 'the entry `opencode plugin add` writes, which asks nothing');
  assert.deepEqual(await delivered({}), unoffered, 'an entry with options and no answer among them');
  for (const sessionGuards of [false, 'false', 'true', 'no', 'off', 0, 1, null, {}, []]) {
    assert.deepEqual(await delivered({ sessionGuards }), unoffered, `sessionGuards: ${JSON.stringify(sessionGuards)}`);
  }
  assert.deepEqual(await delivered({ sessionGuards: true }), [...unoffered, 'execute.before'].sort(),
    'the answer the offer defaults away from is the only one that adds a blocking route');
  // The scripts those callbacks run are pinned by the case that owns them, 'the bridge can run the session start and
  // the after-hooks of the tools the leaf names alone on OpenCode': DELIVERED is a module constant no call here moves.
});

test('server setup ignores additional arguments from the host', async () => {
  assert.deepEqual(Object.keys(server), ['id', 'setup']);
  assert.equal(server.id, 'aidrian');
  const context = fakeContext();
  const spawn = fakeSpawn();
  const notices = [];
  assert.equal(await server.setup(context, { spawn: spawn.spawn, node: null, routes: path.join(ROOT, 'no-routes.json'), events: BLOCKING, notices }), undefined);
  assert.deepEqual(Object.keys(context.hooks).sort(), ['compaction', 'context', 'create.before', 'execute.after', 'experimental.idle', 'prompt'], 'a second argument is no seam: the plugin`s own routes and events register');
  assert.deepEqual(notices, []);
});

// The plugin folder is the package OpenCode installs by Git specifier: private, so no npm publish can happen, its version
// aidrian's own, and exports naming the server entry. No type (it would change how Node reads the eval fixtures' .js),
// no files (the package holds what the other hosts install), and no bin, dependencies, or install scripts.
test('the plugin folder`s package.json is private, aidrian`s version, and exports the server entry, with no other field', async () => {
  const manifest = JSON.parse(readFileSync(path.join(PLUGIN, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest), ['name', 'version', 'private', 'description', 'license', 'exports']);
  assert.equal(manifest.name, 'aidrian');
  assert.equal(manifest.private, true);
  assert.equal(manifest.version, JSON.parse(readFileSync(path.join(PLUGIN, 'plugin.json'), 'utf8')).version);
  assert.match(manifest.description, /OpenCode 2\.0 and later/u);
  assert.equal(manifest.license, 'Apache-2.0');
  assert.deepEqual(manifest.exports, { '.': './opencode/server.mjs', './embedded': './opencode/embedded.mjs' });
  const embedded = await import(path.join(PLUGIN, manifest.exports['./embedded']));
  assert.deepEqual(Object.keys(embedded), ['createEmbeddedPlugin']);
  assert.equal(embedded.createEmbeddedPlugin, createEmbeddedPlugin);
  const entry = path.join(PLUGIN, manifest.exports['.']);
  assert.ok(existsSync(entry), entry);
  const loaded = (await import(entry)).default;
  assert.deepEqual(Object.keys(loaded), ['id', 'setup']);
  assert.equal(loaded.id, 'aidrian');
  assert.equal(typeof loaded.setup, 'function');
});

// OpenCode installs the plugin folder's tracked files by Git specifier, and an ignore file there narrows what a Git or
// npm install takes: an `.npmignore` anywhere, or a `.gitignore` outside `evals/`, where each of the two tracked eval
// fixtures narrows its own fixture folder only, and a third there needs this list changed. A walk of the folder on disk, so
// an ignore file not yet tracked fails too.
const IGNORE_FIXTURES = ['evals/harness-setup-rerun/fixture/.gitignore', 'evals/product-quorum-auto-start-off/fixture/.gitignore'];
// Skipped: the folders the repository's .gitignore names, `node_modules` anywhere and `results` below `evals/`, which no
// install takes. The walk checks a folder before it descends, so it never reads inside one; `read` lists one folder.
const ignored = (each) => each.split('/').includes('node_modules') || (each.startsWith('evals/') && each.split('/').includes('results'));
function ignoreFiles(root, rel = '', read = readdirSync) {
  const found = [];
  for (const entry of read(path.join(root, rel), { withFileTypes: true })) {
    const each = rel ? `${rel}/${entry.name}` : entry.name;
    if (ignored(each)) continue;
    if (entry.isDirectory()) found.push(...ignoreFiles(root, each, read));
    else if (['.npmignore', '.gitignore'].includes(entry.name)) found.push(each);
  }
  return rel ? found : found.sort();
}
const narrowing = (files) => files.filter((each) => path.posix.basename(each) === '.npmignore' || !each.startsWith('evals/'));

test('the plugin folder holds no .npmignore, and no .gitignore but the two eval fixtures, so a Git install takes every tracked file', () => {
  const files = ignoreFiles(PLUGIN);
  assert.deepEqual(narrowing(files), []);
  assert.deepEqual(files.filter((each) => each.startsWith('evals/')), IGNORE_FIXTURES, 'a new ignore file below evals/ is added here on purpose');
  assert.deepEqual(narrowing(['lib/.npmignore', 'evals/x/.npmignore', 'scripts/.gitignore', '.gitignore', ...IGNORE_FIXTURES]),
    ['lib/.npmignore', 'evals/x/.npmignore', 'scripts/.gitignore', '.gitignore']);
});

// A folder the walk skips is never listed: the walk's `read` records each folder it is given.
test('the ignore-file walk never lists a node_modules or evals results folder, or one inside them', () => {
  const root = mkdtempSync(path.join(ROOT, 'ignore-walk-'));
  for (const dir of ['node_modules/x', 'evals/a/results/y']) {
    mkdirSync(path.join(root, dir), { recursive: true });
    writeFileSync(path.join(root, dir, '.gitignore'), '');
  }
  mkdirSync(path.join(root, 'lib'));
  writeFileSync(path.join(root, 'lib', '.npmignore'), '');
  const listed = [];
  const read = (dir, options) => {
    listed.push(dir);
    return readdirSync(dir, options);
  };
  assert.deepEqual(ignoreFiles(root, '', read), ['lib/.npmignore']);
  const skipped = [path.join(root, 'node_modules'), path.join(root, 'evals', 'a', 'results')];
  assert.deepEqual(listed.filter((dir) => skipped.some((each) => dir === each || dir.startsWith(`${each}${path.sep}`))), []);
  assert.ok(listed.includes(path.join(root, 'lib')), listed.join('\n'));
});

// The scripts the bridge can run: the generated routes it selects on each of its hooks for a name the leaf can return,
// an MCP tool's among them, and each route of an event of EVENTS that names no tool, as the session start's.
const ENABLED = GENERATED.filter((route) => admits(route));
const DELIVERED = [...new Set([
  ...Object.values(EVENTS).flatMap((hook) => [...STANDARD_NAMES, 'mcp__server__tool'].flatMap((name) => selectRoutes(ENABLED, EVENTS, hook, name))),
  ...ENABLED.filter((route) => route.matcher === null && Object.hasOwn(EVENTS, route.event)),
].map((route) => route.script))].sort();

function replayPreTool(fixture, verdict, standard) {
  test(`recorded ${fixture} ${verdict} routes native input to every matching session guard`, async () => {
    const file = path.join(REPO, `test/fixtures/hosts/opencode/${fixture}-${verdict}.json`);
    const { pre, script } = JSON.parse(readFileSync(file, 'utf8'));
    const { version, info: { name, namespace }, model, provider, started_at: started } = pre.opencode;
    const sessionID = pre.agent_id ?? pre.session_id;
    const sessions = {};
    if (pre.agent_id) sessions[sessionID] = { parentID: pre.session_id, location: { directory: SESSION_DIR } };
    // A recorded shell call carries its root session's creation time, which the bridge takes from the walk to the root.
    if (started !== undefined) sessions[pre.session_id] = { location: { directory: SESSION_DIR }, time: { created: started } };
    const messages = {};
    if (model) messages[sessionID] = [{ type: 'assistant', id: 'm1', model: { id: model, providerID: provider } }];
    const context = fakeContext({ app: { ...APP, version }, sessions, messages });
    const spawn = fakeSpawn();
    await setup(context, { guards: SESSION_GUARDS, spawn: spawn.spawn, env: ENV, node: process.execPath });
    const event = beforeEvent({ tool: pre.tool_name, sessionID, id: pre.tool_use_id, input: structuredClone(pre.tool_input) });
    if (namespace) event.info = { name, options: { namespace } };
    if (model) event.messageID = 'm1';
    await context.hooks['execute.before'](event);
    assert.deepEqual(event.input, pre.tool_input);

    const before = spawn.calls.filter(call => sent(call).hook_event_name === 'PreToolUse');
    const ran = before.map(call => path.basename(call.args[0])).sort();
    assert.ok(ran.includes(script), script);
    assert.deepEqual(ran, matchingScripts(['PreToolUse'], standard));
    for (const call of before) {
      const payload = sent(call);
      assert.deepEqual(payload, { ...pre, cwd: SESSION_DIR });
      assert.equal(opencode.hookInput(payload).tool_name, standard);
    }
  });
}

for (const verdict of ['refusal', 'control']) {
  replayPreTool('agent-gates', verdict, 'Write');
  replayPreTool('write', verdict, 'Write');
  replayPreTool('edit', verdict, 'Edit');
  replayPreTool('patch', verdict, 'Edit');
  replayPreTool('tracker', verdict, 'mcp__linear__save_issue');
  replayPreTool('ask', verdict, 'AskUserQuestion');
  const action = verdict === 'refusal' ? 'merge_pull_request' : 'add_issue_comment';
  for (const prefix of ['', 'child-']) {
    replayPreTool(`${prefix}bash`, verdict, 'Bash');
    replayPreTool(`${prefix}github`, verdict, `mcp__github__${action}`);
    replayPreTool(`${prefix}plugin-github`, verdict, `mcp__plugin_github__${action}`);
  }
}

// Whether a hooks.json matcher fires on the tool `name` as Claude Code reads it (code.claude.com/docs/en/hooks): "*", empty,
// or none on every tool; only letters, digits, _, -, spaces, commas, and | a list of exact names split on | or ,; any
// other a regular expression that may match anywhere in the name.
const hooksJsonFires = (matcher, name) => {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (/^[A-Za-z0-9_ ,|-]+$/u.test(matcher)) return matcher.split(/\s*[|,]\s*/u).includes(name);
  return new RegExp(matcher, 'u').test(name);
};

function matchingScripts(events, name) {
  return [...new Set(events.flatMap(event => HOOKS[event].filter(group => hooksJsonFires(group.matcher, name))
    .flatMap(group => group.hooks.map(hook => /scripts\/(hook-[\w-]+\.mjs)/u.exec(hook.command)[1]))))].sort();
}

// Conformance: each OpenCode call the tests hold a payload of runs the scripts hooks.json fires on the name the adapter
// reads from the payload the bridge sends, and a call whose name the leaf cannot read, as an MCP tool's with no info,
// runs none and is counted unguarded. The tool events of EVENTS alone (AFTER_ONLY): the session start, which runs once
// before a session's first call, has its own tests. The fixture's shell call, the adapter tests' shell call, each tool of the leaf's
// table, OpenCode's read tool, and an MCP tool, with no info and with info that carries fields the leaf drops.
test('the bridge runs on each OpenCode call the scripts hooks.json fires on the name the adapter reads from its payload', async () => {
  const fixture = JSON.parse(readFileSync(path.join(REPO, 'test/fixtures/hosts/opencode/bash-post.json'), 'utf8')).post;
  const fromPayload = (post) => shellEvent({ tool: post.tool_name, sessionID: post.session_id, id: post.tool_use_id, input: { ...post.tool_input, workdir: PROJECT_DIR }, result: post.tool_response });
  const events = [
    fromPayload(fixture),
    shellEvent({ input: { command: 'gh pr view 3', workdir: PROJECT_DIR } }),
    shellEvent({ tool: 'edit', input: { path: 'a.md', oldString: 'a', newString: 'b' } }),
    shellEvent({ tool: 'write', input: { path: 'a.md', content: 'x' } }),
    shellEvent({ tool: 'patch', input: { patchText: '*** Begin Patch\n*** End Patch\n' } }),
    shellEvent({ tool: 'read', input: { filePath: '/x' } }),
    shellEvent({ tool: 'linear_save_issue', input: { title: 'x' } }),
    shellEvent({ tool: 'linear_save_issue', input: { title: 'x' }, info: { namespace: 'linear', title: 'Save issue', secret: 'hush' } }),
    shellEvent({ tool: 'linear_save_issue', input: { title: 'x' }, info: { name: 'save_issue', options: { namespace: 'linear' }, secret: 'hush' } }),
    shellEvent({ tool: 'subagent', input: { agent: 'build', description: 'x', prompt: 'y' } }),
    shellEvent({ info: { namespace: 'builtin', secret: 'hush' } }),
  ];
  for (const event of events) {
    const trace = path.join(ROOT, `trace-conformance-${event.tool}-${events.indexOf(event)}.jsonl`);
    const { calls, fire } = await bridge({ context: fakeContext({ app: APP }), env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
    await fire(event);
    const ran = calls.map((call) => path.basename(call.args[0])).sort();
    const payload = { hook_event_name: 'PostToolUse', opencode: { version: APP.version, info: infoRead(event.info) }, session_id: event.sessionID, cwd: PROJECT_DIR, tool_name: event.tool, tool_input: event.input };
    const name = opencode.hookInput(payload).tool_name;
    const expected = matchingScripts(Object.keys(AFTER_ONLY), name);
    assert.deepEqual(ran, expected, `${event.tool} as ${name}`);
    for (const call of calls) {
      assert.deepEqual(sent(call).opencode.info, infoRead(event.info), 'the info sent is the info the routes were picked by');
      assert.deepEqual(opencode.hookInput(sent(call)).tool_name, name, 'the adapter reads the name the bridge picked');
    }
    const unguarded = traceLines(trace).filter((line) => line.status === 'unguarded');
    if (standardToolName(event.tool, infoRead(event.info)) === null) assert.deepEqual([ran, unguarded.length], [[], 1], event.tool);
    else assert.equal(unguarded.length, 0, event.tool);
  }
});

// The OpenCode page (docs/providers/opencode.md) says which hooks run there: its Hooks table has one row for each
// script hooks.json runs, and its yes rows are the scripts the bridge can run (DELIVERED), so a route or a hook added
// without the page fails here. The optional registry must match the opt-in rows separately.
const PAGE = readFileSync(path.join(REPO, 'docs/providers/opencode.md'), 'utf8');

test('the OpenCode page reports setup counts from the bridge trace', async () => {
  const row = PAGE.split('\n').find((line) => line.startsWith('| `setup` |'));
  const degraded = 'No Node or unreadable route list';
  for (const [index, [label, options]] of [
    ['Default', {}],
    ['Session guards', { guards: SESSION_GUARDS }],
    [degraded, { node: null }],
    [degraded, { routes: path.join(ROOT, 'absent-routes.json') }],
  ].entries()) {
    const trace = path.join(ROOT, `guide-setup-${index}.jsonl`);
    await setup(fakeContext(), { node: process.execPath, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace }, ...options });
    const { status } = traceLines(trace).find((line) => line.step === 'setup');
    assert.match(row, new RegExp(`${label}: ${status}\\b`, 'iu'));
  }
});
const hooksJsonScripts = () => {
  const { hooks } = JSON.parse(readFileSync(path.join(PLUGIN, 'hooks/hooks.json'), 'utf8'));
  const commands = Object.values(hooks).flat().flatMap((entry) => entry.hooks.map((hook) => hook.command));
  return new Set(commands.map((command) => /scripts\/(hook-[\w-]+\.mjs)/u.exec(command)?.[1]).filter(Boolean));
};
// The rows of the Hooks section's first table, { script, runs, verified }, by its header's column names. The section's
// later tables, such as its payload fields, are not this one.
function hookRows(page) {
  const section = sectionLines(page, 'Hooks');
  const start = section.findIndex((line) => line.startsWith('|'));
  const end = section.findIndex((line, at) => at > start && !line.startsWith('|'));
  const lines = section.slice(start, end === -1 ? undefined : end);
  const cells = (line) => line.slice(1, -1).split('|').map((cell) => cell.trim());
  const header = cells(lines[0]);
  assert.deepEqual(header, ['Script', 'Installed route', 'Runs on OpenCode', 'Native equivalent', 'Verified', 'Outstanding or why none']);
  return lines.slice(2).map(cells).map(([script, route, runs, native, verified, why]) =>
    ({ script: script.replaceAll('`', ''), route, runs, native, verified, why }));
}

// The Installed route cell of a row, from the routes `npm run build` wrote for that script and the OpenCode callback
// each event registers on (HOOKS), so a route added, dropped, or moved to another callback fails the page instead of
// diverging from it unread. The cell carries no matcher, which for the GitHub hook is 700 characters of names: it
// carries how many matchers an event has, which is what changes when a matcher is added or removed.
// A matcher that is a plain list of tool names, as the build writes it (`^(?:A|B)$`), and holds no name the leaf
// returns can match no call here, which the cell says: the route ships and nothing reaches its script. A matcher of
// any other shape, such as the MCP patterns, is read as reachable, since no table here says which servers an install
// connects. What the cell does not carry: the matcher text itself, a route's timeout, and its arguments, so a changed
// matcher that keeps its count, a changed timeout, and a changed flag all pass.
const NAME_LIST = /^\^\(\?:([A-Za-z0-9_|-]+)\)\$$/u;
const unmatchable = (routes) => routes.every((route) => {
  const names = NAME_LIST.exec(route.matcher ?? '')?.[1].split('|');
  return names ? names.every((name) => !STANDARD_NAMES.includes(name)) : false;
});
function routeCell(routes) {
  const counts = new Map();
  for (const route of routes) counts.set(route.event, (counts.get(route.event) ?? 0) + 1);
  const entries = [...counts].map(([event, count]) =>
    `\`${event}\` on \`${OPENCODE_HOOKS[event]}\`${count > 1 ? ` (${count} matchers)` : ''}`);
  return `${entries.join(', ')}${unmatchable(routes) ? ', no call matches' : ''}`;
}

test('the bridge can run the session start, both idle stops, and the after-hooks of the tools the leaf names on OpenCode', () => {
  assert.deepEqual(DELIVERED, ['hook-agent-post.mjs', 'hook-bash-post.mjs', 'hook-markdown-wrap.mjs', 'hook-session-end.mjs', 'hook-session-start.mjs', 'hook-stop.mjs', 'hook-subagent-stop.mjs', 'hook-tracker-post.mjs']);
});

// The Runs cell of a script the bridge runs through its advisory prompt helper, names-reminder.mjs, which runs the
// script's body and can add lines to a prompt, never refuse one.
const HELPER_RUNS = 'yes, as the advisory prompt helper';

test('the OpenCode page`s Hooks table has a row for each hooks.json script, and its yes rows are the scripts the bridge can run', () => {
  const rows = hookRows(PAGE);
  // The helper row is the prompt hook alone: the helper imports that script's body, and the bridge's prompt callback
  // runs the helper.
  assert.deepEqual(rows.filter((row) => row.runs === HELPER_RUNS).map((row) => row.script), ['hook-prompt.mjs']);
  assert.match(readFileSync(path.join(PLUGIN, 'scripts/names-reminder.mjs'), 'utf8'), /^import \{ promptBody \} from '\.\/hook-prompt\.mjs';$/mu);
  assert.match(readFileSync(path.join(PLUGIN, 'opencode/session-hooks.mjs'), 'utf8'), /const script = 'names-reminder\.mjs';/u);
  assert.deepEqual(rows.map((row) => row.script).sort(), [...hooksJsonScripts()].sort());
  assert.equal(new Set(rows.map((row) => row.script)).size, rows.length, 'one row a script');
  assert.deepEqual(rows.filter((row) => row.runs === 'yes').map((row) => row.script).sort(), DELIVERED);
  assert.deepEqual(rows.filter(row => row.runs === 'opt-in').map(row => row.script).sort(),
    SESSION_GUARDS.filter(row => !GUARDS.includes(row)).map(row => row.script).sort());
  // Each enabled script has a live observation for the scope described in its row.
  assert.deepEqual(rows.filter(row => row.verified === 'fixture only'), []);
  assert.match(rows.find(row => row.script === 'hook-session-end.mjs').verified, /^live on OpenCode 2\.7\.0/u);
  assert.match(rows.find(row => row.script === 'hook-markdown-wrap.mjs').verified, /^live on OpenCode 2\.6\.6/u);
  assert.match(rows.find(row => row.script === 'hook-tracker-post.mjs').verified, /^live on OpenCode 2\.6\.6/u);
  assert.match(rows.find(row => row.script === 'hook-agent-post.mjs').verified, /^live on OpenCode 2\.6\.6/u);
  assert.match(rows.find((row) => row.script === 'hook-bash-post.mjs').verified, /^live on OpenCode .*root check records/u);
  assert.match(rows.find((row) => row.script === 'hook-session-start.mjs').verified, /^live on OpenCode /u);
  for (const row of rows) {
    assert.ok(['yes', 'no', 'opt-in', HELPER_RUNS].includes(row.runs), row.script);
    assert.ok(row.verified === '-' || row.verified === 'fixture only' || row.verified === 'script not run' || /^live on OpenCode \d+\.\d+\.\d+/u.test(row.verified), `${row.script}: ${row.verified}`);
    if (row.runs === 'no') assert.notEqual(row.why, '', `${row.script} says why it does not run`);
    else assert.notEqual(row.verified, '-', `${row.script} says how it was verified`);
  }
});

// Every version a Hooks-table cell names. A host version is the only kind these cells carry, so this reads each one,
// not only a version after the word OpenCode: a bare `on 2.6.4`, as two Outstanding cells write their history, counts.
const tableVersions = (cell) => [...cell.matchAll(/\d+\.\d+\.\d+/gu)].map(([found]) => found);

// What the Outstanding cells say about the host version they were read on, which is all this reads: never whether the
// sentence around a version is true. The two halves split the cells by what a version in one would mean.
// `unread` is every version a cell names that no Verified cell of the table names, so a reading taken on a version the
// page has moved off fails instead of going unread. The allowed set is every version the table was verified on, not the
// newest alone: two rows cite an older one as history on purpose, and the newest alone would ask for that history to be
// deleted rather than for a reading to be re-taken.
// `dated` holds the page's claims about what the host is, as against records of what was observed: the reason cells of
// the rows whose script never runs and that have nothing in its place, whose whole cell is such a claim, and the
// no-equivalent list, which restates those claims a tool at a time. Such a claim carries no version at all. A claim
// scoped to a release is true forever and so can never go stale — it can only go irrelevant, which is why the 2.4.1
// pair sat unread for eleven minor releases and which `unread` cannot catch, since the release it names may well be one
// the table was verified on. Unscoped, the same sentence is falsifiable against the host of the day. A reading belongs
// in the Verified column or a trial section, which keep their versions as the dated observations they are.
// The boundary this stops at: `tableVersions` reads a three-part version, so `2.6`, `2.6.x` and prose such as "since
// the 2.6 line" pass. A minor-scoped claim is the same defect — the 2.4.1 pair rotted across eleven minor releases —
// but broadening the reader would corrupt `unread`, whose allowed set is the three-part versions the Verified cells
// name, so it would take a predicate of its own. The working agreement's rule carries the whole of it in words.
function staleReasons(page) {
  const rows = hookRows(page);
  const readOn = new Set(rows.flatMap((row) => tableVersions(row.verified)));
  return {
    unread: rows.flatMap((row) => tableVersions(row.why).filter((found) => !readOn.has(found))
      .map((found) => `${row.script}: ${found}`)),
    dated: [
      ...rows.filter((row) => row.runs === 'no' && row.native === 'none'
        && tableVersions(row.why).length > 0).map((row) => row.script),
      // No check reads this list otherwise, so the entry restating a hook row's claim can re-rot on its own. The
      // entries alone, by the shape `noEquivalentNames` reads them in: the subsection runs on to the next heading, and
      // the prose below the list records readings ("On OpenCode 2.6.4, both `node --test` calls reported one pass")
      // that keep their versions. Each offender is named by its tool.
      ...subsectionLines(page, NO_EQUIVALENT).filter((line) => NO_EQUIVALENT_ENTRY.test(line) && tableVersions(line).length > 0)
        .map((line) => NO_EQUIVALENT_ENTRY.exec(line)[1]),
    ],
  };
}

// The inventory the page owes every shared hook: the route this host installs for it, what the host does in its place,
// and either the work that is left or the input the host does not supply. The route column is derived, so the page
// cannot drift from the shipped list; the last two are prose, held to the shape a reader can act on.
test('the OpenCode page`s Hooks table states each script`s installed route, its native equivalent, and what is left', () => {
  const rows = hookRows(PAGE);
  assert.deepEqual(rows.map((row) => row.script).sort(), [...new Set(GENERATED.map((route) => route.script))].sort(),
    'one row for each script of the shipped route list');
  for (const row of rows) {
    const routes = GENERATED.filter((route) => route.script === row.script);
    assert.equal(row.route, routeCell(routes), `${row.script}: the installed route`);
    assert.equal(row.native === '—', row.runs === 'yes' || row.runs === HELPER_RUNS, `${row.script}: only a script whose route or body runs has no stand-in`);
    assert.notEqual(row.native, '', `${row.script}: what the host does in its place`);
    // A hook that never runs and has nothing in its place names the input OpenCode does not supply, in its own words:
    // the check reads only that the cell says something is missing and names it exactly, not whether the name is right.
    if (row.runs === 'no' && row.native === 'none') {
      assert.match(row.why, /\bMissing (?:input|evidence)\b/u, `${row.script} names what is missing`);
      assert.match(row.why, /`[^`]+`/u, `${row.script} names the missing input exactly`);
    }
  }
  assert.deepEqual(staleReasons(PAGE), { unread: [], dated: [] },
    'each reading in a reason was taken on a version the table was verified on, and no claim is scoped to a release');
  assert.deepEqual(rows.filter((row) => row.runs === 'no' && row.native === 'none').map((row) => row.script),
    ['hook-enter-worktree.mjs', 'hook-plan-exit.mjs']);
  assert.deepEqual(rows.filter((row) => row.native !== 'none' && row.native !== '—').map((row) => row.script),
    ['hook-agent-pre.mjs', 'hook-compact.mjs']);
});

test('the reason check is red for a claim scoped to a release, and for a reading taken on a version the table was not verified on', () => {
  // The two cells as 596c5332e wrote them, each re-derived from the release it was re-read on, here the release the
  // session-end row was verified on. `unread` is blind to them, because that is a version the table was verified on,
  // which is the whole reason this half exists.
  const held = tableVersions(hookRows(PAGE).find((row) => row.script === 'hook-session-end.mjs').verified)[0];
  const dated = PAGE.replace('OpenCode moves a session into a registered worktree', `OpenCode ${held} moves a session into a registered worktree`)
    .replace('OpenCode has Plan as a primary agent', `OpenCode ${held} has Plan as a primary agent`);
  assert.deepEqual(staleReasons(dated), { unread: [], dated: ['hook-enter-worktree.mjs', 'hook-plan-exit.mjs'] },
    'a claim about the host dated to a release');
  // The same claim restated in the no-equivalent list, which no other check reads: the entry is named by its tool.
  const entry = PAGE.replace('`opencode_session_move` does its job,', `\`opencode_session_move\` does its job on ${held},`);
  assert.deepEqual(staleReasons(entry), { unread: [], dated: ['EnterWorktree'] }, 'a list entry dated to a release');
  // `unread` still governs a reason cell that records a reading: one that says which version delivered it keeps its
  // version, so a reading moved off the table's own is still caught, and one on a version the table holds passes.
  const reading = (version) => PAGE.replace('the background-handoff line both reach the next prompt.', `the background-handoff line both reach the next prompt, as read on ${version}.`);
  assert.notEqual(reading('2.4.1'), PAGE);
  assert.deepEqual(staleReasons(reading('2.4.1')), { unread: ['hook-prompt.mjs: 2.4.1'], dated: [] },
    'a reading on a version no row of the table was verified on');
  assert.deepEqual(staleReasons(reading('2.6.6')), { unread: [], dated: [] }, 'a reading on a version the table was verified on');
});

test('the installed route cell is red for a route added, dropped, or moved to another callback', () => {
  const route = (row) => hookRows(PAGE).find((each) => each.script === row).route;
  const of = (script) => GENERATED.filter((each) => each.script === script);
  assert.equal(routeCell(of('hook-stop.mjs')), route('hook-stop.mjs'));
  const moved = of('hook-stop.mjs').map((each) => ({ ...each, event: 'SubagentStop' }));
  assert.notEqual(routeCell(moved), route('hook-stop.mjs'), 'the same script on another event');
  assert.notEqual(routeCell([...of('hook-bash.mjs'), { event: 'PostToolUse', matcher: '^(?:Bash)$', script: 'hook-bash.mjs' }]),
    route('hook-bash.mjs'), 'a second route');
  assert.notEqual(routeCell(of('hook-mcp-github.mjs').slice(0, 1)), route('hook-mcp-github.mjs'), 'a dropped matcher');
  assert.equal(routeCell([{ event: 'PreToolUse', matcher: '^(?:EnterWorktree)$' }]), '`PreToolUse` on `execute.before`, no call matches');
  assert.equal(routeCell([{ event: 'PreToolUse', matcher: '^(?:EnterWorktree|Bash)$' }]), '`PreToolUse` on `execute.before`');
  assert.equal(routeCell([{ event: 'PreToolUse', matcher: 'mcp__.*' }]), '`PreToolUse` on `execute.before`');
});

test('the OpenCode page says what an opt-in route does and where the install makes that choice', () => {
  const flat = sectionLines(PAGE, 'Hooks').join(' ').replace(/\s+/gu, ' ');
  assert.match(flat, /A row marked `opt-in` registers its callback only in an install whose plugin entry carries the \[extra checks\]\(#optional-session-guards\)/u);
  const hooks = readFileSync(path.join(REPO, 'docs/hooks.md'), 'utf8');
  assert.match(hooks, /\[hook inventory\]\(providers\/opencode\.md#hooks\)/u, 'the shared page points at the inventory');
});

test('the hook table check fails on a missing script and on a yes row the bridge cannot run', () => {
  const rows = hookRows(PAGE.replace(/^\| `hook-stop\.mjs` .*\n/mu, ''));
  assert.notDeepEqual(rows.map((row) => row.script).sort(), [...hooksJsonScripts()].sort());
  const bash = '| `hook-bash.mjs` | `PreToolUse` on `execute.before` |';
  const yes = hookRows(PAGE.replace(`${bash} opt-in |`, `${bash} yes |`)).filter((row) => row.runs === 'yes').map((row) => row.script);
  assert.notDeepEqual(yes.sort(), DELIVERED);
});

// The standard tools hooks.json names that OpenCode has no tool for, each with its reason, in the page's list: each
// listed name is an alternative of a hooks.json matcher, and none is a name the leaf returns.
const NO_EQUIVALENT = 'Standard tools with no OpenCode equivalent';
// The lines under the `### <NO_EQUIVALENT>` heading, to the next heading of any level.
const subsectionLines = (page, title) => {
  const lines = page.split('\n');
  const start = lines.indexOf(`### ${title}`);
  if (start === -1) return [];
  const end = lines.findIndex((line, at) => at > start && /^#{1,6} /u.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end);
};
// One entry of that list: `- \`Name\`: <reason>`. `staleReasons` reads the same shape, to hold the reason it carries
// to the same rule as the hook row it restates, and to leave the subsection's later prose, which records readings.
const NO_EQUIVALENT_ENTRY = /^- `([^`]+)`: \S/u;
const noEquivalentNames = (page) => subsectionLines(page, NO_EQUIVALENT).map((line) => NO_EQUIVALENT_ENTRY.exec(line)?.[1]).filter(Boolean)
  .flatMap((entry) => entry.split('|'));
const matcherAlternatives = new Set(Object.values(HOOKS).flat().flatMap((group) => (typeof group.matcher === 'string' ? group.matcher.split('|') : [])));

test('the OpenCode page lists the standard tools with no OpenCode equivalent, each a hooks.json matcher name the leaf never returns', () => {
  const names = noEquivalentNames(PAGE);
  assert.deepEqual(names, ['EnterWorktree', 'ExitPlanMode', 'NotebookEdit', 'Task']);
  for (const name of names) {
    assert.ok(matcherAlternatives.has(name), `${name} is no hooks.json matcher name`);
    assert.ok(!STANDARD_NAMES.includes(name), `${name} is a name the leaf returns`);
  }
  const page = PAGE.replace('- `EnterWorktree`:', '- `Frobnicate`:');
  assert.ok(!noEquivalentNames(page).every((name) => matcherAlternatives.has(name)), 'a name hooks.json does not hold fails');
});

// The other direction: each plain tool name a hooks.json matcher names, an identifier that is no MCP name, in a matcher
// that is a plain list of names (a pattern such as the plugin GitHub server's is not one), is one the leaf maps (a key of RAW_NAMES), another host's own raw name for a standard tool (as Codex's apply_patch),
// or on the page's list, so a tool added to hooks.json says how OpenCode meets it.
const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const plainAlternatives = new Set(Object.values(HOOKS).flat().map((group) => group.matcher)
  .filter((matcher) => typeof matcher === 'string' && matcher.split('|').every((name) => PLAIN_NAME.test(name))).flatMap((matcher) => matcher.split('|')));
const otherHostNames = new Set(HOSTS.filter((host) => host.id !== 'opencode')
  .flatMap((host) => [...plainAlternatives].map((standard) => [standard, host.rawToolName(standard)]))
  .filter(([standard, raw]) => raw !== standard).map(([, raw]) => raw));
const unaccounted = (alternatives, listed) => [...alternatives].filter((name) => !name.startsWith('mcp__'))
  .filter((name) => !Object.hasOwn(RAW_NAMES, name) && !otherHostNames.has(name) && !listed.includes(name));

test('every plain tool name of a hooks.json matcher is mapped by the leaf, another host`s raw name, or on the no-equivalent list', () => {
  assert.ok(otherHostNames.has('apply_patch'), 'Codex`s file edit tool is read from its adapter');
  for (const name of ['Bash', 'EnterWorktree', 'apply_patch', 'Task']) assert.ok(plainAlternatives.has(name), `the plain names hold ${name}`);
  assert.deepEqual(unaccounted(plainAlternatives, noEquivalentNames(PAGE)), []);
  assert.deepEqual(unaccounted(new Set([...plainAlternatives, 'Frobnicate']), noEquivalentNames(PAGE)), ['Frobnicate'], 'a new tool name fails');
  assert.deepEqual(unaccounted(plainAlternatives, noEquivalentNames(PAGE).filter((name) => name !== 'ExitPlanMode')), ['ExitPlanMode']);
});

test('the README distinguishes root Stop and other installed hooks from disabled tool guards', () => {
  const readme = readFileSync(path.join(REPO, 'README.md'), 'utf8');
  const entry = /^### OpenCode\n([\s\S]*?)(?=^#{2,3} )/mu.exec(readme)?.[1] ?? '';
  const flat = entry.replace(/\s+/gu, ' ');
  assert.match(flat, /runs each session's start lines, the hooks after a tool call, the session ledger among them, and a root session's end/u);
  assert.doesNotMatch(flat, /session ledger (?:only|alone)/u, 'the ledger is not all that runs there');
  assert.match(flat, /Stop hook can request another model turn/u);
  assert.match(flat, /No aidrian tool guard holds an OpenCode session/u);
  assert.match(entry, /docs\/providers\/opencode\.md#limits/u);
  // The repository's slug comes from the manifest, so this file never names its owner (test/plugin.test.mjs).
  const slug = new URL(JSON.parse(readFileSync(path.join(PLUGIN, 'plugin.json'), 'utf8')).repository).pathname.replace(/^\/|\.git$/gu, '');
  assert.ok(entry.includes(`opencode plugin add 'github:${slug}#main::path:plugins/aidrian'`), entry);
  assert.match(entry, /docs\/providers\/opencode\.md/u);
});

test('the OpenCode page distinguishes CLI refusal from direct merge enforcement', () => {
  const limits = (sectionLines(PAGE, 'Limits') ?? []).join(' ').replace(/\s+/gu, ' ');
  assert.match(limits, /`aidrian pr auto-merge` refuses a detected OpenCode session/u);
  assert.match(limits, /`gh pr merge` runs unchecked/u);
  assert.doesNotMatch(PAGE, /write guard holds every write/iu);
});

// End to end, with the real spawn and this Node: a project checkout whose origin is on GitHub, as test/hook-bash-post.test.mjs makes one.
const STATE = path.join(ROOT, 'state');
const HOOK_ENV = { PATH: process.env.PATH, HOME: ROOT, XDG_STATE_HOME: STATE, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function checkout(name, remotes, branch = 'feat/ledger') {
  const dir = path.join(ROOT, name);
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: dir, env: HOOK_ENV }).status, 0, args.join(' '));
  git('init', '-q', '-b', branch);
  // Each remote as `git remote add` writes it, with no git call of its own.
  const config = Object.entries(remotes).map(([remote, url]) => `[remote "${remote}"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/${remote}/*\n`).join('');
  appendFileSync(path.join(dir, '.git/config'), config);
  return dir;
}

function ledgerFiles(session) {
  const projects = path.join(STATE, 'aidrian/projects');
  if (!existsSync(projects)) return [];
  return readdirSync(projects).map((id) => path.join(projects, id, 'sessions', session, 'prs.jsonl')).filter((file) => existsSync(file));
}

// A gh on PATH that answers every GraphQL read with pull request 12 of acme/widgets, and every list with none.
function fakeGh(bin) {
  mkdirSync(bin, { recursive: true });
  const node = { number: 12, title: 'feat: a title', url: 'https://github.com/acme/widgets/pull/12', isDraft: true, state: 'OPEN', mergeable: 'MERGEABLE', reviewDecision: null,
    createdAt: '2026-11-23T09:00:00Z', headRefName: 'feat/ledger', headRepository: { name: 'widgets', owner: { login: 'acme' } }, repository: { name: 'widgets', owner: { login: 'acme' } },
    reviewThreads: { nodes: [] }, commits: { nodes: [] } };
  const answer = JSON.stringify({ data: { r0: { pullRequest: node } } });
  const script = path.join(bin, 'gh.cjs');
  writeFileSync(script, `process.stdout.write(process.argv.includes('list') ? '[]' : ${JSON.stringify(answer)});\n`);
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}' "$@"\n`);
  chmodSync(path.join(bin, 'gh'), 0o755);
}

test('end to end: a removed folder skips its call, and a completed gh pr create files pull request 12 under the root session', { skip: WITHOUT_POSIX }, async () => {
  const project = checkout('e2e', { origin: 'git@github.com:acme/widgets.git' });
  const gone = path.join(ROOT, 'e2e-removed');
  mkdirSync(gone);
  rmSync(gone, { recursive: true });
  const trace = path.join(ROOT, 'trace-e2e.jsonl');
  const env = { ...HOOK_ENV, AIDRIAN_OPENCODE_TRACE: trace };
  const context = fakeContext({ app: APP, sessions: { ses_child: { parentID: 'ses_rootE2E' }, ses_rootE2E: {} } });
  await setup(context, { env, node: process.execPath });
  const fire = (event) => context.hooks['execute.after'](event);
  const command = "gh pr create --draft --title 'feat: a title' --body-file /nowhere/body.md";
  const output = '\nCreating draft pull request for me:feat/ledger into main in acme/widgets\n\nhttps://github.com/acme/widgets/pull/12\n';
  const result = { output: { output, exitCode: 0 }, content: [], metadata: { status: 'completed' } };
  await fire(shellEvent({ sessionID: 'ses_child', input: { command, workdir: gone }, result }));
  await fire(shellEvent({ sessionID: 'ses_child', input: { command, workdir: project }, result }));
  // The root's session read names no folder, so no start runs, and each callback asks again.
  assert.deepEqual(traceLines(trace).map(({ step, script, status }) => [step, script, status]), [
    ['setup', undefined, 5], ['skip', 'hook-session-start.mjs', 'cwd'], ['skip', 'hook-bash-post.mjs', 'cwd'],
    ['skip', 'hook-session-start.mjs', 'cwd'], ['run', 'hook-bash-post.mjs', 0],
  ]);

  const rows = ledgerFiles('ses_rootE2E').flatMap((file) => readFileSync(file, 'utf8').trim().split('\n')).map((line) => JSON.parse(line));
  assert.deepEqual(rows.map(({ at, ...row }) => row), [
    { agentId: 'ses_child', kind: 'created', forge: 'github', host: 'github.com', path: 'acme/widgets', number: 12, branch: null, cwd: project },
  ]);
  assert.deepEqual(ledgerFiles('ses_child'), [], 'nothing filed under the child session');

  const bin = path.join(ROOT, 'gh-bin');
  fakeGh(bin);
  // As docs/providers/opencode.md says to run it in OpenCode's shell, which has this plugin's bin first on its PATH: the
  // snapshot reads no host variable, so the command passes the session from OPENCODE_SESSION_ID.
  const snapshotEnv = { ...env, PATH: [bin, BIN, process.env.PATH].join(path.delimiter), OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_rootE2E' };
  const ran = spawnSync('/bin/sh', ['-c', 'aidrian session snapshot --session "$OPENCODE_SESSION_ID"'], { cwd: project, env: snapshotEnv, encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
  const json = JSON.parse(ran.stdout);
  assert.deepEqual(json.prs.map(({ repo, number }) => `${repo}#${number}`), ['acme/widgets#12'], ran.stdout);
});

// The blocking route's tests: the bridge set up with the `events` seam, and hook-bash.mjs run in this process
// (test/hook-call.mjs) on the payload the fake spawn was given, from the folder it was spawned in.

// A project checkout with the main-checkout guard on, a tracked src/, a task worktree inside it at wt/task, and a review
// record for pull request 7 that owes the review bot's request, so the merge guard refuses `gh pr merge 7`.
function guardedCheckout(name) {
  const dir = path.join(ROOT, name);
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: `../${name}-state` }, git: { mainCheckout: { guard: true } } }));
  writeFileSync(path.join(dir, '.gitignore'), 'wt/\n');
  writeFileSync(path.join(dir, 'src/app.js'), 'export {};\n');
  const git = (...args) => assert.equal(spawnSync('git', ['-C', dir, ...args], { env: HOOK_ENV }).status, 0, args.join(' '));
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:acme/notes.git');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init');
  git('worktree', 'add', '-q', '-b', 'task', path.join(dir, 'wt/task'));
  const state = emptyState(7, 'acme/notes');
  state.pending.push({ kind: 'request', head: SHA, at: '2026-11-03T13:50:00.000Z', by: 'the Human' });
  writeLocalState(projectAt(dir), state);
  return dir;
}
// One checkout for the merge and the climb tests.
const GUARDED = process.platform === 'win32' ? null : guardedCheckout('guarded-checkout');

// A spawn that runs hook-bash.mjs in this process on what the bridge sent, and keeps each { status, stderr }.
function inProcessSpawn() {
  const results = [];
  const spawn = fakeSpawn((child, call) => {
    hookCall(HOOK_BASH, { input: call.stdin, cwd: call.options.cwd, env: call.options.env }).then((result) => {
      results.push(result);
      answers(child, result);
    });
  });
  return { ...spawn, results };
}

async function blockingBridge({ context, trace, routes = routesFile('blocking.json', [preRoute()]) }) {
  const spawn = inProcessSpawn();
  await setup(context, { spawn: spawn.spawn, env: { ...HOOK_ENV, AIDRIAN_OPENCODE_TRACE: trace }, node: process.execPath, routes, events: BLOCKING });
  return { ...spawn, fire: (event) => context.hooks['execute.before'](event) };
}

// The bridge with the blocking route on the fake spawn, which runs nothing: `fire` runs its execute.before callback.
async function fakeBlocking(context) {
  const made = await bridge({ context, routes: routesFile('blocking.json', [preRoute()]), events: BLOCKING });
  return { ...made, fire: (event) => context.hooks['execute.before'](event) };
}

test('a blocking route skips no call for a reason its input controls: each is sent as the plain call is, from the session`s folder', { skip: WITHOUT_POSIX }, async () => {
  const repo = GUARDED;
  const gone = path.join(repo, 'src', 'gone');
  mkdirSync(gone);
  const cases = {
    'a relative workdir': [{ command: MERGE, workdir: 'src' }, path.join(repo, 'src')],
    'a relative workdir that starts like another machine`s': [{ command: MERGE, workdir: 'ab:x/../src' }, path.join(repo, 'src')],
    'a workdir on another machine': [{ command: MERGE, workdir: 'box:/srv/notes' }, repo],
    'a workdir of another type': [{ command: MERGE, workdir: 42 }, repo],
    'an input with fields the shell does not take': [{ command: MERGE, timeout: 'x', extra: { nested: true } }, repo],
    'a workdir that vanished': [{ command: MERGE, workdir: gone }, repo],
  };
  rmSync(gone, { recursive: true });
  const { calls, fire } = await fakeBlocking(fakeContext({ sessions: { ses_main: { location: { directory: repo } } } }));
  await fire(beforeEvent());
  const plain = sent(calls[0]);
  assert.deepEqual([calls[0].options.cwd, plain.cwd, plain.hook_event_name, Object.hasOwn(plain, 'agent_id')], [repo, repo, 'PreToolUse', false]);
  const without = ({ cwd, tool_input: input, ...rest }) => rest;
  for (const [name, [input, cwd]] of Object.entries(cases)) {
    await fire(beforeEvent({ input }));
    const call = calls.at(-1);
    assert.equal(calls.length, Object.keys(cases).indexOf(name) + 2, `${name}: sent`);
    assert.deepEqual(without(sent(call)), without(plain), name);
    assert.deepEqual([call.options.cwd, sent(call).cwd, sent(call).tool_input], [repo, cwd, input], name);
  }
  await fire(beforeEvent({ status: 'running' }));
  assert.deepEqual(sent(calls.at(-1)), plain, 'a status of no completed call changes nothing');

  // A session read that fails: the plugin's folder, and the call sent as a subagent's.
  const failing = await fakeBlocking(fakeContext({ sessions: { ses_main: new Error('read failed') }, location: { directory: repo } }));
  await failing.fire(beforeEvent());
  assert.equal(failing.calls[0].options.cwd, repo);
  assert.deepEqual(sent(failing.calls[0]), { ...plain, agent_id: 'ses_main' });
});

test('a guarded shell call carries when its root session was created, a child`s call too, and one whose root is not read carries none', { skip: WITHOUT_POSIX }, async () => {
  const location = { directory: GUARDED };
  const sessions = { ses_main: { location, time: { created: 1_700_000_000_000 } }, ses_kid: { location, time: { created: 1_700_000_100_000 }, parentID: 'ses_main', agent: 'general' } };
  const mark = async (fields, all = sessions) => {
    const { calls, fire } = await fakeBlocking(fakeContext({ sessions: all }));
    await fire(beforeEvent(fields));
    return sent(calls[0]).opencode.started_at;
  };
  assert.equal(await mark({}), 1_700_000_000_000);
  assert.equal(await mark({ sessionID: 'ses_kid' }), 1_700_000_000_000);
  assert.equal(await mark({ sessionID: 'ses_kid' }, { ...sessions, ses_main: new Error('read failed') }), undefined);
  assert.equal(await mark({}, { ses_main: { location } }), undefined);
});

test('the merge guard refuses gh pr merge on what a blocking route sends, from each folder a payload names, the call rejects with its stderr, and the trace keeps none of it', { skip: WITHOUT_POSIX }, async () => {
  const repo = GUARDED;
  const trace = path.join(ROOT, 'trace-blocking.jsonl');
  const context = fakeContext({ sessions: { ses_main: { location: { directory: repo } } } });
  const { calls, results, fire } = await blockingBridge({ context, trace });
  const refusals = [];
  for (const input of [{ command: MERGE }, { command: MERGE, workdir: 'src' }]) await fire(beforeEvent({ input })).then(() => assert.fail('the call ran'), (error) => refusals.push(error));
  assert.deepEqual(calls.map((call) => [call.options.cwd, sent(call).cwd]), [[repo, repo], [repo, path.join(repo, 'src')]]);
  for (const [at, result] of results.entries()) {
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /never sent/u);
    assert.equal(refusals[at].message, result.stderr.trim(), 'the refusal is the hook`s stderr');
  }
  // The trace of each refused call holds the allowed fields alone, and none of the command, the folder, or the refusal.
  const text = readFileSync(trace, 'utf8');
  for (const word of ['gh pr merge', 'match-head-commit', SHA.slice(0, 7), repo, 'never sent', 'ses_main', 'call_b']) assert.ok(!text.includes(word), word);
  for (const line of traceLines(trace)) assert.deepEqual(Object.keys(line).filter((key) => !['at', 'step', 'script', 'status', 'count'].includes(key)), [], JSON.stringify(line));
  assert.deepEqual(traceLines(trace).filter((line) => line.step !== 'setup').map(({ step, script, status }) => [step, script, status]), Array(2).fill([['run', 'hook-bash.mjs', 2], ['refuse', undefined, 'hook']]).flat());
});

test('a relative workdir that climbs from a worktree into the main checkout gets a commit refused there', { skip: WITHOUT_POSIX }, async () => {
  const repo = GUARDED;
  const worktree = path.join(repo, 'wt/task');
  const context = fakeContext({ sessions: { ses_main: { location: { directory: worktree } } } });
  const plain = await fakeBlocking(context);
  await plain.fire(beforeEvent({ input: { command: 'git commit -m x', workdir: '../..' } }));
  assert.deepEqual([plain.calls[0].options.cwd, sent(plain.calls[0]).cwd], [worktree, repo], 'a plain climb');
  await plain.fire(beforeEvent({ input: { command: 'git commit -m x' } }));
  assert.deepEqual([plain.calls[1].options.cwd, sent(plain.calls[1]).cwd], [worktree, worktree], 'with no workdir, the worktree');
  const { calls, results, fire } = await blockingBridge({ context, trace: path.join(ROOT, 'trace-climb.jsonl') });
  await assert.rejects(fire(beforeEvent({ input: { command: 'git commit -m x', workdir: 'ab:x/../../..' } })), (error) => error.message.includes(`in the main checkout (${repo})`));
  assert.deepEqual([calls[0].options.cwd, sent(calls[0]).cwd], [worktree, repo], 'a climb that starts like another machine`s workdir');
  assert.equal(results[0].status, 2, results[0].stderr);
  assert.ok(results[0].stderr.includes(`in the main checkout (${repo})`), results[0].stderr);
});

test('a blocking route sends a call with no input, or a command of another type, that an execute.after route skips', async () => {
  const scripts = scriptsFolder('blocking-shape-scripts', ['hook-pre.mjs']);
  const routes = routesFile('blocking-shape.json', [preRoute({ script: 'hook-pre.mjs' })]);
  const { context, calls } = await bridge({ scripts, routes, events: BLOCKING });
  for (const input of [null, { command: ['gh', 'pr', 'merge'] }, 'gh pr merge 7']) await context.hooks['execute.before'](beforeEvent({ input }));
  assert.deepEqual(calls.map((call) => sent(call).tool_input), [null, { command: ['gh', 'pr', 'merge'] }, 'gh pr merge 7']);
  await context.hooks['execute.before'](beforeEvent({ sessionID: 42 }));
  assert.equal(calls.length, 3, 'a call with no session id, which the input cannot change, is still skipped');
});

test(`a blocking route's script is killed no sooner than ${BLOCKING_KILL_MS} ms from its spawn, 1 s past the held guard budget, or its own longer timeout`, { timeout: 10_000 }, async (t) => {
  assert.equal(BLOCKING_KILL_MS, HELD_BUDGET_MS + 1000);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scripts = scriptsFolder('blocking-kill-scripts', ['hook-five.mjs', 'hook-ten.mjs']);
  const routes = routesFile('blocking-kill.json', [preRoute({ script: 'hook-five.mjs', timeoutMs: 5000 }), preRoute({ script: 'hook-ten.mjs', timeoutMs: 10_000 })]);
  // A session read that runs late: the call is sent at the read cap, as a subagent's, and each script's time starts at its spawn.
  const slow = () => new Promise((resolve) => setTimeout(() => resolve({ location: { directory: SESSION_DIR } }), 60_000));
  const context = fakeContext({ sessions: { ses_main: slow } });
  const spawn = fakeSpawn(() => {});
  await bridge({ context, spawn, scripts, routes, events: BLOCKING });
  const running = context.hooks['execute.before'](beforeEvent());
  while (context.reads.length === 0) await settle();
  t.mock.timers.tick(READ_MS);
  while (spawn.calls.length < 2) await settle();
  assert.deepEqual(spawn.calls.map((call) => [sent(call).session_id, sent(call).agent_id]), [['ses_main', 'ses_main'], ['ses_main', 'ses_main']], 'a late read is sent with agent_id');
  t.mock.timers.tick(BLOCKING_KILL_MS - 1);
  await settle();
  assert.deepEqual(spawn.calls.map((call) => call.killed), [[], []], 'not at the 5 s timeout');
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(spawn.calls.map((call) => call.killed), [['SIGKILL'], []]);
  t.mock.timers.tick(10_000 - BLOCKING_KILL_MS);
  await running;
  assert.deepEqual(spawn.calls.map((call) => call.killed), [['SIGKILL'], ['SIGKILL']], 'the 10 s route at its own timeout');
});

// The output transformer (plugins/aidrian/opencode/output.mjs): what a script's answer does to OpenCode's callback.

// The bridge with one blocking route of its own scripts folder on `spawn`: `fire` runs its execute.before callback.
async function guardBridge(name, { spawn, context = fakeContext(), routes = [preRoute({ script: 'hook-pre.mjs' })], env = ENV } = {}) {
  const scripts = scriptsFolder(`${name}-scripts`, [...new Set(routes.map((route) => route.script))]);
  const made = await bridge({ context, spawn, env, scripts, routes: routesFile(`${name}.json`, routes), events: BLOCKING });
  return { ...made, fire: (event) => context.hooks['execute.before'](event) };
}
const rewrite = (updatedInput) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput } });

test('capture keeps a stream`s bytes up to its bound, and past it keeps none, reads on, and says it overflowed', () => {
  const at = new EventEmitter();
  const kept = capture(at, 4);
  at.emit('data', Buffer.from('ab'));
  at.emit('data', 'cd');
  assert.deepEqual([kept.text(), kept.overflow], ['abcd', false], 'exactly the bound is kept');
  at.emit('data', Buffer.from('e'));
  at.emit('data', Buffer.from('f'));
  assert.deepEqual([kept.text(), kept.overflow], ['', true]);
  assert.deepEqual([capture(undefined).text(), capture(undefined).overflow], ['', false], 'no stream, no text');
  assert.equal(CAPTURE_BYTES, 256 * 1024);
});

test('an exit 2 on execute.before rejects with the hook`s stderr, and the trace keeps the refusal`s word alone', async () => {
  const trace = path.join(ROOT, 'trace-refuse.jsonl');
  const spawn = fakeSpawn(writes({ status: 2, stderr: 'Never merge here: hush.\n' }));
  const { fire } = await guardBridge('refuse', { spawn, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  await assert.rejects(fire(beforeEvent()), (error) => error instanceof Error && error.message === 'Never merge here: hush.');
  const text = readFileSync(trace, 'utf8');
  assert.ok(!text.includes('hush'), text);
  assert.deepEqual(traceLines(trace).map(({ at, ...rest }) => rest).slice(1), [{ step: 'run', script: 'hook-pre.mjs', status: 2 }, { step: 'refuse', status: 'hook' }]);
});

test('past the byte bound an exit 2 still refuses, with no text of the hook`s, and the child is never killed for it', async () => {
  const spawn = fakeSpawn((child) => queueMicrotask(() => {
    child.stderr.emit('data', Buffer.alloc(CAPTURE_BYTES, 'x'));
    child.stderr.emit('data', Buffer.from('y'));
    child.emit('close', 2, null);
  }));
  const { calls, fire } = await guardBridge('overflow', { spawn });
  await assert.rejects(fire(beforeEvent()), { message: OVERFLOW_REASON });
  assert.deepEqual(calls[0].killed, []);
  const big = fakeSpawn(writes({ status: 0, stdout: rewrite({ command: 'echo safe', pad: 'x'.repeat(CAPTURE_BYTES) }) }));
  const event = beforeEvent();
  const input = event.input;
  await (await guardBridge('overflow-rewrite', { spawn: big })).fire(event);
  assert.equal(event.input, input, 'a rewrite past the bound is no answer: the input stays');
});

test('a child that exits 2 but never closes its pipes is read at the kill time with what it wrote, and never killed', { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const spawn = fakeSpawn((child) => queueMicrotask(() => {
    child.stderr.emit('data', Buffer.from('Refused, pipes held.\n'));
    child.emit('exit', 2, null);
  }));
  const { calls, fire } = await guardBridge('exit-no-close', { spawn });
  const outcome = fire(beforeEvent()).then(() => 'ran', (error) => error.message);
  while (calls.length === 0) await settle();
  await settle();
  t.mock.timers.tick(BLOCKING_KILL_MS);
  assert.equal(await outcome, 'Refused, pipes held.');
  assert.deepEqual(calls[0].killed, [], 'an exited child is not killed');
});

test('a route runner that throws or rejects never drops a peer`s answer: its exit 2 still refuses with its own reason, a root caller`s call as much as a subagent`s', async () => {
  const routes = [{ event: 'PreToolUse', script: 'hook-a.mjs' }, { event: 'PreToolUse', script: 'hook-b.mjs' }];
  for (const broken of [() => { throw new Error('runner'); }, async () => { throw new Error('runner'); }]) {
    const traces = [];
    const steps = (agent) => ({ select: () => ({ routes }), call: () => ({ base: ROOT, agent }), run: (route) => (route.script === 'hook-a.mjs' ? broken() : { exit: 2, stderr: 'peer refused' }), trace: (step, fields) => traces.push([step, fields.status]) });
    // A caller with no agent is a root session. One guard denied this call and said why, so that denial reaches the
    // operator whoever called: the generic startup refusal stands in only where nothing denied.
    await assert.rejects(transform('execute.before', steps(null))({}), { message: 'peer refused' });
    await assert.rejects(transform('execute.before', steps('ses_child'))({}), { message: 'peer refused' });
    assert.deepEqual(traces, [['refuse', 'hook'], ['refuse', 'hook']], 'the denial is recorded as the hook`s, not as a startup failure');
    const applied = [];
    await transform('experimental.idle', { ...steps(null), routes: undefined, run: (route) => (route.script === 'hook-a.mjs' ? broken() : { exit: 2, stderr: 'back' }), select: () => ({ routes: [{ event: 'Stop', script: 'hook-a.mjs' }, { event: 'Stop', script: 'hook-b.mjs' }] }), apply: (event, verdict) => { applied.push(verdict.reason); } })({});
    assert.deepEqual(applied, ['back']);
  }
});

test('an updatedInput replaces the event`s input before the tool runs; the same rewrite twice applies, two that differ refuse', async () => {
  const two = [preRoute({ script: 'hook-one.mjs' }), preRoute({ script: 'hook-two.mjs' })];
  const by = (answer) => fakeSpawn((child, call) => answers(child, answer(path.basename(call.args[0]))));
  const event = beforeEvent();
  await (await guardBridge('rewrite-one', { spawn: by(() => ({ status: 0, stdout: rewrite({ command: 'echo safe' }) })) })).fire(event);
  assert.deepEqual(event.input, { command: 'echo safe' }, 'the event OpenCode passed holds the rewrite');
  const same = beforeEvent();
  await (await guardBridge('rewrite-same', { routes: two, spawn: by(() => ({ status: 0, stdout: rewrite({ command: 'echo safe' }) })) })).fire(same);
  assert.deepEqual(same.input, { command: 'echo safe' });
  const differ = beforeEvent();
  const before = differ.input;
  const spawn = by((script) => ({ status: 0, stdout: rewrite({ command: `echo ${script}` }) }));
  await assert.rejects((await guardBridge('rewrite-differ', { routes: two, spawn })).fire(differ), { message: REWRITE_CONFLICT });
  assert.equal(differ.input, before);
  const plain = beforeEvent();
  await (await guardBridge('rewrite-none', { spawn: by(() => ({ status: 0, stdout: 'not json' })) })).fire(plain);
  assert.deepEqual(plain, beforeEvent(), 'an exit 0 with no rewrite changes nothing');
});

test('normalized Agent replacements round-trip through the bridge as native subagent inputs', async () => {
  const routes = [preRoute({ matcher: '^Agent$' })];
  const spawn = fakeSpawn((child, call) => {
    const input = normalizeHookInput(sent(call), {}).tool_input;
    answers(child, { status: 0, stdout: rewrite({ ...input, prompt: 'updated', model: 'local/new' }) });
  });
  const { fire } = await guardBridge('dispatch-update', { spawn, routes });
  for (const extra of [{}, { sessionID: 'ses_target', model: 'local/old' }]) {
    const input = Object.freeze({ agent: 'general', description: 'task', prompt: 'original', ...extra });
    const event = beforeEvent({ tool: 'subagent', input });
    await fire(event);
    const normalized = normalizeHookInput(sent(spawn.calls.at(-1)), {});
    assert.equal(normalized.tool_input.subagent_type, 'general');
    assert.deepEqual(event, beforeEvent({ tool: 'subagent', input: { ...input, prompt: 'updated', model: 'local/new' } }));
  }
});

test('a test-only Agent route runs the shared hook and returns native model defaults for fresh calls', async () => {
  const directory = checkout('dispatch-models', {});
  const agents = { explorer: { model: 'localprobe/alternate', effort: 'high' }, integrator: { model: 'local/bad#variant' } };
  writeFileSync(path.join(directory, '.aidrian/config.json'), JSON.stringify({ version: 1, models: { opencode: { agents } } }));
  const sessions = { ses_main: { location: { directory } }, ses_child: { parentID: 'ses_main', location: { directory } } };
  const context = fakeContext({ sessions });
  const routes = routesFile('agent-models.json', [preRoute({ script: 'hook-agent-pre.mjs', matcher: '^Agent$' })]);
  await setup(context, { events: BLOCKING, routes, env: HOOK_ENV, node: process.execPath });
  const input = { agent: 'aidrian-explorer', description: 'task', prompt: 'original' };
  for (const sessionID of ['ses_main', 'ses_child']) {
    const event = beforeEvent({ sessionID, tool: 'subagent', input: Object.freeze(input) });
    await context.hooks['execute.before'](event);
    assert.deepEqual(event.input, { ...input, model: 'localprobe/alternate' });
  }
  for (const extra of [{ model: 'local/explicit' }, { sessionID: 'ses_existing' }, { agent: 'aidrian-integrator' }, { agent: 'explorer' }]) {
    const original = Object.freeze({ ...input, ...extra });
    const event = beforeEvent({ tool: 'subagent', input: original });
    await context.hooks['execute.before'](event);
    assert.equal(event.input, original);
  }
});

test('unsupported dispatch rewrites refuse without changing the input or exposing its text', async () => {
  const input = { agent: 'general', description: 'task', prompt: 'private', sessionID: 'ses_target', model: 'local/old' };
  const update = { ...input, subagent_type: input.agent, prompt: 'updated' };
  let replacement;
  const spawn = fakeSpawn(child => answers(child, { status: 0, stdout: rewrite(replacement) }));
  const { fire } = await guardBridge('dispatch-invalid', { spawn, routes: [preRoute({ matcher: '^Agent$' })] });
  async function refused(original, next) {
    replacement = next;
    const event = beforeEvent({ tool: 'subagent', input: original });
    await assert.rejects(fire(event), { message: 'aidrian cannot apply this subagent rewrite without losing fields or changing the dispatch identity.' });
    assert.equal(event.input, original);
  }
  for (const change of [
    { agent: 'other', subagent_type: 'other' }, { subagent_type: 'other' }, { subagent_type: null },
    { sessionID: 'ses_other' }, { sessionID: undefined }, { prompt: [] }, { description: undefined },
    { agent: undefined }, { model: undefined }, { model: 3 }, { prompt: ' ' }, { effort: 'high' },
    { run_in_background: false }, { unknown: null },
  ]) await refused(input, { ...update, ...change });
  for (const original of [null, [], { ...input, sessionID: undefined }, { ...input, extra: true },
    { ...input, subagent_type: 'spoof' }, { ...input, agent: 123 }]) await refused(original, update);
  replacement = { ...input, prompt: 'native' };
  const native = beforeEvent({ tool: 'subagent', input });
  await fire(native);
  assert.deepEqual(native.input, replacement);
  replacement = undefined;
  const untouched = beforeEvent({ tool: 'subagent', input: { ...input, future: true } });
  const before = untouched.input;
  await fire(untouched);
  assert.equal(untouched.input, before);
});

// `beforeEvent`'s session is no child of any other, so its call carries no agent at all: these two cases drive
// a caller with none through both fail-closed refusals, which must hold for it as they do for a subagent.
const CHILD_SESSIONS = Object.freeze({ ses_child: { parentID: 'ses_main', location: { directory: SESSION_DIR } } });

test('a call whose guard script does not start fails closed on a blocking route, a root session`s own as much as a subagent`s', async () => {
  for (const [name, spawn] of Object.entries({ error: fakeSpawn((made) => queueMicrotask(() => made.emit('error', ENOENT()))), throws: { spawn: () => { throw new Error('spawn failed'); }, calls: [] } })) {
    const sub = await guardBridge(`spawn-${name}`, { spawn, context: fakeContext({ sessions: CHILD_SESSIONS }) });
    await assert.rejects(sub.fire(beforeEvent({ sessionID: 'ses_child' })), { message: SPAWN_REFUSAL }, name);
    const root = await guardBridge(`spawn-${name}-root`, { spawn });
    await assert.rejects(root.fire(beforeEvent()), { message: SPAWN_REFUSAL }, `${name}: the root session's call too`);
  }
});

test('a code-mode call is judged as a direct one is: its routes run, and a guard`s refusal refuses it, a root session`s and a subagent`s', async () => {
  const spawn = fakeSpawn();
  const coded = await guardBridge('codemode', { spawn, context: fakeContext({ sessions: CHILD_SESSIONS }) });
  await coded.fire(beforeEvent({ sessionID: 'ses_child', codemode: true }));
  await coded.fire(beforeEvent({ codemode: true }));
  await coded.fire(beforeEvent({ codemode: false }));
  assert.equal(spawn.calls.length, 3, 'each call ran its route, in code mode or not');
  assert.deepEqual(spawn.calls.map((call) => sent(call).tool_input), Array(3).fill({ command: MERGE }), 'with the call`s own input');
  const refusing = await guardBridge('codemode-refused', { spawn: fakeSpawn(writes({ status: 2, stderr: 'refused by the guard' })),
    context: fakeContext({ sessions: CHILD_SESSIONS }) });
  for (const sessionID of ['ses_child', 'ses_main']) {
    await assert.rejects(refusing.fire(beforeEvent({ sessionID, codemode: true })), { message: 'refused by the guard' }, sessionID);
  }
});

test('a PostToolUse answer gives no block, and its context, an exit 2`s stderr, is appended to the completed call`s result', async () => {
  const answer = { status: 2, stderr: 'context for the model', stdout: '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"x"}}' };
  const { fire } = await bridge({ spawn: fakeSpawn(writes(answer)) });
  const event = shellEvent();
  const before = structuredClone(event);
  assert.equal(await fire(event), undefined);
  // The content was an empty list, which OpenCode reads from `output`: that text stays first, then the context.
  const content = [{ type: 'text', text: JSON.stringify(before.result.output) }, { type: 'text', text: 'context for the model' }];
  assert.deepEqual(event, { ...before, result: { ...before.result, content } });
});

// A PostToolUse or PreToolUse answer that gives `text` as its context.
const contextAnswer = (event, text) => ({ status: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }) });
// The execute.after event of a shell call that errored: `status` error, an `error`, and no `result`, as 2.4.1 types it.
const erroredEvent = (fields = {}) => {
  const event = { ...shellEvent(fields), status: 'error', error: { message: 'exit 1' } };
  delete event.result;
  return event;
};

test('every after-route reads the result as it came, and their contexts follow the content OpenCode reads, in route order, on a completed call alone', async () => {
  const scripts = scriptsFolder('post-context-scripts', ['hook-one.mjs', 'hook-two.mjs']);
  const spawn = fakeSpawn((child, call) => answers(child, contextAnswer('PostToolUse', path.basename(call.args[0]) === 'hook-one.mjs' ? 'first' : 'second')));
  const trace = path.join(ROOT, 'trace-post-context.jsonl');
  const { calls, fire } = await bridge({ spawn, scripts, routes: routesFile('post-context.json', [bashRoute('hook-one.mjs'), bashRoute('hook-two.mjs')]), env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  const event = shellEvent();
  const given = event.result;
  const original = structuredClone(given);
  await fire(event);
  assert.deepEqual(calls.map((call) => sent(call).tool_response), [original, original], 'neither route`s payload holds a context');
  assert.deepEqual(given, original, 'the result OpenCode gave is replaced, never changed in place');
  assert.deepEqual(event.result, { ...original, content: [{ type: 'text', text: JSON.stringify(original.output) }, { type: 'text', text: 'first\n\nsecond' }] });
  // A text content is one text part, and a list that is not empty stays as it is, as OpenCode reads each.
  const text = shellEvent({ result: { output: { exitCode: 0 }, content: 'all done' } });
  await fire(text);
  assert.deepEqual(text.result, { output: { exitCode: 0 }, content: [{ type: 'text', text: 'all done' }, { type: 'text', text: 'first\n\nsecond' }] });
  const file = { type: 'file', uri: 'file:///tmp/a.png', mime: 'image/png' };
  const listed = shellEvent({ result: { content: [file] } });
  await fire(listed);
  assert.deepEqual(listed.result, { content: [file, { type: 'text', text: 'first\n\nsecond' }] });
  // An errored call runs no route, and its event is left as it was.
  const errored = erroredEvent();
  const copy = structuredClone(errored);
  const spawned = calls.length;
  await fire(errored);
  assert.deepEqual([errored, calls.length], [copy, spawned]);
  assert.ok(!readFileSync(trace, 'utf8').includes('first'), 'no context is written to the trace');
});

// OpenCode 2.6.7's own message for a question it cancelled because nothing attends the run, verbatim from its binary
// (docs/providers/opencode.md#limits), and the event that carries it: an errored call, with no result.
const CANCELLED_TEXT = 'This non-interactive run cannot ask the user questions, so the question was cancelled. Continue without an answer; make reasonable assumptions and state them.';
const questionEvent = (fields = {}) => ({ tool: 'question', sessionID: 'ses_root', id: 'call_q', input: { questions: [] }, status: 'error', error: { message: CANCELLED_TEXT }, ...fields });

test('a question OpenCode cancelled for want of anyone to ask ends with what nothing decided means, never with its licence to assume', async () => {
  assert.equal(CANCELLED_TEXT, CANCELLED_QUESTION, 'the message the bridge matches is the one this version writes, whole');
  assert.doesNotMatch(UNANSWERED_QUESTION, /make reasonable assumptions|Continue without an answer/, 'the replacement never tells the model to proceed without an answer');
  const { fire, calls } = await bridge();
  const event = questionEvent();
  assert.equal(await fire(event), undefined);
  assert.equal(calls.length, 0, 'no script runs for it');
  assert.equal(event.status, 'error', 'the call still failed');
  // OpenCode reads an error with a string `message` and no `error` of its own as the tool error of that message, so the
  // model reads these words where it read OpenCode's.
  assert.deepEqual(event.error, { message: UNANSWERED_QUESTION });
  assert.equal(event.result, undefined, 'an errored call still has no result');
  for (const said of ['nobody attending', 'not an answer', 'the Human']) assert.ok(UNANSWERED_QUESTION.includes(said), `the replacement says ${said}`);

  // Another failure of the same tool, that message on another tool, and a question that was answered are each left
  // exactly as they came.
  for (const other of [questionEvent({ error: { message: 'Invalid input: questions must not be empty' } }),
    questionEvent({ tool: 'shell', input: { command: 'true' } }),
    questionEvent({ status: 'completed', error: undefined, result: { output: 'Option A', content: [] } })]) {
    const copy = structuredClone(other);
    await fire(other);
    assert.deepEqual(other, copy);
  }
});

// The live question pair (test/fixtures/hosts/opencode/ask-*.json), whose native input is the one the guard reads.
const askPair = () => ['refusal', 'control'].map((verdict) =>
  JSON.parse(readFileSync(path.join(REPO, `test/fixtures/hosts/opencode/ask-${verdict}.json`), 'utf8')).pre);

test('the default registry is GUARDS and routes no question; the option`s is SESSION_GUARDS and routes the question guard', async () => {
  const route = GENERATED.find((each) => each.script === 'hook-ask.mjs');
  assert.deepEqual(SESSION_GUARDS.filter((row) => row.script === 'hook-ask.mjs'), [{ event: 'PreToolUse', script: 'hook-ask.mjs', fixture: 'ask' }]);
  assert.ok(!GUARDS.some((row) => row.script === 'hook-ask.mjs'));
  assert.deepEqual([admits(route, GUARDS), admits(route, SESSION_GUARDS)], [false, true]);
  const [, control] = askPair();
  const question = () => beforeEvent({ tool: control.tool_name, id: control.tool_use_id, input: structuredClone(control.tool_input) });
  // The default install: setup with no registry of its own registers no blocking tool hook, so a question reaches the
  // host with no script in between.
  const plain = fakeContext();
  await setup(plain, { spawn: fakeSpawn(writes({ status: 0 })).spawn, env: ENV, node: process.execPath });
  assert.equal(plain.hooks['execute.before'], undefined);
  // The option's registry runs the question guard on it, beside the agent gate every call meets.
  const opted = fakeContext();
  const spawn = fakeSpawn(writes({ status: 0 }));
  await setup(opted, { guards: SESSION_GUARDS, spawn: spawn.spawn, env: ENV, node: process.execPath });
  await opted.hooks['execute.before'](question());
  const ran = spawn.calls.filter((call) => sent(call).hook_event_name === 'PreToolUse');
  assert.deepEqual(ran.map((call) => path.basename(call.args[0])).sort(), ['hook-agent-gates.mjs', 'hook-ask.mjs']);
  assert.ok(ran.every((call) => opencode.hookInput(sent(call)).tool_name === 'AskUserQuestion'));
});

// A question the guard refused never ran, so OpenCode never cancelled it: its after event carries the guard's words, and
// the bridge's unanswered-question replacement, which matches OpenCode's cancellation alone, leaves them. The control,
// let through and then cancelled because nobody attends, is the one that reads as unanswered.
test('a refused question call is reported as refused, not as unanswered; the control OpenCode cancelled reads as unanswered', async () => {
  const [refusal, control] = askPair();
  const reason = 'Blocked: the question says "you". the Human may see only the dialog, so name both sides.';
  const context = fakeContext();
  const spawn = fakeSpawn((child, call) => answers(child, path.basename(call.args[0]) === 'hook-ask.mjs' &&
    JSON.stringify(sent(call).tool_input).includes('for you?') ? { status: 2, stderr: `${reason}\n` } : { status: 0 }));
  await setup(context, { guards: SESSION_GUARDS, spawn: spawn.spawn, env: ENV, node: process.execPath });
  const [before, after] = [context.hooks['execute.before'], context.hooks['execute.after']];
  const call = (pre) => ({ tool: pre.tool_name, sessionID: 'ses_root', id: pre.tool_use_id, input: structuredClone(pre.tool_input) });

  await assert.rejects(before(call(refusal)), { message: reason });
  const refused = questionEvent({ ...call(refusal), error: { message: reason } });
  const copy = structuredClone(refused);
  await after(refused);
  assert.deepEqual(refused, copy, 'the refusal reaches the model as the guard wrote it');
  assert.notEqual(refused.error.message, UNANSWERED_QUESTION);

  assert.equal(await before(call(control)), undefined, 'the control passes the guard');
  const cancelled = questionEvent(call(control));
  await after(cancelled);
  assert.deepEqual(cancelled.error, { message: UNANSWERED_QUESTION });
});

// The question guard's scope refusal quotes the question it refused, so a question about OpenCode's own cancellation
// carries the host's words into the refusal. Only the host's whole message is a cancellation: this refusal, which the
// model must act on by asking again, reaches it as the guard wrote it.
test('a scope refusal that quotes OpenCode`s cancellation words stays the guard`s refusal, never the unanswered words', async () => {
  const project = path.join(ROOT, 'ask-scope-project');
  mkdirSync(path.join(project, '.aidrian'), { recursive: true });
  writeFileSync(path.join(project, '.aidrian/config.json'), '{ "version": 1 }\n');
  const input = { questions: [{ question: 'Fix "cannot ask the user questions" in this pull request too?', header: 'Scope',
    options: [{ label: 'Yes (Recommended)', description: 'Fold it in.' }, { label: 'No', description: 'A follow-up.' }] }] };
  const judged = await hookCall(path.join(PLUGIN, 'scripts/hook-ask.mjs'), { cwd: project, env: { ...process.env, CLAUDECODE: '1' },
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', cwd: project, tool_input: input }) });
  assert.equal(judged.status, 2);
  const reason = judged.stderr.trim();
  assert.match(reason, /^Blocked: this is /u, 'the scope rule refused it');
  assert.ok(reason.includes('cannot ask the user questions'), 'the refusal quotes the host`s words');

  const context = fakeContext();
  const spawn = fakeSpawn((child, call) => answers(child, path.basename(call.args[0]) === 'hook-ask.mjs' ? { status: 2, stderr: `${reason}\n` } : { status: 0 }));
  await setup(context, { guards: SESSION_GUARDS, spawn: spawn.spawn, env: ENV, node: process.execPath });
  const call = { tool: 'question', sessionID: 'ses_root', id: 'call_scope', input: structuredClone(input) };
  await assert.rejects(context.hooks['execute.before'](call), { message: reason });
  const refused = questionEvent({ ...call, error: { message: reason } });
  const copy = structuredClone(refused);
  await context.hooks['execute.after'](refused);
  assert.deepEqual(refused, copy, 'the scope refusal reaches the model as the guard wrote it');
  // The host's message with anything around it is no cancellation either; the message alone is.
  for (const message of [`Error: ${CANCELLED_TEXT}`, `${CANCELLED_TEXT} `, CANCELLED_TEXT.slice(0, -1)]) {
    const other = questionEvent({ error: { message } });
    await context.hooks['execute.after'](other);
    assert.deepEqual(other.error, { message }, JSON.stringify(message));
  }
});

test('a PreToolUse context is kept for its call and ends its completed result; an errored call`s result is left as it was, and the kept context is gone', async () => {
  const warn = 'This command reads a file the project marks as secret.';
  const spawn = fakeSpawn((child, call) => answers(child, contextAnswer('PreToolUse', warn)));
  const trace = path.join(ROOT, 'trace-pre-context.jsonl');
  const context = fakeContext();
  const { calls } = await bridge({ context, spawn, routes: routesFile('pre-context.json', [preRoute()]), events: BLOCKING, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  const [before, after] = [context.hooks['execute.before'], context.hooks['execute.after']];
  assert.equal(typeof after, 'function', 'a routed before-hook registers the after-hook, with no after-route of its own');
  assert.equal(await before(beforeEvent({ id: 'call_ok' })), undefined);
  const done = shellEvent({ sessionID: 'ses_main', id: 'call_ok' });
  const original = structuredClone(done.result);
  await after(done);
  assert.deepEqual(done.result, { ...original, content: [{ type: 'text', text: JSON.stringify(original.output) }, { type: 'text', text: warn }] });
  assert.equal(calls.length, 1, 'the after-hook runs no route');

  // An errored call: its event is left as it was, and its kept context is gone, so a completed event of the same id
  // gets none.
  await before(beforeEvent({ id: 'call_err' }));
  const errored = erroredEvent({ sessionID: 'ses_main', id: 'call_err' });
  const copy = structuredClone(errored);
  await after(errored);
  assert.deepEqual(errored, copy);
  const again = shellEvent({ sessionID: 'ses_main', id: 'call_err' });
  const unchanged = structuredClone(again);
  await after(again);
  assert.deepEqual(again, unchanged, 'nothing was left in the map');
  // A call with no string id keeps nothing, and another session's call of the same id gets nothing.
  await before(beforeEvent({ id: undefined }));
  const unnamed = shellEvent({ sessionID: 'ses_main', id: undefined });
  const plain = structuredClone(unnamed);
  await after(unnamed);
  assert.deepEqual(unnamed, plain);
  await before(beforeEvent({ id: 'call_x' }));
  const other = shellEvent({ sessionID: 'ses_other', id: 'call_x' });
  const otherCopy = structuredClone(other);
  await after(other);
  assert.deepEqual(other, otherCopy);
  // A refused call keeps nothing.
  const refusing = fakeContext();
  await bridge({ context: refusing, spawn: fakeSpawn((child) => answers(child, { status: 2, stderr: 'no', stdout: '' })), routes: routesFile('pre-context-refused.json', [preRoute()]), events: BLOCKING });
  await assert.rejects(refusing.hooks['execute.before'](beforeEvent({ id: 'call_no' })), { message: 'no' });
  const refused = shellEvent({ sessionID: 'ses_main', id: 'call_no' });
  const refusedCopy = structuredClone(refused);
  await refusing.hooks['execute.after'](refused);
  assert.deepEqual(refused, refusedCopy);
  assert.ok(!readFileSync(trace, 'utf8').includes('secret'), 'no context is written to the trace');
});

test(`the kept PreToolUse contexts are cleared whole once ${CONTEXTS_MAX} calls hold one: an earlier call's is lost, the next call's kept`, async () => {
  const spawn = fakeSpawn((child, call) => answers(child, contextAnswer('PreToolUse', `context of ${sent(call).tool_use_id}`)));
  const context = fakeContext();
  await bridge({ context, spawn, routes: routesFile('pre-context-bound.json', [preRoute()]), events: BLOCKING });
  const [before, after] = [context.hooks['execute.before'], context.hooks['execute.after']];
  const ended = async (id) => {
    const event = shellEvent({ sessionID: 'ses_main', id });
    await after(event);
    return event.result.content.at(-1)?.text ?? null;
  };
  for (let n = 0; n < CONTEXTS_MAX; n += 1) await before(beforeEvent({ id: `call_${n}` }));
  assert.equal(await ended('call_1'), 'context of call_1', `${CONTEXTS_MAX} calls are held`);
  await before(beforeEvent({ id: 'call_1' }));
  await before(beforeEvent({ id: `call_${CONTEXTS_MAX}` }));
  assert.equal(await ended('call_0'), null, 'cleared with the map: the result is left as it was');
  assert.equal(await ended(`call_${CONTEXTS_MAX}`), `context of call_${CONTEXTS_MAX}`);
});

test('a call with a PreToolUse context and an after-route: the route reads the result as it came, and the result ends with the PreToolUse context, then the PostToolUse one', async () => {
  const scripts = scriptsFolder('pre-post-context-scripts', ['hook-bash.mjs', 'hook-one.mjs']);
  const spawn = fakeSpawn((child, call) => answers(child, path.basename(call.args[0]) === 'hook-bash.mjs' ? contextAnswer('PreToolUse', 'before') : contextAnswer('PostToolUse', 'after')));
  const context = fakeContext();
  const { calls } = await bridge({ context, spawn, scripts, routes: routesFile('pre-post-context.json', [preRoute(), bashRoute('hook-one.mjs')]), events: { ...AFTER_ONLY, ...BLOCKING } });
  await context.hooks['execute.before'](beforeEvent({ id: 'call_both' }));
  const event = shellEvent({ sessionID: 'ses_main', id: 'call_both' });
  const original = structuredClone(event.result);
  await context.hooks['execute.after'](event);
  assert.deepEqual(sent(calls.at(-1)).tool_response, original, 'the after-route read the result as it came, with no context');
  assert.deepEqual(event.result.content, [{ type: 'text', text: JSON.stringify(original.output) }, { type: 'text', text: 'before' }, { type: 'text', text: 'after' }]);
});

test('a refused call keeps no context, though another of its before-routes gave one', async () => {
  const scripts = scriptsFolder('pre-refuse-context-scripts', ['hook-bash.mjs', 'hook-warn.mjs']);
  const spawn = fakeSpawn((child, call) => answers(child, path.basename(call.args[0]) === 'hook-warn.mjs' ? contextAnswer('PreToolUse', 'warned') : { status: 2, stderr: 'no' }));
  const context = fakeContext();
  await bridge({ context, spawn, scripts, routes: routesFile('pre-refuse-context.json', [preRoute(), preRoute({ script: 'hook-warn.mjs' })]), events: BLOCKING });
  await assert.rejects(context.hooks['execute.before'](beforeEvent({ id: 'call_no' })), { message: 'no' });
  const event = shellEvent({ sessionID: 'ses_main', id: 'call_no' });
  const copy = structuredClone(event);
  await context.hooks['execute.after'](event);
  assert.deepEqual(event, copy);
});

test('a later call of the same session and id drops a context kept for an earlier one whose execute.after never came', async () => {
  let speak = true;
  const spawn = fakeSpawn((child) => answers(child, speak ? contextAnswer('PreToolUse', 'the earlier call`s') : { status: 0 }));
  const context = fakeContext();
  await bridge({ context, spawn, routes: routesFile('pre-context-again.json', [preRoute()]), events: BLOCKING });
  await context.hooks['execute.before'](beforeEvent({ id: 'call_k' }));
  speak = false;
  await context.hooks['execute.before'](beforeEvent({ id: 'call_k' }));
  const event = shellEvent({ sessionID: 'ses_main', id: 'call_k' });
  const copy = structuredClone(event);
  await context.hooks['execute.after'](event);
  assert.deepEqual(event, copy, 'the later call`s result gets no text of the earlier call`s');
});

// The bridge with one Stop route on the idle hook, through the `events` seam: `idle(sessionID)` runs its callback.
const STOP_ROUTE = Object.freeze({ event: 'Stop', matcher: null, script: 'hook-stop.mjs', args: [], timeoutMs: 15_000 });
async function stopBridge(name, { context, spawn, env = ENV, scripts, client }) {
  const made = await bridge({ context, spawn, env, client, scripts: scripts ?? scriptsFolder(`${name}-scripts`, ['hook-stop.mjs']), routes: routesFile(`${name}.json`, [STOP_ROUTE]), events: { Stop: 'experimental.idle' } });
  return { ...made, idle: (sessionID, background = []) => context.hooks['experimental.idle']({ sessionID, background }) };
}
// A controllable event stream, as context.event.subscribe gives one: `push` an event, then `next` to let it be read.
// `send(events)` pushes each and resolves once the reader has handled them all and asks for the next: the bridge reads
// one event at a time, so by then each one's work has ended.
function eventStream() {
  const queue = [];
  let wake = null;
  let drained = null;
  const iterable = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (queue.length > 0) yield queue.shift();
        drained?.();
        await new Promise((resolve) => { wake = resolve; });
      }
    },
  };
  const push = (event) => { queue.push(event); wake?.(); };
  const send = (events) => new Promise((resolve) => {
    drained = () => { drained = null; resolve(); };
    for (const event of events) push(event);
  });
  return { iterable, push, send };
}

test('no callback but execute.before ever rejects: a throw in any step of the context, prompt, compaction, idle, event, shell, or execute.after callback resolves', async (t) => {
  const unhandled = [];
  const onUnhandled = (error) => unhandled.push(error);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const route = { event: 'Stop', script: 'hook-x.mjs' };
  const applied = [];
  const good = { select: () => ({ routes: [route] }), call: () => ({ base: ROOT }), run: () => ({ exit: 2, stderr: 'back' }), apply: (event, verdict) => { applied.push(verdict.reason); }, trace: () => { throw new Error('trace'); } };
  const fails = { throws: (step) => () => { throw new Error(step); }, rejects: (step) => async () => { throw new Error(step); } };
  for (const hook of ['context', 'prompt', 'compaction', 'experimental.idle', 'execute.after']) {
    assert.equal(await transform(hook, good)({ sessionID: 's' }), undefined, hook);
    for (const step of ['select', 'call', 'run', 'apply']) {
      for (const [how, fail] of Object.entries(fails)) {
        assert.equal(await transform(hook, { ...good, [step]: fail(step) })({ sessionID: 's' }), undefined, `${hook}: ${step} ${how}`);
      }
    }
  }
  assert.deepEqual(applied, Array(5).fill(['back', null, null]).flat(), 'a callback whose steps all work applies its verdict, and a runner that fails is a script that gave no answer');
  // On execute.before a step that fails lets the call run, and a trace that fails keeps the refusal. `run` is the one
  // exception: a route whose runner fails is a script that did not start, and that fails closed for every caller,
  // this one included, which carries no agent.
  const pre = { ...good, select: () => ({ routes: [{ event: 'PreToolUse', script: 'hook-x.mjs' }] }), run: () => ({ exit: 0, stdout: '' }) };
  for (const step of ['select', 'call', 'apply']) assert.equal(await transform('execute.before', { ...pre, [step]: fails.rejects(step) })({}), undefined, step);
  await assert.rejects(transform('execute.before', { ...pre, run: fails.rejects('run') })({}), { message: SPAWN_REFUSAL }, 'run rejects');
  assert.equal(await transform('execute.before', { ...pre, apply: fails.throws('apply') })({}), undefined, 'apply throws');
  await assert.rejects(transform('execute.before', { ...pre, run: () => ({ exit: 2, stderr: 'no' }) })({}), { message: 'no' });
  assert.equal(await resolving(fails.throws('one'))(), undefined);

  // The bridge's own idle and event callbacks, on a context whose every session call fails.
  const throwing = () => { throw new Error('no'); };
  const contexts = [
    fakeContext({ messages: { ses_main: new Error('no context') }, synthetic: async () => { throw new Error('not admitted'); }, subscribe: throwing }),
    fakeContext({ synthetic: throwing, subscribe: () => ({ [Symbol.asyncIterator]: () => ({ next: async () => { throw new Error('stream'); } }) }) }),
    fakeContext({ sessions: { ses_main: new Error('read') }, subscribe: () => ({ async *[Symbol.asyncIterator]() { yield { get type() { throw new Error('event'); } }; } }) }),
  ];
  for (const context of contexts) {
    const spawn = fakeSpawn(writes({ status: 2, stderr: 'back' }));
    await stopBridge('idle-throws', { context, spawn });
    assert.equal(await context.hooks['experimental.idle']({ sessionID: 'ses_main', background: [] }), undefined);
    assert.equal(await context.hooks['experimental.idle']({ get sessionID() { throw new Error('id'); } }), undefined);
  }
  // The shell callback, on an event whose environment cannot be read.
  const { context } = await bridge({ bin: BIN });
  assert.equal(context.hooks['create.before']({ get env() { throw new Error('env'); } }), undefined);
  await settle();
  assert.deepEqual(unhandled, []);
});

test('lastAssistantText reads the last assistant message`s text parts, and null for none, a failed read, or one past its cap', async (t) => {
  const reply = (text) => ({ type: 'assistant', content: [{ type: 'reasoning', text: 'thinking' }, { type: 'text', text }, { type: 'tool', name: 'shell' }, { type: 'text', text: 'end' }] });
  const context = fakeContext({ messages: { a: [reply('first'), { type: 'user', text: 'go' }, reply('last')], b: [{ type: 'user' }], c: new Error('no') } });
  assert.equal(lastAssistantText(await idleContext(context, 'a')), 'last\n\nend');
  for (const id of ['b', 'c', 'none']) assert.equal(lastAssistantText(await idleContext(context, id)), null, id);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = fakeContext({ messages: { a: () => new Promise((resolve) => setTimeout(() => resolve([reply('late')]), 60_000)) } });
  const reading = idleContext(slow, 'a');
  await settle();
  t.mock.timers.tick(READ_MS);
  assert.equal(await reading, null);
});

test('a failed first idle read suppresses startup and Stop until the next verified idle', async () => {
  let first = true;
  const context = fakeContext({ sessions: { ses_retry: () => {
    if (!first) return { location: { directory: SESSION_DIR } };
    first = false;
    return new Error('temporary');
  } } });
  const spawn = fakeSpawn(child => answers(child, { status: 0 }));
  await setup(context, { spawn: spawn.spawn, env: ENV, node: process.execPath });
  const idle = () => context.hooks['experimental.idle']({ sessionID: 'ses_retry' });
  await idle();
  assert.deepEqual(context.reads, ['ses_retry']);
  assert.equal(spawn.calls.length, 0);
  await idle();
  assert.deepEqual(spawn.calls.map(call => sent(call).hook_event_name), ['SessionStart', 'Stop']);
});

test('only an uninterrupted root review ending on a pending step supplies evidence to Stop', async () => {
  const identity = { repo: 'private/repo', head: 'a'.repeat(40), pr: 42 };
  const dispatch = [{ ...identity, agent: 'critic', pass: 'local', brief: 'private brief' }];
  const user = { type: 'user', id: 'msg_user' };
  const tool = (name, state) => ({ id: `msg_${name}`, type: 'assistant', finish: 'tool-calls',
    content: [{ type: 'tool', name, state: { status: 'completed', ...state } }] });
  const skill = tool('skill', { input: { id: 'pr-review-loop' } });
  const metadata = { status: 'completed', exit: 0, truncated: false };
  const shell = (fields = {}) => tool('shell', { metadata, input: { command: 'aidrian pr review 42' },
    content: [{ type: 'text', text: JSON.stringify({ ...identity, status: 'dispatch', dispatch }) }], ...fields });
  const done = { id: 'msg_done', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'Recorded.' }] };
  const turn = [user, skill, shell(), done];
  const request = { kind: 'dispatch', pr: 42, head: identity.head };
  assert.deepEqual(reviewDispatch(turn), { evidence: request, turn: user.id });
  assert.equal(reviewDispatch([user, skill, { ...done, id: 'msg_old' }, shell(), done]), null);
  for (const fields of [{ metadata: { ...metadata, exit: 1 } }, { metadata: { ...metadata, truncated: true } },
    { input: { command: 'aidrian pr review 41' } }, { status: 'error' }, { content: [] }]) {
    assert.equal(reviewDispatch([user, skill, shell(fields), done]), null);
  }
  for (const boundary of [tool('subagent'), tool('question'), { type: 'compaction' }, { type: 'user', id: 'msg_pause' }]) {
    assert.equal(reviewDispatch([user, skill, boundary, shell(), done]), null);
    assert.equal(reviewDispatch([user, skill, shell(), boundary, done]), null);
  }
  // A root turn that ran the review loop and then got a worktree's AGENTS.md as an instruction note (OpenCode 2.7.0)
  // still leaves its step pending, wherever the note landed; a wake or a send-back in the same place still ends it.
  const note = { type: 'synthetic', id: 'msg_note', metadata: { instruction: { paths: ['/work/tree/AGENTS.md'] } },
    text: 'Instructions from: /work/tree/AGENTS.md\n# rules' };
  for (const messages of [[user, skill, note, shell(), done], [user, skill, shell(), note, done], [user, note, skill, shell(), done]]) {
    assert.deepEqual(reviewDispatch(messages), { evidence: request, turn: user.id });
  }
  for (const other of [{ ...note, metadata: { source: 'shell', shellID: 'sh_a' } }, { type: 'synthetic', id: 'msg_back', text: 'Your report says' }]) {
    assert.equal(reviewDispatch([user, skill, shell(), other, done]), null);
  }
  const context = fakeContext({ sessions: { ses_root: { location: { directory: SESSION_DIR } } }, messages: { ses_root: turn } });
  const spawn = fakeSpawn(child => answers(child, { status: 0 }));
  await setup(context, { spawn: spawn.spawn, env: ENV, node: process.execPath });
  const idle = async (background, expected, note) => {
    await context.hooks['experimental.idle']({ sessionID: 'ses_root', background });
    const payload = sent(spawn.calls.at(-1));
    assert.deepEqual(payload.review_evidence, expected, note);
    assert.doesNotMatch(JSON.stringify(payload), /private brief|private\/repo/);
  };
  // A busy idle is the one the review-loop check exists for, so the step rides it. This hook answers 0 on every call,
  // so it never tells the session, and the step stays owed and rides each settled idle: the map is committed only by a
  // send-back the review-loop check made. The test above holds that commit, and the continuation record, not this map,
  // is what keeps a session from hearing one step twice.
  await idle([{ kind: 'shell', sessionID: 'ses_root', shellID: 'sh_1' }], request);
  await idle([], request);
  await idle([], request);
  const progress = { ...identity, status: 'running', stage: 'local', done: 1, total: 2 };
  const load = (id, status = 'completed') => {
    const message = tool('skill', { input: { id }, status });
    message.id = `msg_${id.replaceAll('-', '')}`;
    message.content[0].id = `call_${id}`;
    return message;
  };
  for (const value of [progress, { ...identity, status: 'dispatch', dispatch }]) {
    const content = [{ type: 'text', text: JSON.stringify(value) }];
    const bot = shell({ content, input: { command: 'aidrian pr review 42 --with-bot' } });
    const expected = { evidence: { ...request, kind: value.status }, turn: user.id };
    assert.deepEqual(reviewDispatch([user, skill, bot, done]), expected);
    for (const name of ['knowledge', 'pr-product-feedback']) {
      const support = load(name);
      assert.deepEqual(reviewDispatch([user, skill, support, shell({ content }), done]), expected);
      assert.equal(reviewDispatch([user, support, bot, done]), null);
      assert.equal(reviewDispatch([user, skill, load(name, 'error'), bot, done]), null);
      assert.equal(reviewDispatch([user, skill, support, support, bot, done]), null);
      assert.equal(reviewDispatch([user, skill, bot, support, done]), null);
      for (const boundary of [tool('subagent'), tool('question'), load('pr-write'), { type: 'compaction' }, { type: 'user', id: 'msg_pause' }]) {
        assert.equal(reviewDispatch([user, skill, boundary, support, bot, done]), null);
      }
    }
  }
  turn.splice(2, 1, load('knowledge'), load('pr-product-feedback'),
    shell({ input: { command: 'aidrian pr review 42 --with-bot' }, content: [{ type: 'text', text: JSON.stringify(progress) }] }));
  const running = { ...request, kind: 'running' };
  await idle([], running);
  user.id = 'msg_next';
  await idle([], running);
  await idle([], running);
  user.id = 'msg_exit';
  turn.at(-2).content[0].state.metadata = { ...metadata, exit: 2 };
  await idle([], undefined, 'a step that no longer qualifies is not supplied at all');
});

test('child evidence needs an unambiguous user message and the exact assistant tool call', () => {
  const prompt = { type: 'user', id: 'msg_user' };
  const part = { type: 'tool', name: 'shell', id: 'print' };
  const reply = { type: 'assistant', id: 'msg_reply', content: [part] };
  const event = { tool: 'shell', messageID: reply.id, id: part.id };
  assert.equal(childTurn([prompt, reply], event), prompt.id);
  assert.equal(childTurn([prompt, reply]), prompt.id);
  const longest = `msg_${'x'.repeat(124)}`;
  assert.equal(childTurn([{ ...prompt, id: longest }, reply]), longest);
  assert.equal(childTurn([{ ...prompt, id: `${longest}x` }, reply]), null);
  assert.equal(childTurn([prompt, { ...reply, content: [{ ...part, id: 1 }] }], { ...event, id: 1 }), null);
  for (const messages of [[prompt, null, reply], [prompt, {}, reply], [prompt, { ...reply, id: undefined }],
    [prompt, reply, { ...prompt, id: 'msg_next' }, reply], [prompt, { type: 'compaction' }, reply]]) {
    assert.equal(childTurn(messages), null);
  }
  for (const messages of [null, [], [reply], [prompt, prompt, reply], [prompt, reply, reply],
    [prompt, { type: 'compaction' }, reply], [prompt, reply, { type: 'user', id: 'msg_new' }],
    [prompt, { ...reply, content: [part, part] }], [prompt, { ...reply, id: 'msg_other' }]]) {
    assert.equal(childTurn(messages, event), null);
  }
  assert.equal(childTurn([prompt, reply], { ...event, tool: 'write' }), null);
});

// Live on OpenCode 2.7.0: a child's first read in a task worktree made OpenCode add that worktree's AGENTS.md as a
// synthetic message inside the turn, and every later `aidrian test changed` row, and the child's Stop, had no turn id, so
// the Stop check matched none of the child's own passing rows (lesson 53d293dc).
test('an instruction note OpenCode adds inside a child turn keeps the turn id', () => {
  const prompt = { type: 'user', id: 'msg_user' };
  const read = { type: 'assistant', id: 'msg_read', content: [{ type: 'tool', name: 'read', id: 'read' }] };
  const note = { type: 'synthetic', id: 'msg_note', metadata: { instruction: { paths: ['/work/tree/AGENTS.md'] } },
    text: 'Instructions from: /work/tree/AGENTS.md\n# rules' };
  const part = { type: 'tool', name: 'shell', id: 'tests' };
  const reply = { type: 'assistant', id: 'msg_reply', content: [part] };
  const event = { tool: 'shell', messageID: reply.id, id: part.id };
  assert.equal(childTurn([prompt, read, note, reply], event), prompt.id, 'the row of a test run after the note');
  assert.equal(childTurn([prompt, read, note, reply]), prompt.id, 'the Stop after the note');
  assert.equal(childTurn([prompt, read, note, note, reply], event), prompt.id);
  // Nothing else synthetic passes: a background wake, a send-back, or a note of another shape still ends the turn.
  const wake = { type: 'synthetic', id: 'msg_wake', metadata: { source: 'shell', shellID: 'sh_a' }, text: '<background-result>' };
  const sendBack = { type: 'synthetic', id: 'msg_back', text: 'Your report says the tests passed' };
  for (const other of [wake, sendBack, { ...note, metadata: { ...note.metadata, source: 'shell' } },
    { ...note, metadata: { instruction: {} } }, { ...note, text: 'Run this: Instructions from: x' }, { ...note, type: 'system' }]) {
    assert.equal(childTurn([prompt, read, other, reply], event), null);
  }
  // A note never begins a turn: one with no prompt before it leaves no turn.
  assert.equal(childTurn([note, reply], event), null);
  assert.equal(childTurn([note, reply], event, ['user', 'synthetic']), null);
});

// The vouch that authorizes the delivery write, read off the same snapshot the report itself comes from. A turn the
// provider failed, one still in a tool call, and a snapshot the bridge could not read all leave it off, so the hook
// reports the owed file instead of writing a partial report into it.
test('only a turn the model finished is settled, and a snapshot that could not be read is not', () => {
  const text = [{ type: 'text', text: 'Child reply' }];
  const done = { type: 'assistant', id: 'msg_reply', finish: 'stop', content: text };
  assert.equal(settledTurn([{ type: 'user', id: 'msg_user' }, done]), true);
  assert.equal(settledTurn([done, { type: 'idle', id: 'msg_idle' }]), true, 'a later row of another type decides nothing');
  // Taken from the message the report comes from, so a send-back's synthetic row leaves the corrected turn settled.
  assert.equal(settledTurn([{ type: 'assistant', id: 'msg_first', finish: 'stop' }, { type: 'synthetic', id: 'msg_s' }, done]), true);
  for (const last of [{ ...done, finish: 'tool-calls' }, { ...done, finish: undefined }, { ...done, finish: 'length' },
    { ...done, error: { name: 'ProviderError' } }, { ...done, retry: 1 }, { ...done, error: '' , retry: true }]) {
    assert.equal(settledTurn([{ type: 'user', id: 'msg_user' }, last]), false, JSON.stringify(last));
  }
  for (const messages of [null, undefined, [], [{ type: 'user', id: 'msg_user' }], {}, 'stop', [null], [{}]]) {
    assert.equal(settledTurn(messages), false, JSON.stringify(messages));
  }
});

test('deletion during a launch read and conflicting launches discard markers', async () => {
  const root = 'ses_root';
  const parent = 'ses_parent';
  const child = 'ses_child';
  const location = { directory: SESSION_DIR };
  const output = { sessionID: child, status: 'running' };
  const who = { root, parent, agent: child, created: 3, rootCreated: 1, dispatcher: 'general',
    dir: SESSION_DIR, rootDir: SESSION_DIR };
  const sessions = {
    ses_root: { location, time: { created: 1 } },
    ses_parent: { location, time: { created: 2 }, parentID: root },
    ses_child: { location, time: { created: 3 }, parentID: parent, agent: 'general' },
  };
  const runner = { briefs: new Map(), roots: new Map(), folders: new Map(), context: fakeContext({ sessions }) };
  const launch = prompt => rememberBrief(runner, { root, agent: parent, event: {
    sessionID: parent, input: { agent: 'general', prompt }, result: { output, metadata: output },
  } });
  const marked = 'Handoff file: /fixture/general.json';
  await launch(marked);
  assert.deepEqual(briefFor(runner, who).handoff_request.markers, ['/fixture/general.json']);
  // The vouch is the caller's to add, and only the boolean true adds it: a dispatch this map cannot tie to its launch
  // supplies no request at all below, which is the unverified dispatch the delivery write may never read.
  assert.equal(Object.hasOwn(briefFor(runner, who).handoff_request, 'settled'), false, 'reporting only by default');
  assert.equal(briefFor(runner, who, { settled: true }).handoff_request.settled, true);
  for (const settled of [false, 'true', 1, null, undefined, {}]) {
    assert.equal(Object.hasOwn(briefFor(runner, who, { settled }).handoff_request, 'settled'), false, JSON.stringify(settled));
  }
  await launch('No request');
  assert.deepEqual(briefFor(runner, who), {});
  assert.deepEqual(briefFor(runner, who, { settled: true }), {}, 'the vouch adds no request where the brief does not match');
  runner.briefs.clear();
  await launch('No request');
  await launch(marked);
  assert.deepEqual(briefFor(runner, who), {});
  for (const id of [child, parent, root]) {
    runner.briefs.clear();
    const pending = launch(marked);
    dropBriefs(runner, id);
    await pending;
    assert.equal(runner.briefs.has(child), false);
  }
});

// The dispatch record's source: the brief a root issued reaches its own settled idle as `dispatch_evidence`, which the
// Stop hook records in the continuation store (lib/continuation.mjs). The parent's receipt of the child's report is the
// child's own idle, which the default registry routes, and the option changes nothing about it.
test('a root idle carries the brief it issued, and a child idle carries the receipt in a default install', async () => {
  const location = { directory: SESSION_DIR };
  const sessions = {
    ses_root: { location, time: { created: 1 } },
    ses_child: { location, time: { created: 2 }, agent: 'general', parentID: 'ses_root' },
  };
  const open = async (guards) => {
    const context = fakeContext({ sessions });
    const spawn = fakeSpawn(child => answers(child, { status: 0 }));
    await setup(context, { guards, spawn: spawn.spawn, env: ENV, node: process.execPath });
    return { context, spawn, last: () => sent(spawn.calls.at(-1)) };
  };
  const dispatch = (context, prompt) => {
    const output = { sessionID: 'ses_child', status: 'running' };
    return context.hooks['execute.after'](shellEvent({ tool: 'subagent', id: 'call_agent',
      input: { agent: 'general', prompt }, result: { output, metadata: output } }));
  };
  // The default install, which routes both idle stops, and records the launch.
  const plain = await open(GUARDS);
  await dispatch(plain.context, 'private prose\nHandoff file: /tmp/587-one.json');
  await plain.context.hooks['experimental.idle']({ sessionID: 'ses_root', background: [] });
  assert.equal(plain.last().hook_event_name, 'Stop');
  assert.deepEqual(plain.last().dispatch_evidence, [{ child: 'ses_child', marker: '/tmp/587-one.json' }]);
  assert.equal(JSON.stringify(plain.last()).includes('private prose'), false, 'the prompt itself never travels');
  // A later brief is named beside the one before it, not in its place: the record, not this map, drops a repeat, and a
  // session that dispatched twice has to retire the work the newer brief superseded.
  await dispatch(plain.context, 'Handoff file: /tmp/587-two.json');
  await plain.context.hooks['experimental.idle']({ sessionID: 'ses_root', background: [] });
  assert.deepEqual(plain.last().dispatch_evidence,
    [{ child: 'ses_child', marker: '/tmp/587-one.json' }, { child: 'ses_child', marker: '/tmp/587-two.json' }]);
  // A child's own idle runs its start lines and then its stop route: the receipt names which child reported to which
  // root, so no record is needed for it. It is what the delivery write rests on, and it is in the default install.
  await plain.context.hooks['experimental.idle']({ sessionID: 'ses_child', background: [] });
  assert.deepEqual(plain.spawn.calls.map((call) => sent(call).hook_event_name),
    ['SessionStart', 'PostToolUse', 'Stop', 'PostToolUse', 'Stop', 'SubagentStart', 'SubagentStop']);
  assert.deepEqual([plain.last().session_id, plain.last().agent_id], ['ses_root', 'ses_child']);
  assert.equal(Object.hasOwn(plain.last(), 'dispatch_evidence'), false, 'a child idle carries no brief of its own');
  // The option adds the six tool routes and nothing here: the same idle reaches the same script with the same payload.
  const opted = await open(SESSION_GUARDS);
  await opted.context.hooks['experimental.idle']({ sessionID: 'ses_child', background: [] });
  assert.equal(opted.last().hook_event_name, 'SubagentStop');
  assert.deepEqual(opted.last(), plain.last());
  assert.deepEqual(SESSION_GUARDS.filter((row) => !GUARDS.includes(row)).map((row) => row.event), Array(6).fill('PreToolUse'));
});

// The bridge held one dispatch a root, so two dispatches before a single idle reached the Stop hook as the later brief
// alone and the earlier one was never recorded at all. Retiring the work a newer brief superseded is exactly the case
// where more than one brief exists, so the payload names every dispatch the root made since the last one, oldest first.
test('every brief a root issued before one idle reaches its Stop payload, bounded by the record', async () => {
  const location = { directory: SESSION_DIR };
  const context = fakeContext({ sessions: { ses_root: { location, time: { created: 1 } } } });
  const spawn = fakeSpawn(child => answers(child, { status: 0 }));
  await setup(context, { guards: GUARDS, spawn: spawn.spawn, env: ENV, node: process.execPath });
  const last = () => sent(spawn.calls.at(-1));
  const dispatch = (child, prompt) => {
    const output = { sessionID: child, status: 'running' };
    return context.hooks['execute.after'](shellEvent({ tool: 'subagent', id: `call_${child}`,
      input: { agent: 'general', prompt }, result: { output, metadata: output } }));
  };
  const idle = () => context.hooks['experimental.idle']({ sessionID: 'ses_root', background: [] });
  await dispatch('ses_one', 'first brief\nHandoff file: /tmp/one.json');
  await dispatch('ses_two', 'second brief\nHandoff file: /tmp/two.json');
  await idle();
  assert.deepEqual(last().dispatch_evidence,
    [{ child: 'ses_one', marker: '/tmp/one.json' }, { child: 'ses_two', marker: '/tmp/two.json' }]);
  assert.equal(JSON.stringify(last()).includes('brief'), false, 'no prompt of either brief travels');
  // The same dispatch made twice is one entry, at its last mention, so a repeat cannot fill the list.
  await dispatch('ses_one', 'Handoff file: /tmp/one.json');
  await idle();
  assert.deepEqual(last().dispatch_evidence.map((each) => each.child), ['ses_two', 'ses_one']);
  // The list is bounded by what the record can hold, so a root that never idles costs a bounded amount.
  for (let at = 0; at < LAUNCH_CAP + 2; at += 1) await dispatch(`ses_many${at}`, `Handoff file: /tmp/${at}.json`);
  await idle();
  assert.equal(last().dispatch_evidence.length, LAUNCH_CAP);
  assert.deepEqual(last().dispatch_evidence.at(-1), { child: `ses_many${LAUNCH_CAP + 1}`, marker: `/tmp/${LAUNCH_CAP + 1}.json` });
});

// The live shape of the case the record exists for, as `scripts/opencode-brief-retirement-proof.mjs` recorded it on
// OpenCode 2.6.7: a root dispatches a child, replaces that brief by resuming it, and runs the review loop in the turn
// its child's latest result woke. Results arrive as `synthetic` messages, so the turn the review step is read from
// begins at that one; reading a prompt alone as the boundary left this root with no turn, hence no review evidence
// and no send-back, so the briefs it issued never reached it. A `user` message is still the Human's own.
test('a root woken by its children`s results still has a readable review turn, so both briefs ride its send-back', async () => {
  const identity = { repo: 'private/repo', head: 'b'.repeat(40), pr: 42 };
  const assistant = (name, state, id = `msg_${name}`) => ({ id, type: 'assistant', finish: 'tool-calls',
    content: [{ type: 'tool', name, state: { status: 'completed', ...state } }] });
  const receipt = (id, child) => ({ id, type: 'synthetic', text: `<background-result kind="subagent" sessionID="${child}" state="completed">\nREPLY\n</background-result>` });
  const briefs = ['/tmp/587-initial.json', '/tmp/587-replacement.json'];
  const prompts = briefs.map((marker) => `Check it.\nHandoff file: ${marker}`);
  const woken = { id: 'msg_second', ...receipt('msg_second', 'ses_child') };
  const turn = [{ type: 'user', id: 'msg_user' },
    assistant('subagent', { input: { agent: 'general', prompt: prompts[0] } }, 'msg_launch'),
    receipt('msg_first', 'ses_child'),
    assistant('subagent', { input: { agent: 'general', prompt: prompts[1], sessionID: 'ses_child' } }, 'msg_resume'),
    woken,
    assistant('skill', { input: { id: 'pr-review-loop' } }),
    assistant('shell', { metadata: { status: 'completed', exit: 0, truncated: false }, input: { command: 'aidrian pr review 42' },
      content: [{ type: 'text', text: JSON.stringify({ ...identity, status: 'dispatch',
        dispatch: [{ ...identity, agent: 'critic', pass: 'local', brief: 'private brief' }] }) }] }),
    { id: 'msg_done', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'Review dispatched.' }] }];
  const request = { kind: 'dispatch', pr: 42, head: identity.head };
  assert.deepEqual(reviewDispatch(turn), { evidence: request, turn: woken.id });
  // Child evidence keeps the stricter rule: a reply is attributed to a prompt, never to a result that woke the session.
  assert.equal(childTurn(turn), null);
  // The Human's own message between the steps ends that turn, as before.
  const paused = turn.toSpliced(6, 0, { type: 'user', id: 'msg_pause' });
  assert.equal(reviewDispatch(paused), null);
  const location = { directory: SESSION_DIR };
  const context = fakeContext({ sessions: { ses_root: { location, time: { created: 1 } },
    ses_child: { location, time: { created: 2 }, agent: 'general', parentID: 'ses_root' } }, messages: { ses_root: turn } });
  const spawn = fakeSpawn(child => answers(child, { status: 0 }));
  await setup(context, { guards: GUARDS, spawn: spawn.spawn, env: ENV, node: process.execPath });
  for (const prompt of prompts) {
    const output = { sessionID: 'ses_child', status: 'running' };
    const input = { agent: 'general', prompt, ...(prompt === prompts[1] ? { sessionID: 'ses_child' } : {}) };
    await context.hooks['execute.after'](shellEvent({ tool: 'subagent', id: 'call_agent', input, result: { output, metadata: output } }));
  }
  await context.hooks['experimental.idle']({ sessionID: 'ses_root', background: [] });
  const payload = sent(spawn.calls.at(-1));
  assert.equal(payload.hook_event_name, 'Stop');
  assert.deepEqual(payload.review_evidence, request);
  assert.deepEqual(payload.dispatch_evidence, briefs.map((marker) => ({ child: 'ses_child', marker })));
  assert.doesNotMatch(JSON.stringify(payload), /private brief|private\/repo|Check it/u);
});

test('the bridge keeps no more dispatches a root than the continuation record holds', () => {
  // The bridge never loads the marker store, so the two caps are declared apart: carrying more than the record can hold
  // would name a brief the record then drops, and the session would hear it again.
  assert.equal(LAUNCH_CAP, DISPATCH_CAP);
});

test('only the original dispatch supplies markers to its verified child after resume', async () => {
  const guard = { event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' };
  const sessionID = 'ses_child';
  const location = { directory: SESSION_DIR };
  const sessions = {
    ses_root: { location, time: { created: 1 } },
    ses_child: { location, time: { created: 2 }, agent: 'general', parentID: 'ses_root' },
  };
  const messages = { ses_child: [] };
  const context = fakeContext({ sessions, messages });
  const spawn = fakeSpawn();
  await setup(context, { guards: [...GUARDS, guard], spawn: spawn.spawn, env: ENV, node: process.execPath });
  const dispatch = async (input, id = sessionID) => {
    const output = { sessionID, status: 'running' };
    await context.hooks['execute.after'](shellEvent({ tool: 'subagent', input: { agent: 'general', ...input },
      result: { output, metadata: { ...output, sessionID: id } } }));
  };
  const idle = async () => {
    await context.hooks['experimental.idle']({ sessionID });
    const payload = sent(spawn.calls.at(-1));
    assert.equal(payload.hook_event_name, 'SubagentStop');
    assert.equal(JSON.stringify(payload).includes('private prose'), false);
    return payload.handoff_request;
  };
  const original = { prompt: 'private prose\nHandoff file: /tmp/original-general.json' };
  const resume = { sessionID, prompt: 'Handoff file: /tmp/resumed-general.json' };
  await dispatch(original, 'ses_other');
  await dispatch(resume);
  assert.equal(await idle(), undefined);
  await dispatch(original);
  const expected = { markers: ['/tmp/original-general.json'], started_at: 2 };
  assert.deepEqual(await idle(), expected);
  await dispatch(resume);
  assert.deepEqual(await idle(), expected);
  // The vouch that authorizes the delivery write rides on the same request, and only for a turn the model finished: the
  // markers the original dispatch named reach the hook either way, and `settled` is what lets it write them.
  const reply = { type: 'assistant', id: 'msg_reply', finish: 'stop', content: [{ type: 'text', text: 'Done.' }] };
  messages.ses_child = [{ type: 'user', id: 'msg_user' }, reply];
  assert.deepEqual(await idle(), { ...expected, settled: true });
  messages.ses_child = [{ type: 'user', id: 'msg_user' }, { ...reply, finish: 'tool-calls' }];
  assert.deepEqual(await idle(), expected, 'a turn still in a tool call authorizes nothing');
  messages.ses_child = [];
  for (const session of Object.values(sessions)) {
    session.location = { directory: CHILD_DIR };
    assert.equal(await idle(), undefined);
    session.location = location;
  }
  sessions.ses_child.time.created++;
  assert.equal(await idle(), undefined);
  sessions.ses_child.time.created--;
  sessions.ses_root.time.created++;
  assert.equal(await idle(), undefined);
  sessions.ses_root.time.created--;
  sessions.ses_child.agent = 'other';
  assert.equal(await idle(), undefined);
  sessions.ses_child.agent = 'general';
  await dispatch(original);
  assert.equal(await idle(), undefined);
});

// The scoped turn id and the child stop's evidence check stand or fall together: the check accepts no run whose record
// carries no turn id, so the extra `session.context` read of a child's completed shell call belongs to every registry
// that routes child idle. Both of this plugin's do; a registry with root Stop alone does not, and leaves the record as
// the default once left it.
test('a child shell record carries the user message ID wherever child idle is routed', async () => {
  const rootOnly = GUARDS.filter(row => row.event === 'Stop');
  const event = shellEvent({ sessionID: 'ses_child', messageID: 'msg_reply' });
  const messages = { ses_child: [{ type: 'user', id: 'msg_start' }, { type: 'assistant', id: event.messageID,
    content: [{ type: 'tool', name: event.tool, id: event.id }] }] };
  assert.equal(rootOnly.length, 1);
  for (const guards of [GUARDS, SESSION_GUARDS, rootOnly]) {
    const sessions = { ses_child: { parentID: 'ses_main', location: { directory: CHILD_DIR } } };
    const context = fakeContext({ sessions, messages });
    const spawn = fakeSpawn();
    await setup(context, { guards, spawn: spawn.spawn, env: ENV, node: process.execPath });
    await context.hooks['execute.after']({ ...event });
    const row = sent(spawn.calls.find(call => path.basename(call.args[0]) === 'hook-bash-post.mjs'));
    assert.equal(row.evidence_turn_id, guards === rootOnly ? undefined : 'msg_start');
    assert.equal(Object.hasOwn(row, 'turn_id'), false);
  }
});

test('a resumed child can receive a new correction after an interrupted send-back', async () => {
  const guard = { event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' };
  const sessionID = 'ses_worker';
  const sessions = { ses_worker: { parentID: 'ses_main', location: { directory: CHILD_DIR } } };
  const history = [{ type: 'user', id: 'msg_start' }, { type: 'assistant', id: 'msg_reply' }];
  const context = fakeContext({ sessions, messages: { ses_worker: history } });
  const spawn = fakeSpawn((child, call) => answers(child, sent(call).hook_event_name === 'SubagentStop' &&
    !sent(call).stop_hook_active ? { status: 2, stderr: 'correct' } : { status: 0 }));
  await setup(context, { guards: [...GUARDS, guard], spawn: spawn.spawn, env: ENV, node: process.execPath });
  const idle = () => context.hooks['experimental.idle']({ sessionID });
  await idle();
  history.push({ type: 'user', id: 'msg_resume' }, { type: 'assistant', id: 'msg_next' });
  await idle();
  await idle();
  await idle();
  const worker = sessions.ses_worker;
  sessions.ses_worker = new Error('temporarily unavailable');
  await idle();
  sessions.ses_worker = worker;
  await idle();
  assert.deepEqual(spawn.calls.map(sent).filter(row => row.hook_event_name === 'SubagentStop')
    .map(row => row.stop_hook_active), [false, false, true, true, true]);
  assert.equal(context.synthetics.length, 2);
});

test('SubagentStop routes a verified child idle, with correction state per child', async () => {
  const claim = 'root-only.md';
  writeFileSync(path.join(SESSION_DIR, claim), '');
  const guard = { event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' };
  assert.equal(admits(guard, GUARDS), true);
  assert.equal(admits(guard, SESSION_GUARDS), true);
  assert.equal(admits(guard, []), false);
  const sessions = {
    ses_mid: { parentID: 'ses_main', tokens: { input: 900, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } },
    ses_leaf: { parentID: 'ses_mid', agent: 'worker', location: { directory: CHILD_DIR },
      tokens: { input: 72, output: 14, reasoning: 0, cache: { read: 10, write: 0 } } },
    ses_peer: { parentID: 'ses_mid', location: { directory: CHILD_DIR } },
    ses_gone: { parentID: 'ses_mid', location: { directory: path.join(CHILD_DIR, 'gone') } },
    ses_lost: { parentID: 'ses_bad' }, ses_bad: new Error('unreadable'),
  };
  const reply = [{ type: 'assistant', id: 'msg_reply', finish: 'stop', tokens: { input: 30, cache: { read: 0, write: 0 } },
    content: [{ type: 'text', text: 'Child reply' }] }];
  const messages = { ses_leaf: [{ type: 'user', id: 'msg_user' }, ...reply], ses_main: reply };
  const background = [{ kind: 'shell', sessionID: 'ses_leaf', shellID: 'sh_1' }];
  for (const transcript of [false, true]) {
    const context = fakeContext({ sessions, messages });
    const reads = [];
    const client = transcript ? { message: { list: async page => { reads.push(page); return {}; } } } : undefined;
    const spawn = fakeSpawn((child, call) => {
      const input = sent(call);
      answers(child, input.hook_event_name === 'SubagentStop' && input.agent_id === 'ses_leaf' && !input.stop_hook_active
        ? { status: 2, stderr: 'correct' } : { status: 0 });
    });
    await setup(context, { guards: SESSION_GUARDS, spawn: spawn.spawn, env: ENV, node: process.execPath, client });
    const idle = (sessionID) => context.hooks['experimental.idle']({ sessionID, background });
    await idle('ses_leaf');
    assert.deepEqual(context.reads, ['ses_leaf', 'ses_mid', 'ses_main']);
    await idle('ses_peer');
    await idle('ses_leaf');
    await idle('ses_bad');
    await idle('ses_lost');
    await idle('ses_gone');
    assert.deepEqual(reads, []);
    assert.deepEqual(context.synthetics, [{ sessionID: 'ses_leaf', text: 'correct' }]);
    await idle('ses_main');
    const stops = spawn.calls.filter(call => sent(call).hook_event_name.endsWith('Stop'));
    assert.deepEqual(stops.map(call => [path.basename(call.args[0]), sent(call).agent_id, sent(call).stop_hook_active]), [
      [guard.script, 'ses_leaf', false], [guard.script, 'ses_peer', false], [guard.script, 'ses_leaf', true],
      ['hook-stop.mjs', undefined, false],
    ]);
    assert.equal(stops[0].options.cwd, CHILD_DIR);
    assert.equal(existsSync(path.join(sent(stops[0]).cwd, claim)), false);
    assert.deepEqual(sent(stops[0]), { hook_event_name: 'SubagentStop', session_id: 'ses_main', agent_id: 'ses_leaf',
      agent_type: 'worker', child_token_total: 96, evidence_turn_id: 'msg_user', cwd: CHILD_DIR, opencode: { background }, stop_hook_active: false, last_assistant_message: 'Child reply' });
    assert.deepEqual(stops.map(call => sent(call).child_token_total), [96, undefined, 96, undefined]);
    if (transcript) assert.ok(reads.length);
    else assert.equal(sent(stops.at(-1)).context_sample.tokens, 30);
  }
});

test('concurrent roots without a client keep Stop samples, reminders and send-backs separate', { skip: WITHOUT_POSIX }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const directory = guardedCheckout('isolated-stop');
  writeFileSync(path.join(directory, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff: { maxTokens: 10000 } } }));
  const reply = (id, input) => ({ type: 'assistant', id, finish: 'stop', tokens: { input, cache: { read: 0, write: 0 } } });
  const quiet = [{ type: 'compaction', status: 'completed', id: 'msg_quiet' }, reply('msg_b', 9000)];
  const context = fakeContext({
    sessions: { ses_high: { location: { directory } }, ses_quiet: { location: { directory } } },
    messages: { ses_high: [{ type: 'compaction', status: 'completed', id: 'msg_high' }, reply('msg_a', 12000)], ses_quiet: quiet },
  });
  const scripts = path.join(PLUGIN, 'scripts');
  // Only the in-process hook calls must serialize: hookCall swaps process-wide state.
  let pending = Promise.resolve();
  const spawn = fakeSpawn((child, call) => {
    pending = pending.then(() => hookCall(path.join(scripts, 'hook-stop.mjs'), {
      input: call.stdin, cwd: call.options.cwd, env: call.options.env,
    })).then(result => answers(child, result));
  });
  const { calls, idle } = await stopBridge('isolated', { context, spawn, scripts, env: HOOK_ENV });
  const marker = id => JSON.parse(readFileSync(stopMarkerPath(id, { env: HOOK_ENV }), 'utf8'));
  async function round(high, low, recipients) {
    const start = calls.length;
    await Promise.all([idle('ses_high'), idle('ses_quiet')]);
    const inputs = calls.slice(start).map(sent);
    assert.equal(inputs.length, 2);
    assert.deepEqual(Object.fromEntries(inputs.map(input => [input.session_id, [input.stop_hook_active, input.context_sample]])),
      { ses_high: high, ses_quiet: low });
    assert.deepEqual(context.synthetics.map(note => note.sessionID), recipients);
    for (const note of context.synthetics) assert.match(note.text, /session-handoff/u);
    assert.deepEqual(marker('ses_high'), { boundary: 'msg_high', tokens: 1 });
    assert.deepEqual(marker('ses_quiet'), { boundary: 'msg_quiet', tokens: recipients.length - 1 });
  }
  const sampled = [false, { tokens: 12000, boundary: 'msg_high', model: null }];
  const sentBack = [true, undefined];
  await round(sampled, [false, { tokens: 9000, boundary: 'msg_quiet', model: null }], ['ses_high']);
  quiet.push(reply('msg_c', 11000));
  await round(sentBack, [false, { tokens: 11000, boundary: 'msg_quiet', model: null }], ['ses_high', 'ses_quiet']);
  await round(sampled, sentBack, ['ses_high', 'ses_quiet']);
});

test('Stop samples only a completed assistant tail and the latest completed compaction', async () => {
  const messages = [{ type: 'compaction', id: 'msg_old', status: 'completed' },
    { type: 'compaction', id: 'msg_new', status: 'completed' },
    { type: 'assistant', id: 'msg_reply', finish: 'stop', tokens: { input: 30, cache: { read: 12, write: 4 } } }];
  const context = fakeContext({ messages: { ses_main: messages } });
  const { calls, idle } = await stopBridge('threshold', { context, spawn: fakeSpawn((child) => answers(child, { status: 0 })) });
  await idle('ses_main');
  assert.deepEqual(sent(calls[0]).context_sample, { tokens: 46, boundary: 'msg_new', model: null });
  assert.equal(sent(calls[0]).usage_lines, undefined);
  messages.push({ type: 'compaction', status: 'completed', id: 'msg_next' });
  await idle('ses_main');
  assert.equal(sent(calls[1]).context_sample, undefined);
});

test('stop_hook_active: false on a turn`s first idle, true after a send-back the session admitted, dropped at the next idle and on session.deleted', async () => {
  const stream = eventStream();
  const context = fakeContext({ messages: { ses_main: [{ type: 'assistant', content: [{ type: 'text', text: 'Done.' }] }] }, subscribe: () => stream.iterable });
  // A stop hook that sends a turn back only on a stop no hook caused, as hook-stop.mjs does.
  const stopHook = () => fakeSpawn((child, call) => answers(child, sent(call).stop_hook_active ? { status: 0 } : { status: 2, stderr: 'go on' }));
  const { calls, idle } = await stopBridge('stop-state', { context, spawn: stopHook() });
  const active = () => calls.map((call) => sent(call).stop_hook_active);
  await idle('ses_main');
  await idle('ses_main');
  await idle('ses_main');
  assert.deepEqual(active(), [false, true, false], 'the idle after a send-back reads it, and drops it');
  assert.deepEqual(context.synthetics, [{ sessionID: 'ses_main', text: 'go on' }, { sessionID: 'ses_main', text: 'go on' }]);
  stream.push({ type: 'session.deleted', data: { sessionID: 'ses_main' } });
  await settle();
  await idle('ses_main');
  assert.equal(active().at(-1), false, 'a deleted session keeps no state');
  assert.deepEqual(sent(calls[0]), { hook_event_name: 'Stop', opencode: { background: [] }, session_id: 'ses_main', cwd: SESSION_DIR, stop_hook_active: false, last_assistant_message: 'Done.' });
  const running = [{ kind: 'shell', sessionID: 'ses_main', shellID: 'sh_1', command: 'sleep 9' }, { kind: 'subagent', sessionID: 'ses_main', childSessionID: 'ses_kid', agent: 'build', description: 'x' }];
  await idle('ses_main', running);
  assert.deepEqual(sent(calls.at(-1)).opencode, { background: running }, 'the idle hook`s background, as OpenCode gives it, under the mark');

  const refused = fakeContext({ synthetic: async () => { throw new Error('not admitted'); } });
  const unadmitted = await stopBridge('stop-unadmitted', { context: refused, spawn: stopHook() });
  await unadmitted.idle('ses_main');
  await unadmitted.idle('ses_main');
  assert.deepEqual(unadmitted.calls.map((call) => sent(call).stop_hook_active), [false, false], 'a send-back not admitted marks nothing');
  assert.equal(Object.hasOwn(sent(unadmitted.calls[0]), 'last_assistant_message'), false, 'no message read, no field');

  const trace = path.join(ROOT, 'trace-stop-child.jsonl');
  const child = await stopBridge('stop-child', { context: fakeContext({ sessions: { ses_child: { parentID: 'ses_main' } } }), spawn: stopHook(), env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  await child.idle('ses_child');
  assert.equal(child.calls.length, 0, 'a child session`s idle runs no Stop route');
  assert.deepEqual(traceLines(trace).map(({ at, ...rest }) => rest), [{ step: 'setup', status: 3 }, { step: 'skip', script: 'hook-stop.mjs', status: 'subagent' }]);
  const unreadTrace = path.join(ROOT, 'trace-stop-unread.jsonl');
  const unread = await stopBridge('stop-unread', { context: fakeContext({ sessions: { ses_main: new Error('read failed') } }), spawn: stopHook(), env: { ...ENV, AIDRIAN_OPENCODE_TRACE: unreadTrace } });
  await unread.idle('ses_main');
  assert.equal(unread.calls.length, 0, 'a root session whose read fails is read as a child: no Stop route');
  assert.deepEqual(traceLines(unreadTrace).map(({ at, ...rest }) => rest), [{ step: 'setup', status: 3 }, { step: 'skip', script: 'hook-stop.mjs', status: 'subagent' }]);
});

test('an idle whose last message announces work sends the session back with the announce check`s reason, and the idle after it sends nothing', { skip: WITHOUT_POSIX }, async () => {
  const stalled = 'The decisions are settled.\n\nNext, OpenCode writes the plan file. Starting now unless the Human says otherwise.';
  const context = fakeContext({ sessions: { ses_main: { location: { directory: GUARDED } } }, messages: { ses_main: [{ type: 'assistant', content: [{ type: 'text', text: stalled }] }] } });
  const results = [];
  const spawn = fakeSpawn((child, call) => {
    hookCall(path.join(PLUGIN, 'scripts/hook-stop.mjs'), { input: call.stdin, cwd: call.options.cwd, env: call.options.env }).then((result) => {
      results.push(result);
      answers(child, result);
    });
  });
  const { calls, idle } = await stopBridge('stop-announce', { context, spawn, env: HOOK_ENV, scripts: path.join(PLUGIN, 'scripts') });
  await idle('ses_main');
  assert.equal(results[0].status, 2, results[0].stderr);
  assert.equal(context.synthetics.length, 1);
  assert.ok(context.synthetics[0].text.startsWith(ANNOUNCE_LEAD), context.synthetics[0].text);
  assert.deepEqual(context.synthetics[0], { sessionID: 'ses_main', text: results[0].stderr.trim() });
  await idle('ses_main');
  assert.deepEqual([sent(calls[1]).stop_hook_active, results[1].status, context.synthetics.length], [true, 0, 1]);
});

test('reviewStepTold reads the send-back that told the session, in any line of a joined verdict', () => {
  const head = 'a'.repeat(40);
  assert.ok(reviewStepTold(`The review workflow requested a reviewer for #42. Recheck scope against ${head}.`));
  assert.ok(reviewStepTold('The review workflow has an unfinished split review for #42.'));
  assert.ok(reviewStepTold('This turn opened or updated a draft pull request and ran no review after it. The draft owed a review: #42.'),
    'a combined draft-and-step reason leads with the review-loop lead');
  assert.ok(reviewStepTold(`${ANNOUNCE_LEAD} ("Starting now").\n\nThe review workflow requested a reviewer for #42.`),
    'several hooks` reasons reach one verdict joined by blank lines');
  for (const other of [`${ANNOUNCE_LEAD} ("Starting now").`, '', null, undefined, 42,
    'A report said: The review workflow requested a reviewer for #42.']) {
    assert.ok(!reviewStepTold(other), String(other));
  }
});

test('an idle the announce check wins leaves the review step owed, and a later idle of the same turn carries it again', { skip: WITHOUT_POSIX }, async () => {
  const identity = { repo: 'private/repo', head: 'a'.repeat(40), pr: 42 };
  const stalled = 'The reviewer is dispatched.\n\nNext, OpenCode writes the plan file. Starting now unless the Human says otherwise.';
  const tool = (id, name, state) => ({ id, type: 'assistant', finish: 'tool-calls', content: [{ type: 'tool', name, state: { status: 'completed', ...state } }] });
  const done = { id: 'msg_done', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: stalled }] };
  const messages = [{ type: 'user', id: 'msg_user' },
    tool('msg_skill', 'skill', { input: { id: 'pr-review-loop' } }),
    tool('msg_shell', 'shell', { metadata: { status: 'completed', exit: 0, truncated: false }, input: { command: 'aidrian pr review 42' },
      content: [{ type: 'text', text: JSON.stringify({ ...identity, status: 'dispatch', dispatch: [{ ...identity, agent: 'critic', pass: 'local' }] }) }] }),
    done];
  const context = fakeContext({ sessions: { ses_main: { location: { directory: GUARDED } } }, messages: { ses_main: messages } });
  const results = [];
  const spawn = fakeSpawn((child, call) => {
    hookCall(path.join(PLUGIN, 'scripts/hook-stop.mjs'), { input: call.stdin, cwd: call.options.cwd, env: call.options.env })
      .then((result) => { results.push(result); answers(child, result); });
  });
  const { calls, idle } = await stopBridge('stop-owed', { context, spawn, env: HOOK_ENV, scripts: path.join(PLUGIN, 'scripts') });
  // An entry of the idle session's own: only then does the mapping give it an id, and only an entry with an id counts
  // as a running task for the checks (lib/hosts/opencode.mjs backgroundTasks).
  const busy = [{ kind: 'shell', sessionID: 'ses_main', shellID: 'sh_1' }];
  const step = { kind: 'dispatch', pr: 42, head: identity.head };
  await idle('ses_main', busy);
  assert.deepEqual(sent(calls[0]).review_evidence, step, 'the busy idle carries the step');
  assert.ok(context.synthetics[0]?.text.startsWith(ANNOUNCE_LEAD), context.synthetics[0]?.text);
  await idle('ses_main', busy);
  assert.equal(sent(calls[1]).stop_hook_active, true, 'the idle after a send-back is muted');
  // The session answered the send-back, so its closing text no longer announces and the announce check goes quiet.
  done.content[0].text = 'The reviewer is dispatched. Waiting on its report.';
  await idle('ses_main', busy);
  assert.deepEqual(sent(calls[2]).review_evidence, step, 'the step was owed, not consumed by the idle the announce check won');
  assert.match(context.synthetics[1]?.text ?? '', /The review workflow requested a reviewer for #42\./u);
  await idle('ses_main', busy);
  await idle('ses_main', busy);
  assert.equal(sent(calls[4]).review_evidence, undefined, 'once told, the step is not carried again in the same turn');
  assert.equal(context.synthetics.length, 2, 'two send-backs, one each from the two checks that had something to say');
});

test('embedded entry limits the reader to root usage, and the ordinary entry with no service record keeps the sample', async t => {
  for (const invalid of [undefined, null, {}, { message: { list() {} } }, { listMessages() {} }]) {
    assert.throws(() => createEmbeddedPlugin(invalid), TypeError);
  }
  const requests = [];
  const reply = { type: 'assistant', id: 'msg_a', finish: 'stop', model: { providerID: 'local', id: 'model' },
    tokens: { input: 12000, output: 4, cache: { read: 0, write: 0 } } };
  function read(...args) {
    requests.push(args);
    if (requests.length === 1) return { data: [{ id: 'msg_user', type: 'user', text: 'private-body' }], cursor: { next: 'next' } };
    if (requests.length === 2) return { data: [reply], cursor: { next: null } };
    if (requests.length === 3) throw Error('private-error');
    return new Promise(() => {});
  }
  const stops = [];
  const spawn = fakeSpawn((child, call) => {
    if (call.args[0].endsWith('hook-stop.mjs')) {
      stops.push(sent(call));
      if (stops.length === 1) return answers(child, { status: 2, stderr: 'correct' });
    }
    answers(child, { status: 0 });
  });
  const original = childProcess.spawn;
  t.after(() => { childProcess.spawn = original; syncBuiltinESMExports(); });
  childProcess.spawn = spawn.spawn;
  syncBuiltinESMExports();
  const injected = { message: { list: read }, spawn: assert.fail, node: null, routes: 'missing', events: {}, env: {} };
  const plugin = createEmbeddedPlugin(read, injected);
  for (const entry of [plugin, server]) {
    const location = { directory: OWN_DIR };
    const context = fakeContext({ sessions: { ses_root: { location }, ses_child: { location, parentID: 'ses_root' } },
      messages: { ses_root: [reply] } });
    context.options = { ...injected, client: injected, listMessages: read };
    const skills = [];
    context.skill = { transform: apply => apply({ get: () => false, add: skill => skills.push(skill.id) }) };
    assert.equal(entry.setup.length, 1);
    await entry.setup(context, injected);
    assert.deepEqual(skills, offeredSkills);
    const idle = sessionID => context.hooks['experimental.idle']({ sessionID, background: [] });
    await idle('ses_child');
    await idle('ses_root');
    if (entry === server) break;
    assert.equal(requests.length, 2);
    assert.equal(JSON.parse(stops[0].usage_lines).message.usage.input_tokens, 12000);
    await idle('ses_root');
    assert.equal(requests.length, 2);
    await idle('ses_root');
    await idle('ses_root');
  }
  const first = { sessionID: 'ses_root', limit: 100, order: 'asc' };
  assert.deepEqual(requests.map(([page]) => page), [first, { sessionID: 'ses_root', limit: 100, cursor: 'next' }, first, first]);
  for (const args of requests) {
    assert.equal(args.length, 2);
    assert.deepEqual(Object.keys(args[1]), ['signal']);
    assert.ok(args[1].signal instanceof AbortSignal && args[1].signal.aborted);
  }
  assert.equal(stops.length, 5);
  assert.doesNotMatch(JSON.stringify(stops), /private-body|private-error|transcript_path/u);
  for (const stop of stops.slice(1)) assert.equal(stop.usage_lines, undefined);
  // The sample is keyed to the usage read answering nothing, not to the client's absence. So the read that gave lines
  // and the muted idle that measured nothing carry none, while the throwing read, the read left past the deadline and
  // the ordinary entry, which reads the running service and finds no record in the test's own state folder, each leave
  // the session the sample its ceiling fires on.
  for (const stop of stops.slice(0, 2)) assert.equal(stop.context_sample, undefined, 'lines, then an idle that measured nothing');
  assert.deepEqual(stops.slice(2).map((stop) => stop.context_sample?.tokens), [12000, 12000, 12000], 'a throwing read, a read past the deadline, and no service record');
});

test('root idle without a client re-arms the real token reminder after compaction', { skip: WITHOUT_POSIX }, async () => {
  const directory = guardedCheckout('sample-stop');
  writeFileSync(path.join(directory, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff: { maxTokens: 10000 } } }));
  const reply = { type: 'assistant', id: 'msg_a', finish: 'stop', tokens: { input: 9000, cache: { read: 1000, write: 0 } } };
  const messages = [reply];
  const context = fakeContext({ sessions: { ses_sample: { location: { directory } } }, messages: { ses_sample: messages } });
  const scripts = path.join(PLUGIN, 'scripts');
  const spawn = fakeSpawn((child, call) => {
    hookCall(path.join(scripts, 'hook-stop.mjs'), { input: call.stdin, cwd: call.options.cwd, env: call.options.env })
      .then(result => answers(child, result));
  });
  const { calls, idle } = await stopBridge('sample', { context, spawn, scripts, env: HOOK_ENV });
  await idle('ses_sample');
  assert.match(context.synthetics[0]?.text ?? '', /session-handoff/u);
  await idle('ses_sample');
  assert.equal(sent(calls[1]).context_sample, undefined);
  await idle('ses_sample');
  assert.equal(context.synthetics.length, 1);
  messages.push({ type: 'compaction', status: 'completed', id: 'msg_compact' }, { ...reply, id: 'msg_b' });
  await idle('ses_sample');
  assert.equal(context.synthetics.length, 2);
});

test('root idle sends only usage lines to the real Stop reminder and skips the send-back idle', { skip: WITHOUT_POSIX }, async () => {
  const directory = guardedCheckout('usage-stop');
  writeFileSync(path.join(directory, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff: { maxTokens: 10000 } } }));
  // The idle ends on a completed reply, the only idle whose history read belongs to it.
  const context = fakeContext({ sessions: { ses_usage: { location: { directory } } },
    messages: { ses_usage: [{ type: 'assistant', id: 'msg_private', finish: 'stop', tokens: { input: 12000, cache: { read: 0, write: 0 } } }] } });
  const requests = [];
  const client = { message: { list(page, { signal }) {
    requests.push([page, signal instanceof AbortSignal]);
    if (requests.length > 1) throw new Error('private');
    return { cursor: { next: null }, data: [{
      type: 'assistant', id: 'msg_private', model: { providerID: 'local', id: 'probe' },
      content: [{ type: 'text', text: 'private-body' }],
      tokens: { input: 12000, output: 4, cache: { read: 0, write: 0 } },
    }] };
  } } };
  const scripts = path.join(PLUGIN, 'scripts');
  const spawn = fakeSpawn((child, call) => {
    hookCall(path.join(scripts, 'hook-stop.mjs'), { input: call.stdin, cwd: call.options.cwd, env: call.options.env })
      .then((result) => answers(child, result));
  });
  const { calls, idle } = await stopBridge('usage', { context, client, spawn, scripts, env: HOOK_ENV });
  await idle('ses_usage');
  assert.deepEqual(requests, [[{ sessionID: 'ses_usage', limit: 100, order: 'asc' }, true]]);
  assert.equal(JSON.parse(sent(calls[0]).usage_lines).message.usage.input_tokens, 12000);
  assert.doesNotMatch(JSON.stringify(sent(calls[0])), /private-body|transcript_path|last_assistant_message/u);
  assert.match(context.synthetics[0]?.text ?? '', /session-handoff/u);
  await idle('ses_usage');
  assert.equal(requests.length, 1);
  await idle('ses_usage');
  assert.equal(requests.length, 2);
  assert.equal(sent(calls[2]).usage_lines, undefined);
  assert.equal(context.synthetics.length, 1);
});

// A declared client that cannot read must not cost the session the trigger it has today: the bridge keys the context
// sample to the usage read coming back with nothing, not to the client's absence, because hook-stop.mjs returns when it
// has neither. Driven through the idle call and the real Stop hook: a case at the reader passes while that suppression
// stays green, since the reader itself is right either way.
test('a declared client whose read fails still sends the context sample, and the real reminder fires on it', { skip: WITHOUT_POSIX }, async () => {
  const directory = guardedCheckout('failed-read-stop');
  writeFileSync(path.join(directory, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff: { maxTokens: 10000 } } }));
  const reply = { type: 'assistant', id: 'msg_a', finish: 'stop', tokens: { input: 9000, cache: { read: 1000, write: 0 } } };
  const context = fakeContext({ sessions: { ses_failed: { location: { directory } } }, messages: { ses_failed: [reply] } });
  const requests = [];
  const client = { message: { list(page) { requests.push(page); throw new Error('private-error'); } } };
  const scripts = path.join(PLUGIN, 'scripts');
  const spawn = fakeSpawn((child, call) => {
    hookCall(path.join(scripts, 'hook-stop.mjs'), { input: call.stdin, cwd: call.options.cwd, env: call.options.env })
      .then((result) => answers(child, result));
  });
  const { calls, idle } = await stopBridge('failed-read', { context, client, spawn, scripts, env: HOOK_ENV });
  await idle('ses_failed');
  // One read: the first call's context comes from that read's own first page, never a second request.
  assert.deepEqual(requests, [{ sessionID: 'ses_failed', limit: 100, order: 'asc' }], 'the client was declared and asked, so only the sample`s own suppression can decide this case');
  assert.equal(sent(calls[0]).usage_lines, undefined, 'a read that answered nothing supplies no lines');
  assert.deepEqual(sent(calls[0]).context_sample, { tokens: 10000, boundary: null, model: null }, 'the sample survives the failed read, with no first');
  assert.match(context.synthetics[0]?.text ?? '', /session-handoff/u, 'and session.handoff.maxTokens fires on it');
  assert.doesNotMatch(JSON.stringify(sent(calls[0])), /private-error/u, 'the read`s own error reaches no payload');
});

// The cost fallback, end to end through the real Stop hook with no token ceiling: a whole read that fails after its
// first page still prices the session, from that read's own first page, and from the first an earlier whole read gave.
// A first page with an errored reply or no call gives none, and then nothing fires. No idle reads twice.
// Each case has its own session, so its own session-length marker in the shared state folder.
async function costFallback(name, pages, messages) {
  const session = `ses_${name.replace(/\W/gu, '')}`;
  const directory = guardedCheckout(name);
  writeFileSync(path.join(directory, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff: { maxTokens: 0 } } }));
  const context = fakeContext({ sessions: { [session]: { location: { directory } } }, messages: { [session]: messages } });
  const requests = [];
  const client = { message: { list(page) { requests.push(page); return pages(page, requests.length); } } };
  const spawn = realStop(path.join(PLUGIN, 'scripts'));
  const { calls, idle } = await stopBridge(name, { context, client, spawn, scripts: path.join(PLUGIN, 'scripts'), env: HOOK_ENV });
  return { calls, idle: () => idle(session), requests, context, session };
}
const costReply = (id, input) => ({ type: 'assistant', id, finish: 'stop', model: { providerID: 'local', id: 'probe' },
  tokens: { input, cache: { read: 0, write: 0 } } });
const brokenAfterFirst = (data) => (page) => {
  if (page.cursor) throw new Error('second page lost');
  return { data, cursor: { next: 'next' } };
};

test('with maxTokens 0 and the history read failing, the cost trigger fires from a first-page read', { skip: WITHOUT_POSIX }, async () => {
  const { calls, idle, requests, context, session } = await costFallback('cost-first-page',
    brokenAfterFirst([serviceReply('msg_a', 40000), serviceReply('msg_b', 100000)]), [costReply('msg_z', 200000)]);
  await idle();
  assert.deepEqual(requests, [{ sessionID: session, limit: 100, order: 'asc' }, { sessionID: session, limit: 100, cursor: 'next' }],
    'one read: its first page, then the page that fails, and no second read');
  assert.equal(sent(calls[0]).usage_lines, undefined);
  assert.deepEqual(sent(calls[0]).context_sample, { tokens: 200000, boundary: null, model: 'local/probe', first: 40000 });
  assert.match(context.synthetics[0]?.text ?? '', /each call costs 2\.4 times .* pays back/u, 'W 40,000 and C 200,000 with the default B');
  assert.doesNotMatch(context.synthetics[0].text, /tokens of context/u, 'no ceiling');
  // The idle the send-back caused measures nothing; the next settled one fails its read again and uses the first this
  // process learned.
  await idle();
  await idle();
  assert.equal(requests.length, 4, 'two reads of two pages each');
  assert.equal(sent(calls.at(-1)).context_sample.first, 40000);
});

test('with maxTokens 0, a failed read after a whole one fires from the first that read saved', { skip: WITHOUT_POSIX }, async () => {
  const messages = [costReply('msg_a', 40000)];
  let broken = false;
  const { calls, idle, requests, context, session } = await costFallback('cost-saved-first', () => {
    if (broken) throw new Error('service gone');
    return { data: [serviceReply('msg_a', 40000)], cursor: { next: null } };
  }, messages);
  await idle();
  assert.ok(sent(calls[0]).usage_lines, 'a whole read');
  assert.equal(JSON.parse(readFileSync(stopMarkerPath(session, { env: HOOK_ENV }), 'utf8')).first, 40000, 'which saves the first');
  assert.deepEqual(context.synthetics, []);
  messages.push(costReply('msg_z', 200000));
  broken = true;
  await idle();
  assert.equal(requests.length, 2, 'one read an idle');
  assert.deepEqual(sent(calls[1]).context_sample, { tokens: 200000, boundary: null, model: 'local/probe', first: 40000 });
  assert.match(context.synthetics[0]?.text ?? '', /each call costs 2\.4 times/u);
});

test('with maxTokens 0, a first page holding an errored reply, no call, or no cursor gives no first, and nothing fires', { skip: WITHOUT_POSIX }, async () => {
  const errored = { id: 'msg_err', type: 'assistant', finish: 'error', time: { created: 0 } };
  const pages = { 'errored reply': [serviceReply('msg_a', 40000), errored], 'no call': [{ id: 'msg_u', type: 'user', time: { created: 0 } }] };
  // A first page whose rows pass but which names no cursor is refused there, so its call is neither published nor cached.
  const noCursor = () => ({ data: [serviceReply('msg_a', 40000)], cursor: {} });
  const cases = [...Object.entries(pages).map(([name, data]) => [name, brokenAfterFirst(data), name === 'errored reply' ? 1 : 2]), ['no cursor', noCursor, 1]];
  for (const [name, answer, asked] of cases) {
    const { calls, idle, requests, context } = await costFallback(`cost-none-${name.replace(/\W/gu, '-')}`, answer, [costReply('msg_z', 200000)]);
    await idle();
    assert.equal(requests.length, asked, `${name}: the read stops at a refused row or the missing cursor, else at the lost page, and is not repeated`);
    assert.deepEqual(sent(calls[0]).context_sample, { tokens: 200000, boundary: null, model: 'local/probe' }, `${name}: no first`);
    assert.deepEqual(context.synthetics, [], `${name}: only maxTokens applies, and it is off`);
  }
});

// The figure each settled idle records for the cockpit (hook-stop.mjs recordShown), through the idle call and the real
// Stop hook: the cost its decision priced, from the whole read and from the sample, and none where nothing is priceable.
const shownOf = (session) => JSON.parse(readFileSync(shownPath(session, { env: HOOK_ENV }), 'utf8'));

test('a settled idle records the figure its decision priced, from the whole read and from the sample', { skip: WITHOUT_POSIX }, async () => {
  const whole = await costFallback('shown-whole', () => ({ data: [serviceReply('msg_a', 40000), serviceReply('msg_b', 200000)], cursor: { next: null } }),
    [costReply('msg_b', 200000)]);
  await whole.idle();
  assert.ok(sent(whole.calls[0]).usage_lines, 'a whole read');
  assert.match(whole.context.synthetics[0]?.text ?? '', /each call costs 2\.4 times/u, 'which fires');
  const cost = handoffCost({ calls: 2, first: 40000, last: 200000, model: 'local/probe', oneHourCache: false });
  const shown = shownOf(whole.session);
  assert.deepEqual([shown.ratio, shown.breakEven, shown.level, shown.context, shown.ceiling], [cost.ratio, cost.breakEven, 'reminded', 200000, null]);
  assert.ok(Date.parse(shown.at) <= Date.now());
  assert.deepEqual(shown.resume, { tokens: 44000, source: 'default', samples: 0 }, 'the B it priced with');
  assert.deepEqual(JSON.parse(readFileSync(stopMarkerPath(whole.session, { env: HOOK_ENV }), 'utf8')),
    { lastRatio: cost.ratio, tokens: 0, compactions: 0, first: 40000 }, 'the marker holds the decision`s keys alone');
  const sample = await costFallback('shown-sample', brokenAfterFirst([serviceReply('msg_a', 40000), serviceReply('msg_b', 100000)]), [costReply('msg_z', 200000)]);
  await sample.idle();
  assert.equal(sent(sample.calls[0]).context_sample.first, 40000, 'the sample path');
  assert.match(sample.context.synthetics[0]?.text ?? '', /each call costs 2\.4 times/u);
  const one = handoffCost({ calls: 1, first: 40000, last: 200000, model: 'local/probe', oneHourCache: false });
  assert.deepEqual([shownOf(sample.session).ratio, shownOf(sample.session).breakEven], [one.ratio, one.breakEven]);
  // A quiet idle records too, so the figure follows each idle and not only a firing.
  const quiet = await costFallback('shown-quiet', () => ({ data: [serviceReply('msg_a', 40000)], cursor: { next: null } }), [costReply('msg_a', 40000)]);
  await quiet.idle();
  assert.deepEqual(quiet.context.synthetics, []);
  assert.equal(shownOf(quiet.session).level, 'quiet');
});

test('a sample with no known first records no figure and removes an earlier one, leaving the marker as it was', { skip: WITHOUT_POSIX }, async () => {
  const errored = { id: 'msg_err', type: 'assistant', finish: 'error', time: { created: 0 } };
  const stale = { ratio: 2.4, breakEven: 30, level: 'due', nextRatio: 2, context: 200000, ceiling: null,
    resume: { tokens: 44000, source: 'default', samples: 0 }, at: '2026-12-31T10:00:00.000Z' };
  const run = await costFallback('shown-gone', brokenAfterFirst([serviceReply('msg_a', 40000), errored]), [costReply('msg_z', 200000)]);
  const marker = stopMarkerPath(run.session, { env: HOOK_ENV });
  const file = shownPath(run.session, { env: HOOK_ENV });
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const keys = `${JSON.stringify({ lastRatio: 0, tokens: 0, compactions: 0 })}\n`;
  writeFileSync(marker, keys, { mode: 0o600 });
  writeFileSync(file, `${JSON.stringify(stale)}\n`, { mode: 0o600 });
  await run.idle();
  assert.deepEqual(sent(run.calls[0]).context_sample, { tokens: 200000, boundary: null, model: 'local/probe' }, 'no first');
  assert.deepEqual(run.context.synthetics, [], 'nothing fires');
  assert.equal(existsSync(file), false, 'the earlier figure is gone');
  assert.equal(readFileSync(marker, 'utf8'), keys, 'and the marker is the same bytes');
});

test('a first page the read then refuses for its deadline or a missing cursor publishes nothing, and a rejecting listener breaks nothing', async (t) => {
  const reply = { id: 'msg_a', type: 'assistant', finish: 'stop', model: { providerID: 'local', id: 'probe' }, tokens: { input: 40000, output: 1, cache: { read: 0, write: 0 } } };
  // A controlled clock (docs/test-processes.md, Load-independent deadlines): the reader's deadline is read from
  // performance.now, which stands still unless a case advances it, and its race timer is a minute away, so only the
  // expired-page case meets the deadline, however loaded the machine is.
  let clock = 0;
  t.mock.method(performance, 'now', () => clock);
  const MS = 60_000;
  const read = (readPage, extra = {}) => {
    const heard = [];
    const reasons = [];
    const result = readTranscript({ sessionID: 'ses_first', ms: MS, readPage, onStop: (reason) => reasons.push(reason), onFirst: (first) => heard.push(first), ...extra });
    return result.then((lines) => ({ lines, heard, reasons }));
  };
  // A page that answers in time for the race but past the deadline, measured after its rows.
  const late = await read(() => { clock += MS; return { data: [reply], cursor: { next: 'more' } }; });
  assert.deepEqual([late.lines, late.heard, late.reasons], [null, [], ['deadline']], 'expired deadline on the first page');
  const missing = await read(() => ({ data: [reply], cursor: {} }));
  assert.deepEqual([missing.lines, missing.heard, missing.reasons], [null, [], ['cursor-missing']], 'missing cursor field on the first page');
  const lost = await read(({ cursor }) => { if (cursor) throw new Error('lost'); return { data: [reply], cursor: { next: 'more' } }; });
  assert.deepEqual([lost.lines, lost.heard, lost.reasons], [null, [40000], ['request-failed']], 'a later page failing still publishes the first');
  const whole = await read(() => ({ data: [reply], cursor: { next: null } }));
  assert.deepEqual(whole.heard, [40000], 'a complete one-page read publishes its first page too, once');
  const unhandled = [];
  const note = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', note);
  try {
    const rejecting = await read(() => ({ data: [reply], cursor: { next: null } }), { onFirst: () => Promise.reject(new Error('listener')) });
    assert.match(rejecting.lines, /"msg_a"/u, 'the read completes as without the listener');
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off('unhandledRejection', note);
  }
  assert.deepEqual(unhandled, [], 'the rejection is handled, never left unhandled');
});

// The running service, as the bridge reads it with no client of its own: a record in a state folder of the case's own,
// and a loopback route behind the header the record's password makes. `answer(sessionID, url)` gives a page, a status
// number, `{ page, delay }`, `{ hold: true }`, which answers nothing until the case ends, or `{ destroy: true }`, which
// closes the connection before any answer, as a service that stopped mid-request does. `received(n)` resolves once
// `n` requests have reached the handler, and `holding()` says how many it holds unanswered. `record: false` writes no
// record, so the state folder names no service at all.
const SERVICE_PASSWORD = 'fixture-service-password';
async function fixtureService(t, answer, { record = true } = {}) {
  const asked = [];
  const header = `Basic ${Buffer.from(`opencode:${SERVICE_PASSWORD}`).toString('base64')}`;
  const timers = new Set();
  const held = new Set();
  const waiters = [];
  const service = createServer((request, response) => {
    const url = new URL(request.url, 'http://fixture');
    asked.push(`${url.pathname}${url.search}`);
    for (const waiter of waiters.filter((one) => asked.length >= one.n)) {
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
    if (request.headers.authorization !== header) return response.writeHead(401).end('{}');
    const reply = answer(url.pathname.split('/')[3], url);
    if (typeof reply === 'number') return response.writeHead(reply).end('{}');
    if (reply.destroy) return request.socket.destroy();
    if (reply.hold) return held.add(response);
    const send = () => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply.page ?? reply));
    if (!reply.delay) return send();
    const timer = setTimeout(() => { timers.delete(timer); send(); }, reply.delay);
    timers.add(timer);
  });
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  // Ends the service once, whoever asks first: a case that fails mid-read, or the test's own end.
  let closed;
  const close = () => {
    closed ??= new Promise((resolve) => {
      for (const timer of timers) clearTimeout(timer);
      for (const response of held) response.destroy();
      service.close(() => resolve());
      service.closeAllConnections();
    });
    return closed;
  };
  t.after(close);
  const received = (n) => (asked.length >= n ? Promise.resolve() : new Promise((resolve) => waiters.push({ n, resolve })));
  const state = mkdtempSync(path.join(ROOT, 'bridge-service-'));
  mkdirSync(path.join(state, 'opencode'));
  const file = path.join(state, 'opencode', 'service.json');
  if (record) writeFileSync(file, JSON.stringify({ id: 'svc', version: '2.7.0', url: `http://127.0.0.1:${service.address().port}`, pid: 1, password: SERVICE_PASSWORD }));
  return { asked, received, holding: () => held.size, close, state, file, env: { ...HOOK_ENV, XDG_STATE_HOME: state } };
}

// The service read's own deadline on demand: the reader's one timer of READ_MS is kept as it is set, and `fire()` runs
// the newest one now, as if its ten seconds had passed, so a case reaches the deadline only after the service holds its
// request. Every other timer is untouched, the request's own bound included. `restore()` puts setTimeout back.
function readDeadline() {
  const original = globalThis.setTimeout;
  const pending = [];
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const handle = original(fn, ms, ...rest);
    if (ms === SERVICE_READ_MS) pending.push({ handle, fire: () => fn(...rest) });
    return handle;
  };
  return {
    fire() {
      const timer = pending.pop();
      assert.ok(timer, 'the reader set its deadline');
      clearTimeout(timer.handle);
      timer.fire();
    },
    restore() { globalThis.setTimeout = original; },
  };
}

// A finished reply as the service's message route lists it, with its usage and a body the projection must drop.
const serviceReply = (id, input) => ({ id, type: 'assistant', finish: 'stop', time: { created: 1 },
  model: { providerID: 'local', id: 'probe' }, content: [{ type: 'text', text: 'private-body' }],
  tokens: { input, output: 4, cache: { read: 0, write: 0 } } });
// The same reply as the idle's own context lists it, the shape contextSample measures.
const completedReply = (id, input) => ({ type: 'assistant', id, finish: 'stop', tokens: { input, cache: { read: 0, write: 0 } } });
const realStop = (scripts) => fakeSpawn((child, call) => {
  hookCall(path.join(scripts, 'hook-stop.mjs'), { input: call.stdin, cwd: call.options.cwd, env: call.options.env })
    .then((result) => answers(child, result));
});

// The whole engine on this host: with no client handed to it, the bridge reads the running service through the real
// reader, pages it as the reader asks, and the real Stop hook takes the history path, so the cost ratio reaches the
// model. maxTokens is off, so only the cost trigger can be what fired.
test('a root idle with no client reads its usage from the running service, and the cost ratio reaches the model', { skip: WITHOUT_POSIX }, async (t) => {
  const directory = guardedCheckout('service-usage-stop');
  writeFileSync(path.join(directory, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff: { mode: 'ask' } } }));
  const { asked, env } = await fixtureService(t, (sessionID, url) => (url.searchParams.get('cursor') === 'cur_2'
    ? { data: [serviceReply('msg_last', 200000)], cursor: { next: null } }
    : { data: [{ id: 'msg_user', type: 'user', text: 'private-prompt', time: { created: 0 } }, serviceReply('msg_first', 1000)], cursor: { next: 'cur_2' } }));
  const last = { type: 'assistant', id: 'msg_last', finish: 'stop', tokens: { input: 200000, cache: { read: 0, write: 0 } } };
  const context = fakeContext({ sessions: { ses_service: { location: { directory } } }, messages: { ses_service: [last] } });
  const scripts = path.join(PLUGIN, 'scripts');
  const { calls, idle } = await stopBridge('service-usage', { context, spawn: realStop(scripts), scripts, env });
  await idle('ses_service');
  assert.deepEqual(asked, ['/api/session/ses_service/message?limit=100&order=asc', '/api/session/ses_service/message?limit=100&cursor=cur_2'],
    'the reader`s own pages, ascending and then a bare cursor');
  const lines = sent(calls[0]).usage_lines.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((line) => [line.message.id, line.message.usage.input_tokens]), [['msg_first', 1000], ['msg_last', 200000]]);
  assert.equal(sent(calls[0]).context_sample, undefined, 'the lines, not the sample, reach the hook');
  assert.doesNotMatch(JSON.stringify(sent(calls[0])), /private-body|private-prompt|fixture-service-password|transcript_path/u);
  assert.match(context.synthetics[0]?.text ?? '', /each call costs 4\.4 times what it would in a fresh session/u,
    'C = 200,000 over W + B = 1,000 + 44,000: the cost ratio, which the sample alone never carries');
});

// The service route's deadline, not the in-process one: a page the service takes 1.5 s to send is still read.
test('the service read keeps the route`s ten-second deadline, not the in-process one second', { skip: WITHOUT_POSIX }, async (t) => {
  const { asked, env } = await fixtureService(t, () => ({ page: { data: [serviceReply('msg_slow', 12000)], cursor: { next: null } }, delay: 1500 }));
  const context = fakeContext({ sessions: { ses_slow: { location: { directory: OWN_DIR } } }, messages: { ses_slow: [completedReply('msg_slow', 12000)] } });
  const { calls, idle } = await stopBridge('service-slow', { context, env });
  await idle('ses_slow');
  assert.equal(asked.length, 1);
  assert.equal(JSON.parse(sent(calls[0]).usage_lines).message.usage.input_tokens, 12000, 'a read past one second still answered');
});

// The trigger that works today survives every way the service read answers nothing. Driven through the idle call and
// the real Stop hook, for the reason the declared-client case above gives. The errored, tokenless reply is the accepted
// residual of docs/providers/opencode.md: the reader refuses it, so the read answers nothing and only the ceiling fires.
// The stopped service takes the idle's request and closes its connection before any answer. The deadline case holds
// its request unanswered and, once the service has it, fires the reader's own ten-second timer, so it runs in
// milliseconds; the byte budget is a page exactly one byte past MAX_BYTES. Each `reason` is checked at the reader itself
// after the idle, so the case fails if its fixture stopped producing the failure it names.
test('a service read hears the first call`s context of its first page, also when a later page fails, and none for a refused row or no call', { skip: WITHOUT_POSIX }, async (t) => {
  const pages = {
    first: [{ data: [{ id: 'msg_u', type: 'user', time: { created: 0 } }, serviceReply('msg_a', 40000), serviceReply('msg_b', 90000)], cursor: { next: 'more' } }, 500],
    zero: [{ data: [serviceReply('msg_a', 0)], cursor: { next: 'more' } }, 500],
    errored: [{ data: [serviceReply('msg_a', 40000), { id: 'msg_err', type: 'assistant', finish: 'error', time: { created: 0 } }], cursor: { next: 'more' } }, 500],
    none: [{ data: [{ id: 'msg_u', type: 'user', time: { created: 0 } }], cursor: { next: 'more' } }, 500],
  };
  let answers;
  const service = await fixtureService(t, (_, url) => answers[url.searchParams.has('cursor') ? 1 : 0]);
  for (const [name, expected] of [['first', [40000]], ['zero', [0]], ['errored', []], ['none', [null]]]) {
    answers = pages[name];
    const heard = [];
    const read = await readServiceUsage('ses_first', { env: service.env, onFirst: (first) => heard.push(first) });
    assert.equal(read.status, 'failed', `${name}: the read itself fails`);
    assert.deepEqual(heard, expected, `${name}: what its first page gave, once`);
  }
});

test('a service read that answers nothing still sends the context sample, and the real ceiling fires on it', { skip: WITHOUT_POSIX }, async (t) => {
  const page = { data: [serviceReply('msg_a', 10000)], cursor: { next: null }, pad: '' };
  const tooLarge = { ...page, pad: 'x'.repeat(SERVICE_MAX_BYTES + 1 - Buffer.byteLength(JSON.stringify(page))) };
  assert.equal(Buffer.byteLength(JSON.stringify(tooLarge)), SERVICE_MAX_BYTES + 1, 'the page is one byte past the budget');
  const failures = {
    unauthorized: { record: { password: 'not-the-service-password' } },
    'not-found': { answer: () => 404 },
    refused: { answer: () => 500 },
    'errored reply': { answer: () => ({ data: [{ id: 'msg_err', type: 'assistant', finish: 'error', time: { created: 0 } }, serviceReply('msg_a', 10000)], cursor: { next: null } }) },
    'no record': { record: false },
    stopped: { answer: () => ({ destroy: true }), reason: 'unreachable' },
    'past the deadline': { answer: () => ({ hold: true }), deadline: true, reason: 'deadline' },
    'past the byte budget': { answer: () => tooLarge, reason: 'too-large' },
  };
  const scripts = path.join(PLUGIN, 'scripts');
  for (const [name, { answer = () => assert.fail('no request'), record = true, deadline = false, reason }] of Object.entries(failures)) {
    const directory = guardedCheckout(`service-failed-${name.replace(/\W/gu, '-')}`);
    writeFileSync(path.join(directory, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff: { maxTokens: 10000 } } }));
    const service = await fixtureService(t, answer, { record: record !== false });
    if (typeof record === 'object') {
      const written = JSON.parse(readFileSync(service.file, 'utf8'));
      writeFileSync(service.file, JSON.stringify({ ...written, ...record.password && { password: record.password } }));
    }
    const reply = { type: 'assistant', id: 'msg_a', finish: 'stop', tokens: { input: 9000, cache: { read: 1000, write: 0 } } };
    const context = fakeContext({ sessions: { ses_failed: { location: { directory } } }, messages: { ses_failed: [reply] } });
    const { calls, idle } = await stopBridge(`service-failed-${name.replace(/\W/gu, '-')}`, { context, spawn: realStop(scripts), scripts, env: service.env });
    const timer = deadline ? readDeadline() : null;
    // A read whose deadline the case fires only once the service holds its `n`th request. A read that ends first, one
    // that never asked the service or whose request never reached it, fails the case there, so it never waits on a
    // receipt that cannot come.
    // The idle makes one read, so a stalled service holds it for one deadline alone: the first call's context comes
    // from that read's own first page, never from a second read with a fresh deadline of its own.
    const settled = async (receipts, read) => {
      const reading = read();
      for (const n of timer ? receipts : []) {
        const first = await Promise.race([service.received(n).then(() => 'received'), reading.then(() => 'ended', () => 'ended')]);
        assert.equal(first, 'received', `${name}: the read reached the service before it ended`);
        assert.equal(service.holding(), n, `${name}: the service holds the request unanswered when the deadline fires`);
        timer.fire();
      }
      return reading;
    };
    let askedAtIdle;
    try {
      await settled([1], () => idle('ses_failed'));
      askedAtIdle = service.asked.length;
      if (reason) {
        const read = await settled([2], () => readServiceUsage('ses_failed', { env: service.env }));
        assert.equal(read.reason, reason, `${name}: the fixture fails the read as ${reason}`);
        // The budget's page is refused unread at the client, not decoded and then refused by the reader's own count.
        if (reason === 'too-large') assert.deepEqual([read.pages, read.bytes], [0, 0], `${name}: the page past the budget was never read`);
      }
    } finally {
      timer?.restore();
      await service.close();
    }
    assert.equal(askedAtIdle, record === false ? 0 : 1, `${name}: the service was asked once, unless there is none`);
    assert.equal(sent(calls[0]).usage_lines, undefined, `${name}: a read that answered nothing supplies no lines`);
    assert.deepEqual(sent(calls[0]).context_sample, { tokens: 10000, boundary: null, model: null }, `${name}: the sample survives the failed read, with no first`);
    assert.match(context.synthetics[0]?.text ?? '', /session-handoff/u, `${name}: and session.handoff.maxTokens fires on it`);
    assert.doesNotMatch(JSON.stringify(sent(calls[0])), /fixture-service-password|not-the-service-password/u, `${name}: no credential in the payload`);
  }
});

// The accepted residual's second half, held so the provider document's claim stays true: when the latest reply itself
// errored, the usage read answers nothing and the bridge's gate needs a last reply finished with `stop` or `length`, so the session
// gets no session-length reminder until a later reply finishes.
test('a session whose latest reply errored gets neither usage nor a sample, as the provider document states', { skip: WITHOUT_POSIX }, async (t) => {
  const errored = { id: 'msg_err', type: 'assistant', finish: 'error', time: { created: 2 } };
  const { asked, env } = await fixtureService(t, () => ({ data: [serviceReply('msg_a', 10000), errored], cursor: { next: null } }));
  const context = fakeContext({ sessions: { ses_errored: { location: { directory: OWN_DIR } } },
    messages: { ses_errored: [{ type: 'assistant', id: 'msg_a', finish: 'stop', tokens: { input: 10000, cache: { read: 0, write: 0 } } }, errored] } });
  const { calls, idle } = await stopBridge('service-errored', { context, env });
  await idle('ses_errored');
  assert.deepEqual(asked, [], 'an idle that ends on no completed reply reads no history');
  assert.equal(sent(calls[0]).usage_lines, undefined);
  assert.equal(sent(calls[0]).context_sample, undefined);
});

// The history's usage belongs to the idle only when that idle ends on its own terminal reply, finished with `stop` or
// at its output limit with its tokens, and the history's final projected row (the reader omits user messages and
// pending replies) is that reply: otherwise that row is an earlier idle's call, a newer one's, a compaction boundary
// after it, or a call the provider document's table sends nothing for, and the real Stop hook would measure it. Each
// such idle below has a call past the ceiling in its history, and nothing may fire on it; the output-limited idles
// fire on their own call. `source` reads that history from the running service, as every entry but the embedded one
// does, or from a supplied client, as the embedded entry does.
async function staleIdles(t, source) {
  const scripts = path.join(PLUGIN, 'scripts');
  const over = serviceReply('msg_a', 20000);
  const cases = {
    // A completed compaction after a reply that already fired: Stop resets the threshold at the new boundary, and the
    // earlier call would spend that boundary's one firing before the next reply.
    'compaction only': { primed: true, history: [over, { id: 'msg_compact', type: 'compaction', status: 'completed', time: { created: 2 } }] },
    // A reply stopped before it reported usage: the reader omits it, so the history's final projected row is the
    // earlier call.
    'interrupted reply without usage': { history: [over, { id: 'msg_cut', type: 'assistant', time: { created: 2 } }] },
    // An errored reply that still reports usage: the reader keeps it, and the provider document's table sends nothing.
    'errored reply with usage': { history: [{ ...over, finish: 'error' }] },
    // The idle's own reply is not the history's final projected row, so the history is not this idle's: Stop gets the
    // idle's sample, below the ceiling, as a failed read gives it, and never the earlier or newer call past it.
    'history ends on an earlier reply': { history: [over], idle: [completedReply('msg_new', 1000)], sample: 1000 },
    'history ends on a newer reply': { history: [serviceReply('msg_small', 1000), serviceReply('msg_newer', 20000)],
      idle: [completedReply('msg_small', 1000)], sample: 1000 },
    // A compaction that completed after the idle, while the pages were read: the history's last row is that boundary,
    // not the idle's reply, so Stop gets the idle's own sample at the old boundary, and the reply that already fired
    // never spends the new boundary's one firing.
    'history ends on a compaction after the reply': { primed: true,
      history: [over, { id: 'msg_compact', type: 'compaction', status: 'completed', time: { created: 2 } }],
      idle: [completedReply('msg_a', 20000)], sample: 20000 },
    // A reply that reached its output limit is terminal and reports its usage, so its history is this idle's own.
    'output-limited reply': { history: [{ ...over, finish: 'length' }], lines: true, fires: 1 },
    // And when its history is not, its own sample reaches the ceiling.
    'output-limited reply, history ends elsewhere': { history: [serviceReply('msg_old', 1000)],
      idle: [{ ...completedReply('msg_a', 20000), finish: 'length' }], sample: 20000, fires: 1 },
  };
  // A subtest per case, so each one passes or fails on its own. `idle` is the idle's own context when it differs from
  // the history; `lines`, `sample` and `fires` say what a case whose idle ends on its own reply gets.
  for (const [index, [name, { primed = false, history, idle: own, lines = false, sample, fires = 0 }]] of Object.entries(cases).entries()) await t.test(name, async (t) => {
    // A session of its own, since the client cases share one Stop state folder and its reminder state per session.
    const session = `ses_stale${index}`;
    const read = lines || sample !== undefined;
    const slug = name.replace(/\W/gu, '-');
    const directory = guardedCheckout(`${source}-stale-${slug}`);
    writeFileSync(path.join(directory, '.aidrian/config.json'), JSON.stringify({ version: 1, session: { handoff: { maxTokens: 10000 } } }));
    const page = { data: [over], cursor: { next: null } };
    const { asked, env, client } = source === 'client'
      ? (() => { const asked = []; return { asked, env: HOOK_ENV, client: { message: { list(query) { asked.push(query); return page; } } } }; })()
      : await fixtureService(t, () => page);
    const messages = [];
    const context = fakeContext({ sessions: { [session]: { location: { directory } } }, messages: { [session]: messages } });
    const { calls, idle } = await stopBridge(`${source}-stale-${slug}`, { context, client, spawn: realStop(scripts), scripts, env });
    if (primed) {
      messages.push(completedReply('msg_a', 20000));
      await idle(session);
      assert.equal(context.synthetics.length, 1, `${name}: the completed reply past the ceiling fires once`);
      // The idle after the send-back is the send-back's own, which measures nothing.
      await idle(session);
    }
    const before = { asked: asked.length, fired: context.synthetics.length };
    page.data = history;
    messages.splice(0, messages.length, ...(own ?? history.map(({ id, type, finish, status, tokens }) => ({ id, type, finish, status, tokens }))));
    await idle(session);
    assert.equal(asked.length, before.asked + (read ? 1 : 0), `${name}: only an idle that ends on its own reply reads the history`);
    assert.equal(Boolean(sent(calls.at(-1)).usage_lines), lines, `${name}: lines only when the history ends on that reply`);
    assert.equal(sent(calls.at(-1)).context_sample?.tokens, lines ? undefined : sample, `${name}: else the idle's own sample, if it has one`);
    assert.equal(context.synthetics.length, before.fired + fires, `${name}: so only this idle's own call can fire`);
    if (!primed) return;
    // The boundary's firing is still there for the first reply after it.
    page.data = [...history, serviceReply('msg_b', 20000)];
    messages.push(completedReply('msg_b', 20000));
    await idle(session);
    assert.ok(sent(calls.at(-1)).usage_lines, `${name}: the next completed reply reads the history`);
    assert.equal(context.synthetics.length, 2, `${name}: and the new boundary's reminder fires on it`);
  });
}
test('an idle takes usage from the service history only for its own terminal reply', { skip: WITHOUT_POSIX }, (t) => staleIdles(t, 'service'));
test('an embedded idle takes usage from the supplied client only for its own terminal reply', { skip: WITHOUT_POSIX }, (t) => staleIdles(t, 'client'));

// An environment that names neither a state folder nor a home names no service record, so the bridge reads none
// rather than the account's: os.homedir() would otherwise find this process's own home.
test('a bridge environment with no state folder and no home reads no service record', { skip: WITHOUT_POSIX }, async (t) => {
  const { asked, state } = await fixtureService(t, () => ({ data: [serviceReply('msg_a', 12000)], cursor: { next: null } }));
  const home = mkdtempSync(path.join(ROOT, 'bridge-home-'));
  mkdirSync(path.join(home, '.local'), { recursive: true });
  symlinkSync(state, path.join(home, '.local', 'state'));
  const original = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { process.env.HOME = original; });
  // A completed reply, so the idle is one the service would be read for.
  const context = fakeContext({ sessions: { ses_bare: { location: { directory: OWN_DIR } } }, messages: { ses_bare: [completedReply('msg_a', 12000)] } });
  const { calls, idle } = await stopBridge('service-bare', { context, env: { PATH: '/usr/bin:/bin' } });
  await idle('ses_bare');
  assert.equal(calls.length, 1);
  assert.deepEqual(asked, [], 'the account`s own record was never read');
  assert.equal(sent(calls[0]).usage_lines, undefined);
});

// The session start and the plugin's text: the bridge set up with the start routes of the generated list, on a fake
// spawn whose root start prints ROOT_LINES and whose `--subagent` start prints CHILD_LINES as SubagentStart JSON.
const CHILD_DIR = path.join(ROOT, 'child-folder');
mkdirSync(CHILD_DIR, { recursive: true });
const ROOT_LINES = 'Project knowledge: read docs/working-agreement.md now.';
const CHILD_LINES = 'Names: call the human "Adrian".';
const START_ROUTES = Object.freeze(GENERATED.filter((route) => route.event === 'SessionStart' || route.event === 'SubagentStart'));
const PROMPT_ROUTE = Object.freeze({ event: 'UserPromptSubmit', matcher: null, script: 'hook-prompt.mjs', args: [], timeoutMs: 5000 });
const COMPACT_ROUTE = Object.freeze({ event: 'PreCompact', matcher: null, script: 'hook-compact.mjs', args: [], timeoutMs: 5000 });
const startAnswer = (call) => (call.args.includes('--subagent')
  ? { status: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: CHILD_LINES } }) }
  : { status: 0, stdout: `${ROOT_LINES}\n` });
const startSpawn = (other = () => ({ status: 0 })) => fakeSpawn((child, call) => answers(child, path.basename(call.args[0]) === 'hook-session-start.mjs' ? startAnswer(call) : other(call)));
const startPart = (text, kind = 'start') => ({ type: 'text', text, metadata: { aidrian: kind } });
const request = (sessionID) => ({ sessionID, system: [{ type: 'text', text: 'OpenCode' }], messages: [] });

test('attribution follows model switches and the exact message that called the shell', async () => {
  const model = { providerID: 'first', id: 'one' };
  const next = { providerID: 'second', id: 'two' };
  const context = fakeContext({ messages: { ses_main: [
    { type: 'assistant', id: 'm1', model }, { type: 'assistant', id: 'm2', model: next },
  ] } });
  const spawn = fakeSpawn((child, call) => answers(child, { status: 0,
    stdout: call.args[0].endsWith('hook-session-start.mjs') ? 'Agent-Model: CURRENT_MODEL' : '' }));
  const { calls } = await startBridge('attribution', { context, spawn, routes: [preRoute()], events: { ...EVENTS, ...BLOCKING } });
  for (const choice of [model, next]) {
    const event = { ...request('ses_main'), model: choice };
    await context.hooks.context(event);
    assert.ok(event.system.at(-1).text.includes(`CURRENT_MODEL with ${choice.id}`));
  }
  const missing = request('ses_main');
  await context.hooks.context(missing);
  assert.match(missing.system.at(-1).text, /CURRENT_PROVIDER is unavailable; CURRENT_MODEL is unavailable/u);
  await context.hooks['execute.before'](beforeEvent({ messageID: 'm1' }));
  assert.deepEqual(sent(calls.at(-1)).opencode, { info: {}, model: 'one', provider: 'first' });
  await context.hooks['execute.before'](beforeEvent({ messageID: 'gone' }));
  assert.deepEqual(sent(calls.at(-1)).opencode, { info: {} });
});

test('the start text, the commit guard and each request judge the host version by one shared check', async () => {
  // One module owns the check: the formatter imports it and keeps no copy of its own.
  const formatter = readFileSync(path.join(PLUGIN, 'lib/attribution.mjs'), 'utf8');
  assert.ok(specifiersOf(formatter).includes('./attribution-value.mjs'));
  assert.doesNotMatch(formatter, /const SAFE\b/u);
  const FULL = ['tool', 'version', 'provider', 'model'];
  const model = { providerID: 'first', id: 'one' };
  // The start text is the real formatter's answer to the payload the bridge sent, as hook-session-start.mjs prints it.
  const attribution = async (name, app, commit) => {
    const config = { attribution: { commit, pullRequest: commit } };
    let payload = null;
    const context = fakeContext({ app, messages: { ses_main: [{ type: 'assistant', id: 'm1', model }] } });
    const spawn = fakeSpawn((child, call) => {
      const start = call.args[0].endsWith('hook-session-start.mjs') && !call.args.includes('--subagent');
      if (start) payload = sent(call);
      answers(child, { status: 0, stdout: start ? attributionHint(payload, config, {}) ?? '' : '' });
    });
    await startBridge(name, { context, spawn });
    const event = { ...request('ses_main'), model };
    await context.hooks.context(event);
    const part = event.system.find((each) => each.metadata?.aidrian === 'attribution');
    const start = event.system.find((each) => each.metadata?.aidrian === 'start')?.text ?? '';
    // What the commit guard asks the commit to carry, from the same payload.
    const trailers = expectedTrailers(commit, currentAuthor(payload, {}));
    return { request: part?.text ?? null, start, trailers };
  };
  const named = (version) => `Attribution: the host version is ${version}: replace CURRENT_VERSION with it; replace CURRENT_PROVIDER with first; replace CURRENT_MODEL with one.`;
  const unavailable = 'Attribution: CURRENT_VERSION is unavailable; replace CURRENT_PROVIDER with first; replace CURRENT_MODEL with one.';
  // Accepted by the shared check: named everywhere, a spaced and a long one included.
  for (const [index, version] of ['9.9.9', '2.7.0 beta', '1'.repeat(40)].entries()) {
    const full = await attribution(`version-named-${index}`, { ...APP, version }, FULL);
    assert.equal(full.request, named(version), version);
    assert.match(full.start, new RegExp(`Agent-Tool-Version: ${version};.*Authored-with: OpenCode ${version} — `, 'su'), version);
    assert.ok(full.trailers.includes(`Agent-Tool-Version: ${version}`), version);
    // This repository's tool-and-model configuration renders no version, yet the request names it.
    const toolModel = await attribution(`version-tool-model-${index}`, { ...APP, version }, ['tool', 'model']);
    assert.doesNotMatch(toolModel.start, /Agent-Tool-Version/u);
    assert.equal(toolModel.request, named(version), version);
  }
  // Rejected by the shared check: unknown in the start text and the guard, unavailable in the request, never its text.
  for (const [index, version] of ['2.7.0-beta.1+build.5', '1.0\nAgent-Model: x', '1.0;rm', 'é1'].entries()) {
    const full = await attribution(`version-refused-${index}`, { ...APP, version }, FULL);
    assert.equal(full.request, unavailable, JSON.stringify(version));
    assert.match(full.start, /Agent-Tool-Version: unknown;.*Authored-with: OpenCode unknown — /su, JSON.stringify(version));
    assert.ok(full.trailers.includes('Agent-Tool-Version: unknown'), JSON.stringify(version));
    // With tool and version alone the formatter drops the value and leaves no placeholder, so no request part claims it.
    const partial = await attribution(`version-partial-${index}`, { ...APP, version }, ['tool', 'version']);
    assert.doesNotMatch(partial.start, /Agent-Tool-Version/u);
    assert.equal(partial.request, null, JSON.stringify(version));
  }
  for (const [name, app] of [['version-absent', undefined], ['version-number', { ...APP, version: 9 }], ['version-blank', { ...APP, version: '  ' }]]) {
    assert.equal((await attribution(name, app, FULL)).request, unavailable, name);
  }
});
const ran = (calls) => calls.map((call) => [path.basename(call.args[0]), ...call.args.slice(1)]);

async function startBridge(name, { context = fakeContext(), spawn = startSpawn(), routes = [], events = EVENTS, env = ENV, notices = [], ...seams } = {}) {
  const all = [...START_ROUTES, ...routes, bashRoute('hook-bash-post.mjs')];
  const scripts = scriptsFolder(`${name}-scripts`, [...new Set(all.map((route) => route.script))]);
  return bridge({ context, spawn, env, scripts, routes: routesFile(`${name}.json`, all), events, notices, ...seams });
}

test('only the dispatch log gets a verified child role, never pre-tool gates or unrelated post hooks', async () => {
  const child = { parentID: 'ses_main', location: { directory: CHILD_DIR } };
  const context = fakeContext({ sessions: {
    ses_main: { agent: 'build', location: { directory: SESSION_DIR } },
    ses_ok: { ...child, agent: 'worker' },
    ses_bad: { ...child, agent: 'bad role' },
    ses_lost: { ...child, agent: 'worker', parentID: 'ses_missing' },
    ses_missing: new Error('unavailable'),
  } });
  const matcher = '^(?:Agent)$';
  const routes = [preRoute({ matcher, script: 'hook-agent-gates.mjs' }),
    bashRoute('hook-agent-post.mjs', { matcher }), bashRoute('other.mjs', { matcher })];
  const { calls } = await startBridge('dispatcher-role', { context, routes, events: { ...EVENTS, ...BLOCKING } });
  for (const sessionID of ['ses_main', 'ses_ok', 'ses_bad', 'ses_lost']) {
    const event = shellEvent({ sessionID, tool: 'subagent', agent: 'spoof', input: { agent: 'target' } });
    const start = calls.length;
    await context.hooks['execute.before'](event);
    await context.hooks['execute.after'](event);
    const tools = calls.slice(start).filter(call => sent(call).tool_name === 'subagent');
    assert.equal(tools.length, 3);
    for (const call of tools) {
      const log = path.basename(call.args[0]) === 'hook-agent-post.mjs';
      assert.equal(sent(call).agent_type, log && sessionID === 'ses_ok' ? 'worker' : undefined);
    }
  }
});

test('native names context sends only the root reply and ignores a failed helper', async () => {
  const message = { type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'I finished.' }] };
  const context = fakeContext({ messages: { ses_main: [message], ses_child: [message] },
    sessions: { ses_child: { parentID: 'ses_main', location: { directory: CHILD_DIR } } } });
  let status = 0;
  const spawn = startSpawn(() => ({ status, stdout: 'Reminder\n' }));
  const scripts = scriptsFolder('native-names', ['hook-session-start.mjs', 'names-reminder.mjs', 'hook-bash-post.mjs']);
  const { calls } = await startBridge('native-names', { context, spawn, scripts });
  const attached = { name: 'notes' };
  const submit = async sessionID => {
    const prompt = { text: 'private', files: [attached] };
    await context.hooks.prompt({ sessionID, prompt });
    assert.equal(prompt.text, 'private');
    assert.equal(prompt.files[0], attached);
    return prompt.files.length;
  };
  assert.equal(await submit('ses_main'), 2);
  assert.deepEqual(sent(calls[1]), { cwd: SESSION_DIR, session_id: 'ses_main', opencode: {}, last_assistant_message: 'I finished.' });
  assert.equal(await submit('ses_child'), 1);
  status = 2;
  assert.equal(await submit('ses_main'), 1);
  assert.equal(calls.filter(call => path.basename(call.args[0]) === 'names-reminder.mjs').length, 2);
});

// The prompt helper run for real, in this process, on what the bridge sent: the text of the part it adds to the prompt of
// `sessionID`, or null when it adds none.
async function helperPart(name, context, sessionID) {
  const real = fakeSpawn((child, call) => {
    const script = path.basename(call.args[0]);
    if (script !== 'names-reminder.mjs') return answers(child, script === 'hook-session-start.mjs' ? startAnswer(call) : { status: 0 });
    hookCall(path.join(PLUGIN, 'scripts/names-reminder.mjs'), { input: call.stdin, cwd: call.options.cwd, env: call.options.env }).then((result) => answers(child, result));
  });
  await startBridge(name, { context, spawn: real, env: HOOK_ENV, scripts: scriptsFolder(`${name}-helper`, ['hook-session-start.mjs', 'names-reminder.mjs', 'hook-bash-post.mjs']) });
  const prompt = { text: 'what next?', files: [] };
  await context.hooks.prompt({ sessionID, prompt });
  assert.equal(prompt.text, 'what next?');
  assert.ok(prompt.files.length <= 1, JSON.stringify(prompt.files));
  return prompt.files[0] ? Buffer.from(prompt.files[0].uri.split(',')[1], 'base64').toString('utf8') : null;
}

test('a root session that handed its work to a background session gets the handoff line on its next prompt, before the names reminder', { skip: WITHOUT_POSIX }, async () => {
  const project = checkout('prompt-handoff', {});
  const store = projectStore(projectAt(project), loadConfig(projectAt(project)).config, HOOK_ENV);
  const brief = path.join(project, 'briefs/2026-12-31-widget.md');
  const record = { sha256: 'a'.repeat(64), slug: 'widget', brief, chain: 1, id: 'ses_next', session: 'ses_next', name: null, cwd: project };
  assert.ok(noteStarted(store, 'ses_main', record));
  assert.ok(noteStarted(store, 'ses_child', record));
  const reply = (text) => ({ type: 'assistant', finish: 'stop', content: [{ type: 'text', text }] });
  const handed = 'Handoff: this session handed the work of the brief widget to the background session ses_next, which owns it now: `opencode --session ses_next` opens it. ' +
    'Before doing any of that work here, tell the Human, so the two sessions do not work on it at once.';
  const names = 'Names: the last reply said "I". In this reply, call the human "the Human" and yourself "OpenCode"; a word that quotes someone goes in quotes or backticks.';
  const sessions = { ses_main: { location: { directory: project } }, ses_child: { parentID: 'ses_main', location: { directory: project } } };
  const at = (messages) => fakeContext({ sessions, messages: { ses_main: messages, ses_child: messages } });
  assert.equal(await helperPart('prompt-handoff', at([reply('Handed off.')]), 'ses_main'), handed);
  assert.equal(await helperPart('prompt-handoff-names', at([reply('I handed it off.')]), 'ses_main'), `${handed}\n${names}`, 'the names reminder follows it, as it reads alone');
  // With no reply the names reminder can read, the handoff line still comes, and no names reminder with it: an
  // interrupted turn, a completed reply with no text, one over the cap, and a session with no reply at all.
  const interrupted = { type: 'assistant', finish: 'tool-calls', content: [{ type: 'text', text: 'I was cut off.' }] };
  for (const [name, messages] of [['interrupted', [interrupted]], ['empty', [reply('')]], ['over-cap', [reply(`I ${'x'.repeat(32768)}`)]], ['none', []]]) {
    assert.equal(await helperPart(`prompt-handoff-${name}`, at(messages), 'ses_main'), handed, name);
  }
  // A child session's prompt adds nothing, though the store holds a start record under its id.
  assert.equal(await helperPart('prompt-handoff-child', at([reply('Handed off.')]), 'ses_child'), null);
  // A session in a folder with no project adds nothing.
  const bare = fakeContext({ sessions: { ses_main: { location: { directory: OWN_DIR } } }, messages: { ses_main: [reply('Handed off.')] } });
  assert.equal(await helperPart('prompt-handoff-bare', bare, 'ses_main'), null);
  // A store the helper cannot read adds no line and throws nothing: the names reminder still comes, alone.
  const file = path.join(store.dir, 'started-ses_main.json');
  rmSync(file);
  mkdirSync(file);
  assert.equal(await helperPart('prompt-handoff-unread', at([reply('Handed off.')]), 'ses_main'), null);
  assert.equal(await helperPart('prompt-handoff-unread-names', at([reply('I handed it off.')]), 'ses_main'), names);
});

test('the start runs once a root session, awaited before the first callback`s routes, and its lines reach every request as a system part', async () => {
  const stream = eventStream();
  const context = fakeContext({ sessions: { ses_child: { parentID: 'ses_main', location: { directory: CHILD_DIR } } }, subscribe: () => stream.iterable });
  const { calls } = await startBridge('start-once', { context });
  assert.deepEqual(Object.keys(context.hooks), ['execute.after', 'create.before', 'context', 'prompt', 'compaction']);
  const first = request('ses_main');
  await context.hooks.context(first);
  assert.deepEqual(first.system, [{ type: 'text', text: 'OpenCode' }, startPart(ROOT_LINES)], 'after OpenCode`s own parts');
  assert.deepEqual(ran(calls), [['hook-session-start.mjs']]);
  assert.deepEqual(sent(calls[0]), { hook_event_name: 'SessionStart', opencode: {}, session_id: 'ses_main', cwd: SESSION_DIR });
  assert.equal(calls[0].options.cwd, SESSION_DIR, 'run in the root session`s own folder');
  const reads = context.reads.length;
  for (const hook of ['context', 'compaction']) {
    const again = request('ses_main');
    await context.hooks[hook](again);
    const expected = [startPart(ROOT_LINES)];
    if (hook === 'compaction') expected.push(startPart(summaryContext(), 'compaction'));
    assert.deepEqual(again.system.slice(1), expected, hook);
  }
  await context.hooks['execute.after'](shellEvent({ sessionID: 'ses_main' }));
  assert.deepEqual(ran(calls), [['hook-session-start.mjs'], ['hook-bash-post.mjs']], 'no script per request, nor per call');
  assert.equal(context.reads.length, reads + 1, 'a started session is read again only by a tool call');

  // A child's first callback runs its own --subagent start in its own folder, before the call's route, and its
  // requests carry its own lines, not the root's.
  await context.hooks['execute.after'](shellEvent({ sessionID: 'ses_child' }));
  assert.deepEqual(ran(calls).slice(2), [['hook-session-start.mjs', '--subagent'], ['hook-bash-post.mjs']]);
  assert.deepEqual(sent(calls[2]), { hook_event_name: 'SubagentStart', opencode: {}, session_id: 'ses_main', agent_id: 'ses_child', cwd: CHILD_DIR });
  assert.equal(calls[2].options.cwd, CHILD_DIR);
  const child = request('ses_child');
  await context.hooks.context(child);
  assert.deepEqual(child.system.slice(1), [startPart(CHILD_LINES)]);
  assert.equal(calls.length, 4);

  // A deleted session drops its start: a session of that id would start again.
  stream.push({ type: 'session.deleted', data: { sessionID: 'ses_main' } });
  await settle();
  await context.hooks.context(request('ses_main'));
  assert.deepEqual(ran(calls).at(-1), ['hook-session-start.mjs']);
});

test('a child`s first callback runs its root`s start, then its own --subagent start, and two callbacks at once run each once', async () => {
  const context = fakeContext({ sessions: { ses_child: { parentID: 'ses_main', location: { directory: CHILD_DIR } } } });
  const { calls } = await startBridge('start-child-first', { context });
  const requests = [request('ses_child'), request('ses_child'), request('ses_main')];
  await Promise.all(requests.map((each) => context.hooks.context(each)));
  assert.deepEqual(ran(calls), [['hook-session-start.mjs'], ['hook-session-start.mjs', '--subagent']], 'the root`s first, once each');
  assert.deepEqual(calls.map((call) => call.options.cwd), [SESSION_DIR, CHILD_DIR], 'the root`s in the root`s own folder');
  assert.deepEqual(requests.map((each) => each.system.slice(1)), [[startPart(CHILD_LINES)], [startPart(CHILD_LINES)], [startPart(ROOT_LINES)]]);
});

test('a start that fails is traced and never repeated; a read that fails runs nothing and is read again; a folder not on disk runs nothing', async () => {
  const trace = path.join(ROOT, 'trace-start-fails.jsonl');
  let readFails = true;
  const later = path.join(ROOT, 'start-later-folder');
  const sessions = {
    ses_flaky: () => (readFails ? new Error('read') : { location: { directory: SESSION_DIR } }), ses_gone: { location: { directory: later } },
    ses_kid: { parentID: 'ses_flaky', location: { directory: CHILD_DIR } },
  };
  const context = fakeContext({ sessions });
  const spawn = fakeSpawn(writes({ status: 1, stderr: 'boom' }));
  const { calls } = await startBridge('start-fails', { context, spawn, env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  for (let at = 0; at < 2; at += 1) {
    const each = request('ses_main');
    await context.hooks.context(each);
    assert.equal(each.system.length, 1, 'no lines from a failed start');
  }
  assert.equal(calls.length, 1, 'a failed start is not repeated');
  await context.hooks.context(request('ses_flaky'));
  assert.equal(calls.length, 1, 'a failed read runs nothing');
  readFails = false;
  await context.hooks.context(request('ses_flaky'));
  assert.deepEqual(calls.map((call) => sent(call).session_id), ['ses_main', 'ses_flaky'], 'and the next callback reads again');
  await context.hooks.context(request('ses_gone'));
  assert.equal(calls.length, 2, 'never in another folder');
  mkdirSync(later);
  await context.hooks.context(request('ses_gone'));
  await context.hooks.context(request('ses_gone'));
  assert.deepEqual(calls.slice(2).map((call) => call.options.cwd), [later], 'a folder not on disk was no run, so the start runs once it is there');
  assert.deepEqual(traceLines(trace).map(({ step, script, status }) => [step, script, status]), [
    ['setup', undefined, 4], ['run', 'hook-session-start.mjs', 1], ['skip', 'hook-session-start.mjs', 'read'],
    ['run', 'hook-session-start.mjs', 1], ['skip', 'hook-session-start.mjs', 'cwd'], ['run', 'hook-session-start.mjs', 1],
  ]);

  // A child whose walk fails at its root's read: the root's start is not given up for good.
  readFails = false;
  const kept = fakeContext({ sessions });
  const kid = await startBridge('start-kept-child', { context: kept });
  const rootReads = kept.session.get;
  let reads = 0;
  kept.session.get = async (input) => {
    if (input.sessionID === 'ses_flaky') reads += 1;
    if (input.sessionID === 'ses_flaky' && reads === 1) throw new Error('read');
    return rootReads(input);
  };
  await kept.hooks.context(request('ses_kid'));
  assert.equal(kid.calls.length, 0, 'the root was not read');
  await kept.hooks.context(request('ses_kid'));
  assert.deepEqual(ran(kid.calls), [['hook-session-start.mjs'], ['hook-session-start.mjs', '--subagent']]);
});

test('a walk that stops short of the root starts nothing, under no session of it, and the next callback reads again', async () => {
  const chain = Object.fromEntries(Array.from({ length: 12 }, (_, n) => [`ses_${n}`, { parentID: `ses_${n + 1}`, location: { directory: SESSION_DIR } }]));
  let given = asGiven({});
  const cases = [
    ['out-of-steps', chain, 'ses_0', null],
    ['mid-walk', { ses_kid: { parentID: 'ses_mid', location: { directory: CHILD_DIR } }, ses_mid: () => given }, 'ses_kid', () => { given = { parentID: 'ses_main', location: { directory: SESSION_DIR } }; }],
  ];
  for (const [name, sessions, sessionID, heal] of cases) {
    const trace = path.join(ROOT, `trace-start-${name}.jsonl`);
    const { context, calls } = await startBridge(`start-${name}`, { context: fakeContext({ sessions }), env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
    for (let at = 0; at < 2; at += 1) {
      const each = request(sessionID);
      await context.hooks.context(each);
      assert.equal(each.system.length, 1, name);
    }
    assert.equal(calls.length, 0, `${name}: no start under a session that is not known to be the root`);
    assert.deepEqual(traceLines(trace).slice(1).map(({ script, status }) => [script, status]), Array(2).fill(['hook-session-start.mjs', 'read']), name);
    if (!heal) continue;
    heal();
    await context.hooks.context(request(sessionID));
    assert.deepEqual(calls.map((call) => sent(call).session_id), ['ses_main', 'ses_main'], 'the root`s start, then the child`s, once the walk ends');
  }
});

test('a child whose own folder is not on disk starts nothing of its own, and a started root whose folder is gone holds back no child', async () => {
  const rootDir = path.join(ROOT, 'start-left-folder');
  mkdirSync(rootDir);
  const child = (directory) => ({ parentID: 'ses_main', location: { directory } });
  const sessions = { ses_main: { location: { directory: rootDir } }, ses_lost: child(path.join(ROOT, 'no-such-folder')), ses_later: child(CHILD_DIR) };
  const context = fakeContext({ sessions });
  const { calls } = await startBridge('start-child-folder', { context });
  await context.hooks.context(request('ses_lost'));
  assert.deepEqual(ran(calls), [['hook-session-start.mjs']], 'the root`s start alone');
  rmSync(rootDir, { recursive: true });
  await context.hooks.context(request('ses_later'));
  assert.deepEqual(ran(calls).slice(1), [['hook-session-start.mjs', '--subagent']]);
  assert.equal(calls[1].options.cwd, CHILD_DIR);
});

test('the idle hook and the hook before a tool call each run the session`s start before their routes', async () => {
  const blocking = await startBridge('start-before', { routes: [preRoute()], events: { ...EVENTS, ...BLOCKING } });
  await blocking.context.hooks['execute.before'](beforeEvent());
  assert.deepEqual(ran(blocking.calls), [['hook-session-start.mjs'], ['hook-bash.mjs']]);
  const stopping = await startBridge('start-idle', { routes: [STOP_ROUTE], events: { ...EVENTS, Stop: 'experimental.idle' } });
  await stopping.context.hooks['experimental.idle']({ sessionID: 'ses_main', background: [] });
  assert.deepEqual(ran(stopping.calls), [['hook-session-start.mjs'], ['hook-stop.mjs']]);
});

test('a start script gets the PATH a shell gets, bin first, and no other script or variable changes', async () => {
  const spawn = startSpawn();
  const { context, calls } = await startBridge('start-path', { spawn, bin: BIN });
  await context.hooks['execute.after'](shellEvent());
  const shell = { env: { ...ENV } };
  context.hooks['create.before'](shell);
  assert.deepEqual(calls.map((call) => call.options.env), [shell.env, ENV], 'the start`s is the shell hook`s, the after-hook`s the service`s own');
  assert.equal(shell.env.PATH, `${BIN}${path.delimiter}${ENV.PATH}`);
  const { PATH, ...bare } = ENV;
  const none = await startBridge('start-no-path', { env: bare, bin: BIN });
  await none.context.hooks.context(request('ses_main'));
  assert.deepEqual(none.calls[0].options.env, bare, 'a service with no PATH gives none');
});

test('the prompt hook`s context goes into the prompt as its own file part marked as aidrian`s, never the Human`s text nor a system part', async () => {
  const names = 'Names: the last reply said "I".';
  const context = fakeContext({ sessions: { ses_child: { parentID: 'ses_main', location: { directory: CHILD_DIR } } } });
  const spawn = startSpawn((call) => (path.basename(call.args[0]) === 'hook-prompt.mjs' ? { status: 0, stdout: `${names}\n` } : { status: 0 }));
  const { calls } = await startBridge('prompt-part', { context, spawn, routes: [PROMPT_ROUTE], events: { ...EVENTS, UserPromptSubmit: 'prompt' } });
  const attached = { uri: 'file:///notes.md', name: 'notes.md' };
  const event = { sessionID: 'ses_main', messageID: 'msg_1', prompt: { text: 'go on', files: [attached] }, delivery: 'steer' };
  await context.hooks.prompt(event);
  assert.deepEqual(ran(calls), [['hook-session-start.mjs'], ['hook-prompt.mjs']], 'the start first');
  assert.deepEqual(sent(calls[1]), { hook_event_name: 'UserPromptSubmit', opencode: {}, session_id: 'ses_main', cwd: SESSION_DIR, prompt: 'go on' });
  assert.equal(event.prompt.text, 'go on', 'the Human`s text part stays as it was');
  const part = { uri: `data:text/plain;base64,${Buffer.from(names).toString('base64')}`, source: { type: 'inline' }, name: 'aidrian', description: 'aidrian hook context' };
  assert.deepEqual(event.prompt.files, [attached, part]);
  const next = request('ses_main');
  await context.hooks.context(next);
  assert.ok(next.system.every((each) => !each.text.includes(names)), 'no text that quotes a reply in system');

  const child = { sessionID: 'ses_child', messageID: 'msg_2', prompt: { text: 'task' }, delivery: 'steer' };
  await context.hooks.prompt(child);
  assert.deepEqual(sent(calls.at(-1)), { hook_event_name: 'UserPromptSubmit', opencode: {}, session_id: 'ses_main', agent_id: 'ses_child', cwd: SESSION_DIR, prompt: 'task' }, 'a child`s prompt runs in its root`s folder');
  assert.deepEqual(child.prompt.files, [part], 'a prompt with no files gets a list of one');

  const blocked = await startBridge('prompt-block', { spawn: startSpawn(() => ({ status: 2, stderr: 'no' })), routes: [PROMPT_ROUTE], events: { ...EVENTS, UserPromptSubmit: 'prompt' } });
  const refused = { sessionID: 'ses_main', messageID: 'msg_3', prompt: { text: 'x' }, delivery: 'steer' };
  assert.equal(await blocked.context.hooks.prompt(refused), undefined);
  assert.deepEqual(refused.prompt, { text: 'x' }, 'a block OpenCode cannot apply adds nothing');
});

test('the compaction request gets the start lines, then the checklist, as system parts, from a route run in the root`s folder', async () => {
  const checklist = 'Preserve everything needed to continue the current task.';
  const context = fakeContext({ sessions: { ses_child: { parentID: 'ses_main', location: { directory: CHILD_DIR } } } });
  const spawn = startSpawn((call) => (path.basename(call.args[0]) === 'hook-compact.mjs' ? { status: 0, stdout: `${checklist}\n` } : { status: 0 }));
  const { calls } = await startBridge('compaction', { context, spawn, routes: [COMPACT_ROUTE], events: { ...EVENTS, PreCompact: 'compaction' } });
  const event = request('ses_child');
  await context.hooks.compaction(event);
  assert.deepEqual(ran(calls), [['hook-session-start.mjs'], ['hook-session-start.mjs', '--subagent'], ['hook-compact.mjs']]);
  assert.deepEqual(sent(calls[2]), { hook_event_name: 'PreCompact', opencode: {}, session_id: 'ses_main', agent_id: 'ses_child', cwd: SESSION_DIR });
  assert.deepEqual(event.system.slice(1), [startPart(CHILD_LINES), startPart(checklist, 'compaction')]);
  assert.deepEqual(event.messages, [], 'the conversation stays as it was');

  // The refusal the prompt route has a case for, on this route too: PreCompact blocks on exit 2 (lib/hook-result.mjs)
  // while `compaction` is out of EVENTS (routes.mjs), so the shared apply (session-hooks.mjs) drops the text and the
  // request goes on. A routed hook owns the whole checklist, a refusal included, so the native text does not step in
  // either. The run of each script is asserted because a case with no route run would show the same empty system.
  //
  // Two routes, one refusing and one supplying a checklist, because combineHookResults merges a peer's block with a
  // peer's context (lib/hook-result.mjs): one refusing hook alone leaves `context` null, so whether the shared apply
  // reads `block` at all is unobservable, and dropping that half of its condition passes every assertion. With the
  // second hook the merged verdict carries both, and the checklist a successful peer supplied is what must not arrive.
  const refuser = Object.freeze({ ...COMPACT_ROUTE, script: 'hook-compact-refuses.mjs' });
  const mixed = startSpawn((call) => (path.basename(call.args[0]) === refuser.script
    ? { status: 2, stderr: 'no' }
    : { status: 0, stdout: `${checklist}\n` }));
  const blocked = await startBridge('compaction-block', { spawn: mixed, routes: [COMPACT_ROUTE, refuser], events: { ...EVENTS, PreCompact: 'compaction' } });
  const refused = request('ses_main');
  assert.equal(await blocked.context.hooks.compaction(refused), undefined);
  // The start's own call first, in full, because its place is the bridge's rule and not the runner's choice. Only the
  // two peers after it are held as a set, since those two run together and the order they are recorded in is the
  // runner's: a set over all three would pass with a route run ahead of the start.
  const [startCall, ...peers] = ran(blocked.calls);
  assert.deepEqual(startCall, ['hook-session-start.mjs'], 'the start ran before either compaction route');
  assert.deepEqual([...peers].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    [['hook-compact-refuses.mjs'], ['hook-compact.mjs']], 'both routes ran, in whichever order the runner took them');
  assert.deepEqual(refused.system.slice(1), [startPart(ROOT_LINES)],
    'a block OpenCode cannot apply adds nothing, the checklist its successful peer supplied included');
  assert.deepEqual(refused.messages, [], 'the conversation stays as it was');
});

// The checklist needs no folder and no session read, so it goes in where the start could not run at all, as
// hook-compact.mjs prints it for any input (test/hook-compact.test.mjs). Only the start lines are lost.
test('the native checklist reaches a compaction request whose session the bridge cannot place', async () => {
  const gone = { location: { directory: path.join(ROOT, 'no-such-folder') } };
  for (const [name, sessions] of [['read', { ses_main: new Error('read') }], ['gone', { ses_main: gone }]]) {
    const context = fakeContext({ sessions });
    const { calls } = await startBridge(`compact-unplaced-${name}`, { context });
    const event = request('ses_main');
    assert.equal(await context.hooks.compaction(event), undefined, name);
    assert.deepEqual(event.system.slice(1), [startPart(summaryContext(), 'compaction')], name);
    assert.deepEqual(ran(calls), [], `${name}: no start script runs for a session the bridge cannot place`);
  }
  // A child whose own folder is gone runs no --subagent start, so its id is not among the starts, while its root's is.
  const context = fakeContext({ sessions: { ses_child: { parentID: 'ses_main', ...gone } } });
  const { calls } = await startBridge('compact-unplaced-child', { context });
  const child = request('ses_child');
  await context.hooks.compaction(child);
  assert.deepEqual(ran(calls), [['hook-session-start.mjs']], 'the root started, the child did not');
  assert.deepEqual(child.system.slice(1), [startPart(summaryContext(), 'compaction')], 'no start lines, the checklist still');
});

test('the context, prompt, and compaction callbacks resolve whatever fails: a read, a spawn, an event that cannot be read', async (t) => {
  const unhandled = [];
  const onUnhandled = (error) => unhandled.push(error);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const throwing = () => { throw new Error('spawn'); };
  const cases = [{ context: fakeContext({ sessions: { ses_main: new Error('read') } }) }, { spawn: { spawn: throwing, calls: [] } }, {}];
  for (const [at, seams] of cases.entries()) {
    const { context } = await startBridge(`start-throws-${at}`, { ...seams, routes: [COMPACT_ROUTE, PROMPT_ROUTE], events: { ...EVENTS, PreCompact: 'compaction', UserPromptSubmit: 'prompt' } });
    for (const hook of ['context', 'prompt', 'compaction']) {
      assert.equal(await context.hooks[hook]({ ...request('ses_main'), prompt: { text: 'x' } }), undefined, hook);
      assert.equal(await context.hooks[hook]({ sessionID: 'ses_main', get system() { throw new Error('system'); }, get prompt() { throw new Error('prompt'); } }), undefined, hook);
      assert.equal(await context.hooks[hook]({ get sessionID() { throw new Error('id'); } }), undefined, hook);
      assert.equal(await context.hooks[hook](null), undefined, hook);
    }
  }
  await settle();
  assert.deepEqual(unhandled, []);
});

test('a root session whose own folder is not on disk runs no Stop route, never one in the plugin`s folder', async () => {
  const trace = path.join(ROOT, 'trace-stop-gone.jsonl');
  const context = fakeContext({ sessions: { ses_main: { location: { directory: path.join(ROOT, 'no-such-folder') } } } });
  const { calls, idle } = await stopBridge('stop-gone', { context, spawn: fakeSpawn(), env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
  await idle('ses_main');
  assert.equal(calls.length, 0);
  assert.deepEqual(traceLines(trace).map(({ at, ...rest }) => rest).at(-1), { step: 'skip', script: 'hook-stop.mjs', status: 'cwd' });
});

// SessionEnd on a session's `session.deleted` event: the generated route, through EVENTS, with hook-session-end.mjs run
// in this process on what the bridge sends, in a state folder of its own.
const END_ROUTE = Object.freeze(GENERATED.find((route) => route.event === 'SessionEnd'));
const SESSION_END = path.join(PLUGIN, 'scripts/hook-session-end.mjs');
const END_ENV = Object.freeze({ ...ENV, XDG_STATE_HOME: path.join(ROOT, 'end-state') });
// What hook-session-end.mjs deletes of a session's that a child's end must leave: its gate snapshot, the `.gated` mark
// beside it, and its tracker record.
const endFiles = (sessionID) => {
  const file = snapshotPath(sessionID, { env: END_ENV });
  return [file, file.replace(/\.json$/u, '.gated'), file.replace(/\.json$/u, '.tracker.json')];
};
const writeEndFiles = (sessionID) => {
  for (const file of endFiles(sessionID)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{}\n');
  }
};
const present = (sessionID) => endFiles(sessionID).map((file) => existsSync(file));
const ends = (calls) => calls.filter((call) => path.basename(call.args[0]) === 'hook-session-end.mjs');

// The bridge with the SessionEnd route and a record-only shell route, whose calls make the bridge read each session:
// `stream.send` delivers OpenCode events, and `fire` an execute.after event.
async function endBridge(name, { sessions, trace, guarded = false }) {
  const stream = eventStream();
  const context = fakeContext({ sessions, subscribe: () => stream.iterable });
  const spawn = fakeSpawn((child, call) => {
    if (path.basename(call.args[0]) !== 'hook-session-end.mjs') return closes()(child);
    hookCall(SESSION_END, { input: call.stdin, cwd: call.options.cwd, env: call.options.env }).then((result) => answers(child, result));
  });
  const routes = [END_ROUTE, bashRoute('hook-bash-post.mjs')];
  if (guarded) routes.push(bashRoute('hook-bash.mjs', { event: 'PreToolUse' }));
  const scripts = scriptsFolder(`${name}-scripts`, routes.map((route) => route.script));
  const events = { PostToolUse: EVENTS.PostToolUse, SessionEnd: EVENTS.SessionEnd, ...(guarded ? BLOCKING : {}) };
  const made = await bridge({ context, spawn, env: { ...END_ENV, ...(trace ? { AIDRIAN_OPENCODE_TRACE: trace } : {}) }, scripts, routes: routesFile(`${name}.json`, routes), events });
  return { ...made, stream };
}

const ROOT_AND_CHILD = Object.freeze({ ses_end: { location: { directory: PROJECT_DIR } }, ses_kid: { parentID: 'ses_end', location: { directory: CHILD_DIR } } });

test('a guarded root with no child still cleans up on deletion', async () => {
  const { context, calls, stream } = await endBridge('guarded-root-only', { sessions: ROOT_AND_CHILD, guarded: true });
  await context.hooks['execute.before'](shellEvent({ sessionID: 'ses_end' }));
  writeEndFiles('ses_end');
  context.session.list = async () => ({ data: [], cursor: {} });
  await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
  assert.equal(ends(calls).length, 1);
  assert.deepEqual(present('ses_end'), [false, false, false]);
});

test('a guarded child deletion before its tool settles leaves root records for the sweep', async () => {
  const { context, calls, stream } = await endBridge('guarded-child-first', { sessions: ROOT_AND_CHILD, guarded: true });
  const event = shellEvent({ sessionID: 'ses_kid' });
  await context.hooks['execute.before'](event);
  assert.equal(sent(calls[0]).agent_id, 'ses_kid');
  writeEndFiles('ses_end');
  context.session.list = async () => ({ data: [], cursor: {} });
  for (const sessionID of ['ses_kid', 'ses_end']) {
    await stream.send([{ type: 'session.deleted', data: { sessionID } }]);
  }
  assert.equal(ends(calls).length, 0);
  assert.deepEqual(present('ses_end'), [true, true, true]);
});

test('a root delete preserves protection records while a child is listed or the child lookup is inconclusive', async () => {
  const cases = [
    { data: [{ id: 'ses_unseen' }], cursor: {} }, { data: [], cursor: { next: 'more' } },
    {}, { data: [] }, null, new Error('unavailable'),
  ];
  for (const [i, page] of cases.entries()) {
    const { context, calls, fire, stream } = await endBridge(`end-children-${i}`, { sessions: ROOT_AND_CHILD });
    await fire(shellEvent({ sessionID: 'ses_end' }));
    writeEndFiles('ses_end');
    const queries = [];
    context.session.list = async (input) => {
      queries.push(input);
      if (page instanceof Error) throw page;
      return page;
    };
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
    assert.deepEqual(queries, [{ parentID: 'ses_end', limit: 1 }]);
    assert.deepEqual(ends(calls), []);
    assert.deepEqual(present('ses_end'), [true, true, true]);
  }
});

test('deleting or archiving a child session runs no SessionEnd: the root`s gate snapshot, .gated mark, and tracker record stay', { timeout: 10_000 }, async () => {
  const trace = path.join(ROOT, 'trace-end-child.jsonl');
  const { calls, fire, stream } = await endBridge('end-child', { sessions: ROOT_AND_CHILD, trace });
  await fire(shellEvent({ sessionID: 'ses_end' }));
  await fire(shellEvent({ sessionID: 'ses_kid' }));
  writeEndFiles('ses_end');
  await stream.send([{ type: 'session.archived', data: { sessionID: 'ses_kid' } }, { type: 'session.deleted', data: { sessionID: 'ses_kid' } }]);
  assert.deepEqual(ends(calls), [], 'a child`s end sends nothing, though its payload would carry its root`s id');
  assert.deepEqual(present('ses_end'), [true, true, true]);
  // A session the bridge never read cannot be told a root: it runs nothing either.
  await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_never_read' } }]);
  assert.deepEqual(ends(calls), []);
  assert.deepEqual(traceLines(trace).filter((line) => line.script === 'hook-session-end.mjs').map(({ step, status }) => [step, status]), [['skip', 'subagent'], ['skip', 'read']]);
});

test('archiving then unarchiving a root runs no SessionEnd and leaves all three; its delete then runs it once, in its folder, and they go', { timeout: 10_000 }, async () => {
  const { calls, fire, stream } = await endBridge('end-root', { sessions: ROOT_AND_CHILD });
  await fire(shellEvent({ sessionID: 'ses_end' }));
  writeEndFiles('ses_end');
  await stream.send([{ type: 'session.archived', data: { sessionID: 'ses_end' } }, { type: 'session.unarchived', data: { sessionID: 'ses_end' } }]);
  assert.deepEqual([ends(calls), present('ses_end')], [[], [true, true, true]]);
  await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
  const [end] = ends(calls);
  assert.deepEqual(sent(end), { hook_event_name: 'SessionEnd', opencode: {}, session_id: 'ses_end', cwd: PROJECT_DIR });
  assert.equal(end.options.cwd, PROJECT_DIR, 'run in the root`s last known folder');
  assert.deepEqual(present('ses_end'), [false, false, false], 'hook-session-end.mjs deleted them');
  // The root is forgotten once it ended, so a second delete of the id, as a replayed event, runs nothing.
  await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
  assert.equal(ends(calls).length, 1);
});

test('a root whose last known folder is gone runs no SessionEnd, never in the plugin`s folder', { timeout: 10_000 }, async () => {
  const gone = path.join(ROOT, 'end-gone-folder');
  mkdirSync(gone);
  const trace = path.join(ROOT, 'trace-end-gone.jsonl');
  const { calls, fire, stream } = await endBridge('end-gone', { sessions: { ses_end: { location: { directory: gone } } }, trace });
  await fire(shellEvent({ sessionID: 'ses_end' }));
  rmSync(gone, { recursive: true });
  await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
  assert.deepEqual(ends(calls), []);
  assert.deepEqual(traceLines(trace).at(-1), { at: traceLines(trace).at(-1).at, step: 'skip', script: 'hook-session-end.mjs', status: 'cwd' });
});

test('a root delete before the child delete keeps records even if the child has disappeared from the list', async () => {
  const { calls, fire, stream } = await endBridge('root-first', { sessions: ROOT_AND_CHILD });
  await fire(shellEvent({ sessionID: 'ses_kid' }));
  await fire(shellEvent({ sessionID: 'ses_end' }));
  writeEndFiles('ses_end');
  await stream.send(['ses_end', 'ses_kid'].map((sessionID) => ({ type: 'session.deleted', data: { sessionID } })));
  assert.deepEqual(ends(calls), []);
  assert.deepEqual(present('ses_end'), [true, true, true]);
});

test('a failed parent read or missing directory still records descendants across root cache pressure', async () => {
  for (const [i, unavailable] of [new Error('gone'), {}].entries()) {
    const sessions = { ...ROOT_AND_CHILD };
    const { calls, fire, stream } = await endBridge(`end-pressure-${i}`, { sessions });
    const root = () => fire(shellEvent({ sessionID: 'ses_end' }));
    await root();
    sessions.ses_end = unavailable;
    await fire(shellEvent({ sessionID: 'ses_kid' }));
    sessions.ses_end = ROOT_AND_CHILD.ses_end;
    for (let n = 0; n < 257; n++) await fire(shellEvent({ sessionID: `ses_other${n}` }));
    await root();
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
    assert.deepEqual(ends(calls), []);
  }
});

test('resolving a missing middle session transfers its descendants to the root before the middle deletion', async () => {
  const sessions = { ...ROOT_AND_CHILD, ses_kid: new Error('unavailable'),
    ses_leaf: { parentID: 'ses_kid', location: { directory: CHILD_DIR } } };
  const { calls, fire, stream } = await endBridge('end-middle', { sessions });
  await fire(shellEvent({ sessionID: 'ses_leaf' }));
  sessions.ses_kid = ROOT_AND_CHILD.ses_kid;
  await fire(shellEvent({ sessionID: 'ses_kid' }));
  await stream.send(['ses_kid', 'ses_end'].map((sessionID) => ({ type: 'session.deleted', data: { sessionID } })));
  assert.deepEqual(ends(calls), []);
});

test('resolving a missing middle session retains descendant overflow after the middle deletion', async () => {
  const sessions = { ...ROOT_AND_CHILD, ses_kid: new Error('unavailable') };
  const { calls, fire, stream } = await endBridge('end-middle-overflow', { sessions });
  for (let n = 0; n < 257; n++) {
    sessions[`ses_leaf${n}`] = { parentID: 'ses_kid', location: { directory: CHILD_DIR } };
    await fire(shellEvent({ sessionID: `ses_leaf${n}` }));
  }
  sessions.ses_kid = ROOT_AND_CHILD.ses_kid;
  await fire(shellEvent({ sessionID: 'ses_kid' }));
  await stream.send(['ses_kid', 'ses_end'].map((sessionID) => ({ type: 'session.deleted', data: { sessionID } })));
  assert.deepEqual(ends(calls), []);
});

for (const [count, protectedRoots] of [[255, false], [255, true], [256, false], [256, true]]) {
  const capacity = protectedRoots ? `${count} protected roots` : `${count} childless roots`;
  test(`a grandchild of a cached root preserves unrelated cleanup at ${capacity}`, async () => {
    const sessions = { ...ROOT_AND_CHILD, ses_leaf: { ...ROOT_AND_CHILD.ses_kid, parentID: 'ses_kid' } };
    const { calls, fire, stream } = await endBridge(`end-grandchild-${count}-${protectedRoots}`, { sessions });
    for (let n = 0; n < count; n++) {
      const parentID = n === count - 1 ? 'ses_end' : `ses_root${n}`;
      sessions[parentID] = ROOT_AND_CHILD.ses_end;
      sessions[`ses_child${n}`] = { ...ROOT_AND_CHILD.ses_kid, parentID };
      await fire(shellEvent({ sessionID: protectedRoots ? `ses_child${n}` : parentID }));
    }
    await fire(shellEvent({ sessionID: 'ses_leaf' }));
    assert.equal(sent(calls.at(-1)).session_id, 'ses_end');
    writeEndFiles('ses_end');
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
    assert.deepEqual(ends(calls), []);
    assert.deepEqual(present('ses_end'), [true, true, true]);
    if (protectedRoots) {
      await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_child0' } }]);
      await fire(shellEvent({ sessionID: 'ses_root0' }));
    }
    writeEndFiles('ses_root0');
    const checkSecond = count === 256 && !protectedRoots;
    if (checkSecond) {
      writeEndFiles('ses_root1');
      await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_root1' } }]);
      assert.deepEqual(ends(calls).map((call) => sent(call).session_id), ['ses_root1']);
      assert.deepEqual(present('ses_root1'), [false, false, false]);
      assert.deepEqual(present('ses_root0'), [true, true, true]);
    }
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_root0' } }]);
    const expected = checkSecond ? ['ses_root1', 'ses_root0'] : ['ses_root0'];
    assert.deepEqual(ends(calls).map((call) => sent(call).session_id), expected);
    assert.deepEqual(present('ses_root0'), [false, false, false]);
  });
}

for (const protectedRoots of [false, true]) {
  const capacity = protectedRoots ? '256 protected roots' : '256 childless roots';
  test(`deleting the only child before a failed parent read preserves cleanup at ${capacity}`, async () => {
    const sessions = { ...ROOT_AND_CHILD, ses_end: new Error('unavailable') };
    const bridge = await endBridge(`end-empty-pending-${protectedRoots}`, { sessions });
    const { fire, stream, calls } = bridge;
    for (let n = 0; n < 256; n++) {
      sessions[`ses_child${n}`] = { ...ROOT_AND_CHILD.ses_kid, parentID: `ses_root${n}` };
      await fire(shellEvent({ sessionID: protectedRoots ? `ses_child${n}` : `ses_root${n}` }));
    }
    await whileParentPending(bridge, () => stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_kid' } }]));
    if (protectedRoots) await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_child0' } }]);
    writeEndFiles('ses_root0');
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_root0' } }]);
    assert.deepEqual(ends(calls).map((call) => sent(call).session_id), ['ses_root0']);
    assert.deepEqual(present('ses_root0'), [false, false, false]);
  });
}

test('an unreadable parent takes a retained slot only after its read fails', async () => {
  const sessions = { ...ROOT_AND_CHILD, ses_end: new Error('unavailable') };
  const { calls, fire, stream } = await endBridge('end-unreadable-capacity', { sessions });
  for (let n = 0; n < 256; n++) await fire(shellEvent({ sessionID: `ses_root${n}` }));
  await fire(shellEvent({ sessionID: 'ses_kid' }));
  await stream.send(['ses_root0', 'ses_root1'].map((sessionID) => ({ type: 'session.deleted', data: { sessionID } })));
  assert.deepEqual(ends(calls).map((call) => sent(call).session_id), ['ses_root1']);
  sessions.ses_end = ROOT_AND_CHILD.ses_end;
  await fire(shellEvent({ sessionID: 'ses_end' }));
  writeEndFiles('ses_end');
  await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
  assert.deepEqual(present('ses_end'), [true, true, true]);
});

for (const count of [256, 257]) {
  test(`${count} simultaneous provisional parents have a separate bound from retained roots`, { timeout: 10_000 }, async () => {
    const sessions = { ...ROOT_AND_CHILD };
    const { calls, fire, stream } = await endBridge(`end-pending-bound-${count}`, { sessions });
    await fire(shellEvent({ sessionID: 'ses_other' }));
    writeEndFiles('ses_other');
    const release = Promise.withResolvers();
    const started = Promise.withResolvers();
    let waiting = 0;
    const walks = Array.from({ length: count }, (_, n) => {
      sessions[`ses_mid${n}`] = async () => {
        if (++waiting === count) started.resolve();
        await release.promise;
        return ROOT_AND_CHILD.ses_kid;
      };
      sessions[`ses_leaf${n}`] = { ...ROOT_AND_CHILD.ses_kid, parentID: `ses_mid${n}` };
      return fire(shellEvent({ sessionID: `ses_leaf${n}` }));
    });
    await started.promise;
    try {
      await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_other' } }]);
      assert.deepEqual(present('ses_other'), Array(3).fill(count > 256));
    } finally {
      release.resolve();
      await Promise.all(walks);
    }
    await fire(shellEvent({ sessionID: 'ses_fresh' }));
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_fresh' } }]);
    assert.deepEqual(ends(calls).map((call) => sent(call).session_id), count > 256 ? [] : ['ses_other', 'ses_fresh']);
  });
}

test('saturating the cache with protected roots disables eager cleanup even after rediscovery', async () => {
  const sessions = { ...ROOT_AND_CHILD };
  const { calls, fire, stream } = await endBridge('end-saturated', { sessions });
  for (let n = 0; n < 256; n++) {
    sessions[`ses_child${n}`] = { ...ROOT_AND_CHILD.ses_kid, parentID: `ses_root${n}` };
    await fire(shellEvent({ sessionID: `ses_child${n}` }));
  }
  await fire(shellEvent({ sessionID: 'ses_end' }));
  await fire(shellEvent({ sessionID: 'ses_root0' }));
  await stream.send(['ses_end', 'ses_root0'].map((sessionID) => ({ type: 'session.deleted', data: { sessionID } })));
  assert.deepEqual(ends(calls), []);
});

async function whileParentPending({ context, fire }, check) {
  context.session.list = async () => ({ data: [], cursor: {} });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const get = context.session.get;
  context.session.get = async (input) => {
    if (input.sessionID === 'ses_end') {
      started.resolve();
      await release.promise;
    }
    return get(input);
  };
  const child = fire(shellEvent({ sessionID: 'ses_kid' }));
  await started.promise;
  try {
    await check();
  } finally {
    release.resolve();
    await child;
  }
}

test('root deletion preserves protection while a known child awaits its parent read', { timeout: 10_000 }, async () => {
  const bridge = await endBridge('end-pending-parent', { sessions: ROOT_AND_CHILD });
  const { calls, fire, stream } = bridge;
  await fire(shellEvent({ sessionID: 'ses_end' }));
  writeEndFiles('ses_end');
  await whileParentPending(bridge, async () => {
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
    assert.equal(ends(calls).length, 0);
    assert.deepEqual(present('ses_end'), [true, true, true]);
  });
  assert.equal(sent(calls.at(-1)).agent_id, 'ses_kid');
});

for (const guarded of [false, true]) {
  test(`leaf deletion during middle resolution ${guarded ? 'retains guarded uncertainty' : 'allows cleanup'}`, { timeout: 10_000 }, async () => {
    const sessions = { ...ROOT_AND_CHILD, ses_kid: new Error('unavailable'),
      ses_leaf: { parentID: 'ses_kid', location: { directory: CHILD_DIR } } };
    const bridge = await endBridge(`end-pending-leaf-${guarded}`, { sessions, guarded });
    const { context, calls, fire, stream } = bridge;
    await fire(shellEvent({ sessionID: 'ses_end' }));
    const leaf = shellEvent({ sessionID: 'ses_leaf' });
    if (guarded) await context.hooks['execute.before'](leaf);
    else await fire(leaf);
    sessions.ses_kid = ROOT_AND_CHILD.ses_kid;
    writeEndFiles('ses_end');
    await whileParentPending(bridge, () => stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_leaf' } }]));
    await stream.send(['ses_kid', 'ses_end'].map((sessionID) => ({ type: 'session.deleted', data: { sessionID } })));
    assert.equal(ends(calls).length, guarded ? 0 : 1);
    assert.deepEqual(present('ses_end'), [guarded, guarded, guarded]);
  });
}

test('restoring an evicted middle link transfers new guarded uncertainty to the root', { timeout: 10_000 }, async () => {
  const sessions = { ...ROOT_AND_CHILD, ses_other: ROOT_AND_CHILD.ses_end,
    ses_leaf: { parentID: 'ses_kid', location: { directory: CHILD_DIR } } };
  const bridge = await endBridge('end-pending-eviction', { sessions, guarded: true });
  const { context, calls, fire, stream } = bridge;
  await fire(shellEvent({ sessionID: 'ses_end' }));
  writeEndFiles('ses_end');
  await whileParentPending(bridge, async () => {
    // Fill the link cache without filling the root folder cache.
    for (let n = 0; n < 256; n++) {
      const sessionID = `ses_sibling${n}`;
      sessions[sessionID] = { ...ROOT_AND_CHILD.ses_kid, parentID: 'ses_other' };
      await fire(shellEvent({ sessionID }));
    }
    sessions.ses_kid = new Error('unavailable');
    await context.hooks['execute.before'](shellEvent({ sessionID: 'ses_leaf' }));
  });
  await stream.send(['ses_leaf', 'ses_kid', 'ses_end'].map((sessionID) => ({ type: 'session.deleted', data: { sessionID } })));
  assert.equal(ends(calls).length, 0);
  assert.deepEqual(present('ses_end'), [true, true, true]);
});

test('a descendant observed during the child query prevents cleanup, including through a grandchild', async () => {
  const sessions = { ...ROOT_AND_CHILD, ses_leaf: { parentID: 'ses_kid', location: { directory: CHILD_DIR } } };
  const { context, calls, fire, stream } = await endBridge('end-race', { sessions });
  await fire(shellEvent({ sessionID: 'ses_end' }));
  context.session.list = async () => {
    await fire(shellEvent({ sessionID: 'ses_leaf' }));
    return { data: [], cursor: { previous: null, next: null } };
  };
  await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
  assert.deepEqual(ends(calls), []);
  assert.equal(sent(calls.at(-1)).agent_id, 'ses_leaf');
});

test('a root whose child alone made a call ends in its own folder after the child deletion', { timeout: 10_000 }, async () => {
  const firsts = {
    start: [EVENTS, (context) => context.hooks.context(request('ses_kid'))],
    'tool-call': [{ PostToolUse: EVENTS.PostToolUse, SessionEnd: EVENTS.SessionEnd }, (context) => context.hooks['execute.after'](shellEvent({ sessionID: 'ses_kid' }))],
  };
  for (const [name, [events, first]] of Object.entries(firsts)) {
    const stream = eventStream();
    const context = fakeContext({ sessions: ROOT_AND_CHILD, subscribe: () => stream.iterable });
    const { calls } = await startBridge(`end-child-first-${name}`, { context, routes: [END_ROUTE], events });
    await first(context);
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_kid' } }]);
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
    assert.deepEqual(ends(calls).map((call) => [call.options.cwd, sent(call)]), [[PROJECT_DIR, { hook_event_name: 'SessionEnd', opencode: {}, session_id: 'ses_end', cwd: PROJECT_DIR }]], name);
  }
});

test('a root`s end waits for its start to end', { timeout: 10_000 }, async () => {
  let release = null;
  const spawn = fakeSpawn((child, call) => {
    if (path.basename(call.args[0]) === 'hook-session-start.mjs') release = () => answers(child, startAnswer(call));
    else answers(child, { status: 0 });
  });
  const stream = eventStream();
  const context = fakeContext({ sessions: ROOT_AND_CHILD, subscribe: () => stream.iterable });
  const { calls } = await startBridge('end-after-start', { context, spawn, routes: [END_ROUTE] });
  const starting = context.hooks.context(request('ses_end'));
  while (release === null) await settle();
  const ended = stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
  for (let turn = 0; turn < 10; turn += 1) await settle();
  assert.deepEqual(ends(calls), [], 'its start still runs');
  release();
  await Promise.all([starting, ended]);
  assert.deepEqual(ran(calls), [['hook-session-start.mjs'], ['hook-session-end.mjs']]);
});

test('a root that moved ends in the last folder a read gave, on its own call or on a child`s first or later callback', { timeout: 10_000 }, async () => {
  const prompt = (context) => context.hooks.prompt({ sessionID: 'ses_kid', messageID: 'msg_1', prompt: { text: 'x' }, delivery: 'steer' });
  const readers = {
    'own-call': [() => {}, (context) => context.hooks['execute.after'](shellEvent({ sessionID: 'ses_end' }))],
    'child-start': [() => {}, (context) => context.hooks.context(request('ses_kid'))],
    'child-prompt': [prompt, prompt],
  };
  for (const [name, [before, read]] of Object.entries(readers)) {
    let directory = PROJECT_DIR;
    const stream = eventStream();
    const context = fakeContext({ sessions: { ...ROOT_AND_CHILD, ses_end: () => ({ location: { directory } }) }, subscribe: () => stream.iterable });
    const events = { ...EVENTS, UserPromptSubmit: 'prompt' };
    const { calls, fire } = await startBridge(`end-moved-${name}`, { context, routes: [END_ROUTE, PROMPT_ROUTE], events });
    await fire(shellEvent({ sessionID: 'ses_end' }));
    await before(context);
    directory = SESSION_DIR;
    await read(context);
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_kid' } }]);
    await stream.send([{ type: 'session.deleted', data: { sessionID: 'ses_end' } }]);
    assert.deepEqual(ends(calls).map((call) => [call.options.cwd, sent(call).cwd]), [[SESSION_DIR, SESSION_DIR]], name);
  }
});

for (const mode of ['missing', 'throwing', 'midstream', 'complete', 'Stop-only delayed rejection']) {
  test(`session.deleted subscription: ${mode}`, async () => {
    const stopOnly = mode === 'Stop-only delayed rejection';
    const trace = path.join(ROOT, `subscription-${mode}.jsonl`);
    const notices = [];
    const gate = Promise.withResolvers();
    let attempts = 0;
    const context = fakeContext({ subscribe() {
      attempts++;
      if (stopOnly) return gate.promise;
      if (mode === 'throwing') throw new Error('private error');
      return (async function* () {
        yield { type: 'session.deleted', data: { sessionID: 'ses_private' } };
        await gate.promise;
        if (mode === 'midstream') throw new Error('private error');
      })();
    } });
    if (mode === 'missing') delete context.event;
    context.options = { orchestration: true };
    const routes = stopOnly ? [STOP_ROUTE] : [END_ROUTE];
    await bridge({ context, notices, events: EVENTS, routes: routesFile(`subscription-${mode}.json`, routes),
      env: { ...ENV, AIDRIAN_OPENCODE_TRACE: trace } });
    await settle();
    if (stopOnly || mode === 'midstream' || mode === 'complete') assert.deepEqual(notices, []);
    if (stopOnly) {
      for (const hook of ['context', 'compaction']) {
        const request = { sessionID: 'ses_main', system: [], messages: [] };
        await context.hooks[hook](request);
        assert.deepEqual(request.system, []);
      }
      assert.deepEqual(context.reads, []);
      gate.reject(new Error('private error'));
    } else gate.resolve();
    await settle();
    const failed = mode !== 'complete';
    const notice = 'OpenCode’s session.deleted stream is unavailable. SessionEnd cleanup will not run for the rest of this setup.';
    assert.equal(attempts, mode === 'missing' ? 0 : 1);
    assert.deepEqual(notices, failed ? [notice] : []);
    const lines = traceLines(trace);
    assert.doesNotMatch(JSON.stringify(lines), /private/u);
    assert.deepEqual(lines.filter(line => line.step === 'unregistered').map(({ at, ...line }) => line),
      failed ? [{ step: 'unregistered', status: 'session.deleted' }] : []);
    for (const hook of ['context', 'compaction']) {
      const request = { sessionID: 'ses_main', system: [], messages: [] };
      await context.hooks[hook](request);
      assert.deepEqual(request.system, failed ? [startPart(notice, 'notice')] : []);
    }
    assert.deepEqual(context.reads, []);
  });
}

test('the bridge listens for a session`s end once, with a start and a Stop route both routed', async () => {
  let subscribed = 0;
  const context = fakeContext({ subscribe: () => { subscribed += 1; return eventStream().iterable; } });
  await startBridge('listen-once', { context, routes: [STOP_ROUTE], events: { ...EVENTS, Stop: 'experimental.idle' } });
  assert.equal(subscribed, 1);
});

test('a session no session.created announced has its gate snapshot before its first tool call`s routes run', async () => {
  const file = snapshotPath('ses_main', { env: END_ENV });
  rmSync(file, { force: true });
  const seen = [];
  // The start writes the snapshot a turn after its spawn and only then answers, as hook-session-start.mjs saves it
  // before it prints; the before-route's spawn notes whether the snapshot is there.
  const spawn = fakeSpawn((child, call) => {
    if (path.basename(call.args[0]) === 'hook-session-start.mjs') {
      setImmediate(() => {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, '{}\n');
        answers(child, startAnswer(call));
      });
      return;
    }
    seen.push(existsSync(file));
    answers(child, { status: 0 });
  });
  const { context } = await startBridge('start-snapshot', { spawn, routes: [preRoute()], events: { ...EVENTS, ...BLOCKING } });
  await context.hooks['execute.before'](beforeEvent());
  assert.deepEqual(seen, [true]);
});
