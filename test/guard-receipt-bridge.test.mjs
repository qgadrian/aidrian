// The setup half of the guard receipt (plugins/aidrian/opencode/): what the bridge publishes about the setup it just
// registered, to the processes it runs the guards as and to the session's own shells, and the one trace line that says
// whether it published anything at all.
//
// The blocking finding this holds: a receipt keyed by the session alone survives a host restart into a setup where the
// plugin never loaded. The identifier is minted once per setup and published only after both the blocking tool hook and
// the shell callback registered, so a setup that registered neither publishes nothing, no receipt is written under it,
// and no record of an earlier setup matches. The cases below are each half of that conjunction, plus the channel: a
// shell the plugin could not put `bin/` on the PATH of, such as one on another machine, carries no identifier either,
// because a reader that cannot run `aidrian` is no reader this channel reached.
//
// The bridge imports no module that is not a leaf of built-ins (test/opencode-bridge.test.mjs), so the variable names
// and the script list exist on both sides; the first case holds them in step.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { GUARD_CLAIM_VAR, GUARD_SETUP_VAR, INSTALL_BASE, MERGE_GUARD_SCRIPTS, noteGuardFiring, readGuardReceipt, receiptFolder } from '../plugins/aidrian/lib/guard-receipt.mjs';
import { setup as bridgeSetup } from '../plugins/aidrian/opencode/bridge.mjs';
import { GUARDS, SESSION_GUARDS } from '../plugins/aidrian/opencode/routes.mjs';

const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian');
const BIN = path.join(PLUGIN, 'bin');
const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-receipt-setup-')));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const SESSION_DIR = path.join(ROOT, 'session-folder');
mkdirSync(SESSION_DIR, { recursive: true });
const ENV = Object.freeze({ PATH: '/usr/bin:/bin', HOME: ROOT });
const APP = Object.freeze({ name: 'opencode', version: '2.6.6', channel: 'latest' });
const SETUP_ID = /^[0-9a-f]{32}$/u;
const digestOf = (name) => createHash('sha256').update(readFileSync(path.join(PLUGIN, 'scripts', name))).digest('hex');
const DIGESTS = Object.fromEntries(MERGE_GUARD_SCRIPTS.map((name) => [name, digestOf(name)]));
// The bridge routes the blocking hook only for a guard it admits, and the default guard list admits no tool guard at
// all, so these cases set it up with the optional session guards.
// Publication takes three halves, so the event map every publishing case uses routes all three: the blocking hook that
// judges the calls, the shell callback (registered unconditionally, not routed here), and the context hook the start
// line arrives on. The real route table maps SessionStart to `context` on every install, so a map without it is a host
// that refused the start, which the last case asks about.
const BLOCKING = Object.freeze({ PreToolUse: 'execute.before', SessionStart: 'context' });
const NO_START = Object.freeze({ PreToolUse: 'execute.before' });

// A fake OpenCode context recording each registration: `refuse` names the hooks whose registration rejects, and a null
// `app` is a context that exposes no version of the host, as one of an older plugin interface would.
function fakeContext({ app = APP, refuse = [] } = {}) {
  const hooks = {};
  const keep = async (name, callback) => {
    if (refuse.includes(name)) throw new Error(`no ${name} here`);
    hooks[name] = callback;
  };
  return {
    ...(app === null ? {} : { app }),
    location: { directory: ROOT },
    tool: { hook: keep },
    shell: { hook: keep },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
    session: {
      hook: keep,
      context: async () => [],
      get: async ({ sessionID }) => ({ id: sessionID, location: { directory: SESSION_DIR } }),
    },
    hooks,
  };
}

// A fake spawn recording each call's options, with a child that closes with 0 once its payload is written.
function fakeSpawn() {
  const calls = [];
  const spawn = (program, args, options) => {
    const call = { args, options };
    calls.push(call);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { end: () => queueMicrotask(() => child.emit('close', 0, null)) });
    child.kill = () => true;
    return child;
  };
  return { spawn, calls };
}

const traceLines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
const receiptLine = (file) => traceLines(file).filter(({ step }) => step === 'receipt').map(({ status }) => status);

