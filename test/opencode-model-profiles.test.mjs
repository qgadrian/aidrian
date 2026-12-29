import '../scripts/test-state.mjs';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { findProject, projectId } from '../plugins/aidrian/lib/project.mjs';
import { coordinator, projectRoles, launchPlan, applyChoices, routingChoices } from '../plugins/aidrian/opencode/orchestration.mjs';
import { lookup, selection, withProfile } from '../plugins/aidrian-opencode-mod/profiles.mjs';
import { assignmentOptions, settings } from '../plugins/aidrian-opencode-mod/settings.mjs';

const worker = 'aidrian-harness-mechanic';
const models = [
  { providerID: 'openai', id: 'gpt-6.3-astra', variants: ['low', 'medium', 'high'].map(id => ({ id })) },
  { providerID: 'deepseek', id: 'deepseek-flash', variants: [{ id: 'low' }, { id: 'high' }] },
];
const roles = projectRoles([{ id: coordinator }, { id: worker }]);
const profile = (name, batch = roles) => withProfile({ roles: batch }, name, lookup({}, name));

test('future roles without source metadata receive the profile fallback', () => {
  const [role] = profile('openai', [{ id: 'aidrian-product-manager' }]).roles;
  assert.deepEqual(role.ref, { providerID: 'openai', id: 'gpt-6.3-astra', variant: 'medium' });
});

test('personal model cannot hide a native conflict from a named profile', () => {
  const id = 'aidrian-product-manager';
  const batch = projectRoles([{ id: coordinator }, { id, ref: { providerID: 'native', id: 'custom' } }],
    {}, { 'product-manager': { model: 'personal/local' } });
  assert.deepEqual(profile('inherit', batch).roles[1].ref, { providerID: 'personal', id: 'local' });
  const named = profile('openai', JSON.parse(JSON.stringify(batch)));
  assert.throws(() => launchPlan(named, {}, models), /native native\/custom differs/);
  assert.equal(launchPlan(named, { [id]: models[0] }, models).metadata.aidrianModels[id].model, 'openai/gpt-6.3-astra');
});

