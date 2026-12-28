import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { configure, preferences, resolveProviderOptions, parseField, openSession, confirmSession } from '../plugins/aidrian-opencode-mod/settings.mjs';
import { claudeEnabled, providerUsage, sessionUsage, subscriptions } from '../plugins/aidrian-opencode-mod/subscriptions.mjs';
import { nativeName } from '../plugins/aidrian/opencode/orchestration.mjs';

test('only navigate after confirming stored child assignments', async () => {
  const plan = { agent: 'aidrian-coordinator', model: { providerID: 'p', id: 'm' },
    metadata: { aidrianModels: { 'aidrian-explorer': { model: 'p/m' } } } };
  const routes = [];
  const location = { directory: process.cwd() };
  const session = { create: async () => ({ id: 'ses_new' }), get: async () => ({ ...plan, id: 'ses_new', location, metadata: {} }) };
  const router = { current: () => ({ type: 'home' }), navigate: route => routes.push(route) };
  const context = { location, client: { session }, ui: { router } };
  await assert.rejects(openSession(context, plan, location), /specialist models/);
  assert.deepEqual(routes, []);
  session.get = async () => ({ ...structuredClone(plan), id: 'ses_new', location: { directory: '/other' } });
  await assert.rejects(openSession(context, plan, location), /project/);
  assert.deepEqual(routes, []);
  const stored = { ...structuredClone(plan), id: 'ses_new', location };
  session.get = async () => stored;
  for (const field of ['providerID', 'id', 'variant']) {
    const model = { ...plan.model, variant: 'high' };
    stored.model = { ...model, [field]: [model[field]] };
    await assert.rejects(openSession(context, { ...plan, model }, location), /did not match aidrian-coordinator/);
    assert.deepEqual(routes, []);
  }
  stored.model = { ...plan.model, variant: 'default' };
  await openSession(context, plan, location);
  assert.equal(routes[0].sessionID, 'ses_new');
  stored.model = { ...plan.model };
  await openSession(context, plan, location);
  assert.equal(routes[1].sessionID, 'ses_new');
});

test('only explicit consent on a stable route opens a different unreverted root', async () => {
  const plan = { agent: 'aidrian-coordinator', model: { providerID: 'p', id: 'm' }, metadata: {} };
  function start({ consent = true, created, stored, change, home } = {}) {
    const location = { directory: process.cwd() };
    const route = home ? { type: 'home' } : { type: 'session', sessionID: 'ses_old' };
    const calls = [];
    const step = name => {
      calls.push(name);
      if (change === `${name}:route`) route.sessionID = 'ses_other';
      if (change === `${name}:project`) location.directory = '/other';
    };
    const session = {
      create: async () => { step('create'); return { id: 'ses_new', ...created }; },
      get: async () => { step('get'); return { ...plan, location, id: 'ses_new', ...stored }; },
    };
    const router = { current: () => route, navigate: target => calls.push(target.sessionID) };
    const dialog = { confirm: async () => { step('confirm'); return consent; } };
    const context = { location, client: { session }, ui: { router, dialog } };
    return { calls, result: confirmSession(context, plan, location, { roles: [] }) };
  }
  for (const home of [true, false]) {
    const { calls, result } = start({ home });
    await result;
    assert.deepEqual(calls, ['confirm', 'create', 'get', 'ses_new']);
  }
  const declined = start({ consent: 'true' });
  await declined.result;
  assert.deepEqual(declined.calls, ['confirm']);
  for (const field of ['created', 'stored']) {
    for (const invalid of [{ parentID: 'ses_parent' }, { fork: {} }, { revert: {} }, { id: 'ses_old' }, { id: 'bad' }, { id: ['ses_new'] }]) {
      const { calls, result } = start({ [field]: invalid });
      await assert.rejects(result, /root session/);
      assert.deepEqual(calls, field === 'created' ? ['confirm', 'create'] : ['confirm', 'create', 'get']);
    }
  }
  const steps = ['confirm', 'create', 'get'];
  for (const [index, step] of steps.entries()) {
    for (const field of ['route', 'project']) {
      const { calls, result } = start({ change: `${step}:${field}` });
      await assert.rejects(result, /project or route/);
      assert.deepEqual(calls, steps.slice(0, index + 1));
    }
  }
});