// The bridge set up on a fake context and spawn, with the optional session guards unless `guards` says otherwise.
// `env` is the service's own environment, which a case may give variables of its own; the trace file is always this
// run's, so a case that supplies one cannot silently take the trace away and leave `receipt()` empty.
async function bridge(name, { context = fakeContext(), guards = SESSION_GUARDS, events = BLOCKING, env = ENV, ...seams } = {}) {
  const trace = path.join(ROOT, `trace-${name}.jsonl`);
  const notices = [];
  const spawn = fakeSpawn();
  // The word setup hands back is the one the installer keys its delivered skill text on, and it is the same word the
  // `receipt` trace line carries: two reporters of one fact, which must never disagree.
  const answer = await bridgeSetup(context, { spawn: spawn.spawn, env: { ...env, AIDRIAN_OPENCODE_TRACE: trace },
    node: '/opt/node22/bin/node', bin: BIN, guards, events, notices, ...seams });
  assert.ok(['registered', 'unregistered'].includes(answer), `setup answered ${JSON.stringify(answer)}`);
  const traced = receiptLine(trace);
  assert.deepEqual(traced.length ? [answer] : [], traced.map((status) => (status === 'registered' ? 'registered' : 'unregistered')),
    'the returned registration and the traced one are the same fact');
  return { context, calls: spawn.calls, notices, trace, registration: answer, receipt: () => receiptLine(trace) };
}

// The environment of a shell the bridge's create.before callback saw, or the event's own when it registered none.
function shellEnv(context, env = { PATH: '/usr/local/bin:/usr/bin' }) {
  const event = { command: 'ls', cwd: SESSION_DIR, env };
  context.hooks['create.before']?.(event);
  return event.env;
}

// The environment a guard's process was spawned with, from a Bash call the blocking hook judged.
async function guardEnv({ context, calls }) {
  await context.hooks['execute.before']({ tool: 'shell', sessionID: 'ses_main', id: 'call_b', input: { command: 'gh pr merge 7 --squash' } });
  // The guard's own spawn, by name rather than by position: a tool call runs the session's start first where the start
  // route is registered, so the first call is the start script, which gets the identifier and no claim.
  const guard = calls.find((call) => MERGE_GUARD_SCRIPTS.some((script) => call.args[0].endsWith(script)));
  assert.ok(guard, `the blocking hook ran a guard; spawned instead: ${JSON.stringify(calls.map((call) => path.basename(call.args[0])))}`);
  return guard.options.env;
}

// The environment the SESSION START script was spawned with. It is a spawn site of its own: session-hooks.mjs runs the
// start routes with `runner.startEnv`, never with the environment the guards get, so what a shell or a guard carries
// says nothing about what the start script carries. The routes are the real generated ones, selected by the real
// matcher, and the call is a real tool event, so nothing here injects a variable the host would not have supplied.
// It goes through the `context` callback, which is the hook OpenCode itself delivers a session's first model step on,
// so a setup whose blocking tool hook was refused still reaches its own start.
const START_ROUTED = Object.freeze({ ...BLOCKING, SessionStart: 'context' });
async function startEnv({ context, calls }) {
  await context.hooks.context({ sessionID: 'ses_main', parts: [] });
  const start = calls.find((call) => call.args[0].endsWith('hook-session-start.mjs'));
  assert.ok(start, `the start script ran; spawned instead: ${JSON.stringify(calls.map((call) => path.basename(call.args[0])))}`);
  return start.options.env;
}

test('the two sides name the same variables and the same merge-guard scripts', () => {
  const environment = readFileSync(path.join(PLUGIN, 'opencode/environment.mjs'), 'utf8');
  for (const value of [GUARD_SETUP_VAR, GUARD_CLAIM_VAR, ...MERGE_GUARD_SCRIPTS]) {
    assert.ok(environment.includes(`'${value}'`), `opencode/environment.mjs names ${value}, which lib/guard-receipt.mjs defines`);
  }
  assert.equal(INSTALL_BASE, PLUGIN, 'the store records the installed copy it runs from');
});