test('profile checks the original native model and variant before replacing personal effort', () => {
  const personal = { 'harness-mechanic': { effort: 'high' } };
  const plan = ref => launchPlan(profile('openai-low', projectRoles(
    [{ id: coordinator }, { id: worker, ref }], personal, personal)), {}, models);
  assert.equal(plan({ ...models[0], variant: 'low' }).metadata.aidrianModels[worker].effort, 'low');
  assert.throws(() => plan(models[0]), /native/);
  assert.throws(() => plan({ ...models[0], variant: 'medium' }), /#medium differs/);
  assert.throws(() => plan(models[1]), /native/);
});

test('project can select inheritance and clear preferences offline', async t => {
  const cwd = process.cwd();
  const fixture = mkdtempSync(join(tmpdir(), 'profiles-'));
  t.after(() => { process.chdir(cwd); rmSync(fixture, { recursive: true, force: true }); });
  process.chdir(fixture);
  const state = { personal: 'openai', projects: {}, cockpit: {} };
  const keys = ['profiles', 'inherit', 'project', 'profiles', 'clear-project', 'profiles', 'clear-personal'];
  const titles = [];
  let online = true;
  const directory = process.cwd();
  const menu = settings({
    location: { directory },
    storage: { store: () => [state, fn => fn(state)] },
    data: { location: { model: { sync: async () => {}, list: () => [] } } },
    client: { rpc: () => {
      assert.ok(online);
      return { inspect: async (_, options) => ({
        directory: options?.location?.directory ?? cwd,
        roles: [{ id: coordinator }, { id: worker }],
      }) };
    } },
    ui: { router: { current: () => ({ type: 'home' }) }, model: { current: () => undefined }, dialog: {
      select: ({ title }) => { titles.push(title); return keys.shift(); },
      confirm: () => true, alert: ({ message }) => assert.fail(message),
    } },
  });
  await menu.commands[0].run();
  assert.deepEqual(Object.values(state.selections), ['inherit']);
  assert.equal(state.personal, 'openai');
  online = false;
  await menu.commands[0].run();
  assert.deepEqual(state.selections, {});
  await menu.commands[0].run();
  assert.equal(state.personal, undefined);
  assert.deepEqual(titles.filter(title => title.startsWith('Model profiles')), [
    'Model profiles · Default: openai',
    'Model profiles · Default: Native inheritance',
    'Model profiles · Default: openai',
  ]);
});

// SHORTCUT: real Git still depends on load. Count only complete reads within the check's
// deadline as identity evidence; isolating slow machines would need a separate clock seam.
function observeIdentity(trace, update) {
  stubGitSpawn((program, args, options) => {
    // process-proof: observe the storage check's own Git answers, not a later successful lookup.
    const result = spawnSync(program, args, options);
    const answer = result.stdout?.trim().split('\n').at(-1);
    trace.reads.push([args.at(-1), options.cwd, result.status, result.error?.code, answer]);
    return result;
  });
  const start = performance.now();
  try {
    return update();
  } finally {
    trace.elapsed = performance.now() - start;
    stubGitSpawn();
  }
}

test('project defaults require the original directory and identity through the storage mutation', async t => {
  const cwd = process.cwd();
  const fixture = mkdtempSync(join(tmpdir(), 'profile-identity-'));
  t.after(() => { process.chdir(cwd); rmSync(fixture, { recursive: true, force: true }); });
  process.chdir(fixture);
  const directory = process.cwd();
  execFileSync('git', ['init', '-q']);
  mkdirSync('.aidrian');
  writeFileSync('.aidrian/config.json', '{"version":1}');
  const project = findProject(directory);
  const url = name => `https://example.org/team/${name}.git`;
  // process-proof: the identity subprocess and the storage callback must see the same local Git config.
  const origin = name => execFileSync('git', ['config', '--local', 'remote.origin.url', url(name)]);
  // process-proof: derive the destination selection key from the second repository.
  origin('second');
  const other = projectId(project);
  // process-proof: establish the original repository for the menu's first real identity lookup.
  origin('first');
  const id = projectId(project);
  assert.notEqual(id, other);
  assert.match(id, /^first-/);
  assert.match(other, /^second-/);
  const before = { [id]: 'openai', [other]: 'openai-low' };
  for (const action of ['project', 'clear-project']) {
    for (const change of ['terminal', 'session', 'missing', 'mismatch', 'storage', 'unknown', 'identity', 'storage identity', 'deadline', 'none']) {
      const moves = change.endsWith('identity');
      const trace = { reads: [] };
      let profileTitle;
      const state = { projects: {}, selections: { ...before } };
      const location = { directory: change === 'unknown' ? '/' : directory };
      let session = { id: 'ses_test', location: { directory } };
      const keys = action === 'project' ? ['profiles', 'inherit', 'project'] : ['profiles', 'clear-project'];
      const alerts = [];
      let ticks = 0;
      let continued = false;
      const menu = settings({
        location,
        storage: { store: () => [state, fn => {
          if (change === 'storage') location.directory = '/';
          // process-proof: change the queued write's repository only after storage accepts the callback.
          if (change === 'storage identity') origin('second');
          if (moves || change === 'none') return observeIdentity(trace, () => fn(state));
          if (change !== 'deadline') return fn(state);
          // Start at zero, allow the first Git read, expire before the next.
          const clock = t.mock.method(performance, 'now', () => ticks++ * 250);
          try {
            fn(state);
            continued = true;
          } finally {
            clock.mock.restore();
          }
        }] },
        data: { session: { get: () => session, root: id => id },
          location: { model: { sync() {}, list: () => [] } } },
        client: { rpc: () => ({ inspect: () => ({ directory, roles }) }) },
        ui: {
          router: { current: () => ({ type: 'session', sessionID: 'ses_test' }) },
          model: { current: () => undefined },
          dialog: {
            confirm: () => true, alert: ({ message }) => alerts.push(message),
            select({ title }) {
              const key = keys.shift();
              if (title.startsWith('Model profiles')) profileTitle = title;
              if (key !== 'profiles' && change === 'unknown') location.directory = directory;
              if (!keys.length && change === 'terminal') location.directory = '/';
              if (!keys.length && change === 'session') session.location.directory = '/';
              if (!keys.length && change === 'missing') session = undefined;
              if (!keys.length && change === 'mismatch') session.id = 'ses_other';
              // process-proof: switch the real origin after preview but before the default change is requested.
              if (!keys.length && change === 'identity') origin('second');
              return key;
            },
          },
        },
      });
      try {
        await menu.commands[0].run();
        // process-proof: also confirm the changed checkout resolves to the other saved selection.
        if (moves) assert.equal(projectId(project), other);
      } finally {
        // process-proof: restore only the four mutations so the next row opens the original repository.
        if (moves) origin('first');
      }
      assert.equal(alerts.length, change === 'none' ? 0 : 1, `${action}: ${change}`);
      assert.deepEqual(keys, [], `${action}: ${change}: ${alerts.join()}`);
      if (change !== 'unknown') assert.match(profileTitle, /^Model profiles · Default: openai(?: ·|$)/, 'the menu read the original selection');
      if (change === 'deadline') {
        assert.match(alerts[0], /Cannot verify the original project\. Reopen Model profiles\./);
        assert.equal(ticks, 3, 'Git reads share one deadline and stop at expiry');
        assert.equal(continued, false);
      }
      if (moves || change === 'none') {
        const current = moves ? 'second' : 'first';
        assert.deepEqual(trace.reads, [
          ['--show-toplevel', directory, 0, undefined, directory],
          ['remote.origin.url', directory, 0, undefined, url(current)],
          ['--show-prefix', directory, 0, undefined, ''],
        ], `${action}: ${change}: completed storage reads`);
        if (moves) {
          assert.ok(trace.elapsed < 500, 'deadline expiry cannot prove an identity mismatch');
          assert.match(alerts[0], /^Cannot verify the original project\. Reopen Model profiles\./);
        }
      }
      const expected = action === 'project' ? { ...before, [id]: 'inherit' } : { [other]: before[other] };
      assert.deepEqual(state.selections, change === 'none' ? expected : before);
    }
  }
});

test('invalid saved profile data leaves native dispatch intact', async () => {
  for (const aidrianModels of [undefined, {}, [], { [worker]: null }, { [worker]: { model: 'bad' } }]) {
    const get = async () => ({ agent: coordinator, metadata: { coordinatorProfile: 'openai', aidrianModels } });
    const input = { agent: worker };
    const event = { agent: coordinator, tool: 'subagent', input };
    await applyChoices({ session: { get } }, event);
    assert.equal(event.input, input);
  }
});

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
    await assert.rejects(applyChoices(ctx, { ...event, input: { agent: 'aidrian-architect' } }),
      /missing role aidrian-architect.*preview and reapply.*idle/u);
    await assert.rejects(applyChoices(ctx, { ...event, input: { agent: 'local-witness' } }),
      /missing role local-witness.*not authorized by this profile.*installation unknown.*Optional native specialists.*Select unchanged project roles explicitly.*native inheritance/u);
    event.input.sessionID = 'resume';
    await applyChoices(ctx, event);
    assert.equal(event.input.model, 'other/model');
  }
  assert.throws(() => launchPlan(profile('openai'), { [worker]: models[1] }, models), /outside profile/);
  assert.throws(() => launchPlan(profile('openai-deepseek'), {}, models.slice(0, 1)), /unavailable/);
});

