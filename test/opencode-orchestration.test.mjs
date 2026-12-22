import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { install } from '../plugins/aidrian/opencode/install.mjs';
import { assignmentOptions } from '../plugins/aidrian-opencode-mod/settings.mjs';
import { coordinator, applyChoices, inspectRoles, launchPlan, projectRoles } from '../plugins/aidrian/opencode/orchestration.mjs';

const catalog = readCatalog();
const worker = 'aidrian-explorer';
const agents = [
  { ...catalog['aidrian-orchestrator'], id: coordinator, mode: 'primary' },
  { ...catalog[worker], id: worker },
];
const root = { providerID: 'a', id: 'planner', variant: 'low' };
const engineer = { providerID: 'b', id: 'worker', variant: 'high' };
const models = [root, engineer].map(ref => ({ ...ref, variants: [{ id: ref.variant }] }));
const choices = { explorer: { model: 'b/worker', effort: 'high' } };

test('only instruction drift on a visible restricted primary suggests managed sync', () => {
  for (const change of [{ hidden: true }, { mode: 'subagent' }, { permissions: [] }]) {
    const profile = inspectRoles([{ ...agents[0], system: 'edited', ...change }, agents[1]], catalog);
    assert.throws(() => launchPlan(profile, {}, models, root), error => {
      assert.match(error.message, change.permissions ? /permissions differ/u : /missing or modified/u);
      assert.doesNotMatch(error.message, /sync/u);
      return true;
    });
  }
});

// The RPC validates the object before JSON serialization can drop undefined fields.
for (const [shape, model] of Object.entries({
  inherited: undefined, variantless: { providerID: 'b', id: 'worker' }, high: engineer,
})) {
  test(`profile inspection RPC returns strict JSON for ${shape} specialists`, async () => {
    let inspect;
    const data = [agents[0], { ...agents[1], model },
      { id: 'translator', mode: 'subagent', hidden: false, permissions: [], model }];
    await install({
      options: { orchestration: true }, location: { directory: process.cwd() },
      tool: { hook() {} }, session: { hook() {} }, agent: { list: () => ({ data }) },
      rpc: { register(_, methods) { inspect = methods.inspect; } },
    });
    const profile = await inspect();
    assert.deepEqual(profile, JSON.parse(JSON.stringify(profile)));
    assert.equal(profile.nativeRoles[0].id, 'translator');
    assert.deepEqual(profile.nativeRoles[0].ref, model);
    assert.deepEqual(profile.roles[1].ref, model);
  });
}

test('packaged and project roles omit unset fields even with personal overrides', () => {
  const model = { ...engineer, variant: undefined };
  const profile = inspectRoles([agents[0], { ...agents[1], model }], catalog);
  const resolved = projectRoles(profile.roles, {}, choices);
  assert.deepEqual(resolved, JSON.parse(JSON.stringify(resolved)));
  assert.deepEqual(profile, JSON.parse(JSON.stringify(profile)));
  assert.deepEqual(resolved[1].nativeRef, { providerID: 'b', id: 'worker' });
});

test('picker and launch agree on mixed origins, terminal replacement and reset', () => {
  const native = { providerID: 'a', id: 'planner' };
  const { roles } = inspectRoles([agents[0], { ...agents[1], model: native }], catalog);
  const resolved = projectRoles(roles, choices, { explorer: { effort: 'low' } });
  const preview = draft => assignmentOptions(resolved, draft, root)[1].description;
  assert.equal(preview({}), 'a/planner#low · model: native · effort: personal project');
  assert.equal(preview({ [worker]: engineer }), 'b/worker#high · model: terminal · effort: terminal');
  assert.deepEqual(launchPlan({ roles: resolved }, {}, models, root).metadata.aidrianModels[worker],
    { model: 'a/planner', effort: 'low' });
  assert.deepEqual(projectRoles(roles, choices)[1].sources, { model: 'native', effort: 'model default' });
  assert.throws(() => launchPlan({ roles: resolved }, {}, models), /Select a primary/);
});

test('an inherited child follows the draft coordinator without pinning its model', () => {
  const roles = projectRoles(inspectRoles(agents, catalog).roles);
  const draft = { [coordinator]: engineer };
  assert.equal(assignmentOptions(roles, draft, root)[1].description, 'b/worker#high · model: parent · effort: parent');
  assert.deepEqual(launchPlan({ roles }, draft, models, root).metadata.aidrianModels, {});
  const effortOnly = projectRoles(roles, { explorer: { effort: 'low' } });
  assert.throws(() => launchPlan({ roles: effortOnly }, draft, models, root), /unsupported variant/);
});