test('a setup that registered every half - the blocking hook, the shell callback and the start - publishes its identifier and its claim', async () => {
  const run = await bridge('published');
  assert.deepEqual(run.receipt(), ['registered']);
  const shell = shellEnv(run.context);
  assert.match(shell[GUARD_SETUP_VAR], SETUP_ID, 'the shell a reader runs in carries the identifier');
  assert.equal(shell[GUARD_CLAIM_VAR], undefined, 'and not the claim, which is the bridge`s statement to its own guards');
  assert.equal(shell.PATH, `${BIN}:/usr/local/bin:/usr/bin`, 'through the same event.env that puts bin on the PATH');
  const guard = await guardEnv(run);
  assert.equal(guard[GUARD_SETUP_VAR], shell[GUARD_SETUP_VAR], 'the guard writes the identifier the reader compares');
  assert.deepEqual(JSON.parse(guard[GUARD_CLAIM_VAR]), { host: APP.version, scripts: DIGESTS },
    'the claim is the host`s own version and the bytes of each merge-guard script as the bridge read them');
  // Each setup is told from the one before it, which is the whole of what the identifier does.
  const second = await bridge('published-again');
  assert.notEqual(shellEnv(second.context)[GUARD_SETUP_VAR], shell[GUARD_SETUP_VAR]);
});

// The high finding of the security review, which three documents had already asserted as behaviour: the start routes
// run from a second spawn site, with a copy of the environment taken before the setup was minted, and the publishing
// function returns a new object rather than changing that copy. So the configured start line was delivered to nobody,
// on every install. The two cases that passed over it both supplied the identifier themselves - one injected it into
// the hook's own process, the other called the helper with a literal environment - which proves the callback's output
// given an environment and never that the host supplies one. This case asks the bridge for the spawn options.
test('a setup that published its guards gives the start script the identifier its merge line is worded from', async () => {
  const run = await bridge('start-published', { events: START_ROUTED });
  assert.deepEqual(run.receipt(), ['registered']);
  const start = await startEnv(run);
  assert.match(start[GUARD_SETUP_VAR], SETUP_ID, 'the start script carries the identifier, so its merge line can key on it');
  assert.equal(start[GUARD_SETUP_VAR], shellEnv(run.context)[GUARD_SETUP_VAR], 'the same setup the shells and the guards were told about');
  // The claim is the bridge's statement to its own guards. The start script judges no call and writes no receipt, so
  // it gets no claim, exactly as a shell does not.
  assert.equal(start[GUARD_CLAIM_VAR], undefined, 'and not the claim, which only a guard`s process receives');
  assert.equal(start.PATH, `${BIN}:${ENV.PATH}`, 'on the PATH a shell has, which is what startEnv is for');
});

test('a setup that published nothing leaves the start script no identifier, so its merge line stays the prohibition', async () => {
  for (const [name, options] of [['start-no-guard', { context: fakeContext({ refuse: ['execute.before'] }), events: START_ROUTED }],
    ['start-no-shell', { context: fakeContext({ refuse: ['create.before'] }), events: START_ROUTED }],
    ['start-default', { guards: GUARDS, events: Object.freeze({ SessionStart: 'context' }) }]]) {
    const run = await bridge(name, options);
    assert.notDeepEqual(run.receipt(), ['registered'], name);
    assert.equal((await startEnv(run))[GUARD_SETUP_VAR], undefined, name);
  }
});

// The other half of the start-environment question, and the half a mutation that only adds the identifier can never
// find: the environments a setup hands out are COPIES OF THE SERVICE'S, and a service started from a shell some other
// setup gave an identifier to carries one. Left in place on a path that publishes nothing, it makes a default install,
// or one whose hooks OpenCode refused, announce configured merge in the session's own start line while the installer
// delivers the refusing bodies; and because the claim would be inherited too, a guard of such a setup could write a
// record a reader then matches. Every path that publishes nothing therefore clears both variables.
const INHERITED = Object.freeze({ ...ENV, [GUARD_SETUP_VAR]: 'e'.repeat(32), [GUARD_CLAIM_VAR]: JSON.stringify({ host: '9.9.9', scripts: DIGESTS }) });