test('profile preview and launch replace project pairs, including fallback, unless pinned in the terminal', () => {
  const project = { model: 'deepseek/deepseek-flash', effort: 'high' };
  const batch = projectRoles([...roles, { id: 'aidrian-integrator' }],
    { orchestrator: project, integrator: project }, { 'harness-mechanic': project });
  const named = profile('openai', batch);
  const plan = launchPlan(named, {}, models);
  assert.equal(plan.model.variant, 'low');
  assert.deepEqual(plan.metadata.aidrianModels[worker], lookup({}, 'openai').implementation);
  assert.deepEqual(plan.metadata.aidrianModels['aidrian-integrator'], lookup({}, 'openai').default);
  assert.equal(assignmentOptions(named.roles, {})[2].description,
    'openai/gpt-6.3-astra#medium · model: openai / default · effort: openai / default');
  const pin = { ...models[0], variant: 'high' };
  assert.equal(launchPlan(named, { [worker]: pin }, models).metadata.aidrianModels[worker].effort, 'high');
  assert.deepEqual(launchPlan(profile('inherit', batch), {}, models).metadata.aidrianModels[worker], project);
});

// The assignments-only apply resolves the same profile through the same guards, without the coordinator role or its
// model, which routing never uses. Every launchPlan case above is the proof that extracting the resolver moved nothing.
test('the specialist resolver needs no coordinator role and carries over every per-role guard', () => {
  const parent = { providerID: 'openai', id: 'gpt-6.3-astra', variant: 'low' };
  const headless = profile('openai', projectRoles([{ id: worker }]));
  assert.deepEqual(routingChoices(headless, {}, models, parent),
    { [worker]: { model: 'openai/gpt-6.3-astra', effort: 'medium' } });
  // The same profile still fails with the coordinator message where a coordinator apply needs that role.
  assert.throws(() => launchPlan(headless, {}, models), /Coordinator missing or modified/u);
  // The coordinator role is skipped, so a profile with nothing else refuses with launchPlan's own message.
  assert.throws(() => routingChoices(profile('openai', projectRoles([{ id: coordinator }])), {}, models, parent),
    /^Error: Install at least one matching specialist role\.$/u);
  const conflicted = profile('openai', projectRoles([{ id: coordinator }, { id: worker, ref: models[1] }]));
  assert.throws(() => routingChoices(conflicted, {}, models, parent),
    /native deepseek\/deepseek-flash differs.*Select an explicit terminal override\./u);
  assert.deepEqual(routingChoices(conflicted, { [worker]: models[0] }, models, parent),
    { [worker]: { model: 'openai/gpt-6.3-astra' } });
  assert.throws(() => routingChoices(profile('openai'), { [worker]: models[1] }, models, parent),
    /aidrian-harness-mechanic: deepseek is outside profile openai\./u);
  // A role the profile assigns no reference and no effort is written nowhere and inherits natively at dispatch.
  assert.deepEqual(routingChoices({ roles: [{ id: coordinator }, { id: worker }] }, {}, models, parent), {});
});

