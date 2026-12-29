import '../scripts/test-state.mjs';
import test, { after, before } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { applyToSession, openRoot, sameChoices } from '../plugins/aidrian-opencode-mod/session-profile.mjs';
import { settings } from '../plugins/aidrian-opencode-mod/settings.mjs';
import { applyChoices, coordinator, emptyRoles, inspectRoles, nativeRoles, profileVersion } from '../plugins/aidrian/opencode/orchestration.mjs';

// Each case runs the command it means by its own identifier, so a command added beside it moves nothing here.
function command(context, id) {
  const found = settings(context).commands.find(entry => entry.id === id);
  assert.ok(found, `${id} is not a registered command`);
  return found;
}
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { projectId } from '../plugins/aidrian/lib/project.mjs';

// The serial picker cases share a default project. settings captures cwd and its real
// project helper inherits the terminal environment, including for the identity read.
const original = { cwd: process.cwd(), env: process.env };
const home = mkdtempSync(join(realpathSync(tmpdir()), 'session-profile-'));
const directory = join(home, 'project');
after(() => {
  process.env = original.env;
  process.chdir(original.cwd);
  rmSync(home, { recursive: true, force: true });
});
before(() => {
  mkdirSync(join(directory, '.aidrian'), { recursive: true });
  writeFileSync(join(directory, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  process.env = { PATH: original.env.PATH, HOME: home, TMPDIR: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: home };
  process.chdir(directory);
  assert.equal(process.cwd(), directory);
});

const worker = 'aidrian-harness-mechanic';
const astra = { providerID: 'openai', id: 'gpt-6.3-astra', variants: ['low', 'medium', 'high'].map(id => ({ id })) };
const plan = {
  agent: coordinator, model: { providerID: 'openai', id: 'gpt-6.3-astra', variant: 'low' },
  metadata: { coordinatorProfile: 'openai', aidrianModels: { [worker]: { model: 'openai/gpt-6.3-astra', effort: 'medium' } } },
};

function fixture({ metadata, consent = true, during = () => {}, prompt, ...extra } = {}) {
  const stored = {
    id: 'ses_open', agent: 'build', model: { providerID: 'local', id: 'old' }, location: { directory }, metadata, ...extra,
  };
  const state = { stored, status: 'idle', route: { type: 'session', sessionID: 'ses_open' }, calls: [], alerts: [], confirms: [], toasts: [] };
  const write = (name, change) => async input => {
    assert.equal(input.sessionID, 'ses_open');
    state.calls.push(name);
    if (state.fail === name) throw new Error('offline');
    change(input);
  };
  state.context = {
    location: { directory },
    client: { session: {
      get: async () => structuredClone(stored),
      create: () => assert.fail('no session may be created'),
      switchAgent: write('agent', ({ agent }) => { stored.agent = agent; }),
      switchModel: write('model', ({ model }) => { stored.model = model; }),
      update: write('metadata', input => {
        assert.deepEqual(Object.keys(input).sort(), ['metadata', 'sessionID']);
        stored.metadata = input.metadata;
      }),
    } },
    data: { session: { root: id => id, get: id => id === stored.id ? stored : undefined, status: () => state.status } },
    ui: {
      toast: { show: value => state.toasts.push(value.message) },
      router: { current: () => state.route, navigate: () => assert.fail('the session stays open') },
      model: { current: () => {
        const { providerID, id, variant } = prompt ?? stored.model;
        return { providerID, modelID: id, variant };
      } },
      dialog: {
        confirm: async value => { state.confirms.push(value); during(state); return consent; },
        alert: async value => { state.alerts.push(value); },
      },
    },
  };
  state.apply = (checkPins = () => {}) => applyToSession(state.context, plan, { id: 'ses_open', directory, name: 'openai', checkPins });
  // The assignments-only apply, whose plan carries a routing record and neither an agent nor a model.
  state.routedApply = (routed = routedPlan(), name = 'openai') =>
    applyToSession(state.context, routed, { id: 'ses_open', directory, name, checkPins() {} });
  return state;
}

test('applying replaces the old choices, keeps foreign metadata and labels the session last', async () => {
  const state = fixture({ metadata: { other: 1, coordinatorProfile: 'old', aidrianNativeModels: { translator: {} }, aidrianEfforts: { a: 1 }, modelAlternatives: { b: 2 } } });
  await state.apply();
  assert.deepEqual(state.calls, ['agent', 'model', 'metadata']);
  assert.deepEqual(state.stored.metadata, { other: 1, ...plan.metadata, coordinatorProfileApplied: true });
  assert.equal(state.stored.agent, coordinator);
  assert.deepEqual(state.stored.model, plan.model);
  assert.match(state.confirms[0].message, /Agent: build → aidrian-coordinator/u);
  assert.match(state.confirms[0].message, /^harness-mechanic  openai\/gpt-6\.3-astra  medium$/mu);
  assert.match(state.confirms[0].message, /cost more[^]*sent to openai/u);
  assert.deepEqual(state.toasts, ['Profile openai applied to this session. Check that the prompt shows aidrian-coordinator.']);
  assert.deepEqual(state.alerts, []);
});

test('the confirmation warns only about what changes', async () => {
  const state = fixture({ agent: coordinator, model: plan.model });
  await state.apply();
  assert.doesNotMatch(state.confirms[0].message, /Agent:|cost more|sent to/u);
});

test('nothing is written without consent or once the session, its state or the assignments changed', async () => {
  for (const consent of [false, null, 'true']) {
    const declined = fixture({ consent });
    await declined.apply();
    assert.deepEqual(declined.calls, []);
  }
  for (const during of [s => { s.status = 'running'; }, s => { s.route = { type: 'home' }; }, s => { s.changed = true; }]) {
    const state = fixture({ during });
    await assert.rejects(state.apply(() => { if (state.changed) throw new Error('changed'); }));
    assert.deepEqual(state.calls, []);
  }
});

test('metadata another plugin writes during the switch is kept', async () => {
  const state = fixture({ metadata: { other: 1 } });
  const { session } = state.context.client;
  const { switchModel } = session;
  session.switchModel = async input => {
    await switchModel(input);
    state.stored.metadata = { other: 2, late: true };
  };
  await state.apply();
  assert.deepEqual(state.stored.metadata, { other: 2, late: true, ...plan.metadata, coordinatorProfileApplied: true });
});

test('a failed write reports a partial application', async () => {
  for (const step of ['agent', 'model', 'metadata']) {
    const state = fixture();
    state.fail = step;
    await assert.rejects(state.apply(), /partly applied/u);
    assert.equal(state.stored.metadata, undefined);
  }
  // Clearing a record stores no key, so against a failed read every comparison holds vacuously: the routed path has
  // to require that read rather than report success and take the agent off nothing. This path switched neither an
  // agent nor a model, so its message names neither and says instead what became of the record.
  const clear = { metadata: { aidrianRouting: {} } };
  const state = fixture({ metadata: { aidrianRouting: recorded } });
  state.fail = 'metadata';
  await assert.rejects(state.routedApply(clear), error => {
    assert.match(error.message, /the write went out and did not answer/u);
    assert.doesNotMatch(error.message, /check the agent and model|partly applied/u);
    return true;
  });
  assert.deepEqual(state.stored.metadata, { aidrianRouting: recorded }, 'the refused write changed nothing');
  assert.deepEqual(state.toasts, []);
  // The same hole through its other door: the write lands and the read after it fails.
  const late = fixture({ metadata: { aidrianRouting: recorded } });
  const read = late.context.client.session.get;
  let reads = 0;
  late.context.client.session.get = async input => {
    if (++reads === 3) throw new Error('offline');
    return read(input);
  };
  await assert.rejects(late.routedApply(clear), error => {
    assert.match(error.message, /may be only partly recorded/u);
    assert.doesNotMatch(error.message, /check the agent and model|partly applied/u);
    return true;
  });
  assert.deepEqual(late.stored.metadata, {}, 'the write landed, but the apply cannot prove it');
  assert.deepEqual(late.toasts, []);
});

test('an unsent prompt selection that would replace the profile is reported', async () => {
  const state = fixture({ prompt: { providerID: 'local', id: 'draft' } });
  await state.apply();
  assert.deepEqual(state.toasts, []);
  assert.match(state.alerts[0].message, /Select aidrian-coordinator and openai\/gpt-6\.3-astra#low/u);
});

test('only a root session of the terminal project on screen qualifies', () => {
  assert.equal(openRoot(fixture().context, directory), 'ses_open');
  assert.equal(openRoot(fixture({ parentID: 'ses_parent' }).context, directory), undefined);
  assert.equal(openRoot(fixture({ location: { directory: '/other' } }).context, directory), undefined);
  const home = fixture();
  home.route = { type: 'home' };
  assert.equal(openRoot(home.context, directory), undefined);
});

test('coordinator instruction drift stops before native selection with a managed sync preview', async () => {
  const catalog = readCatalog();
  const primary = { ...catalog['aidrian-orchestrator'], id: coordinator, mode: 'primary' };
  const state = fixture();
  const picker = menu(state, { projects: {}, cockpit: {} }, ['start']);
  const profile = inspectRoles([{ ...primary, system: `${primary.system}\nOlder revision` }, { ...catalog[worker], id: worker }], catalog);
  state.context.client.rpc = () => ({ inspect: () => ({ directory, ...profile }) });
  await picker.run();
  const { message } = state.alerts[0];
  assert.match(message, /aidrian-coordinator.*instructions/iu);
  assert.match(message, /opencode-agent-setup\.mjs sync --managed/u);
  assert.doesNotMatch(message, /--review-team/u);
  assert.doesNotMatch(message, /bridge|--apply|Older revision/u);
  assert.equal(picker.menus.length, 1);
  assert.deepEqual(state.calls, []);
});

function menu(state, saved, keys, candidates, agents = [], version = profileVersion) {
  const menus = [];
  Object.assign(state.context, {
    storage: { store: () => [saved, async fn => fn(saved)] },
  });
  state.context.data.location = { model: { sync: async () => {}, list: () => [astra] } };
  state.context.client.rpc = () => ({ inspect: async (_, { location }) => {
    assert.equal(location.directory, directory);
    return {
      directory, profileVersion: version, adaptiveModels: true, candidates, nativeRoles: nativeRoles(agents, readCatalog()), emptyRoles: emptyRoles(agents, readCatalog()), roles: [{ id: coordinator }, { id: worker }],
    };
  } });
  state.context.ui.dialog.select = async value => { menus.push(value); return keys.shift(); };
  state.context.ui.dialog.prompt = async () => keys.shift();
  return { menus, run: () => command(state.context, 'aidrian.settings').run() };
}

test('named profiles reject mismatched servers and replace earlier consent on a compatible server', async () => {
  const saved = { projects: {}, cockpit: {} };
  const previous = { coordinatorProfile: 'openai-low', aidrianFutureModels: { 'aidrian-explorer': { model: 'local/old' } },
    aidrianNativeModels: { translator: { model: 'local/old' } } };
  for (const version of [1, 2, 3, 4, 6]) {
    const state = fixture({ metadata: structuredClone(previous) });
    await menu(state, saved, ['profiles', 'openai', 'session'], [], [], version).run();
    assert.match(state.alerts[0].message, /Update the Aidrian server plugin/u);
    assert.deepEqual(state.calls, []);
    assert.deepEqual(state.stored.metadata, previous);
  }
  const state = fixture({ metadata: previous });
  await menu(state, saved, ['profiles', 'openai', 'session'], ['aidrian-architect']).run();
  assert.deepEqual(state.stored.metadata.aidrianFutureModels, {
    'aidrian-architect': { model: 'openai/gpt-6.3-astra', effort: 'high' },
  });
  assert.equal(state.stored.metadata.aidrianNativeModels, undefined);
});

test('inheritance stays available on a protocol 2 bridge', async () => {
  const state = fixture({ model: plan.model, metadata: { ...plan.metadata, aidrianNativeModels: { translator: {} } } });
  await menu(state, { projects: {}, cockpit: {} }, ['profiles', 'inherit', 'session'], [], [], 2).run();
  assert.deepEqual(state.stored.metadata, { aidrianModels: {} });
});

test('unavailable session authorization stops only readable fresh coordinator calls to custom IDs', async () => {
  const event = { tool: 'subagent', agent: coordinator, sessionID: 'ses_root', input: { agent: 'translator' } };
  const catalog = readCatalog();
  for (const get of [async () => undefined, async () => { throw new Error('offline'); }]) {
    const ctx = { session: { get } };
    await assert.rejects(applyChoices(ctx, event, catalog), /session authorization/u);
    for (const other of [null, {}, { ...event, input: {} }, { ...event, sessionID: undefined }, { ...event, agent: 'build' },
      { ...event, input: { ...event.input, sessionID: 'ses_child' } }, ...[worker, 'main', 'general', 'explore', 'architect'].map(agent => ({ ...event, input: { agent } }))]) {
      await applyChoices(ctx, other, catalog);
    }
  }
  for (const session of [{ agent: coordinator }, { ...plan, parentID: 'ses_parent' }]) {
    await applyChoices({ session: { get: async () => session } }, event, catalog);
    assert.deepEqual(event.input, { agent: 'translator' });
  }
});

const runner = 'aidrian-e2e-runner';
const confirmed = { coordinatorProfile: 'openai', aidrianModels: plan.metadata.aidrianModels };
// What the saved default openai records for this fixture's one inspected specialist, and the plan that writes it.
const recorded = { profile: 'openai', models: plan.metadata.aidrianModels };
const routedPlan = (models = recorded.models, profile = recorded.profile) =>
  ({ metadata: { aidrianRouting: { profile, models } } });
const routing = {
  profile: 'openai',
  models: {
    [worker]: { model: 'openai/gpt-6.3-astra', effort: 'high' },
    [runner]: { model: 'openai/gpt-6.3-astra' },
    [coordinator]: { model: 'openai/gpt-6.3-astra' },
    'aidrian-absent-role': { model: 'openai/gpt-6.3-astra' },
    translator: { model: 'openai/gpt-6.3-astra' },
  },
};
const build = (metadata, extra = {}) => ({ id: 'ses_open', agent: 'build', location: { directory }, metadata, ...extra });
// One catalog read for every routing row: each call reads the 31 generated definitions.
const packaged = readCatalog();
const dispatched = async (context, caller, input) => {
  const event = { tool: 'subagent', agent: caller, sessionID: 'ses_open', input };
  await applyChoices(context, event, packaged);
  return event.input;
};

test('a non-coordinator root routes the packaged specialists its routing record lists', async () => {
  const context = { location: { directory }, session: { get: async () => build({ aidrianRouting: routing }) },
    agent: { list: async () => assert.fail('routing reads no agent list') } };
  const route = input => dispatched(context, 'build', input);
  assert.deepEqual(await route({ agent: worker }), { agent: worker, model: 'openai/gpt-6.3-astra#high' });
  // The digit-bearing packaged id the native-inheritance pattern rejects routes from the record.
  assert.deepEqual(await route({ agent: runner }), { agent: runner, model: 'openai/gpt-6.3-astra' });
  for (const input of [{ agent: coordinator }, { agent: 'aidrian-absent-role' }, { agent: 'translator' },
    { agent: 'main' }, { agent: 'aidrian-architect' }, { agent: worker, model: 'other/model' },
    { agent: worker, sessionID: 'ses_child' }, { sessionID: 'ses_child', prompt: 'correct' }]) {
    assert.deepEqual(await route({ ...input }), input, JSON.stringify(input));
  }
});

test('a non-coordinator root without a usable routing record leaves the dispatch intact', async () => {
  for (const metadata of [undefined, {}, confirmed, { ...confirmed, aidrianRouting: null }, { aidrianRouting: 42 },
    { aidrianRouting: { profile: 'openai' } }, { aidrianRouting: { models: null } }, { aidrianRouting: { models: 42 } },
    { aidrianRouting: { models: [{ model: 'openai/gpt-6.3-astra' }] } },
    { aidrianRouting: { models: { [worker]: 'openai/gpt-6.3-astra' } } },
    { aidrianRouting: { models: { [worker]: null } } },
    { aidrianRouting: { models: { [worker]: { model: 'no-slash' } } } },
    { aidrianRouting: { models: { [worker]: { model: 'openai/gpt-6.3-astra', effort: 'two words' } } } }]) {
    const context = { location: { directory }, session: { get: async () => build(metadata) } };
    assert.deepEqual(await dispatched(context, 'build', { agent: worker }), { agent: worker },
      JSON.stringify(metadata ?? null));
  }
});

test('the calling agent and the root agent decide routing together, and a parent excludes every pair', async () => {
  const records = { routing: { aidrianRouting: routing }, confirmed,
    both: { ...confirmed, aidrianRouting: routing }, none: undefined };
  const call = async (caller, agent, metadata, extra) => {
    const session = { ...build(metadata, extra), agent };
    return dispatched({ location: { directory }, session: { get: async () => session } }, caller, { agent: worker });
  };
  for (const [name, metadata] of Object.entries(records)) {
    // Neither half decides alone: a mismatched pair comes back untouched and refuses nothing.
    for (const [caller, agent] of [[coordinator, 'build'], ['build', coordinator]]) {
      assert.deepEqual(await call(caller, agent, metadata), { agent: worker }, `${caller} on ${agent}: ${name}`);
    }
    for (const caller of [coordinator, 'build']) {
      for (const agent of [coordinator, 'build']) {
        assert.deepEqual(await call(caller, agent, metadata, { parentID: 'ses_parent' }), { agent: worker },
          `${caller} inside a child ${agent}: ${name}`);
      }
    }
  }
  // A coordinator root reads its own confirmed choices, never the routing record beside them.
  assert.deepEqual(await call(coordinator, coordinator, records.both), { agent: worker, model: 'openai/gpt-6.3-astra#medium' });
  assert.deepEqual(await call('build', 'build', records.both), { agent: worker, model: 'openai/gpt-6.3-astra#high' });
  // A hook never breaks a session: with no catalog to bind it to, the gate refuses nothing and routes nothing.
  const context = { location: { directory }, session: { get: async () => build({ aidrianRouting: routing }) } };
  const bare = { tool: 'subagent', agent: 'build', sessionID: 'ses_open', input: { agent: worker } };
  await applyChoices(context, bare);
  assert.deepEqual(bare.input, { agent: worker });
});

test('the picker preserves digit-leading and long native choices only in session consent', async () => {
  const ids = ['2nd-reader', 'reader-'.padEnd(81, 'a'), 'local_role'];
  const agents = ids.map(id => ({ id, mode: 'subagent', hidden: false, permissions: [], system: 'Read.' }));
  const state = fixture();
  const saved = { projects: {}, cockpit: {} };
  const picker = menu(state, saved, ['profiles', 'openai', 'session', ...ids, ':review'], [], agents);
  await picker.run();
  assert.deepEqual(state.alerts, []);
  assert.deepEqual(saved, { projects: {}, cockpit: {} });
  const stored = JSON.parse(JSON.stringify(state.stored));
  assert.deepEqual(Object.keys(stored.metadata.aidrianNativeModels), ids);
  const ctx = { location: { directory }, session: { get: async () => stored }, agent: { list: async () => ({ data: agents }) } };
  const catalog = readCatalog();
  for (const agent of ids) {
    const event = { agent: coordinator, tool: 'subagent', sessionID: stored.id, input: { agent } };
    await applyChoices(ctx, event, catalog);
    assert.deepEqual(event.input, { agent, model: 'openai/gpt-6.3-astra#medium' });
    delete stored.metadata.aidrianNativeModels[agent];
    await assert.rejects(applyChoices(ctx, event, catalog), /missing role/u);
  }
});

test('only selected native definitions get fixed direct calls in the confirmed directory', async () => {
  const permissions = [{ action: '*', resource: '*', effect: 'allow' }, { action: 'edit', resource: 'private-path', effect: 'deny' }];
  const role = { id: 'translator', mode: 'subagent', hidden: false, permissions, system: 'private-system',
    request: { headers: { authorization: 'private-key' } } };
  const agents = [role, ...['convention-scout', 'unused', 'main', 'general', 'explore', 'aidrian-other', 'architect', 'duplicate', 'duplicate']
    .map(id => ({ ...role, id })), { ...role, id: 'primary', mode: 'all' }, { ...role, id: 'disabled', disabled: true },
    { ...role, id: 'hidden', hidden: true }, { ...role, id: 'conflict', model: { providerID: 'local', id: 'other' } }];
  const state = fixture();
  const saved = { projects: {}, cockpit: {} };
  const { menus, run } = menu(state, saved, ['profiles', 'openai', 'session', role.id, 'convention-scout', ':review'], [], agents);
  await run();
  assert.deepEqual(state.alerts, []);
  assert.deepEqual(menus.at(-1).options.map(o => o.value), [':review', role.id, 'convention-scout', 'unused']);
  assert.match(state.confirms.at(-1).message, /translator, convention-scout: openai\/gpt-6.3-astra#medium · allow \* → deny edit \(scoped\)/u);
  const { metadata } = state.stored;
  assert.doesNotMatch(JSON.stringify([nativeRoles(agents, readCatalog()), menus, state.confirms, metadata]), /private-|authorization/u);
  assert.deepEqual(saved, { projects: {}, cockpit: {} });
  assert.equal(sameChoices(metadata, { ...metadata, aidrianNativeModels: undefined }), false);
  let data = agents;
  const ctx = { ...state.context.client, location: { directory }, agent: { list: async () => ({ data }) } };
  async function call(input = { agent: role.id }) {
    const event = { agent: coordinator, tool: 'subagent', input };
    await applyChoices(ctx, event, readCatalog());
    return event.input.model;
  }
  assert.equal(await call(), 'openai/gpt-6.3-astra#medium');
  const child = { id: 'ses_child', parentID: state.stored.id, agent: role.id, location: { directory } };
  const catalog = readCatalog();
  async function resume(fields = {}, target = child) {
    const input = Object.freeze({ sessionID: child.id, prompt: 'correct', ...fields });
    const event = { agent: coordinator, tool: 'subagent', sessionID: state.stored.id, input };
    const get = async ({ sessionID }) => {
      if (sessionID === state.stored.id) return state.stored;
      assert.equal(sessionID, child.id);
      if (target === null) throw new Error('offline');
      return target;
    };
    await applyChoices({ ...ctx, session: { get } }, event, catalog);
    assert.equal(event.input, input);
  }
  await resume();
  await resume({ agent: role.id, model: 'openai/gpt-6.3-astra#medium' });
  await resume({ agent: worker }, { ...child, agent: worker });
  await assert.rejects(resume({ model: 'other/model' }), /differs/u);
  await assert.rejects(resume({ agent: worker }), /direct child/u);
  await assert.rejects(resume({}, null), /offline/u);
  await assert.rejects(resume({}, { ...child, agent: 'unused' }), /missing/u);
  for (const change of [{ id: 'wrong' }, { parentID: 'other' }, { location: { directory: 'other' } },
    { fork: {} }, { agent: undefined }]) {
    await assert.rejects(resume({}, { ...child, ...change }), /direct child/u);
  }
  const fork = fixture({ agent: coordinator, fork: { sessionID: 'ses_original' }, metadata: structuredClone(metadata) });
  const dispatch = () => applyChoices(fork.context.client, { agent: coordinator, tool: 'subagent', input: { agent: role.id } }, readCatalog());
  await assert.rejects(dispatch(), /on forks.*new orchestrator session/u);
  const picker = menu(fork, saved, ['profiles', 'openai', 'session'], [], agents);
  await picker.run();
  assert.equal(picker.menus.some(menu => menu.title.includes('Optional native')), false);
  assert.match(fork.confirms.at(-1).message, /unavailable under named profiles on forks/u);
  assert.equal(fork.stored.metadata.aidrianNativeModels, undefined);
  await assert.rejects(dispatch(), /on forks.*new orchestrator session/u);
  await assert.rejects(call({ agent: 'unused' }), /missing role/u);
  await assert.rejects(call({ agent: role.id, model: 'openai/gpt-6.3-astra#high' }), /differs/u);
  for (data of [[], [role, role], [{ ...role, system: 'changed' }], [{ ...role, permissions: permissions.toReversed() }],
    [{ ...role, permissions: [permissions[0], { ...permissions[1], resource: 'other' }] }],
    [{ ...role, request: {} }], [{ ...role, hidden: true }], [{ ...role, steps: 1 }]]) {
    await assert.rejects(call(), /missing role/u);
    await assert.rejects(resume(), /changed native profile/u);
  }
  data = agents;
  state.stored.location.directory = ctx.location.directory = 'another';
  await assert.rejects(call(), /missing role/u);
  state.stored.location.directory = ctx.location.directory = directory;
  metadata.aidrianNativeModels.translator.effort = 'high';
  await assert.rejects(call(), /missing role/u);
  assert.equal(await call({ agent: role.id, sessionID: 'resume' }), undefined);
});

test('a conflicting terminal pin stops the picker before consent or a session write', async () => {
  const state = fixture();
  const pin = { providerID: 'other', id: astra.id, variant: 'low' };
  const saved = { projects: { [directory]: { [worker]: pin } }, cockpit: {} };
  const before = structuredClone(saved);
  await menu(state, saved, ['profiles', 'openai', 'session']).run();
  assert.match(state.alerts[0].message, /aidrian-harness-mechanic: other is outside profile openai/u);
  assert.deepEqual(state.confirms, []);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(saved, before);
});

// The menu that offers the apply and the status row above it read the same two halves, so neither can name a profile
// the other denies. Its own shape stays the bare name, with the routed root's note after it.
test('the picker names the profile that governs the open root and says when it governs only its agents', async () => {
  const record = { aidrianRouting: { profile: 'openai-low', models: {} } };
  for (const [extra, label] of [
    [{ agent: 'build', metadata: record }, 'openai-low · subagents'],
    [{ agent: coordinator, metadata: { coordinatorProfile: 'openai-low' } }, 'openai-low'],
    [{ agent: 'build', metadata: { ...plan.metadata, coordinatorProfileApplied: true } }, 'no named profile'],
    [{ agent: coordinator, metadata: record }, 'no named profile'],
  ]) {
    const state = fixture(extra);
    const { menus, run } = menu(state, { projects: {}, cockpit: {} }, ['profiles']);
    await run();
    assert.ok(menus[1].title.endsWith(` · This session: ${label}`), menus[1].title);
    assert.deepEqual(state.calls, []);
  }
});

test('the picker shows unavailable routes and child root profiles without offering assignment', async () => {
  const state = fixture({ agent: coordinator, metadata: { coordinatorProfile: 'none' } });
  const sessions = state.context.data.session;
  const child = { id: 'ses_child', parentID: state.stored.id, location: { directory } };
  sessions.root = id => id === child.id ? child.parentID : id;
  sessions.get = id => [child, state.stored].find(session => session.id === id);
  for (const [id, label] of [['ses_missing', '(unavailable)'], [child.id, 'none']]) {
    state.route.sessionID = id;
    const { menus, run } = menu(state, { projects: {}, cockpit: {} }, ['profiles', 'openai']);
    await run();
    assert.ok(menus[1].title.endsWith(` · This session: ${label}`), menus[1].title);
    assert.equal(menus.at(-1).options[0].title, 'Start one session');
  }
});

test('the picker applies a profile to the open session and leaves the defaults alone', async () => {
  const state = fixture();
  const saved = { projects: {}, cockpit: {}, personal: 'openai-low' };
  const { menus, run } = menu(state, saved, ['profiles', 'openai', 'session']);
  await run();
  assert.equal(menus[1].title, 'Model profiles · Default: openai-low · This session: no named profile');
  assert.deepEqual(state.alerts, []);
  assert.equal(menus.at(-1).options[0].title, 'Apply to this session');
  assert.equal(state.stored.metadata.coordinatorProfile, 'openai');
  assert.deepEqual(state.stored.metadata.aidrianModels[worker], plan.metadata.aidrianModels[worker]);
  assert.match(state.confirms.at(-1).message, /^Product quorum incomplete.*aidrian-code-reviewer.*aidrian-architect/u);
  assert.match(state.confirms.at(-1).message, /Only listed specialists/u);
  assert.doesNotMatch(state.confirms.at(-1).message, /not listed use/u);
  assert.deepEqual(saved, { projects: {}, cockpit: {}, personal: 'openai-low' });
});

// Criterion 17, the busy root: the scope menu still offers the working session, and the whole
// preview runs before the refusal, so the message the operator sees is the generic settings alert.
// Only the status differs from the idle case above, which writes.
test('a root already working when the picker opens is refused after the preview and written to nowhere', async () => {
  const state = fixture({ metadata: { other: 1 } });
  const saved = { projects: {}, cockpit: {}, personal: 'openai-low' };
  const before = structuredClone({ saved, session: state.stored });
  state.status = 'running';
  const { menus, run } = menu(state, saved, ['profiles', 'openai', 'session']);
  await run();
  assert.equal(menus.at(-1).options[0].title, 'Apply to this session');
  assert.deepEqual(state.confirms.map(({ title }) => title), ['Assignments · openai']);
  assert.deepEqual(state.alerts, [{ title: 'Aidrian settings', message:
    'This session is working. Apply the profile when it is idle.\nCheck the local bridge and orchestration profile.' }]);
  assert.deepEqual({ saved, session: state.stored }, before);
  assert.deepEqual({ calls: state.calls, toasts: state.toasts }, { calls: [], toasts: [] });
});

// Criterion 17, unsent selections: the prompt can hold a model that was never sent, and under
// native inheritance the fresh coordinator takes that one, not the model the open root is stored
// with. The live trial cannot separate the two, because there the picker shows the root's own model.
test('a fresh coordinator launches on the unsent prompt selection, not the open root model', async () => {
  const stored = { providerID: astra.providerID, id: astra.id, variant: 'low' };
  const picked = { providerID: astra.providerID, id: astra.id, variant: 'high' };
  const state = fixture({ agent: coordinator, model: stored, prompt: picked });
  const created = [];
  const { session } = state.context.client;
  session.create = async ({ agent, model, metadata, location }) => {
    created.push({ agent, model, metadata, directory: location.directory });
    return { id: 'ses_new', agent, model, metadata, location };
  };
  session.get = async ({ sessionID }) => sessionID === 'ses_new'
    ? { id: 'ses_new', ...created.at(-1), location: { directory } }
    : structuredClone(state.stored);
  state.context.ui.router.navigate = target => { state.route = target; };
  await menu(state, { projects: {}, cockpit: {} }, ['profiles', 'inherit', 'once']).run();
  assert.deepEqual(state.alerts, []);
  assert.deepEqual(created, [{ agent: coordinator, model: picked, metadata: { aidrianModels: {} }, directory }]);
  assert.deepEqual(state.route, { type: 'session', sessionID: 'ses_new' });
  assert.deepEqual(state.stored.model, stored);
  assert.deepEqual(state.calls, []);
});

test('new session warns before consent and leaves a limited setup intact', async () => {
  const state = fixture();
  const saved = { projects: {}, cockpit: {} };
  state.context.ui.dialog.confirm = async value => state.confirms.push(value) === 1;
  await menu(state, saved, ['profiles', 'openai', 'once'], ['aidrian-architect', 'aidrian-code-reviewer']).run();
  assert.deepEqual(state.alerts, []);
  assert.match(state.confirms[1].message, /^Product quorum incomplete.*aidrian-product-manager/u);
  assert.match(state.confirms[1].message, /openai\/gpt-6\.3-astra#high: aidrian-architect, aidrian-code-reviewer/u);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(saved, { projects: {}, cockpit: {} });
});

test('a limited coordinator can use a later packaged reviewer only while it matches the frozen confirmation', async () => {
  const catalog = readCatalog();
  const agent = id => ({ ...catalog[id], id });
  const id = 'aidrian-code-reviewer';
  const installed = [agent(worker), { ...agent('aidrian-architect'), hidden: true },
    { ...agent('aidrian-ux-specialist'), system: 'changed' }];
  const { candidates } = inspectRoles(installed, catalog);
  for (const role of installed) assert.ok(!candidates.includes(role.id));
  const state = fixture();
  const pin = { providerID: astra.providerID, id: astra.id, variant: 'low' };
  const pins = { [id]: pin, 'aidrian-product-manager': { ...pin, variant: 'unavailable' },
    'aidrian-ux-researcher': { ...pin, providerID: 'other' } };
  const saved = { projects: { [directory]: pins }, cockpit: {} };
  const picker = menu(state, saved, ['profiles', 'openai', 'session'], candidates);
  state.context.data.location.model.list = () => [astra, { ...astra, providerID: 'other' }];
  await picker.run();
  assert.deepEqual(state.alerts, []);
  const { metadata } = state.stored;
  assert.match(state.confirms.at(-1).message, /openai\/gpt-6\.3-astra#low: .*aidrian-code-reviewer/u);
  assert.equal(metadata.aidrianModels[id], undefined);
  assert.equal(metadata.aidrianFutureModels[id].effort, 'low');
  for (const excluded of ['aidrian-product-manager', 'aidrian-ux-researcher']) assert.equal(metadata.aidrianFutureModels[excluded], undefined);
  assert.ok(!sameChoices(metadata, { ...metadata, aidrianFutureModels: undefined }));
  pins[id] = { ...pin, variant: 'high' };
  let live = [];
  const context = { session: state.context.client.session, agent: { list: async () => ({ data: live }) } };
  const dispatch = async (input = {}) => {
    const event = { agent: coordinator, tool: 'subagent', input: { agent: id, ...input } };
    await applyChoices(context, event, catalog);
    return event.input.model;
  };
  await assert.rejects(dispatch(), /missing/u);
  live = undefined;
  await assert.rejects(dispatch(), /Cannot verify availability/u);
  live = [agent(id)];
  assert.equal(await dispatch(), 'openai/gpt-6.3-astra#low');
  live = [{ ...agent(id), model: pin }];
  assert.equal(await dispatch({ model: 'openai/gpt-6.3-astra#low' }), 'openai/gpt-6.3-astra#low');
  metadata.aidrianEfforts = { [id]: ['low', 'high'] };
  await assert.rejects(dispatch({ model: 'openai/gpt-6.3-astra#high' }), /differs/u);
  for (const change of [{ hidden: true }, { system: 'changed' }, { permissions: [] }, { model: pins[id] }]) {
    live = [{ ...agent(id), ...change }];
    await assert.rejects(dispatch(), /missing|conflicting/u);
  }
  live = [];
  await assert.rejects(dispatch(), /missing/u);
  assert.equal(await dispatch({ sessionID: 'resume' }), undefined);
  assert.equal(await dispatch({ agent: worker }), 'openai/gpt-6.3-astra#medium');
  state.stored.parentID = 'ses_parent';
  assert.equal(await dispatch(), undefined);
});

test('local inspection distinguishes missing packaged roles from a project witness in both profiles', async () => {
  // nearestFolder walks before Git bounds the search. Even a failed Git read must stop at this fixture.
  const parent = mkdtempSync(join(home, 'product-roles-'));
  mkdirSync(join(parent, '.aidrian'));
  writeFileSync(join(parent, '.aidrian/config.json'), JSON.stringify({ version: 1, quorum: { product: { witness: { agent: 'ancestor-witness' } } } }));
  const cwd = realpathSync(mkdtempSync(join(parent, 'child-')));
  // process-proof: the child checkout must exclude the ancestor project before it has settings of its own.
  execFileSync('git', ['init', '-q'], { cwd });
  const script = join(import.meta.dirname, '../plugins/aidrian-opencode-mod/project.mjs');
  // process-proof: the real helper must resolve default, packaged and custom witnesses from this separate cwd.
  const inspect = ids => JSON.parse(execFileSync(process.execPath, [script, JSON.stringify(ids.map(id => ({ id })))], { cwd }));
  const { identity, missingProductRoles: defaults, projectProductRoles } = inspect([]);
  assert.equal(identity, cwd);
  assert.deepEqual(projectProductRoles, []);
  assert.ok(defaults.includes('aidrian-ux-researcher'));
  assert.deepEqual(inspect(defaults).missingProductRoles, []);
  mkdirSync(join(cwd, '.aidrian'));
  writeFileSync(join(cwd, '.aidrian/config.json'), JSON.stringify({ version: 1, quorum: { product: { witness: { agent: 'explorer' } } } }));
  assert.deepEqual(inspect(defaults).missingProductRoles, ['aidrian-explorer']);
  writeFileSync(join(cwd, '.aidrian/config.json'), JSON.stringify({ version: 1, quorum: { product: { witness: { agent: 'local-witness' } } } }));
  const profile = inspect(defaults);
  assert.deepEqual(profile.missingProductRoles, []);
  assert.deepEqual(profile.projectProductRoles, ['local-witness']);
  for (const name of ['openai', 'inherit']) {
    const state = fixture({ consent: false });
    const metadata = name === 'inherit' ? { aidrianModels: {} } : plan.metadata;
    await applyToSession(state.context, { ...plan, metadata }, { id: 'ses_open', directory, name, profile, checkPins() {} });
    const { message } = state.confirms[0];
    assert.match(message, /project roles: local-witness/u);
    assert.doesNotMatch(message, /aidrian-local-witness|reapply|Missing roles/u);
    if (name === 'inherit') assert.match(message, /Availability unverified/u);
    else assert.match(message, /Not authorized: local-witness.*select explicitly/u);
    assert.deepEqual(state.calls, []);
  }
});

test('native inheritance clears an applied profile and keeps the model without another assignment', async () => {
  const model = { providerID: astra.providerID, id: astra.id, variant: 'high' };
  const state = fixture({ agent: coordinator, model, metadata: { other: 1, ...plan.metadata, aidrianNativeModels: { old: {} }, aidrianFutureModels: { old: {} }, coordinatorProfileApplied: true } });
  const { menus, run } = menu(state, { projects: {}, cockpit: {} }, ['profiles', 'inherit', 'session'], [], [], 1);
  await run();
  assert.deepEqual(state.alerts, []);
  assert.equal(menus[1].title, 'Model profiles · Default: Native inheritance · This session: openai');
  assert.deepEqual(state.stored.metadata, { other: 1, aidrianModels: {} });
  assert.match(state.confirms.at(-1).message, /not listed use the orchestrator model/u);
  assert.deepEqual(state.stored.model, model);
});

test('native inheritance keeps the session model over an unsent prompt choice', async () => {
  const model = { providerID: astra.providerID, id: astra.id, variant: 'high' };
  const state = fixture({ agent: coordinator, model, prompt: { ...model, variant: 'low' } });
  await menu(state, { projects: {}, cockpit: {} }, ['profiles', 'inherit', 'session']).run();
  assert.deepEqual(state.stored.model, model);
  assert.deepEqual(state.alerts.map(({ title }) => title), ['Check the prompt selection']);
});

// Every abandonment point is compared as one value: the stored defaults, the session and
// what the operator was told must all stay as they were, so a write anywhere fails the case.
test('an abandoned profile selection writes nothing and keeps the previous selection', async () => {
  const native = { id: 'translator', mode: 'subagent', hidden: false, permissions: [], system: 'Read.' };
  const abandoned = [
    { keys: ['profiles', 'openai-low', 'project'], consent: 'true', what: 'a non-boolean answer before a project default' },
    { keys: ['profiles', 'openai-low', 'personal'], consent: 1, what: 'a non-boolean answer before a personal default' },
    { keys: ['profiles', 'openai-low', undefined], what: 'the scope dismissed' },
    { keys: ['profiles', undefined], what: 'the profile list dismissed' },
    { keys: ['profiles', 'openai', 'session', undefined], agents: [native], what: 'the native picker dismissed' },
    { keys: ['profiles', 'openai', 'session', 'absent'], agents: [native], what: 'an unknown native role' },
  ];
  for (const { keys, consent = true, agents = [], what } of abandoned) {
    const metadata = { other: 1, ...plan.metadata, coordinatorProfileApplied: true };
    const state = fixture({ agent: coordinator, model: plan.model, metadata, consent });
    const saved = { projects: {}, cockpit: {}, personal: 'openai', selections: { [projectId({ root: directory })]: 'openai' } };
    const before = structuredClone({ saved, session: state.stored });
    await menu(state, saved, keys, [], agents).run();
    assert.deepEqual({ saved, session: state.stored }, before, what);
    assert.deepEqual({ calls: state.calls, toasts: state.toasts, alerts: state.alerts }, { calls: [], toasts: [], alerts: [] }, what);
  }
});

test('a custom role takes a profile only through its own confirmation', async () => {
  const role = { id: 'translator', mode: 'subagent', hidden: false, permissions: [], system: 'Read.' };
  const state = fixture();
  const picker = menu(state, { projects: {}, cockpit: {} }, ['profiles', 'openai', 'session', ':review'], [], [role]);
  await picker.run();
  assert.deepEqual(state.alerts, []);
  const asked = picker.menus.find(({ title }) => title === 'Optional native specialists · this session only');
  assert.deepEqual(asked.options.map(({ title }) => title), ['Review assignments (0 selected)', role.id]);
  assert.equal(state.stored.metadata.coordinatorProfile, 'openai');
  assert.equal(state.stored.metadata.aidrianNativeModels, undefined, 'no custom role is authorized unselected');
  const ctx = { location: { directory }, session: { get: async () => state.stored }, agent: { list: async () => ({ data: [role] }) } };
  const event = { agent: coordinator, tool: 'subagent', sessionID: state.stored.id, input: { agent: role.id } };
  await assert.rejects(applyChoices(ctx, event, readCatalog()), /missing role/u);
  assert.equal(event.input.model, undefined, 'an unconfirmed custom role never receives the profile model');
});

// Removal returns each role to the layer the profile replaced, here the terminal pin,
// and not to a bare default that would read the same as a profile with nothing assigned.
test('reapplying a profile repeats the first result, and removing it returns to the terminal pin', async () => {
  const pin = { providerID: astra.providerID, id: astra.id, variant: 'high' };
  const pinned = { [worker]: { model: 'openai/gpt-6.3-astra', effort: 'high' } };
  const saved = { projects: { [directory]: { [worker]: pin } }, cockpit: {} };
  const before = structuredClone(saved);
  const state = fixture({ metadata: { other: 1 } });
  const applied = async name => {
    state.calls = [];
    state.toasts = [];
    await menu(state, saved, ['profiles', name, 'session']).run();
    assert.deepEqual(state.alerts, []);
    const { agent, model, metadata } = state.stored;
    return structuredClone({ agent, model, metadata, calls: state.calls, toasts: state.toasts });
  };
  const first = await applied('openai');
  assert.deepEqual(first.metadata, { other: 1, coordinatorProfile: 'openai', aidrianModels: pinned, coordinatorProfileApplied: true });
  assert.deepEqual(first.toasts, ['Profile openai applied to this session. Check that the prompt shows aidrian-coordinator.']);
  assert.deepEqual(await applied('openai'), first, 'the second application repeats the first');
  const removed = await applied('inherit');
  assert.deepEqual(removed.metadata, { other: 1, aidrianModels: pinned });
  assert.deepEqual(removed.model, first.model, 'removal keeps the session model');
  assert.deepEqual(removed.toasts, ['Native inheritance applied to this session. Check that the prompt shows aidrian-coordinator.']);
  assert.deepEqual(saved, before, 'neither default changes');
});

test('saving a profile asks where to use it, and Not now only keeps it', async () => {
  for (const scope of ['later', undefined, 'session', 'project']) {
    const state = fixture();
    const saved = { projects: {}, cockpit: {} };
    const { menus, run } = menu(state, saved, ['profiles', 'manage', 'openai-low', 'trial', ':save', scope]);
    await run();
    assert.deepEqual(state.alerts, []);
    assert.equal(menus.at(-1).title, 'Saved trial. Use it now?');
    assert.ok(saved.profiles.trial);
    assert.equal(state.stored.metadata?.coordinatorProfile, scope === 'session' ? 'trial' : undefined);
    // process-proof: the saved default must use this fixture's repository identity, not a path or a checkout key.
    const expected = scope === 'project' ? { [projectId({ root: directory })]: 'trial' } : {};
    assert.deepEqual(saved.selections ?? {}, expected);
  }
});

test('an unreadable personal preference refuses instead of asking the host for the team model', async t => {
  const config = join(directory, '.aidrian/config.json');
  const local = join(directory, '.aidrian.local.json');
  const team = { model: 'openai/gpt-6.3-astra', effort: 'high' };
  const personal = { model: 'openai/gpt-6.3-astra', effort: 'low' };
  const pins = agents => ({ version: 1, models: { opencode: { agents } } });
  t.after(() => {
    writeFileSync(config, JSON.stringify({ version: 1 }));
    rmSync(local, { force: true });
  });
  writeFileSync(config, JSON.stringify(pins({ 'harness-mechanic': team })));
  // process-proof: the project helper must read both preference files from this checkout on every run.
  const applied = async () => {
    const state = fixture({ model: plan.model });
    await menu(state, { projects: {}, cockpit: {} }, ['profiles', 'inherit', 'session']).run();
    return state;
  };
  writeFileSync(local, JSON.stringify(pins({ 'harness-mechanic': personal })));
  const good = await applied();
  assert.deepEqual(good.alerts, []);
  assert.deepEqual(good.stored.metadata.aidrianModels[worker], personal);
  for (const content of [JSON.stringify(pins({ 'harness-mechanic': personal })).slice(0, -3), '']) {
    writeFileSync(local, content);
    const state = await applied();
    assert.match(state.alerts[0]?.message ?? '', /Cannot resolve project models/u,
      `an unreadable ${JSON.stringify(content)} must refuse`);
    assert.deepEqual(state.calls, []);
    assert.equal(state.stored.metadata, undefined);
    const event = { agent: coordinator, tool: 'subagent', sessionID: state.stored.id, input: { agent: worker } };
    await applyChoices({ session: { get: async () => state.stored } }, event, readCatalog());
    assert.equal(event.input.model, undefined, 'no dispatch may reach the team model after a failed read');
  }
});

test('a native role with an empty prompt is never offered, and a confirmed one that empties is refused by name', async () => {
  const role = { id: 'translator', mode: 'subagent', hidden: false, permissions: [], system: 'Read.' };
  const agents = [role, { ...role, id: 'reader', system: ' \n' }, { ...role, id: 'host-prompt', system: undefined }];
  const state = fixture();
  const picker = menu(state, { projects: {}, cockpit: {} }, ['profiles', 'openai', 'session', role.id, ':review'], [], agents);
  await picker.run();
  assert.deepEqual(picker.menus.at(-1).options.map(o => o.value), [':review', role.id, 'host-prompt']);
  assert.match(state.confirms.at(-1).message, /Not offered, empty prompt: reader\./u);
  let data = agents;
  const ctx = { location: { directory }, session: { get: async () => state.stored }, agent: { list: async () => ({ data }) } };
  const call = () => applyChoices(ctx, { agent: coordinator, tool: 'subagent', sessionID: state.stored.id, input: { agent: role.id } }, readCatalog());
  await call();
  data = [{ ...role, system: '' }];
  await assert.rejects(call(), /translator has an empty prompt/u);
});

// One palette command, **Aidrian: Apply default profile**, applies the saved default to the open root. The same
// context the picker needs, with the command taken by position rather than by searching its title.
// SHORTCUT: each case that runs it, like the picker cases above, races the real `localIdentity` (settings.mjs:348)
// and `inspect` (settings.mjs:112) against their own 5 s execFile deadlines, which no case here tests: a failure at
// about 5 s on a loaded machine is that deadline and not the behaviour asserted, which bends
// docs/test-processes.md#load-independent-deadlines. A test-visible timeout seam for those two reads, as
// test/fixtures/frozen-clock.mjs gives the hook deadlines, is the fix when someone takes it.
function defaultCommand(state, saved, { candidates = [], agents = [], version = profileVersion, data } = {}) {
  const { menus } = menu(state, saved, [], candidates, agents, version);
  Object.assign(state.context.data.location, data);
  return { menus, run: () => command(state.context, 'aidrian.profile.default').run() };
}

// The terminal's own data stores the command reads to resolve `default_agent` where the open root records no agent:
// the project's configuration documents and the agent list that must offer the name they resolve to. `list` yields the
// documents themselves, as the TUI's own `findLast` over the same store does, and nothing syncs the config store but
// this read. Each store is built separately so a case can give one of them a shape or a failure of its own.
const configStore = (list, sync = async () => {}) => ({ sync, list });
const agentStore = (ids = ['build', coordinator, 'release-captain']) => ({ list: () => ids.map(id => ({ id })) });
const configured = agent => ({ type: 'document', info: { default_agent: agent } });
const stores = (documents, ids) => ({ config: configStore(() => documents), agent: agentStore(ids) });

// The authorization keys a coordinator apply confirmed, which an assignments-only apply may touch none of.
const authorized = () => ({
  other: 1, ...structuredClone(confirmed), aidrianNativeModels: { translator: { model: 'local/old' } },
  aidrianFutureModels: { 'aidrian-architect': { model: 'local/old' } }, aidrianEfforts: { a: ['low', 'high'] },
  modelAlternatives: { b: 'local/other' }, coordinatorProfileApplied: true,
});

// The offer is the dispatch hook's own agent test (orchestration.mjs: `session.agent !== coordinator`), not an
// allowlist of Build and Plan, so a custom primary that routes is a primary the apply reaches.
test('the command records the saved default for the specialists any non-coordinator root spawns', async () => {
  for (const agent of ['build', 'release-captain']) {
    const before = authorized();
    const state = fixture({ agent, metadata: structuredClone(before) });
    const { menus, run } = defaultCommand(state, { projects: {}, cockpit: {}, personal: 'openai' });
    await run();
    assert.deepEqual(state.alerts, [], agent);
    assert.deepEqual(state.calls, ['metadata'], `${agent}: neither switchAgent nor switchModel runs`);
    assert.deepEqual(state.stored.metadata, { ...before, aidrianRouting: recorded }, agent);
    assert.equal(state.stored.agent, agent);
    assert.deepEqual(state.stored.model, { providerID: 'local', id: 'old' });
    assert.equal(menus.some(({ title }) => title?.includes('Optional native')), false, `${agent}: no native picker`);
    assert.deepEqual(state.toasts,
      [`Profile openai applied to the specialists this session spawns. It stays on ${agent} with its own model.`]);
  }
});

// A root started from the configured default agent records no agent at all, and the dispatch hook pairs the calling
// agent with that unset value (`applyChoices` in orchestration.mjs): under `"default_agent": "aidrian-coordinator"`
// the caller is the coordinator and the pair matches neither half, while under any other default the same root routes
// from a record. No cockpit API reads the prompt's agent, but a session that records none is running the configured
// default, which the terminal's config store exposes, so that default decides the branch. Resolving it the way the
// host does means the last document that defines it wins, which both rows here check from opposite orders.
// Where it is the coordinator, the switch the apply makes is what brings the saved default to such a root at all:
// before it the pair matches nothing, so no profile governs the root, and after it the restriction is live. That is
// the largest change this surface makes, and the confirmation names it before anything is written.
test('the command applies the saved default where the configured default agent is the coordinator', async () => {
  for (const agent of [null, undefined]) {
    const state = fixture({ agent, metadata: { other: 1, aidrianRouting: recorded } });
    const { run } = defaultCommand(state, { projects: {}, cockpit: {}, personal: 'openai' },
      { data: stores([configured('build'), configured(coordinator)]) });
    await run();
    assert.deepEqual(state.alerts, [], String(agent));
    assert.deepEqual(state.calls, ['agent', 'model', 'metadata'], String(agent));
    assert.deepEqual(state.stored.metadata, { other: 1, ...plan.metadata, coordinatorProfileApplied: true }, String(agent));
    assert.equal(state.stored.agent, coordinator, String(agent));
    assert.deepEqual(state.stored.model, plan.model, String(agent));
    const { message } = state.confirms.at(-1);
    assert.match(message, /Agent: default → aidrian-coordinator/u, String(agent));
    assert.match(message, /^Only listed specialists can receive new direct calls\.$/mu, String(agent));
    assert.deepEqual(state.toasts,
      ['Profile openai applied to this session. Check that the prompt shows aidrian-coordinator.'], String(agent));
  }
});

test('the command routes the saved default where the configured default agent is another primary', async () => {
  const before = authorized();
  const state = fixture({ agent: null, metadata: structuredClone(before) });
  const { menus, run } = defaultCommand(state, { projects: {}, cockpit: {}, personal: 'openai' },
    { data: stores([configured(coordinator), configured('build')]) });
  await run();
  assert.deepEqual(state.alerts, []);
  assert.deepEqual(state.calls, ['metadata'], 'neither switchAgent nor switchModel runs');
  assert.deepEqual(state.stored.metadata, { ...before, aidrianRouting: recorded });
  assert.equal(state.stored.agent, null, 'the root keeps the agent it had, which is none');
  assert.deepEqual(state.stored.model, { providerID: 'local', id: 'old' });
  assert.equal(menus.some(({ title }) => title?.includes('Optional native')), false, 'no native picker');
  assert.deepEqual(state.toasts,
    ['Profile openai applied to the specialists this session spawns. It stays on default with its own model.']);
});

// Every default this cannot settle by a test rather than an inference, each refusal naming the read that failed. A
// blank recorded agent belongs here too: it names no primary to route from and is not the absence that names the
// configured default, so it never reaches the assignments-only apply.
const unsettled = [
  { what: 'a blank agent', agent: '', data: stores([configured('build')]),
    read: /^This session records a blank agent rather than the name of one, so aidrian cannot tell/u },
  { what: 'no configuration store', data: { agent: agentStore() },
    read: /and the terminal exposes no project configuration, so aidrian cannot tell/u },
  ...[undefined, null, 42, 'documents', { data: 42 }].map(value => ({
    what: `a configuration read of ${JSON.stringify(value) ?? 'undefined'}`,
    data: { ...stores([]), config: configStore(() => value) },
    read: /the project configuration came back in a shape aidrian cannot read/u,
  })),
  { what: 'a configuration refresh that fails',
    data: { ...stores([]), config: configStore(() => [configured('build')], async () => { throw new Error('offline'); }) },
    read: /this project's configuration could not be read/u },
  { what: 'a configuration that defines no default agent',
    data: stores([{ type: 'file', info: { default_agent: 'build' } }, { type: 'document', info: { model: 'local/old' } }]),
    read: /no configuration document sets default_agent, so the host selects a primary of its own/u },
  { what: 'an unreadable agent list', data: { ...stores([configured('build')]), agent: { list: () => undefined } },
    read: /the agent list that would place build, the configured default agent, cannot be read/u },
  { what: 'a default the agent list does not offer', data: stores([configured('release-captain')], ['build', coordinator]),
    read: /this project offers no release-captain, the configured default agent/u },
];

test('the command refuses every default it cannot settle, and names the read that failed', async () => {
  for (const { what, agent = null, data, read } of unsettled) {
    const state = fixture({ agent, metadata: { other: 1, ...structuredClone(confirmed) } });
    const { menus, run } = defaultCommand(state, { projects: {}, cockpit: {}, personal: 'openai' }, { data });
    await run();
    assert.deepEqual(state.calls, [], `${what}: neither the record nor an agent is written`);
    assert.deepEqual(state.confirms, [], what);
    assert.deepEqual(state.toasts, [], `${what}: no success is reported for a record no dispatch would read`);
    assert.deepEqual(state.stored.metadata, { other: 1, ...confirmed }, what);
    assert.equal(state.stored.agent, agent, what);
    assert.deepEqual(menus, [], what);
    const { title, message } = state.alerts[0];
    assert.match(title, /agent first/u, what);
    assert.match(message, read, `${what}: got ${message}`);
    assert.match(message, /Select the agent in the session, then run the command again\. Nothing changed\.$/u, what);
    assert.doesNotMatch(message, /applied|spawns take/u, `${what}: nothing is claimed to be applied`);
  }
});

// The branch comes from a read neither the pre-write nor the post-write assertion covers, and the routed branch does
// not heal itself: it leaves the agent unset, so a default that moved to the coordinator after the read would leave an
// inert record behind a success toast claiming the specialists are routed. The same `check()` that holds the saved
// default and the project pins holds this read, and it runs again after the confirmation and before the write.
test('a configured default that moves to the coordinator during the apply stops the write', async () => {
  const documents = [configured('build')];
  const state = fixture({ agent: null, metadata: { other: 1 },
    during: () => { documents[0] = configured(coordinator); } });
  const { run } = defaultCommand(state, { projects: {}, cockpit: {}, personal: 'openai' },
    { data: { ...stores([]), config: configStore(() => documents) } });
  await run();
  assert.ok(state.alerts[0]?.message.startsWith('The configured default agent changed. Run the command again.'),
    state.alerts[0]?.message);
  assert.equal(state.confirms.length, 1, 'the confirmation ran, and the write after it did not');
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.stored.metadata, { other: 1 });
  assert.equal(state.stored.agent, null);
  assert.deepEqual(state.toasts, []);
});

test('on a coordinator root the command stores the same apply and removes a stale routing record', async () => {
  const state = fixture({ agent: coordinator, metadata: { other: 1, aidrianRouting: recorded } });
  await defaultCommand(state, { projects: {}, cockpit: {}, personal: 'openai' }).run();
  assert.deepEqual(state.alerts, []);
  assert.deepEqual(state.calls, ['agent', 'model', 'metadata']);
  // The routing key is in the profile key set, so the apply that rewrites that set drops the record with it.
  assert.deepEqual(state.stored.metadata, { other: 1, ...plan.metadata, coordinatorProfileApplied: true });
  assert.deepEqual(state.stored.model, plan.model);
  assert.deepEqual(state.toasts, ['Profile openai applied to this session. Check that the prompt shows aidrian-coordinator.']);
});

// The record never carries authorization, so switching the primary afterwards brings no restriction the root never
// confirmed: checkResume finds no coordinatorProfile and the correction is left exactly as the caller made it.
test('a correction to a child of a routed root still resumes once that root becomes the coordinator', async () => {
  const state = fixture({ metadata: { other: 1 } });
  await state.routedApply();
  assert.deepEqual(state.stored.metadata, { other: 1, aidrianRouting: recorded });
  state.stored.agent = coordinator;
  const child = { id: 'ses_child', parentID: 'ses_open', agent: 'translator', location: { directory } };
  const get = async ({ sessionID }) => (sessionID === 'ses_open' ? state.stored : child);
  const input = { sessionID: child.id, prompt: 'correct' };
  const event = { agent: coordinator, tool: 'subagent', sessionID: 'ses_open', input: { ...input } };
  await applyChoices({ location: { directory }, session: { get },
    agent: { list: async () => assert.fail('an unrestricted resume reads no agent list') } }, event, packaged);
  assert.deepEqual(event.input, input);
});

test('the assignments-only confirmation says what it routes and names neither an agent nor a prompt cache', async () => {
  const state = fixture({ metadata: { other: 1 } });
  await state.routedApply();
  const { title, message } = state.confirms.at(-1);
  assert.equal(title, "Apply openai to this session's specialists?");
  assert.match(message, /^harness-mechanic  openai\/gpt-6\.3-astra  medium$/mu);
  assert.doesNotMatch(message, /Orchestrator/u, 'an assignments-only plan has no coordinator model to show');
  assert.match(message, /^The listed specialists this session spawns take these models\. No dispatch is restricted\.$/mu);
  assert.doesNotMatch(message, /Agent: |undefined|prompt cache|cost more|Only listed specialists|not listed use/u);
  assert.match(message, /^Those specialists' context is sent to openai and may incur charges\.$/mu);
});

// The table prints each provider without saying what reaching it means, so the line names every one of them.
test('the assignments-only confirmation names every provider of its table', async () => {
  const models = { [worker]: { model: 'deepseek/deepseek-flash', effort: 'high' },
    'aidrian-explorer': { model: 'openai/gpt-6.3-astra', effort: 'low' } };
  const state = fixture({ consent: false });
  await state.routedApply(routedPlan(models, 'openai-deepseek'), 'openai-deepseek');
  const { title, message } = state.confirms[0];
  assert.equal(title, "Apply openai-deepseek to this session's specialists?");
  const line = message.split('\n').find(text => text.startsWith('Those specialists'));
  for (const { model } of Object.values(models)) {
    const [provider] = model.split('/');
    assert.match(message, new RegExp(`${provider}/`, 'u'), `${provider} is in the table`);
    assert.ok(line.includes(provider), `${provider} is named in ${line}`);
  }
  assert.equal(line, "Those specialists' context is sent to deepseek, openai and may incur charges.");
  assert.deepEqual(state.calls, []);
});

// The path decides what a routed apply writes and whether the native picker opens, never the plan it was handed. The
// doc states flatly that this apply writes no authorization and that the picker never opens, so those sentences have
// to be true of the code and not of its callers; the post-write assertion stays the backstop, not the guarantee.
test('a routed plan carrying authorization keys writes none of them and opens no native picker', async () => {
  const state = fixture({ metadata: { other: 1 } });
  const menus = [];
  state.context.ui.dialog.select = async value => { menus.push(value); return ':review'; };
  const smuggled = { metadata: { ...structuredClone(confirmed), aidrianRouting: recorded,
    aidrianNativeModels: { translator: { model: 'local/old' } }, aidrianEfforts: { a: ['low', 'high'] },
    aidrianFutureModels: { 'aidrian-architect': { model: 'local/old' } }, modelAlternatives: { b: 'local/other' } } };
  const nativeRoles = [{ id: 'translator', ref: { providerID: astra.providerID, id: astra.id }, permissions: 'allow *' }];
  await applyToSession(state.context, smuggled,
    { id: 'ses_open', directory, name: 'openai', checkPins() {}, profile: { nativeRoles } });
  assert.deepEqual(state.stored.metadata, { other: 1, aidrianRouting: recorded });
  assert.deepEqual(menus, [], 'the native picker never opens on this path');
  assert.deepEqual(state.calls, ['metadata']);
  assert.deepEqual(state.toasts,
    ['Profile openai applied to the specialists this session spawns. It stays on build with its own model.']);
});

// The status row reads the record's `profile` while the dispatch hook routes from its `models` and never reads the
// name, so a record whose models would route under an unreadable name is never written at all.
test('an assignments-only apply writes a name and its models together or neither', async () => {
  for (const profile of ['Openai', 'private text', '', 'a'.repeat(49), 42, undefined, null]) {
    const state = fixture({ metadata: { other: 1 } });
    const unnamed = { metadata: { aidrianRouting: { profile, models: recorded.models } } };
    await assert.rejects(state.routedApply(unnamed), /no name the session can record/u, String(profile));
    assert.deepEqual({ confirms: state.confirms, calls: state.calls }, { confirms: [], calls: [] }, String(profile));
    assert.deepEqual(state.stored.metadata, { other: 1 }, String(profile));
  }
  // The other half of the rule: a name with nothing to route records no name at all.
  const state = fixture({ metadata: { other: 1, aidrianRouting: recorded } });
  await state.routedApply({ metadata: { aidrianRouting: { profile: 'openai' } } });
  assert.deepEqual(state.stored.metadata, { other: 1 });
});

// The update replaces the whole metadata from the read just before it, and that read may come back short. The path
// has switched neither agent nor model by then, so refusing there leaves the session exactly as it was.
test('a pre-write read missing an authorization key writes nothing and reports a partial application', async () => {
  const before = authorized();
  for (const key of Object.keys(before).filter(name => name !== 'other')) {
    const state = fixture({ metadata: structuredClone(before) });
    const { session } = state.context.client;
    const read = session.get;
    let reads = 0;
    session.get = async input => {
      const value = await read(input);
      if (++reads === 2) delete value.metadata[key];
      return value;
    };
    // Nothing was sent, so the message says the session is exactly as it was rather than sending the reader to check
    // an agent and a model this path never touched.
    await assert.rejects(state.routedApply(), error => {
      assert.match(error.message, /were not recorded, and this session is exactly as it was/u, key);
      assert.doesNotMatch(error.message, /check the agent and model|partly applied/u, key);
      return true;
    }, key);
    assert.deepEqual(state.calls, [], `${key}: nothing is written`);
    assert.deepEqual(state.stored.metadata, before, key);
    assert.deepEqual(state.toasts, [], key);
  }
});

test('an assignments-only apply that lost any key but the record reports a partial application', async () => {
  const before = authorized();
  for (const key of Object.keys(before)) {
    const state = fixture({ metadata: structuredClone(before) });
    const { session } = state.context.client;
    const write = session.update;
    session.update = async input => {
      await write(input);
      delete state.stored.metadata[key];
    };
    await assert.rejects(state.routedApply(), error => {
      assert.match(error.message, /may be only partly recorded/u, key);
      assert.doesNotMatch(error.message, /check the agent and model|partly applied/u, key);
      return true;
    }, key);
    assert.deepEqual(state.toasts, [], key);
  }
});

// The mirror of the coordinator verifier's own agent assertion, which this path cannot use: its plan has no agent.
// Here the record was written, so the message says so, and says that it routes nothing where it now sits rather than
// asking for a retry that would land in the same place.
test('an assignments-only apply refuses when the root became the coordinator during it', async () => {
  const state = fixture({ metadata: { other: 1 } });
  const { session } = state.context.client;
  const write = session.update;
  session.update = async input => {
    await write(input);
    state.stored.agent = coordinator;
  };
  await assert.rejects(state.routedApply(), error => {
    assert.match(error.message, /were recorded, but this session is now on aidrian-coordinator/u);
    assert.match(error.message, /ignores that record, so nothing routes from it/u);
    assert.match(error.message, /Switch this session back to the primary it had, or apply the profile on aidrian-coordinator/u);
    assert.doesNotMatch(error.message, /check the agent and model|partly applied|Apply it again/u);
    return true;
  });
  assert.deepEqual(state.stored.metadata, { other: 1, aidrianRouting: recorded }, 'the write that landed is reported as landed');
  assert.deepEqual(state.toasts, []);
});

test('native inheritance clears the record on a non-coordinator root and leaves every other key', async () => {
  const before = { ...authorized(), aidrianRouting: recorded };
  const state = fixture({ metadata: structuredClone(before) });
  const { run } = defaultCommand(state, { projects: {}, cockpit: {}, personal: 'inherit' }, { version: 1 });
  state.context.client.rpc = () => assert.fail('clearing the record reads no profile');
  await run();
  assert.deepEqual(state.alerts, []);
  assert.deepEqual(state.calls, ['metadata']);
  const { aidrianRouting, ...rest } = before;
  assert.deepEqual(state.stored.metadata, rest, 'the filter removes the key and nothing re-adds it');
  assert.equal(state.stored.agent, 'build');
  assert.deepEqual(state.stored.model, { providerID: 'local', id: 'old' });
  const { title, message } = state.confirms.at(-1);
  assert.equal(title, "Clear this session's specialist models?");
  // Nothing is listed on this path, so no line may speak of the listed specialists or of models they take.
  assert.match(message, /^No specialist model stays recorded for this session\.$/mu);
  assert.match(message, /^The specialists this session spawns go back to native inheritance\. No dispatch was restricted, and none becomes restricted\.$/mu);
  assert.doesNotMatch(message, /listed specialists|take these models|context is sent to/u);
  assert.deepEqual(state.toasts,
    ['Native inheritance applied to the specialists this session spawns. It stays on build with its own model.']);
});

test('with native inheritance saved and no record, the command says so and writes nothing', async () => {
  const state = fixture({ metadata: { other: 1, ...structuredClone(confirmed) } });
  await defaultCommand(state, { projects: {}, cockpit: {}, personal: 'inherit' }).run();
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.confirms, []);
  assert.deepEqual(state.alerts.map(({ title }) => title), ['Nothing to apply']);
  assert.match(state.alerts[0].message, /records no specialist models/u);
});

// active() alone refuses an older server, so this path carries no protocol check of its own. The whole set of
// refused versions is held against the picker above, which reaches the same active() call.
test('the command refuses the saved named default against a mismatched server and writes nothing', async () => {
  const state = fixture({ metadata: { other: 1 } });
  await defaultCommand(state, { projects: {}, cockpit: {}, personal: 'openai' }, { version: 4 }).run();
  assert.match(state.alerts[0].message, /Update the Aidrian server plugin/u);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.stored.metadata, { other: 1 });
});

test('the command refuses a profile with no specialist role at all and writes nothing', async () => {
  const state = fixture({ metadata: { other: 1 } });
  const { run } = defaultCommand(state, { projects: {}, cockpit: {}, personal: 'openai' });
  state.context.client.rpc = () => ({ inspect: async () => ({ directory, profileVersion, roles: [{ id: coordinator }] }) });
  await run();
  assert.match(state.alerts[0].message, /Install at least one matching specialist role\./u);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.stored.metadata, { other: 1 });
});

test('a terminal pin outside the profile stops the command before consent or a session write', async () => {
  const state = fixture({ metadata: { other: 1 } });
  const pin = { providerID: 'other', id: astra.id, variant: 'low' };
  const saved = { projects: { [directory]: { [worker]: pin } }, cockpit: {}, personal: 'openai' };
  await defaultCommand(state, saved).run();
  assert.match(state.alerts[0].message, /aidrian-harness-mechanic: other is outside profile openai/u);
  assert.deepEqual(state.confirms, []);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.stored.metadata, { other: 1 });
});

// Every guard between the palette and the write, each with the message it raises and with nothing written anywhere.
test('the command refuses a working root, a route off the open root, an unreadable session and a changed default', async () => {
  const refusals = [
    ['This session is working. Apply the profile when it is idle.', s => { s.status = 'running'; }],
    ['Open the root session of this project', s => { s.route = { type: 'home' }; }],
    ['Open the root session of this project', s => { s.stored.parentID = 'ses_parent'; }],
    ['Cannot verify the open project. Reopen Model profiles from the launch directory.',
      s => { s.context.location = { directory: '/other' }; }],
    // The route names a session the session store does not hold. Checking the project before the open root is read
    // is what says that rather than asking the Human to open a root session they are already on.
    ['Cannot verify the open project. Reopen Model profiles from the launch directory.',
      s => { s.route.sessionID = 'ses_missing'; }],
    ['Cannot read the open session. Reopen the project and run the command again.', s => {
      const read = s.context.client.session.get;
      s.context.client.session.get = async input => ({ ...await read(input), id: 'ses_other' });
    }],
    // The default is read once and the apply checks it again, so one changed between them starts nothing.
    ['The saved default changed. Run the command again.', (s, saved) => {
      s.context.data.location = { model: { sync: async () => { saved.personal = 'openai-low'; }, list: () => [astra] } };
    }],
  ];
  for (const [message, change] of refusals) {
    const state = fixture({ metadata: { other: 1 } });
    const saved = { projects: {}, cockpit: {}, personal: 'openai' };
    const { run } = defaultCommand(state, saved);
    change(state, saved);
    await run();
    assert.ok(state.alerts[0]?.message.startsWith(message), `${message}: got ${state.alerts[0]?.message}`);
    assert.deepEqual(state.calls, [], message);
    assert.deepEqual(state.stored.metadata, { other: 1 }, message);
    assert.deepEqual(state.toasts, [], message);
  }
});
