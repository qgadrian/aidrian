import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { load } from './load.mjs';
import { sessionId } from '../aidrian/lib/hosts/opencode-dispatch.mjs';
import { adaptiveEfforts, alternative, assignment, available, coordinator, CoordinatorError, eligibleModel, eligibleRoles, launchPlan, nativeName, profileRpc, profileVersion, reference, routingChoices } from '../aidrian/opencode/orchestration.mjs';
import { selection, templates, lookup, withProfile } from './profiles.mjs';
import { editProfiles, previewSelection } from './profile-editor.mjs';
import { rootProfile } from './rows.mjs';
import { planTable, previewTable } from './assignment-table.mjs';
import { applyToSession, openRoot, profileNotice, routingKey, sameChoices, selectNative } from './session-profile.mjs';
import { isDeepStrictEqual } from 'node:util';

const sections = {
  prs: 'Pull requests', tickets: 'Tickets', agents: 'Running agents', lessons: 'Lessons',
  worktrees: 'Worktrees', decisions: 'Decisions', audits: 'Audit findings', progress: 'Plan progress', handoff: 'Handoff estimate',
  providers: 'Provider usage', profile: 'Session model profile',
  family: 'Include child usage', showEmpty: 'Show unused pinned providers',
  contextDetail: 'Detailed context breakdown', agentSpend: 'Agent spending',
};
const fields = { seconds: 'Refresh seconds (10–3600)', maximum: 'Sidebar PRs (1–10)', ticketPrefixes: 'Ticket prefixes (ENG|OPS)' };

export function preferences(options, saved = {}) {
  const defaults = Object.fromEntries(Object.keys(sections).map(key => [key, true]));
  return {
    ...defaults, seconds: 60, maximum: 3, ticketPrefixes: options.ticketPrefixes ?? '',
    providers: options.providerUsage?.enabled !== false, showEmpty: options.providerUsage?.showNoSessionUsage !== false,
    family: options.providerUsage?.family === true, contextDetail: options.contextDetail === true,
    // Off unless asked for: an account billed per request is the one this answers for, and on a subscription every row
    // would carry a figure the host reports as zero, which is not what a run of it cost.
    agentSpend: options.agentSpend === true, ...saved,
  };
}

// The command comes along: taking a Claude reading runs it, and it is configured at the root rather than under the
// provider options, so without this `claudeLimits` would be on and nothing would ever take one.
export function resolveProviderOptions(options, enabled, codex) {
  const usage = options.providerUsage;
  return { ...usage, enabled, binary: options.binary, codexLimits: codex ?? usage?.codexLimits };
}

export function parseField(key, input) {
  const value = input.trim();
  if (key === 'ticketPrefixes') {
    const prefixes = value.split('|');
    if (value && (prefixes.length > 32 || prefixes.some(p => !/^[A-Za-z][A-Za-z0-9]{0,15}$/u.test(p)))) {
      throw new Error('Use up to 32 prefixes separated by |, each beginning with a letter and containing up to 16 letters or digits.');
    }
    return value;
  }
  const [min, max] = key === 'seconds' ? [10, 3600] : [1, 10];
  if (!/^\d+$/u.test(value) || +value < min || +value > max) throw new Error(`Enter a whole number from ${min} to ${max}.`);
  return +value;
}

const option = (title, value, footer) => ({ title, value, footer });
const save = option('Save changes', 'save');
const reset = option('Restore inherited settings', 'reset');
const cancel = option('Cancel', 'cancel');

export async function configure(dialog, options, saved, persist) {
  let draft = { ...saved };
  while (true) {
    const values = preferences(options, draft);
    const key = await dialog.select({
      title: 'Aidrian · Configure cockpit',
      options: [
        ...Object.entries(sections).map(([id, title]) => option(title, id, values[id] ? 'On' : 'Off')),
        ...Object.entries(fields).map(([id, title]) => option(title, id, String(values[id]) || 'None')),
        save, reset, cancel,
      ],
    });
    if (!key || key === 'cancel') return;
    if (key === 'save') return persist(draft);
    if (key === 'reset') draft = {};
    else if (Object.hasOwn(sections, key)) draft[key] = !values[key];
    else {
      const input = await dialog.prompt({ title: fields[key], value: String(values[key]) });
      if (input === undefined) continue;
      try {
        draft[key] = parseField(key, input);
      } catch (error) {
        await dialog.alert({ title: 'Invalid setting', message: error.message });
      }
    }
  }
}