// Criterion 17, the busy root and the fresh coordinator: starting a session writes nothing to the
// root on screen, so a working one is neither blocked nor disturbed. The route is only a stability
// token here; the apply path, which does write, refuses a working session instead
// (test/opencode-session-profile.test.mjs). Every write and send the cockpit could reach a session
// with fails the test by name, so the empty history the live trial records has a unit counterpart.
test('a working source root is never read or written and the fresh coordinator carries no prompt', async () => {
  const plan = { agent: 'aidrian-coordinator', model: { providerID: 'p', id: 'm' }, metadata: {} };
  const location = { directory: process.cwd() };
  const route = { type: 'session', sessionID: 'ses_busy' };
  const named = [];
  const session = { create: async input => {
    named.push(input.location.directory === location.directory ? 'create' : 'create:elsewhere');
    return { id: 'ses_new' };
  }, get: async ({ sessionID }) => {
    named.push(`get:${sessionID}`);
    return { ...plan, id: 'ses_new', location };
  } };
  for (const name of ['switchAgent', 'switchModel', 'update', 'prompt', 'chat', 'abort']) {
    session[name] = async input => assert.fail(`${name} reached ${input?.sessionID} from the start path`);
  }
  const routes = [];
  const context = { location, client: { session },
    ui: { router: { current: () => route, navigate: target => routes.push(target.sessionID) },
      dialog: { confirm: async () => true } },
    data: { session: { status: () => assert.fail('the start path must not read session status') } } };
  await confirmSession(context, plan, location, { roles: [] });
  assert.deepEqual(named, ['create', 'get:ses_new']);
  assert.deepEqual(routes, ['ses_new']);
  assert.equal(route.sessionID, 'ses_busy');
});

test('switching terminal projects during confirmation prevents creation', async () => {
  const location = { directory: process.cwd() };
  let created = false;
  const context = {
    location,
    ui: { router: { current: () => ({ type: 'home' }) },
      dialog: { confirm: async () => { location.directory = '/other'; return true; } } },
    client: { session: { create: async () => { created = true; } } },
  };
  await assert.rejects(confirmSession(context, { metadata: {} }, location, { roles: [] }), /project/);
  assert.equal(created, false);
});

test('cockpit persists only saved changes and reset restores CLI options', async () => {
  const options = { ticketPrefixes: 'ENG', providerUsage: { enabled: false } };
  let saved = {};
  const run = (...keys) => configure({ select: () => keys.shift(), prompt: () => keys.shift() },
    options, saved, draft => { saved = draft; });
  assert.equal(preferences(options).seconds, 60);
  assert.equal(preferences(options).maximum, 3);
  // Off unless the configuration asks for it, and a saved choice still decides either way.
  assert.equal(preferences(options).agentSpend, false);
  assert.equal(preferences({ ...options, agentSpend: true }).agentSpend, true);
  assert.equal(preferences({ ...options, agentSpend: true }, { agentSpend: false }).agentSpend, false);
  assert.equal(preferences(options, { agentSpend: true }).agentSpend, true);
  await run('prs', 'seconds', '20', 'save');
  await run('prs', 'cancel');
  assert.deepEqual(saved, { prs: false, seconds: 20 });
  assert.equal(preferences(options, saved).providers, false);
  await run('reset', 'save');
  assert.deepEqual(saved, {});
  assert.equal(preferences(options, saved).ticketPrefixes, 'ENG');
  // After the removal the next edit starts from what the CLI inherits, not from the built-in default:
  // this provider section is off in `options`, so the one toggle has to turn it on.
  await run('reset', 'providers', 'save');
  assert.deepEqual(saved, { providers: true });
  assert.equal(preferences(options, saved).providers, true);
  saved = {};
  await run('maximum', undefined, 'prs', 'save');
  assert.deepEqual(saved, { prs: false }, 'an abandoned field prompt returns to the list and changes nothing');
  await run();
  assert.deepEqual(saved, { prs: false }, 'leaving the list with no choice saves nothing');
  assert.throws(() => parseField('ticketPrefixes', 'K'));
  for (const [key, value] of [['maximum', '11'], ['seconds', '9'], ['ticketPrefixes', 'ENG||OPS']]) {
    assert.throws(() => parseField(key, value));
  }
});

