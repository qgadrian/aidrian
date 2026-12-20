import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { coordinator, projectRoles, launchPlan, applyChoices } from '../plugins/aidrian/opencode/orchestration.mjs';
import { lookup, selection, withProfile } from '../plugins/aidrian-opencode-mod/profiles.mjs';

const worker = 'aidrian-harness-mechanic';
const models = [
  { providerID: 'openai', id: 'gpt-6.3-astra', variants: ['low', 'medium', 'high'].map(id => ({ id })) },
  { providerID: 'deepseek', id: 'deepseek-flash', variants: [{ id: 'low' }, { id: 'high' }] },
];
const roles = projectRoles([{ id: coordinator }, { id: worker }]);
const profile = (name, batch = roles) => withProfile({ roles: batch }, name, lookup({}, name));

test('personal and project profile selections remain independent and default to inheritance', () => {
  const state = { personal: 'openai', selections: { repo: 'openai-low' } };
  assert.equal(selection({}, 'repo'), 'inherit');
  assert.equal(selection(state, 'repo'), 'openai-low');
  assert.equal(selection(state, 'other'), 'openai');
  assert.throws(() => lookup(state, 'missing'), /Unknown profile/);
});

test('profile launch freezes assignments, checks provider boundaries and preserves resume', async () => {
  for (const [name, expected] of [['openai', 'openai/gpt-6.3-astra#medium'], ['openai-low', 'openai/gpt-6.3-astra#low'],
    ['openai-deepseek', 'deepseek/deepseek-flash#high']]) {
    const plan = launchPlan(profile(name), {}, models);
    assert.equal(plan.model.providerID, 'openai');
    assert.equal(plan.model.variant, 'low');
    const ctx = { session: { get: async () => plan } };
    const event = { agent: coordinator, tool: 'subagent', input: { agent: worker } };
    await applyChoices(ctx, event);
    assert.equal(event.input.model, expected);
    event.input.model = 'other/model';
    await assert.rejects(applyChoices(ctx, event), /differs/);
    event.input.sessionID = 'resume';
    await applyChoices(ctx, event);
    assert.equal(event.input.model, 'other/model');
  }
  assert.throws(() => launchPlan(profile('openai'), { [worker]: models[1] }, models), /outside profile/);
  assert.throws(() => launchPlan(profile('openai-deepseek'), {}, models.slice(0, 1)), /unavailable/);
});

test('effort-only exceptions are checked against the selected provider and native conflicts are visible', () => {
  const batch = projectRoles(roles, { 'harness-mechanic': { effort: 'medium' } });
  assert.throws(() => launchPlan(profile('openai-deepseek', batch), {}, models), /unsupported variant/);
  const native = projectRoles([{ id: coordinator }, { id: worker, ref: models[1] }]);
  assert.throws(() => launchPlan(profile('openai', native), {}, models), /native/);
});