async function chooseModel(dialog, models) {
  const model = await dialog.select({
    title: 'Select model',
    options: [option('Use inherited model', 'inherit'), ...models.map(m => option(`${m.providerID}/${m.id}`, m))],
  });
  if (!model || model === 'inherit') return model;
  const ref = { providerID: model.providerID, id: model.id };
  if (!model.variants.length) return ref;
  const variant = await dialog.select({
    title: 'Model variant',
    options: [option('Model default', 'default'), ...model.variants.map(v => option(v.id, v.id))],
  });
  if (!variant) return;
  return variant === 'default' ? ref : { ...ref, variant };
}

async function inspect(context) {
  const location = context.location ?? context.data.location.default();
  if (location.directory !== process.cwd()) throw new Error('Open the trusted local project from its launch directory.');
  const profile = await context.client.rpc(profileRpc).inspect({}, { location: { directory: location.directory } });
  if (profile.directory !== location.directory) throw new Error('The bridge and terminal have different project directories.');
  try {
    const script = fileURLToPath(new URL('./project.mjs', import.meta.url));
    const result = await promisify(execFile)('node', [script, JSON.stringify(profile.roles)], { timeout: 5000 });
    Object.assign(profile, JSON.parse(result.stdout));
  } catch {
    throw new Error('Cannot resolve project models. Check the local checkout, model names and aidrian check.');
  }
  await context.data.location.model.sync(location);
  const models = context.data.location.model.list(location) ?? [];
  return { profile, location, models };
}

function currentModel(context) {
  const selected = context.ui.model.current();
  return selected && { providerID: selected.providerID, id: selected.modelID, variant: selected.variant };
}

// The primary the host runs where a session records no agent of its own: the project's configured `default_agent`.
// The host resolves it as the last configuration document that defines it, and the terminal's own data store holds
// those documents, so this read repeats that precedence rather than inferring one. On OpenCode 2.6.7 `list` yields the
// documents themselves, because the store's config loader supplies the `{ location, data }` envelope the cache strips
// again; the `.data` unwrap is there for a build that keeps it, and `Array.isArray` decides between them, so no shape
// reaches `findLast` untested. Every value this cannot settle comes back as `failed`, naming the read that failed,
// never as an agent a caller would read as "not the coordinator".
function defaultAgent(context, location) {
  const store = context.data?.location?.config;
  if (typeof store?.list !== 'function') return { failed: 'the terminal exposes no project configuration' };
  const read = store.list(location);
  const documents = Array.isArray(read) ? read : read?.data;
  if (!Array.isArray(documents)) return { failed: 'the project configuration came back in a shape aidrian cannot read' };
  const document = documents.findLast(entry => entry?.type === 'document' && entry.info?.default_agent !== undefined);
  if (!document) return { failed: 'no configuration document sets default_agent, so the host selects a primary of its own that nothing read here names' };
  const agent = document.info.default_agent;
  const offered = context.data?.location?.agent?.list?.(location);
  if (!Array.isArray(offered)) return { failed: `the agent list that would place ${agent}, the configured default agent, cannot be read` };
  if (!offered.some(entry => entry?.id === agent)) return { failed: `this project offers no ${agent}, the configured default agent` };
  return { agent };
}

// The terminal syncs the model and agent stores on its own but not the config one, so the first read of it refreshes
// it, as the model read in `inspect` does. A refresh that fails is a read that failed, not a reason to trust the cache.
async function readDefaultAgent(context, location) {
  const store = context.data?.location?.config;
  if (typeof store?.sync !== 'function') return { failed: 'the terminal exposes no project configuration' };
  try {
    await store.sync(location);
  } catch {
    return { failed: "this project's configuration could not be read" };
  }
  return defaultAgent(context, location);
}

function assignmentRows(roles, draft, selected) {
  const primary = roles.find(role => role.id === coordinator);
  const parent = primary && assignment(primary, draft, selected).ref;
  return roles.map(role => ({ id: role.id, ...assignment(role, draft, role === primary ? selected : parent) }));
}

export function assignmentOptions(roles, draft, selected) {
  return assignmentRows(roles, draft, selected).map(({ id, ref, effort, sources }) => {
    const inherited = id === coordinator ? 'Select primary model' : 'Parent model';
    const label = ref ? nativeName(ref) : inherited + (effort ? `#${effort}` : '');
    const description = `${label} · model: ${sources.model} · effort: ${sources.effort}`;
    return { title: id === coordinator ? 'Orchestrator' : id, value: id, description };
  });
}