test('an inherited identifier is cleared on every path that publishes nothing, and replaced on the one that does', async () => {
  // Refused blocking hook, refused shell callback, and a default install: each inherits both variables and must hand
  // out neither, to the start script, to a shell, or to a guard's own process.
  for (const [name, shellReached, options] of [['inherited-no-guard', true, { context: fakeContext({ refuse: ['execute.before'] }), events: START_ROUTED }],
    ['inherited-no-shell', false, { context: fakeContext({ refuse: ['create.before'] }), events: START_ROUTED }],
    ['inherited-default', true, { guards: GUARDS, events: Object.freeze({ SessionStart: 'context' }) }]]) {
    const run = await bridge(name, { env: INHERITED, ...options });
    assert.notDeepEqual(run.receipt(), ['registered'], name);
    const start = await startEnv(run);
    assert.equal(start[GUARD_SETUP_VAR], undefined, `${name}: the start script inherited an identifier`);
    assert.equal(start[GUARD_CLAIM_VAR], undefined, `${name}: the start script inherited a claim`);
    const shell = shellEnv(run.context, { ...INHERITED });
    if (shellReached) {
      // A shell of such a setup carries neither, whatever the service was started from.
      assert.equal(shell[GUARD_SETUP_VAR], undefined, `${name}: a shell inherited an identifier`);
      assert.equal(shell[GUARD_CLAIM_VAR], undefined, `${name}: a shell inherited a claim`);
    } else {
      // The one case the plugin cannot reach: with `create.before` refused there is no callback, so a shell starts
      // exactly as the service handed it over, inherited variables and all. That is a limit of the host's registration
      // and not something this fix can close, and it is why the start script is cleared at its own spawn site rather
      // than relying on a shell callback that may never register. The reader of such a shell's receipt is the shell's
      // own `aidrian`, which this setup also failed to put on its PATH, so nothing of this setup reaches it.
      assert.equal(shell[GUARD_SETUP_VAR], INHERITED[GUARD_SETUP_VAR], `${name}: the refused callback changed a shell anyway`);
      assert.match(run.notices.join('\n'), /create\.before hook/u, name);
    }
  }
  // The blocking hook registered but the shell callback refused is the one of those three that still runs a guard, so
  // its guard's own process must carry neither: with both inherited, `noteGuardFiring` would have written a record.
  const lost = await bridge('inherited-no-shell-guard', { env: INHERITED, context: fakeContext({ refuse: ['create.before'] }) });
  const guard = await guardEnv(lost);
  assert.equal(guard[GUARD_SETUP_VAR], undefined, 'a guard of a setup that published nothing inherited an identifier');
  assert.equal(guard[GUARD_CLAIM_VAR], undefined);
  const state = { XDG_STATE_HOME: path.join(ROOT, 'inherited-state') };
  assert.equal(noteGuardFiring('ses_inherited', { env: { ...guard, ...state } }), null, 'such a guard wrote a record');
  assert.equal(existsSync(receiptFolder(state)), false);
  // And the publishing path replaces the inherited value rather than keeping it: the identifier a shell, a guard and
  // the start script carry is this setup's own, and none of them is the one that was handed down.
  const published = await bridge('inherited-published', { env: INHERITED, events: START_ROUTED });
  assert.deepEqual(published.receipt(), ['registered']);
  const mine = shellEnv(published.context, { ...INHERITED })[GUARD_SETUP_VAR];
  assert.match(mine, SETUP_ID);
  assert.notEqual(mine, INHERITED[GUARD_SETUP_VAR], 'the inherited identifier was handed on as this setup`s own');
  assert.equal((await startEnv(published))[GUARD_SETUP_VAR], mine);
  // The claim is read from a setup that routes no start, so the first spawn of the blocking hook is the guard's own
  // rather than the start script's: `guardEnv` takes the first call, and with a start routed that is the start.
  const guarded = await bridge('inherited-published-guard', { env: INHERITED });
  assert.deepEqual(JSON.parse((await guardEnv(guarded))[GUARD_CLAIM_VAR]), { host: APP.version, scripts: DIGESTS },
    'the claim is this setup`s own reading, never the inherited one');
});

test('a setup that cannot say which host version it runs under writes unknown, never a guess', async () => {
  const run = await bridge('no-version', { context: fakeContext({ app: null }) });
  assert.deepEqual(run.receipt(), ['registered']);
  assert.deepEqual(JSON.parse((await guardEnv(run))[GUARD_CLAIM_VAR]), { host: 'unknown', scripts: DIGESTS });
});

test('a setup whose blocking hook was refused publishes nothing, and says so', async () => {
  const run = await bridge('no-guard', { context: fakeContext({ refuse: ['execute.before'] }) });
  assert.deepEqual(run.receipt(), ['unregistered']);
  assert.equal(shellEnv(run.context)[GUARD_SETUP_VAR], undefined, 'no shell carries an identifier no guard can match');
});

