import '../scripts/test-state.mjs';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { alternative, applyChoices, coordinator, effortGuidance, profileVersion } from '../plugins/aidrian/opencode/orchestration.mjs';
import { alternativeOptions, confirmSession, settings } from '../plugins/aidrian-opencode-mod/settings.mjs';

const id = 'aidrian-harness-mechanic';
const raw = { adaptiveModels: true, roles: [{ id }] };
const profile = { name: 'mixed', providers: ['deepseek', 'openai'], roles: raw.roles };
const models = [{ providerID: 'openai', id: 'alternate', variants: [{ id: 'high' }] }];
const ref = { providerID: 'openai', id: 'alternate', variant: 'high' };
const metadata = { coordinatorProfile: 'mixed', aidrianModels: { [id]: { model: 'deepseek/flash', effort: 'low' } } };
const choice = alternative(raw, {}, profile, models, metadata, id, ref);

test('alternative picker needs a capable bridge and a second model', () => {
  assert.throws(() => alternativeOptions({}, {}, profile, models, metadata), /Update/);
  assert.throws(() => alternativeOptions(raw, {}, profile, [], metadata), /No unpinned/);
  assert.deepEqual(alternativeOptions(raw, {}, profile, models, metadata).get(id), models);
});

test('review rejects a withdrawn alternative variant before consent or session creation', async t => {
  const cwd = process.cwd();
  const fixture = mkdtempSync(join(tmpdir(), 'alternatives-'));
  t.after(() => { process.chdir(cwd); rmSync(fixture, { recursive: true, force: true }); });
  process.chdir(fixture);
  const directory = process.cwd();
  const primary = { providerID: 'openai', id: 'gpt-6.3-astra', variants: [{ id: 'low' }] };
  const keys = ['profiles', 'openai-low', 'alternatives', id, models[0], 'high', ':review'];
  const confirmations = [];
  const alerts = [];
  let reviewed = false;
  let created = 0;
  const menu = settings({
    location: { directory },
    storage: { store: () => [{ projects: {} }] },
    data: { location: { model: {
      sync: async () => {},
      list: () => [primary, reviewed ? { ...models[0], variants: [] } : models[0]],
    } } },
    client: {
      rpc: () => ({ inspect: async () => ({ ...raw, directory, profileVersion, roles: [{ id: coordinator }, { id }] }) }),
      session: { create: async () => { created++; } },
    },
    ui: { model: { current: () => undefined }, dialog: {
      select: ({ options }) => {
        const key = keys.shift();
        assert.ok(options.some(option => option.value === key));
        if (key === ':review') reviewed = true;
        return key;
      },
      confirm: ({ title }) => { confirmations.push(title); return true; },
      alert: ({ message }) => alerts.push(message),
    } },
  });
  await menu.commands[0].run();
  assert.ok(reviewed);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /unsupported variant high/);
  assert.deepEqual(confirmations, ['Assignments · openai-low']);
  assert.equal(created, 0);
});

test('a terminal pin added while choosing scope prevents adaptive effort authorization', async t => {
  const cwd = process.cwd();
  const fixture = mkdtempSync(join(tmpdir(), 'pins-'));
  t.after(() => { process.chdir(cwd); rmSync(fixture, { recursive: true, force: true }); });
  process.chdir(fixture);
  const directory = process.cwd();
  const state = { projects: {} };
  const model = { providerID: 'openai', id: 'gpt-6.3-astra' };
  const keys = ['profiles', 'openai-low', 'adaptive'];
  const alerts = [];
  const confirmations = [];
  const menu = settings({
    location: { directory },
    storage: { store: () => [state] },
    data: { location: { model: { sync: async () => {},
      list: () => [{ ...model, variants: [{ id: 'low' }, { id: 'high' }] }] } } },
    client: { rpc: () => ({ inspect: async () => ({
      adaptiveEffort: true, directory, profileVersion, roles: [{ id: coordinator }, { id }],
    }) }) },
    ui: { model: { current: () => undefined }, dialog: {
      select: () => {
        const key = keys.shift();
        if (key === 'adaptive') state.projects[directory] = { [id]: { ...model, variant: 'low' } };
        return key;
      },
      confirm: ({ title }) => { confirmations.push(title); return true; },
      alert: ({ message }) => alerts.push(message),
    } },
  });
  await menu.commands[0].run();
  assert.deepEqual(confirmations, ['Assignments · openai-low']);
  assert.match(alerts[0], /No unpinned|Assignments changed/);
});

test('a same-model alternative cannot authorize a different effort', async () => {
  const model = 'deepseek/flash#high';
  const session = { agent: coordinator, metadata: { ...metadata, modelAlternatives: { [id]: model } } };
  assert.equal(effortGuidance(session), '');
  const event = { agent: coordinator, tool: 'subagent', input: { agent: id, model } };
  await assert.rejects(applyChoices({ session: { get: async () => session } }, event), /differs/);
});

test('mixed authorization cannot introduce unlisted variants', async () => {
  const session = { agent: coordinator, metadata: { ...metadata, modelAlternatives: { [id]: choice },
    aidrianEfforts: { [id]: ['low', 'high'] } } };
  assert.equal(effortGuidance(session), '');
  const event = { agent: coordinator, tool: 'subagent', input: { agent: id, model: choice } };
  await assert.rejects(applyChoices({ session: { get: async () => session } }, event), /differs/);
});

test('only advertised alternatives from approved providers for unpinned roles', () => {
  assert.equal(choice, 'openai/alternate#high');
  assert.throws(() => alternative({}, {}, profile, models, metadata, id, ref), /Update/);
  assert.throws(() => alternative(raw, { [id]: ref }, profile, models, metadata, id, ref), /unpinned/);
  assert.throws(() => alternative(raw, {}, { providers: ['deepseek'] }, models, metadata, id, ref), /outside/);
  assert.throws(() => alternative(raw, {}, profile, [], metadata, id, ref), /unavailable/);
});

test('session consent names the alternative and cancel sends no request', async () => {
  const plan = { metadata: { ...metadata, modelAlternatives: { [id]: choice } } };
  let prompt;
  const dialog = { confirm: value => { prompt = value; return false; } };
  await confirmSession({ ui: { dialog } }, plan, {}, profile);
  assert.ok(prompt.message.includes(choice));
  assert.ok(prompt.message.includes('deepseek/flash#low'));
});

test('fresh dispatch permits only the exact alternative or default', async () => {
  const session = { agent: coordinator, metadata: { ...metadata, modelAlternatives: { [id]: choice } } };
  const context = { session: { get: async () => session } };
  assert.ok(effortGuidance(session).includes(choice));
  const event = { agent: coordinator, tool: 'subagent', input: { agent: id } };
  await applyChoices(context, event);
  assert.equal(event.input.model, 'deepseek/flash#low');
  event.input.model = choice;
  await applyChoices(context, event);
  assert.equal(event.input.model, choice);
  event.input.model = 'openai/alternate#low';
  await assert.rejects(applyChoices(context, event), /differs/);
  event.input.sessionID = 'resume';
  await applyChoices(context, event);
  assert.equal(event.input.model, 'openai/alternate#low');
});