function active(profile, state, models, name = selection(state, profile.identity)) {
  if (name !== 'inherit' && profile.profileVersion !== profileVersion) throw new Error('Update the Aidrian server plugin and cockpit together before using named profiles.');
  const choices = lookup(state, name);
  const selected = withProfile(profile, name, choices);
  if (choices && profile.nativeRoles) {
    selected.nativeRoles = withProfile({ roles: profile.nativeRoles }, name, choices).roles.filter(role => {
      try {
        return !role.conflict && available(role.ref, models, role.id);
      } catch {
        return false;
      }
    });
  }
  if (!choices || !profile.candidates?.length) return selected;
  const roles = profile.candidates.map(id => ({ id }));
  return { ...selected, futureRoles: withProfile({ roles }, name, choices).roles };
}

async function assignments(context, saved, persist, state) {
  const { profile: raw, models } = await inspect(context);
  const profile = active(raw, state, models);
  const dialog = context.ui.dialog;
  let draft = { ...saved };
  while (true) {
    const choices = assignmentOptions(profile.roles, draft, currentModel(context));
    const key = await dialog.select({
      title: 'Aidrian · Models for new sessions',
      options: [...choices, option('Diagnostics & review policy', 'diagnostics'), save, reset, cancel],
    });
    if (!key || key === 'cancel') return;
    if (key === 'save') return persist(draft);
    if (key === 'reset') draft = {};
    else if (key === 'diagnostics') {
      await dialog.alert({ title: 'Effective profile', message: [
        `Review engine: ${profile.review}`, `Available models: ${models.length}`,
        `Registered roles: ${choices.length}`, `Conflicts skipped: ${profile.conflicts.join(', ') || 'none'}`,
        'Only registered roles with matching instructions and restrictions are offered.',
      ].join('\n') });
    } else {
      const ref = await chooseModel(dialog, models);
      if (ref === 'inherit') delete draft[key];
      else if (ref) draft[key] = available(ref, models, key);
    }
  }
}

export function alternativeOptions(raw, overrides, profile, models, metadata) {
  if (!raw.adaptiveModels) throw new Error('Update the Aidrian server plugin for model alternatives.');
  const options = new Map();
  for (const { id } of eligibleRoles(raw, overrides)) {
    const choices = models.filter(model => eligibleModel(profile, metadata, id, model));
    if (choices.length) options.set(id, choices);
  }
  if (!options.size) throw new Error('No unpinned specialist has another available model in this profile.');
  return options;
}

async function alternatives(dialog, raw, overrides, profile, models, metadata) {
  const options = alternativeOptions(raw, overrides, profile, models, metadata);
  const draft = {};
  while (true) {
    const id = await dialog.select({ title: 'Optional model for complex work', options: [
      ...[...options.keys()].map(id => option(id, id, draft[id] ?? 'Fixed')),
      option('Review alternatives', ':review'), cancel,
    ] });
    if (!id || id === 'cancel') return;
    if (id === ':review') {
      if (Object.keys(draft).length) return draft;
      throw new Error('Select at least one alternative.');
    }
    const ref = await chooseModel(dialog, options.get(id));
    if (ref === 'inherit') delete draft[id];
    else if (ref) draft[id] = alternative(raw, overrides, profile, models, metadata, id, ref);
  }
}

async function start(context, state, name, adaptive) {
  const { profile: raw, location, models } = await inspect(context);
  const overrides = state.projects[location.directory] ?? {};
  const pinsAtLaunch = JSON.stringify(overrides);
  const checkPins = () => {
    if (JSON.stringify(state.projects[location.directory] ?? {}) !== pinsAtLaunch) {
      throw new Error('Assignments changed. Preview the profile again.');
    }
  };
  const profile = active(raw, state, models, name);
  const plan = launchPlan(profile, overrides, models, currentModel(context));
  if (adaptive === 'effort') plan.metadata.aidrianEfforts = adaptiveEfforts(raw, overrides, models, plan.metadata);
  if (adaptive === 'model') {
    const choices = await alternatives(context.ui.dialog, raw, overrides, profile, models, plan.metadata);
    if (!choices) return;
    const fresh = await inspect(context);
    const current = active(fresh.profile, state, fresh.models, name);
    const pins = state.projects[process.cwd()] ?? {};
    const updated = launchPlan(current, pins, fresh.models, currentModel(context));
    if (!isDeepStrictEqual(updated, plan) || fresh.profile.identity !== raw.identity) {
      throw new Error('Assignments changed. Preview the profile again.');
    }
    for (const [id, value] of Object.entries(choices)) {
      const [pair, variant] = value.split('#');
      const ref = reference({ model: pair, effort: variant }, id);
      alternative(fresh.profile, pins, current, fresh.models, updated.metadata, id, ref);
    }
    updated.metadata.modelAlternatives = choices;
    checkPins();
    return confirmSession(context, updated, fresh.location, current, checkPins);
  }
  return confirmSession(context, plan, location, profile, checkPins);
}