test('a setup whose shell callback was refused publishes nothing, so no receipt can be matched by any reader', async () => {
  const run = await bridge('no-shell', { context: fakeContext({ refuse: ['create.before'] }) });
  assert.deepEqual(run.receipt(), ['shell']);
  const guard = await guardEnv(run);
  assert.equal(guard[GUARD_SETUP_VAR], undefined, 'the guards get no identifier either');
  assert.equal(guard[GUARD_CLAIM_VAR], undefined);
  assert.match(run.notices.join('\n'), /create\.before hook/u);
  // The store refuses the write for the same environment, so the failure leaves no receipt rather than one no shell
  // could ever match.
  const env = { ...guard, XDG_STATE_HOME: path.join(ROOT, 'no-shell-state') };
  assert.equal(noteGuardFiring('ses_main', { env }), null);
  assert.equal(existsSync(receiptFolder(env)), false);
});

// The third half, and the gap that made it one. `published` and the receipt were settled before the context hook was
// added, and that hook's refusal only logs — so an install whose start hook OpenCode refused was told `registered`,
// delivered the shared merge steps with the configured notice, and its sessions got no start line. For a project
// supplying its own merge skill that left the two narrowings on no surface at all. The answer is one more half of the
// same condition, not a third delivery surface: every half is a judge or a reader, and the start line is the reader
// the configured text promises.
test('a setup whose start hook was refused publishes nothing, so no session is promised a line it never gets', async () => {
  const run = await bridge('no-start', { context: fakeContext({ refuse: ['context'] }) });
  assert.deepEqual(run.receipt(), ['start'], 'the trace says which half was missing');
  assert.equal(run.registration, 'unregistered', 'the installer is told the setup published nothing');
  assert.equal(shellEnv(run.context)[GUARD_SETUP_VAR], undefined, 'no shell carries an identifier whose line never arrived');
  const guard = await guardEnv(run);
  assert.equal(guard[GUARD_SETUP_VAR], undefined, 'the guards get none either');
  assert.equal(guard[GUARD_CLAIM_VAR], undefined);
  // A host that routes no start at all is the same answer by the same condition, reached from the route table rather
  // than from a refusal.
  const unrouted = await bridge('no-start-route', { events: NO_START });
  assert.deepEqual(unrouted.receipt(), ['start']);
  assert.equal(unrouted.registration, 'unregistered');
  // And the notice-only stand-in is not a start: with something to say, the bridge registers the same `context` hook to
  // carry its notices, and that hook delivers no start line, so it publishes nothing either.
  const seeded = ['a notice from an earlier step of this setup'];
  const noticed = await bridge('notice-only-start', { events: NO_START, notices: seeded });
  assert.deepEqual(noticed.receipt(), ['start'], 'the notice-only context hook counted as the start line');
  assert.equal(noticed.registration, 'unregistered');
  assert.ok(noticed.context.hooks.context, 'the notice-only stand-in really did register the same hook, so this is not vacuous');
  // And the start's own refusal is still only a notice, as every other optional hook's is: nothing throws here.
  assert.match(run.notices.join('\n'), /start lines/u, 'the session is told its start lines do not reach the model');
});

test('a default install registers no tool guard, so it publishes no identifier at all', async () => {
  const run = await bridge('default-guards', { guards: GUARDS, events: { PostToolUse: 'execute.after' } });
  assert.deepEqual(run.receipt(), ['unregistered']);
  assert.equal(shellEnv(run.context)[GUARD_SETUP_VAR], undefined);
  const node = await bridge('no-node', { node: null });
  assert.deepEqual(node.receipt(), ['unregistered'], 'nor does a setup that found no Node');
});

test('a shell the plugin could not reach, such as one on another machine, carries no identifier and stays refused', async () => {
  const run = await bridge('remote-shell');
  assert.deepEqual(run.receipt(), ['registered']);
  // environment.mjs records that a shell on another machine reaches the callback with no PATH of its own: the server's
  // PATH is not that machine's, so `aidrian` is not on it and no reader of this receipt can run there.
  assert.deepEqual(shellEnv(run.context, { TERM: 'dumb' }), { TERM: 'dumb' }, 'left exactly as it came');
  const state = { XDG_STATE_HOME: path.join(ROOT, 'remote-state') };
  const guard = { ...await guardEnv(run), ...state };
  assert.ok(noteGuardFiring('ses_remote', { env: guard }), 'the guard still wrote the session`s receipt');
  assert.deepEqual(readGuardReceipt('ses_remote', { env: { TERM: 'dumb', ...state } }), { state: 'foreign', cause: 'no-setup', at: null },
    'and that shell reads it as no receipt of its own, which is the carve-out nobody may make');
});