test('role inspection advertises both optional routing modes to every installer', () => {
  const profile = inspectRoles(agents, catalog);
  assert.equal(profile.adaptiveEffort, true);
  assert.equal(profile.adaptiveModels, true);
});

test('effort alone follows the selected primary and allows terminal replacement', () => {
  const profile = inspectRoles(agents, catalog);
  profile.roles = projectRoles(profile.roles, { explorer: { effort: 'low' }, orchestrator: { effort: 'low' } });
  const plan = launchPlan(profile, {}, models, { ...root, variant: undefined });
  assert.deepEqual(plan.model, root);
  assert.deepEqual(plan.metadata.aidrianModels[worker], { model: 'a/planner', effort: 'low' });
  assert.deepEqual(launchPlan(profile, { [worker]: engineer }, models, root).metadata.aidrianModels[worker], choices.explorer);
});

test('requires intact primary and child roles and keeps native overrides', () => {
  for (const change of [{ system: '' }, { mode: 'primary' }, { permissions: [] }, { hidden: true }]) {
    const profile = inspectRoles([agents[0], { ...agents[1], ...change }], catalog);
    assert.throws(() => launchPlan(profile, {}, models, root), /specialist/);
  }
  const native = [agents[0], { ...agents[1], model: root }];
  const { roles } = inspectRoles(native, catalog);
  assert.deepEqual(projectRoles(roles, choices)[1].ref, root);
  assert.deepEqual(projectRoles(roles, choices, choices)[1].ref, engineer);
  assert.deepEqual(projectRoles(roles, choices, { explorer: { effort: 'high' } })[1].ref,
    { ...root, variant: 'high' });
  assert.deepEqual(projectRoles(roles, choices, { explorer: { model: 'b/worker' } })[1].ref,
    { ...engineer, variant: 'low' });
  assert.throws(() => launchPlan(inspectRoles([], catalog), {}, models, root), /Coordinator/);
});

test('namespaced model IDs survive launch and direct dispatch', async () => {
  const ref = { ...engineer, id: 'vendor/@worker:free' };
  const plan = launchPlan(inspectRoles(agents, catalog), { [worker]: ref },
    [...models, { ...ref, variants: [{ id: 'high' }] }], root);
  const event = { agent: coordinator, tool: 'subagent', input: { agent: worker } };
  await applyChoices({ session: { get: async () => plan } }, event);
  assert.equal(event.input.model, 'b/vendor/@worker:free#high');
});

test('additional scoped denies preserve restrictions while allows conflict', () => {
  for (const effect of ['deny', 'allow']) {
    const permissions = [...agents[1].permissions, { action: 'edit', resource: 'src/*', effect }];
    const profile = inspectRoles([{ ...agents[1], permissions }], catalog);
    assert.equal(profile.roles.length, effect === 'deny' ? 1 : 0);
  }
});

test('unreadable coordinator metadata leaves native dispatch untouched', async () => {
  for (const get of [async () => undefined, async () => { throw new Error('offline'); },
    async () => ({ agent: coordinator, metadata: { aidrianModels: { [worker]: null } } })]) {
    const input = { agent: worker };
    const event = { agent: coordinator, tool: 'subagent', input };
    await applyChoices({ session: { get } }, event);
    assert.equal(event.input, input);
  }
});

test('checks every variant before launch and applies choices only on fresh direct dispatch', async () => {
  const profile = inspectRoles(agents, catalog);
  profile.roles = projectRoles(profile.roles, choices);
  assert.throws(() => launchPlan(profile, {}, [], root), /unavailable/);
  assert.throws(() => launchPlan(profile, { [worker]: { ...engineer, variant: 'low' } }, models, root), /unsupported/);
  const plan = launchPlan(profile, {}, models, root);
  assert.deepEqual(plan.model, root);
  const ctx = { session: { get: async () => plan } };
  for (const extra of [{}, { sessionID: 'resume' }, { model: 'explicit/m' }]) {
    const input = { agent: worker, prompt: 'inspect', ...extra };
    const event = { agent: coordinator, tool: 'subagent', input };
    await applyChoices(ctx, event);
    assert.deepEqual(event.input, Object.keys(extra).length ? input : { ...input, model: 'b/worker#high' });
  }
  const event = { agent: 'build', tool: 'subagent', input: { agent: worker } };
  await applyChoices(ctx, event);
  assert.equal(event.input.model, undefined);
});