function sourceSession(context) {
  const route = context.ui.router?.current?.();
  if (route?.type === 'home' && route.sessionID == null) return null;
  if (route?.type === 'session' && sessionId(route.sessionID)) return route.sessionID;
}

// The picker title's half for the open session: the bare name the status row shows, with the same note
// (`profileLabel` in rows.mjs), so the menu that offers the apply never names a profile that row denies.
// Home has no session to read, so this runs only where `sourceSession` found one.
function sessionProfileText(sessions, id) {
  const { name, scope } = rootProfile(sessions, id);
  if (name === undefined) return 'no named profile';
  return `${name}${scope}`;
}

export async function confirmSession(context, plan, location, profile, checkPins) {
  const { directory } = location;
  const initial = context.location ?? context.data?.location.default();
  const source = initial?.directory === directory && process.cwd() === directory ? sourceSession(context) : undefined;
  if (!await selectNative(context.ui.dialog, profile, plan.metadata, directory)) return;
  const adaptive = plan.metadata.aidrianEfforts;
  const authorize = adaptive || plan.metadata.modelAlternatives;
  // Authorizations spell out the exact identifiers the orchestrator may request.
  const summary = !authorize && profile.roles.length ? [planTable(plan, profile.roles.map(role => role.id))] : profile.roles.map(role => {
    if (role.id === coordinator) return `Orchestrator: ${nativeName(plan.model)}`;
    const choice = plan.metadata.aidrianModels[role.id];
    const variants = plan.metadata.aidrianEfforts?.[role.id];
    if (variants) return `${role.id}: ${variants.map(value => `${choice.model}#${value}`).join(', ')} (default: ${choice.effort})`;
    const name = choice ? choice.model + (choice.effort ? `#${choice.effort}` : '') : nativeName(plan.model);
    const other = plan.metadata.modelAlternatives?.[role.id];
    return `${role.id}: ${name}${other ? ` · alternative: ${other}` : ''}`;
  });
  if (profile.name) summary.unshift(`${profile.name} · permitted providers: ${profile.providers.join(', ')}`, ...(authorize ? [] : ['']));
  if (adaptive) summary.unshift('Authorize the orchestrator to choose the listed variants for each new specialist in this session only. Higher effort may cost more.');
  if (plan.metadata.modelAlternatives) summary.unshift('Authorize these alternatives for fresh direct calls in this session only. Project context may reach another provider and incur charges.');
  let title = adaptive ? 'Authorize these model variants and start one session?' : 'Start a new orchestrator session?';
  if (plan.metadata.modelAlternatives) title = 'Authorize these model alternatives and start one session?';
  summary.unshift(...profileNotice(profile, plan.metadata));
  const ok = await context.ui.dialog.confirm({ title, message: summary.join('\n') });
  if (ok !== true) return;
  await openSession(context, plan, { directory }, { source, checkPins });
}

function unrevertedRoot(session) {
  return session.parentID == null && session.fork == null && session.revert == null;
}