test('profile replaces effort-only settings but still checks variants and native conflicts', () => {
  const batch = projectRoles(roles, { 'harness-mechanic': { effort: 'medium' } });
  const named = profile('openai-deepseek', batch);
  assert.equal(launchPlan(named, {}, models).metadata.aidrianModels[worker].effort, 'high');
  assert.throws(() => launchPlan(named, {}, [models[0], { ...models[1], variants: [] }]), /unsupported variant/);
  const native = projectRoles([{ id: coordinator }, { id: worker, ref: models[1] }]);
  assert.throws(() => launchPlan(profile('openai', native), {}, models), /native/);
});

// The host's settings surface lists no plugin entry, so the picker is reachable on its own: by its own title in the
// command palette and by name from the prompt, without the plugin's menu above it.
test('the profile picker is its own command, by palette title and by slash name', async t => {
  const cwd = process.cwd();
  const fixture = mkdtempSync(join(tmpdir(), 'profiles-command-'));
  t.after(() => { process.chdir(cwd); rmSync(fixture, { recursive: true, force: true }); });
  process.chdir(fixture);
  const state = { projects: {}, cockpit: {} };
  const titles = [];
  const menu = settings({
    location: { directory: process.cwd() },
    storage: { store: () => [state, fn => fn(state)] },
    data: { location: { model: { sync: async () => {}, list: () => [] } } },
    client: { rpc: () => ({ inspect: async () => assert.fail('the picker read the profile before a selection') }) },
    ui: { router: { current: () => ({ type: 'home' }) }, model: { current: () => undefined }, dialog: {
      select: ({ title }) => { titles.push(title); return undefined; },
      confirm: () => assert.fail('no confirmation belongs to opening the picker'),
      alert: ({ message }) => assert.fail(message),
    } },
  });
  const picker = menu.commands.find(entry => entry.id === 'aidrian.profiles');
  assert.equal(picker.title, 'Aidrian: Model profiles');
  assert.equal(picker.palette, true);
  assert.deepEqual(picker.slash, { name: 'aidrian-profiles', aliases: ['model-profiles', 'profiles'] });
  await picker.run();
  assert.equal(titles.length, 1);
  assert.match(titles[0], /^Model profiles · Default: /u);
  // The menu itself answers to a name of its own too, so neither surface depends on the other.
  const main = menu.commands.find(entry => entry.id === 'aidrian.settings');
  assert.deepEqual(main.slash, { name: 'aidrian', aliases: ['aidrian-settings'] });
});