test('family totals count each session once and respect child reverts', () => {
  const message = { type: 'assistant', model: { providerID: 'deepseek' }, cost: 1 };
  const sessions = {
    root: () => 'root', family: () => ['root', 'child', 'child'],
    get: id => id === 'child' ? { revert: { messageID: 'stop' } } : {},
    message: { list: () => [message, { ...message, id: 'stop' }] },
  };
  assert.equal(sessionUsage(sessions, 'child', {}, false)[0].cost, 1);
  assert.deepEqual(sessionUsage(sessions, 'child', {}, true), [{ id: 'deepseek', cost: 3, tokens: null }]);
});

test('OpenCode default readback matches an omitted variant', () => {
  const ref = { providerID: 'local', id: 'probe' };
  assert.equal(nativeName(ref), nativeName({ ...ref, variant: 'default' }));
  assert.notEqual(nativeName(ref), nativeName({ ...ref, variant: 'low' }));
});

// Taking a Claude reading runs the installed command, which is configured at the options root while the limit settings
// live under `providerUsage`: without carrying it over, the setting would be on and nothing would ever take a reading.
test('the provider options carry the command a Claude reading is taken with', () => {
  const cli = { binary: '/bin/aidrian', providerUsage: { claudeLimits: true } };
  const resolved = resolveProviderOptions(cli, true, null);
  assert.equal(resolved.binary, '/bin/aidrian');
  assert.equal(claudeEnabled(resolved), true);
  assert.equal(claudeEnabled(resolveProviderOptions({ providerUsage: { claudeLimits: true } }, true, null)), false, 'no command, nothing taken');
  assert.equal(claudeEnabled(resolveProviderOptions({ binary: '/bin/aidrian' }, true, null)), false, 'off unless asked for');
});

test('saved provider visibility overrides CLI defaults for totals, pins and limit reads', async () => {
  const reply = { type: 'assistant', model: { providerID: 'example' }, cost: 1 };
  const sessions = { root: () => 'root', get: () => ({}), message: { list: () => [reply] } };
  const resolve = providers => {
    const cli = { providerUsage: { enabled: !providers, alwaysShowProviders: ['pinned'] } };
    return resolveProviderOptions(cli, preferences(cli, { providers }).providers, null);
  };
  const enabled = resolve(true);
  assert.deepEqual(sessionUsage(sessions, 'root', enabled, false), [
    { id: 'example', tokens: null, cost: 1 }, { id: 'pinned' },
  ]);
  let requests = 0;
  const go = async () => { requests++; };
  const { signal } = new AbortController();
  await subscriptions(enabled, go, signal, []);
  assert.equal(requests, 1);
  const disabled = resolve(false);
  assert.deepEqual(sessionUsage(null, 'root', disabled, false), []);
  assert.deepEqual(providerUsage([reply], disabled), []);
  assert.deepEqual(await subscriptions(disabled, go, signal, []), []);
  assert.equal(requests, 1);
  // No provider lookup, even for previously active Codex and Claude sources.
  const ids = { includes: () => assert.fail('unexpected source lookup') };
  assert.deepEqual(await subscriptions({ ...disabled, codexLimits: true, shareLimits: true }, go, signal, ids), []);
});

test('Go limits load before any usage and can be turned off', async () => {
  const resetsAt = Date.now() + 3600000;
  let requests = 0;
  const go = async () => {
    requests++;
    return { weekly: { percent: 42, resetsAt } };
  };
  const { signal } = new AbortController();
  const result = await subscriptions({}, go, signal, []);
  assert.deepEqual(result.map(group => [group.id, ...group.limits.map(window => window.kind)]), [['opencode-go', 'seven_day']]);
  assert.deepEqual(await subscriptions({ goLimits: false }, go, signal, []), []);
  assert.equal(requests, 1);
  assert.deepEqual(providerUsage([], { codexLimits: true }).map(row => row.id), ['openai']);
  assert.deepEqual(providerUsage([], { codexBinary: '/bin/codex', codexLimits: false, goLimits: false, alwaysShowProviders: true }), []);
});