export async function openSession(context, plan, { directory }, { source, checkPins } = { source: sourceSession(context) }) {
  const checkStart = () => {
    const current = context.location ?? context.data.location.default();
    if (current?.directory !== directory || process.cwd() !== directory ||
        source === undefined || sourceSession(context) !== source) {
      throw new Error('The terminal project or route changed. Preview the profile again.');
    }
    checkPins?.();
  };
  checkStart();
  const created = await context.client.session.create({ ...plan, location: { directory } });
  checkStart();
  const id = created?.id;
  if (!sessionId(id) || id === source || !unrevertedRoot(created) ||
      (created.location != null && created.location.directory !== directory)) {
    throw new Error('Expected a different root session in the confirmed project. No prompt was sent.');
  }
  const session = await context.client.session.get({ sessionID: id });
  checkStart();
  if (session?.id !== id || !unrevertedRoot(session) || session.location?.directory !== directory) {
    throw new Error('The returned root session does not match the confirmed project. No prompt was sent.');
  }
  if (!sameChoices(session.metadata, plan.metadata)) {
    throw new Error('The session did not retain the confirmed specialist models. No prompt was sent.');
  }
  const { model } = session;
  if (session.agent !== coordinator || !model || model.providerID !== plan.model.providerID ||
      model.id !== plan.model.id || (model.variant ?? 'default') !== (plan.model.variant ?? 'default')) {
    throw new Error(`The returned session did not match ${coordinator} · ${nativeName(plan.model)}. No prompt was sent.`);
  }
  context.ui.router.navigate({ type: 'session', sessionID: id });
}

