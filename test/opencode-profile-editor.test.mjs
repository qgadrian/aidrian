import '../scripts/test-state.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { editProfiles, previewSelection, saveProfile } from '../plugins/aidrian-opencode-mod/profile-editor.mjs';
import { selection, templates } from '../plugins/aidrian-opencode-mod/profiles.mjs';
import { settings } from '../plugins/aidrian-opencode-mod/settings.mjs';

const models = [{ providerID: 'openai', id: 'gpt-6.3-astra', variants: [{ id: 'low' }, { id: 'high' }] }];
const base = templates['openai-low'];
const high = { providerID: 'openai', id: 'gpt-6.3-astra', variant: 'high' };

test('model menus group actions separately without adding selectable separators', async () => {
  const state = { profiles: { trial: base }, projects: {} };
  const menus = [];
  const keys = ['profiles', undefined, 'trial', 'edit', ':cancel'];
  const dialog = { select: ({ options }) => { menus.push(options); return keys.shift(); } };
  await settings({ location: { directory: process.cwd() }, storage: { store: () => [state] },
    ui: { dialog } }).commands[0].run();
  await editProfiles(dialog, state);
  const check = (options, category, actions) => {
    assert.deepEqual(options.filter(row => row.category === 'Actions').map(row => row.value), actions);
    assert.ok(options.slice(0, -actions.length).every(row => row.category === category && row.value));
  };
  check(menus[1], 'Profiles', ['manage', 'clear-project', 'clear-personal']);
  check(menus.at(-1), 'Models', [':rename', ':save', ':cancel']);
  assert.equal(menus.at(-1).find(row => row.value === 'default').title, 'Fallback model');
  assert.equal(menus.at(-1).find(row => row.value === 'coordination').title, 'Orchestrator');
  assert.equal(menus[0].find(row => row.value === 'start').title, 'Start orchestrator session');
});

test('default selection rejects edits, deletion and rename after preview without changing defaults', () => {
  for (const scope of ['personal', 'project']) {
    for (const change of ['edit', 'delete', 'rename']) {
      const state = { profiles: { trial: structuredClone(base) }, personal: 'trial', selections: { a: 'trial' } };
      const save = previewSelection(state, 'trial', 'a');
      if (change === 'edit') state.profiles.trial.default.effort = 'high';
      else saveProfile(state, { original: 'trial', before: base, name: 'next', draft: change === 'rename' ? base : undefined }, models);
      const current = structuredClone(state);
      assert.throws(() => save(state, scope), /changed|Unknown profile/);
      assert.deepEqual(state, current);
    }
  }
});

test('unchanged custom profiles, templates and inheritance can become defaults', () => {
  for (const name of ['trial', 'openai-low', 'inherit']) {
    const state = { profiles: { trial: base } };
    const save = previewSelection(state, name, 'a');
    const current = structuredClone(state);
    save(current, 'personal');
    assert.equal(current.personal, name);
    assert.equal(current.selections, undefined);
    save(current, 'project');
    assert.deepEqual(current.selections, { a: name });
  }
});

function run(state, ...keys) {
  const next = () => keys.shift();
  return editProfiles({ select: next, prompt: next, confirm: next }, state, fn => fn(state), models, next, () => models);
}

test('a withdrawn variant cannot replace the active profile during editing', async () => {
  const state = { profiles: { trial: structuredClone(base) }, personal: 'trial' };
  const keys = ['trial', 'edit', 'default', ':save', ':cancel'];
  const alerts = [];
  const dialog = { select: () => keys.shift(), alert: value => alerts.push(value.title) };
  await editProfiles(dialog, state, fn => fn(state), models, () => high,
    async () => [{ ...models[0], variants: [{ id: 'low' }] }]);
  assert.deepEqual(alerts, ['Profile not saved']);
  assert.deepEqual(state, { profiles: { trial: base }, personal: 'trial' });
});

test('duplicate creates a separate draft and cancellation keeps the saved selection', async () => {
  const state = {};
  await run(state, 'openai-low', 'trial', 'review', high, ':save');
  assert.equal(state.profiles.trial.review.effort, 'high');
  assert.equal(base.review, undefined);
  assert.equal(state.personal, undefined);
  await run(state, 'trial', 'edit', 'review', 'inherit', ':cancel');
  assert.equal(state.profiles.trial.review.effort, 'high');
});

test('create, rename and delete update only the corresponding defaults', async () => {
  const state = {};
  await run(state, ':new', 'trial', 'default', high, ':save');
  state.personal = 'trial';
  state.selections = { a: 'trial', b: 'openai' };
  await run(state, 'trial', 'edit', ':rename', 'new-name', ':save');
  assert.equal(state.personal, 'new-name');
  assert.deepEqual(state.selections, { a: 'new-name', b: 'openai' });
  await run(state, 'new-name', 'delete', false);
  assert.equal(state.personal, 'new-name');
  await run(state, 'new-name', 'delete', true);
  assert.equal(state.personal, undefined);
  assert.deepEqual(state.selections, { b: 'openai' });
  assert.equal(selection(state, 'a'), 'inherit');
  assert.deepEqual(state.profiles, {});
});

test('deleting a profile returns its projects to the personal default and leaves the others alone', async () => {
  const state = { profiles: { trial: base, keeper: base }, personal: 'keeper', selections: { a: 'trial', b: 'keeper' } };
  const asked = [];
  const ask = answer => {
    const keys = ['trial', 'delete'];
    return editProfiles({ select: () => keys.shift(), confirm: value => { asked.push(value.message); return answer; } },
      state, fn => fn(state), models, () => undefined, () => models);
  };
  await ask('yes');
  assert.deepEqual(state.selections, { a: 'trial', b: 'keeper' });
  assert.deepEqual(Object.keys(state.profiles), ['trial', 'keeper']);
  assert.match(asked[0], /personal default, keeper/);
  await ask(true);
  assert.deepEqual(state.selections, { b: 'keeper' });
  assert.equal(selection(state, 'a'), 'keeper');
  assert.equal(state.personal, 'keeper');
  assert.deepEqual(state.profiles, { keeper: base });
});

test('invalid choices and stale writes leave stored profiles intact', () => {
  const state = { profiles: { trial: base } };
  for (const name of ['openai', 'trial', 'manage', '__proto__', 'constructor', '']) {
    assert.throws(() => saveProfile(state, { name, draft: base }, models));
  }
  assert.throws(() => saveProfile(state, { name: 'new', draft: {} }, models), /default model/);
  assert.throws(() => saveProfile(state, { name: 'new', draft: base }, []), /unavailable/);
  assert.throws(() => saveProfile(state, { original: 'trial', before: {}, name: 'next', draft: base }, models), /changed/);
  assert.deepEqual(state, { profiles: { trial: base } });
});
