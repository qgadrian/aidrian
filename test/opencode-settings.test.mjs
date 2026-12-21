import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { configure, preferences, parseField, openSession, confirmSession } from '../plugins/aidrian-opencode-mod/settings.mjs';
import { providerUsage, sessionUsage, subscriptions } from '../plugins/aidrian-opencode-mod/subscriptions.mjs';
import { nativeName } from '../plugins/aidrian/opencode/orchestration.mjs';

test('only navigate after confirming stored child assignments', async () => {
  const plan = { agent: 'aidrian-coordinator', model: { providerID: 'p', id: 'm' },
    metadata: { aidrianModels: { 'aidrian-explorer': { model: 'p/m' } } } };
  const routes = [];
  const session = { create: async () => ({ id: 'new' }), get: async () => ({ ...plan, metadata: {} }) };
  const context = { client: { session }, ui: { router: { navigate: route => routes.push(route) } } };
  await assert.rejects(openSession(context, plan), /specialist models/);
  assert.deepEqual(routes, []);
  const location = { directory: process.cwd() };
  session.get = async () => ({ ...structuredClone(plan), id: 'new', location: { directory: '/other' } });
  await assert.rejects(openSession(context, plan, location), /project/);
  assert.deepEqual(routes, []);
  session.get = async () => ({ ...structuredClone(plan), id: 'new', location });
  await openSession(context, plan, location);
  assert.equal(routes[0].sessionID, 'new');
});

test('switching terminal projects during confirmation prevents creation', async () => {
  const location = { directory: process.cwd() };
  let created = false;
  const context = {
    location,
    ui: { dialog: { confirm: async () => { location.directory = '/other'; return true; } } },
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
  await run('prs', 'seconds', '20', 'save');
  await run('prs', 'cancel');
  assert.deepEqual(saved, { prs: false, seconds: 20 });
  assert.equal(preferences(options, saved).providers, false);
  await run('reset', 'save');
  assert.deepEqual(saved, {});
  assert.equal(preferences(options, saved).ticketPrefixes, 'ENG');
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
  assert.deepEqual(sessionUsage(sessions, 'child', {}, true), [{ id: 'deepseek', cost: 3, tokens: 0 }]);
});

test('OpenCode default readback matches an omitted variant', () => {
  const ref = { providerID: 'local', id: 'probe' };
  assert.equal(nativeName(ref), nativeName({ ...ref, variant: 'default' }));
  assert.notEqual(nativeName(ref), nativeName({ ...ref, variant: 'low' }));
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