export function settings(context) {
  const [state, update] = context.storage.store('preferences', { initial: { cockpit: {}, projects: {} } });
  const dialog = context.ui.dialog;
  const project = process.cwd();
  function checkProject() {
    const location = context.location ?? context.data.location.default();
    const id = sourceSession(context);
    const session = id && context.data.session?.get(id);
    if (process.cwd() !== project || location?.directory !== project ||
        (id !== null && (!session || session.id !== id || session.location?.directory !== project))) {
      throw new Error('Cannot verify the open project. Reopen Model profiles from the launch directory.');
    }
  }
  async function localIdentity() {
    checkProject();
    const script = fileURLToPath(new URL('./project.mjs', import.meta.url));
    const result = await promisify(execFile)('node', [script, '--identity'], { timeout: 5000 });
    checkProject();
    return JSON.parse(result.stdout).identity;
  }
  async function changeDefault(identity, mutate) {
    const retry = 'Cannot verify the original project. Reopen Model profiles.';
    if (!identity) throw new Error(retry);
    checkProject();
    const { findProject, projectId } = await load('../aidrian/lib/project.mjs');
    // Storage can queue the synchronous mutation. Bound its Git reads as one check.
    return update(s => {
      checkProject();
      const deadline = performance.now() + 500;
      const read = () => {
        const timeout = Math.ceil(deadline - performance.now());
        if (timeout <= 0) throw new Error(retry);
        return { timeout };
      };
      const current = findProject(project, read);
      const actual = current ? projectId(current, read) : project;
      if (performance.now() >= deadline || actual !== identity) throw new Error(retry);
      mutate(s);
    });
  }
  async function profiles() {
    const names = ['inherit', ...Object.keys(templates), ...Object.keys(state.profiles ?? {})];
    const identity = await localIdentity().catch(() => undefined);
    const selectedName = identity === undefined ? undefined : selection(state, identity);
    const label = selectedName === 'inherit' ? 'Native inheritance' : selectedName;
    const session = sourceSession(context);
    const current = session === null ? '' : ` · This session: ${sessionProfileText(context.data?.session, session)}`;
    const name = await dialog.select({
      title: `Model profiles · Default: ${label ?? 'unknown'}${current}`,
      options: [
        ...names.map(key => ({ category: 'Profiles', title: key === 'inherit' ? 'Native inheritance' : key, value: key })),
        { category: 'Actions', title: 'Manage profiles', value: 'manage' },
        { category: 'Actions', title: 'Clear project default', value: 'clear-project', footer: state.personal ?? 'inherit' },
        { category: 'Actions', title: 'Clear personal default', value: 'clear-personal' },
      ],
    });
    if (!name) return;
    if (name === 'clear-personal') return update(s => { delete s.personal; });
    if (name === 'clear-project') {
      return changeDefault(identity, s => { if (s.selections) delete s.selections[identity]; });
    }
    if (name !== 'manage') return use(name, false, identity);
    const { models } = await inspect(context);
    const saved = await editProfiles(dialog, state, update, models, chooseModel,
      async () => (await inspect(context)).models);
    if (saved) return use(saved, true, identity);
  }
  // Reads everything again: the preview may have stayed open while assignments changed.
  async function apply(name, id, checkProfile) {
    const { profile, models } = await inspect(context);
    const pins = JSON.stringify(state.projects[project] ?? {});
    const checkPins = () => {
      checkProfile();
      if (JSON.stringify(state.projects[project] ?? {}) !== pins) throw new Error('Assignments changed. Preview the profile again.');
    };
    // Inherit from the session itself: the prompt can hold a model picked but never sent.
    const { model } = await context.client.session.get({ sessionID: id });
    const selected = active(profile, state, models, name);
    const plan = launchPlan(selected, JSON.parse(pins), models, model ?? currentModel(context));
    return applyToSession(context, plan, { id, directory: project, name, checkPins, profile: selected });
  }
  // Routing only, for a root whose agent is not the coordinator. The offer is that same agent test and no allowlist
  // of Build and Plan, because the dispatch hook keys on it too: an allowlist here would refuse the apply on a
  // custom primary where routing itself succeeds.
  async function applySpecialists(name, id, checkProfile, root) {
    if (name === 'inherit') {
      if (!root.metadata?.[routingKey]) {
        return dialog.alert({ title: 'Nothing to apply', message:
          'Native inheritance is the saved default, and this session records no specialist models. Nothing changed.' });
      }
      // The same one-key write with an empty record: the filter removes the key and the verifier sees it gone.
      return applyToSession(context, { metadata: { [routingKey]: {} } },
        { id, directory: project, name, checkPins: checkProfile });
    }
    const { profile, models } = await inspect(context);
    const pins = JSON.stringify(state.projects[project] ?? {});
    const checkPins = () => {
      checkProfile();
      if (JSON.stringify(state.projects[project] ?? {}) !== pins) throw new Error('Assignments changed. Preview the profile again.');
    };
    // active() is what refuses a server reporting an older protocol, so this path adds no version check of its own.
    const selected = active(profile, state, models, name);
    const choices = routingChoices(selected, JSON.parse(pins), models, root.model ?? currentModel(context));
    const plan = { metadata: { [routingKey]: { profile: name, models: choices } } };
    return applyToSession(context, plan, { id, directory: project, name, checkPins, profile: selected });
  }
  // The saved default, applied to the open root in one action: today's apply on a coordinator root, an
  // assignments-only apply on any other primary, and on a root that records no agent whichever of the two the
  // project's configured default agent names.
  async function applyDefault() {
    checkProject();
    const id = openRoot(context, project);
    if (!id) throw new Error('Open the root session of this project before applying its default profile.');
    const identity = await localIdentity();
    const name = selection(state, identity);
    const unchanged = () => {
      checkProject();
      if (selection(state, identity) !== name) throw new Error('The saved default changed. Run the command again.');
    };
    const root = await context.client.session.get({ sessionID: id });
    if (root?.id !== id) throw new Error('Cannot read the open session. Reopen the project and run the command again.');
    if (root.agent === coordinator) return apply(name, id, unchanged);
    const unsettled = read => dialog.alert({ title: "Select this session's agent first", message: [
      `${read}, so aidrian cannot tell whether the saved default would restrict this session's own dispatches or only`,
      'route the specialists it spawns. Select the agent in the session, then run the command again. Nothing changed.',
    ].join(' ') });
    // An agent that is recorded but blank names no primary to route from, and it is not the absence that names the
    // configured default either, so it settles neither half and never reaches the assignments-only apply.
    if (root.agent != null && !root.agent) {
      return unsettled('This session records a blank agent rather than the name of one');
    }
    // A root started through `default_agent` carries no stored agent at all, and the dispatch hook pairs the calling
    // agent with that stored value: under `"default_agent": "aidrian-coordinator"` the caller is the coordinator and
    // the pair never matches, so a routing record written here would route nothing, while under any other default the
    // same root routes from it. No cockpit API reads the prompt's agent, but a session that records none is by
    // definition running the configured default, which the terminal's own config store does expose, so that default
    // decides which half governs: the coordinator takes today's coordinator apply, which switches the agent and
    // therefore records the half it writes, and any other primary takes the assignments-only apply. A default this
    // cannot settle refuses, naming the read that failed.
    if (root.agent == null) {
      const location = context.location ?? context.data.location.default();
      const resolved = await readDefaultAgent(context, location);
      if (resolved.failed) {
        return unsettled('This session records no agent of its own, as a session started from the configured default '
          + `agent does, and ${resolved.failed}`);
      }
      if (resolved.agent === coordinator) return apply(name, id, unchanged);
      // The branch came from a read neither the pre-write nor the post-write assertion covers, and this one does not
      // heal itself: it leaves the agent unset, so a default that moved to the coordinator after the read would leave
      // an inert record behind a success toast. Hold that read where the saved default and the project pins are
      // already held, since `check()` runs this again after the confirmation and before the write. The re-read is the
      // store's own cached documents, which the terminal refreshes, so it stays synchronous as `check()` requires.
      const held = () => {
        unchanged();
        if (defaultAgent(context, location).agent !== resolved.agent) {
          throw new Error('The configured default agent changed. Run the command again.');
        }
      };
      return applySpecialists(name, id, held, root);
    }
    return applySpecialists(name, id, unchanged, root);
  }
  async function use(name, saved, identity) {
    const { profile, models } = await inspect(context);
    const session = openRoot(context, project);
    const choose = (title, ...last) => dialog.select({ title, options: [
      ...(session ? [option('Apply to this session', 'session')] : []),
      option('Start one session', 'once'),
      option('Project default for new orchestrator sessions', 'project'),
      option('Personal default for new orchestrator sessions', 'personal'),
      ...(name === 'inherit' ? [] : [option('Start one session with adaptive effort', 'adaptive')]),
      ...(name !== 'inherit' && profile.adaptiveModels ? [option('Choose model alternatives for one session', 'alternatives')] : []),
      ...last,
    ] });
    let scope = saved && await choose(`Saved ${name}. Use it now?`, option('Not now', 'later'));
    if (saved && (!scope || scope === 'later')) return;
    const id = profile.identity;
    const preview = active(profile, state, models, name);
    const saveSelection = previewSelection(state, name, id);
    const overrides = state.projects[project] ?? {};
    const selected = currentModel(context);
    // Saving native inheritance is valid even before a primary model is selected.
    // start() always validates the actual launch against the current catalogue.
    if (name !== 'inherit') launchPlan(preview, overrides, models, selected);
    // Only an explicit confirmation continues, as every other consent on this surface requires.
    const ok = await dialog.confirm({ title: `Assignments · ${name}`,
      message: previewTable(assignmentRows(preview.roles, overrides, selected), name) });
    if (ok !== true) return;
    scope ||= await choose(`Use ${name}`);
    if (!scope) return;
    if (scope === 'session') return apply(name, session, () => saveSelection(state));
    if (scope === 'once') return start(context, state, name);
    if (scope === 'adaptive') return start(context, state, name, 'effort');
    if (scope === 'alternatives') return start(context, state, name, 'model');
    if (scope === 'project') {
      if (id !== identity) throw new Error('The project changed. Reopen Model profiles.');
      return changeDefault(identity, s => saveSelection(s, scope));
    }
    await update(s => saveSelection(s, scope));
  }
  const cockpit = () => configure(dialog, context.options, state.cockpit, draft => update(s => { s.cockpit = draft; }));
  async function menu() {
    const key = await dialog.select({ title: 'Aidrian settings', options: [
      option('Cockpit', 'cockpit', 'Terminal'), option('Models & agents', 'models', 'Project'),
      option('Model profiles', 'profiles', 'Orchestrator'),
      option('Start orchestrator session', 'start', 'New session'),
    ] });
    if (key === 'cockpit') return cockpit();
    if (key === 'profiles') return profiles();
    if (key === 'models') return assignments(context, state.projects[project], draft => update(s => { s.projects[project] = draft; }), state);
    if (key === 'start') return start(context, state);
  }
  const command = (id, title, action, extra = {}) => ({
    id, title, palette: true, ...extra,
    run: async () => {
      try {
        await action();
      } catch (error) {
        const message = error instanceof CoordinatorError ? error.message : `${error.message}\nCheck the local bridge and orchestration profile.`;
        await dialog.alert({ title: 'Aidrian settings', message });
      }
    },
  });
  return {
    current: () => preferences(context.options, state.cockpit),
    // The host's own settings surface takes no plugin entry, so each menu this one would be looked for in is a command
    // of its own: the profile picker opens from the prompt by name, without the menu above it.
    commands: [command('aidrian.settings', 'Aidrian: Settings', menu, { slash: { name: 'aidrian', aliases: ['aidrian-settings'] } }),
      command('aidrian.profiles', 'Aidrian: Model profiles', profiles,
        { slash: { name: 'aidrian-profiles', aliases: ['model-profiles', 'profiles'] } }),
      command('aidrian.configure', 'Aidrian: Configure cockpit', cockpit),
      command('aidrian.profile.default', 'Aidrian: Apply default profile', applyDefault)],
  };
}
